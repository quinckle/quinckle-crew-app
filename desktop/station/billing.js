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
 * Offline on purpose: dine-in and takeaway, orders, bill, cash/UPI/card/owner
 * methods, close. floor.js adds serving, cancelling, the kitchen and printing.
 * Needs internet: new discounts and tips, Due (khata), cancels after the
 * bill, moves/merges, new delivery orders.
 */
const { randomUUID } = require('node:crypto');
const { apportion, priceBill, r2 } = require('./pricing-core');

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
/** Same as the cloud's serve-log UNDO_WINDOW_MS. */
const UNDO_MS = 2 * 60_000;

const stId = () => `st_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
const num = (v) => (v == null ? 0 : Number(v));

/** Indian financial year for a date: 2026-12-10 → "2026-27". */
function financialYear(d) {
  const y = d.getFullYear();
  const start = d.getMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Same rule as the cloud's utils/channel.ts chargeApplies. */
function chargeApplies(c, channel) {
  const list = Array.isArray(c.channels) ? c.channels : [];
  if (list.length > 0) return list.includes(channel);
  const scope = c.scope ?? 'BOTH';
  return scope === 'BOTH' ? channel !== 'DELIVERY' : scope === channel;
}

/** The figures the cloud stored on an order, or null if they are not all there. */
function cloudPrice(o) {
  if (o.total == null || o.subtotal == null) return null;
  const flat = num(o.serviceCharge);
  const lines = Array.isArray(o.chargeBreakdown) ? o.chargeBreakdown : [];
  return {
    subtotal: num(o.subtotal), discount: num(o.discount), tip: num(o.tip), tax: num(o.tax),
    taxLines: Array.isArray(o.taxBreakdown) ? o.taxBreakdown : [],
    charges: lines.length ? lines.map((c) => ({ id: c.id, name: c.name, amount: num(c.amount) }))
      : flat ? [{ id: 'service_charge', name: 'Service charge', amount: flat }] : [],
    chargesTotal: flat, roundOff: num(o.roundOff), total: num(o.total),
  };
}

/**
 * An order's figures after part of it was cancelled: the same scaling, in the
 * same order, as the cloud's cancelOrderItem, so both sides stay on one total.
 */
function scalePrice(p, before, after) {
  const ratio = before > 0 ? after / before : 0;
  const discount = Math.round(p.discount * ratio);
  const chargesTotal = Math.round(p.chargesTotal * ratio);
  const onTopBefore = r2(p.total - p.roundOff - (p.subtotal - p.discount + p.chargesTotal + p.tip));
  const taxLines = p.taxLines.map((l) => {
    const half = r2(l.cgst * ratio);
    return { rate: l.rate, taxableValue: r2(l.taxableValue * ratio), cgst: half, sgst: half, amount: r2(half * 2) };
  }).filter((l) => l.amount > 0);
  const tax = p.taxLines.length ? r2(taxLines.reduce((a, l) => a + l.amount, 0)) : Math.round(p.tax * ratio);
  const onTop = Math.abs(onTopBefore - p.tax) < 0.02 ? tax : r2(onTopBefore * ratio);
  const exact = Math.max(0, after - discount + chargesTotal + onTop + p.tip);
  const total = Math.round(exact);
  const parts = chargesTotal > 0 && p.charges.length ? apportion(chargesTotal, p.charges.map((c) => Math.max(0, c.amount))) : [];
  return {
    subtotal: after, discount, tip: p.tip, tax, taxLines, chargesTotal, roundOff: r2(total - exact), total,
    charges: p.charges.map((c, i) => ({ ...c, amount: parts[i] ?? 0 })).filter((c) => c.amount !== 0),
  };
}

function createBilling(store, { now = () => new Date(), offlineSince = () => null, events = null } = {}) {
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

  /** Counts that start over each day. */
  function nextToday(l, kind) {
    const d = now();
    const key = `${kind}:${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    for (const k of Object.keys(l.counters)) if (k.startsWith(`${kind}:`) && k !== key) delete l.counters[k];
    l.counters[key] = (l.counters[key] ?? 0) + 1;
    return l.counters[key];
  }
  /** Offline KOTs: S-1, S-2… Offline takeaway tokens: TK-S1, TK-S2… */
  const nextKot = (l) => `S-${nextToday(l, 'kot')}`;
  const nextToken = (l) => `TK-S${nextToday(l, 'tk')}`;

  /**
   * Copy in the cloud's open bills the station has not seen yet. Cloud bills
   * keep their ids; the cloud's prices and payments are carried as they were.
   */
  function withImports(l) {
    const open = store.get('openSessions')?.value?.sessions ?? [];
    const staffName = new Map((store.get('snapshot')?.value?.staff ?? []).map((x) => [x.id, x.name]));
    for (const s of open) {
      if (l.imported[s.id] || l.sessions[s.id]) continue;
      l.imported[s.id] = true;
      l.sessions[s.id] = {
        id: s.id,
        origin: 'cloud',
        channel: s.channel ?? 'DINE_IN',
        areaId: s.areaId ?? null,
        pickupToken: s.pickupToken ?? null,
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
          placedBy: staffName.get(o.placedBy) ?? null,
          placedById: o.placedBy ?? null,
          status: o.status,
          kotPrintedAt: o.kotPrintedAt ?? null,
          // Given while online; carried so the bill stays what it was.
          price: cloudPrice(o),
          // Paid, waived or on the khata: nothing left to collect on it.
          settled: o.paymentStatus != null && !/^(UNPAID|PENDING)/.test(String(o.paymentStatus)),
          items: (o.items ?? []).filter((i) => i.itemStatus !== 'CANCELLED').map((i) => ({
            id: i.id,
            menuItemId: i.menuItemId,
            name: i.name,
            qty: i.quantity,
            unitPrice: num(i.unitPrice),
            note: i.notes ?? null,
            modifiersSummary: i.modifiersSummary ?? null,
            selectedModifiers: i.selectedModifiers ?? null,
            servedQty: i.served ? i.quantity : num(i.servedQty),
            served: !!i.served,
            status: i.itemStatus === 'DONE' ? 'DONE' : 'PENDING',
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
    commitAll(l, [[type, payload]]);
  }
  function commitAll(l, list) {
    store.tx(() => {
      store.put('ledger', l);
      for (const [type, payload] of list) store.record({ id: stId(), type, at: now().toISOString(), payload });
    });
  }

  /** Tell the devices, after it is safely on disk. */
  const tell = (channels, event, data) => { events?.push(channels, event, data); };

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

  /** The menu set this session sells from: the cloud's loadMenuFor. Null = every dish. */
  function menuSetFor(s) {
    const r = snapshot().menuRules;
    if (!r || !r.sets?.length) return null;
    const channel = s.channel ?? 'DINE_IN';
    let id = null;
    if (channel === 'DINE_IN') id = r.areaSets?.[s.areaId] ?? null;
    else {
      if (channel === 'TAKEAWAY' && s.areaId) id = r.areaTakeawaySets?.[s.areaId] ?? r.areaSets?.[s.areaId] ?? null;
      id = id ?? r.channelSets?.[channel] ?? null;
    }
    return r.sets.find((x) => x.id === id) ?? r.sets.find((x) => x.id === r.defaultSetId) ?? null;
  }

  /** Price one line from the mirrored menu, modifiers included. */
  function priceLine(menu, set, channel, line) {
    const item = menu.get(line.item_id);
    if (!item) throw new BillingError('ITEM_NOT_FOUND', 404);
    if (set && !set.itemIds.includes(item.id)) throw new BillingError('ITEM_UNAVAILABLE', 409);
    const packed = channel !== 'DINE_IN' && item.takeawayPrice != null && item.takeawayPrice !== '';
    const base = num(packed ? item.takeawayPrice : set?.prices?.[item.id] ?? item.price);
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
      unitPrice: base + adj,
      note: typeof line.note === 'string' && line.note.trim() ? line.note.trim().slice(0, 200) : null,
      modifiersSummary: chosen.length ? chosen.map((c) => c.optionName).join(', ') : null,
      selectedModifiers: chosen.length ? chosen : null,
      servedQty: 0,
      served: false,
      status: 'PENDING',
    };
  }

  // ── pricing ───────────────────────────────────────────────────────────────

  /**
   * Price one round, exactly as the cloud's computeFinalTotal does: rounded on
   * its own, and only the first round carries "once per table" charges. A
   * bill is the sum of its rounds. (Pricing the table as one sum can differ by
   * a rupee, and the cloud would then not accept the payment.)
   */
  function priceOrder(s, o) {
    const snap = snapshot();
    const menu = menuIndex();
    let subtotal = 0;
    const taxableItems = [];
    for (const it of o.items) {
      const value = it.unitPrice * it.qty;
      subtotal += value;
      const m = menu.get(it.menuItemId);
      taxableItems.push({ taxableValue: value, taxRatePercent: m?.taxRatePercent ?? null, taxCategory: m?.taxCategory ?? null });
    }
    const charges = (snap.charges ?? [])
      .filter((c) => c.isActive !== false && chargeApplies(c, s.channel ?? 'DINE_IN'))
      .sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0));
    const p = priceBill(
      { subtotal, taxableItems },
      {
        taxConfig: snap.taxConfig ?? null,
        // A charge typed per bill needs the biller; offline it bills nothing.
        charges: subtotal > 0 ? charges : [],
        overrideByCharge: new Map(),
        carriesSessionCharges: s.orders.find((x) => x.items.length > 0) === o,
        coverCount: s.coverCount ?? null,
      },
    );
    return {
      subtotal: p.subtotal, discount: 0, tip: 0, tax: p.tax.amount, taxLines: p.taxLines,
      charges: p.charges.filter((c) => !c.optedOut && c.amount !== 0).map((c) => ({ id: c.id, name: c.name, amount: c.amount })),
      chargesTotal: p.chargesTotal, roundOff: p.roundOff, total: p.total,
    };
  }
  const priceOf = (s, o) => o.price ?? priceOrder(s, o);

  /** The whole bill: its rounds added up, like the cloud's. */
  function priceSession(s) {
    const tax = snapshot().taxConfig ?? null;
    const out = {
      subtotal: 0, discount: 0, tip: 0, chargesTotal: 0, roundOff: 0, total: 0, charges: [], taxLines: [],
      tax: { rate: priceBill({ subtotal: 0, taxableItems: [] }, { taxConfig: tax, charges: [], overrideByCharge: new Map(), carriesSessionCharges: true, coverCount: null }).tax.rate, amount: 0 },
    };
    for (const o of s.orders) {
      if (o.items.length === 0) continue;
      const p = priceOf(s, o);
      for (const k of ['subtotal', 'discount', 'tip', 'chargesTotal', 'roundOff', 'total']) out[k] = r2(out[k] + p[k]);
      out.tax.amount = r2(out.tax.amount + p.tax);
      for (const c of p.charges) {
        const at = out.charges.find((x) => x.id === c.id);
        if (at) at.amount += c.amount; else out.charges.push({ ...c });
      }
      for (const t of p.taxLines) {
        const at = out.taxLines.find((x) => x.rate === t.rate);
        if (!at) out.taxLines.push({ ...t });
        else for (const k of ['taxableValue', 'cgst', 'sgst', 'amount']) at[k] = r2(at[k] + t[k]);
      }
    }
    out.taxLines.sort((a, b) => a.rate - b.rate);
    return out;
  }

  /** What has been paid, and anything the cloud settled without a payment (waived, khata). */
  function paidOf(s) {
    const sum = (list) => list.reduce((a, p) => a + p.amount, 0);
    const settled = s.orders.filter((o) => o.settled).reduce((a, o) => a + priceOf(s, o).total, 0);
    return Math.max(sum(s.payments), settled + sum(s.payments.filter((p) => !p.cloud)));
  }

  // ── reads ─────────────────────────────────────────────────────────────────

  /** One party on a table, as the cloud's getAllTables summarises it. */
  function group(s) {
    const price = priceSession(s);
    const items = s.orders.flatMap((o) => o.items);
    const slot = s.partySlot ?? 1;
    return {
      session_id: s.id,
      party_slot: slot,
      label: `G${slot}`,
      occupied_since: s.openedAt,
      expires_at: null,
      customer_name: s.customerName,
      customer_phone: s.customerPhone,
      bill_subtotal: price.subtotal,
      bill_tax: price.tax.amount + price.chargesTotal,
      bill_total: price.total,
      items_served: items.filter((i) => i.served).length,
      items_total: items.length,
      payment_settled: items.length > 0 && paidOf(s) >= price.total,
      bill_printed: !!s.invoiceNumber,
      bill_out_of_date: false,
      cart_item_count: 0,
    };
  }

  function tables() {
    const l = withImports(ledger());
    const active = Object.values(l.sessions).filter((s) => s.status === 'ACTIVE');
    return (snapshot().tables ?? []).map((t) => {
      const tid = t.table_id ?? t.id;
      const groups = active.filter((s) => s.tableId === tid).sort((a, b) => (a.partySlot ?? 1) - (b.partySlot ?? 1)).map(group);
      const first = groups[0];
      return {
        // Zone, area and name as mirrored; who sits there as it is now.
        ...t,
        table_id: tid,
        table_number: t.table_number ?? t.tableNumber,
        capacity: t.capacity ?? 0,
        status: first ? 'occupied' : t.status === 'offline' || t.status === 'reserved' ? t.status : 'available',
        session_id: first?.session_id ?? null,
        occupied_since: first?.occupied_since ?? null,
        expires_at: null,
        customer_name: first?.customer_name ?? null,
        customer_phone: first?.customer_phone ?? null,
        bill_subtotal: first?.bill_subtotal ?? 0,
        bill_tax: first?.bill_tax ?? 0,
        bill_total: first?.bill_total ?? 0,
        items_served: first?.items_served ?? 0,
        items_total: first?.items_total ?? 0,
        payment_settled: first?.payment_settled ?? false,
        bill_printed: first?.bill_printed ?? false,
        bill_out_of_date: false,
        groups,
        max_parties: t.max_parties ?? 1,
        offline: true,
      };
    });
  }

  /** The KOT's "By:" line. */
  function orderedBy(s, o) {
    if (o.placedBy) return { source: 'staff', name: o.placedBy };
    return o.placedById ? null : { source: 'qr', name: s.customerName ?? null };
  }

  /** Who served a line, and the serve an undo would take back. */
  function serveInfo(i) {
    const log = i.serves ?? [];
    const last = log[log.length - 1];
    if (!last) return { last_serve: null, undo: null };
    const top = [...log].reverse().find((e) => e.kind === 'serve' && !e.undone);
    const left = top && top.to === (i.servedQty ?? 0) ? UNDO_MS - (now().getTime() - Date.parse(top.at)) : null;
    return {
      last_serve: { kind: last.kind, qty: Math.abs(last.to - last.from), by: last.by, at: last.at },
      undo: left != null && left > -8 * 60_000
        ? { action_id: top.actionId, from_qty: top.from, to_qty: top.to, ms_left: Math.max(0, left) } : null,
    };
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
      channel: s.channel ?? 'DINE_IN',
      pickup_token: s.pickupToken ?? null,
      status: s.status === 'ACTIVE' ? (paid >= p.total && p.total > 0 ? 'paid' : 'active') : 'closed',
      started_at: s.openedAt,
      customer_name: s.customerName,
      customer_phone: s.customerPhone,
      invoice_number: s.invoiceNumber,
      invoice_issued_at: s.invoiceIssuedAt,
      tax_lines: p.taxLines,
      orders: s.orders.filter((o) => o.items.length > 0).map((o) => ({
        order_id: o.id,
        kot: o.kot,
        placed_at: o.placedAt,
        ordered_by: orderedBy(s, o),
        status: o.status === 'SERVED' ? 'served' : 'received',
        order_total: o.items.reduce((a, i) => a + i.unitPrice * i.qty, 0),
        items: o.items.map((i) => ({
          item_id: i.id,
          menu_item_id: i.menuItemId,
          name: i.name,
          qty: i.qty,
          price: i.unitPrice,
          item_status: i.status === 'DONE' ? 'done' : 'pending',
          served: i.served,
          served_qty: i.servedQty ?? 0,
          ...serveInfo(i),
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
      discount_total: p.discount,
      tip_total: p.tip,
      round_off: p.roundOff,
      total_payable: p.total,
      paid_total: paid,
      balance_due: Math.max(0, p.total - paid),
      breakdown: {
        subtotal: p.subtotal, discount: p.discount, chargesTotal: p.chargesTotal, taxRate: p.tax.rate,
        taxAmount: p.tax.amount, tip: p.tip, roundOff: p.roundOff, total: p.total, currency: 'INR',
      },
      offline: true,
    };
  }

  // ── writes ────────────────────────────────────────────────────────────────

  function blankSession(over) {
    const at = now().toISOString();
    return {
      id: stId(), origin: 'station', channel: 'DINE_IN', areaId: null, pickupToken: null,
      tableId: null, tableNumber: null, partySlot: 1, sessionRef: null, openedAt: at, status: 'ACTIVE',
      customerName: null, customerPhone: null, coverCount: null, orders: [], payments: [],
      invoiceNumber: null, invoiceIssuedAt: null, ...over,
    };
  }

  function openSession({ tableId, newParty = false, staff }) {
    // Past the limit, open bills can still be finished, but nothing new starts.
    if (limits().locked) throw new BillingError('OFFLINE_TOO_LONG', 423);
    const l = withImports(ledger());
    const table = (snapshot().tables ?? []).find((t) => (t.table_id ?? t.id) === tableId);
    if (!table) throw new BillingError('TABLE_NOT_FOUND', 404);
    const here = Object.values(l.sessions).filter((s) => s.status === 'ACTIVE' && s.tableId === tableId);
    if (here.length > 0 && (!newParty || here.length >= (table.max_parties ?? 1))) throw new BillingError('TABLE_OCCUPIED', 409);
    let partySlot = 1;
    while (here.some((s) => (s.partySlot ?? 1) === partySlot)) partySlot++;
    const s = blankSession({
      tableId, tableNumber: table.table_number ?? table.tableNumber, areaId: table.area_id ?? null, partySlot, openedBy: staff.id,
    });
    l.sessions[s.id] = s;
    commit(l, 'session_started', { sessionId: s.id, tableId, partySlot, openedAt: s.openedAt, staffId: staff.id });
    tell(['waiter'], 'session_started', { sessionId: s.id, tableNumber: s.tableNumber });
    return { success: true, session_id: s.id, session_ref: s.id.slice(-6).toUpperCase(), table_id: tableId, table_number: s.tableNumber, party_slot: partySlot, started_at: s.openedAt };
  }

  /** A counter takeaway. Its token comes with the first order, as in the cloud. */
  function openTakeaway({ customerName = null, customerPhone = null, areaId = null, staff }) {
    if (limits().locked) throw new BillingError('OFFLINE_TOO_LONG', 423);
    if (snapshot().service?.takeawayEnabled === false) throw new BillingError('TAKEAWAY_DISABLED', 403);
    const l = withImports(ledger());
    const s = blankSession({
      channel: 'TAKEAWAY', areaId, openedBy: staff.id,
      customerName: customerName ? String(customerName).slice(0, 120) : null,
      customerPhone: /^[6-9]\d{9}$/.test(String(customerPhone ?? '')) ? String(customerPhone) : null,
    });
    l.sessions[s.id] = s;
    commit(l, 'session_started', {
      sessionId: s.id, channel: 'TAKEAWAY', areaId, customerName: s.customerName, customerPhone: s.customerPhone, openedAt: s.openedAt, staffId: staff.id,
    });
    return { success: true, data: { session_id: s.id, session_ref: s.id.slice(-6).toUpperCase(), pickup_token: null, expires_at: null } };
  }

  function placeOrder({ sessionId, items, adjustments = null, staff }) {
    if (!Array.isArray(items) || items.length === 0 || items.length > 100) throw new BillingError('NO_ITEMS');
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    if (s.status !== 'ACTIVE') throw new BillingError('SESSION_CLOSED', 409);
    if (s.invoiceNumber) throw new BillingError('BILL_ALREADY_ISSUED', 409);
    const menu = menuIndex();
    const channel = s.channel ?? 'DINE_IN';
    const set = menuSetFor(s);
    const lines = items.map((line) => priceLine(menu, set, channel, line));
    if (channel === 'TAKEAWAY' && !s.pickupToken) s.pickupToken = nextToken(l);
    const order = {
      id: stId(),
      kot: nextKot(l),
      placedAt: now().toISOString(),
      placedBy: staff.name ?? null,
      placedById: staff.id,
      status: 'RECEIVED',
      kotPrintedAt: null,
      items: lines,
    };
    s.orders.push(order);
    order.price = priceOrder(s, order);
    // `live`: the cloud records it as it stands and the events that follow
    // serve it, print it or cancel it (before, an offline order came home served).
    commit(l, 'order_placed', { sessionId: s.id, pickupToken: s.pickupToken ?? null, order: { ...order, live: true } });
    tell(['waiter', 'kitchen'], 'new_order', {
      orderId: order.id, sessionId: s.id, orderNumber: order.kot, tableNumber: s.tableNumber, channel,
      partyGroupLabel: (s.partySlot ?? 1) > 1 ? `G${s.partySlot}` : null,
      pickupToken: s.pickupToken ?? null, createdAt: order.placedAt, isAddOn: false, orderedBy: orderedBy(s, order),
      items: lines.map((i) => ({ name: i.name, quantity: i.qty, notes: i.note, modifiersSummary: i.modifiersSummary })),
    });
    const subtotal = lines.reduce((a, i) => a + i.unitPrice * i.qty, 0);
    return {
      success: true, order_id: order.id, kot: order.kot, status: 'received', order,
      // A takeaway is paid on the spot, so it needs the real total.
      total: channel === 'DINE_IN' ? subtotal : order.price.total,
      pickup_token: s.pickupToken ?? null,
      ...(adjustments ? { adjustments_error: 'NEEDS_INTERNET' } : {}),
    };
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
      tell(['waiter'], 'bill_printed', { sessionId: s.id, tableNumber: s.tableNumber });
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
    tell(['waiter'], 'payment_confirmed', { sessionId: s.id, tableNumber: s.tableNumber, amount: sum });
    // "Pay and free the table" in one tap.
    if (freeTable) closeSession({ sessionId: s.id, staff });
    return answer;
  }

  /** What the table still owes, in the Crew app's collectible shape. */
  function collectible(sessionId) {
    const l = withImports(ledger());
    const s = getSession(l, sessionId);
    const p = priceSession(s);
    const due = Math.max(0, p.total - paidOf(s));
    const orders = due > 0 ? s.orders.filter((o) => o.items.length > 0 && !o.settled) : [];
    return {
      success: true,
      data: {
        sessionId: s.id,
        orderIds: orders.map((o) => o.id),
        orderCount: orders.length,
        totalAmount: due,
        orders: orders.map((o) => ({ id: o.id, total: priceOf(s, o).total, paymentStatus: 'PENDING' })),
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
    tell(['waiter'], 'session_ended', { sessionId: s.id, tableNumber: s.tableNumber });
    tell(['kitchen'], 'tickets_changed', {});
    return { success: true };
  }

  return {
    limits, tables, bill, collectible, openSession, openTakeaway, placeOrder, finalizeInvoice, collect, closeSession, _priceSession: priceSession,
    /** For floor.js: the same ledger, written the same way. */
    core: {
      now, snapshot, read: () => withImports(ledger()), commitAll, getSession, priceSession, priceOf, paidOf, orderedBy, tell,
      /** Print state the cloud does not need to hear about. */
      save: (l) => store.put('ledger', l),
    },
  };
}

module.exports = { createBilling, scalePrice, BillingError, financialYear, stId, UNDO_MS };
