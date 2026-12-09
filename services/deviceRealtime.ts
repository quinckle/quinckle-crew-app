/**
 * Live updates for device sign-in — push only, never polling (decided
 * 2026-12-08: polling keeps the database awake and costs money).
 *
 * - listenPairing: a device that is being set up hears "approved" the moment
 *   the owner taps Approve, then claims its key with one request.
 * - listenDevice: a paired device hears "revoked", "signed_out",
 *   "staff_removed" and "updated", and is present on the venue's devices
 *   channel so Partner shows it Online.
 *
 * Missed messages: Ably replays the last message on attach ("rewind"), and
 * `onCatchUp` fires on every reconnect so the caller can check once. The
 * server refuses a removed device either way, so a miss only delays the screen.
 */
import { crewDevice } from './api';

async function loadAbly(): Promise<any> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('ably');
  } catch {
    return null;
  }
}

type Stop = () => void;

async function connect(
  fetchToken: () => Promise<unknown>,
  onReconnect: () => void,
): Promise<{ client: any; stop: Stop } | null> {
  const Ably = await loadAbly();
  const Realtime = Ably?.Realtime ?? Ably?.default?.Realtime;
  if (!Realtime) return null;
  const client = new Realtime({
    authCallback: (_d: unknown, cb: (e: Error | null, t: unknown) => void) => {
      fetchToken().then((t) => cb(null, t)).catch((e) => cb(e as Error, null));
    },
  });
  let connectedOnce = false;
  client.connection.on('connected', () => {
    // First connect is the start; any later one means we were away and may
    // have missed something.
    if (connectedOnce) onReconnect();
    connectedOnce = true;
  });
  return { client, stop: () => { try { client.close(); } catch { /* already closed */ } } };
}

export function listenPairing(
  pairingId: string,
  pollSecret: string,
  onApproved: () => void,
  onCatchUp: () => void,
): Stop {
  let stopped = false;
  let stop: Stop = () => {};
  void connect(
    () => crewDevice.pairingRealtimeToken(pairingId, pollSecret),
    onCatchUp,
  ).then((c) => {
    if (!c) return;
    if (stopped) { c.stop(); return; }
    stop = c.stop;
    const ch = c.client.channels.get(`pairing:${pairingId}`, { params: { rewind: '1' } });
    // subscribe rejects with "Connection closed" if the screen is left before it attaches.
    ch.subscribe('approved', () => onApproved()).catch(() => {});
  });
  return () => { stopped = true; stop(); };
}

export type DeviceEvent =
  | { name: 'revoked'; data: Record<string, unknown> }
  | { name: 'signed_out'; data: { staffId?: string | null } }
  | { name: 'staff_removed'; data: { staffId?: string } }
  | { name: 'updated'; data: { name?: string; autoLock?: string } };

export function listenDevice(
  deviceToken: string,
  deviceId: string,
  restaurantId: string,
  onEvent: (e: DeviceEvent) => void,
  onCatchUp: () => void,
): Stop {
  let stopped = false;
  let stop: Stop = () => {};
  void connect(() => crewDevice.realtimeToken(deviceToken), onCatchUp).then((c) => {
    if (!c) return;
    if (stopped) { c.stop(); return; }
    stop = c.stop;
    const ch = c.client.channels.get(`device:${deviceId}`, { params: { rewind: '1' } });
    ch.subscribe((msg: { name: string; data: any }) => onEvent({ name: msg.name, data: msg.data ?? {} } as DeviceEvent)).catch(() => {});
    // Present on the venue's devices channel → Partner shows this device Online.
    c.client.channels.get(`devices:${restaurantId}`).presence.enter({ deviceId }).catch(() => {});
  });
  return () => { stopped = true; stop(); };
}
