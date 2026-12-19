import React, { useCallback, useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { LogoLoader } from '@/components/ui/LogoLoader';
import { PressScale } from '@/components/ui/PressScale';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { crewSessions, crewOrders, restaurantApi, type LedgerSession, type LedgerOrder } from '../../services/api';
import { QuinckleColors, Radius, Spacing, Typography } from '../../constants/Colors';
import { getStatus as getPrinterStatus } from '../../services/printer';
import { printBillFromHere, type InvoicePrinterChoice } from '../../services/billPrint';
import { useInvoicePrinterPicker } from '../../hooks/useInvoicePrinterPicker';
import type { InvoiceBill, InvoiceItem } from '../../services/invoiceTemplate';
import { useAuth } from '../../context/AuthContext';
import { ThemedDialog } from '../../components/ui/themed-dialog';
import { RefundSheet } from '../../components/ui/RefundSheet';
import { useManagerApproval } from '../../components/ui/ManagerPinSheet';
import { PrintProgressOverlay, type PrintJob } from '../../components/ui/PrintProgressOverlay';
import { SendEbillSheet } from '../../components/ui/SendEbillSheet';
import { orderLabel, shortOrderRef } from '@/services/orderRef';

// The bill screen in Partner's look (DESIGN_THEME §4.1 cards, session-detail):
// header with the table and its status, the bill total with one row per
// payment method, the rounds of items, the bill, the details, and the two
// actions staff use (print, WhatsApp) pinned at the bottom.

// ── Formatters ────────────────────────────────────────────────────────────────
function fmtMoney(n: number): string {
  return `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN')}`;
}
function fmtTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
}
function fmtDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtDuration(mins: number) {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

// ── Payment colours: the same hues as the ledger and Partner ─────────────────
const HUE = { upi: '#F35D3B', cash: '#14B8A6', gateway: '#3B82F6', card: '#8B5CF6' } as const;
function tint(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

type StatusLook = { label: string; color: string; bg: string };
const STATUS_LOOK: Record<string, StatusLook> = {
  PAID:         { label: 'Paid',            color: QuinckleColors.success, bg: QuinckleColors.successSoft },
  OPEN:         { label: 'Open',            color: QuinckleColors.textSecondary, bg: QuinckleColors.surfaceElevated },
  CASH_PENDING: { label: 'Payment pending', color: QuinckleColors.warning, bg: QuinckleColors.warningSoft },
  CANCELLED:    { label: 'Cancelled',       color: QuinckleColors.danger,  bg: QuinckleColors.dangerSoft },
  CLOSED:       { label: 'Closed',          color: QuinckleColors.textTertiary, bg: QuinckleColors.surfaceElevated },
  // Without these the pill would print the raw enum name at the crew.
  REFUNDED:           { label: 'Refunded',      color: QuinckleColors.info, bg: QuinckleColors.infoSoft },
  PARTIALLY_REFUNDED: { label: 'Part refunded', color: QuinckleColors.info, bg: QuinckleColors.infoSoft },
  COMPED:             { label: 'Written off',   color: QuinckleColors.warning, bg: QuinckleColors.warningSoft },
  EXEMPT:             { label: 'Exempted',      color: QuinckleColors.warning, bg: QuinckleColors.warningSoft },
};
function statusLook(s: LedgerSession): StatusLook {
  const v = (s.statusView ?? s.status ?? 'CLOSED') as string;
  return STATUS_LOOK[v] ?? { label: v, color: QuinckleColors.textTertiary, bg: QuinckleColors.surfaceElevated };
}

type PayLine = { key: string; label: string; hue: string; icon: React.ComponentProps<typeof Ionicons>['name']; amount: number; by: string[] };

/** One line per method the bill was paid with, largest first. */
function payLines(s: LedgerSession): PayLine[] {
  const by = s.markedPaidBy ?? {};
  const lines: PayLine[] = [
    { key: 'upi', label: 'UPI', hue: HUE.upi, icon: 'qr-code-outline', amount: s.upiDirectAmount ?? 0, by: by.UPI_DIRECT ?? [] },
    { key: 'cash', label: 'Cash', hue: HUE.cash, icon: 'cash-outline', amount: s.cashAmount ?? 0, by: by.CASH ?? [] },
    { key: 'card', label: 'Card', hue: HUE.card, icon: 'card-outline', amount: s.cardAmount ?? 0, by: by.CARD ?? [] },
    { key: 'gateway', label: 'Paid online', hue: HUE.gateway, icon: 'globe-outline', amount: s.pgGatewayAmount ?? 0, by: [] },
    ...(s.otherMethods ?? []).map((o) => ({
      key: `other:${o.id}`, label: o.name, hue: /^#[0-9a-f]{6}$/i.test(o.hex) ? o.hex : QuinckleColors.textSecondary,
      icon: 'wallet-outline' as const, amount: o.amount, by: by[`OTHER:${o.id}`] ?? [],
    })),
  ];
  return lines.filter((l) => l.amount > 0).sort((a, b) => b.amount - a.amount);
}

// ── Pieces ────────────────────────────────────────────────────────────────────
function InfoRow({ label, value, valueColor, strong }: { label: string; value: string; valueColor?: string; strong?: boolean }) {
  return (
    <View style={styles.infoRow}>
      <Text style={[styles.infoLabel, strong && styles.infoLabelStrong, valueColor && { color: valueColor }]}>{label}</Text>
      <Text style={[styles.infoValue, strong && styles.infoValueStrong, valueColor && { color: valueColor }]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function VegMark({ veg }: { veg: boolean }) {
  const c = veg ? QuinckleColors.success : QuinckleColors.danger;
  return (
    <View style={[styles.vegBox, { borderColor: c }]}>
      <View style={[styles.vegDot, { backgroundColor: c }]} />
    </View>
  );
}

/** One round of ordering: its ref and time, its dishes, and a refund link
 *  when settled money could come back. */
function Round({ order, first, onRefund }: { order: LedgerOrder; first: boolean; onRefund?: (o: LedgerOrder) => void }) {
  // Only settled money can come back. Gateway refunds need webhook
  // reconciliation that does not exist yet, so they are not offered here.
  const refundable =
    !!onRefund &&
    ['PAID_CASH', 'PAID_UPI_DIRECT', 'PAID_MIXED'].includes(String(order.paymentStatus ?? ''));
  return (
    <View>
      {!first && <View style={styles.sepFull} />}
      <View style={styles.roundHead}>
        <Text style={styles.roundRef}>#{order.shortId}</Text>
        <Text style={styles.roundTime}>{fmtTime(order.createdAt)}</Text>
      </View>
      {(order.items ?? []).map((it) => (
        <View key={it.id} style={styles.itemRow}>
          {it.isVeg != null ? <VegMark veg={it.isVeg} /> : <View style={styles.vegSpace} />}
          <Text style={styles.itemQty}>{it.qty}×</Text>
          <View style={styles.itemMid}>
            <Text style={styles.itemName} numberOfLines={2}>{it.name}</Text>
            {!!it.modifiersSummary && <Text style={styles.itemNote} numberOfLines={2}>{it.modifiersSummary}</Text>}
            {!!it.notes && <Text style={styles.itemNote} numberOfLines={2}>{it.notes}</Text>}
          </View>
          <Text style={styles.itemTotal}>{fmtMoney(it.total)}</Text>
        </View>
      ))}
      {/* Voided lines — struck through so the bill reconciles with what was
          rung up. They don't count toward the total. */}
      {(order.cancelledItems ?? []).map((it) => (
        <View key={it.id} style={styles.itemRow}>
          <View style={styles.vegSpace} />
          <Text style={[styles.itemQty, styles.struck]}>{it.qty}×</Text>
          <View style={styles.itemMid}>
            <Text style={[styles.itemName, styles.struck]} numberOfLines={2}>{it.name}</Text>
          </View>
          <View style={styles.removedTag}><Text style={styles.removedText}>Removed</Text></View>
        </View>
      ))}
      {refundable && (
        <PressScale scaleTo={0.97} style={styles.refundLink} onPress={() => onRefund!(order)} accessibilityRole="button" accessibilityLabel={`Record a refund on order ${order.shortId}`}>
          <Ionicons name="arrow-undo-outline" size={15} color={QuinckleColors.textSecondary} />
          <Text style={styles.refundText}>Record a refund</Text>
        </PressScale>
      )}
    </View>
  );
}

export default function OrderDetail() {
  const insets = useSafeAreaInsets();
  const { id, ref } = useLocalSearchParams<{ id: string; ref?: string }>();

  const [session, setSession] = useState<LedgerSession | null>(null);
  const [ebillOpen, setEbillOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) { setError('Missing session id'); setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const res = await crewSessions.getHistory({ sessionRef: String(id), limit: 1 });
      const found = res.sessions?.[0] ?? null;
      if (!found) setError('Session not found');
      setSession(found);
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load session');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // ── Reprint invoice ─────────────────────────────────────────────────────────
  const { staffInfo } = useAuth();
  const [refundTarget, setRefundTarget] = useState<LedgerOrder | null>(null);
  const [refundCeiling, setRefundCeiling] = useState(0);
  const [refunding, setRefunding] = useState(false);
  const { sheet: managerPinSheet, runWithApproval } = useManagerApproval();
  const submitRefund = async (input: { amount: number; method: 'CASH' | 'UPI_DIRECT'; coded: any }) => {
    const order = refundTarget;
    if (!order || refunding) return;
    setRefunding(true);
    try {
      await runWithApproval({ action: 'REFUND', amount: input.amount }, async (mint) => {
        const grantId = mint ? await mint(order.id, input.amount) : undefined;
        await crewOrders.refund(order.id, { amount: input.amount, method: input.method }, input.coded, grantId);
        setRefundTarget(null);
        await load();
      });
    } catch (e: any) {
      const code = String(e?.code ?? '');
      // The server knows the true remaining figure; show it rather than a bare
      // rejection, and reopen the sheet at the corrected ceiling.
      if ((code === 'AMOUNT_EXCEEDS_REFUNDABLE' || code === 'ALREADY_FULLY_REFUNDED') && typeof e?.refundable === 'number') {
        setRefundCeiling(e.refundable);
        setDialog({
          visible: true,
          title: 'Amount too high',
          message: e.refundable > 0
            ? `Only ₹${e.refundable.toFixed(0)} is left to refund on this order.`
            : 'This order has already been fully refunded.',
          actions: [{ label: 'OK', onPress: () => {} }],
        });
        if (!(e.refundable > 0)) setRefundTarget(null);
      } else {
        setRefundTarget(null);
        setDialog({
          visible: true,
          title: 'Could not record refund',
          // REFUND_NOT_RECORDED means nothing was written down — the crew must
          // NOT hand money over on the strength of a failed save.
          message: code === 'REFUND_NOT_RECORDED'
            ? 'The refund was not saved. Do not hand over the money — try again.'
            : code === 'GATEWAY_REFUND_UNSUPPORTED'
            ? 'Online payments must be refunded from the payment provider.'
            : (typeof e?.message === 'string' && e.message) || 'Please try again.',
          actions: [{ label: 'OK', onPress: () => {} }],
        });
      }
    } finally {
      setRefunding(false);
    }
  };

  const [printing, setPrinting] = useState(false);
  // Tap-to-paper progress overlay; null = hidden.
  const [printJob, setPrintJob] = useState<PrintJob | null>(null);
  const [meta, setMeta] = useState<{ address?: string | null; phone?: string | null; email?: string | null; fssaiLicenseNumber?: string | null; upiId?: string | null; upiName?: string | null; billThankYouMsg?: string | null; billFooterNote?: string | null } | null>(null);
  const [dialog, setDialog] = useState<{
    visible: boolean; title: string; message: string;
    actions: { label: string; onPress: () => void; variant?: 'default' | 'danger' | 'primary' }[];
  }>({ visible: false, title: '', message: '', actions: [] });
  const closeDialog = useCallback(() => {
    setDialog((prev) => ({ ...prev, visible: false }));
  }, []);
  const showDialog = useCallback((title: string, message: string, actions: typeof dialog['actions']) => {
    setDialog({
      visible: true,
      title,
      message,
      actions: actions.map((action) => ({
        ...action,
        onPress: () => { closeDialog(); action.onPress(); },
      })),
    });
  }, [closeDialog]);

  const { chooseInvoicePrinters, invoicePrinterSheet } = useInvoicePrinterPicker();

  // `only` narrows a retry to the printers that failed. It is checked for shape
  // because a handler like this is one `onPress={handleReprint}` away from
  // receiving a press event as its first argument.
  const handleReprint = useCallback(async (only?: InvoicePrinterChoice) => {
    if (!session || printing) return;
    const retryTargets = only && Array.isArray(only.ids) ? only : undefined;
    // Which invoice printer(s) — asked only with two or more, never on a retry.
    const targets = retryTargets ?? await chooseInvoicePrinters();
    if (targets === null) return; // sheet dismissed — print nothing
    // No local-printer gate — see the note in [tableId].tsx handlePrintInvoice.
    setPrinting(true);
    setPrintJob({ phase: 'preparing', label: 'Invoice' });
    try {
      // Restaurant header meta (address / FSSAI) — fetched once, best-effort.
      let m = meta;
      if (!m && staffInfo?.restaurantId) {
        try {
          const res = await restaurantApi.getBranding(staffInfo.restaurantId);
          if (res?.success) {
            m = { address: res.data.address ?? null, phone: res.data.phone ?? null, email: res.data.email ?? null, fssaiLicenseNumber: res.data.fssaiLicenseNumber ?? null, upiId: res.data.upiId ?? null, upiName: res.data.upiDisplayName ?? res.data.name ?? null, billThankYouMsg: res.data.billThankYouMsg ?? null, billFooterNote: res.data.billFooterNote ?? null };
            setMeta(m);
          }
        } catch { /* meta is optional */ }
      }

      const items: InvoiceItem[] = (session.orders ?? []).flatMap((o) =>
        (o.items ?? []).map((it) => ({ name: it.name, qty: it.qty, unitPrice: it.unitPrice, modifiersSummary: it.modifiersSummary ?? null })),
      );
      const methods = session.paymentMethodsUsed ?? [];
      const paymentMethod =
        methods.length > 1 ? 'mixed'
        : methods[0] === 'CASH' ? 'cash'
        : methods[0] === 'UPI_DIRECT' ? 'upi_direct'
        : methods[0] === 'CARD' ? 'card'
        : methods[0] === 'PAYMENT_GATEWAY' ? 'online'
        : (session.payment?.method ?? null);

      // The ledger stores charges + GST combined and a separate tip; map both so
      // the printed breakdown reconciles to the bill total.
      const bill: InvoiceBill = {
        restaurantName: staffInfo?.restaurantName ?? '',
        restaurantAddress: m?.address ?? null,
        restaurantPhone: m?.phone ?? null,
        restaurantEmail: m?.email ?? null,
        fssaiLicenseNumber: m?.fssaiLicenseNumber ?? null,
        tableNumber: session.tableNumber ?? 'Walk-in',
        channel: session.channel ?? 'DINE_IN',
        pickupToken: session.pickupToken ?? null,
        // Historical reprints must be stable: carry the already-assigned invoice
        // number + recipient GSTIN so a ledger reprint matches the original bill.
        invoiceNumber: session.invoiceNumber ?? null,
        buyerGstin: session.buyerGstin ?? null,
        buyerName: session.buyerName ?? null,
        sessionRef: session.sessionRef ?? null,
        items,
        subtotal: session.foodSubtotal,
        discount: session.totalDiscount,
        // These three used to be wrong in a way that survived because the grand
        // total (which comes straight from billTotal) still looked right:
        // the TIP was passed as `charges`, so a ₹50 tip printed as
        // "Service charge ₹50"; and `chargesGstTotal` — which fuses charges AND
        // GST into one number — was printed on the tax line, overstating GST on
        // a document that is a tax invoice. The ledger now returns them
        // separated, from the stored per-order columns.
        // Degrade safely against a backend that predates the separated fields:
        // charges fall to 0 and tax falls back to the fused figure, i.e. exactly
        // the old output, rather than a blank or doubled line.
        charges: session.chargesTotal ?? 0,
        chargeLines: session.chargeLines,
        tax: session.taxTotal ?? Math.max(0, session.chargesGstTotal - (session.chargesTotal ?? 0)),
        tip: session.totalTip > 0 ? session.totalTip : undefined,
        roundOff: session.roundOffTotal ?? 0,
        grandTotal: session.billTotal,
        isPaid: session.statusView === 'PAID',
        paymentMethod,
        customerName: session.customerName ?? null,
        customerPhone: session.customerPhone ?? null,
        billerName: staffInfo?.name ?? null,
        upiVpa: m?.upiId ?? null,
        upiName: m?.upiName ?? null,
        orderDateTime: session.openedAt,
        generatedAt: new Date().toISOString(),
        thankYouMessage: m?.billThankYouMsg ?? null,
        footerNote: m?.billFooterNote ?? null,
      };

      setPrintJob({ phase: 'printing', label: 'Invoice' });
      // Local when this device drives a bill printer, otherwise dispatched to
      // the one that does — see services/billPrint.ts.
      const outcome = await printBillFromHere({
        restaurantId: staffInfo?.restaurantId ?? '',
        sessionId: session.id,
        bill,
        targets,
        onDispatched: (printerName) => setPrintJob({ phase: 'printing', label: `Invoice → ${printerName}` }),
      });
      if (outcome.status === 'printed') {
        setPrintJob({ phase: 'done', label: 'Invoice' });
      } else {
        setPrintJob({
          phase: 'failed',
          label: 'Invoice',
          message: outcome.message
            ?? 'Could not print. Check that the printer is nearby and powered on.',
          onRetry: () => {
            void handleReprint(
              targets && outcome.failedPrinterIds?.length
                ? { ids: outcome.failedPrinterIds, names: targets.names }
                : targets,
            );
          },
        });
      }
    } finally {
      setPrinting(false);
    }
  }, [session, printing, meta, staffInfo, showDialog, chooseInvoicePrinters]);

  const st = session ? statusLook(session) : null;
  const cancelled = session?.statusView === 'CANCELLED';
  const lines = session && !cancelled ? payLines(session) : [];
  const due = Math.max(0, Number(session?.balanceDue ?? 0));
  const isTakeaway = !!session && (String(session.channel ?? '').toUpperCase().includes('TAKE') || session.tableNumber == null);
  const title = !session ? (ref || 'Bill')
    : session.tableNumber != null ? `Table ${session.tableNumber}`
    : (session.pickupToken ?? 'Takeaway');
  // Until the bill loads, show only the ref the ledger passed in.
  const sub = session ? [isTakeaway ? 'Takeaway' : 'Dine in', orderLabel(session)].filter(Boolean).join(' · ') : '';
  const itemCount = (session?.orders ?? []).reduce((n, o) => n + (o.items ?? []).reduce((m, it) => m + (it.qty || 0), 0), 0);
  const canEbill = !!session && (session.status === 'CLOSED' || session.status === 'PAID');
  const onRefund = (order: LedgerOrder) => {
    // The ledger does not carry per-order refunds, so the order total is the
    // opening ceiling; the server is authoritative and reports the real
    // figure if this is a second refund.
    setRefundCeiling(Number(order.total ?? order.subtotal ?? 0));
    setRefundTarget(order);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header (Partner §4.6): round back, the table and channel, status pill */}
      <View style={styles.header}>
        <PressScale scaleTo={0.92} style={styles.backBtn} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={22} color={QuinckleColors.textPrimary} />
        </PressScale>
        <View style={styles.headerWho}>
          <Text style={styles.headerTitle} numberOfLines={1}>{title}</Text>
          <Text style={styles.headerSub} numberOfLines={1}>{sub}</Text>
        </View>
        {st && (
          <View style={[styles.statusPill, { backgroundColor: st.bg }]}>
            <Text style={[styles.statusText, { color: st.color }]}>{st.label}</Text>
          </View>
        )}
      </View>

      {loading ? (
        <View style={styles.center}><LogoLoader label="Loading the order" /></View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          <PressScale scaleTo={0.96} onPress={load} style={styles.retryBtn}><Text style={styles.retryText}>Try again</Text></PressScale>
        </View>
      ) : session ? (
        <>
          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            {/* Bill total, and how it was paid */}
            <View style={styles.card}>
              <View style={styles.heroTop}>
                <Text style={styles.heroLabel}>{cancelled ? 'Cancelled bill' : 'Bill total'}</Text>
                <Text style={styles.heroMeta}>{itemCount} item{itemCount === 1 ? '' : 's'} · {fmtTime(session.openedAt)}</Text>
              </View>
              <Text style={[styles.heroAmount, cancelled && styles.struck]}>{fmtMoney(session.billTotal || session.foodSubtotal)}</Text>
              {(lines.length > 0 || due > 0) && <View style={styles.heroSep} />}
              {lines.map((l) => (
                <View key={l.key} style={styles.payRow}>
                  <View style={[styles.payIcon, { backgroundColor: tint(l.hue, 0.18) }]}>
                    <Ionicons name={l.icon} size={18} color={l.hue} />
                  </View>
                  <View style={styles.payMid}>
                    <Text style={styles.payLabel} numberOfLines={1}>{l.label}</Text>
                    {l.by.length > 0 && <Text style={styles.paySub} numberOfLines={1}>By {l.by.join(', ')}</Text>}
                  </View>
                  <Text style={styles.payAmount}>{fmtMoney(l.amount)}</Text>
                </View>
              ))}
              {due > 0 && !cancelled && (
                <View style={styles.payRow}>
                  <View style={[styles.payIcon, { backgroundColor: QuinckleColors.warningSoft }]}>
                    <Ionicons name="time-outline" size={18} color={QuinckleColors.warning} />
                  </View>
                  <View style={styles.payMid}>
                    <Text style={styles.payLabel}>Not paid yet</Text>
                  </View>
                  <Text style={[styles.payAmount, { color: QuinckleColors.warning }]}>{fmtMoney(due)}</Text>
                </View>
              )}
            </View>

            {/* Items, round by round */}
            {(session.orders ?? []).length > 0 && (
              <>
                <Text style={styles.sectionLabel}>
                  Items{(session.orders ?? []).length > 1 ? ` · ${(session.orders ?? []).length} rounds` : ''}
                </Text>
                <View style={styles.card}>
                  {(session.orders ?? []).map((o, i) => (
                    <Round key={o.id} order={o} first={i === 0} onRefund={onRefund} />
                  ))}
                </View>
              </>
            )}

            {/* The bill */}
            <Text style={styles.sectionLabel}>Bill</Text>
            <View style={styles.card}>
              <InfoRow label="Food subtotal" value={fmtMoney(session.foodSubtotal)} />
              {session.totalDiscount > 0 && <><View style={styles.sep} /><InfoRow label="Discount" value={`−${fmtMoney(session.totalDiscount)}`} valueColor={QuinckleColors.success} /></>}
              {session.chargesGstTotal > 0 && <><View style={styles.sep} /><InfoRow label="Charges & GST" value={fmtMoney(session.chargesGstTotal)} /></>}
              {session.totalTip > 0 && <><View style={styles.sep} /><InfoRow label="Tip" value={fmtMoney(session.totalTip)} /></>}
              <View style={styles.sep} />
              <InfoRow label="Total" value={fmtMoney(session.billTotal)} strong />
              {due > 0 && !cancelled && (
                <>
                  <View style={styles.sep} />
                  <InfoRow label="Collected" value={fmtMoney(session.grandTotal)} />
                  <View style={styles.sep} />
                  <InfoRow label="Balance due" value={fmtMoney(due)} valueColor={QuinckleColors.warning} />
                </>
              )}
            </View>

            {/* Details */}
            <Text style={styles.sectionLabel}>Details</Text>
            <View style={styles.card}>
              {!!session.invoiceNumber && <><InfoRow label="Invoice no." value={session.invoiceNumber} /><View style={styles.sep} /></>}
              <InfoRow label="Order no." value={shortOrderRef(session.sessionRef, session.pickupToken) ?? '—'} />
              <View style={styles.sep} />
              <InfoRow label="Date" value={fmtDate(session.openedAt)} />
              <View style={styles.sep} />
              <InfoRow label="Time" value={`${fmtTime(session.openedAt)}${session.closedAt ? ` – ${fmtTime(session.closedAt)}` : ''}`} />
              {session.durationMins > 0 && <><View style={styles.sep} /><InfoRow label="Duration" value={fmtDuration(session.durationMins)} /></>}
              {(session.customerName || session.customerPhone) && (
                <><View style={styles.sep} /><InfoRow label="Guest" value={[session.customerName, session.customerPhone].filter(Boolean).join(' · ')} /></>
              )}
            </View>
          </ScrollView>

          {/* The two things staff do here, always in reach */}
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, Spacing.md) }]}>
            {canEbill && (
              <PressScale scaleTo={0.98} style={styles.ghostBtn} onPress={() => setEbillOpen(true)} accessibilityRole="button" accessibilityLabel="Send e-bill on WhatsApp">
                <Ionicons name="logo-whatsapp" size={19} color={QuinckleColors.textPrimary} />
                <Text style={styles.ghostText}>E-bill</Text>
              </PressScale>
            )}
            <PressScale
              scaleTo={0.98}
              style={[styles.mainBtn, printing && styles.mainBtnBusy]}
              onPress={() => { void handleReprint(); }}
              disabled={printing}
              accessibilityRole="button"
              accessibilityLabel="Print bill"
            >
              {printing
                ? <Spinner size="small" color="#FFFFFF" />
                : <Ionicons name="print-outline" size={19} color="#FFFFFF" />}
              <Text style={styles.mainText}>{printing ? 'Printing…' : 'Print bill'}</Text>
            </PressScale>
          </View>
        </>
      ) : null}

      {session && (
        <SendEbillSheet visible={ebillOpen} sessionId={session.id} onClose={() => setEbillOpen(false)} />
      )}

      <ThemedDialog
        visible={dialog.visible}
        title={dialog.title}
        message={dialog.message}
        actions={dialog.actions}
        onClose={closeDialog}
      />

      <RefundSheet
        visible={!!refundTarget}
        refundable={refundCeiling}
        orderLabel={refundTarget ? `#${refundTarget.shortId}` : null}
        busy={refunding}
        onClose={() => setRefundTarget(null)}
        onSubmit={(input) => void submitRefund(input)}
      />

      {managerPinSheet}

      {invoicePrinterSheet}
      {/* Tap-to-paper print progress */}
      <PrintProgressOverlay job={printJob} onDismiss={() => setPrintJob(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: QuinckleColors.background },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md,
  },
  backBtn: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surface, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  headerWho: { flex: 1, paddingLeft: Spacing.xs },
  headerTitle: { ...Typography.title, color: QuinckleColors.textPrimary },
  headerSub: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textSecondary, marginTop: 1 },
  statusPill: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 5 },
  statusText: { fontSize: 12, fontWeight: '700' },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, padding: Spacing.xl },
  errorText: { ...Typography.caption, color: QuinckleColors.textTertiary, textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: Spacing.xl, height: 40, borderRadius: Radius.pill, justifyContent: 'center',
    backgroundColor: QuinckleColors.surface, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  retryText: { ...Typography.caption, fontWeight: '700', color: QuinckleColors.textPrimary },

  scroll: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs, paddingBottom: Spacing.xxl },
  sectionLabel: { ...Typography.label, color: QuinckleColors.textSecondary, marginTop: Spacing.xl, marginBottom: Spacing.sm },
  card: {
    backgroundColor: QuinckleColors.surface, borderRadius: Radius.xl, overflow: 'hidden',
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  sep: { height: 0.5, backgroundColor: QuinckleColors.borderSubtle, marginLeft: Spacing.lg },
  sepFull: { height: 0.5, backgroundColor: QuinckleColors.borderSubtle },

  // Bill total + payment lines
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg },
  heroLabel: { ...Typography.caption, color: QuinckleColors.textSecondary },
  heroMeta: { ...Typography.caption, color: QuinckleColors.textTertiary },
  heroAmount: {
    fontSize: 34, fontWeight: '300', letterSpacing: -1, color: QuinckleColors.textPrimary,
    fontVariant: ['tabular-nums'], paddingHorizontal: Spacing.lg, marginTop: 2, marginBottom: Spacing.md,
  },
  heroSep: { height: 0.5, backgroundColor: QuinckleColors.borderSubtle },
  payRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md },
  payIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  payMid: { flex: 1 },
  payLabel: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary },
  paySub: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textTertiary, marginTop: 1 },
  payAmount: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },

  // Rounds of items
  roundHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, paddingBottom: 2,
  },
  roundRef: { ...Typography.label, color: QuinckleColors.textTertiary, letterSpacing: 0.5 },
  roundTime: { ...Typography.micro, color: QuinckleColors.textMuted },
  itemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingVertical: 9 },
  vegBox: { width: 13, height: 13, borderRadius: 3, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 3 },
  vegDot: { width: 5, height: 5, borderRadius: 3 },
  vegSpace: { width: 13 },
  itemQty: { ...Typography.caption, color: QuinckleColors.textTertiary, minWidth: 22, marginTop: 1 },
  itemMid: { flex: 1 },
  itemName: { ...Typography.body, color: QuinckleColors.textPrimary },
  itemNote: { ...Typography.micro, color: QuinckleColors.textTertiary, marginTop: 2 },
  itemTotal: { ...Typography.body, color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  struck: { color: QuinckleColors.textTertiary, textDecorationLine: 'line-through' },
  removedTag: { backgroundColor: QuinckleColors.dangerSoft, borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 2, marginTop: 2 },
  removedText: { color: QuinckleColors.danger, fontSize: 10.5, fontWeight: '700' },
  refundLink: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6,
    marginLeft: Spacing.lg, marginTop: 2, marginBottom: Spacing.md,
    paddingHorizontal: Spacing.md, height: 32, borderRadius: Radius.pill,
    backgroundColor: QuinckleColors.surfaceElevated,
  },
  refundText: { fontSize: 12.5, fontWeight: '600', color: QuinckleColors.textSecondary },

  // Label / value rows
  infoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingVertical: 12 },
  infoLabel: { ...Typography.body, color: QuinckleColors.textSecondary },
  infoLabelStrong: { ...Typography.bodyStrong, color: QuinckleColors.textPrimary },
  infoValue: { ...Typography.body, color: QuinckleColors.textPrimary, flexShrink: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  infoValueStrong: { ...Typography.subtitle },

  // Pinned actions
  footer: {
    flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.xl, paddingTop: Spacing.md,
    borderTopWidth: 0.5, borderTopColor: QuinckleColors.border, backgroundColor: QuinckleColors.background,
  },
  ghostBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    height: 52, paddingHorizontal: Spacing.xl, borderRadius: Radius.pill,
    backgroundColor: QuinckleColors.surface, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  ghostText: { fontSize: 15, fontWeight: '700', color: QuinckleColors.textPrimary },
  mainBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    height: 52, borderRadius: Radius.pill, backgroundColor: QuinckleColors.primary,
  },
  mainBtnBusy: { opacity: 0.7 },
  mainText: { fontSize: 15, fontWeight: '700', color: '#FFFFFF' },
});
