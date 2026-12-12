/**
 * Station role controller (STATION.md). Runs in the Electron main process.
 *
 * The renderer (the Crew app) hands over the cloud address and this PC's
 * device token. If the cloud says this PC is the venue's main station, the
 * controller keeps a mirror of what billing needs, reports its LAN address,
 * and serves Crew devices on the Wi-Fi. Everything it needs to serve is in the
 * local database, so it still serves after a restart with no internet.
 *
 * Online it never touches billing: devices talk to the cloud as always.
 */
const os = require('node:os');
const { openStore } = require('./store');
const { createServer, PORT } = require('./server');
const { createBilling } = require('./billing');

const TICK_MS = 15_000;
const SNAPSHOT_EVERY_MS = 10 * 60_000;
const SESSIONS_EVERY_MS = 5 * 60_000;
const CLOUD_TIMEOUT_MS = 15_000;

/** The venue-Wi-Fi IPv4 of this PC: private ranges first. */
function lanAddress() {
  const all = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal);
  const priv = all.find((n) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address));
  return (priv ?? all[0])?.address ?? null;
}

function createStation({ dataDir, allowedHosts, log = console }) {
  const store = openStore(dataDir);
  let server = null;
  let timer = null;
  let ticking = false;
  // Quitting mid-sync: the database closes when that sync is done, not under it.
  let stopped = false;
  let closeWhenIdle = false;
  const nudged = { snapshot: false, sessions: false };
  const state = {
    cloudOnline: null,
    offlineSince: store.get('offlineSince')?.value ?? null,
    lastError: null,
    lastUpload: null,
  };
  const billing = createBilling(store, { offlineSince: () => state.offlineSince });

  const config = () => store.get('config')?.value ?? null;
  const identity = () => {
    const me = store.get('me')?.value;
    return me?.isStation ? me.station : null;
  };

  async function cloud(path, { method = 'GET', body } = {}) {
    const cfg = config();
    if (!cfg) throw new Error('NOT_CONFIGURED');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), CLOUD_TIMEOUT_MS);
    try {
      const res = await fetch(`${cfg.apiBase}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-device-token': cfg.deviceToken },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const err = new Error(json?.error?.code || `HTTP_${res.status}`);
        err.http = res.status;
        throw err;
      }
      return json.data;
    } finally {
      clearTimeout(t);
    }
  }

  function setOnline(online) {
    if (online) {
      if (state.offlineSince) {
        // Remembered for the owner: Partner shows the last outage and its bills.
        store.put('lastOffline', { from: new Date(state.offlineSince).toISOString(), to: new Date().toISOString() });
        store.del('offlineSince');
      }
      state.offlineSince = null;
    } else if (!state.offlineSince) {
      state.offlineSince = Date.now();
      store.put('offlineSince', state.offlineSince);
    }
    state.cloudOnline = online;
  }

  function ensureServer() {
    if (server || !identity()) return;
    server = createServer({ identity, store, status, billing });
    server.on('error', (err) => {
      log.error('[station] server error', err.message);
      server = null;
    });
    server.listen(PORT, '0.0.0.0', () => log.log(`[station] serving on ${lanAddress()}:${PORT}`));
  }

  function stopServer() {
    if (server) server.close();
    server = null;
  }

  async function tick() {
    if (stopped || ticking || !config()) return;
    ticking = true;
    try {
      const me = await cloud('/api/crew/station/me');
      setOnline(true);
      state.lastError = null;
      store.put('me', me);
      if (!me.isStation) {
        stopServer();
        // No longer the station, but bills from its last outage may still be
        // here. They go home whichever PC has the job now.
        if (store.outboxSize() > 0) await upload();
        return;
      }
      ensureServer();

      await cloud('/api/crew/station/heartbeat', { method: 'POST', body: { lanAddress: lanAddress(), lanPort: PORT, lastOffline: store.get('lastOffline')?.value ?? null } });

      // Back online: send what happened offline, oldest first, before
      // refreshing the mirror (the open bills must include it).
      if (store.outboxSize() > 0) await upload();

      const now = Date.now();
      const snapAge = now - (store.get('snapshot')?.updatedAt ?? 0);
      if (nudged.snapshot || snapAge > SNAPSHOT_EVERY_MS) {
        nudged.snapshot = false;
        store.put('snapshot', await cloud('/api/crew/station/snapshot'));
      }
      const sessAge = now - (store.get('openSessions')?.updatedAt ?? 0);
      if (nudged.sessions || sessAge > SESSIONS_EVERY_MS) {
        nudged.sessions = false;
        store.put('openSessions', await cloud('/api/crew/station/open-sessions'));
      }
    } catch (err) {
      state.lastError = err.message;
      // A refusal (revoked, not the station) is an answer, not an outage.
      if (err.http) {
        setOnline(true);
        if (err.http === 401 || err.http === 403) { store.del('me'); stopServer(); }
      } else {
        setOnline(false);
        ensureServer(); // offline: keep serving from what we have
      }
    } finally {
      ticking = false;
      if (closeWhenIdle) { closeWhenIdle = false; store.close(); }
    }
  }

  /**
   * Upload the outbox in batches until it is empty or the cloud stops. The
   * cloud applies each event once (by its id), so a batch cut off half way is
   * simply sent again. Once everything is home, the offline ledger is done:
   * the next outage starts from a fresh copy of the cloud's open bills.
   */
  async function upload() {
    for (let round = 0; round < 50; round++) {
      const batch = store.pending(100);
      if (batch.length === 0) break;
      const res = await cloud('/api/crew/station/events', { method: 'POST', body: { events: batch } });
      state.lastUpload = { at: Date.now(), applied: res.applied, review: res.review };
      if (res.ackedSeq != null) store.ack(res.ackedSeq);
      if (res.stoppedAt != null || res.ackedSeq == null) break;
    }
    if (store.outboxSize() === 0 && store.get('ledger')) {
      store.tx(() => {
        store.put('counters', store.get('ledger').value.counters);
        store.del('ledger');
      });
      nudged.sessions = true;
    }
  }

  function status() {
    return {
      isStation: !!identity(),
      cloudOnline: state.cloudOnline,
      offlineSince: state.offlineSince,
      snapshotAt: store.get('snapshot')?.updatedAt ?? null,
      sessionsAt: store.get('openSessions')?.updatedAt ?? null,
      outbox: store.outboxSize(),
      lastUpload: state.lastUpload,
      ...billing.limits(),
      lanAddress: lanAddress(),
      port: PORT,
    };
  }

  return {
    /** From the renderer: where the cloud is and who this PC is. */
    configure({ apiBase, deviceToken }) {
      const url = new URL(apiBase);
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (!local && (url.protocol !== 'https:' || !allowedHosts.has(url.hostname))) throw new Error('STATION_BAD_API');
      if (typeof deviceToken !== 'string' || !deviceToken.startsWith('qdv_')) throw new Error('STATION_BAD_TOKEN');
      const prev = config();
      store.put('config', { apiBase: url.origin, deviceToken });
      if (!prev || prev.deviceToken !== deviceToken || prev.apiBase !== url.origin) {
        nudged.snapshot = true;
        nudged.sessions = true;
      }
      void tick();
      return status();
    },
    /** From the renderer's live events: something billing needs has changed. */
    nudge(kind) {
      if (kind === 'menu' || kind === 'settings') nudged.snapshot = true;
      else nudged.sessions = true;
      void tick();
    },
    status,
    start() {
      ensureServer();
      void tick();
      timer = setInterval(() => void tick(), TICK_MS);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      stopServer();
      if (ticking) closeWhenIdle = true;
      else store.close();
    },
    /** Resolves when no sync is running (tests). */
    async idle() {
      while (ticking) await new Promise((r) => setTimeout(r, 20));
    },
    // for tests
    _tick: tick,
    _store: store,
  };
}

module.exports = { createStation, lanAddress };
