/**
 * The name staff use for an order. The full ref (DI-131226-HOT7K2-014) and the
 * S-XXXXXXXX stand-in stay in the system; nobody has to read them.
 */
export function shortOrderRef(sessionRef?: string | null, pickupToken?: string | null): string | null {
  if (pickupToken) return pickupToken;
  const m = /^([A-Z]+)-\d{6,8}-[A-Z0-9]+-(\d+)$/.exec(sessionRef ?? '');
  // A takeaway's ref has its own count, so it can differ from the token the
  // counter calls out. Showing it would name the wrong order.
  return m && m[1] !== 'TK' ? `${m[1]}-${Number(m[2])}` : null;
}

/** A settled bill goes by its invoice number; before that, DI-14 or TK-23. */
export function orderLabel(o: { invoiceNumber?: string | null; sessionRef?: string | null; pickupToken?: string | null }): string | null {
  return o.invoiceNumber || shortOrderRef(o.sessionRef, o.pickupToken);
}
