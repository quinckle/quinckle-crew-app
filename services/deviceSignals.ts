/**
 * Tiny in-memory signals for device sign-in (docs/DEVICE_SIGNIN_PLAN.md in the
 * backend repo).
 *
 * - "order placed" lets auto-lock ("after every order") hand the device to the
 *   next person without every order screen knowing about locking.
 * - the notice is a one-line message the lock or login screen shows once,
 *   e.g. "This device was removed by the owner".
 */

type Listener = () => void;
const orderListeners = new Set<Listener>();

export function notifyOrderPlaced(): void {
  orderListeners.forEach((l) => {
    try { l(); } catch { /* a listener must never break an order */ }
  });
}

export function onOrderPlaced(l: Listener): () => void {
  orderListeners.add(l);
  return () => { orderListeners.delete(l); };
}

let notice: string | null = null;

export function setAuthNotice(text: string | null): void {
  notice = text;
}

/** Read the notice once; the next screen won't show it again. */
export function takeAuthNotice(): string | null {
  const n = notice;
  notice = null;
  return n;
}
