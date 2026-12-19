/**
 * Offline billing: open → order → bill → pay → close on the station, the
 * outbox it leaves for the cloud, and the LAN routes that serve it.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { openStore } = require('./store');
const { createBilling, financialYear } = require('./billing');
const { createServer } = require('./server');
const { signPass } = require('./pass');

const SNAPSHOT = {
  billPrefix: 'S1',
  taxConfig: { gstRegistered: true, taxRate: 5, pricesIncludeTax: false },
  charges: [
    { id: 'svc', name: 'Service charge', type: 'PERCENT_SUBTOTAL', value: 10, applyOn: 'SUBTOTAL', isActive: true, channels: ['DINE_IN'] },
    { id: 'pack', name: 'Packing', type: 'FIXED_PER_ORDER', value: 20, applyOn: 'SUBTOTAL', isActive: true, channels: ['TAKEAWAY'] },
  ],
  paymentMethods: { card_enabled: true, methods: [{ id: 'vm1', name: 'Zomato Pay' }] },
  tables: [
    { table_id: 't1', table_number: 1, capacity: 4, status: 'available' },
    { table_id: 't2', table_number: 2, capacity: 2, status: 'occupied' },
  ],
  menu: [
    {
      name: 'Mains',
      items: [
        { id: 'm1', name: 'Paneer Tikka', price: '240.00', isAvailable: true, isVeg: true },
        { id: 'm2', name: 'Biryani', price: '320.00', isAvailable: true, isVeg: false, taxRatePercent: 18,
          modifierGroups: [{ id: 'g1', name: 'Size', minSelections: 1, maxSelections: 1, isActive: true,
            options: [{ id: 'o1', name: 'Half', priceAdjustment: '-100.00' }, { id: 'o2', name: 'Full', priceAdjustment: '0' }] }] },
        { id: 'm3', name: 'Lassi', price: '90.00', isAvailable: false, isVeg: true },
      ],
    },
  ],
};

// One bill the cloud had open when the internet went: table 2, ₹480 of tikka, ₹100 paid in cash.
const OPEN = {
  sessions: [{
    id: 'cloud_s1', tableId: 't2', table: { id: 't2', tableNumber: 2 }, openedAt: '2026-12-10T12:00:00.000Z',
    partySlot: 1, status: 'ACTIVE',
    orders: [{ id: 'cloud_o1', status: 'PENDING', dailyOrderNumber: 41, createdAt: '2026-12-10T12:01:00.000Z',
      items: [{ id: 'ci1', menuItemId: 'm1', name: 'Paneer Tikka', quantity: 2, unitPrice: '240.00', itemStatus: 'PENDING', served: true }] }],
    payments: [{ id: 'cp1', method: 'CASH', amount: '100.00', status: 'CONFIRMED', createdAt: '2026-12-10T12:05:00.000Z' }],
  }],
};

function setup() {
  const store = openStore(':memory:');
  store.put('snapshot', SNAPSHOT);
  store.put('openSessions', OPEN);
  const clock = { t: new Date('2026-12-10T14:00:00.000Z') };
  const billing = createBilling(store, { now: () => new Date(clock.t) });
  return { store, billing, clock };
}
const staff = { id: 'staff1', name: 'Ravi' };

test('financial year turns over in April', () => {
  assert.strictEqual(financialYear(new Date('2026-12-10T10:00:00')), '2026-27');
  assert.strictEqual(financialYear(new Date('2027-03-31T10:00:00')), '2026-27');
  assert.strictEqual(financialYear(new Date('2027-04-01T10:00:00')), '2027-28');
});

test('a full table offline: open, order, bill, pay, close', () => {
  const { store, billing } = setup();

  const open = billing.openSession({ tableId: 't1', staff });
  assert.ok(open.session_id.startsWith('st_'));
  assert.throws(() => billing.openSession({ tableId: 't1', staff }), /TABLE_OCCUPIED/);

  const o1 = billing.placeOrder({ sessionId: open.session_id, staff, items: [
    { item_id: 'm1', qty: 1 },
    { item_id: 'm2', qty: 2, selectedModifiers: [{ groupId: 'g1', optionId: 'o1' }], note: 'less spicy' },
  ] });
  assert.strictEqual(o1.kot, 'S-1');
  assert.strictEqual(o1.total, 240 + 2 * 220);
  assert.throws(() => billing.placeOrder({ sessionId: open.session_id, staff, items: [{ item_id: 'm3', qty: 1 }] }), /ITEM_UNAVAILABLE/);
  assert.throws(() => billing.placeOrder({ sessionId: open.session_id, staff, items: [{ item_id: 'm2', qty: 1 }] }), /MODIFIER_REQUIRED/);

  const b = billing.bill(open.session_id);
  // ₹680 food, 10% service ₹68 (dine-in only; packing is takeaway), GST 5% on tikka share + 18% on biryani share.
  assert.strictEqual(b.session_total, 680);
  assert.deepStrictEqual(b.charge_lines, [{ id: 'svc', name: 'Service charge', amount: 68 }]);
  assert.deepStrictEqual(b.tax_lines.map((l) => l.rate), [5, 18]);
  assert.strictEqual(b.total_payable, Math.round(680 + 68 + b.tax_total));
  assert.strictEqual(b.orders[0].items[1].modifiers_summary, 'Half');

  const inv = billing.finalizeInvoice({ sessionId: open.session_id, staff });
  assert.strictEqual(inv.data.invoice_number, 'S1/26-27/000001');
  assert.strictEqual(billing.finalizeInvoice({ sessionId: open.session_id, staff }).data.invoice_number, 'S1/26-27/000001');
  assert.throws(() => billing.placeOrder({ sessionId: open.session_id, staff, items: [{ item_id: 'm1', qty: 1 }] }), /BILL_ALREADY_ISSUED/);

  assert.throws(() => billing.closeSession({ sessionId: open.session_id, staff }), /BILL_NOT_SETTLED/);
  assert.throws(() => billing.collect({ sessionId: open.session_id, staff, idempotencyKey: 'k-00000001',
    splits: [{ method: 'CASH', amount: 10 }] }), /AMOUNT_MISMATCH/);
  assert.throws(() => billing.collect({ sessionId: open.session_id, staff, idempotencyKey: 'k-00000001',
    splits: [{ method: 'DUE', amount: b.total_payable }] }), /DUE_NEEDS_INTERNET/);

  const total = b.total_payable;
  const pay = billing.collect({ sessionId: open.session_id, staff, idempotencyKey: 'k-00000002',
    splits: [{ method: 'CASH', amount: 500 }, { method: 'OTHER', method_id: 'vm1', amount: total - 500 }] });
  assert.strictEqual(pay.payment_method, 'mixed');
  // The Wi-Fi dropped before the answer arrived; the phone taps again.
  assert.deepStrictEqual(billing.collect({ sessionId: open.session_id, staff, idempotencyKey: 'k-00000002',
    splits: [{ method: 'CASH', amount: 500 }, { method: 'OTHER', method_id: 'vm1', amount: total - 500 }] }), pay);

  billing.closeSession({ sessionId: open.session_id, staff });
  assert.strictEqual(billing.tables().find((t) => t.table_id === 't1').status, 'available');

  const types = store.pending().map((e) => e.type);
  assert.deepStrictEqual(types, ['session_started', 'order_placed', 'bill_issued', 'payment_collected', 'session_closed']);
  const paid = store.pending().find((e) => e.type === 'payment_collected').payload;
  assert.strictEqual(paid.payments.reduce((a, p) => a + p.amount, 0), total);
  assert.strictEqual(paid.payments[1].venueMethodId, 'vm1');
});

test('a bill the cloud had open carries on offline', () => {
  const { store, billing } = setup();
  const t2 = billing.tables().find((t) => t.table_id === 't2');
  assert.strictEqual(t2.session_id, 'cloud_s1');
  assert.strictEqual(t2.status, 'occupied');

  billing.placeOrder({ sessionId: 'cloud_s1', staff, items: [{ item_id: 'm1', qty: 1 }] });
  const b = billing.bill('cloud_s1');
  assert.strictEqual(b.session_total, 720);
  assert.strictEqual(b.paid_total, 100);
  assert.strictEqual(b.balance_due, b.total_payable - 100);
  assert.deepStrictEqual(b.orders.map((o) => o.kot), ['41', 'S-1']);

  billing.collect({ sessionId: 'cloud_s1', staff, idempotencyKey: 'k-cloud-01', splits: [{ method: 'UPI_DIRECT', amount: b.balance_due }] });
  billing.closeSession({ sessionId: 'cloud_s1', staff });
  // Closed here: a later read of the same (stale) cloud mirror must not reopen it.
  assert.strictEqual(billing.tables().find((t) => t.table_id === 't2').status, 'available');
  assert.ok(store.pending().every((e) => e.payload.sessionId === 'cloud_s1'));
});

test('an empty table closes without payment', () => {
  const { billing } = setup();
  const s = billing.openSession({ tableId: 't1', staff });
  billing.closeSession({ sessionId: s.session_id, staff });
  assert.strictEqual(billing.tables().find((t) => t.table_id === 't1').status, 'available');
});

test('a failed write leaves neither the ledger nor the outbox changed', () => {
  const { store, billing } = setup();
  const record = store.record;
  store.record = () => { throw new Error('disk full'); };
  assert.throws(() => billing.openSession({ tableId: 't1', staff }), /disk full/);
  store.record = record;
  assert.strictEqual(store.outboxSize(), 0);
  assert.strictEqual(billing.tables().find((t) => t.table_id === 't1').status, 'available');
});

test('LAN routes: pass required, cloud first, then billing', async () => {
  const { store, billing } = setup();
  const secret = 'a'.repeat(64);
  const status = { cloudOnline: true };
  const server = createServer({
    identity: () => ({ restaurantId: 'r1', passSecret: secret }),
    store, billing, status: () => status,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const now = Date.now();
  const pass = signPass(secret, { rid: 'r1', sid: 'staff1', name: 'Ravi', role: 'STAFF', iat: now, exp: now + 60_000 });
  const call = (method, path, body, p = pass) => fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(p ? { 'x-station-pass': p } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

  try {
    assert.strictEqual((await call('GET', '/v1/tables', null, null)).status, 401);
    assert.deepStrictEqual((await call('GET', '/v1/tables')).body, { ok: false, error: 'USE_CLOUD' });

    status.cloudOnline = false;
    const tables = await call('GET', '/v1/tables');
    assert.strictEqual(tables.body.tables.length, 2);
    const open = await call('POST', '/v1/sessions', { table_id: 't1' });
    assert.strictEqual(open.status, 200);
    const sid = open.body.session_id;
    const order = await call('POST', '/v1/orders', { session_id: sid, items: [{ item_id: 'm1', qty: 2 }] });
    assert.strictEqual(order.body.kot, 'S-1');
    const bill = await call('GET', `/v1/sessions/${sid}/bill`);
    assert.strictEqual(bill.body.session_total, 480);
    const bad = await call('POST', '/v1/payments/collect-session', { session_id: sid, idempotency_key: 'k-http-001', splits: [{ method: 'CASH', amount: 1 }] });
    assert.deepStrictEqual([bad.status, bad.body.error], [409, 'AMOUNT_MISMATCH']);
    const due = await call('GET', `/v1/sessions/${sid}/collectible`);
    assert.strictEqual(due.body.data.totalAmount, bill.body.total_payable);
    const pay = await call('POST', '/v1/payments/collect-session', {
      session_id: sid, idempotency_key: 'k-http-002', card_reference: 'SLIP 0042', free_table: true,
      splits: [{ method: 'CARD', amount: due.body.data.totalAmount }],
    });
    assert.strictEqual(pay.body.invoice_number, 'S1/26-27/000001');
    assert.strictEqual(pay.body.payment_method, 'card');
    assert.strictEqual((await call('GET', '/v1/tables')).body.tables.find((t) => t.table_id === 't1').status, 'available');
    const paid = store.pending().find((e) => e.type === 'payment_collected').payload;
    assert.strictEqual(paid.payments[0].reference, 'SLIP 0042');
    assert.strictEqual(store.pending().find((e) => e.type === 'order_placed').payload.order.placedBy, 'Ravi');
  } finally {
    server.close();
  }
});

test('after 10 days offline: no new tables, open bills still finish', () => {
  const store = openStore(':memory:');
  store.put('snapshot', SNAPSHOT);
  store.put('openSessions', OPEN);
  const start = new Date('2026-12-01T10:00:00.000Z').getTime();
  const clock = { t: start + 8 * 24 * 3600_000 };
  const billing = createBilling(store, { now: () => new Date(clock.t), offlineSince: () => start });
  assert.deepStrictEqual(billing.limits(), { offlineDays: 8, warning: true, locked: false });
  const open = billing.openSession({ tableId: 't1', staff });
  clock.t = start + 10 * 24 * 3600_000 + 1;
  assert.strictEqual(billing.limits().locked, true);
  assert.throws(() => billing.openSession({ tableId: 't1', staff }), /OFFLINE_TOO_LONG/);
  billing.placeOrder({ sessionId: open.session_id, staff, items: [{ item_id: 'm1', qty: 1 }] });
  const due = billing.collectible(open.session_id).data.totalAmount;
  billing.collect({ sessionId: open.session_id, staff, idempotencyKey: 'k-limit-001', splits: [{ method: 'CASH', amount: due }] });
  billing.closeSession({ sessionId: open.session_id, staff });
});

test('the next outage carries on from the last bill number', () => {
  const { store, billing, clock } = setup();
  const billOne = () => {
    const { session_id } = billing.openSession({ tableId: 't1', staff });
    const { kot } = billing.placeOrder({ sessionId: session_id, staff, items: [{ item_id: 'm1', qty: 1 }] });
    return [billing.finalizeInvoice({ sessionId: session_id, staff }).data, kot];
  };
  const [first, k1] = billOne();
  assert.strictEqual(first.invoice_number, 'S1/26-27/000001');
  assert.strictEqual(first.financial_year, '2026-27');
  assert.ok(first.invoice_number.length <= 16);
  // What the controller does once everything is uploaded.
  store.tx(() => { store.put('counters', store.get('ledger').value.counters); store.del('ledger'); });
  const [second, k2] = billOne();
  assert.strictEqual(second.invoice_number, 'S1/26-27/000002');
  assert.deepStrictEqual([k1, k2], ['S-1', 'S-2']);

  // KOTs start over the next day, bills do not.
  store.tx(() => { store.put('counters', store.get('ledger').value.counters); store.del('ledger'); });
  clock.t = new Date('2026-12-12T09:00:00.000Z');
  const [third, k3] = billOne();
  assert.deepStrictEqual([third.invoice_number, k3], ['S1/26-27/000003', 'S-1']);
});

test('a reinstalled station starts after what the cloud has seen; a new series starts at 1', () => {
  const { store, billing } = setup();
  store.put('snapshot', { ...SNAPSHOT, lastBills: { '2026-27': 41 } });
  const a = billing.openSession({ tableId: 't1', staff });
  billing.placeOrder({ sessionId: a.session_id, staff, items: [{ item_id: 'm1', qty: 1 }] });
  assert.strictEqual(billing.finalizeInvoice({ sessionId: a.session_id, staff }).data.invoice_number, 'S1/26-27/000042');
  store.put('snapshot', { ...SNAPSHOT, billPrefix: 'S2', lastBills: {} });
  assert.strictEqual(billing.finalizeInvoice({ sessionId: 'cloud_s1', staff }).data.invoice_number, 'S2/26-27/000001');
});
