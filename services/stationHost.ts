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
];
/** What the menu or settings copy depends on. */
const MENU_EVENTS = ['menu_updated', 'menu_availability', 'menu_stale', 'payment_methods_updated'];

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
