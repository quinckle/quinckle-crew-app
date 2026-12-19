/**
 * What the floor screen knows that the More page shows: the venue's Google
 * review link and how many cash-collection requests are waiting. The floor
 * header carries only the area picker and ☰ now, so these live behind More;
 * ☰ gets a dot while cash requests wait.
 */
import { useSyncExternalStore } from 'react';

export type ReviewTarget = { url: string; name: string; logoUrl: string | null };
type State = { review: ReviewTarget | null; pendingCash: number };

let state: State = { review: null, pendingCash: 0 };
const listeners = new Set<() => void>();

export function setFloorActions(patch: Partial<State>): void {
  const next = { ...state, ...patch };
  if (next.review === state.review && next.pendingCash === state.pendingCash) return;
  state = next;
  listeners.forEach((cb) => cb());
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const get = () => state;

export function useFloorActions(): State {
  return useSyncExternalStore(subscribe, get, get);
}
