/**
 * Crew devices: use the venue's main station when the internet drops
 * (desktop/STATION.md §3).
 *
 * While online, a signed-in device keeps a station pass: a signed note from
 * the cloud saying "this staffer, this venue, until <date>", plus the
 * station's Wi-Fi address. Devices follow the PC, not their own connection:
 * when the PC says it is the till (services/stationLink.ts), services/api.ts
 * sends what the station can do there, with that pass, even from a phone that
 * still has mobile data. Otherwise that phone's orders would sit in the cloud
 * where a kitchen without internet can't see them. Everything else waits for
 * the internet as before.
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
/** When the PC took over as the till (ms), or null while the cloud is. */
let servingSince: number | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export type StationCall = { method: 'GET' | 'POST' | 'DELETE'; path: string };
/** The cloud uses PATCH for these, the station POST. */
const ANY = '*';

/**
 * Cloud path → station path, for what the station can do offline. Anything
 * not listed needs the internet.
 */
const ROUTES: Array<[method: string, cloud: RegExp, station: (m: RegExpMatchArray) => string, as?: StationCall['method']]> = [
  ['GET', /^\/api\/crew\/tables$/, () => '/v1/tables'],
  ['POST', /^\/api\/crew\/sessions$/, () => '/v1/sessions'],
  ['GET', /^\/api\/crew\/sessions\/([^/?]+)\/bill$/, (m) => `/v1/sessions/${m[1]}/bill`],
  ['GET', /^\/api\/crew\/sessions\/([^/?]+)\/collectible$/, (m) => `/v1/sessions/${m[1]}/collectible`],
  ['POST', /^\/api\/crew\/sessions\/([^/?]+)\/finalize-invoice$/, (m) => `/v1/sessions/${m[1]}/finalize-invoice`],
  ['DELETE', /^\/api\/crew\/sessions\/([^/?]+)$/, (m) => `/v1/sessions/${m[1]}`],
  ['POST', /^\/api\/crew\/orders$/, () => '/v1/orders'],
  ['POST', /^\/api\/crew\/payments\/collect-session$/, () => '/v1/payments/collect-session'],
  ['POST', /^\/api\/crew\/payments\/collect$/, () => '/v1/payments/collect'],
  ['GET', /^\/api\/crew\/orders\/(active|takeaway)$/, (m) => `/v1/orders/${m[1]}`],
  ['GET', /^\/api\/crew\/orders\/([^/]+)\/payment-context$/, (m) => `/v1/orders/${m[1]}/payment-context`],
  ['POST', /^\/api\/crew\/orders\/([^/]+)\/handover$/, (m) => `/v1/orders/${m[1]}/handover`],
  [ANY, /^\/api\/crew\/orders\/([^/]+)\/cancel$/, (m) => `/v1/orders/${m[1]}/cancel`, 'POST'],
  [ANY, /^\/api\/crew\/orders\/([^/]+)\/items\/([^/]+)\/(serve|serve\/undo|cancel)$/, (m) => `/v1/orders/${m[1]}/items/${m[2]}/${m[3]}`, 'POST'],
  ['POST', /^\/api\/crew\/takeaway\/session$/, () => '/v1/takeaway/session'],
  ['GET', /^\/api\/kitchen\/orders$/, () => '/v1/kitchen/orders'],
  ['GET', /^\/api\/kitchen\/orders\/completed$/, () => '/v1/kitchen/completed'],
  ['PATCH', /^\/api\/kitchen\/orders\/([^/]+)\/items\/([^/]+)\/status$/, (m) => `/v1/kitchen/orders/${m[1]}/items/${m[2]}/status`, 'POST'],
  ['GET', /^\/api\/crew\/printers$/, () => '/v1/printers'],
  ['GET', /^\/api\/crew\/print\/(status|pending|unprinted)$/, (m) => `/v1/print/${m[1]}`],
  ['POST', /^\/api\/crew\/print\/(ack|nudge|reprint|bill|bill-ack)$/, (m) => `/v1/print/${m[1]}`],
];

