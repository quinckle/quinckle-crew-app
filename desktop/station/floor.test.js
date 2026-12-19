/**
 * The rest of service offline: kitchen, serving, cancelling, takeaway,
 * printing, live updates.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { openStore } = require('./store');
const { createBilling } = require('./billing');
const { createFloor } = require('./floor');
const { createEvents } = require('./events');
const { createServer } = require('./server');
const { signPass } = require('./pass');

const item = (id, price, extra = {}) => ({ id, name: id, price, isAvailable: true, ...extra });
const SNAPSHOT = {
  billPrefix: 'S1',
  restaurant: { name: 'Test Cafe' },
  taxConfig: { gstRegistered: false },
  charges: [{ id: 'pack', name: 'Packing', type: 'FIXED_PER_ORDER', value: 20, applyOn: 'SUBTOTAL', isActive: true, channels: ['TAKEAWAY'] }],
  paymentMethods: { card_enabled: true, methods: [] },
  service: { dinerStatusMode: 'DUAL_CHANNEL', kitchenWarnMinutes: 7, kitchenLateMinutes: 12, takeawayEnabled: true },
  menuRules: {
    defaultSetId: 'main',
    sets: [{ id: 'main', itemIds: ['tikka', 'naan'], prices: {} }, { id: 'bar', itemIds: ['tikka', 'beer'], prices: { tikka: '300' } }],
    areaSets: { barArea: 'bar' }, channelSets: {},
  },
  printers: [
    { id: 'pk', name: 'Kitchen', role: 'BOTH', enabled: true, hostDeviceId: 'tablet', areaId: null, isDefaultBill: true, paperWidth: 80, dpi: 203 },
    { id: 'pb', name: 'Bar', role: 'KOT', enabled: true, hostDeviceId: 'barphone', areaId: 'barArea', paperWidth: 58, dpi: 203 },
  ],
  tables: [
    { table_id: 't1', table_number: 1, capacity: 4, status: 'available', max_parties: 2 },
    { table_id: 't9', table_number: 9, capacity: 2, status: 'available', area_id: 'barArea' },
    { table_id: 't2', table_number: 2, capacity: 2, status: 'occupied' },
  ],
  menu: [{ name: 'All', items: [item('tikka', '240', { takeawayPrice: '250' }), item('naan', '40'), item('beer', '200')] }],
};
const OPEN = { sessions: [{
  id: 'cloud_s1', tableId: 't2', table: { id: 't2', tableNumber: 2 }, openedAt: '2026-12-10T13:40:00.000Z', partySlot: 1, status: 'ACTIVE',
  orders: [
    { id: 'co1', status: 'RECEIVED', dailyOrderNumber: 41, createdAt: '2026-12-10T13:41:00.000Z', kotPrintedAt: '2026-12-10T13:41:05.000Z',
      items: [{ id: 'ci1', menuItemId: 'tikka', name: 'tikka', quantity: 2, servedQty: 1, unitPrice: '240', itemStatus: 'DONE', served: false }] },
    { id: 'co2', status: 'RECEIVED', dailyOrderNumber: 42, createdAt: '2026-12-10T13:59:00.000Z', kotPrintedAt: null,
      items: [{ id: 'ci2', menuItemId: 'naan', name: 'naan', quantity: 1, servedQty: 0, unitPrice: '40', itemStatus: 'PENDING', served: false }] },
  ],
  payments: [],
}] };
const staff = { id: 'staff1', name: 'Ravi', role: 'STAFF' };

function setup() {
  const store = openStore(':memory:');
  store.put('snapshot', SNAPSHOT);
  store.put('openSessions', OPEN);
  const clock = { t: Date.parse('2026-12-10T14:00:00.000Z') };
  const events = createEvents();
  const billing = createBilling(store, { now: () => new Date(clock.t), events });
  const floor = createFloor(billing);
  const order = (tableId, items) => {
    const s = billing.openSession({ tableId, staff });
    return { sid: s.session_id, o: billing.placeOrder({ sessionId: s.session_id, staff, items }).order };
  };
  return { store, clock, events, billing, floor, order, types: () => store.pending().map((e) => e.type) };
}

test('the kitchen sees cloud orders still cooking and new offline ones', () => {
  const { floor, order } = setup();
  const { o } = order('t1', [{ item_id: 'naan', qty: 2, note: 'crisp' }]);
  const q = floor.kitchenQueue();
  assert.deepStrictEqual(q.tickets.map((t) => t.order_id), ['co1', 'co2', o.id]);
  assert.deepStrictEqual([q.diner_status_mode, q.warn_minutes, q.late_minutes], ['DUAL_CHANNEL', 7, 12]);
  assert.strictEqual(q.tickets[0].items[0].item_status, 'done');
  assert.deepStrictEqual([q.tickets[2].table_number, q.tickets[2].order_number, q.tickets[2].items[0].note], [1, 'S-1', 'crisp']);
});

test('serve in steps, repeat taps do nothing, undo brings the ticket back', () => {
  const { floor, order, clock, types } = setup();
  const { o } = order('t1', [{ item_id: 'naan', qty: 3 }]);
  const id = { orderId: o.id, itemId: o.items[0].id, staff };
  const inKitchen = () => floor.kitchenQueue().tickets.some((t) => t.order_id === o.id);
  assert.strictEqual(floor.serve({ ...id, servedQty: 2, actionId: 'a1' }).served_qty, 2);
  const n = types().length;
  assert.strictEqual(floor.serve({ ...id, servedQty: 2, actionId: 'a1' }).served_qty, 2);
  assert.strictEqual(types().length, n);
  floor.serve({ ...id, servedQty: 3, actionId: 'a2' });
  assert.strictEqual(inKitchen(), false);
  assert.ok(floor.kitchenCompleted().tickets.some((t) => t.order_id === o.id));
  assert.throws(() => floor.undoServe({ ...id, actionId: 'a1' }), /UNDO_STALE/);
  assert.strictEqual(floor.undoServe({ ...id, actionId: 'a2' }).served_qty, 2);
  assert.strictEqual(inKitchen(), true);
  clock.t += 2 * 60_000 + 1;
  assert.throws(() => floor.undoServe(id), /UNDO_EXPIRED/);
});

test('cancel part, the rest, then nothing after the bill', () => {
  const { floor, billing, order, types } = setup();
  const { sid, o } = order('t1', [{ item_id: 'naan', qty: 3 }, { item_id: 'tikka', qty: 1 }]);
  const naan = { orderId: o.id, itemId: o.items[0].id, staff };
  assert.strictEqual(floor.cancelItem({ ...naan, qty: 1 }).new_order_total, 320);
  assert.throws(() => floor.cancelItem({ ...naan, qty: 5 }), /INVALID_QTY/);
  floor.cancelItem(naan);
  assert.strictEqual(billing.bill(sid).session_total, 240);
  assert.strictEqual(floor.cancelItem({ ...naan, itemId: o.items[1].id }).order_cancelled, true);
  assert.strictEqual(floor.kitchenQueue().tickets.some((t) => t.order_id === o.id), false);
  const again = billing.placeOrder({ sessionId: sid, staff, items: [{ item_id: 'naan', qty: 1 }] }).order;
  billing.finalizeInvoice({ sessionId: sid, staff });
  assert.throws(() => floor.cancelOrder({ orderId: again.id, staff }), /CANCEL_AFTER_BILL/);
  assert.strictEqual(types().filter((t) => t === 'item_cancelled').length, 3);
});

test('takeaway: token, packing charge, pay, hand over', () => {
  const { floor, billing, types } = setup();
  const s = billing.openTakeaway({ customerName: 'Asha', customerPhone: '9876543210', staff }).data.session_id;
  const r = billing.placeOrder({ sessionId: s, staff, items: [{ item_id: 'tikka', qty: 1 }] });
  assert.deepStrictEqual([r.pickup_token, r.total], ['TK-S1', 270]);
  const row = () => floor.takeawayList().data[0];
  assert.deepStrictEqual([row().total, row().paymentStatus, row().customerName], [270, 'UNPAID', 'Asha']);
  assert.throws(() => floor.handover({ orderId: r.order_id, staff }), /PAYMENT_NOT_COLLECTED/);
  billing.collect({ sessionId: floor.sessionOfOrder(r.order_id), staff, idempotencyKey: 'k-takeaway-1', splits: [{ method: 'CASH', amount: 270 }] });
  assert.strictEqual(row().paymentStatus, 'PAID_CASH');
  floor.handover({ orderId: r.order_id, staff });
  assert.strictEqual(floor.kitchenQueue().tickets.some((t) => t.order_id === r.order_id), false);
  assert.strictEqual(types().at(-1), 'takeaway_handed_over');
});

test('area prices and menus, and two parties on one table', () => {
  const { billing, order } = setup();
  const { sid } = order('t9', [{ item_id: 'tikka', qty: 1 }]);
  assert.strictEqual(billing.bill(sid).session_total, 300);
  assert.throws(() => billing.placeOrder({ sessionId: sid, staff, items: [{ item_id: 'naan', qty: 1 }] }), /ITEM_UNAVAILABLE/);
  billing.openSession({ tableId: 't1', staff });
  assert.strictEqual(billing.openSession({ tableId: 't1', newParty: true, staff }).party_slot, 2);
  assert.throws(() => billing.openSession({ tableId: 't1', newParty: true, staff }), /TABLE_OCCUPIED/);
  assert.strictEqual(billing.tables().find((t) => t.table_id === 't1').groups.length, 2);
});

test('a ticket stays owed to its own printer until it is on paper', () => {
  const { floor, order, clock } = setup();
  const { o } = order('t1', [{ item_id: 'naan', qty: 1 }]);
  const bar = order('t9', [{ item_id: 'beer', qty: 1 }]).o;
  const owed = (deviceId) => floor.pendingPrints({ deviceId }).data.map((j) => j.id);
  // co1 was printed before the outage, co2 never was.
  assert.deepStrictEqual(owed('tablet'), ['co2', o.id]);
  assert.deepStrictEqual(owed('barphone'), [bar.id]);
  assert.deepStrictEqual(owed('someone'), []);
  floor.ackPrint({ orderId: o.id, status: 'failed', printerId: 'pk' });
  assert.deepStrictEqual(owed('tablet'), ['co2', o.id]);
  floor.ackPrint({ orderId: o.id, status: 'printed', printerId: 'pk' });
  assert.deepStrictEqual(owed('tablet'), ['co2']);
  floor.reprint({ orderId: o.id, staff });
  assert.strictEqual(floor.pendingPrints({ deviceId: 'tablet' }).data.find((j) => j.id === o.id).isReprint, true);
  floor.ackPrint({ orderId: o.id, status: 'printed', printerId: 'pk' });
  assert.deepStrictEqual(owed('tablet'), ['co2']);
  clock.t += 31_000;
  assert.deepStrictEqual(floor.unprinted().data.orders.map((x) => x.order_id), ['co2', bar.id]);
});

test('an invoice goes to the tablet with the ledger\'s amounts, not the phone\'s', () => {
  const { floor, order, events } = setup();
  const { sid } = order('t1', [{ item_id: 'naan', qty: 2 }]);
  const at = events.since(0, null);
  const { data } = floor.printBill({ sessionId: sid, staff, bill: { restaurantName: 'Nice Name', grandTotal: 1, items: [] } });
  const [job] = floor.pendingPrints({ deviceId: 'tablet' }).bills;
  assert.deepStrictEqual([job.jobId, job.bill.grandTotal, job.bill.restaurantName, job.bill.invoiceNumber], [data.jobId, 80, 'Nice Name', 'S1/26-27/000001']);
  assert.ok(events.since(at.seq, at.boot).events.some((e) => e.event === 'bill_print_request'));
  floor.ackBill({ jobId: data.jobId, status: 'printed' });
  assert.strictEqual(floor.pendingPrints({ deviceId: 'tablet' }).bills.length, 0);
});

test('Wi-Fi: live updates, one order per request id, a tablet pass opens the kitchen only', async () => {
  const { store, billing, events } = setup();
  const secret = 'b'.repeat(64);
  const status = { cloudOnline: false };
  const server = createServer({ identity: () => ({ restaurantId: 'r1', passSecret: secret }), store, billing, events, status: () => status });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const now = Date.now();
  const passOf = (sid, role) => signPass(secret, { rid: 'r1', sid, name: sid, role, iat: now, exp: now + 60_000 });
  const call = (pass, method, path, body, headers = {}) => fetch(base + path, {
    method, headers: { 'content-type': 'application/json', 'x-station-pass': pass, ...headers }, body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const phone = passOf('staff1', 'STAFF');
  const tablet = passOf('device:k1', 'KITCHEN');
  try {
    const first = (await call(tablet, 'GET', '/v1/events?since=0')).body;
    assert.deepStrictEqual([first.reset, first.serving], [true, true]);
    const held = call(tablet, 'GET', `/v1/events?since=${first.seq}&boot=${first.boot}`);
    const open = await call(phone, 'POST', '/v1/sessions', { table_id: 't1' });
    const place = () => call(phone, 'POST', '/v1/orders', { session_id: open.body.session_id, items: [{ item_id: 'naan', qty: 1 }] }, { 'x-request-id': 'req-1' });
    const a = await place();
    const b = await place();
    assert.strictEqual(a.body.order_id, b.body.order_id);
    let got = (await held).body;
    while (!got.events.some((e) => e.event === 'new_order')) got = (await call(tablet, 'GET', `/v1/events?since=${got.seq}&boot=${got.boot}`)).body;
    assert.strictEqual(got.events.find((e) => e.event === 'new_order').data.orderId, a.body.order_id);
    assert.strictEqual((await call(tablet, 'GET', '/v1/kitchen/orders')).body.tickets.length, 3);
    assert.strictEqual((await call(tablet, 'POST', '/v1/orders', {})).status, 403);
    assert.strictEqual((await call(tablet, 'GET', '/v1/snapshot')).status, 404);
    // The internet is back and everything is uploaded: a held request answers at once.
    const last = call(tablet, 'GET', `/v1/events?since=${got.seq}&boot=${got.boot}&serving=1`);
    await new Promise((r) => setTimeout(r, 50));
    status.cloudOnline = true;
    events.wake();
    assert.strictEqual((await last).body.serving, false);
    // Online, a device keeps listening and hears the next takeover at once.
    const next = call(phone, 'GET', `/v1/events?since=${got.seq}&boot=${got.boot}&serving=0`);
    await new Promise((r) => setTimeout(r, 50));
    status.cloudOnline = false;
    events.wake();
    assert.strictEqual((await next).body.serving, true);
    assert.strictEqual((await call(phone, 'GET', `/v1/events?since=${got.seq}&boot=${got.boot}&serving=0`)).body.serving, true);
    status.cloudOnline = true;
    assert.strictEqual((await call(tablet, 'GET', '/v1/kitchen/orders')).body.error, 'USE_CLOUD');
  } finally { server.close(); }
});

test('bills add up round by round, and cancelling never adds GST twice', () => {
  const store = openStore(':memory:');
  store.put('snapshot', { ...SNAPSHOT, charges: [{ id: 'cover', name: 'Cover', type: 'FIXED_PER_TABLE', value: 30, applyOn: 'SUBTOTAL', isActive: true, channels: ['DINE_IN'], taxTreatment: 'EXEMPT' }],
    taxConfig: { gstRegistered: true, taxRate: 5, pricesIncludeTax: false }, menuRules: null,
    menu: [{ name: 'All', items: [item('soup', '110'), item('cake', '105')] }] });
  const billing = createBilling(store);
  const floor = createFloor(billing);
  const { session_id: sid } = billing.openSession({ tableId: 't1', staff });
  const soup = () => billing.placeOrder({ sessionId: sid, staff, items: [{ item_id: 'soup', qty: 1 }] });
  soup(); soup();
  // 110 + 5.50 → 116 a round (the first also carries the ₹30 cover), not 231 for the table.
  assert.strictEqual(billing.bill(sid).total_payable, 146 + 116);
  const b = billing.bill(sid);
  assert.strictEqual(Math.round((b.session_total + b.service_charge_total + b.tax_total + b.round_off) * 100) / 100, b.total_payable);

  store.put('snapshot', { ...store.get('snapshot').value, taxConfig: { gstRegistered: true, taxRate: 5, pricesIncludeTax: true }, charges: [] });
  const { session_id: s2 } = billing.openSession({ tableId: 't9', staff });
  const { order } = billing.placeOrder({ sessionId: s2, staff, items: [{ item_id: 'cake', qty: 2 }] });
  assert.strictEqual(order.price.total, 210);
  assert.strictEqual(floor.cancelItem({ orderId: order.id, itemId: order.items[0].id, qty: 1, staff }).new_order_total, 105);
});
