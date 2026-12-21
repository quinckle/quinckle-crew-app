/**
 * The lock screen without internet: staff list and PIN sign-in over the LAN
 * server, with a device's own pass. `npm test` in desktop/.
 */
process.env.QUINCKLE_STATION_PORT = '17421';
const { test } = require('node:test');
const assert = require('node:assert');
const { randomBytes, scryptSync } = require('node:crypto');
const { createServer } = require('./server');
const { signPass, verifyPass } = require('./pass');
const { verifyPin } = require('./lock');

const SECRET = 'e'.repeat(64);
const RID = 'rest_1';
const hash = (pin) => {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${scryptSync(pin, salt, 32).toString('base64')}`;
};

const snapshot = {
  restaurant: { id: RID, name: 'Hotel Test' },
  staff: [
    { id: 's1', name: 'Asha', role: 'CASHIER', phone: '9000000001', photoUrl: null, capabilities: ['BILLING'], pinHash: hash('2468') },
    { id: 's2', name: 'Ravi', role: 'STEWARD', phone: '9000000002', photoUrl: null, capabilities: [], pinHash: null },
  ],
};

function start({ serving = true } = {}) {
  const state = { serving };
  const store = { get: (k) => (k === 'snapshot' ? { updatedAt: 't', value: snapshot } : null) };
  const server = createServer({
    identity: () => ({ restaurantId: RID, passSecret: SECRET }),
    store,
    status: () => ({ serving: state.serving }),
    billing: null,
    events: null,
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, state, port: server.address().port })));
}

const now = Date.now();
const devicePass = (extra = {}) => signPass(SECRET, { rid: RID, sid: 'dev1', name: 'Counter', role: 'DEVICE', kind: 'SHARED', own: null, iat: now, exp: now + 60_000, ...extra });
const staffPass = signPass(SECRET, { rid: RID, sid: 's1', name: 'Asha', role: 'CASHIER', iat: now, exp: now + 60_000 });

function call(port, method, path, pass, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'x-station-pass': pass, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

test('verifyPin reads the backend hash format', async () => {
  const h = hash('1357');
  assert.equal(await verifyPin('1357', h), true);
  assert.equal(await verifyPin('1358', h), false);
  assert.equal(await verifyPin('1357', 'bcrypt$x$y'), false);
  assert.equal(await verifyPin('1357', null), false);
});

test('a device signs someone in with a PIN, without internet', async () => {
  const { server, port } = await start();
  try {
    const list = await call(port, 'GET', '/v1/lock/staff', devicePass());
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.staff.map((s) => [s.id, s.hasPin]), [['s1', true], ['s2', false]]);
    assert.ok(!JSON.stringify(list.body).includes('scrypt$'), 'no PIN hashes on the wire');

    const wrong = await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '1111' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, 'INVALID_PIN');

    const noPin = await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's2', pin: '1111' });
    assert.equal(noPin.body.error, 'NO_PIN');

    const ok = await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '2468' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.name, 'Asha');
    assert.equal(ok.body.user.restaurant_name, 'Hotel Test');
    assert.deepEqual(ok.body.user.capabilities, ['BILLING']);
    const p = verifyPass(SECRET, ok.body.pass, RID);
    assert.equal(p.sid, 's1');
    assert.equal(p.role, 'CASHIER');

    // That person's pass now works on the station like a cloud-issued one.
    const who = await call(port, 'GET', '/v1/whoami', ok.body.pass);
    assert.equal(who.body.staffId, 's1');
  } finally {
    server.close();
  }
});

test('five wrong PINs lock that person out', async () => {
  const { server, port } = await start();
  try {
    for (let i = 0; i < 4; i++) {
      assert.equal((await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '0000' })).body.error, 'INVALID_PIN');
    }
    assert.equal((await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '0000' })).body.error, 'PIN_LOCKED_OUT');
    // Even the right PIN waits now.
    assert.equal((await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '2468' })).body.error, 'PIN_LOCKED_OUT');
  } finally {
    server.close();
  }
});

test('a device pass opens only the lock screen, and staff passes cannot use it', async () => {
  const { server, port } = await start();
  try {
    assert.equal((await call(port, 'GET', '/v1/snapshot', devicePass())).body.error, 'LOCK_SCREEN_ONLY');
    assert.equal((await call(port, 'GET', '/v1/tables', devicePass())).body.error, 'LOCK_SCREEN_ONLY');
    assert.equal((await call(port, 'GET', '/v1/whoami', devicePass())).body.error, 'LOCK_SCREEN_ONLY');
    assert.equal((await call(port, 'GET', '/v1/lock/staff', staffPass)).body.error, 'DEVICE_ONLY');
    // Staff see the snapshot, but never the PIN hashes or phone numbers.
    const snap = await call(port, 'GET', '/v1/snapshot', staffPass);
    assert.equal(snap.status, 200);
    assert.ok(!JSON.stringify(snap.body).includes('scrypt$'));
    assert.equal(snap.body.data.staff[0].phone, undefined);
  } finally {
    server.close();
  }
});

test('a personal phone sees and signs in only its owner', async () => {
  const { server, port } = await start();
  try {
    const mine = devicePass({ kind: 'PERSONAL', own: 's2' });
    const list = await call(port, 'GET', '/v1/lock/staff', mine);
    assert.deepEqual(list.body.staff.map((s) => s.id), ['s2']);
    assert.equal((await call(port, 'POST', '/v1/lock/sign-in', mine, { staffId: 's1', pin: '2468' })).body.error, 'NOT_THIS_DEVICE');
  } finally {
    server.close();
  }
});

test('while the PC still has internet, devices are sent to the cloud', async () => {
  const { server, port } = await start({ serving: false });
  try {
    assert.equal((await call(port, 'GET', '/v1/lock/staff', devicePass())).body.error, 'USE_CLOUD');
    assert.equal((await call(port, 'POST', '/v1/lock/sign-in', devicePass(), { staffId: 's1', pin: '2468' })).body.error, 'USE_CLOUD');
  } finally {
    server.close();
  }
});
