/**
 * The line between this device and the venue's main station.
 *
 * Each device keeps one request open to the PC over the Wi-Fi (GET /v1/events).
 * The PC answers the moment something happens: it lost the internet and is now
 * the till, an order was placed, a dish was served, the internet is back. Its
 * events go to the same handlers the cloud's do (services/realtime.ts), so the
 * kitchen screen, the floor and the printers work as they do online.
 *
 * Nothing here talks to the cloud, so it costs the server nothing.
 */
import { AppState } from 'react-native';
import { getConnectivity, subscribeConnectivity } from '../stores/connectivity';
import { lanFetch } from './lan';
import { dispatchStationEvent, setStationLink } from './realtime';
import {
  loadStationPass, markStationReachable, setStationAddress, setStationServing, stationServing, stationUrl, subscribeStation, usableStation,
  type StationPass,
} from './station';
import { stationBase } from './stationHost';

/** The PC holds a quiet request for 20 s. */
const HOLD_TIMEOUT_MS = 27_000;
const HEALTH_TIMEOUT_MS = 3_000;
/** Away from the venue the PC never answers; don't keep the radio busy. */
const AWAY_RETRY_MS = 60_000;
const SEARCH_EVERY_MS = 60_000;
const REFRESH_EVERY_MS = 10 * 60_000;

type Reply = {
  ok: boolean; error?: string; serving: boolean; boot: string; seq: number; reset: boolean;
  events: { seq: number; channels: string[]; event: string; data: unknown }[];
};

/** Can this device use the cloud for tables and bills right now? */
export function cloudIsTill(): boolean {
  return getConnectivity().online && !stationServing();
}

let run = 0;
let wake: (() => void) | null = null;
/** The PC is known to be this venue's, so it may be shown the pass. */
let trusted: string | null = null;
let searchedAt = 0;
let refreshedAt = 0;

const pause = (ms: number) => new Promise<void>((resolve) => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); wake = null; resolve(); }
  wake = done;
});

async function isOurStation(base: string, restaurantId: string): Promise<boolean> {
  try {
    const { json } = await lanFetch(`${base}/health`, { timeoutMs: HEALTH_TIMEOUT_MS });
    return json?.restaurantId === restaurantId;
  } catch { return false; }
}

/**
 * The router gave the PC another address (a restart does that), and without
 * internet nobody can say which. Ask every address next to the old one.
 */
async function search(p: StationPass): Promise<void> {
  const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(p.lanAddress ?? '');
  if (!m || Date.now() - searchedAt < SEARCH_EVERY_MS) return;
  searchedAt = Date.now();
  const all = Array.from({ length: 254 }, (_, i) => `${m[1]}.${i + 1}`);
  for (let i = 0; i < all.length; i += 32) {
    const found = (await Promise.all(all.slice(i, i + 32).map(async (ip) =>
      (await isOurStation(stationUrl({ ...p, lanAddress: ip }, ''), p.restaurantId)) ? ip : null))).find(Boolean);
    if (found) { setStationAddress(found); return; }
  }
}

/** Both sides may have changed while this device was not listening. */
function reloadScreens() {
  dispatchStationEvent('kitchen', 'tickets_changed', { reason: 'station' });
  dispatchStationEvent('kitchen', 'print_nudge', {});
  dispatchStationEvent('partner', 'print_nudge', {});
  dispatchStationEvent('waiter', 'session_started', { reason: 'station' });
  dispatchStationEvent('waiter', 'item_served', { reason: 'station' });
}

async function listen(me: number, refreshPass: () => Promise<void>) {
  let seq = 0;
  let boot = '';
  let fails = 0;
  await loadStationPass();
  while (me === run) {
    const p = usableStation();
    if (!p) { await pause(AWAY_RETRY_MS); continue; }
    try {
      const base = await stationBase(p);
      if (trusted !== base) {
        if (!(await isOurStation(base, p.restaurantId))) throw new Error('not our station');
        trusted = base;
      }
      const q = `since=${seq}&boot=${encodeURIComponent(boot)}&serving=${stationServing() ? 1 : 0}`;
      const { status, json } = await lanFetch(`${base}/v1/events?${q}`, { headers: { 'X-Station-Pass': p.pass }, timeoutMs: HOLD_TIMEOUT_MS });
      if (me !== run) return;
      const r = json as Reply | null;
      if (status !== 200 || !r?.ok) {
        // A pass it no longer takes, or a station from before live updates.
        if (status === 401 && getConnectivity().online) await refreshPass();
        await pause(AWAY_RETRY_MS);
        continue;
      }
      fails = 0;
      markStationReachable(true);
      const missed = r.reset && boot !== '' && r.serving;
      const moved = r.serving !== stationServing();
      seq = r.seq;
      boot = r.boot;
      if (moved) setStationServing(r.serving);
      else if (missed) reloadScreens();
      for (const e of r.events) for (const kind of e.channels) dispatchStationEvent(kind, e.event, e.data);
    } catch {
      if (me !== run) return;
      fails += 1;
      trusted = null;
      const { online } = getConnectivity();
      if (fails >= 2) markStationReachable(false);
      if (fails >= 3) {
        // The PC is gone. With internet of our own the cloud is the next best.
        if (online && stationServing()) setStationServing(false);
        if (!online || stationServing()) await search(p);
        else if (Date.now() - refreshedAt > REFRESH_EVERY_MS) { refreshedAt = Date.now(); await refreshPass(); }
      }
      await pause(online && fails > 5 ? AWAY_RETRY_MS : Math.min(1000 * fails, 5000));
    }
  }
}

/** Keep the line open while this device is in use. Returns the stop function. */
export function startStationLink(refreshPass: () => Promise<void>): () => void {
  const me = ++run;
  let serving = stationServing();
  const onChange = () => {
    if (stationServing() === serving) return;
    serving = !serving;
    setStationLink(serving);
    reloadScreens();
  };
  const offStation = subscribeStation(() => { onChange(); wake?.(); });
  // Lost the internet, or opened the app again: look for the PC now.
  let wasOnline = getConnectivity().online;
  const offNet = subscribeConnectivity(() => {
    const { online } = getConnectivity();
    if (online !== wasOnline) { wasOnline = online; wake?.(); }
  });
  const app = AppState.addEventListener('change', (s) => { if (s === 'active') wake?.(); });
  void listen(me, refreshPass);
  return () => {
    if (run === me) run += 1;
    offStation(); offNet(); app.remove(); wake?.();
    setStationLink(false);
  };
}
