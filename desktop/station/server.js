/**
 * The station's LAN server (STATION.md §3). Crew devices on the venue Wi-Fi
 * reach it at http://<lan ip>:7420 when the internet is down.
 *
 *   GET /health          no pass: is a station here, for which venue
 *   GET /v1/whoami       pass check
 *   GET /v1/snapshot     the mirrored menu, tables, taxes, methods…
 *   GET /v1/open-sessions
 *
 * Every /v1 call needs `X-Station-Pass` signed for this venue. Billing routes
 * (sessions, orders, payments) come in the next step.
 */
const http = require('node:http');
const { verifyPass } = require('./pass');

const PORT = Number(process.env.QUINCKLE_STATION_PORT) || 7420;

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    // The desktop renderer (app:// origin) and the web harness call this too.
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-station-pass',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(json);
}

/**
 * @param {{ identity(): any, store: any, status(): any }} ctx
 */
function createServer(ctx) {
  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, 'http://station');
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
    return send(res, 404, { ok: false, error: 'NOT_FOUND' });
  });
  return server;
}

module.exports = { createServer, PORT };
