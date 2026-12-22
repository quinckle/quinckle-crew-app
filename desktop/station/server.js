/**
 * The station's LAN server (STATION.md §3). Crew devices on the venue Wi-Fi
 * reach it at http://<lan ip>:7420 when the internet is down.
 *
 *   GET /health          no pass: is a station here, for which venue
 *   GET /v1/whoami       pass check
 *   GET /v1/snapshot     the mirrored menu, tables, taxes, methods…
 *   GET /v1/open-sessions
 *
 *   GET /v1/events?since=&boot=   live updates; held open until something happens
 *
 *   GET  /v1/lock/staff     a device's own pass (role DEVICE): who can sign in
 *   POST /v1/lock/sign-in   staffId + PIN → that person's pass (lock.js)
 *   POST /v1/lock/pin       the main station only: a manager's PIN alone
 *   A device's own pass opens these two and nothing else.
 *
 * Everything in ROUTES below is served only while the station is the till
 * (`serving`); otherwise it answers USE_CLOUD and devices go to the cloud.
 * A kitchen tablet's pass opens the kitchen and printing routes only.
 *
 * Every /v1 call needs `X-Station-Pass` signed for this venue.
 */
const http = require('node:http');
const { verifyPass } = require('./pass');
const { BillingError } = require('./billing');
const { createFloor } = require('./floor');
const { createLock, publicSnapshot } = require('./lock');

const MAX_BODY = 256 * 1024;
/** Shorter than any client or router timeout. */
const HOLD_MS = 20_000;
const KEEP_ANSWERS = 1000;

/** [method, path, handler, open to a kitchen tablet]. `m` = the path's ids. */
const ROUTES = [
  ['GET', '/v1/tables', ({ billing }) => ({ tables: billing.tables(), station: billing.limits() })],
  ['POST', '/v1/sessions', ({ billing, b, staff }) => billing.openSession({ tableId: b.table_id, newParty: b.new_party === true, staff })],
  ['POST', '/v1/takeaway/session', ({ billing, b, staff }) => billing.openTakeaway({ customerName: b.customerName, customerPhone: b.customerPhone, areaId: b.area_id ?? null, staff })],
  ['GET', '/v1/sessions/:id/bill', ({ billing, m }) => billing.bill(m[0])],
  ['GET', '/v1/sessions/:id/collectible', ({ billing, m }) => billing.collectible(m[0])],
  ['POST', '/v1/sessions/:id/finalize-invoice', ({ billing, m, staff }) => billing.finalizeInvoice({ sessionId: m[0], staff })],
  ['DELETE', '/v1/sessions/:id', ({ billing, m, staff }) => billing.closeSession({ sessionId: m[0], staff })],
  ['POST', '/v1/orders', ({ billing, b, staff }) => billing.placeOrder({ sessionId: b.session_id, items: b.items, adjustments: b.adjustments ?? null, staff })],
  ['GET', '/v1/orders/active', ({ floor }) => floor.activeOrders()],
  ['GET', '/v1/orders/takeaway', ({ floor }) => floor.takeawayList()],
  ['GET', '/v1/orders/:id/payment-context', ({ floor, m }) => floor.paymentContext(m[0])],
  ['POST', '/v1/orders/:id/handover', ({ floor, m, staff }) => floor.handover({ orderId: m[0], staff })],
  ['POST', '/v1/orders/:id/cancel', ({ floor, m, b, staff }) => floor.cancelOrder({ orderId: m[0], reason: reasonOf(b), staff })],
  ['POST', '/v1/orders/:id/items/:id/cancel', ({ floor, m, b, staff }) => floor.cancelItem({ orderId: m[0], itemId: m[1], qty: b.qty ?? null, reason: reasonOf(b), staff })],
  ['POST', '/v1/orders/:id/items/:id/serve', ({ floor, m, b, staff }) => floor.serve({ orderId: m[0], itemId: m[1], servedQty: b.served_qty, actionId: b.action_id ?? null, staff })],
  ['POST', '/v1/orders/:id/items/:id/serve/undo', ({ floor, m, b, staff }) => floor.undoServe({ orderId: m[0], itemId: m[1], actionId: b.action_id ?? null, staff })],
  ['POST', '/v1/payments/collect-session', ({ billing, b, staff }) => billing.collect({ ...payment(b), sessionId: b.session_id, staff })],
  ['POST', '/v1/payments/collect', ({ billing, floor, b, staff }) => ({ ...billing.collect({ ...payment(b), sessionId: floor.sessionOfOrder(b.order_id), staff }), order_id: b.order_id })],
  ['GET', '/v1/kitchen/orders', ({ floor }) => floor.kitchenQueue(), true],
  ['GET', '/v1/kitchen/completed', ({ floor, q }) => floor.kitchenCompleted({ page: Number(q.get('page')) || 1, limit: Math.min(100, Number(q.get('limit')) || 30) }), true],
  ['POST', '/v1/kitchen/orders/:id/items/:id/status', ({ floor, m, b, staff }) => floor.setItemStatus({ orderId: m[0], itemId: m[1], status: b.item_status, staff }), true],
  ['GET', '/v1/printers', ({ floor }) => floor.printerList(), true],
  ['GET', '/v1/print/status', ({ floor }) => floor.printStatus(), true],
  ['GET', '/v1/print/pending', ({ floor, q, req }) => floor.pendingPrints({ deviceId: req.headers['x-print-device'], limit: Math.min(100, Number(q.get('limit')) || 25) }), true],
  ['GET', '/v1/print/unprinted', ({ floor }) => floor.unprinted(), true],
  ['POST', '/v1/print/ack', ({ floor, b }) => floor.ackPrint({ orderId: b.orderId, status: b.status, printerId: b.printerId ?? null }), true],
  ['POST', '/v1/print/nudge', ({ floor }) => floor.nudge(), true],
  ['POST', '/v1/print/reprint', ({ floor, b, staff }) => floor.reprint({ orderId: b.orderId, staff })],
  ['POST', '/v1/print/bill', ({ floor, b, staff }) => floor.printBill({ sessionId: b.sessionId, printerId: b.printerId ?? null, printerIds: b.printerIds ?? null, bill: b.bill ?? null, upiOmitAmount: b.upiOmitAmount === true, staff })],
  ['POST', '/v1/print/bill-ack', ({ floor, b }) => floor.ackBill({ jobId: b.jobId, status: b.status, errorMessage: b.errorMessage ?? null }), true],
].map(([method, path, run, kitchen = false]) => ({ method, re: new RegExp(`^${path.replace(/:id/g, '([^/]+)')}$`), run, kitchen }));