/**
 * Changes to tables and bills that only the cloud can make. While the PC is
 * the till these must not slip through to the cloud from a phone with mobile
 * data: the two would then disagree about the same bill.
 */
const TILL_WRITES = /^\/api\/crew\/(sessions|orders|payments|tables|takeaway|loyalty|print\/pair)(\/|$)/;
export function needsCloudTill(method: string, path: string): boolean {
  return method !== 'GET' && servingSince !== null && TILL_WRITES.test(path.split('?')[0]);
}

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
  CANCEL_AFTER_BILL: 'The bill is already printed. Cancelling now needs the internet.',
  ORDER_ALREADY_PAID: 'This order is already paid.',
  ITEM_CANCELLED: 'That item was already cancelled.',
  ORDER_CANCELLED: 'That order was already cancelled.',
  UNDO_EXPIRED: 'Too late to undo.',
  UNDO_STALE: 'This item was changed on another device.',
  NOTHING_TO_UNDO: 'Nothing to undo here.',
  PAYMENT_NOT_COLLECTED: 'Take payment before handing over.',
  TAKEAWAY_DISABLED: 'Takeaway is switched off.',
  NO_BILL_PRINTER: 'No invoice printer is set up.',
  PRINTER_NO_HOST: 'The invoice printer is not connected to any device.',
  SESSION_CLOSED: 'This bill is already closed.',
  NO_SNAPSHOT: 'The main station has no menu yet.',
  STAFF_NOT_FOUND: 'The main station does not know this person yet. Sign in when the internet is back.',
  NOT_THIS_DEVICE: 'This phone belongs to someone else.',
  OFFLINE_TOO_LONG: 'No internet for 10 days. Finish open bills; new tables need the internet.',
};

