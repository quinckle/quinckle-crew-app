/**
 * Live updates on the Wi-Fi. Each change on the station becomes an event with
 * the same name and payload the cloud sends over Ably, so every Crew screen
 * reacts the way it does online. Devices hold one long request open
 * (GET /v1/events) and get the events the moment they happen.
 *
 * The last KEEP events are kept in memory. A device that missed more than
 * that, or that saw another run of the station (`boot`), is told to reload.
 */
const { randomUUID } = require('node:crypto');

const KEEP = 500;

function createEvents() {
  const boot = randomUUID().slice(0, 8);
  let seq = 0;
  let log = [];
  const waiters = new Set();
  const wake = () => { for (const w of [...waiters]) w(); };

  function since(from, seenBoot) {
    const oldest = log[0]?.seq ?? seq + 1;
    const reset = seenBoot !== boot || from > seq || from < oldest - 1;
    return { boot, seq, reset, events: reset ? [] : log.filter((e) => e.seq > from) };
  }

  return {
    /** channels: 'waiter' | 'kitchen' | 'partner', as in the cloud's names. */
    push(channels, event, data) {
      log.push({ seq: ++seq, channels, event, data });
      if (log.length > KEEP) log = log.slice(-KEEP);
      wake();
    },
    /** Answer every held request now (the station started or stopped serving). */
    wake,
    since,
    /** What is new after `from`; waits up to `ms` when there is nothing yet. */
    wait(from, seenBoot, ms, onClose) {
      const now = since(from, seenBoot);
      if (now.reset || now.events.length > 0 || ms <= 0) return Promise.resolve(now);
      return new Promise((resolve) => {
        const done = () => { clearTimeout(timer); waiters.delete(done); resolve(since(from, seenBoot)); };
        const timer = setTimeout(done, ms);
        waiters.add(done);
        onClose?.(done);
      });
    },
  };
}

module.exports = { createEvents };
