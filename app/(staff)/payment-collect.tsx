import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { Stack, useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import QRCode from 'react-native-qrcode-svg';
import { useAuth } from '../../context/AuthContext';
import { crewEbill, crewWaOffer, type WaOfferState, crewOrders, crewPayments, crewSessions, restaurantApi, type EbillCredits, type BillBreakdown, type CollectDueOptions, type CollectSplit, type CollectSplitMethod, type CollectTableResult, type CrewOrderPaymentContext, type SessionCollectible } from '../../services/api';
import { BillExplainSheet, explainBreakdown, explainSessionBill, type ExplainedBill } from '../../components/ui/BillExplainSheet';
import { BottomSheet } from '../../components/ui/BottomSheet';
import { SwipeConfirm } from '../../components/ui/SwipeConfirm';
import { SplitSheet, type SplitMethodOption } from '../../components/ui/SplitSheet';
import { RisingBar } from '../../components/ui/RisingBar';
import { HeaderActions, HEADER_ACTIONS_WIDTH, type HeaderAction } from '../../components/ui/HeaderActions';
import { EbillCard } from '../../components/ui/EbillCard';
import { OfferCard } from '../../components/ui/OfferCard';
import { KhataSheet } from '../../components/ui/KhataSheet';
import { NoteSheet } from '../../components/ui/NoteSheet';
import { refreshPaymentMethods, startPaymentMethods, usePaymentMethods } from '../../stores/paymentMethods';
import { PaymentSuccess, type EbillChipState } from '../../components/ui/PaymentSuccess';
import { playPaymentSuccess } from '../../services/sound';
import { getHandoverOnCollect, setHandoverOnCollect } from '../../services/takeawayHandover';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { PAYMENT_HUES } from '../../constants/paymentMethods';
import { getConnectivity } from '../../stores/connectivity';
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

type Mode = 'normal' | 'khata';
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
/** Method colours: the row icons and the wash behind the swipe bar. */
const UPI_TINT = PAYMENT_HUES.upi;
const CARD_TINT = PAYMENT_HUES.card;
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

/** The collection page's shape while it loads. */
function PageSkeleton({ methodRows }: { methodRows: number }) {
  const tx = useShimmerTx();
  return (
    <View style={s.scroll} accessibilityLabel="Loading payment details">
      <View style={[s.billCard, { gap: 12 }]}>
        <ShimmerBlock tx={tx} width={90} height={10} />
        <ShimmerBlock tx={tx} width={150} height={38} radius={8} />
        <ShimmerBlock tx={tx} width={80} height={10} />
      </View>
      <ShimmerBlock tx={tx} width="100%" height={66} radius={Radius.lg} style={{ marginTop: Spacing.xl }} />
      <ShimmerBlock tx={tx} width={130} height={10} style={{ marginTop: Spacing.xl, marginBottom: Spacing.md }} />
      <View style={s.optionGroup}>
        {Array.from({ length: methodRows }, (_, i) => (
          <View key={i} style={[s.optionRow, i < methodRows - 1 && s.optionRowDivider]}>
            <ShimmerBlock tx={tx} width={22} height={22} radius={6} />
            <ShimmerBlock tx={tx} width={110} height={12} />
          </View>
        ))}
      </View>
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
    /** '1': raise the collection request on arrival (from the table screen). */
    request?: string;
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
  // Each flips once, when its first read lands; the placeholder waits for them.
  const [dueRead, setDueRead] = useState(false);
  const [billRead, setBillRead] = useState(false);
  const [ebillRead, setEbillRead] = useState(false);
  const [waitedLongEnough, setWaitedLongEnough] = useState(false);
  const [requesting, setRequesting] = useState(params.request === '1');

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
      setDueRead(true);
    }
  }, [sessionId, params.intentId]);

  useFocusEffect(useCallback(() => { void syncSessionDue(); }, [syncSessionDue]));

  // ── WhatsApp offer ────────────────────────────────────────────────────────
  // Found by the bill's phone number and put on by itself the first time the
  // screen sees it (once: after Remove it stays off). A code works too.
  const [waOffer, setWaOffer] = useState<WaOfferState | null>(null);
  const [waOfferBusy, setWaOfferBusy] = useState(false);
  const [waOfferError, setWaOfferError] = useState<string | null>(null);
  const waAutoTried = useRef(false);
  const offerSession = !params.intentId && params.closed !== '1' ? sessionId : '';
  const changeOffer = useCallback(async (run: () => Promise<WaOfferState>, quiet = false) => {
    setWaOfferBusy(true);
    setWaOfferError(null);
    try {
      const next = await run();
      setWaOffer(prev => ({ ...next, enabled: prev?.enabled ?? true }));
      await syncSessionDue();
    } catch (e: any) {
      if (!quiet) setWaOfferError(e?.message ?? 'Could not change the offer');
    } finally {
      setWaOfferBusy(false);
    }
  }, [syncSessionDue]);
  useEffect(() => {
    if (!offerSession) return;
    let alive = true;
    crewWaOffer.get(offerSession).then(st => {
      if (!alive) return;
      setWaOffer(st);
      if (st.enabled && !st.applied && st.available?.meetsMinBill && !waAutoTried.current) {
        waAutoTried.current = true;
        void changeOffer(() => crewWaOffer.apply(offerSession), true);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [offerSession, liveDue?.totalAmount, changeOffer]);

  // Moves the table's orders to "waiting for payment" so other devices see it.
  // Payment stays behind the placeholder until this has finished: the server
  // would otherwise be free to mark an already-paid order as waiting again.
  const requested = useRef(false);
  const onScreen = useRef(true);
  useEffect(() => () => { onScreen.current = false; }, []);
  useEffect(() => {
    if (params.request !== '1' || !params.sessionId || requested.current) return;
    requested.current = true;
    onScreen.current = true;
    // No internet: the main station takes the payment, and "waiting for
    // payment" only matters to other devices online. Go straight to the bill.
    if (!getConnectivity().online) {
      void syncSessionDue().then(() => { if (onScreen.current) setRequesting(false); });
      return;
    }
    crewSessions.requestCollection(params.sessionId, params.customerPhone ?? '', params.customerName || null)
      .then(async () => {
        await syncSessionDue();
        if (onScreen.current) setRequesting(false);
      })
      .catch((err: any) => {
        if (!onScreen.current) return;
        Alert.alert('Could not create collection request', err?.message ?? 'Please try again.', [{ text: 'OK', onPress: () => router.back() }]);
      });
  }, [params.request, params.sessionId, params.customerPhone, params.customerName, syncSessionDue, router]);

  // A slow extra (the e-bill count, the breakdown) must not hold the page up.
  useEffect(() => {
    const t = setTimeout(() => setWaitedLongEnough(true), 8000);
    return () => clearTimeout(t);
  }, []);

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
  /** Room the scroll gives up to the bottom bar once it has landed. */
  const [barSpace, setBarSpace]   = useState(0);
  const [step, setStep]           = useState<Step>('choose');
  const [pending, setPending]     = useState<PendingPayment | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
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
    // No internet: the e-bill can't go out anyway; don't wait on the count.
    if (!getConnectivity().online) { setEbillRead(true); return () => { alive = false; }; }
    crewEbill.summary()
      .then(c => { if (alive && c?.enabled && c?.configured) setEbillCredits(c); })
      .catch(() => { /* not offered */ })
      .finally(() => { if (alive) setEbillRead(true); });
    return () => { alive = false; };
  }, [sessionId]);
  const ebillPhoneValid = /^[6-9]\d{9}$/.test(ebillPhone);
  const ebillNoCredits  = !!ebillCredits && ebillCredits.totalRemaining <= 0;

  // ── Khata (due) mode state ────────────────────────────────────────────────
  // "Received now" is optional — 0 means the whole bill goes on the khata.
  const [khataPaidInput, setKhataPaidInput]   = useState('');
  const [khataPaidMethod, setKhataPaidMethod] = useState<MethodKey>('CASH');
  // Split mode: cash plus the rest by UPI or by card.

  // Card on/off + the owner's own methods: cached on the device, refreshed
  // in the background and live when the owner changes them.
  const venueMethods = usePaymentMethods();
  useEffect(() => { startPaymentMethods(staffInfo?.restaurantId); }, [staffInfo?.restaurantId]);
  const methodName = (k: MethodKey) => {
    const id = otherId(k);
    if (id) return venueMethods.methods.find(m => m.id === id)?.name ?? 'Other';
    return k === 'CASH' ? 'Cash' : k === 'CARD' ? 'Card' : 'UPI';
  };
  const toSplit = (k: MethodKey, amount: number): CollectSplit => {
    const id = otherId(k);
    return id ? { method: 'OTHER', amount, method_id: id } : { method: k as CollectSplitMethod, amount };
  };
  // Card slip reference (last 4 digits or approval code) — optional, asked on
  // the confirm step whenever a card portion is being confirmed.
  const [cardRef, setCardRef] = useState('');
  const [khataPhone, setKhataPhone]           = useState('');
  const [khataName, setKhataName]             = useState('');

  useEffect(() => {
    const restaurantId = staffInfo?.restaurantId;
    const fallbackVpa = normalizeOptionalText(params.upiVpa);
    const fallbackName = normalizeOptionalText(params.upiName);
    if (!restaurantId || !getConnectivity().online) {
      // No internet: the UPI id the table screen passed in is enough.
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
      .catch(() => { if (alive) setSessionBill(null); })
      .finally(() => { if (alive) setBillRead(true); });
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

  const upiUri   = useMemo(() => {
    if (!partnerUpi.vpa || resolvedTotal <= 0) return '';
    return buildUpiUri(partnerUpi.vpa, partnerUpi.merchantName ?? 'Merchant', resolvedTotal);
  }, [partnerUpi.vpa, partnerUpi.merchantName, resolvedTotal]);

  const splitsSig = (splits: CollectSplit[]) =>
    splits.map(s => `${s.method}${s.method_id ? `/${s.method_id}` : ''}:${Number(s.amount).toFixed(2)}`).join('|');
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
    // The one optional reference: a card slip, or the note for an own method.
    const cardReference = splits.some(sp => sp.method === 'CARD' || sp.method === 'OTHER') ? (cardRef.trim() || null) : null;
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
        setSplitOpen(false);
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
  // Khata swipes straight from its own sheet — no second step.
  const upiBar = (): PayBar => ({
    splits: [{ method: 'UPI_DIRECT', amount: resolvedTotal }],
    question: `${rupees(resolvedTotal)} received via UPI?`,
    ready: true,
    onCancel: () => closeUpiSheet(),
  });
  const openSplit = () => {
    if (intentId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setStep('choose'); setPending(null); setCardRef(''); setSplitOpen(true);
  };
  const closeSplit        = () => { setSplitOpen(false); Keyboard.dismiss(); };
  const exitKhataMode     = () => { setMode('normal'); setStep('choose'); setPending(null); Keyboard.dismiss(); };
  const splitMethods: SplitMethodOption[] = [
    { key: 'CASH', name: 'Cash', icon: 'cash-outline', tint: PAYMENT_HUES.cash },
    { key: 'UPI_DIRECT', name: 'UPI', icon: 'qr-code-outline', tint: UPI_TINT, disabled: !partnerUpi.vpa },
    ...(venueMethods.card_enabled ? [{ key: 'CARD', name: 'Card', icon: 'card-outline' as const, tint: CARD_TINT }] : []),
    ...venueMethods.methods.map(m => ({ key: `OTHER:${m.id}`, name: m.name, icon: 'wallet-outline' as const, tint: m.hex })),
  ];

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
      onCancel: () => exitKhataMode(),
    };
  };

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

  const tintOf = (k: MethodKey): string =>
    k === 'CASH' ? PAYMENT_HUES.cash
    : k === 'UPI_DIRECT' ? UPI_TINT
    : k === 'CARD' ? CARD_TINT
    : venueMethods.methods.find(m => m.id === otherId(k))?.hex ?? QuinckleColors.textSecondary;
  // The success screen's colour: amber when money is still owed, the method's
  // own when there was one, green for a mix.
  const successTint = (splits: { method: string; method_id?: string | null }[]): string => {
    if (splits.some(sp => sp.method === 'DUE')) return QuinckleColors.warning;
    if (splits.length !== 1) return QuinckleColors.success;
    const only = splits[0];
    return tintOf(only.method === 'OTHER' ? `OTHER:${only.method_id}` : only.method as MethodKey);
  };

  // Cash, card and owner methods confirm in a sheet over the darkened screen.
  // The last staged payment stays on it while it slides away.
  const [sheetPayment, setSheetPayment] = useState<PendingPayment | null>(null);
  if (pending && pending !== sheetPayment) setSheetPayment(pending);
  const confirmOpen = mode === 'normal' && step === 'confirm' && !!pending && !upiSheetOpen && !successInfo;
  const sheetKey: MethodKey = !sheetPayment || sheetPayment.tone === 'cash' ? 'CASH'
    : sheetPayment.tone === 'card' ? 'CARD'
    : `OTHER:${sheetPayment.tone.slice(6)}`;

  // The placeholder shows until the page can be drawn whole, so rows don't
  // pop in one by one under the finger. Once shown, it stays shown.
  const [revealed, setRevealed] = useState(false);
  const extrasRead = !sessionId || (billRead && ebillRead);
  const allRead = !isLoadingUpi && !isLoadingPaymentContext && extrasRead && (!sessionId || !!intentId || dueRead);
  if (!revealed && !requesting && (allRead || waitedLongEnough)) setRevealed(true);

  const ebillShown = !!ebillCredits && ebillOn && !ebillNoCredits;
  const ebillBlocked = !ebillCredits ? 'Not switched on for this restaurant'
    : ebillNoCredits ? 'None left. The owner can top up'
    : null;
  const ebillLine = ebillBlocked
    ?? (!ebillShown ? `On the guest's WhatsApp · ${ebillCredits!.totalRemaining} left`
      : ebillPhoneValid ? 'Goes out after payment'
      : "Enter the guest's number");
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { if (liveDue) setNote(liveDue.note ?? ''); }, [liveDue]);
  const saveNote = async (text: string) => {
    await crewSessions.saveNote(sessionId, text);
    setNote(text);
  };

  const isTakeaway = normalizeChannel(channel) === 'TAKEAWAY';
  const headerActions: HeaderAction[] = [
    isTakeaway ? {
      key: 'handover', icon: 'bag-check-outline', label: 'Hand over after payment',
      active: canAutoHandover && autoHandover,
      disabled: !canAutoHandover || loading,
      onPress: () => toggleAutoHandover(!autoHandover),
    } : {
      key: 'free', icon: 'exit-outline', label: 'Free table after payment',
      active: canAutoFree && autoFree,
      disabled: !canAutoFree || loading,
      onPress: () => setAutoFree(v => !v),
    },
    {
      key: 'note', icon: 'document-text-outline', label: 'Note',
      active: note.length > 0,
      disabled: !sessionId || !!intentId || loading,
      onPress: () => setNoteOpen(true),
    },
  ];

  // The one ending for every method: what's being recorded, then swipe. A
  // sheet has its ✕ at the top, so there the swipe takes the whole width.
  const payBar = (b: PayBar, { showQuestion = true, showCancel = true } = {}) => (
    <View style={s.confirmWrap}>
      {showQuestion && <Text style={s.confirmMsg}>{b.question}</Text>}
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
        onCancel={showCancel ? b.onCancel : undefined}
        onConfirm={() => { if (b.ready) void submit(b.splits, b.dueOptions ?? null); }}
      />
    </View>
  );

  // Top of every payment sheet: the method and the table, then the amount.
  const sheetHead = (method: string, amount: number) => (
    <>
      <View style={s.confirmWho}>
        <Text style={s.confirmMsg} numberOfLines={1}>{method} · {locationLabel}</Text>
      </View>
      <Text style={[s.upiAmount, s.confirmAmount]}>{rupees(amount)}</Text>
    </>
  );

  const optionRow = (o: {
    key: string; icon: React.ComponentProps<typeof Ionicons>['name']; tint: string; title: string;
    sub?: string; disabled?: boolean; busy?: boolean; selected?: boolean; last?: boolean; onPress: () => void;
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
      <Ionicons name={o.icon} size={21} color={o.tint} />
      <View style={{ flex: 1 }}>
        <Text style={s.optionTitle}>{o.title}</Text>
        {!!o.sub && <Text style={s.optionSub} numberOfLines={1}>{o.sub}</Text>}
      </View>
      {o.busy
        ? <Spinner size="small" color={QuinckleColors.textTertiary} />
        : <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />}
    </TouchableOpacity>
  );

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + 8 }]}>
        {/* As wide as the buttons opposite, so the title stays centred. */}
        <View style={{ width: HEADER_ACTIONS_WIDTH, alignItems: 'flex-start' }}>
          <TouchableOpacity onPress={() => router.back()} style={s.backBtn} activeOpacity={0.6} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="chevron-back" size={24} color={QuinckleColors.textPrimary} />
          </TouchableOpacity>
        </View>
        <Text style={s.headerTitle} numberOfLines={1}>
          {customerName ? `${locationLabel} · ${customerName}` : locationLabel}
        </Text>
        <HeaderActions actions={headerActions} />
      </View>

      <View style={s.body}>
      {!revealed ? (
        <PageSkeleton
          methodRows={intentId ? 2 : 4 + (venueMethods.card_enabled ? 1 : 0) + venueMethods.methods.length}
        />
      ) : (
      <ScrollView style={{ flex: 1, marginBottom: barSpace }} contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>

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
        {waOffer?.enabled && (
          <OfferCard
            applied={waOffer.applied}
            available={waOffer.available}
            busy={waOfferBusy}
            error={waOfferError}
            disabled={loading}
            onRemove={() => changeOffer(() => crewWaOffer.remove(offerSession))}
            onApply={() => changeOffer(() => crewWaOffer.apply(offerSession))}
            onCode={code => changeOffer(() => crewWaOffer.apply(offerSession, code))}
          />
        )}
        <EbillCard
          open={ebillShown}
          onToggle={() => setEbillOn(on => !on)}
          disabled={!!ebillBlocked || loading}
          subtitle={ebillLine}
          phone={ebillPhone}
          onPhone={setEbillPhone}
          phoneValid={ebillPhoneValid}
          editable={!loading}
        />

          <View style={{ marginTop: Spacing.xl }}>
            <Text style={s.optionsLabel}>How are they paying?</Text>
            <View style={s.optionGroup}>
              {intentMethod !== 'UPI_DIRECT' && optionRow({
                key: 'cash', icon: 'cash-outline', tint: PAYMENT_HUES.cash, title: 'Cash',
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === 'cash',
                disabled: loading || !paymentReady,
                onPress: handleCashTap,
              })}
              {optionRow({
                key: 'upi', icon: 'qr-code-outline', tint: UPI_TINT, title: 'UPI',
                sub: !isLoadingUpi && !partnerUpi.vpa ? 'No UPI ID — add one in restaurant settings' : undefined,
                disabled: loading || isLoadingUpi || isLoadingPaymentContext || !partnerUpi.vpa || !paymentReady,
                onPress: openUpiSheet,
              })}
              {!intentId && venueMethods.card_enabled && optionRow({
                key: 'card', icon: 'card-outline', tint: CARD_TINT, title: 'Card',
                sub: 'On the venue\'s card machine',
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === 'card',
                disabled: loading || !paymentReady,
                onPress: handleCardTap,
              })}
              {!intentId && venueMethods.methods.map(m => optionRow({
                key: `other-${m.id}`, icon: 'wallet-outline', tint: m.hex, title: m.name,
                busy: isVerifyingDue,
                selected: step === 'confirm' && pending?.tone === `other:${m.id}`,
                disabled: loading || !paymentReady,
                onPress: () => handleOtherTap(m.id, m.name),
              }))}
              {!intentId && optionRow({
                key: 'split', icon: 'git-compare-outline', tint: QuinckleColors.textSecondary, title: 'Split',
                sub: 'Two or more methods',
                onPress: openSplit,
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
      </ScrollView>
      )}

      {/* Bottom actions — only when there is something to press. */}
      <RisingBar
        open={revealed && !!intentId}
        onSpace={setBarSpace}
      >
      <View style={[s.bottom, { paddingBottom: insets.bottom + 16 }]}>
        {intentId && (
          <TouchableOpacity
            style={[s.btnGhost, { flex: 0 }, isRejecting && { opacity: 0.5 }]}
            onPress={handleCancelIntent}
            disabled={isRejecting || loading}
            activeOpacity={0.8}
          >
            {isRejecting
              ? <Spinner color={QuinckleColors.textPrimary} size="small" />
              : <Text style={s.btnGhostLabel}>Cancel Request</Text>}
          </TouchableOpacity>
        )}
      </View>
      </RisingBar>
      </View>

      {/* Cash, card, owner methods: what is being recorded, then swipe. */}
      <BottomSheet visible={confirmOpen} onClose={cancelPending} dismissible={!loading} closeButton footerTint={tintOf(sheetKey)}>
        {sheetPayment && (
          <View style={s.confirmSheet}>
            {sheetHead(methodName(sheetKey), sheetPayment.splits[0].amount)}
            {payBar({
              splits: sheetPayment.splits, dueOptions: sheetPayment.dueOptions, question: sheetPayment.question,
              ready: true, onCancel: cancelPending,
            }, { showQuestion: false, showCancel: false })}
          </View>
        )}
      </BottomSheet>

      {/* UPI: the same sheet, with the QR between the amount and the swipe. */}
      <BottomSheet visible={upiSheetOpen && !successInfo} onClose={closeUpiSheet} dismissible={!loading} closeButton footerTint={UPI_TINT} footerTintHeight={230}>
        <View style={s.confirmSheet}>
          {sheetHead('UPI', resolvedTotal)}
          <View style={s.upiSheet}>
            <Text style={s.confirmMsg}>Scan to pay</Text>
            {isLoadingUpi || !upiUri ? <QrSkeleton size={200} /> : (
              <>
                <View style={s.qrFrame}>
                  <QRCode value={upiUri} size={200} backgroundColor="#ffffff" color="#000000" />
                </View>
                {partnerUpi.vpa && <Text style={s.qrVpa}>{partnerUpi.vpa}</Text>}
              </>
            )}
          </View>
          {payBar(upiBar(), { showQuestion: false, showCancel: false })}
        </View>
      </BottomSheet>

      <SplitSheet
        visible={splitOpen && !successInfo}
        onClose={closeSplit}
        onConfirm={parts => void submit(parts.map(p => toSplit(p.key as MethodKey, p.amount)))}
        total={resolvedTotal}
        locationLabel={locationLabel}
        methods={splitMethods}
        upiUri={amount => (partnerUpi.vpa && amount > 0 ? buildUpiUri(partnerUpi.vpa, partnerUpi.merchantName ?? 'Merchant', amount) : '')}
        upiVpa={partnerUpi.vpa}
        cardRef={cardRef}
        onCardRef={setCardRef}
        busy={loading}
        ready={paymentReady}
      />

      <KhataSheet
        visible={mode === 'khata' && !successInfo}
        onClose={exitKhataMode}
        locationLabel={locationLabel}
        total={resolvedTotal}
        phone={khataPhone}
        onPhone={setKhataPhone}
        phoneValid={khataPhoneValid}
        name={khataName}
        onName={setKhataName}
        paid={khataPaidInput}
        onPaid={setKhataPaidInput}
        method={khataPaidMethod}
        onMethod={m => setKhataPaidMethod(m as MethodKey)}
        methods={splitMethods}
        busy={loading}
        ebillOn={ebillShown}
        footer={payBar(khataBar(), { showCancel: false })}
      />

      <NoteSheet
        visible={noteOpen && !successInfo}
        onClose={() => setNoteOpen(false)}
        note={note}
        locationLabel={locationLabel}
        onSave={saveNote}
      />

      <BillExplainSheet visible={billOpen && !successInfo} onClose={() => setBillOpen(false)} bill={explainedBill} />

      {successInfo && <PaymentSuccess info={successInfo} tint={successTint(successInfo.splits)} onDone={returnToPreviousScreen} />}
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
  optionRowDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.border },
  optionRowSelected: { backgroundColor: QuinckleColors.surfaceElevated },
  optionTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '600' },
  optionSub: { color: QuinckleColors.textTertiary, fontSize: 12, marginTop: 2 },
  upiSheet: { alignItems: 'center', gap: 10, marginBottom: Spacing.xl },
  confirmSheet: { paddingHorizontal: Spacing.xl },
  // As tall as the sheet's ✕ and clear of it on both sides, so it sits level.
  confirmWho: { alignItems: 'center', justifyContent: 'center', minHeight: 36, paddingHorizontal: 40 },
  confirmAmount: { textAlign: 'center', marginBottom: Spacing.lg },
  upiAmount: { color: QuinckleColors.textPrimary, fontSize: 34, fontWeight: '700', letterSpacing: -1, marginTop: 4 },
  phoneText: { color: QuinckleColors.textTertiary, fontSize: 14 },


  // Scroll
  scroll: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md, paddingBottom: Spacing.xxxl },

  // QR
  qrFrame: { padding: 16, backgroundColor: '#fff', borderRadius: Radius.md },
  qrVpa: { color: QuinckleColors.textTertiary, fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },


  // Split
  contextWarning: { color: QuinckleColors.warning, fontSize: 12, fontWeight: '500', marginTop: 10 },

  // Bottom
  body: { flex: 1, overflow: 'hidden' },
  bottom: {
    backgroundColor: QuinckleColors.background,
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
});
