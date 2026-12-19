/**
 * The rest of service while the internet is down: serving and undo, cancelling,
 * takeaway hand-over, the kitchen screen, and what each printer still owes.
 * Same ledger and outbox as billing.js; same answers as the cloud's Crew API.
 *
 * Printing: the station prints nothing itself. Each printer belongs to a Crew
 * device (usually the kitchen tablet). That device asks what its printers owe
 * when it hears a new order, prints, and reports back, exactly as it does with
 * the cloud. A ticket stays owed until a device says it is on paper.
 */
const { randomUUID } = require('node:crypto');
const { BillingError, scalePrice, stId, UNDO_MS } = require('./billing');

/** Same as the cloud: a ticket older than this is not printed late. */
const KOT_WINDOW_MS = 60 * 60_000;
const UNPRINTED_AFTER_MS = 30_000;
const UNPRINTED_WINDOW_MS = 15 * 60_000;
const BILL_JOB_MS = 15 * 60_000;
const COMPLETED_MS = 24 * 60 * 60_000;

const KOT_ROLES = ['KOT', 'BOTH'];
const BILL_ROLES = ['BILL', 'BOTH'];

function createFloor(billing) {
  const { now, snapshot, read, commitAll, getSession, priceSession, priceOf, paidOf, orderedBy, tell, save } = billing.core;
  const iso = () => now().toISOString();
  const channelOf = (s) => s.channel ?? 'DINE_IN';

  function findOrder(l, orderId) {
    for (const s of Object.values(l.sessions)) {
      const o = s.orders.find((x) => x.id === orderId);
      if (o) return { s, o };
    }
    throw new BillingError('ORDER_NOT_FOUND', 404);
  }
  function findLine(o, itemId) {
    const i = o.items.find((x) => x.id === itemId);
    if (!i) throw new BillingError(o.cancelled?.some((x) => x.id === itemId) ? 'ITEM_CANCELLED' : 'ITEM_NOT_FOUND', 404);
    return i;
  }
  /** Every line served → the order is done and leaves the kitchen. */
  function settle(o) {
    const all = o.items.length > 0 && o.items.every((i) => i.served);
    if (all && o.status !== 'SERVED') { o.status = 'SERVED'; o.servedAt = iso(); }
    else if (!all && o.status === 'SERVED') { o.status = 'READY'; o.servedAt = null; }
    return all;
  }

  // ── serving ───────────────────────────────────────────────────────────────

  function tellServed(s, o, i) {
    const data = { orderId: o.id, itemId: i.id, sessionId: s.id, servedQty: i.servedQty, quantity: i.qty, served: i.served };
    tell(['waiter', 'kitchen'], 'item_served', data);
    if (o.status === 'SERVED') tell(['waiter', 'kitchen'], 'order_served', { orderId: o.id, sessionId: s.id, tableNumber: s.tableNumber });
  }
  const lineAnswer = (i) => ({ success: true, item_id: i.id, served: i.served, served_qty: i.servedQty, qty: i.qty });

  /** `servedQty` is where the line should stand, so a repeated tap changes nothing. */
  function serve({ orderId, itemId, servedQty, actionId = null, staff }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    const i = findLine(o, itemId);
    const from = i.servedQty ?? 0;
    const to = Math.max(0, Math.min(i.qty, servedQty == null ? i.qty : Math.floor(Number(servedQty)) || 0));
    if (to <= from) return lineAnswer({ ...i, servedQty: from });
    const at = iso();
    i.servedQty = to;
    i.served = to >= i.qty;
    i.serves = [...(i.serves ?? []), { kind: 'serve', from, to, by: staff.name, at, actionId }];
    settle(o);
    commitAll(l, [['item_served', { sessionId: s.id, orderId, itemId, kind: 'SERVE', from, to, at, actionId, staffId: staff.id, staffName: staff.name }]]);
    tellServed(s, o, i);
    return lineAnswer(i);
  }

  function undoServe({ orderId, itemId, actionId = null, staff }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    const i = findLine(o, itemId);
    const top = [...(i.serves ?? [])].reverse().find((e) => e.kind === 'serve' && !e.undone);
    if (!top || top.to !== i.servedQty) throw new BillingError('NOTHING_TO_UNDO', 409);
    if (actionId && top.actionId && actionId !== top.actionId) throw new BillingError('UNDO_STALE', 409);
    if (now().getTime() - Date.parse(top.at) > UNDO_MS) throw new BillingError('UNDO_EXPIRED', 409);
    const at = iso();
    top.undone = true;
    i.servedQty = top.from;
    i.served = top.from >= i.qty;
    i.serves.push({ kind: 'unserve', from: top.to, to: top.from, by: staff.name, at, actionId });
    settle(o);
    commitAll(l, [['item_served', { sessionId: s.id, orderId, itemId, kind: 'UNSERVE', from: top.to, to: top.from, at, actionId, staffId: staff.id, staffName: staff.name }]]);
    tellServed(s, o, i);
    return lineAnswer(i);
  }

  // ── cancelling ────────────────────────────────────────────────────────────

  function mayCancel(s, o) {
    if (s.status !== 'ACTIVE') throw new BillingError('SESSION_CLOSED', 409);
    // After the bill a manager has to approve, and that needs the internet.
    if (s.invoiceNumber) throw new BillingError('CANCEL_AFTER_BILL', 409);
    if (o.settled || s.payments.some((p) => !p.cloud)) throw new BillingError('ORDER_ALREADY_PAID', 409);
  }
  const value = (o) => o.items.reduce((a, i) => a + i.unitPrice * i.qty, 0);
  /** `was` is the order's price and value before the cut. */
  function shrink(o, was) {
    if (o.items.length === 0) { o.status = 'CANCELLED'; o.price = null; return; }
    o.price = scalePrice(was.price, was.value, value(o));
    settle(o);
  }

  function cancelItem({ orderId, itemId, qty = null, reason = null, staff }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    const i = findLine(o, itemId);
    mayCancel(s, o);
    const units = qty == null ? i.qty : Number(qty);
    if (!Number.isInteger(units) || units < 1 || units > i.qty) throw new BillingError('INVALID_QTY');
    const was = { price: priceOf(s, o), value: value(o) };
    const part = units < i.qty;
    const splitId = part ? stId() : null;
    if (part) {
      i.qty -= units;
      i.servedQty = Math.min(i.servedQty ?? 0, i.qty);
      i.served = i.servedQty >= i.qty;
    } else {
      o.items = o.items.filter((x) => x.id !== itemId);
    }
    o.cancelled = [...(o.cancelled ?? []), { id: splitId ?? itemId, name: i.name, qty: units }];
    shrink(o, was);
    commitAll(l, [['item_cancelled', { sessionId: s.id, orderId, itemId, units, splitId, reason, at: iso(), staffId: staff.id, staffName: staff.name, role: staff.role }]]);
    const gone = o.status === 'CANCELLED';
    tell(['waiter', 'kitchen'], gone ? 'order_cancelled' : 'item_cancelled', { orderId, itemId, sessionId: s.id, tableNumber: s.tableNumber });
    tell(['waiter'], 'item_served', { orderId, itemId, sessionId: s.id, served: true }); // makes the floor screens re-read the bill
    return {
      success: true, order_id: orderId, session_id: s.id, item_id: itemId, new_order_total: o.price?.total ?? 0,
      order_cancelled: gone, units_cancelled: units, intent_voided: false, reverted_order_ids: [],
    };
  }

  function cancelOrder({ orderId, reason = null, staff }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    if (o.status === 'CANCELLED') throw new BillingError('ORDER_CANCELLED', 409);
    mayCancel(s, o);
    o.cancelled = [...(o.cancelled ?? []), ...o.items.map((i) => ({ id: i.id, name: i.name, qty: i.qty }))];
    o.items = [];
    shrink(o, null);
    commitAll(l, [['order_cancelled', { sessionId: s.id, orderId, reason, at: iso(), staffId: staff.id, staffName: staff.name, role: staff.role }]]);
    tell(['waiter', 'kitchen'], 'order_cancelled', { orderId, sessionId: s.id, tableNumber: s.tableNumber });
    tell(['waiter'], 'item_served', { orderId, sessionId: s.id, served: true });
    return { success: true, order_id: orderId, session_id: s.id, intent_voided: false, reverted_order_ids: [] };
  }

  // ── kitchen screen ────────────────────────────────────────────────────────

  const ticket = (s, o) => ({
    order_id: o.id,
    table_number: s.tableNumber ?? 0,
    channel: channelOf(s),
    pickup_token: s.pickupToken ?? null,
    session_ref: s.sessionRef ?? null,
    session_id: s.id,
    party_slot: s.partySlot ?? 1,
    order_number: o.kot,
    placed_at: o.placedAt,
    ordered_by: orderedBy(s, o),
    items: o.items.map((i) => ({
      item_id: i.id, name: i.name, qty: i.qty, note: i.note ?? null, modifiers_summary: i.modifiersSummary ?? null,
      item_status: i.status === 'DONE' ? 'done' : 'pending', served: i.served,
    })),
  });
  const allOrders = (l) => Object.values(l.sessions).flatMap((s) => s.orders.map((o) => ({ s, o })));
  const cooking = ({ s, o }) => s.status === 'ACTIVE' && o.items.length > 0 && o.status !== 'SERVED' && o.status !== 'CANCELLED'
    && (s.tableId || channelOf(s) !== 'DINE_IN');
  const byTime = (a, b) => Date.parse(a.o.placedAt) - Date.parse(b.o.placedAt);

  function kitchenQueue() {
    const sv = snapshot().service ?? {};
    return {
      tickets: allOrders(read()).filter(cooking).sort(byTime).map(({ s, o }) => ticket(s, o)),
      diner_status_mode: sv.dinerStatusMode ?? 'SIMPLE',
      warn_minutes: sv.kitchenWarnMinutes ?? 10,
      late_minutes: sv.kitchenLateMinutes ?? 15,
    };
  }

  function kitchenCompleted({ page = 1, limit = 30 } = {}) {
    const cut = now().getTime() - COMPLETED_MS;
    const doneAt = ({ o }) => Date.parse(o.servedAt ?? o.placedAt);
    const rows = allOrders(read()).filter((x) => x.o.status === 'SERVED' && doneAt(x) >= cut).sort((a, b) => doneAt(b) - doneAt(a));
    const from = (Math.max(1, page) - 1) * limit;
    return { tickets: rows.slice(from, from + limit).map(({ s, o }) => ticket(s, o)), page, limit, hasMore: rows.length > from + limit };
  }

  function setItemStatus({ orderId, itemId, status, staff }) {
    if (status !== 'done' && status !== 'pending') throw new BillingError('BAD_STATUS');
    const l = read();
    const { s, o } = findOrder(l, orderId);
    const i = findLine(o, itemId);
    const next = status === 'done' ? 'DONE' : 'PENDING';
    if (i.status !== next) {
      i.status = next;
      const ready = o.items.every((x) => x.status === 'DONE' || x.served);
      commitAll(l, [['item_ready', { sessionId: s.id, orderId, itemId, status: next, ready, at: iso(), staffId: staff.id }]]);
      tell(['waiter', 'kitchen'], 'item_ready', { orderId, itemId, itemStatus: status, tableNumber: s.tableNumber, itemName: i.name });
      if (ready) tell(['waiter'], 'order_ready', { orderId, sessionId: s.id, tableNumber: s.tableNumber });
    }
    return { success: true, order_id: orderId, item_id: itemId, item_status: status };
  }

  // ── staff lists ───────────────────────────────────────────────────────────

  function activeOrders() {
    return {
      orders: allOrders(read()).filter(({ s, o }) => s.status === 'ACTIVE' && o.items.length > 0 && o.status !== 'CANCELLED').sort(byTime).map(({ s, o }) => ({
        order_id: o.id, table_id: s.tableId, table_number: s.tableNumber ?? 0, channel: channelOf(s), pickup_token: s.pickupToken ?? null,
        session_id: s.id, status: o.status === 'SERVED' ? 'served' : 'received', placed_at: o.placedAt,
        items: o.items.map((i) => ({
          item_id: i.id, name: i.name, qty: i.qty, price: i.unitPrice, item_status: i.status === 'DONE' ? 'done' : 'pending',
          served: i.served, served_qty: i.servedQty ?? 0, modifiers_summary: i.modifiersSummary ?? null, note: i.note ?? null,
        })),
      })),
    };
  }

  const PAID_AS = { CASH: 'cash', UPI_DIRECT: 'upi_direct', CARD: 'card', OTHER: 'other' };

  /** A takeaway is one order per session here, so the bill's figures are the order's. */
  function takeawayList() {
    const rows = allOrders(read()).filter(({ s, o }) => channelOf(s) === 'TAKEAWAY' && o.items.length > 0 && o.status !== 'CANCELLED');
    return {
      success: true,
      data: rows.sort((a, b) => byTime(b, a)).map(({ s, o }) => {
        const p = priceSession({ ...s, orders: [o] });
        const paid = paidOf(s) >= priceSession(s).total;
        const methods = [...new Set(s.payments.map((x) => x.method))];
        return {
          orderId: o.id, sessionId: s.id, pickupToken: s.pickupToken ?? null, sessionRef: s.sessionRef ?? null,
          customerName: s.customerName, customerPhone: s.customerPhone,
          items: o.items.map((i) => ({
            itemId: i.id, name: i.name, qty: i.qty, unitPrice: i.unitPrice, modifiers: i.modifiersSummary ?? null, notes: i.note ?? null,
            itemStatus: i.status, menuItemId: i.menuItemId,
            selectedModifiers: (i.selectedModifiers ?? []).map((m) => ({ groupId: m.groupId, optionId: m.optionId })),
          })),
          status: o.status, subtotal: p.subtotal, discount: p.discount, manualDiscount: 0, manualDiscountNote: null,
          tax: p.tax.amount, serviceCharge: p.chargesTotal,
          chargeLines: p.charges.filter((c) => c.amount > 0).map((c) => ({ id: c.id, name: c.name, amount: c.amount })),
          taxLines: p.taxLines, roundOff: p.roundOff, total: p.total,
          paymentStatus: !paid ? 'UNPAID' : methods.length > 1 ? 'PAID_MIXED' : `PAID_${methods[0] ?? 'CASH'}`,
          paymentMethod: !paid ? null : methods.length > 1 ? 'mixed' : PAID_AS[methods[0]] ?? null,
          createdAt: o.placedAt,
        };
      }),
    };
  }

  function handover({ orderId, staff }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    if (channelOf(s) !== 'TAKEAWAY') throw new BillingError('NOT_TAKEAWAY_ORDER');
    if (s.status !== 'ACTIVE') return { success: true };
    if (paidOf(s) < priceSession(s).total) throw new BillingError('PAYMENT_NOT_COLLECTED', 409);
    const at = iso();
    for (const x of s.orders) { for (const i of x.items) { i.servedQty = i.qty; i.served = true; } settle(x); }
    s.status = 'CLOSED';
    s.closedAt = at;
    commitAll(l, [['takeaway_handed_over', { sessionId: s.id, orderId, at, staffId: staff.id }]]);
    tell(['waiter', 'kitchen'], 'order_served', { orderId: o.id, sessionId: s.id });
    tell(['waiter'], 'session_ended', { sessionId: s.id });
    return { success: true };
  }

  /** A takeaway is paid by order; the station's bills are by session. */
  const sessionOfOrder = (orderId) => findOrder(read(), orderId).s.id;

  function paymentContext(orderId) {
    const { s, o } = findOrder(read(), orderId);
    const p = priceSession(s);
    return { success: true, data: {
      order_id: o.id, session_id: s.id, table_number: s.tableNumber ?? 0, payment_status: paidOf(s) >= p.total ? 'PAID' : 'UNPAID',
      subtotal: p.subtotal, tax: p.tax.amount, service_charge: p.chargesTotal, total: Math.max(0, p.total - paidOf(s)), currency: 'INR',
    } };
  }

  // ── printing ──────────────────────────────────────────────────────────────

  const printers = (roles) => (snapshot().printers ?? []).filter((p) => p.enabled !== false && roles.includes(p.role));

  /** An area with its own kitchen printer prints there; everything else on the venue's. */
  function serves(p, s) {
    const own = s.areaId && printers(KOT_ROLES).some((x) => x.areaId === s.areaId) ? s.areaId : null;
    return (p.areaId ?? null) === own;
  }
  /** Not on this printer yet. A cloud order printed before the outage is done everywhere. */
  const owes = (p, s, o) => !(o.kotPrintedAt && !o.printedOn) && !(o.printedOn ?? []).includes(p.id) && serves(p, s);

  function kotJob(p, s, o, reprint) {
    return {
      id: o.id, orderNumber: o.kot, sessionId: s.id, tableNumber: s.tableNumber ?? 0, channel: channelOf(s),
      pickupToken: s.pickupToken ?? undefined, sessionRef: s.sessionRef ?? undefined,
      partyGroupLabel: (s.partySlot ?? 1) > 1 ? `G${s.partySlot}` : undefined,
      createdAt: o.placedAt, isAddOn: false, isReprint: !!reprint,
      ...(reprint ? { reprintRequestedAt: reprint.at, reprintRequestedByName: reprint.by } : {}),
      orderedBy: orderedBy(s, o), printerId: p.id, printerName: p.name, paperWidth: p.paperWidth, dpi: p.dpi,
      items: o.items.map((i) => ({ name: i.name, quantity: i.qty, notes: i.note ?? undefined, modifiersSummary: i.modifiersSummary ?? undefined })),
    };
  }

  function pendingPrints({ deviceId, limit = 25 }) {
    const mine = printers(KOT_ROLES).filter((p) => deviceId && p.hostDeviceId === deviceId);
    const l = read();
    const cut = now().getTime() - KOT_WINDOW_MS;
    const live = allOrders(l).filter((x) => Date.parse(x.o.placedAt) >= cut && x.o.items.length > 0).sort(byTime);
    const data = [];
    for (const p of mine) {
      for (const x of live) {
        const reprint = x.o.reprint && !(x.o.reprint.done ?? []).includes(p.id) && serves(p, x.s) ? x.o.reprint : null;
        if (reprint) data.push(kotJob(p, x.s, x.o, reprint));
        else if (cooking(x) && owes(p, x.s, x.o)) data.push(kotJob(p, x.s, x.o, null));
      }
    }
    const hosted = new Set(printers(BILL_ROLES).filter((p) => p.hostDeviceId === deviceId).map((p) => p.id));
    return { success: true, data: data.slice(0, limit), bills: freshJobs(l).filter((j) => hosted.has(j.printerId)) };
  }

  /** A failed print changes nothing: the ticket is still owed and asked for again. */
  function ackPrint({ orderId, status, printerId = null }) {
    const l = read();
    const { s, o } = findOrder(l, orderId);
    if (status === 'printed') {
      const at = iso();
      const id = printerId ?? 'any';
      const first = !o.kotPrintedAt;
      o.printedOn = [...new Set([...(o.printedOn ?? []), id])];
      o.kotPrintedAt = o.kotPrintedAt ?? at;
      if (o.reprint) {
        o.reprint.done = [...(o.reprint.done ?? []), id];
        if (printers(KOT_ROLES).filter((p) => p.hostDeviceId && serves(p, s)).every((p) => o.reprint.done.includes(p.id))) o.reprint = null;
      }
      // The cloud must know, or it would print the ticket again later.
      commitAll(l, first || printerId ? [['kot_printed', { sessionId: s.id, orderId, printerId, at }]] : []);
    }
    return { success: true, data: { id: o.id, kotPrintedAt: o.kotPrintedAt ?? null, kotPrintAttempts: 0, kotLastPrintError: null } };
  }

  function reprint({ orderId, staff }) {
    const l = read();
    const { o } = findOrder(l, orderId);
    o.reprint = { at: now().getTime(), by: staff.name, done: [] };
    save(l);
    tell(['partner', 'kitchen'], 'print_nudge', {});
    return { success: true };
  }

  function nudge() {
    tell(['partner', 'kitchen'], 'print_nudge', {});
    return { success: true };
  }

  /** "KOT not printed": no printer has it 30 s on. */
  function unprinted() {
    const ps = snapshot().printStatus ?? {};
    const held = printers(KOT_ROLES).filter((p) => p.hostDeviceId);
    const t = now().getTime();
    const orders = held.length === 0 ? [] : allOrders(read()).filter((x) => {
      const age = t - Date.parse(x.o.placedAt);
      const on = channelOf(x.s) === 'DINE_IN' ? ps.kotAutoPrint !== false : ps.takeawayKotAutoPrint !== false;
      return on && cooking(x) && !x.o.kotPrintedAt && age >= UNPRINTED_AFTER_MS && age <= UNPRINTED_WINDOW_MS;
    }).sort(byTime).slice(0, 20).map(({ s, o }) => ({
      order_id: o.id, placed_at: o.placedAt,
      label: channelOf(s) === 'DINE_IN' ? `Table ${s.tableNumber}` : `Takeaway${s.pickupToken ? ` ${s.pickupToken}` : ''}`,
    }));
    return { success: true, data: { printer_name: held[0]?.name ?? null, orders } };
  }

  const freshJobs = (l) => Object.values(l.billJobs ?? {}).filter((j) => Date.parse(j.at) >= now().getTime() - BILL_JOB_MS);

  /**
   * Print a bill on the venue's invoice printer. The asking phone sends the
   * layout details it already has (address, GSTIN, UPI…); every amount on the
   * paper comes from the ledger here, never from the phone.
   */
  function printBill({ sessionId, printerId = null, printerIds = null, bill = null, upiOmitAmount = false, staff }) {
    billing.finalizeInvoice({ sessionId, staff });
    const b = billing.bill(sessionId);
    const l = read();
    const s = getSession(l, sessionId);
    const all = printers(BILL_ROLES);
    const asked = Array.isArray(printerIds) && printerIds.length ? printerIds : printerId ? [printerId] : null;
    const usable = all.filter((p) => p.hostDeviceId);
    const chosen = asked ? all.filter((p) => asked.includes(p.id))
      : [usable.find((p) => s.areaId && p.areaId === s.areaId) ?? usable.find((p) => p.isDefaultBill) ?? usable[0]].filter(Boolean);
    const skipped = chosen.filter((p) => !p.hostDeviceId).map((p) => ({ printerId: p.id, printerName: p.name, reason: 'PRINTER_NO_HOST' }));
    const targets = chosen.filter((p) => p.hostDeviceId);
    if (targets.length === 0) throw new BillingError(all.length ? 'PRINTER_NO_HOST' : 'NO_BILL_PRINTER', 409);
    const v = snapshot().restaurant ?? {};
    const tax = snapshot().taxConfig ?? {};
    const lines = new Map();
    for (const i of s.orders.flatMap((o) => o.items)) {
      const k = `${i.menuItemId}|${i.unitPrice}|${i.modifiersSummary ?? ''}`;
      const at = lines.get(k);
      if (at) at.qty += i.qty;
      else lines.set(k, { name: i.name, qty: i.qty, unitPrice: i.unitPrice, modifiersSummary: i.modifiersSummary, menuItemId: i.menuItemId });
    }
    const paid = b.balance_due <= 0 && b.total_payable > 0;
    const doc = {
      restaurantName: v.name ?? '', restaurantAddress: v.address ?? null, restaurantPhone: v.phone ?? null,
      gstRegistered: !!tax.gstRegistered, gstin: tax.gstin ?? null, pricesIncludeTax: !!tax.pricesIncludeTax, taxDisplayMode: tax.displayMode ?? 'combined',
      billerName: staff.name, ...(bill && typeof bill === 'object' ? bill : {}),
      // From the ledger, whatever the phone sent.
      invoiceNumber: b.invoice_number, sessionRef: b.session_ref,
      tableNumber: `${s.tableNumber ?? ''}${(s.partySlot ?? 1) > 1 ? ` · G${s.partySlot}` : ''}`,
      channel: channelOf(s), pickupToken: s.pickupToken ?? null,
      items: [...lines.values()], subtotal: b.session_total, discount: b.discount_total, discountLines: undefined,
      charges: b.service_charge_total, chargeLines: b.charge_lines, tax: b.tax_total, taxRate: b.tax_rate, taxLines: b.tax_lines,
      tip: b.tip_total > 0 ? b.tip_total : undefined, roundOff: b.round_off, grandTotal: b.total_payable, isPaid: paid,
      splits: paid ? s.payments.map((p) => ({ method: p.method, amount: p.amount })) : undefined,
      upiOmitAmount, generatedAt: iso(), loyalty: null, liveLadder: null,
    };
    const jobs = targets.map((p) => ({ jobId: `stj_${randomUUID()}`, printerId: p.id, printerName: p.name, sessionId, at: iso(), bill: doc }));
    l.billJobs = Object.fromEntries([...freshJobs(l), ...jobs].map((j) => [j.jobId, j]));
    save(l);
    for (const j of jobs) tell(['partner', 'kitchen'], 'bill_print_request', j);
    const [first] = jobs;
    return { success: true, data: {
      jobId: first.jobId, printerId: first.printerId, printerName: first.printerName,
      jobs: jobs.map(({ jobId, printerId: pid, printerName }) => ({ jobId, printerId: pid, printerName })), skipped,
    } };
  }

  function ackBill({ jobId, status, errorMessage = null }) {
    const l = read();
    const job = l.billJobs?.[jobId];
    if (job) {
      delete l.billJobs[jobId];
      save(l);
    }
    tell(['partner'], 'bill_print_result', { jobId, status, errorMessage, printerId: job?.printerId ?? null, sessionId: job?.sessionId ?? null });
    return { success: true, data: { ok: true } };
  }

  const printerList = () => ({ success: true, data: snapshot().printers ?? [] });
  const printStatus = () => ({ success: true, data: snapshot().printStatus ?? {} });

  return {
    serve, undoServe, cancelItem, cancelOrder, kitchenQueue, kitchenCompleted, setItemStatus, activeOrders, takeawayList, handover,
    sessionOfOrder, paymentContext, pendingPrints, ackPrint, reprint, nudge, unprinted, printBill, ackBill, printStatus, printerList,
  };
}

module.exports = { createFloor };