export function stationRoute(method: string, path: string): StationCall | null {
  const [bare, query] = path.split('?');
  for (const [m, re, to, as] of ROUTES) {
    if (m !== method && m !== ANY) continue;
    const hit = bare.match(re);
    if (hit) return { method: as ?? (method as StationCall['method']), path: to(hit) + (query ? `?${query}` : '') };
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

/** Is the PC the till right now? */
export function stationServing(): boolean {
  return servingSince !== null && !!usableStation();
}
export function setStationServing(on: boolean): void {
  if (on === (servingSince !== null)) return;
  servingSince = on ? Date.now() : null;
  if (__DEV__) console.log(`[station] till: ${on ? 'the main station' : 'the cloud'}`);
  emit();
}

/** The PC moved to another Wi-Fi address (found again by stationLink). */
export function setStationAddress(lanAddress: string): void {
  if (!current || current.lanAddress === lanAddress) return;
  current = { ...current, lanAddress };
  void AsyncStorage.setItem(KEY, JSON.stringify(current)).catch(() => {});
}

export function subscribeStation(l: () => void): () => void {
  return subscribe(l);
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
  // Signed in at the station: the cloud token still belongs to the previous person.
  if (offlineSignIn) return;
  if (!force && current && current.restaurantId === restaurantId && Date.now() - current.fetchedAt < REFRESH_MS) return;
  try {
    const { data } = await fetchPass();
    if (offlineSignIn) return;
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

// ── Signed in through the station (no internet at the lock screen) ──────────

/**
 * True while the person on this device signed in at the station, not the
 * cloud. Their pass came from the PC, so the online refresh must not replace
 * it with the previous person's until the cloud sign-in catches up.
 */
let offlineSignIn = false;
export function signedInThroughStation(): boolean {
  return offlineSignIn;
}

/** Use the pass the station just gave this person (after a PIN at the lock screen). */
export async function setOfflineStaffPass(pass: string, expiresAt: string, via: StationPass): Promise<void> {
  offlineSignIn = true;
  current = { pass, expiresAt, lanAddress: via.lanAddress, lanPort: via.lanPort, fetchedAt: 0, restaurantId: via.restaurantId };
  loaded = true;
  await AsyncStorage.setItem(KEY, JSON.stringify(current)).catch(() => {});
  emit();
}

/** The cloud sign-in caught up (or the person left): normal refreshes again. */
export function endOfflineSignIn(): void {
  offlineSignIn = false;
}

// ── The device's own pass: its lock screen, when the internet is down ───────

const DEVICE_KEY = 'stationDevicePass:v1';
let devicePass: StationPass | null = null;
let deviceLoaded = false;

async function loadDevicePass(): Promise<void> {
  if (deviceLoaded) return;
  deviceLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(DEVICE_KEY);
    if (raw) devicePass = JSON.parse(raw);
  } catch {
    // Replaced at the next online refresh.
  }
}

/** This device's own pass, if it has a usable one for this venue. */
export async function usableDevicePass(restaurantId?: string | null): Promise<StationPass | null> {
  await loadDevicePass();
  const p = devicePass;
  if (!p || !p.lanAddress || !p.lanPort) return null;
  if (restaurantId && p.restaurantId !== restaurantId) return null;
  if (Date.parse(p.expiresAt) <= Date.now()) return null;
  // The PC may have moved address since; the person's pass knows the newest.
  if (current && current.restaurantId === p.restaurantId && current.lanAddress && current.lanAddress !== p.lanAddress) {
    return { ...p, lanAddress: current.lanAddress };
  }
  return p;
}

/** Fetch the device's own pass while online; keeps the old one on failure. */
export async function refreshDevicePass(
  restaurantId: string,
  fetchPass: () => Promise<{ station: { lanAddress: string | null; lanPort: number | null } | null; pass: string | null; expiresAt?: string }>,
  force = false,
): Promise<void> {
  await loadDevicePass();
  if (!force && devicePass && devicePass.restaurantId === restaurantId && Date.now() - devicePass.fetchedAt < REFRESH_MS) return;
  try {
    const data = await fetchPass();
    if (!data.station || !data.pass || !data.expiresAt) {
      devicePass = null;
      await AsyncStorage.removeItem(DEVICE_KEY);
      return;
    }
    devicePass = {
      pass: data.pass, expiresAt: data.expiresAt, lanAddress: data.station.lanAddress, lanPort: data.station.lanPort,
      fetchedAt: Date.now(), restaurantId,
    };
    await AsyncStorage.setItem(DEVICE_KEY, JSON.stringify(devicePass));
  } catch {
    // Offline or an older backend: keep whatever we had.
  }
}

/**
 * True when the device's own pass says this device is the counter PC (the
 * main station). Read from the pass itself, so it holds with no internet even
 * before the lock screen has heard it from the cloud.
 */
export function isMainStationPass(p: StationPass | null): boolean {
  const body = p?.pass.split('.')[0];
  if (!body || typeof atob !== 'function') return false;
  try {
    const json = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(body.length / 4) * 4, '=')));
    return json?.main === true;
  } catch {
    return false;
  }
}

/** The device was removed or forgotten. */
export async function clearDevicePass(): Promise<void> {
  devicePass = null;
  await AsyncStorage.removeItem(DEVICE_KEY).catch(() => {});
}

/** Sign-out: the pass belongs to the person, not the device. */
export async function clearStationPass(): Promise<void> {
  offlineSignIn = false;
  current = null;
  reachable = null;
  servingSince = null;
  await AsyncStorage.removeItem(KEY).catch(() => {});
  emit();
}

export type StationState = { available: boolean; reachable: boolean | null; servingSince: number | null };
let snapshot: StationState = { available: false, reachable: null, servingSince: null };
function getState(): StationState {
  const available = !!usableStation();
  const since = available ? servingSince : null;
  if (snapshot.available !== available || snapshot.reachable !== reachable || snapshot.servingSince !== since) {
    snapshot = { available, reachable, servingSince: since };
  }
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
