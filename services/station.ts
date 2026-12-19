/**
 * Crew devices: use the venue's main station when the internet drops
 * (desktop/STATION.md §3).
 *
 * While online, a signed-in device keeps a station pass: a signed note from
 * the cloud saying "this staffer, this venue, until <date>", plus the
 * station's Wi-Fi address. When stores/connectivity says the internet is gone,
 * services/api.ts sends the billing calls the station can answer to the
 * station instead of the cloud, with that pass. Everything else waits for the
 * internet as before.
 *
 * Kept in AsyncStorage (not SecureStore): the pass only works on the venue's
 * Wi-Fi, against a station that checks the signature, for 14 days.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

const KEY = 'stationPass:v1';
/** Refresh while online at most this often; the pass itself lasts 14 days. */
const REFRESH_MS = 6 * 60 * 60_000;

export type StationPass = {
  pass: string;
  expiresAt: string;
  lanAddress: string | null;
  lanPort: number | null;
  fetchedAt: number;
  restaurantId: string;
};

let current: StationPass | null = null;
let loaded = false;
let reachable: boolean | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/**
 * Cloud path → station path, for what the station can do offline. Anything
 * not listed needs the internet.
 */
const ROUTES: Array<[method: string, cloud: RegExp, station: (m: RegExpMatchArray) => string]> = [
  ['GET', /^\/api\/crew\/tables$/, () => '/v1/tables'],
  ['POST', /^\/api\/crew\/sessions$/, () => '/v1/sessions'],
  ['GET', /^\/api\/crew\/sessions\/([^/?]+)\/bill$/, (m) => `/v1/sessions/${m[1]}/bill`],
  ['GET', /^\/api\/crew\/sessions\/([^/?]+)\/collectible$/, (m) => `/v1/sessions/${m[1]}/collectible`],
  ['POST', /^\/api\/crew\/sessions\/([^/?]+)\/finalize-invoice$/, (m) => `/v1/sessions/${m[1]}/finalize-invoice`],
  ['DELETE', /^\/api\/crew\/sessions\/([^/?]+)$/, (m) => `/v1/sessions/${m[1]}`],
  ['POST', /^\/api\/crew\/orders$/, () => '/v1/orders'],
  ['POST', /^\/api\/crew\/payments\/collect-session$/, () => '/v1/payments/collect-session'],
];

/** Plain-language reasons for the station's refusals. */
const MESSAGES: Record<string, string> = {
  USE_CLOUD: 'The main station still has internet. Check this device\'s Wi-Fi.',
  BAD_PASS: 'Sign in again while online to use the main station.',
  TABLE_OCCUPIED: 'That table already has a bill open.',
  ITEM_UNAVAILABLE: 'That item is out of stock.',
  BILL_ALREADY_ISSUED: 'The bill is already printed. New items need the internet.',
  BILL_NOT_SETTLED: 'Take payment before freeing the table.',
  AMOUNT_MISMATCH: 'Amounts must add up to what the table owes.',
  DUE_NEEDS_INTERNET: 'Due (khata) needs the internet.',
  NO_SNAPSHOT: 'The main station has no menu yet.',
  OFFLINE_TOO_LONG: 'No internet for 10 days. Finish open bills; new tables need the internet.',
};

export function stationRoute(method: string, path: string): string | null {
  const bare = path.split('?')[0];
  for (const [m, re, to] of ROUTES) {
    if (m !== method) continue;
    const hit = bare.match(re);
    if (hit) return to(hit);
  }
  return null;
}

/** A pass this device can use right now, for this venue. */
export function usableStation(restaurantId?: string | null): StationPass | null {
  const p = current;
  if (!p || !p.lanAddress || !p.lanPort) return null;
  if (restaurantId && p.restaurantId !== restaurantId) return null;
  if (Date.parse(p.expiresAt) <= Date.now()) return null;
  return p;
}

export function stationUrl(p: StationPass, path: string): string {
  return `http://${p.lanAddress}:${p.lanPort}${path}`;
}

export function stationError(code: string | undefined, status: number): Error & { code?: string; station?: true } {
  const err = new Error(MESSAGES[code ?? ''] ?? `Main station: ${code ?? `error ${status}`}`) as Error & { code?: string; station?: true };
  err.code = code;
  err.station = true;
  return err;
}

export function markStationReachable(ok: boolean): void {
  if (reachable === ok) return;
  reachable = ok;
  emit();
}

export async function loadStationPass(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) current = JSON.parse(raw);
    emit();
  } catch {
    // A broken entry is replaced at the next online refresh.
  }
}

/**
 * Fetch a fresh pass while online. `fetchPass` is the API call (passed in to
 * keep this file free of an import cycle with services/api.ts).
 */
export async function refreshStationPass(
  restaurantId: string,
  fetchPass: () => Promise<{ data: { station: { lanAddress: string | null; lanPort: number | null } | null; pass: string | null; expiresAt?: string } }>,
  force = false,
): Promise<void> {
  await loadStationPass();
  if (!force && current && current.restaurantId === restaurantId && Date.now() - current.fetchedAt < REFRESH_MS) return;
  try {
    const { data } = await fetchPass();
    if (__DEV__) console.log(`[station] pass: ${data.station && data.pass ? `got one for ${data.station.lanAddress}:${data.station.lanPort}, until ${data.expiresAt}` : 'none (no main station set)'}`);
    if (!data.station || !data.pass || !data.expiresAt) {
      current = null;
      await AsyncStorage.removeItem(KEY);
    } else {
      current = {
        pass: data.pass,
        expiresAt: data.expiresAt,
        lanAddress: data.station.lanAddress,
        lanPort: data.station.lanPort,
        fetchedAt: Date.now(),
        restaurantId,
      };
      await AsyncStorage.setItem(KEY, JSON.stringify(current));
    }
    emit();
  } catch (e) {
    if (__DEV__) console.log(`[station] pass fetch failed: ${(e as Error)?.message}; keeping ${current ? 'the old one' : 'none'}`);
    // Offline or an older backend: keep whatever pass we had.
  }
}

/** Sign-out: the pass belongs to the person, not the device. */
export async function clearStationPass(): Promise<void> {
  current = null;
  reachable = null;
  await AsyncStorage.removeItem(KEY).catch(() => {});
  emit();
}

export type StationState = { available: boolean; reachable: boolean | null };
let snapshot: StationState = { available: false, reachable: null };
function getState(): StationState {
  const available = !!usableStation();
  if (snapshot.available !== available || snapshot.reachable !== reachable) snapshot = { available, reachable };
  return snapshot;
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
/** For the No internet strip: is there a station to fall back on? */
export function useStation(): StationState {
  return useSyncExternalStore(subscribe, getState, getState);
}
