/**
 * The counter PC (the venue's main station) prints for the whole venue,
 * locked or not, whether or not anyone is signed in on it.
 *
 * The order screens do their own printing while someone uses them. Once the
 * PC locks those screens close, so this takes over: it listens on the kitchen
 * channel (new orders, invoices, retries) and prints through the same queue
 * every Crew device uses (printSink.drainPendingPrintJobs), exactly like a
 * kitchen tablet (hooks/useKitchenPrinting.ts).
 *
 * While the last person's sign-in is still valid it prints with that. When
 * there is none (it ran out, or they signed out) it uses the PC's own print
 * pass: printing and the kitchen channel only, nothing else.
 *
 * Renders nothing. Mounted once in the root layout.
 */
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '../../context/AuthContext';
import { crewDevice, crewStation, printerApi, setPrintToken } from '../../services/api';
import { printDispatchedBill } from '../../services/printer';
import { applyAutoPrintSettings, drainPendingPrintJobs, setSinkContext } from '../../services/printSink';
import { setRealtimeAuth, subscribeChannel, watchConnection } from '../../services/realtime';
import { isMainStationPass, refreshStationPass, usableDevicePass } from '../../services/station';
import { startStationLink } from '../../services/stationLink';
import { watchUnprintedKots } from '../../services/unprintedKots';
import { getConnectivity, subscribeConnectivity } from '../../stores/connectivity';

/** The print pass lasts 24 h; renew well before. */
const RENEW_MS = 12 * 60 * 60_000;

export function CounterPcPrinting() {
  const { device, venue, deviceToken, crewToken, locked } = useAuth();
  const [passSaysMain, setPassSaysMain] = useState(false);
  useEffect(() => {
    void usableDevicePass(venue?.id).then((p) => setPassSaysMain(isMainStationPass(p)));
  }, [venue?.id, deviceToken]);

  const isCounterPc = !!device && (device.isMainStation === true || passSaysMain);
  // Someone is using the order screens: they print. Otherwise this does.
  const active = isCounterPc && !!deviceToken && !!venue && (locked || !crewToken);
  const noPerson = !crewToken;
  const channel = active && venue ? `kitchen:${venue.id}` : null;
  const [ready, setReady] = useState(false);
  const signedIn = useRef(!!crewToken);
  signedIn.current = !!crewToken;

  // The PC's own print pass, for when nobody's sign-in is left underneath.
  useEffect(() => {
    // Who prints changed (or the sign-in underneath ended and took the live
    // connection with it): listen again once the right pass is in place.
    setReady(false);
    if (!active || !deviceToken || !venue || !device) return;
    let stopped = false;
    const open = async () => {
      if (!noPerson) { setReady(true); return; }
      try {
        const { token } = await crewDevice.openStationPrinting(deviceToken);
        if (stopped) return;
        setPrintToken(token);
        setRealtimeAuth(token, `device:${device.id}`);
        // Its pass to its own till, so printing carries on without internet.
        void refreshStationPass(venue.id, () => crewStation.pass(), true);
        setReady(true);
      } catch {
        // No internet: the station pass it already has keeps printing going.
        if (!stopped) setReady(true);
      }
    };
    void open();
    const timer = setInterval(() => { if (getConnectivity().online) void open(); }, RENEW_MS);
    let wasOnline = getConnectivity().online;
    const offNet = subscribeConnectivity(() => {
      const online = getConnectivity().online;
      if (online && !wasOnline) void open();
      wasOnline = online;
    });
    const unlink = noPerson ? startStationLink(() => open()) : () => {};
    return () => { stopped = true; clearInterval(timer); offNet(); unlink(); };
  }, [active, noPerson, deviceToken, venue, device]);

  // Keep the background printer service on, and catch up on what is waiting.
  useEffect(() => {
    if (!active || !ready) return;
    setSinkContext({ authed: true, restaurantName: venue?.name ?? '' });
    printerApi.getStatus().then((r) => applyAutoPrintSettings(r?.data as any)).catch(() => {});
    void drainPendingPrintJobs();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void drainPendingPrintJobs(); });
    return () => {
      sub.remove();
      // Someone signed in: their screens print now, so leave the service on.
      setSinkContext({ authed: signedIn.current });
    };
  }, [active, ready, venue?.name]);

  // New orders, invoices sent to a printer here, and "print again" taps.
  useEffect(() => {
    if (!channel || !ready) return;
    const offOrder = subscribeChannel(channel, 'new_order', () => void drainPendingPrintJobs());
    const offBill = subscribeChannel(channel, 'bill_print_request', (data: any) => {
      if (!data?.jobId || !data?.bill) return;
      void printDispatchedBill({ jobId: data.jobId, printerId: data.printerId, sessionId: data.sessionId, bill: data.bill });
    });
    const offNudge = subscribeChannel(channel, 'print_nudge', () => void drainPendingPrintJobs());
    const offUnprinted = watchUnprintedKots(channel);
    // Back online after a gap: print whatever was ordered meanwhile.
    const offConn = watchConnection(channel, (connected) => { if (connected) void drainPendingPrintJobs(); });
    return () => { offOrder(); offBill(); offNudge(); offUnprinted(); offConn(); };
  }, [channel, ready]);

  return null;
}
