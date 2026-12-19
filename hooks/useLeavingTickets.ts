/**
 * Keeps a ticket on the kitchen screen a moment after it leaves the queue, so
 * the card can show "All served" and fade instead of vanishing.
 *
 * A ticket starts leaving the moment every line on it is served (the waiter's
 * last tap), or when it drops out of the queue: as 'served' if all its lines
 * were served, otherwise 'gone' (cancelled, moved), which only fades.
 *
 * A waiter can undo the last serve. A ticket that is back in the queue with a
 * line unserved stops leaving (or comes out of hiding) at once.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Leave } from '../components/kitchen/TicketMasonry';
import type { KitchenTicket } from '../services/api';

const allServed = (t: KitchenTicket) => t.items.length > 0 && t.items.every((i) => i.served === true);

export function useLeavingTickets(tickets: KitchenTicket[] | null, scope: string) {
  const [leaving, setLeaving] = useState<Record<string, { ticket: KitchenTicket; how: Leave }>>({});
  // Finished leaving but the queue has not dropped them yet.
  const [hidden, setHidden] = useState<string[]>([]);
  const last = useRef<Map<string, KitchenTicket> | null>(null);
  const lastScope = useRef(scope);

  useEffect(() => {
    // A different tab is a different list: nothing there is leaving.
    if (lastScope.current !== scope) {
      lastScope.current = scope;
      last.current = null;
      setLeaving({});
      setHidden([]);
    }
    if (!tickets) return;
    const now = new Map(tickets.map((t) => [t.order_id, t]));
    const before = last.current;
    last.current = now;
    // Back with a line unserved: an undo. It belongs on screen again.
    const reopened = (id: string) => { const t = now.get(id); return !!t && !allServed(t); };
    setHidden((prev) => (prev.every((id) => now.has(id) && !reopened(id)) ? prev : prev.filter((id) => now.has(id) && !reopened(id))));
    setLeaving((prev) => {
      let next = prev;
      for (const id of Object.keys(prev)) {
        if (!reopened(id)) continue;
        if (next === prev) next = { ...prev };
        delete next[id];
      }
      const add = (t: KitchenTicket, how: Leave) => {
        if (next[t.order_id]) return;
        if (next === prev) next = { ...prev };
        next[t.order_id] = { ticket: t, how };
      };
      if (before) for (const [id, t] of before) if (!now.has(id)) add(t, allServed(t) ? 'served' : 'gone');
      for (const t of tickets) if (allServed(t)) add(t, 'served');
      return next;
    });
  }, [tickets, scope]);

  const done = useCallback((id: string) => {
    setLeaving((prev) => { const { [id]: _, ...rest } = prev; return rest; });
    setHidden((prev) => (last.current?.has(id) ? [...prev, id] : prev));
  }, []);

  // Still in the queue first, then the ones on their way out; oldest first.
  const shown = tickets === null ? null : [
    ...tickets.filter((t) => !hidden.includes(t.order_id) && !leaving[t.order_id]),
    ...Object.values(leaving).map((l) => l.ticket),
  ].sort((a, b) => a.placed_at.localeCompare(b.placed_at));

  const how: Record<string, Leave> = {};
  for (const [id, l] of Object.entries(leaving)) how[id] = l.how;
  return { shown, leaving: how, done };
}
