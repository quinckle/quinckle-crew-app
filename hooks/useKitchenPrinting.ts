/**
 * The kitchen tablet can hold the venue's KOT printer (Bluetooth or USB). When
 * it does, it prints what stewards order, through the same queue every Crew
 * device prints from (printSink.drainPendingPrintJobs).
 *
 * A kitchen device may only listen on the kitchen channel, so instead of the
 * waiter channel's live KOT push it fetches the queue when the kitchen hears a
 * new order, when the live connection comes back, and when the app returns to
 * the front. Invoices arrive on the kitchen channel too, with the bill inside. drainPendingPrintJobs de-dupes, so overlapping triggers are safe.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { printerApi } from '../services/api';
import { printDispatchedBill } from '../services/printer';
import { applyAutoPrintSettings, drainPendingPrintJobs, setSinkContext } from '../services/printSink';
import { subscribeChannel } from '../services/realtime';
import { watchUnprintedKots } from '../services/unprintedKots';

export function useKitchenPrinting({ ready, channel, live, venueName }: {
  /** The kitchen pass is open, so print calls are allowed. */
  ready: boolean;
  channel: string | null;
  live: boolean;
  venueName: string;
}) {
  // The background printer service runs only while someone is "signed in";
  // on a kitchen tablet the device itself is.
  useEffect(() => {
    if (!ready) return;
    setSinkContext({ authed: true, restaurantName: venueName });
    printerApi.getStatus().then((r) => applyAutoPrintSettings(r?.data as any)).catch(() => {});
    void drainPendingPrintJobs();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void drainPendingPrintJobs(); });
    return () => { sub.remove(); setSinkContext({ authed: false }); };
  }, [ready, venueName]);

  useEffect(() => {
    if (!channel) return;
    const offOrder = subscribeChannel(channel, 'new_order', () => void drainPendingPrintJobs());
    // A steward printed an invoice (or a takeaway auto-invoice): the payload is
    // the finished bill. printDispatchedBill skips printers this tablet doesn't drive.
    const offBill = subscribeChannel(channel, 'bill_print_request', (data: any) => {
      if (!data?.jobId || !data?.bill) return;
      void printDispatchedBill({ jobId: data.jobId, printerId: data.printerId, sessionId: data.sessionId, bill: data.bill });
    });
    const offNudge = subscribeChannel(channel, 'print_nudge', () => void drainPendingPrintJobs());
    const offUnprinted = watchUnprintedKots(channel);
    return () => { offOrder(); offBill(); offNudge(); offUnprinted(); };
  }, [channel]);

  // Back online: print whatever was ordered meanwhile.
  useEffect(() => {
    if (ready && live) void drainPendingPrintJobs();
  }, [ready, live]);
}
