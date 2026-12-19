/**
 * Station host (desktop/STATION.md): on the Crew desktop app, hand the Electron
 * shell this PC's cloud address and device token, so it can ask the cloud
 * whether this PC is the venue's main station and, if so, keep its offline
 * mirror. Live events nudge the mirror so it is fresh when the internet drops.
 *
 * A no-op everywhere except the desktop shell (window.quinckle.station).
 */

import { API_BASE_URL } from '../constants/env';
import { subscribeChannel } from './realtime';
import { httpFetch } from './httpClient';
import { stationUrl, type StationPass } from './station';

type StationBridge = {
  configure(cfg: { apiBase: string; deviceToken: string }): Promise<unknown>;
  nudge(kind: 'menu' | 'settings' | 'sessions'): Promise<unknown>;
  status(): Promise<unknown>;
};

function bridge(): StationBridge | null {
  const w = (globalThis as any).window;
  return w?.quinckle?.isDesktop && w.quinckle.station ? (w.quinckle.station as StationBridge) : null;
}

/** Bills changed: the open-bills copy should refresh. */
const SESSION_EVENTS = [
  'new_order', 'session_started', 'session_ended', 'session_moved', 'session_merged',
  'payment_confirmed', 'cash_payment_collected', 'bill_printed',
  // So the kitchen's screen carries on exactly where it was.
  'item_served', 'item_ready', 'item_bumped', 'order_served',
];
/** What the menu or settings copy depends on. */
const MENU_EVENTS = ['kot_autoprint_changed', 'print_settings_changed', 'menu_updated', 'menu_availability', 'menu_stale', 'payment_methods_updated'];

let stopEvents: (() => void) | null = null;

/** Call when the device token / venue is known (or gone: pass nulls). */
export function syncStationHost(deviceToken: string | null, restaurantId: string | null): void {
  const st = bridge();
  if (!st) return;
  stopEvents?.();
  stopEvents = null;
  if (!deviceToken) return;
  st.configure({ apiBase: API_BASE_URL, deviceToken }).catch((err) => {
    console.warn('[station] configure failed', err?.message ?? err);
  });
  if (!restaurantId) return;
  const ch = `waiter:${restaurantId}`;
  const offs = [
    ...SESSION_EVENTS.map((e) => subscribeChannel(ch, e, () => { void st.nudge('sessions').catch(() => {}); })),
    ...MENU_EVENTS.map((e) => subscribeChannel(ch, e, () => { void st.nudge('menu').catch(() => {}); })),
  ];
  stopEvents = () => offs.forEach((off) => off());
}

/**
 * True on the Crew desktop that IS the main station. Its own requests then go
 * to 127.0.0.1, so billing on the counter PC keeps working even with the
 * Wi-Fi itself down (the Wi-Fi address disappears with it). Asks the station
 * on this machine directly, so it works with no network at all.
 */
/** Where this device reaches the station: the PC itself uses its own machine. */
export async function stationBase(p: StationPass): Promise<string> {
  return (await hostIsStation(p.lanPort!)) ? `http://127.0.0.1:${p.lanPort}` : stationUrl(p, '');
}

let selfCheck: { at: number; yes: boolean } | null = null;
export async function hostIsStation(port: number): Promise<boolean> {
  if (!bridge()) return false;
  if (selfCheck && Date.now() - selfCheck.at < 30_000) return selfCheck.yes;
  let yes = false;
  try {
    const res = await httpFetch(`http://127.0.0.1:${port}/health`, { method: 'GET' });
    const json = (await res.json().catch(() => null)) as { isStation?: boolean } | null;
    yes = json?.isStation === true;
  } catch (e) {
    if (__DEV__) console.log(`[station] self check failed: ${(e as Error)?.message}`);
  }
  if (__DEV__ && selfCheck?.yes !== yes) console.log(`[station] this PC is ${yes ? '' : 'not '}the main station`);
  selfCheck = { at: Date.now(), yes };
  return yes;
}
