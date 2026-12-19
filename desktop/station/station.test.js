/**
 * Station controller against a fake cloud. Run with Electron's Node (it has
 * node:sqlite): `npm test` in desktop/.
 */
process.env.QUINCKLE_STATION_PORT = '17420';
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createStation } = require('./index');
const { signPass } = require('./pass');

const SECRET = 'f'.repeat(64);
const RID = 'rest_1';

function fakeCloud() {
  const calls = [];
  let up = true;
  const server = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    if (!up) { req.socket.destroy(); return; }
    const ok = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, data })); };
    if (req.headers['x-device-token'] !== 'qdv_test') { res.writeHead(401); return res.end('{}'); }
    if (req.url === '/api/crew/station/me') return ok({ isStation: true, station: { id: 'st1', restaurantId: RID, billPrefix: 'S1', passSecret: SECRET } });
    if (req.url === '/api/crew/station/heartbeat') return ok({ ok: true });
    if (req.url === '/api/crew/station/snapshot') return ok({ menu: [{ name: 'Starters' }], billPrefix: 'S1' });
    if (req.url === '/api/crew/station/open-sessions') return ok({ sessions: [{ id: 'sess1' }] });
    res.writeHead(404); res.end('{}');
  });
  return { server, calls, setUp: (v) => { up = v; } };
}

const get = (path, headers = {}) => fetch(`http://127.0.0.1:17420${path}`, { headers }).then(async (r) => ({ status: r.status, body: await r.json() }));

test('becomes the station, mirrors, serves with a pass, keeps serving offline', async () => {
  const cloud = fakeCloud();
  await new Promise((r) => cloud.server.listen(0, '127.0.0.1', r));
  const apiBase = `http://localhost:${cloud.server.address().port}`;
  const st = createStation({ dataDir: ':memory:', allowedHosts: new Set(), log: { log() {}, error() {} } });
  try {
    st.configure({ apiBase, deviceToken: 'qdv_test' });
    await st._tick();
    await new Promise((r) => setTimeout(r, 100));

    const s1 = st.status();
    assert.equal(s1.isStation, true);
    assert.equal(s1.cloudOnline, true);
    assert.ok(s1.snapshotAt && s1.sessionsAt);

    const health = await get('/health');
    assert.equal(health.body.restaurantId, RID);

    assert.equal((await get('/v1/snapshot')).status, 401);
    const now = Date.now();
    const pass = signPass(SECRET, { rid: RID, sid: 'staff1', name: 'Ravi', role: 'STEWARD', iat: now, exp: now + 60_000 });
    const wrongVenue = signPass(SECRET, { rid: 'other', sid: 'x', iat: now, exp: now + 60_000 });
    assert.equal((await get('/v1/snapshot', { 'x-station-pass': wrongVenue })).status, 401);
    const snap = await get('/v1/snapshot', { 'x-station-pass': pass });
    assert.equal(snap.status, 200);
    assert.deepEqual(snap.body.data.menu, [{ name: 'Starters' }]);

    // Internet drops: the station notices and still serves from its mirror.
    // One lost request is a blip; the second makes it an outage.
    cloud.setUp(false);
    await st._tick();
    assert.equal(st.status().cloudOnline, true);
    await st._tick();
    const s2 = st.status();
    assert.equal(s2.cloudOnline, false);
    assert.ok(s2.offlineSince);
    const open = await get('/v1/open-sessions', { 'x-station-pass': pass });
    assert.deepEqual(open.body.data.sessions, [{ id: 'sess1' }]);

    // Back: offline clears.
    cloud.setUp(true);
    await st._tick();
    assert.equal(st.status().cloudOnline, true);
    assert.equal(st.status().offlineSince, null);
  } finally {
    st.stop();
    cloud.server.close();
  }
});

test('the outbox keeps order and acks up to a seq', () => {
  const { openStore } = require('./store');
  const s = openStore(':memory:');
  s.record({ id: 'st_a', type: 'session.open', at: 't1', payload: { a: 1 } });
  const seq2 = s.record({ id: 'st_b', type: 'order.place', at: 't2', payload: {} });
  s.record({ id: 'st_c', type: 'payment.collect', at: 't3', payload: {} });
  assert.deepEqual(s.pending().map((e) => e.id), ['st_a', 'st_b', 'st_c']);
  assert.throws(() => s.record({ id: 'st_a', type: 'x', at: 't', payload: {} }));
  s.ack(seq2);
  assert.deepEqual(s.pending().map((e) => e.id), ['st_c']);
  s.close();
});
