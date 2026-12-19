/**
 * The "Print failed" list behind the strip on every Crew screen.
 * Run: npx tsx --test services/__tests__/printFailures.test.ts
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllPrintFailures, clearPrintFailure, getPrintFailures, keepPrintFailuresFor,
  reportPrintFailure, retryPrintFailures,
} from '../printFailures';

const keys = () => getPrintFailures().failures.map((f) => f.key);
const add = (key: string, printerId: string, retry: () => Promise<boolean>) =>
  reportPrintFailure({ key, label: key, printerId, retry });

beforeEach(() => clearAllPrintFailures());

test('the same ticket failing twice is listed once', () => {
  add('a', 'p1', async () => true);
  add('a', 'p1', async () => true);
  assert.deepEqual(keys(), ['a']);
});

test('a later success on any path clears it', () => {
  add('a', 'p1', async () => true);
  add('b', 'p1', async () => true);
  clearPrintFailure('a');
  assert.deepEqual(keys(), ['b']);
});

test('reprint goes oldest first and empties the list', async () => {
  const order: string[] = [];
  for (const k of ['a', 'b', 'c']) add(k, 'p1', async () => { order.push(k); return true; });
  await retryPrintFailures();
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.deepEqual(keys(), []);
});

test('a dead printer is tried once, and other printers still print', async () => {
  let dead = 0;
  add('a', 'kitchen', async () => { dead++; return false; });
  add('b', 'kitchen', async () => { dead++; return false; });
  add('c', 'bar', async () => true);
  await retryPrintFailures();
  assert.equal(dead, 1);
  assert.deepEqual(keys(), ['a', 'b']);
  assert.equal(getPrintFailures().retrying, false);
});

test('a second tap while printing does nothing', async () => {
  let runs = 0;
  add('a', 'p1', () => new Promise((r) => { runs++; setTimeout(() => r(true), 10); }));
  await Promise.all([retryPrintFailures(), retryPrintFailures()]);
  assert.equal(runs, 1);
});

test('tickets for a printer moved to another device are dropped', () => {
  add('a', 'p1', async () => true);
  add('b', 'p2', async () => true);
  keepPrintFailuresFor(['p2']);
  assert.deepEqual(keys(), ['b']);
});
