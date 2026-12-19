/**
 * The live order queue for a Kitchen device (app/kitchen.tsx).
 *
 * Nobody is signed in on it: the device's own token is swapped for a short pass
 * that opens the queue and nothing else. The pass is renewed here, never by
 * sending the cook to a sign-in screen. Live updates are pushes, not polling.
 * When the venue has no internet, all of it comes from the main station PC.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { crewDevice, crewStation, kitchen, setCrewToken, type KitchenTicket } from '../services/api';
import { setRealtimeAuth, subscribeChannel, watchConnection } from '../services/realtime';
import { announceNewOrders } from '../services/voiceAlerts';
import { play } from '../services/sound';
import { refreshStationPass, useStation } from '../services/station';
import { startStationLink } from '../services/stationLink';
import { useResyncOnReturn } from './useResyncOnReturn';

const RENEW_MS = 12 * 60 * 60 * 1000; // the pass lasts 24 h
const RETRY_MS = 10_000; // only until the queue has loaded once

type ItemStatus = 'pending' | 'done';

export function useKitchenQueue() {
  const { device, venue, deviceToken, forgetDevice } = useAuth();
  const venueId = venue?.id ?? null;
  const [opened, setOpened] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tickets, setTickets] = useState<KitchenTicket[] | null>(null);
  const [completed, setCompleted] = useState<KitchenTicket[] | null>(null);
  const [dualChannel, setDualChannel] = useState(false);
  // Partner-set: a ticket turns yellow, then red, this many minutes after it was placed.
  const [lateTimes, setLateTimes] = useState({ warnMinutes: 10, lateMinutes: 15 });
  const [live, setLive] = useState(true);
  const known = useRef<Set<string> | null>(null);
  const openedAt = useRef(0);
  // Ticks the server hasn't confirmed yet, so a reload landing in between
  // doesn't make them flicker back.
  const [unsaved, setUnsaved] = useState<Record<string, ItemStatus>>({});

  const open = useCallback(async () => {
    if (!deviceToken || !device) return;
    const r = await crewDevice.openKitchen(deviceToken);
    setCrewToken(r.token);
    setRealtimeAuth(r.token, `device:${device.id}`);
    openedAt.current = Date.now();
    // And a pass for the main station, so the queue carries on without internet.
    if (venueId) void refreshStationPass(venueId, () => crewStation.pass(), true);
  }, [deviceToken, device, venueId]);

  // With no internet the main station has the queue. A tablet switched on in
  // the middle of an outage opens straight to it, with the pass it kept.
  const onStation = useStation().servingSince !== null;
  useEffect(() => {
    if (!deviceToken || !venueId) return;
    return startStationLink(() => refreshStationPass(venueId, () => crewStation.pass(), true));
  }, [deviceToken, venueId]);
  useEffect(() => {
    if (onStation) setOpened(true);
    // Opened during the outage: it still needs its cloud pass.
    else if (opened && openedAt.current === 0) setOpened(false);
  }, [onStation, opened]);

  /** Runs a queue call; if the pass ran out, gets a new one and tries once more. */
  const withPass = useCallback(async <T,>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (e: any) {
      if (e?.message !== 'SESSION_EXPIRED') throw e;
      await open();
      return call();
    }
  }, [open]);

  const load = useCallback(async () => {
    try {
      const r = await withPass(() => kitchen.getOrders());
      const rows = r.tickets ?? [];
      setDualChannel(r.diner_status_mode === 'DUAL_CHANNEL');
      setLateTimes((prev) => {
        const warnMinutes = r.warn_minutes ?? 10;
        const lateMinutes = r.late_minutes ?? 15;
        return prev.warnMinutes === warnMinutes && prev.lateMinutes === lateMinutes ? prev : { warnMinutes, lateMinutes };
      });
      const before = known.current;
      const fresh = before ? rows.filter((t) => !before.has(t.order_id)) : [];
      known.current = new Set(rows.map((t) => t.order_id));
      if (fresh.length && !announceNewOrders(fresh.map((t) => ({ id: t.order_id, channel: t.channel })))) {
        void play(require('../assets/audio/notifications/kitchen notification.wav'));
      }
      setTickets(rows);
      setFailed(false);
    } catch {
      // Keep what is on screen. With nothing on it yet, say so and try again.
      if (!known.current) setFailed(true);
    }
  }, [withPass]);

  const loadCompleted = useCallback(async () => {
    try {
      setCompleted((await withPass(() => kitchen.getCompleted(1, 30))).tickets ?? []);
    } catch { /* keep what is on screen */ }
  }, [withPass]);

  const removed = useRef(() => {});
  removed.current = () => forgetDevice(`This device was removed from ${venue?.name ?? 'the venue'}.`);

  // Open the queue, and keep trying if the venue's Wi-Fi isn't up yet.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (opened || !deviceToken) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    open()
      .then(() => { if (!stop) setOpened(true); })
      .catch((e: any) => {
        if (stop) return;
        if (e?.code === 'DEVICE_REVOKED') { removed.current(); return; }
        setFailed(true);
        timer = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      });
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [opened, deviceToken, open, attempt]);

  useEffect(() => {
    if (!opened) return;
    void load();
  }, [opened, load]);

  useEffect(() => {
    if (!opened || !failed) return;
    const t = setInterval(() => void load(), RETRY_MS);
    return () => clearInterval(t);
  }, [opened, failed, load]);

  // Renew well before the pass ends, so the live connection never drops over it.
  useEffect(() => {
    if (!opened) return;
    const renew = () => { if (Date.now() - openedAt.current >= RENEW_MS) void open().catch(() => {}); };
    const t = setInterval(renew, 60 * 60 * 1000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') renew(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [opened, open]);

  const channel = opened && venueId ? `kitchen:${venueId}` : null;
  useResyncOnReturn(channel, () => void load());

  useEffect(() => {
    if (!channel) return;
    const reload = () => void load();
    const offs = ['new_order', 'item_bumped', 'item_cancelled', 'order_cancelled', 'order_served', 'tickets_changed']
      .map((event) => subscribeChannel(channel, event, reload));
    // The waiter served a line: tick it in place. The last line also sends
    // order_served, which reloads and drops the ticket. An undo reloads: the
    // ticket may already have left the screen and has to come back.
    offs.push(subscribeChannel(channel, 'item_served', (d: any) => {
      if (!d?.orderId || !d?.itemId) return;
      if (d.served !== true) { void load(); return; }
      setTickets((prev) => prev && prev.map((t) => (t.order_id !== d.orderId ? t : {
        ...t, items: t.items.map((i) => (i.item_id === d.itemId ? { ...i, served: d.served === true } : i)),
      })));
    }));
    // A tick made on another kitchen screen.
    offs.push(subscribeChannel(channel, 'item_ready', (d: any) => {
      setTickets((prev) => prev && withStatus(prev, d?.orderId, [d?.itemId], d?.itemStatus === 'done' ? 'done' : 'pending'));
    }));
    offs.push(watchConnection(channel, setLive));
    return () => offs.forEach((off) => off());
  }, [channel, load]);

  const save = useCallback(async (orderId: string, itemIds: string[], next: ItemStatus) => {
    setTickets((prev) => prev && withStatus(prev, orderId, itemIds, next));
    setUnsaved((u) => ({ ...u, ...Object.fromEntries(itemIds.map((id) => [id, next])) }));
    const send = (id: string) => withPass(() => kitchen.updateItemStatus(orderId, id, next));
    let ok = true;
    try {
      // The server calls the order ready on its last item, so send that one alone.
      await Promise.all(itemIds.slice(0, -1).map(send));
      await send(itemIds[itemIds.length - 1]);
    } catch { ok = false; }
    setUnsaved((u) => {
      const rest = { ...u };
      for (const id of itemIds) if (rest[id] === next) delete rest[id];
      return rest;
    });
    if (!ok) void load(); // show what the server really has
  }, [withPass, load]);

  const toggleItem = useCallback((orderId: string, itemId: string, next: ItemStatus) => {
    void save(orderId, [itemId], next);
  }, [save]);

  const markAllReady = useCallback((ticket: KitchenTicket) => {
    const left = ticket.items.filter((i) => i.item_status !== 'done').map((i) => i.item_id);
    if (left.length) void save(ticket.order_id, left, 'done');
  }, [save]);

  const shown = useMemo(() => tickets?.map((t) => ({
    ...t, items: t.items.map((i) => (unsaved[i.item_id] ? { ...i, item_status: unsaved[i.item_id] } : i)),
  })) ?? null, [tickets, unsaved]);

  return {
    venueName: venue?.name ?? '', deviceName: device?.name ?? 'Kitchen',
    tickets: shown, completed, dualChannel, lateTimes, live: live && tickets !== null, ready: opened, channel,
    failed, retry: () => { if (opened) void load(); else setAttempt((n) => n + 1); },
    toggleItem, markAllReady, loadCompleted,
  };
}

function withStatus(rows: KitchenTicket[], orderId: string, itemIds: string[], status: ItemStatus): KitchenTicket[] {
  return rows.map((t) => (t.order_id !== orderId ? t : {
    ...t, items: t.items.map((i) => (itemIds.includes(i.item_id) ? { ...i, item_status: status } : i)),
  }));
}
