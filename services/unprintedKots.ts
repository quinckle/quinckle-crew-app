/**
 * "KOT not printed": tickets no printer in the venue has put on paper 30 s
 * after the order, whoever holds the printer.
 *
 * printFailures covers a print that failed on THIS device. This covers the
 * silent case: the printer's device is asleep, offline, killed or out of
 * reach, so it never even tried. Every Crew device asks the server 35 s after
 * it hears a new order, then every 15 s while anything is owed, and on return
 * to the app. Retry wakes the printer's device (printerApi.nudge); nothing is
 * re-queued, so nothing prints twice.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { printerApi } from './api';
import { subscribeChannel } from './realtime';

export interface UnprintedKot { order_id: string; label: string; placed_at: string }

const FIRST_CHECK_MS = 35_000;
const RECHECK_MS = 15_000;

let orders: UnprintedKot[] = [];
let printerName: string | null = null;
let nudging = false;
/** Closed by staff: stays hidden until a new ticket joins the list. */
let dismissed = new Set<string>();
let snapshot: { orders: UnprintedKot[]; printerName: string | null; nudging: boolean } = { orders, printerName, nudging };
const listeners = new Set<() => void>();

function emit() {
  const shown = orders.filter((o) => !dismissed.has(o.order_id));
  snapshot = { orders: shown, printerName, nudging };
  listeners.forEach((l) => l());
}

let timer: ReturnType<typeof setTimeout> | null = null;
let timerAt = 0;
/** When each heard order's first check is due. */
let dues: number[] = [];
let checking = false;
let watchers = 0;

/** Arm the timer for the earliest thing due: an order's first check, or the recheck. */
function arm() {
  const now = Date.now();
  dues = dues.filter((t) => t > now);
  const next = Math.min(...dues, orders.length > 0 ? now + RECHECK_MS : Infinity);
  if (!Number.isFinite(next) || watchers === 0) return;
  if (timer && timerAt <= next) return;
  if (timer) clearTimeout(timer);
  timerAt = next;
  timer = setTimeout(() => { timer = null; void check(); }, Math.max(0, next - now));
}

export async function check(): Promise<void> {
  if (checking || watchers === 0) return;
  checking = true;
  try {
    const r = await printerApi.unprinted();
    orders = r?.data?.orders ?? [];
    printerName = r?.data?.printer_name ?? null;
    // Forget closed tickets that are no longer owed.
    dismissed = new Set([...dismissed].filter((id) => orders.some((o) => o.order_id === id)));
    emit();
  } catch { /* offline: the No internet strip says so; the recheck tries again */ }
  finally {
    checking = false;
    arm();
  }
}

/** Ask the printer's device to print now, then look again. */
export async function nudgeUnprinted(): Promise<void> {
  if (nudging) return;
  nudging = true; emit();
  try { await printerApi.nudge(); } catch { /* the next check shows it is still owed */ }
  setTimeout(() => { nudging = false; emit(); void check(); }, 4_000);
}

export function dismissUnprinted(): void {
  orders.forEach((o) => dismissed.add(o.order_id));
  emit();
}

/**
 * Watch one venue channel (waiter:<id> on staff screens, kitchen:<id> on a
 * Kitchen tablet). Returns the unsubscribe for useEffect.
 */
export function watchUnprintedKots(channel: string): () => void {
  watchers += 1;
  void check();
  const offOrder = subscribeChannel(channel, 'new_order', () => { dues.push(Date.now() + FIRST_CHECK_MS); arm(); });
  const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void check(); });
  return () => {
    watchers -= 1;
    offOrder(); sub.remove();
    if (watchers === 0) {
      if (timer) clearTimeout(timer);
      timer = null; dues = [];
      orders = []; dismissed = new Set(); emit();
    }
  };
}

export function useUnprintedKots() {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => snapshot,
    () => snapshot,
  );
}
