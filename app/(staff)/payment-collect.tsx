import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import QRCode from 'react-native-qrcode-svg';
import { useAuth } from '../../context/AuthContext';
import { crewEbill, crewOrders, crewPayments, crewSessions, restaurantApi, type EbillCredits, type BillBreakdown, type CollectDueOptions, type CollectSplit, type CollectSplitMethod, type CollectTableResult, type CrewOrderPaymentContext, type SessionCollectible } from '../../services/api';
import { BillExplainSheet, explainBreakdown, explainSessionBill, type ExplainedBill } from '../../components/ui/BillExplainSheet';
import { BottomSheet } from '../../components/ui/BottomSheet';
import { SwipeConfirm } from '../../components/ui/SwipeConfirm';
import { refreshPaymentMethods, startPaymentMethods, usePaymentMethods } from '../../stores/paymentMethods';
import { PaymentSuccessLiquid, type EbillChipState } from '../../components/ui/PaymentSuccessLiquid';
import { playPaymentSuccess } from '../../services/sound';
import { getHandoverOnCollect, setHandoverOnCollect } from '../../services/takeawayHandover';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { isOffPremise, channelLabel, normalizeChannel, locationLabel as channelLocationLabel } from '../../constants/channel';

function buildUpiUri(vpa: string, merchantName: string, amount: number): string {
  const enc = (v: string | number) => encodeURIComponent(String(v));
  return `upi://pay?pa=${enc(vpa)}&pn=${enc(merchantName)}&am=${enc(amount.toFixed(2))}&cu=INR`;
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type Mode = 'normal' | 'split' | 'khata';
/**
 * Every path that settles money passes through 'confirm'.
 *
 * Cash used to be the only method that asked, while UPI submitted on the first
 * tap — so the method where nobody had verified the transfer landed was the one
 * with LESS friction. There is no undo: the crew payment API exposes only
 * collect / collect-session / intent confirm+reject, and the sole reversal is
 * `POST /orders/:id/refund`, which needs a manager PIN and records a refund
 * adjustment rather than erasing the collection. One deliberate tap is cheap
 * next to unwinding that.
 */
type Step = 'choose' | 'confirm';

/** What a confirmed tap will submit, held between 'choose' and 'confirm'. */
type PendingPayment = {
  splits: CollectSplit[];
  dueOptions?: CollectDueOptions | null;
  /** The line above the swipe bar — e.g. "₹1,200 received in cash?" */
  question: string;
  /** Which option row is selected while it waits. */
  tone: 'cash' | 'card' | `other:${string}`;
};
/** A money method a chip or row can pick: built-in, or `OTHER:<id>` (owner-made). */
type MethodKey = 'CASH' | 'UPI_DIRECT' | 'CARD' | `OTHER:${string}`;
const otherId = (k: MethodKey) => (k.startsWith('OTHER:') ? k.slice(6) : null);

/** One swipe bar's worth: what it records and whether it can go yet. */
type PayBar = {
  splits: CollectSplit[];
  dueOptions?: CollectDueOptions | null;
  question: string;
  ready: boolean;
  onCancel: () => void;
};
type SuccessInfo = {
  tableNumber: number;
  locationLabel: string;
  total: number;
  splits: CollectSplit[];
  /** The table was auto-freed after this collection. */
  freed?: boolean;
  /** Auto-free was on but did not happen — say so, don't leave staff guessing. */
  freeFailed?: boolean;
  /** The takeaway was handed over with this collection. */
  handedOver?: boolean;
  /** Hand-over was on but did not happen. */
  handoverFailed?: boolean;
  /** WhatsApp e-bill, when the toggle was on: follows the background send. */
  ebill?: EbillChipState | null;
  ebillError?: string | null;
};

// ── Shimmer (matches TableSkeleton) ─────────────────────────────────────────
const SHIMMER_DURATION = 1500;
const SWEEP = 260;

function useShimmerTx() {
  const p = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(p, { toValue: 1, duration: SHIMMER_DURATION, easing: Easing.inOut(Easing.ease), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [p]);
  return p.interpolate({ inputRange: [0, 1], outputRange: [-SWEEP, SWEEP] });
}

function ShimmerBlock({ width, height, radius = 6, style, tx }: {
  width: number | `${number}%`; height: number; radius?: number; style?: object;
  tx: Animated.AnimatedInterpolation<number>;
}) {
  return (
    <View style={[{ width, height, borderRadius: radius, backgroundColor: 'rgba(255,255,255,0.045)', overflow: 'hidden' }, style]}>
      <Animated.View style={[StyleSheet.absoluteFillObject, { transform: [{ translateX: tx }] }]}>
        <LinearGradient
          colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.05)', 'rgba(255,255,255,0.11)', 'rgba(255,255,255,0.05)', 'rgba(255,255,255,0)']}
          locations={[0, 0.35, 0.5, 0.65, 1]}
          start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );
}

function QrSkeleton({ size }: { size: number }) {
  const tx = useShimmerTx();
  return (
    <View style={{ alignItems: 'center', gap: 16, paddingVertical: Spacing.xl }}>
      <ShimmerBlock tx={tx} width={120} height={9} radius={4} />
      <View style={{ padding: 16, backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: Radius.md }}>
        <ShimmerBlock tx={tx} width={size} height={size} radius={4} />
      </View>
      <ShimmerBlock tx={tx} width={72} height={20} radius={4} />
      <ShimmerBlock tx={tx} width={160} height={9} radius={4} />
    </View>
  );
}

// ── Main screen ──────────────────────────────────────────────────────────────
export default function PaymentCollectScreen() {
  const router  = useRouter();
  const navigation = useNavigation();
  // Set when this collection auto-freed the table. Going "back" would land on
  // the table screen of a session that no longer exists, so skip past it.
  const freedRef = useRef(false);
  const returnToPreviousScreen = useCallback(() => {
    const st = navigation.getState();
    const prev = st?.routes?.[(st?.index ?? 0) - 1]?.name;
    if (freedRef.current && prev === '[tableId]') router.dismissTo('/(staff)');
    else router.back();
  }, [router, navigation]);
  const insets  = useSafeAreaInsets();
  const { staffInfo } = useAuth();
  const params  = useLocalSearchParams<{
    orderId: string; tableNumber: string; amount?: string;
    customerName: string; customerPhone: string;
    sessionId?: string;
    orderIds?: string;
    intentId?: string;
    intentMethod?: 'STAFF_COLLECT' | 'UPI_DIRECT';
    upiVpa?: string;
    upiName?: string;
    breakdown?: string;
    /** Session already closed (Outstanding) — nothing to free. */
    closed?: string;
    channel?: string;
    pickupToken?: string;
  }>();

  const orderId       = params.orderId ?? '';
  const sessionId     = params.sessionId ?? '';
  // Every pending order on the table — present ⇒ this is a whole-table collect.
  const orderIds      = useMemo<string[]>(() => {
    if (!params.orderIds) return [];
    try { const v = JSON.parse(params.orderIds); return Array.isArray(v) ? v.map(String) : []; }
    catch { return []; }
  }, [params.orderIds]);
  /**
   * The navigation params are a SNAPSHOT of what the table owed when the card
   * was tapped. They go stale the moment another round lands — and collecting a
   * stale snapshot banks part of the bill and strands the rest as a second
   * pending card (the "₹700 then ₹300 instead of ₹1000" bug). So the sheet
   * re-reads the table's net from the server on open and on every focus, and
   * everything below runs off THAT, with the params only as a first paint.
   */
  const [liveDue, setLiveDue] = useState<SessionCollectible | null>(null);
  const [isSyncingDue, setIsSyncingDue] = useState(false);
  const [dueSyncError, setDueSyncError] = useState<string | null>(null);

  const syncSessionDue = useCallback(async () => {
    if (!sessionId || params.intentId) return;
    setIsSyncingDue(true);
    try {
      const res = await crewSessions.getCollectible(sessionId);
      const data = res?.data ?? null;
      // An empty outstanding set means somebody else already settled the table.
      setLiveDue(data && data.orderIds.length > 0 ? data : null);
      setDueSyncError(null);
    } catch {
      // Keep the snapshot on screen rather than blanking the sheet, but say so.
      setDueSyncError('Showing the last known total — could not refresh the bill.');
    } finally {
      setIsSyncingDue(false);
    }
  }, [sessionId, params.intentId]);

  useFocusEffect(useCallback(() => { void syncSessionDue(); }, [syncSessionDue]));

  // Adjust bill is a screen. Saving there re-prices server-side and voids any
  // pending payment request, so the due is re-read by the focus effect above
  // when it pops back — never patched on screen.
  const openAdjustBill = () => {
    if (!sessionId) return;
    router.push({
      pathname: '/(staff)/adjust-bill',
      params: {
        sessionId,
        subtitle: locationLabel,
        // No zone reaches this screen; a table bill still says where it is.
        zone: isOffPremise(channel) ? '' : 'Dine-in',
        total: String(resolvedTotal),
      },
    });
  };

  /** Server truth when we have it; the navigation snapshot until then. */
  const effectiveOrderIds = liveDue?.orderIds.length ? liveDue.orderIds : orderIds;
  // Multi-order ⇒ settle the session; the single-order payment context (fetched
  // per representative order) would otherwise under-report the table total.
  const isSessionCollect = !params.intentId && !!sessionId && effectiveOrderIds.length > 0;
  const isMultiOrder      = effectiveOrderIds.length > 1;
  const tableNumber   = Number(params.tableNumber ?? 0);
  const channel       = params.channel ?? 'DINE_IN';
  const pickupToken   = params.pickupToken ?? null;
  const locationLabel = isOffPremise(channel)
    ? (pickupToken ?? channelLabel(channel))
    : `Table T${String(tableNumber).padStart(2, '0')}`;
  // Only a live dine-in table can be freed. Outstanding bills are collected on
  // sessions that are already closed (the caller says so), and takeaway has
  // no table to free.
  const canAutoFree = !isOffPremise(channel) && !!sessionId && tableNumber > 0 && params.closed !== '1';
  // Takeaway only — delivery has its own dispatch flow, and the backend's
  // handover endpoint refuses anything else.
  const canAutoHandover = normalizeChannel(channel) === 'TAKEAWAY' && !!orderId && params.closed !== '1';
  const snapshotTotal = Number(params.amount ?? 0);
  const customerName  = params.customerName && params.customerName.length > 0 ? params.customerName : null;
  const customerPhone = params.customerPhone ?? '';
  const intentId      = params.intentId ?? '';
  const intentMethod  = (params.intentMethod as 'STAFF_COLLECT' | 'UPI_DIRECT' | undefined) ?? undefined;
  const breakdown: BillBreakdown | null = useMemo(() => {
    if (!params.breakdown) return null;
    try { return JSON.parse(params.breakdown) as BillBreakdown; } catch { return null; }
  }, [params.breakdown]);
  const [paymentContext, setPaymentContext] = useState<CrewOrderPaymentContext | null>(null);
  const [isLoadingPaymentContext, setIsLoadingPaymentContext] = useState(false);
  const [paymentContextError, setPaymentContextError] = useState<string | null>(null);

  const [mode, setMode]           = useState<Mode>('normal');
  const [step, setStep]           = useState<Step>('choose');
  const [pending, setPending]     = useState<PendingPayment | null>(null);
  const [cashInput, setCashInput] = useState('');
  const [loading, setLoading]     = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  const [isLoadingUpi, setIsLoadingUpi] = useState(true);
  const [partnerUpi, setPartnerUpi]     = useState<{ vpa: string | null; merchantName: string | null }>({ vpa: null, merchantName: null });
  // Venue's inclusive-pricing setting — decides whether the bill's GST sits in
  // the column or under the total. Unknown until branding loads.
  const [pricesIncludeTax, setPricesIncludeTax] = useState<boolean | undefined>(undefined);
  const [successInfo, setSuccessInfo]   = useState<SuccessInfo | null>(null);
  // One sheet holds everything that changes the bill — charges, party size and
  // the tip — so a biller does it in one go instead of three surfaces.
  // Read from the bill, never assumed to be zero: a diner may already have
  // tipped from their own phone, and showing "None" over that would invite a
  // biller to overwrite it unseen.
  const [tipAmount, setTipAmount]   = useState(0);
  const [upiSheetOpen, setUpiSheetOpen] = useState(false);
  const [billOpen, setBillOpen]         = useState(false);
  // On every time the sheet opens — collecting is almost always the end of the
  // visit. Not remembered per device: a switch that silently stays off after
  // one odd table is how "why didn't it free?" happens.
  const [autoFree, setAutoFree]         = useState(true);
  // Unlike auto-free, remembered per phone. On by default; a phone whose
  // takeaways wait on the kitchen turns it off once (services/takeawayHandover).
  const [autoHandover, setAutoHandover] = useState(true);
  useEffect(() => { void getHandoverOnCollect().then(setAutoHandover); }, []);
  const toggleAutoHandover = (value: boolean) => {
    setAutoHandover(value);
    void setHandoverOnCollect(value);
  };
  const [sessionBill, setSessionBill]   = useState<ExplainedBill | null>(null);

  // ── WhatsApp e-bill after payment ─────────────────────────────────────────
  // Off every time the sheet opens: the guest has to ask for it. Offered only
  // when the venue has e-bills switched on (summary.enabled) and the API can
  // send (summary.configured). Sent in the background once the payment is
  // banked; a failed send never touches the payment.
  const [ebillCredits, setEbillCredits] = useState<EbillCredits | null>(null);
  const [ebillOn, setEbillOn]           = useState(false);
  const [ebillPhone, setEbillPhone]     = useState(() => {
    const d = String(customerPhone ?? '').replace(/\D/g, '');
    return d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d.slice(-10);
  });
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    crewEbill.summary()
      .then(c => { if (alive && c?.enabled && c?.configured) setEbillCredits(c); })
      .catch(() => { /* not offered */ });
    return () => { alive = false; };
  }, [sessionId]);
  const ebillPhoneValid = /^[6-9]\d{9}$/.test(ebillPhone);
  const ebillNoCredits  = !!ebillCredits && ebillCredits.totalRemaining <= 0;

  // ── Khata (due) mode state ────────────────────────────────────────────────
  // "Received now" is optional — 0 means the whole bill goes on the khata.
  const [khataPaidInput, setKhataPaidInput]   = useState('');
  const [khataPaidMethod, setKhataPaidMethod] = useState<MethodKey>('CASH');
  // Split mode: cash plus the rest by UPI or by card.
  const [splitOther, setSplitOther] = useState<MethodKey>('UPI_DIRECT');
  // Card on/off + the owner's own methods: cached on the device, refreshed
  // in the background and live when the owner changes them.
  const venueMethods = usePaymentMethods();
  useEffect(() => { startPaymentMethods(staffInfo?.restaurantId); }, [staffInfo?.restaurantId]);
  const methodName = (k: MethodKey) => {
    const id = otherId(k);
    if (id) return venueMethods.methods.find(m => m.id === id)?.name ?? 'Other';
    return k === 'CASH' ? 'Cash' : k === 'CARD' ? 'Card' : 'UPI';
  };
  /** "in cash" / "via UPI" / "by card" / "by Zomato Pay" — for the question line. */
  const methodPhrase = (k: MethodKey) =>
    k === 'CASH' ? 'in cash' : k === 'UPI_DIRECT' ? 'via UPI' : k === 'CARD' ? 'by card' : `by ${methodName(k)}`;
  const toSplit = (k: MethodKey, amount: number): CollectSplit => {
    const id = otherId(k);
    return id ? { method: 'OTHER', amount, method_id: id } : { method: k as CollectSplitMethod, amount };
  };
  /** Rest-of-split / paid-now choices: UPI, Card (if on), then the owner's own. */
  const extraKeys: MethodKey[] = [
    ...(venueMethods.card_enabled ? ['CARD' as const] : []),
    ...venueMethods.methods.map(m => `OTHER:${m.id}` as MethodKey),
  ];
  // Card slip reference (last 4 digits or approval code) — optional, asked on
  // the confirm step whenever a card portion is being confirmed.
  const [cardRef, setCardRef] = useState('');
  const [khataPhone, setKhataPhone]           = useState('');
  const [khataName, setKhataName]             = useState('');

  useEffect(() => {
    const restaurantId = staffInfo?.restaurantId;
    const fallbackVpa = normalizeOptionalText(params.upiVpa);
    const fallbackName = normalizeOptionalText(params.upiName);
    if (!restaurantId) {
      setPartnerUpi({ vpa: fallbackVpa, merchantName: fallbackName });
      setIsLoadingUpi(false);
      return;
    }
    restaurantApi.getBranding(restaurantId)
      .then(r => {
        const fromBrandingVpa = normalizeOptionalText(r?.data?.upiId);
        const fromDisplayName = normalizeOptionalText(r?.data?.upiDisplayName);
        const fromRestaurantName = normalizeOptionalText(r?.data?.name);
        setPartnerUpi({
          vpa: fromBrandingVpa ?? fallbackVpa,
          merchantName: fromDisplayName ?? fromRestaurantName ?? fallbackName,
        });
        setPricesIncludeTax(r?.data?.taxConfig?.pricesIncludeTax);
      })
      .catch(() => {
        setPartnerUpi({ vpa: fallbackVpa, merchantName: fallbackName });
      })
      .finally(() => setIsLoadingUpi(false));
  }, [staffInfo?.restaurantId, params.upiVpa, params.upiName]);

  useEffect(() => {
    let alive = true;
    const loadPaymentContext = async () => {
      // For a multi-order (whole-table) collect the per-order context would
      // under-report the total — rely on the summed card amount/breakdown.
      if (!orderId || isMultiOrder) return;
      setIsLoadingPaymentContext(true);
      setPaymentContextError(null);
      try {
        const res = await crewOrders.getPaymentContext(orderId);
        if (!alive) return;
        setPaymentContext(res.data);
      } catch (err: any) {
        if (!alive) return;
        setPaymentContextError(err?.message ?? 'Could not load payment details.');
      } finally {
        if (alive) setIsLoadingPaymentContext(false);
      }
    };
    void loadPaymentContext();
    return () => { alive = false; };
  }, [orderId, isMultiOrder]);

  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    crewSessions.getBill(sessionId)
      .then((bill) => { if (alive) setSessionBill(explainSessionBill(bill)); })
      // Decoration only: without it the sheet falls back to the flat breakdown.
      .catch(() => { if (alive) setSessionBill(null); });
    return () => { alive = false; };
  }, [sessionId, liveDue?.totalAmount]);

  // Precedence: the session's live net > the per-order context > the snapshot.
  const resolvedTotal = liveDue
    ? liveDue.totalAmount
    : isMultiOrder ? snapshotTotal : (paymentContext?.total ?? snapshotTotal);
  const resolvedBreakdown: BillBreakdown | null = useMemo(() => {
    // A breakdown that no longer sums to the amount being collected is worse
    // than none — drop it rather than itemise a bill the crew isn't taking.
    if (liveDue && breakdown && Math.abs(breakdown.total - liveDue.totalAmount) > 0.5 && isMultiOrder) {
      return null;
    }
    if (paymentContext && !isMultiOrder) {
      return {
        subtotal: paymentContext.subtotal,
        discount: 0,
        chargesTotal: paymentContext.service_charge,
        taxRate: paymentContext.subtotal > 0 ? (paymentContext.tax / paymentContext.subtotal) * 100 : 0,
        taxAmount: paymentContext.tax,
        tip: 0,
        total: paymentContext.total,
        currency: 'INR',
      };
    }
    return breakdown;
  }, [paymentContext, breakdown, isMultiOrder, liveDue]);

  // Keep the tip row honest as the due re-syncs (another device may have added
  // one, or the diner tipped at checkout).
  useEffect(() => {
    if (resolvedBreakdown) setTipAmount(resolvedBreakdown.tip ?? 0);
  }, [resolvedBreakdown]);

  const cashNum    = Number(cashInput || 0);
  const upiNum     = Math.max(0, resolvedTotal - cashNum);
  const remaining  = resolvedTotal - cashNum;
  const splitValid = mode === 'split' && cashNum > 0 && upiNum > 0 && Math.abs(cashNum + upiNum - resolvedTotal) <= 1;

  // The split's non-cash part goes on the QR only when it is UPI.
  const qrAmount = mode === 'normal' ? resolvedTotal : splitOther === 'UPI_DIRECT' ? upiNum : 0;
  const upiUri   = useMemo(() => {
    if (!partnerUpi.vpa || qrAmount <= 0) return '';
    return buildUpiUri(partnerUpi.vpa, partnerUpi.merchantName ?? 'Merchant', qrAmount);
  }, [partnerUpi.vpa, partnerUpi.merchantName, qrAmount]);

  const splitsSig = (splits: CollectSplit[]) =>
    splits.map(s => `${s.method}:${Number(s.amount).toFixed(2)}`).join('|');
  const buildCollectIdempotencyKey = (splits: CollectSplit[]) =>
    `crew-collect:${orderId}:${splitsSig(splits)}`;
  const buildSessionIdempotencyKey = (splits: CollectSplit[]) =>
    `crew-collect-session:${sessionId}:${[...effectiveOrderIds].sort().join(',')}:${splitsSig(splits)}`;

  const submit = async (splits: CollectSplit[], dueOptions?: CollectDueOptions | null) => {
    const staffId = staffInfo?.id;
    if (!staffId) { Alert.alert('Not signed in', 'Please reopen the app and sign in again.'); return; }
    // Khata leaves money owed, and the backend only sends fully paid bills.
    const leavesDue = splits.some(sp => sp.method === 'DUE');
    const wantEbill = !!ebillCredits && ebillOn && !ebillNoCredits && !!sessionId && !leavesDue;
    if (wantEbill && !ebillPhoneValid) {
      Alert.alert('WhatsApp number', 'Enter the guest\'s 10-digit mobile number, or turn off the e-bill.');
      return;
    }
    const cardReference = splits.some(sp => sp.method === 'CARD') ? (cardRef.trim() || null) : null;
    setLoading(true);
    try {
      const wantFree = autoFree && canAutoFree;
      // The backend frees the table in the same call (`free_table`), so the
      // success screen shows as soon as the payment is saved — one round
      // trip, not four. An older backend sends no `table`; then the check +
      // close run in the background below, like the takeaway hand-over.
      let table: CollectTableResult | undefined;
      if (intentId) {
        if (splits.length > 0 && intentMethod === 'UPI_DIRECT' && splits[0].method !== 'UPI_DIRECT') {
          Alert.alert('Invalid method', 'This request must be confirmed as UPI Direct.');
          setLoading(false);
          return;
        }
        await crewPayments.confirmPaymentIntent(intentId);
      } else if (isSessionCollect) {
        // Whole-table: settle every pending order the card was showing.
        const res = await crewPayments.collectSessionPayment(sessionId, effectiveOrderIds, staffId, splits, buildSessionIdempotencyKey(splits), null, dueOptions ?? null, cardReference, wantFree);
        table = res?.table;
      } else {
        const res = await crewPayments.collectPayment(orderId, staffId, splits, buildCollectIdempotencyKey(splits), null, dueOptions ?? null, cardReference, wantFree);
        table = res?.table;
      }
      if (table?.freed) freedRef.current = true;
      const doHandover = autoHandover && canAutoHandover;
      // Sound + buzz the moment the payment is confirmed, before any animation.
      playPaymentSuccess();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSuccessInfo({
        tableNumber, locationLabel, total: resolvedTotal,
        splits: splits.map(sp => ({ ...sp, name: sp.method === 'OTHER' ? venueMethods.methods.find(m => m.id === sp.method_id)?.name : undefined })),
        freed: !!table?.freed, freeFailed: !!table?.free_failed, handedOver: false, handoverFailed: false,
        ebill: wantEbill ? 'sending' : null,
      });
      // Auto-free on an older backend: only once the server says nothing is
      // left on the session. A failure never undoes the payment; staff free
      // it by hand, and the success screen's chip says so.
      if (wantFree && !table) {
        void (async () => {
          try {
            const left = await crewSessions.getCollectible(sessionId);
            if ((left?.data?.orderCount ?? 1) === 0) {
              await crewSessions.end(sessionId);
              freedRef.current = true;
              setSuccessInfo(prev => (prev ? { ...prev, freed: true } : prev));
            }
          } catch {
            setSuccessInfo(prev => (prev ? { ...prev, freeFailed: true } : prev));
          }
        })();
      }
      // Takeaway hand-over: the payment is already banked, so a failure only
      // means staff hand it over from the Takeaway tab.
      if (doHandover) {
        crewOrders.handoverTakeaway(orderId)
          .then(() => setSuccessInfo(prev => (prev ? { ...prev, handedOver: true } : prev)))
          .catch(() => setSuccessInfo(prev => (prev ? { ...prev, handoverFailed: true } : prev)));
      }
      // After the payment (and the auto-free) — the bill is final now. Runs in
      // the background; the success screen's chip follows it.
      if (wantEbill) {
        crewEbill.send(sessionId, ebillPhone, false)
          .then(() => setSuccessInfo(prev => (prev ? { ...prev, ebill: 'sent' } : prev)))
          .catch((e: any) => {
            const already = String(e?.code ?? '').includes('EBILL_ALREADY_SENT') || /already sent/i.test(String(e?.message ?? ''));
            setSuccessInfo(prev => (prev ? { ...prev, ebill: already ? 'already' : 'failed', ebillError: already ? null : (e?.message ?? null) } : prev));
          });
      }
    } catch (err: any) {
      const code = String(err?.code ?? err?.message ?? '');
      if (code.includes('ALREADY_COLLECTED')) {
        Alert.alert('Already collected', 'This table has already been settled.', [{ text: 'OK', onPress: () => router.back() }]);
      } else if (code.includes('METHOD_NOT_AVAILABLE')) {
        // The owner switched that method off in Partner since this list loaded.
        void refreshPaymentMethods();
        cancelPending();
        Alert.alert('Method switched off', 'That payment method was just switched off in Partner. Pick another one.');
      } else if (code.includes('BILL_REPRINT_REQUIRED')) {
        // The guest is holding a printed bill that no longer shows everything
        // they ordered. Back to the table, where Print reprints it (same
        // invoice number, new total) — then collect.
        Alert.alert(
          'Reprint the bill first',
          'This table ordered after the bill was printed, so the guest\'s bill is short. Reprint it, then collect.',
          [{ text: 'OK', onPress: () => router.back() }],
        );
      } else if (code.includes('SESSION_HAS_UNCOLLECTED_ORDERS') || code.includes('STALE_ORDERS')) {
        // The backend refused to bank a PART of the bill. Pull the real net and
        // stay on the sheet with it loaded, so the fix is one tap, not a
        // round-trip back to the list — and the rest is never left behind.
        const nextTotal = Number(err?.outstanding_total ?? 0);
        setMode('normal');
        setStep('choose');
        setCashInput('');
        await syncSessionDue();
        Alert.alert(
          'Bill changed',
          nextTotal > 0
            ? `A new order landed on this table. The bill is now ₹${nextTotal.toLocaleString('en-IN')} — collect it in one go.`
            : 'A new order landed on this table. The total has been refreshed — collect it in one go.',
          [{ text: 'OK' }],
        );
      } else {
        Alert.alert('Could not record payment', err?.message ?? 'Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCancelIntent = async () => {
    if (!intentId || isRejecting) return;
    setIsRejecting(true);
    try {
      await crewPayments.rejectPaymentIntent(intentId, 'Cancelled by staff');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      router.back();
    } catch (err: any) {
      Alert.alert('Could not cancel request', err?.message ?? 'Please try again.');
    } finally {
      setIsRejecting(false);
    }
  };

  const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

  /** Stage a cash/card payment; nothing is sent until the bar is swiped. */
  const stage = (p: PendingPayment) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setCardRef('');
    setPending(p);
    setStep('confirm');
  };
  const cancelPending  = () => { setPending(null); setStep('choose'); };

  const handleCashTap     = () => stage({
    splits: [{ method: 'CASH', amount: resolvedTotal }],
    question: `${rupees(resolvedTotal)} received in cash?`,
    tone: 'cash',
  });
  const handleCardTap     = () => stage({
    splits: [{ method: 'CARD', amount: resolvedTotal }],
    question: `${rupees(resolvedTotal)} received by card?`,
    tone: 'card',
  });
  const handleOtherTap    = (id: string, name: string) => stage({
    splits: [{ method: 'OTHER', amount: resolvedTotal, method_id: id }],
    question: `${rupees(resolvedTotal)} received by ${name}?`,
    tone: `other:${id}`,
  });
  // Split and khata swipe straight from their own screens — no second step.
  const splitBar = (): PayBar => ({
    splits: [{ method: 'CASH', amount: cashNum }, toSplit(splitOther, upiNum)],
    question: splitValid
      ? `${rupees(cashNum)} in cash and ${rupees(upiNum)} ${methodPhrase(splitOther)} received?`
      : 'Enter the cash part to split the bill',
    ready: splitValid,
    onCancel: () => exitSplitMode(),
  });
  const upiBar = (): PayBar => ({
    splits: [{ method: 'UPI_DIRECT', amount: resolvedTotal }],
    question: `${rupees(resolvedTotal)} received via UPI?`,
    ready: true,
    onCancel: () => closeUpiSheet(),
  });
  const enterSplitMode    = () => {
    if (intentId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setMode('split'); setStep('choose'); setPending(null); setCashInput(''); setSplitOther('UPI_DIRECT'); setCardRef('');
  };
  const exitSplitMode     = () => { setMode('normal'); setStep('choose'); setPending(null); setCashInput(''); setKhataPaidInput(''); Keyboard.dismiss(); };

  // ── Khata (due) mode ─────────────────────────────────────────────────────
  const enterKhataMode = () => {
    if (intentId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setMode('khata');
    setStep('choose');
    setPending(null);
    setKhataPaidInput('');
    setKhataPaidMethod('CASH');
    setCardRef('');
    // Prefill from the session's known customer; staff can overwrite.
    setKhataPhone((customerPhone || '').replace(/^\+91|[\s\-()]/g, '').slice(0, 10));
    setKhataName(customerName ?? '');
  };

  const khataPaidNum   = Number(khataPaidInput || 0);
  const khataDueAmount = Math.max(0, resolvedTotal - khataPaidNum);
  const khataPhoneValid = /^[6-9]\d{9}$/.test(khataPhone);
  const khataValid = khataPhoneValid && khataDueAmount > 0 && khataPaidNum >= 0 && khataPaidNum < resolvedTotal;

  const khataBar = (): PayBar => {
    const splits: CollectSplit[] = [];
    if (khataPaidNum > 0) splits.push(toSplit(khataPaidMethod, khataPaidNum));
    splits.push({ method: 'DUE', amount: khataDueAmount });
    // Khata is credit extended to a named person, not money in the drawer, so
    // the question names who is on the hook rather than what was received.
    const who = khataName.trim() || khataPhone;
    return {
      splits,
      dueOptions: { customerPhone: khataPhone, customerName: khataName.trim() || null },
      question: !khataPhoneValid ? "Enter the guest's 10-digit mobile number"
        : !khataValid ? 'Received now must be less than the bill'
        : khataPaidNum > 0
          ? `${rupees(khataPaidNum)} received now and ${rupees(khataDueAmount)} on ${who}'s khata?`
          : `${rupees(khataDueAmount)} on ${who}'s khata?`,
      ready: khataValid,
      onCancel: () => exitSplitMode(),
    };
  };

  const splitHint =
    cashInput.length === 0 ? null
    : splitValid           ? 'Exact'
    : remaining > 0        ? `₹${remaining.toLocaleString('en-IN')} remaining`
    : `₹${Math.abs(remaining).toLocaleString('en-IN')} over`;

  const splitHintColor =
    splitValid    ? QuinckleColors.success
    : remaining < 0 ? QuinckleColors.danger
    : QuinckleColors.textTertiary;
  // No tender button arms until the table's net has been read back at least
  // once — a tap on the navigation snapshot is exactly how a part-collection
  // gets banked. `liveDue` is only null before the first sync, or for the
  // intent path (which is a single fixed-amount request, not a table bill).
  const isVerifyingDue = isSyncingDue && !liveDue && isSessionCollect;
  const paymentReady = resolvedTotal > 0 && !isLoadingPaymentContext && !isVerifyingDue;

  // The itemised bill (items, tagged discounts, CGST/SGST, round off) comes
  // from the session bill. It is only shown when it adds up to what is being
  // collected — a session can also hold orders this screen isn't settling,
  // and a breakdown of a different amount would explain the wrong bill.
  const explainedBase: ExplainedBill | null =
    sessionBill && Math.abs(sessionBill.total - resolvedTotal) <= 1 ? sessionBill
    : resolvedBreakdown ? explainBreakdown(resolvedBreakdown)
    : null;
  const explainedBill: ExplainedBill | null = explainedBase && { ...explainedBase, pricesIncludeTax };
  const hasBreakdown = !!explainedBill;

  const openUpiSheet = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // A cash confirm left open underneath would be confirmed by the wrong button.
    setPending(null); setStep('choose');
    setUpiSheetOpen(true);
  };
  const closeUpiSheet = () => {
    setUpiSheetOpen(false);
  };

  // The one ending for every method: what's being recorded, ✕, swipe.
  const payBar = (b: PayBar) => (
    <View style={s.confirmWrap}>
      <Text style={s.confirmMsg}>{b.question}</Text>
      {b.ready && b.splits.some(sp => (sp.method === 'CARD' || sp.method === 'OTHER') && sp.amount > 0) && (
        <View style={s.cardRefField}>
          <Ionicons name="card-outline" size={16} color={QuinckleColors.textTertiary} />
          <TextInput
            value={cardRef}
            onChangeText={v => setCardRef(v.replace(/[^0-9A-Za-z]/g, '').slice(0, 12))}
            placeholder={b.splits.some(sp => sp.method === 'CARD') ? 'Card slip: last 4 digits or approval code (optional)' : 'Reference (optional)'}
            placeholderTextColor={QuinckleColors.textTertiary}
            style={s.cardRefInput}
            autoCapitalize="characters"
            editable={!loading}
            accessibilityLabel="Card slip reference"
          />
        </View>
      )}
      <SwipeConfirm
        busy={loading}
        disabled={!b.ready || isLoadingPaymentContext || !paymentReady}
        onCancel={b.onCancel}
        onConfirm={() => { if (b.ready) void submit(b.splits, b.dueOptions ?? null); }}
      />
    </View>
  );

  const optionRow = (o: {
    key: string; icon: React.ComponentProps<typeof Ionicons>['name']; tint: string; title: string;
    sub?: string; disabled?: boolean; busy?: boolean; selected?: boolean; last?: boolean; onPress: () => void;
    /** Owner-made method: a colour dot instead of the icon. */
    dot?: string;
  }) => (
    <TouchableOpacity
      key={o.key}
      onPress={o.onPress}
      disabled={o.disabled}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={o.title}
      style={[s.optionRow, !o.last && s.optionRowDivider, o.selected && s.optionRowSelected, o.disabled && { opacity: 0.4 }]}
    >
      {o.dot
        ? <View style={s.optionDotWrap}><View style={[s.optionDot, { backgroundColor: o.dot }]} /></View>
        : <Ionicons name={o.icon} size={21} color={o.tint} />}
      <View style={{ flex: 1 }}>
        <Text style={s.optionTitle}>{o.title}</Text>
        {!!o.sub && <Text style={s.optionSub} numberOfLines={1}>{o.sub}</Text>}
      </View>
      {o.busy
        ? <ActivityIndicator size="small" color={QuinckleColors.textTertiary} />
        : <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />}
    </TouchableOpacity>
  );

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn} activeOpacity={0.6} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="chevron-back" size={24} color={QuinckleColors.textPrimary} />
        </TouchableOpacity>
        <Text style={s.headerTitle} numberOfLines={1}>
          {customerName ? `${locationLabel} · ${customerName}` : locationLabel}
        </Text>
        {mode !== 'normal' ? (
          <TouchableOpacity onPress={exitSplitMode} activeOpacity={0.6} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={s.cancelLink}>Cancel</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ width: 44 }} />
        )}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>

        {/* The bill: what is owed, and the breakdown one tap away. */}
        <View style={s.billCard}>
          <Text style={s.billLabel}>
            {isMultiOrder ? `Amount due · ${effectiveOrderIds.length} orders` : 'Amount due'}
          </Text>
          <Text style={s.totalAmount}>₹{resolvedTotal.toLocaleString('en-IN')}</Text>
          {customerPhone ? (
            <TouchableOpacity onPress={() => Linking.openURL(`tel:${customerPhone}`).catch(() => {})} activeOpacity={0.6}>
              <Text style={s.phoneText} numberOfLines={1}>{customerPhone}</Text>
            </TouchableOpacity>
          ) : null}
          {hasBreakdown && (
            <TouchableOpacity
              onPress={() => setBillOpen(true)}
              activeOpacity={0.6}
              hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
              style={s.breakdownLink}
              accessibilityRole="button"
              accessibilityLabel="Show bill breakdown"
            >
              <Text style={s.breakdownLinkText}>Breakdown</Text>
              <Ionicons name="chevron-down" size={14} color={QuinckleColors.primary} />
            </TouchableOpacity>
          )}
        </View>
        {paymentContextError && <Text style={s.contextWarning}>{paymentContextError}</Text>}
        {dueSyncError && <Text style={s.contextWarning}>{dueSyncError}</Text>}

        {/* How they're paying. Nothing is recorded from this list — every row
            leads to the same confirm step as before. */}
        {/* Tip goes in BEFORE the method is chosen: it changes the total, and
            the amount collected has to be the amount on the bill card above.
            Whole-table settle only — the only path that owns the session. */}
        {mode === 'normal' && step === 'choose' && isSessionCollect && !intentId && (
          <TouchableOpacity
            style={s.tipRow}
            onPress={() => openAdjustBill()}
            activeOpacity={0.7}
          >
            <Ionicons name="options-outline" size={17} color={QuinckleColors.textSecondary} />
            <Text style={s.tipRowText}>Adjust bill</Text>
            <Text style={s.tipRowValue}>
              {tipAmount > 0 ? `Tip ₹${tipAmount}` : 'Charges & tip'}
            </Text>
            <Ionicons name="chevron-forward" size={15} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        )}

        {/* Collecting is usually the end of the visit, so free the table with
            it. Visible in every mode — it applies to split and khata too. */}
        {canAutoFree && (
          <View style={[s.freeRow, !(mode === 'normal' && step === 'choose' && isSessionCollect && !intentId) && { marginTop: Spacing.xl }]}>
            <Ionicons name="exit-outline" size={17} color={QuinckleColors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={s.tipRowText}>Free table after payment</Text>
              <Text style={s.freeRowSub}>
                {autoFree ? `${locationLabel.replace(/^Table /, '')} closes once it's collected` : 'Table stays occupied'}
              </Text>
            </View>
            <Switch
              value={autoFree}
              onValueChange={setAutoFree}
              disabled={loading}
              trackColor={{ false: QuinckleColors.border, true: QuinckleColors.success }}
              thumbColor="#fff"
              ios_backgroundColor={QuinckleColors.border}
              accessibilityLabel="Free table after payment"
            />
          </View>
        )}

        {canAutoHandover && (
          <View style={[s.freeRow, { marginTop: Spacing.xl }]}>
            <Ionicons name="bag-check-outline" size={17} color={QuinckleColors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={s.tipRowText}>Hand over after payment</Text>
              <Text style={s.freeRowSub}>
                {autoHandover ? 'Leaves the kitchen screen once collected' : 'Hand over later from the Takeaway tab'}
              </Text>
            </View>
            <Switch
              value={autoHandover}
              onValueChange={toggleAutoHandover}
              disabled={loading}
              trackColor={{ false: QuinckleColors.border, true: QuinckleColors.success }}
              thumbColor="#fff"
              ios_backgroundColor={QuinckleColors.border}
              accessibilityLabel="Hand over after payment"
            />
          </View>
        )}

        {!!ebillCredits && mode !== 'khata' && (
          <View style={{ marginTop: Spacing.xl }}>
            <View style={s.freeRow}>
              <Ionicons name="logo-whatsapp" size={17} color={ebillOn ? QuinckleColors.success : QuinckleColors.textSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={s.tipRowText}>Send e-bill on WhatsApp</Text>
                <Text style={s.freeRowSub}>
                  {ebillNoCredits
                    ? 'No e-bills left · the owner can top up'
                    : ebillCredits.freeRemaining > 0
                      ? `${ebillCredits.freeRemaining} of ${ebillCredits.monthlyFreeQuota} free left this month`
                      : `${ebillCredits.topupBalance} top-up e-bills left`}
                </Text>
              </View>
              <Switch
                value={ebillOn && !ebillNoCredits}
                onValueChange={setEbillOn}
                disabled={loading || ebillNoCredits}
                trackColor={{ false: QuinckleColors.border, true: QuinckleColors.success }}
                thumbColor="#fff"
                ios_backgroundColor={QuinckleColors.border}
                accessibilityLabel="Send e-bill on WhatsApp"
              />
            </View>
            {ebillOn && !ebillNoCredits && (
              <View style={s.ebillPhoneWrap}>
                <Text style={s.ebillPrefix}>+91</Text>
                <TextInput
                  style={s.ebillPhoneInput}
                  value={ebillPhone}
                  onChangeText={v => setEbillPhone(v.replace(/\D/g, '').slice(0, 10))}
                  placeholder="Guest's WhatsApp number"
                  placeholderTextColor={QuinckleColors.textMuted}
                  keyboardType="number-pad"
                  maxLength={10}
                  editable={!loading}
                  accessibilityLabel="Guest's WhatsApp number"
                />
                {ebillPhone.length > 0 && !ebillPhoneValid && <Text style={s.ebillPhoneErr}>10 digits</Text>}
              </View>
            )}
          </View>
        )}

        {mode === 'normal' && (
          <View style={{ marginTop: Spacing.xl }}>
            <Text style={s.optionsLabel}>How are they paying?</Text>
            <View style={s.optionGroup}>
              {intentMethod !== 'UPI_DIRECT' && optionRow({
                key: 'cash', icon: 'cash-outline', tint: QuinckleColors.success, title: 'Cash',
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === 'cash',
                disabled: loading || !paymentReady,
                onPress: handleCashTap,
              })}
              {optionRow({
                key: 'upi', icon: 'qr-code-outline', tint: '#60A5FA', title: 'UPI',
                sub: !isLoadingUpi && !partnerUpi.vpa ? 'No UPI ID — add one in restaurant settings' : undefined,
                disabled: loading || isLoadingUpi || isLoadingPaymentContext || !partnerUpi.vpa || !paymentReady,
                onPress: openUpiSheet,
              })}
              {!intentId && venueMethods.card_enabled && optionRow({
                key: 'card', icon: 'card-outline', tint: '#14B8A6', title: 'Card',
                sub: 'On the venue\'s card machine',
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === 'card',
                disabled: loading || !paymentReady,
                onPress: handleCardTap,
              })}
              {!intentId && venueMethods.methods.map(m => optionRow({
                key: `other-${m.id}`, icon: 'ellipse', tint: m.hex, dot: m.hex, title: m.name,
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === `other:${m.id}`,
                disabled: loading || !paymentReady,
                onPress: () => handleOtherTap(m.id, m.name),
              }))}
              {!intentId && optionRow({
                key: 'split', icon: 'git-compare-outline', tint: QuinckleColors.textSecondary, title: 'Split',
                sub: extraKeys.length > 0 ? 'Part cash, part another method' : 'Part cash, part UPI',
                onPress: enterSplitMode,
              })}
              {!intentId && optionRow({
                key: 'later', icon: 'time-outline', tint: QuinckleColors.warning, title: 'Pay later',
                sub: 'On the guest\'s khata',
                disabled: loading || !paymentReady,
                onPress: enterKhataMode,
                last: true,
              })}
            </View>
          </View>
        )}

        {mode !== 'normal' && <View style={{ height: Spacing.xl }} />}

        {/* Split mode */}
        {step === 'choose' && mode === 'split' && (
          <View style={s.splitSection}>
            <Text style={s.splitTitle}>Split payment</Text>
            <Text style={s.splitSub}>Enter the cash amount — the rest is calculated automatically.</Text>

            {/* The rest: UPI or card */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.md }}>
              {(['UPI_DIRECT', ...extraKeys] as MethodKey[]).map(m => (
                <TouchableOpacity
                  key={m}
                  onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setSplitOther(m); }}
                  style={[s.khataMethodChip, s.methodChipWrap, splitOther === m && s.khataMethodChipActive]}
                  activeOpacity={0.8}
                  disabled={m === 'UPI_DIRECT' && !partnerUpi.vpa}
                  accessibilityLabel={`Rest by ${methodName(m)}`}
                >
                  <Text style={[s.khataMethodChipText, splitOther === m && s.khataMethodChipTextActive]} numberOfLines={1}>
                    {`Rest by ${m === 'UPI_DIRECT' || m === 'CARD' ? methodName(m).replace('Card', 'card') : methodName(m)}`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={s.splitRow}>
              {/* Cash input */}
              <View style={s.splitCol}>
                <Text style={s.splitColLabel}>Cash</Text>
                <View style={[s.splitField, s.splitFieldActive]}>
                  <Text style={s.splitCurrency}>₹</Text>
                  <TextInput
                    value={cashInput}
                    onChangeText={raw => setCashInput(raw.replace(/[^\d]/g, '').slice(0, 7))}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={QuinckleColors.textTertiary}
                    style={s.splitInput}
                    autoFocus
                  />
                </View>
              </View>

              {/* UPI / card calculated */}
              <View style={s.splitCol}>
                <Text style={s.splitColLabel} numberOfLines={1}>{methodName(splitOther)}</Text>
                <View style={s.splitField}>
                  <Text style={s.splitCurrency}>₹</Text>
                  <Text style={[s.splitReadonly, { color: cashInput.length === 0 ? QuinckleColors.textTertiary : QuinckleColors.textPrimary }]}>
                    {cashInput.length === 0 ? '—' : String(Math.max(0, upiNum))}
                  </Text>
                </View>
              </View>
            </View>

            {splitHint && (
              <Text style={[s.splitHint, { color: splitHintColor }]}>{splitHint}</Text>
            )}

            {/* Split QR */}
            {splitOther === 'UPI_DIRECT' && upiNum > 0 && !isLoadingUpi && partnerUpi.vpa && upiUri && (
              <View style={s.qrBlock}>
                <Text style={s.qrHint}>UPI — ₹{upiNum.toLocaleString('en-IN')}</Text>
                <View style={s.qrFrame}>
                  <QRCode value={upiUri} size={180} backgroundColor="#ffffff" color="#000000" />
                </View>
                <Text style={s.qrVpa}>{partnerUpi.vpa}</Text>
              </View>
            )}
            {splitOther === 'UPI_DIRECT' && upiNum > 0 && isLoadingUpi && <QrSkeleton size={180} />}
          </View>
        )}

        {/* Khata (due) mode */}
        {step === 'choose' && mode === 'khata' && (
          <View style={s.splitSection}>
            <Text style={s.splitTitle}>Add to khata</Text>
            <Text style={s.splitSub}>The unpaid amount is recorded against the customer&apos;s phone — collect it later from the Dues screen.</Text>

            {/* Customer phone (required) + name */}
            <View style={{ gap: Spacing.md }}>
              <View>
                <Text style={s.splitColLabel}>Customer phone *</Text>
                <View style={[s.splitField, s.splitFieldActive]}>
                  <Text style={s.splitCurrency}>+91</Text>
                  <TextInput
                    value={khataPhone}
                    onChangeText={raw => setKhataPhone(raw.replace(/[^\d]/g, '').slice(0, 10))}
                    keyboardType="phone-pad"
                    placeholder="10-digit mobile"
                    placeholderTextColor={QuinckleColors.textTertiary}
                    style={s.splitInput}
                    autoFocus={!khataPhone}
                  />
                  {khataPhoneValid && <Ionicons name="checkmark-circle" size={18} color={QuinckleColors.success} />}
                </View>
              </View>
              <View>
                <Text style={s.splitColLabel}>Customer name (optional)</Text>
                <View style={s.splitField}>
                  <TextInput
                    value={khataName}
                    onChangeText={setKhataName}
                    placeholder="Name"
                    placeholderTextColor={QuinckleColors.textTertiary}
                    style={s.splitInput}
                    autoCapitalize="words"
                  />
                </View>
              </View>
            </View>

            {/* Received now (optional) */}
            <View style={{ marginTop: Spacing.lg }}>
              <Text style={s.splitColLabel}>Received now (optional)</Text>
              <View style={s.splitRow}>
                <View style={[s.splitCol, { flex: 1.4 }]}>
                  <View style={s.splitField}>
                    <Text style={s.splitCurrency}>₹</Text>
                    <TextInput
                      value={khataPaidInput}
                      onChangeText={raw => setKhataPaidInput(raw.replace(/[^\d]/g, '').slice(0, 7))}
                      keyboardType="number-pad"
                      placeholder="0"
                      placeholderTextColor={QuinckleColors.textTertiary}
                      style={s.splitInput}
                    />
                  </View>
                </View>
                <View style={[s.splitCol, { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm }]}>
                  {(['CASH', 'UPI_DIRECT', ...extraKeys] as MethodKey[]).map(m => (
                    <TouchableOpacity
                      key={m}
                      onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setKhataPaidMethod(m); }}
                      style={[s.khataMethodChip, s.methodChipWrap, khataPaidMethod === m && s.khataMethodChipActive]}
                      activeOpacity={0.8}
                      disabled={m === 'UPI_DIRECT' && !partnerUpi.vpa}
                    >
                      <Text style={[s.khataMethodChipText, khataPaidMethod === m && s.khataMethodChipTextActive]} numberOfLines={1}>
                        {methodName(m)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>

            {/* Due summary */}
            <View style={s.khataSummary}>
              <View style={{ flex: 1 }}>
                <Text style={s.khataSummaryLabel}>Goes on khata</Text>
                <Text style={s.khataSummaryHint}>
                  {khataPaidNum > 0 ? `₹${khataPaidNum.toLocaleString('en-IN')} received ${methodPhrase(khataPaidMethod)}` : 'Nothing received now'}
                </Text>
              </View>
              <Text style={[s.khataSummaryAmount, khataPaidNum >= resolvedTotal && { color: QuinckleColors.danger }]}>
                ₹{khataDueAmount.toLocaleString('en-IN')}
              </Text>
            </View>
            {khataPaidNum >= resolvedTotal && resolvedTotal > 0 && (
              <Text style={[s.splitHint, { color: QuinckleColors.danger }]}>
                Received amount covers the bill — use Cash/UPI instead of khata.
              </Text>
            )}
          </View>
        )}
      </ScrollView>

      {/* Bottom actions — only when there is something to press. */}
      {(step === 'confirm' && pending && !upiSheetOpen) || mode !== 'normal' || (!!intentId && step === 'choose') ? (
      <View style={[s.bottom, { paddingBottom: insets.bottom + 16 }]}>

        {intentId && mode === 'normal' && step === 'choose' && (
          <TouchableOpacity
            style={[s.btnGhost, { flex: 0 }, isRejecting && { opacity: 0.5 }]}
            onPress={handleCancelIntent}
            disabled={isRejecting || loading}
            activeOpacity={0.8}
          >
            {isRejecting
              ? <ActivityIndicator color={QuinckleColors.textPrimary} size="small" />
              : <Text style={s.btnGhostLabel}>Cancel Request</Text>}
          </TouchableOpacity>
        )}

        {/* One swipe bar for every method — cash, card, split and khata land
            here; UPI has the same bar inside its own sheet, under the QR. */}
        {mode === 'normal' && step === 'confirm' && pending && !upiSheetOpen && payBar({
          splits: pending.splits, dueOptions: pending.dueOptions, question: pending.question,
          ready: true, onCancel: cancelPending,
        })}
        {mode === 'split' && payBar(splitBar())}
        {mode === 'khata' && payBar(khataBar())}

      </View>
      ) : null}

      {/* UPI: the QR, the amount under it, and the button. */}
      <BottomSheet visible={upiSheetOpen && !successInfo} onClose={closeUpiSheet} title="Scan to pay">
        <View style={s.upiSheet}>
          {isLoadingUpi || !upiUri ? <QrSkeleton size={200} /> : (
            <>
              <View style={s.qrFrame}>
                <QRCode value={upiUri} size={200} backgroundColor="#ffffff" color="#000000" />
              </View>
              {partnerUpi.vpa && <Text style={s.qrVpa}>{partnerUpi.vpa}</Text>}
            </>
          )}
          <Text style={s.upiAmount}>₹{resolvedTotal.toLocaleString('en-IN')}</Text>
          {!!upiUri && (
            <TouchableOpacity onPress={() => Linking.openURL(upiUri).catch(() => {})} activeOpacity={0.6}>
              <Text style={s.openLinkText}>Open in UPI app</Text>
            </TouchableOpacity>
          )}
          <View style={{ alignSelf: 'stretch', marginTop: Spacing.lg }}>
            {payBar(upiBar())}
          </View>
        </View>
      </BottomSheet>

      <BillExplainSheet visible={billOpen && !successInfo} onClose={() => setBillOpen(false)} bill={explainedBill} />

      {successInfo && <PaymentSuccessLiquid info={successInfo} onDone={returnToPreviousScreen} />}
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: QuinckleColors.background },

  // Header
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md,
  },
  backBtn: { padding: 4 },
  headerTitle: { flex: 1, textAlign: 'center', marginHorizontal: Spacing.sm, color: QuinckleColors.textPrimary, fontSize: 15, fontWeight: '600' },
  cancelLink: { color: QuinckleColors.textSecondary, fontSize: 15, fontWeight: '500' },

  // Order summary
  totalAmount: { color: QuinckleColors.textPrimary, fontSize: 42, fontWeight: '700', letterSpacing: -1.5, marginTop: 2, marginBottom: 8 },
  billCard: {
    backgroundColor: QuinckleColors.surface, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: QuinckleColors.border, padding: Spacing.lg,
    alignItems: 'center',
  },
  billLabel: { color: QuinckleColors.textSecondary, fontSize: 12, fontWeight: '500' },
  breakdownLink: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: Spacing.sm },
  breakdownLinkText: { color: QuinckleColors.primary, fontSize: 13, fontWeight: '600' },
  optionsLabel: { color: QuinckleColors.textTertiary, fontSize: 11, fontWeight: '600', letterSpacing: 0.8, textTransform: 'uppercase', marginBottom: Spacing.sm, marginLeft: 2 },
  optionGroup: { borderRadius: Radius.lg, borderWidth: 1, borderColor: QuinckleColors.border, overflow: 'hidden' },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 60, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginTop: Spacing.xl,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: QuinckleColors.border,
    backgroundColor: QuinckleColors.surface,
  },
  tipRowText: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 14, fontWeight: '600' },
  tipRowValue: { color: QuinckleColors.textSecondary, fontSize: 14, fontWeight: '600' },
  freeRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    marginTop: Spacing.sm, paddingVertical: 10, paddingHorizontal: 14,
    borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth,
    borderColor: QuinckleColors.border, backgroundColor: QuinckleColors.surface,
  },
  freeRowSub: { color: QuinckleColors.textTertiary, fontSize: 12, marginTop: 1 },
  ebillPhoneWrap: {
    flexDirection: 'row', alignItems: 'center', marginTop: Spacing.sm, height: 46, borderRadius: Radius.md,
    borderWidth: 1, borderColor: QuinckleColors.borderStrong, backgroundColor: QuinckleColors.surfaceElevated, paddingHorizontal: Spacing.md,
  },
  ebillPrefix: { color: QuinckleColors.textSecondary, fontSize: 15, marginRight: 6 },
  ebillPhoneInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 16, paddingVertical: 10 },
  ebillPhoneErr: { color: QuinckleColors.danger, fontSize: 12, fontWeight: '600' },
  optionRowDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.border },
  optionRowSelected: { backgroundColor: QuinckleColors.surfaceElevated },
  optionTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '600' },
  optionDotWrap: { width: 21, alignItems: 'center', justifyContent: 'center' },
  optionDot: { width: 12, height: 12, borderRadius: 6 },
  methodChipWrap: { flexGrow: 1, flexBasis: 0, minWidth: 96 },
  optionSub: { color: QuinckleColors.textTertiary, fontSize: 12, marginTop: 2 },
  upiSheet: { alignItems: 'center', gap: 10, paddingHorizontal: Spacing.xl },
  upiAmount: { color: QuinckleColors.textPrimary, fontSize: 34, fontWeight: '700', letterSpacing: -1, marginTop: 4 },
  phoneText: { color: QuinckleColors.textTertiary, fontSize: 14 },


  // Scroll
  scroll: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md, paddingBottom: Spacing.xxxl },

  // QR
  qrBlock: { alignItems: 'center', gap: 12 },
  qrHint: { color: QuinckleColors.textTertiary, fontSize: 12, fontWeight: '500', letterSpacing: 0.2 },
  qrFrame: { padding: 16, backgroundColor: '#fff', borderRadius: Radius.md },
  qrVpa: { color: QuinckleColors.textTertiary, fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  openLinkText: { color: QuinckleColors.textTertiary, fontSize: 13, fontWeight: '500', textDecorationLine: 'underline' },


  // Split
  splitSection: { gap: 20 },
  splitTitle: { color: QuinckleColors.textPrimary, fontSize: 20, fontWeight: '700', letterSpacing: -0.4 },
  splitSub: { color: QuinckleColors.textTertiary, fontSize: 13, fontWeight: '400', marginTop: -12 },
  splitRow: { flexDirection: 'row', gap: Spacing.md },
  splitCol: { flex: 1, gap: 6 },
  splitColLabel: { color: QuinckleColors.textTertiary, fontSize: 11, fontWeight: '600', letterSpacing: 0.5, textTransform: 'uppercase' },
  splitField: {
    flexDirection: 'row', alignItems: 'center',
    height: 56, borderRadius: Radius.md,
    backgroundColor: QuinckleColors.surface,
    borderWidth: 1, borderColor: QuinckleColors.border,
    paddingHorizontal: Spacing.md,
  },
  splitFieldActive: { borderColor: QuinckleColors.borderStrong },
  splitCurrency: { color: QuinckleColors.textSecondary, fontSize: 18, fontWeight: '400', marginRight: 2 },
  splitInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 22, fontWeight: '600', padding: 0, letterSpacing: -0.4 },
  splitReadonly: { flex: 1, fontSize: 22, fontWeight: '600', letterSpacing: -0.4 },
  splitHint: { fontSize: 13, fontWeight: '500', textAlign: 'right' },
  contextWarning: { color: QuinckleColors.warning, fontSize: 12, fontWeight: '500', marginTop: 10 },

  // Bottom
  bottom: {
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: QuinckleColors.border,
  },
  btnRow: { flexDirection: 'row', gap: Spacing.md },
  btnCash: {
    flex: 1, height: 52, borderRadius: Radius.lg,
    backgroundColor: '#16a34a',
    alignItems: 'center', justifyContent: 'center',
  },
  btnUpi: {
    flex: 1, height: 52, borderRadius: Radius.lg,
    backgroundColor: '#1d4ed8',
    alignItems: 'center', justifyContent: 'center',
  },
  btnPrimary: {
    height: 52, borderRadius: Radius.lg,
    backgroundColor: QuinckleColors.primary,
    alignItems: 'center', justifyContent: 'center',
  },
  btnMuted: { opacity: 0.35 },
  btnLabel: { color: '#fff', fontSize: 16, fontWeight: '600' },
  btnGhost: {
    flex: 1, height: 52, borderRadius: Radius.lg,
    backgroundColor: QuinckleColors.surfaceMuted,
    borderWidth: 1, borderColor: QuinckleColors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  btnGhostLabel: { color: QuinckleColors.textSecondary, fontSize: 16, fontWeight: '500' },
  confirmWrap: { gap: Spacing.md },
  confirmMsg: { color: QuinckleColors.textSecondary, fontSize: 14, textAlign: 'center' },
  cardRefField: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    height: 48, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    backgroundColor: QuinckleColors.surface, borderWidth: 1, borderColor: QuinckleColors.border,
  },
  cardRefInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 14, padding: 0 },

  // Khata (due) mode
  btnKhata: {
    height: 52, borderRadius: Radius.lg,
    backgroundColor: '#b45309',
    alignItems: 'center', justifyContent: 'center',
  },
  khataMethodChip: {
    flex: 1,
    height: 52,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    backgroundColor: QuinckleColors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  khataMethodChipActive: {
    borderColor: QuinckleColors.primarySoftBorder,
    backgroundColor: QuinckleColors.primarySoft,
  },
  khataMethodChipText: { color: QuinckleColors.textSecondary, fontSize: 13, fontWeight: '600' },
  khataMethodChipTextActive: { color: QuinckleColors.primary },
  khataSummary: {
    marginTop: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.md,
    backgroundColor: QuinckleColors.warningSoft,
    borderWidth: 1,
    borderColor: QuinckleColors.warningBorder,
  },
  khataSummaryLabel: { color: QuinckleColors.warning, fontSize: 12, fontWeight: '700' },
  khataSummaryHint: { color: QuinckleColors.textTertiary, fontSize: 11, marginTop: 2 },
  khataSummaryAmount: { color: QuinckleColors.warning, fontSize: 24, fontWeight: '800', letterSpacing: -0.5 },
});
