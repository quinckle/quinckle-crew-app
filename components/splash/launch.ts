import { useSyncExternalStore } from 'react';
import type { View } from 'react-native';

/**
 * Shared by the launch screen and the floor screen: whether the launch has finished, and
 * where the floor screen's header logo sits, so the splash logo can land on it.
 */
let introDone = false;
let done = false;
let logo: View | null = null;
const listeners = new Set<() => void>();

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

export function finishIntro() {
  if (introDone) return;
  introDone = true;
  listeners.forEach(fn => fn());
}

/** True once the logo stands still. The first screen is built from here on. */
export function useIntroDone(): boolean {
  return useSyncExternalStore(subscribe, () => introDone, () => introDone);
}

export function finishLaunch() {
  if (done) return;
  done = true;
  introDone = true;
  listeners.forEach(fn => fn());
}

/** True once the splash is gone. Anything that pops up by itself waits for it. */
export function useLaunchDone(): boolean {
  return useSyncExternalStore(subscribe, () => done, () => done);
}

export function setHomeLogo(view: View | null) { logo = view; }
export function getHomeLogo(): View | null { return logo; }
