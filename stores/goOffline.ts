/**
 * goOffline — has this phone's staffer switched themselves offline?
 *
 * A crew member who steps out taps Go offline on the Menu screen. While
 * offline the backend sends them no order / call / payment pushes, this store
 * mutes every in-app sound and banner (via stores/offShift), and
 * components/offline/OfflineGate covers the whole app with the "You're
 * offline" screen until they hold to come back. Attendance is untouched.
 *
 * The backend decides; this mirrors GET /api/crew/me/offline. Fails open: on
 * any error the phone stays (or becomes) online.
 *
 * It also carries the one-shot transition animation (`transition`), because
 * the hold button that starts it lives in the Menu sheet while the animation
 * has to cover the whole app.
 */

import { useSyncExternalStore } from 'react';
import { crewOffline, type MyOffline } from '../services/api';
import { setOfflineMuted } from './offShift';
import { cancelOfflineReminders, scheduleOfflineReminders } from '../services/offlineReminder';

export type OfflineTransition = {
  kind: 'off' | 'on';
  /** Centre of the button that was held, in window coordinates. */
  x: number;
  y: number;
  /** Bumps on every start so the overlay restarts even for the same kind. */
  key: number;
  /** The server's answer, applied when the animation swaps the screens. */
  data: MyOffline;
};

type State = {
  data: MyOffline;
  transition: OfflineTransition | null;
};

const ONLINE: MyOffline = { offline: false, since: null, online: [], offlineOthers: [] };

let state: State = { data: ONLINE, transition: null };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  const prevOffline = state.data.offline;
  state = { ...state, ...next };
  if (next.data && next.data.offline !== prevOffline) {
    setOfflineMuted(next.data.offline);
    if (next.data.offline) void scheduleOfflineReminders(next.data.since);
    else void cancelOfflineReminders();
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

const getData = () => state.data;
const getTransition = () => state.transition;

export function useGoOffline(): MyOffline {
  return useSyncExternalStore(subscribe, getData, getData);
}

export function useOfflineTransition(): OfflineTransition | null {
  return useSyncExternalStore(subscribe, getTransition, getTransition);
}

export function isOffline(): boolean {
  return state.data.offline;
}

let inFlight: Promise<void> | null = null;

/** Re-read from the backend. Keeps the last answer on error. */
export function refreshGoOffline(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const res = await crewOffline.get();
      // Don't flip the screen under a running animation; it applies its own result.
      if (res?.success && res.data && !state.transition) set({ data: res.data });
    } catch {
      // Older backend (404) or no network: keep what we had.
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Apply a server answer (after a successful PUT). */
export function applyGoOffline(data: MyOffline): void {
  set({ data });
}

let seq = 0;
export function startOfflineTransition(kind: 'off' | 'on', x: number, y: number, data: MyOffline): void {
  set({ transition: { kind, x, y, key: ++seq, data } });
}

export function endOfflineTransition(): void {
  set({ transition: null });
}

/** Forget on logout so the next person starts online. */
export function resetGoOffline(): void {
  set({ data: ONLINE, transition: null });
}
