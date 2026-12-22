/**
 * A shared device keeps printing while it is locked.
 *
 * The order screens do the KOT and bill printing, and they close when the
 * device locks (auto-lock, Switch staff). A tablet holding the venue's printer
 * then printed nothing until the next person signed in, and everything missed
 * came out at once. So while locked this listens on the kitchen channel (new
 * orders, invoices sent to a printer here, "print again" taps) and prints
 * through the same queue every Crew device uses
 * (printSink.drainPendingPrintJobs), like a kitchen tablet does
 * (hooks/useKitchenPrinting.ts). printKot de-dupes, so overlaps are safe.
 *
 * It prints with the sign-in still alive under the lock screen. Renders
 * nothing; mounted once in the root layout.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '../../context/AuthContext';
import { printerApi } from '../../services/api';
import { printDispatchedBill } from '../../services/printer';
import { applyAutoPrintSettings, drainPendingPrintJobs } from '../../services/printSink';
import { subscribeChannel, watchConnection } from '../../services/realtime';

export function LockedPrinting() {
  const { device, locked, crewToken, staffInfo } = useAuth();
  const restaurantId = staffInfo?.restaurantId ?? null;
  const active = !!device && device.kind !== 'KITCHEN' && locked && !!crewToken && !!restaurantId;

  // Catch up on what is waiting, and again whenever the app comes back.
  useEffect(() => {
    if (!active) return;
    printerApi.getStatus().then((r) => applyAutoPrintSettings(r?.data as any)).catch(() => {});
    void drainPendingPrintJobs();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void drainPendingPrintJobs(); });
    return () => sub.remove();
  }, [active]);

  // New orders, invoices for a printer here, retries, and a reconnect after a gap.
  useEffect(() => {
    if (!active || !restaurantId) return;
    const channel = `kitchen:${restaurantId}`;
    const offOrder = subscribeChannel(channel, 'new_order', () => void drainPendingPrintJobs());
    const offBill = subscribeChannel(channel, 'bill_print_request', (data: any) => {
      if (!data?.jobId || !data?.bill) return;
      void printDispatchedBill({ jobId: data.jobId, printerId: data.printerId, sessionId: data.sessionId, bill: data.bill });
    });
    const offNudge = subscribeChannel(channel, 'print_nudge', () => void drainPendingPrintJobs());
    const offConn = watchConnection(channel, (connected) => { if (connected) void drainPendingPrintJobs(); });
    return () => { offOrder(); offBill(); offNudge(); offConn(); };
  }, [active, restaurantId]);

  return null;
}
