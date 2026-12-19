/**
 * Can this device reach the Quinckle cloud? Drives the "No internet" bar.
 *
 * No polling while things work: two cheap signals raise a suspicion, and only
 * then does a probe run.
 *   - an API request that fails at the network level (fetch threw), and
 *   - the realtime socket dropping (Ably 'disconnected' / 'suspended').
 * While suspicious, GET /api/v1/health every PROBE_MS. Two failed probes in a
 * row = offline (about 10 s, so a blip never flashes the bar). Any successful
 * request or probe, or the socket reconnecting, = online again.
 *
 * QR orders placed meanwhile wait in the cloud; the printer device prints them
 * on reconnect, with a LATE band (services/printer.ts).
 */

import { useSyncExternalStore } from 'react';
import { API_BASE_URL } from '../constants/env';
import { httpFetch } from '../services/httpClient';

const PROBE_MS = 5000;
const PROBE_TIMEOUT_MS = 4000;
const FAILS_TO_OFFLINE = 2;

export type Connectivity = {
  online: boolean;
  /** When the device went offline (ms), or null while online. */
  offlineSince: number | null;
  /** When it last came back (ms): the bar says "Back online" for a moment. */
  backAt: number | null;
};

let state: Connectivity = { online: true, offlineSince: null, backAt: null };
const listeners = new Set<() => void>();
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let fails = 0;

function set(next: Connectivity) {
  if (__DEV__ && next.online !== state.online) console.log(`[station] connectivity: ${next.online ? 'ONLINE' : 'OFFLINE'}`);
  state = next;
  listeners.forEach((l) => l());
}

function goOnline() {
  fails = 0;
  stopProbe();
  if (!state.online) set({ online: true, offlineSince: null, backAt: Date.now() });
}

function goOffline() {
  if (state.online) set({ online: false, offlineSince: Date.now(), backAt: null });
}

function stopProbe() {
  if (probeTimer) clearTimeout(probeTimer);
  probeTimer = null;
}

async function probeOnce(): Promise<boolean> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(); reject(new Error('timeout')); }, PROBE_TIMEOUT_MS);
  });
  try {
    // Any HTTP answer means the cloud is reachable (even a 5xx is "online").
    // httpFetch, not fetch: on the desktop a plain fetch is blocked by CORS
    // and would read as "no internet". The race covers a client that ignores
    // the abort signal.
    await Promise.race([httpFetch(`${API_BASE_URL}/api/v1/health`, { method: 'GET', signal: ctrl.signal }), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function scheduleProbe(delay: number) {
  if (probeTimer) return;
  probeTimer = setTimeout(async () => {
    probeTimer = null;
    if (await probeOnce()) {
      goOnline();
      return;
    }
    fails += 1;
    if (fails >= FAILS_TO_OFFLINE) goOffline();
    scheduleProbe(PROBE_MS);
  }, delay);
}

/** A request failed before any response came back. */
export function reportNetworkFailure(): void {
  scheduleProbe(0);
}

/** A request got a response: the cloud is reachable. */
export function reportNetworkOk(): void {
  if (!state.online || probeTimer) goOnline();
}

/** Ably connection state for any channel. */
export function reportRealtimeState(current: string): void {
  if (current === 'connected') reportNetworkOk();
  else if (current === 'disconnected' || current === 'suspended') scheduleProbe(0);
}

export function getConnectivity(): Connectivity {
  return state;
}

export function subscribeConnectivity(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useConnectivity(): Connectivity {
  return useSyncExternalStore(subscribeConnectivity, getConnectivity, getConnectivity);
}
