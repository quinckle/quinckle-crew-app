/**
 * The station's local database (node:sqlite, built into Electron).
 *
 *   kv      — the mirror: snapshot, open bills, station identity, timestamps
 *   outbox  — what happened offline, in order, waiting to upload (STATION.md §7)
 *
 * One file per machine under userData. Writes are synchronous and tiny, so a
 * crash or power cut never leaves half a record.
 */
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openStore(dir) {
  const db = new DatabaseSync(dir === ':memory:' ? ':memory:' : path.join(dir, 'station.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      at TEXT NOT NULL,
      payload TEXT NOT NULL
    );
  `);
  const getKv = db.prepare('SELECT value, updated_at FROM kv WHERE key = ?');
  const putKv = db.prepare(`INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const delKv = db.prepare('DELETE FROM kv WHERE key = ?');
  const addEvent = db.prepare('INSERT INTO outbox (id, type, at, payload) VALUES (?, ?, ?, ?)');
  const pending = db.prepare('SELECT seq, id, type, at, payload FROM outbox ORDER BY seq LIMIT ?');
  const ackUpTo = db.prepare('DELETE FROM outbox WHERE seq <= ?');
  const countOutbox = db.prepare('SELECT COUNT(*) AS n FROM outbox');

  return {
    get(key) {
      const row = getKv.get(key);
      return row ? { value: JSON.parse(row.value), updatedAt: row.updated_at } : null;
    },
    put(key, value, now = Date.now()) {
      putKv.run(key, JSON.stringify(value), now);
    },
    del(key) {
      delKv.run(key);
    },
    /** Record an offline action; returns its seq. `id` is the idempotency key. */
    record(event) {
      const r = addEvent.run(event.id, event.type, event.at, JSON.stringify(event.payload ?? {}));
      return Number(r.lastInsertRowid);
    },
    pending(limit = 200) {
      return pending.all(limit).map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
    },
    /** The cloud applied everything up to `seq`: drop it. */
    ack(seq) {
      ackUpTo.run(seq);
    },
    outboxSize() {
      return countOutbox.get().n;
    },
    /** Run `fn` as one transaction: every write in it lands, or none does. */
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close() {
      db.close();
    },
  };
}

module.exports = { openStore };
