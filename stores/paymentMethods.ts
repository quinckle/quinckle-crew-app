/**
 * paymentMethods — Card on/off + the payment methods the owner created in
 * Partner (Zomato Pay, Paytm…), for the collect screen and the ledger.
 *
 * Kept on the device so the collect screen draws them instantly: the last
 * list is read from AsyncStorage at start, then refreshed in the background
 * whenever a screen asks (`refreshPaymentMethods`) and live when the owner
 * changes it (Ably `payment_methods_updated` on the waiter channel).
 * Fails safe: with nothing cached and no answer yet, Card shows and there
 * are no extra methods.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { crewPayments, type CrewPaymentMethods } from '../services/api';
import { subscribeChannel } from '../services/realtime';

const KEY = 'crew.paymentMethods.v1';
const EMPTY: CrewPaymentMethods = { card_enabled: true, methods: [] };

let state: CrewPaymentMethods = EMPTY;
let loadedFor: string | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
const getSnapshot = () => state;

/** React hook: the venue's methods (cached list first, fresh one when it lands). */
export function usePaymentMethods(): CrewPaymentMethods {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Name + colour of an owner method by id (ledger, success screen). */
export function venueMethodById(id: string | null | undefined) {
  return id ? state.methods.find(m => m.id === id) ?? null : null;
}

let inFlight: Promise<void> | null = null;
/** Re-read from the server; the cached list stays on screen meanwhile. */
export function refreshPaymentMethods(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const res = await crewPayments.methods();
      const next = res?.data;
      if (next && Array.isArray(next.methods)) {
        state = { card_enabled: next.card_enabled !== false, methods: next.methods };
        emit();
        void AsyncStorage.setItem(`${KEY}:${loadedFor ?? ''}`, JSON.stringify(state)).catch(() => {});
      }
    } catch { /* keep what we have */ } finally { inFlight = null; }
  })();
  return inFlight;
}

let offLive: (() => void) | null = null;
/**
 * Once per signed-in venue: show the cached list, fetch a fresh one, and
 * follow the owner's changes live. Safe to call on every screen mount.
 */
export function startPaymentMethods(restaurantId: string | null | undefined): void {
  if (!restaurantId) return;
  if (loadedFor === restaurantId) { void refreshPaymentMethods(); return; }
  loadedFor = restaurantId;
  state = EMPTY;
  emit();
  void AsyncStorage.getItem(`${KEY}:${restaurantId}`).then(raw => {
    if (!raw || loadedFor !== restaurantId) return;
    try {
      const cached = JSON.parse(raw) as CrewPaymentMethods;
      if (cached && Array.isArray(cached.methods)) { state = cached; emit(); }
    } catch { /* ignore a bad cache */ }
  }).catch(() => {});
  void refreshPaymentMethods();
  offLive?.();
  offLive = subscribeChannel(`waiter:${restaurantId}`, 'payment_methods_updated', () => { void refreshPaymentMethods(); });
}