const reasonOf = (b) => ({ reasonCode: b.reasonCode ?? null, reasonText: typeof b.reasonText === 'string' ? b.reasonText.slice(0, 300) : null });
const payment = (b) => ({ splits: b.splits, idempotencyKey: b.idempotency_key, cardReference: b.card_reference ?? null, freeTable: b.free_table === true });

const PORT = Number(process.env.QUINCKLE_STATION_PORT) || 7420;

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    // The desktop renderer (app:// origin) and the web harness call this too.
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-station-pass, x-request-id, x-print-device',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  });
  res.end(json);
}

/**
 * Read a JSON body (small; billing bodies are a few KB).
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new BillingError('BODY_TOO_LARGE', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new BillingError('BAD_JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{ identity(): any, store: any, status(): any, billing: any }} ctx
 */
function createServer(ctx) {
  const floor = ctx.billing ? createFloor(ctx.billing) : null;
  const lock = createLock({ store: ctx.store });
  const serving = () => { const st = ctx.status(); return st.serving ?? st.cloudOnline === false; };
  /**
   * Answers by the device's request id. Wi-Fi can drop after the station acted
   * but before the phone heard; the phone asks again with the same id and gets
   * the same answer instead of a second order.
   */
  const answered = new Map();
  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, 'http://station');
    // One line per request so a Wi-Fi test shows whether phones reach us.
    if (url.pathname !== '/health' && url.pathname !== '/v1/events') {
      const started = Date.now();
      res.on('finish', () => console.log(`[station] ${req.method} ${url.pathname} -> ${res.statusCode} (${Date.now() - started} ms) from ${req.socket.remoteAddress}`));
    }
    const id = ctx.identity();

    if (url.pathname === '/health') {
      return send(res, 200, {
        ok: true,
        service: 'quinckle-station',
        restaurantId: id?.restaurantId ?? null,
        ...ctx.status(),
      });
    }

    if (!url.pathname.startsWith('/v1/')) return send(res, 404, { ok: false, error: 'NOT_FOUND' });
    if (!id) return send(res, 503, { ok: false, error: 'STATION_NOT_READY' });

    const pass = verifyPass(id.passSecret, req.headers['x-station-pass'], id.restaurantId);
    if (!pass) return send(res, 401, { ok: false, error: 'BAD_PASS' });

    // A device's own pass: only the lock screen, and only while this PC is the till.
    if (pass.role === 'DEVICE' || url.pathname.startsWith('/v1/lock/')) {
      if (pass.role !== 'DEVICE') return send(res, 403, { ok: false, error: 'DEVICE_ONLY' });
      const isStaff = req.method === 'GET' && url.pathname === '/v1/lock/staff';
      const isSignIn = req.method === 'POST' && url.pathname === '/v1/lock/sign-in';
      const isPin = req.method === 'POST' && url.pathname === '/v1/lock/pin';
      if (!isStaff && !isSignIn && !isPin) return send(res, 403, { ok: false, error: 'LOCK_SCREEN_ONLY' });
      if (!serving()) { ctx.recheck?.(); return send(res, 409, { ok: false, error: 'USE_CLOUD' }); }
      try {
        if (isStaff) return send(res, 200, { ok: true, ...lock.roster(pass) });
        const b = await readBody(req);
        const who = { secret: id.passSecret, restaurantId: id.restaurantId };
        return send(res, 200, { ok: true, ...(await (isPin ? lock.managerSignIn(pass, b, who) : lock.signIn(pass, b, who))) });
      } catch (err) {
        if (!(err instanceof BillingError)) {
          console.error('[station]', req.method, url.pathname, err);
          return send(res, 500, { ok: false, error: 'STATION_ERROR' });
        }
        return send(res, err.status, { ok: false, error: err.code });
      }
    }

    if (req.method === 'GET' && url.pathname === '/v1/whoami') {
      return send(res, 200, { ok: true, staffId: pass.sid, name: pass.name, role: pass.role });
    }
    if (req.method === 'GET' && url.pathname === '/v1/events') {
      const from = Number(url.searchParams.get('since')) || 0;
      const boot = url.searchParams.get('boot');
      // The device says what it last heard; if that changed since, answer now.
      const knew = url.searchParams.get('serving');
      const stale = knew !== null && (knew === '1') !== serving();
      const out = ctx.events
        ? await ctx.events.wait(from, boot, stale ? 0 : HOLD_MS, (done) => req.on('close', done))
        : { boot: null, seq: 0, reset: true, events: [] };
      if (res.destroyed) return undefined;
      return send(res, 200, { ok: true, serving: serving(), ...out });
    }
    const kitchenPass = pass.role === 'KITCHEN';
    if (!kitchenPass && req.method === 'GET' && url.pathname === '/v1/snapshot') {
      const snap = ctx.store.get('snapshot');
      return snap ? send(res, 200, { ok: true, takenAt: snap.updatedAt, data: publicSnapshot(snap.value) })
        : send(res, 503, { ok: false, error: 'NO_SNAPSHOT' });
    }
    if (!kitchenPass && req.method === 'GET' && url.pathname === '/v1/open-sessions') {
      const open = ctx.store.get('openSessions');
      return open ? send(res, 200, { ok: true, takenAt: open.updatedAt, data: open.value })
        : send(res, 503, { ok: false, error: 'NO_OPEN_SESSIONS' });
    }

    let m = null;
    const route = ROUTES.find((r) => r.method === req.method && (m = url.pathname.match(r.re)));
    if (!route) return send(res, 404, { ok: false, error: 'NOT_FOUND' });
    if (kitchenPass && !route.kitchen) return send(res, 403, { ok: false, error: 'KITCHEN_ONLY' });
    // Takeover only: while this PC reaches the cloud, the cloud is the till.
    // A device asking anyway has probably just lost the internet, so look again now.
    if (!serving()) { ctx.recheck?.(); return send(res, 409, { ok: false, error: 'USE_CLOUD' }); }
    const rid = req.method !== 'GET' && req.headers['x-request-id'] ? `${pass.sid}:${req.headers['x-request-id']}` : null;
    if (rid && answered.has(rid)) return send(res, ...answered.get(rid));
    const staff = { id: pass.sid, name: pass.name ?? null, role: pass.role ?? null };
    let answer;
    try {
      const b = req.method === 'POST' ? await readBody(req) : {};
      answer = [200, route.run({ billing: ctx.billing, floor, b: b && typeof b === 'object' ? b : {}, m: m.slice(1).map(decodeURIComponent), q: url.searchParams, req, staff })];
    } catch (err) {
      if (!(err instanceof BillingError)) {
        console.error('[station]', req.method, url.pathname, err);
        return send(res, 500, { ok: false, success: false, error: 'STATION_ERROR' });
      }
      answer = [err.status, { ok: false, success: false, error: err.code }];
    }
    if (rid) {
      answered.set(rid, answer);
      if (answered.size > KEEP_ANSWERS) answered.delete(answered.keys().next().value);
    }
    return send(res, ...answer);
  });
  return server;
}

module.exports = { createServer, PORT };
