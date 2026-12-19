/**
 * Offline billing on the main station (STATION.md §4–§6).
 *
 * Used only while the internet is down. The station keeps one ledger:
 * the cloud's open bills (copied in the first time billing touches them)
 * plus everything opened here. Every change is written to the ledger AND the
 * outbox in one go, so a crash can never leave a bill the cloud will not hear
 * about. Prices come from the mirrored menu; totals from pricing-core.js,
 * which is the cloud's own maths.
 *
 * Answers use the same shapes as the cloud's Crew API, so the Crew app can
 * show them with the screens it already has.
 *
 * Offline on purpose: dine-in, orders, bill, cash/UPI/card/owner methods,
 * close. Needs internet: discounts, tips, Due (khata), cancels after the
 * bill, moves/merges, takeaway and delivery.
 */
const { randomUUID } = require('node:crypto');
const { priceBill } = require('./pricing-core');

class BillingError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const OFFLINE_METHODS = new Set(['CASH', 'UPI_DIRECT', 'CARD', 'OTHER']);

/** STATION.md §8: warn from day 8, no new tables after day 10. */
const DAY_MS = 24 * 60 * 60_000;
const WARN_AFTER_DAYS = 7;
const LOCK_AFTER_DAYS = 10;

const stId = () => `st_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
const num = (v) => (v == null ? 0 : Number(v));

/** Indian financial year for a date: 2026-12-10 → "2026-27". */
function financialYear(d) {
  const y = d.getFullYear();
  const start = d.getMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Same rule as the cloud's utils/channel.ts chargeApplies, for dine-in. */
function chargeAppliesDineIn(c) {
  const list = Array.isArray(c.channels) ? c.channels : [];
  if (list.length > 0) return list.includes('DINE_IN');
  const scope = c.scope ?? 'BOTH';
  return scope === 'BOTH' || scope === 'DINE_IN';
}

function createBilling(store, { now = () => new Date(), offlineSince = () => null } = {}) {
  /** How long the station has been the till, and what that allows. */
  function limits() {
    const since = offlineSince();
    const days = since ? Math.floor((now().getTime() - since) / DAY_MS) : 0;
    return { offlineDays: days, warning: days >= WARN_AFTER_DAYS, locked: days >= LOCK_AFTER_DAYS };
  }

  const snapshot = () => {
    const s = store.get('snapshot')?.value;
    if (!s) throw new BillingError('NO_SNAPSHOT', 503);
    return s;
  };

  function ledger() {
    // Counters outlive the ledger, which is cleared after every upload: the
    // next outage carries on from the last number, never from 1.
    return store.get('ledger')?.value ?? { sessions: {}, counters: store.get('counters')?.value ?? {}, imported: {}, applied: {} };
  }

  /**
   * The next bill number in this PC's own series, e.g. S1/26-27/000142 (GST
   * allows 16 characters). Starts after the highest the cloud has seen, so a
   * reinstalled app does not repeat one.
   */
  function issueNumber(l, s) {
    const d = now();
    const fy = financialYear(d);
    const { billPrefix, lastBills } = snapshot();
    const key = `bill:${billPrefix}:${fy}`;
    l.counters[key] = Math.max(l.counters[key] ?? 0, lastBills?.[fy] ?? 0) + 1;
    s.invoiceNumber = `${billPrefix}/${fy.slice(2)}/${String(l.counters[key]).padStart(6, '0')}`;
    s.invoiceFinancialYear = fy;
    s.invoiceIssuedAt = d.toISOString();
  }

  /** Offline KOTs count per day: S-1, S-2… */
  function nextKot(l) {
    const d = now();
    const key = `kot:${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    for (const k of Object.keys(l.counters)) if (k.startsWith('kot') && k !== key) delete l.counters[k];
    l.counters[key] = (l.counters[key] ?? 0) + 1;
    return `S-${l.counters[key]}`;
  }

  /**
   * Copy in the cloud's open bills the station has not seen yet. Cloud bills
   * keep their ids; the cloud's prices and payments are carried as they were.
   */
  function withImports(l) {
    const open = store.get('openSessions')?.value?.sessions ?? [];
    for (const s of open) {
      if (l.imported[s.id] || l.sessions[s.id]) continue;
      l.imported[s.id] = true;
      l.sessions[s.id] = {
        id: s.id,
        origin: 'cloud',
        tableId: s.tableId ?? s.table?.id ?? null,
        tableNumber: s.table?.tableNumber ?? null,
        partySlot: s.partySlot ?? 1,
        sessionRef: s.sessionRef ?? null,
        openedAt: s.openedAt,
        status: 'ACTIVE',
        customerName: s.customerName ?? null,
        customerPhone: s.customerPhone ?? null,
        coverCount: s.coverCount ?? null,
        orders: (s.orders ?? []).filter((o) => o.status !== 'CANCELLED').map((o) => ({
          id: o.id,
          kot: o.dailyOrderNumber != null ? String(o.dailyOrderNumber) : null,
          placedAt: o.createdAt,
          placedBy: o.placedBy ?? null,
          status: o.status,
          items: (o.items ?? []).filter((i) => i.itemStatus !== 'CANCELLED').map((i) => ({
            id: i.id,
            menuItemId: i.menuItemId,
            name: i.name,
            qty: i.quantity,
            unitPrice: num(i.unitPrice),
            note: i.notes ?? null,
            modifiersSummary: i.modifiersSummary ?? null,
            selectedModifiers: i.selectedModifiers ?? null,
            served: !!i.served,
          })),
        })),
        payments: (s.payments ?? [])
          .filter((p) => p.status === 'CONFIRMED' || p.status === 'CAPTURED')
          .map((p) => ({ id: p.id, method: p.method, amount: num(p.amount), at: p.confirmedAt ?? p.createdAt, by: p.confirmedBy ?? null, cloud: true })),
        invoiceNumber: s.invoiceNumber ?? null,
        invoiceIssuedAt: s.invoiceIssuedAt ?? null,
      };
    }
    return l;
  }

  /** Write the ledger and its outbox event together: all or nothing. */
  function commit(l, type, payload) {
    store.tx(() => {
      store.put('ledger', l);
      store.record({ id: stId(), type, at: now().toISOString(), payload });
    });
  }

  function getSession(l, sessionId) {
    const s = l.sessions[sessionId];
    if (!s) throw new BillingError('SESSION_NOT_FOUND', 404);
    return s;
  }

  // ── menu ──────────────────────────────────────────────────────────────────

  function menuIndex() {
    const idx = new Map();
    for (const cat of snapshot().menu ?? []) for (const it of cat.items ?? []) idx.set(it.id, it);
    return idx;
  }

  /** Price one line from the mirrored menu, modifiers included. */
  function priceLine(menu, line) {
    const item = menu.get(line.item_id);
    if (!item) throw new BillingError('ITEM_NOT_FOUND', 404);
    if (item.isAvailable === false) throw new BillingError('ITEM_UNAVAILABLE', 409);
    const qty = Math.floor(Number(line.qty));
    if (!(qty >= 1 && qty <= 99)) throw new BillingError('BAD_QTY');

    const picks = Array.isArray(line.selectedModifiers) ? line.selectedModifiers : [];
    const groups = (item.modifierGroups ?? []).filter((g) => g.isActive !== false);
    let adj = 0;
    const chosen = [];
    for (const g of groups) {
      const mine = picks.filter((p) => p.groupId === g.id);
      if (mine.length < (g.minSelections ?? 0)) throw new BillingError('MODIFIER_REQUIRED');
      if (g.maxSelections && mine.length > g.maxSelections) throw new BillingError('MODIFIER_TOO_MANY');
      for (const p of mine) {
        const opt = (g.options ?? []).find((o) => o.id === p.optionId && o.isAvailable !== false);
        if (!opt) throw new BillingError('MODIFIER_NOT_FOUND');
        adj += num(opt.priceAdjustment);
        chosen.push({ groupId: g.id, groupName: g.name, optionId: opt.id, optionName: opt.name, priceAdjustment: num(opt.priceAdjustment) });
      }
    }
    if (picks.some((p) => !groups.some((g) => g.id === p.groupId))) throw new BillingError('MODIFIER_GROUP_NOT_FOUND');

    return {
      id: stId(),
      menuItemId: item.id,
      name: item.name,
      qty,
      unitPrice: num(item.price) + adj,
      note: typeof line.note === 'string' && line.note.trim() ? line.note.trim().slice(0, 200) : null,
      modifiersSummary: chosen.length ? chosen.map((c) => c.optionName).join(', ') : null,
      selectedModifiers: chosen.length ? chosen : null,
      served: false,
    };
  }

  // ── pricing ───────────────────────────────────────────────────────────────

  /** The whole bill, priced like the cloud's receipt (wholeSession). */
  function priceSession(s) {
    const snap = snapshot();
    const menu = menuIndex();
    let subtotal = 0;
    const taxableItems = [];
    for (const o of s.orders) {
      for (const it of o.items) {
        const value = it.unitPrice * it.qty;
        subtotal += value;
        const m = menu.get(it.menuItemId);
        taxableItems.push({ taxableValue: value, taxRatePercent: m?.taxRatePercent ?? null, taxCategory: m?.taxCategory ?? null });
      }
    }
    const charges = (snap.charges ?? [])
      .filter((c) => c.isActive !== false && chargeAppliesDineIn(c))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    return priceBill(
      { subtotal, taxableItems },
      {
        taxConfig: snap.taxConfig ?? null,
        // A charge typed per bill needs the biller; offline it bills nothing.
        charges: subtotal > 0 ? charges : [],
        overrideByCharge: new Map(),
        carriesSessionCharges: true,
        coverCount: s.coverCount ?? null,
      },
    );
  }

  const paidOf = (s) => s.payments.reduce((a, p) => a + p.amount, 0);

  // ── reads ─────────────────────────────────────────────────────────────────

  function tables() {
    const l = withImports(ledger());
    const active = Object.values(l.sessions).filter((s) => s.status === 'ACTIVE');
    return (snapshot().tables ?? []).map((t) => {
      const tid = t.table_id ?? t.id;
      const mine = active.filter((s) => s.tableId === tid);
      const first = mine[0];
      const price = first ? priceSession(first) : null;
      const items = first ? first.orders.flatMap((o) => o.items) : [];
      return {
        table_id: tid,
        table_number: t.table_number ?? t.tableNumber,
        capacity: t.capacity ?? 0,
        status: first ? 'occupied' : t.status === 'offline' ? 'offline' : 'available',
        session_id: first?.id ?? null,
        occupied_since: first?.openedAt ?? null,
        customer_name: first?.customerName ?? null,
        customer_phone: first?.customerPhone ?? null,
        bill_subtotal: price?.subtotal ?? 0,
        bill_tax: price?.tax.amount ?? 0,
        bill_total: price?.total ?? 0,
        items_served: items.filter((i) => i.served).length,
        items_total: items.length,
        payment_settled: first ? paidOf(first) >= (price?.total ?? 0) && items.length > 0 : false,
        bill_printed: !!first?.invoiceNumber,
        max_parties: t.max_parties ?? 1,
        offline: true,
      };
    });
  }

  function bill(sessionId) {
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    const p = priceSession(s);
    const paid = paidOf(s);
    return {
      session_id: s.id,
      session_ref: s.sessionRef ?? s.id.slice(-6).toUpperCase(),
      table_number: s.tableNumber,
      party_slot: s.partySlot,
      status: s.status === 'ACTIVE' ? (paid >= p.total && p.total > 0 ? 'paid' : 'active') : 'closed',
      started_at: s.openedAt,
      customer_name: s.customerName,
      customer_phone: s.customerPhone,
      invoice_number: s.invoiceNumber,
      invoice_issued_at: s.invoiceIssuedAt,
      tax_lines: p.taxLines,
      orders: s.orders.map((o) => ({
        order_id: o.id,
        kot: o.kot,
        placed_at: o.placedAt,
        ordered_by: o.placedBy ? { name: o.placedBy } : null,
        status: 'received',
        order_total: o.items.reduce((a, i) => a + i.unitPrice * i.qty, 0),
        items: o.items.map((i) => ({
          item_id: i.id,
          menu_item_id: i.menuItemId,
          name: i.name,
          qty: i.qty,
          price: i.unitPrice,
          item_status: 'pending',
          served: i.served,
          note: i.note,
          modifiers_summary: i.modifiersSummary,
          selected_modifiers: i.selectedModifiers?.map((m) => ({ groupId: m.groupId, optionId: m.optionId })) ?? [],
        })),
      })),
      session_total: p.subtotal,
      tax_rate: p.tax.rate,
      tax_total: p.tax.amount,
      charge_lines: p.charges.filter((c) => c.amount > 0).map((c) => ({ id: c.id, name: c.name, amount: c.amount })),
      service_charge_total: p.chargesTotal,
      discount_total: 0,
      tip_total: 0,
      round_off: p.roundOff,
      total_payable: p.total,
      paid_total: paid,
      balance_due: Math.max(0, p.total - paid),
      breakdown: {
        subtotal: p.subtotal, discount: 0, chargesTotal: p.chargesTotal, taxRate: p.tax.rate,
        taxAmount: p.tax.amount, tip: 0, roundOff: p.roundOff, total: p.total, currency: 'INR',
      },
      offline: true,
    };
  }

  // ── writes ────────────────────────────────────────────────────────────────

  function openSession({ tableId, staff }) {
    // Past the limit, open bills can still be finished, but nothing new starts.
    if (limits().locked) throw new BillingError('OFFLINE_TOO_LONG', 423);
    const l = withImports(ledger());
    const table = (snapshot().tables ?? []).find((t) => (t.table_id ?? t.id) === tableId);
    if (!table) throw new BillingError('TABLE_NOT_FOUND', 404);
    if (Object.values(l.sessions).some((s) => s.status === 'ACTIVE' && s.tableId === tableId)) {
      throw new BillingError('TABLE_OCCUPIED', 409);
    }
    const at = now().toISOString();
    const s = {
      id: stId(),
      origin: 'station',
      tableId,
      tableNumber: table.table_number ?? table.tableNumber,
      partySlot: 1,
      sessionRef: null,
      openedAt: at,
      openedBy: staff.id,
      status: 'ACTIVE',
      customerName: null,
      customerPhone: null,
      coverCount: null,
      orders: [],
      payments: [],
      invoiceNumber: null,
      invoiceIssuedAt: null,
    };
    l.sessions[s.id] = s;
    commit(l, 'session_started', { sessionId: s.id, tableId, openedAt: at, staffId: staff.id });
    return { success: true, session_id: s.id, session_ref: s.id.slice(-6).toUpperCase(), table_id: tableId, table_number: s.tableNumber, started_at: at };
  }

  function placeOrder({ sessionId, items, staff }) {
    if (!Array.isArray(items) || items.length === 0 || items.length > 100) throw new BillingError('NO_ITEMS');
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    if (s.status !== 'ACTIVE') throw new BillingError('SESSION_CLOSED', 409);
    if (s.invoiceNumber) throw new BillingError('BILL_ALREADY_ISSUED', 409);
    const menu = menuIndex();
    const lines = items.map((line) => priceLine(menu, line));
    const order = {
      id: stId(),
      kot: nextKot(l),
      placedAt: now().toISOString(),
      placedBy: staff.name ?? null,
      placedById: staff.id,
      status: 'PENDING',
      items: lines,
    };
    s.orders.push(order);
    commit(l, 'order_placed', { sessionId: s.id, order });
    const subtotal = lines.reduce((a, i) => a + i.unitPrice * i.qty, 0);
    return { success: true, order_id: order.id, kot: order.kot, status: 'received', total: subtotal, order };
  }

  /** Give the bill its number. Same number again if asked twice. */
  function finalizeInvoice({ sessionId, staff }) {
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    if (!s.orders.some((o) => o.items.length > 0)) throw new BillingError('EMPTY_BILL', 409);
    if (!s.invoiceNumber) {
      issueNumber(l, s);
      const p = priceSession(s);
      commit(l, 'bill_issued', { sessionId: s.id, invoiceNumber: s.invoiceNumber, financialYear: s.invoiceFinancialYear, issuedAt: s.invoiceIssuedAt, total: p.total, staffId: staff.id });
    }
    return { success: true, data: { invoice_number: s.invoiceNumber, financial_year: s.invoiceFinancialYear ?? financialYear(new Date(s.invoiceIssuedAt ?? now())), issued_at: s.invoiceIssuedAt } };
  }

  /**
   * Take payment for the whole table. `idempotencyKey` makes a retried tap
   * (the Wi-Fi dropped before the answer came back) a no-op.
   */
  function collect({ sessionId, splits, idempotencyKey, cardReference = null, freeTable = false, staff }) {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8) throw new BillingError('IDEMPOTENCY_KEY_REQUIRED');
    const l = withImports(ledger());
    if (l.applied[idempotencyKey]) return l.applied[idempotencyKey];
    const s = getSession(l, sessionId);
    if (s.status !== 'ACTIVE') throw new BillingError('SESSION_CLOSED', 409);
    if (!Array.isArray(splits) || splits.length === 0 || splits.length > 6) throw new BillingError('BAD_SPLITS');
    for (const sp of splits) {
      if (sp.method === 'DUE') throw new BillingError('DUE_NEEDS_INTERNET', 409);
      if (!OFFLINE_METHODS.has(sp.method)) throw new BillingError('BAD_METHOD');
      // The Crew app sends the owner method's id as method_id.
      if (sp.method === 'OTHER') sp.venue_method_id = sp.method_id ?? sp.venue_method_id;
      if (sp.method === 'OTHER' && !(snapshot().paymentMethods?.methods ?? []).some((m) => m.id === sp.venue_method_id)) {
        throw new BillingError('BAD_METHOD');
      }
      if (!(Number(sp.amount) > 0) || !Number.isInteger(Number(sp.amount))) throw new BillingError('BAD_AMOUNT');
    }
    const p = priceSession(s);
    const due = p.total - paidOf(s);
    const sum = splits.reduce((a, sp) => a + Number(sp.amount), 0);
    if (due <= 0) throw new BillingError('NOTHING_DUE', 409);
    if (sum !== due) throw new BillingError('AMOUNT_MISMATCH', 409);

    // Paying gives the bill its number if printing did not already.
    if (!s.invoiceNumber) issueNumber(l, s);
    const at = now().toISOString();
    const made = splits.map((sp) => ({
      id: stId(),
      method: sp.method,
      venueMethodId: sp.method === 'OTHER' ? sp.venue_method_id : null,
      reference: sp.method === 'CARD' && typeof cardReference === 'string' && cardReference.trim() ? cardReference.trim().slice(0, 64) : null,
      amount: Number(sp.amount),
      at,
      by: staff.id,
    }));
    s.payments.push(...made);
    const answer = {
      success: true,
      session_id: s.id,
      status: 'paid',
      payment_method: splits.length > 1 ? 'mixed' : made[0].method === 'UPI_DIRECT' ? 'upi_direct' : made[0].method.toLowerCase(),
      total: p.total,
      invoice_number: s.invoiceNumber,
      splits: made.map((m) => ({ method: m.method, amount: m.amount, payment_id: m.id })),
      collected_by: staff.id,
      paid_at: at,
      offline: true,
    };
    l.applied[idempotencyKey] = answer;
    commit(l, 'payment_collected', {
      sessionId: s.id, idempotencyKey, payments: made, billTotal: p.total,
      invoiceNumber: s.invoiceNumber, invoiceIssuedAt: s.invoiceIssuedAt, staffId: staff.id,
    });
    // "Pay and free the table" in one tap.
    if (freeTable) {
      const l2 = ledger();
      const s2 = l2.sessions[s.id];
      s2.status = 'CLOSED';
      s2.closedAt = now().toISOString();
      commit(l2, 'session_closed', { sessionId: s.id, closedAt: s2.closedAt, staffId: staff.id, empty: false });
    }
    return answer;
  }

  /** What the table still owes, in the Crew app's collectible shape. */
  function collectible(sessionId) {
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    const p = priceSession(s);
    const due = Math.max(0, p.total - paidOf(s));
    const orders = due > 0 ? s.orders.filter((o) => o.items.length > 0) : [];
    return {
      success: true,
      data: {
        sessionId: s.id,
        orderIds: orders.map((o) => o.id),
        orderCount: orders.length,
        totalAmount: due,
        orders: orders.map((o) => ({ id: o.id, total: o.items.reduce((a, i) => a + i.unitPrice * i.qty, 0), paymentStatus: 'PENDING' })),
        tableNumber: s.tableNumber,
        customerName: s.customerName,
        customerPhone: s.customerPhone,
        offline: true,
      },
    };
  }

  /** Free the table. Only a settled or empty bill can close offline. */
  function closeSession({ sessionId, staff }) {
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    if (s.status !== 'ACTIVE') return { success: true };
    const p = priceSession(s);
    const hasItems = s.orders.some((o) => o.items.length > 0);
    if (hasItems && paidOf(s) < p.total) throw new BillingError('BILL_NOT_SETTLED', 409);
    s.status = 'CLOSED';
    s.closedAt = now().toISOString();
    commit(l, 'session_closed', { sessionId: s.id, closedAt: s.closedAt, staffId: staff.id, empty: !hasItems });
    return { success: true };
  }

  return { limits, tables, bill, collectible, openSession, placeOrder, finalizeInvoice, collect, closeSession, _priceSession: priceSession };
}

module.exports = { createBilling, BillingError, financialYear };
