/**
 * Adday Bangali, 20 Dec 2026: Bluetooth prints failed after the app restarted,
 * and on a phone that took the printer over, until someone scanned.
 *
 * Run (no npm script: anything in package.json moves the OTA fingerprint):
 *     npx tsx --test services/__tests__/bluetoothDevices.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBluetoothDevices, NO_ANSWER, NOT_ALLOWED, NOT_PAIRED } from '../bluetoothDevices';

const A = '66:32:00:00:00:01';
const B = '66:32:00:00:00:02';

/** Stands in for the native module: it prints only to what it has listed. */
function phone(paired: string[], opts: { allowed?: boolean; silent?: boolean } = {}) {
  const state = { paired, allowed: opts.allowed ?? true, native: new Set<string>(), lookups: 0 };
  const devices = createBluetoothDevices({
    allowed: async () => state.allowed,
    timeoutMs: 20,
    listPaired: () => {
      state.lookups++;
      if (opts.silent) return new Promise(() => {});
      state.paired.forEach((p) => state.native.add(p));
      return Promise.resolve(state.paired.map((macAddress) => ({ macAddress })));
    },
  });
  const print = async (address: string) => {
    await devices.ensure(address);
    assert.ok(state.native.has(address), 'Bluetooth Device Not Found');
  };
  return { state, devices, print };
}

test('the first print after the app starts works without a scan', async () => {
  await phone([A]).print(A);
});

test('looks the printers up once, not on every print', async () => {
  const p = phone([A]);
  for (let i = 0; i < 5; i++) await p.print(A);
  assert.equal(p.state.lookups, 1);
});

test('tickets arriving together share one lookup', async () => {
  const p = phone([A, B]);
  await Promise.all([p.print(A), p.print(B), p.print(A)]);
  assert.equal(p.state.lookups, 1);
});

test('a scan counts as a lookup', async () => {
  const p = phone([A]);
  p.state.native.add(A);
  p.devices.remember([{ macAddress: A }]);
  await p.print(A);
  assert.equal(p.state.lookups, 0);
});

test('a printer this phone was never paired with says so, and prints once paired', async () => {
  const p = phone([B]);
  await assert.rejects(p.print(A), { message: NOT_PAIRED });
  p.state.paired.push(A);
  await p.print(A);
});

test('without the permission it says so and never calls the native side', async () => {
  const p = phone([A], { allowed: false });
  await assert.rejects(p.print(A), { message: NOT_ALLOWED });
  assert.equal(p.state.lookups, 0);
  p.state.allowed = true;
  await p.print(A);
});

test('a lookup that never answers fails instead of hanging, and the next print tries again', async () => {
  const p = phone([A], { silent: true });
  await assert.rejects(p.print(A), { message: NO_ANSWER });
  await assert.rejects(p.print(A), { message: NO_ANSWER });
  assert.equal(p.state.lookups, 2);
});
