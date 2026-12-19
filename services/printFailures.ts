/**
 * Kitchen tickets that did not come out of the printer, until they do.
 *
 * A print someone taps for has its own overlay with Retry. Tickets that print
 * by themselves had nothing: a failed one was only retried on the next drain,
 * and nobody in the kitchen knew an order was waiting. PrintFailedBar shows
 * this list with a Reprint button.
 *
 * In memory only: after a restart the server queue hands unprinted tickets back.
 */

import { useSyncExternalStore } from 'react';

export interface PrintFailure {
  /** The print's de-dupe key, so a later success on any path clears it. */
  key: string;
  /** "Table 5", "Takeaway TK-23". */
  label: string;
  printerId?: string;
  /** Prints it again. Resolves false when it failed again. */
  retry: () => Promise<boolean>;
}

let failures: PrintFailure[] = [];
let retrying = false;
let snapshot = { failures, retrying };
const listeners = new Set<() => void>();

function emit() {
  snapshot = { failures, retrying };
  listeners.forEach((l) => l());
}

export function reportPrintFailure(failure: PrintFailure): void {
  // Keep its place in the list: the oldest ticket is reprinted first.
  const at = failures.findIndex((f) => f.key === failure.key);
  failures = at >= 0 ? failures.map((f, i) => (i === at ? failure : f)) : [...failures, failure];
  emit();
}

export function clearPrintFailure(key: string): void {
  if (!failures.some((f) => f.key === key)) return;
  failures = failures.filter((f) => f.key !== key);
  emit();
}

/** Dismissed by staff, signed out, or the printers are no longer ours. */
export function clearAllPrintFailures(): void {
  if (failures.length === 0) return;
  failures = [];
  emit();
}

/** Drop tickets for printers this device no longer drives. */
export function keepPrintFailuresFor(printerIds: (string | undefined)[]): void {
  const next = failures.filter((f) => printerIds.includes(f.printerId));
  if (next.length === failures.length) return;
  failures = next;
  emit();
}

/**
 * Reprint everything on the list, oldest first. After one failure the other
 * tickets for that printer are skipped, so a dead printer costs one wait
 * rather than one per ticket; other printers still get theirs.
 */
export async function retryPrintFailures(): Promise<void> {
  if (retrying) return;
  retrying = true;
  emit();
  const dead = new Set<string | undefined>();
  try {
    for (const f of [...failures]) {
      if (dead.has(f.printerId) || !failures.some((x) => x.key === f.key)) continue;
      const ok = await f.retry().catch(() => false);
      if (ok) clearPrintFailure(f.key);
      else dead.add(f.printerId);
    }
  } finally {
    retrying = false;
    emit();
  }
}

export function getPrintFailures() {
  return snapshot;
}

export function usePrintFailures() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getPrintFailures,
    getPrintFailures,
  );
}
