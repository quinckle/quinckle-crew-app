/**
 * The station's LAN server (STATION.md §3). Crew devices on the venue Wi-Fi
 * reach it at http://<lan ip>:7420 when the internet is down.
 *
 *   GET /health          no pass: is a station here, for which venue
 *   GET /v1/whoami       pass check
 *   GET /v1/snapshot     the mirrored menu, tables, taxes, methods…
 *   GET /v1/open-sessions
 *
 * Billing (only while this PC has no internet — online, devices use the cloud):
 *   GET    /v1/tables
 *   POST   /v1/sessions                        { table_id }
 *   GET    /v1/sessions/:id/bill
 *   GET    /v1/sessions/:id/collectible
 *   POST   /v1/sessions/:id/finalize-invoice
 *   DELETE /v1/sessions/:id
 *   POST   /v1/orders                          { session_id, items }
 *   POST   /v1/payments/collect-session        { session_id, splits, idempotency_key }
 *
 * Every /v1 call needs `X-Station-Pass` signed for this venue.
 */
const http = require('node:http');
const { verifyPass } = require('./pass');
const { BillingError } = require('./billing');

const MAX_BODY = 256 * 1024;

const PORT = Number(process.env.QUINCKLE_STATION_PORT) || 7420;

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    // The desktop renderer (app:// origin) and the web harness call this too.
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-station-pass',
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
  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, 'http://station');
    // One line per request so a Wi-Fi test shows whether phones reach us.
    if (url.pathname !== '/health') {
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

    if (req.method === 'GET' && url.pathname === '/v1/whoami') {
      return send(res, 200, { ok: true, staffId: pass.sid, name: pass.name, role: pass.role });
    }
    if (req.method === 'GET' && url.pathname === '/v1/snapshot') {
      const snap = ctx.store.get('snapshot');
      return snap ? send(res, 200, { ok: true, takenAt: snap.updatedAt, data: snap.value })
        : send(res, 503, { ok: false, error: 'NO_SNAPSHOT' });
    }
    if (req.method === 'GET' && url.pathname === '/v1/open-sessions') {
      const open = ctx.store.get('openSessions');
      return open ? send(res, 200, { ok: true, takenAt: open.updatedAt, data: open.value })
        : send(res, 503, { ok: false, error: 'NO_OPEN_SESSIONS' });
    }
    // ── billing ──
    const { billing } = ctx;
    const staff = { id: pass.sid, name: pass.name ?? null, role: pass.role ?? null };
    const route = `${req.method} ${url.pathname.replace(/\/v1\/sessions\/[^/]+/, '/v1/sessions/:id')}`;
    const sid = url.pathname.match(/^\/v1\/sessions\/([^/]+)/)?.[1];
    const handlers = {
      'GET /v1/tables': () => ({ tables: billing.tables(), station: billing.limits() }),
      'POST /v1/sessions': (b) => billing.openSession({ tableId: b.table_id, staff }),
      'GET /v1/sessions/:id/bill': () => billing.bill(sid),
      'GET /v1/sessions/:id/collectible': () => billing.collectible(sid),
      'POST /v1/sessions/:id/finalize-invoice': () => billing.finalizeInvoice({ sessionId: sid, staff }),
      'DELETE /v1/sessions/:id': () => billing.closeSession({ sessionId: sid, staff }),
      'POST /v1/orders': (b) => billing.placeOrder({ sessionId: b.session_id, items: b.items, staff }),
      'POST /v1/payments/collect-session': (b) => billing.collect({
        sessionId: b.session_id, splits: b.splits, idempotencyKey: b.idempotency_key,
        cardReference: b.card_reference ?? null, freeTable: b.free_table === true, staff,
      }),
    };
    const handler = handlers[route];
    if (!handler) return send(res, 404, { ok: false, error: 'NOT_FOUND' });
    // Takeover only: while this PC reaches the cloud, the cloud is the till.
    if (ctx.status().cloudOnline !== false) return send(res, 409, { ok: false, error: 'USE_CLOUD' });
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      return send(res, 200, handler(body));
    } catch (err) {
      if (err instanceof BillingError) return send(res, err.status, { ok: false, success: false, error: err.code });
      return send(res, 500, { ok: false, success: false, error: 'STATION_ERROR' });
    }
  });
  return server;
}

module.exports = { createServer, PORT };
