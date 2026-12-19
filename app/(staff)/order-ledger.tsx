import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  FlatList,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  TextInput,
  Animated,
  Easing,
  Dimensions,
  Pressable,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useSkeletonFade } from '@/components/ui/skeletonWave';
import { PressScale } from '@/components/ui/PressScale';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import Svg, { Circle, G } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { crewSessions, type LedgerSession, type LedgerSummary, type LedgerRange } from '../../services/api';
import { QuinckleColors, Radius, Spacing, Typography } from '../../constants/Colors';
import { BottomSheet } from '../../components/ui/BottomSheet';
import { RangeCalendar } from '../../components/ui/RangeCalendar';
import { orderLabel, shortOrderRef } from '@/services/orderRef';

// Order ledger, "made for staff" (picked 18 Dec 2026): a slim takings card with
// the UPI / Cash / Card / Not paid split, quick status buttons, then Partner's
// order rows (Partner DESIGN_THEME §4.10) and filter sheet (§4.11).

// ── Payment colours: the same wheel hues as Partner (PAYMENT_HUES) ────────────
const HUE = {
  upi: '#F35D3B',
  cash: '#14B8A6',
  gateway: '#3B82F6',
  card: '#8B5CF6',
  notPaid: 'rgba(255,255,255,0.22)',
} as const;

/** '#RRGGBB' → rgba at the given alpha, for pill tints. */
function tint(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// ── Filter options ────────────────────────────────────────────────────────────
const RANGES: { key: LedgerRange; label: string }[] = [
  { key: 'today',     label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week',      label: 'This week' },
  { key: 'month',     label: 'This month' },
];
const STATUS_FILTERS = [
  { key: 'all',          label: 'All' },
  { key: 'unpaid',       label: 'Not paid' },
  { key: 'paid',         label: 'Paid' },
  { key: 'open',         label: 'Open' },
  { key: 'cash_pending', label: 'Payment pending' },
  { key: 'cancelled',    label: 'Cancelled' },
  { key: 'closed',       label: 'Closed' },
];
/** The quick buttons above the list. */
const QUICK_STATUS = ['all', 'unpaid', 'paid', 'cancelled'] as const;

const METHOD_FILTERS = [
  { key: 'all',             label: 'All' },
  { key: 'upi_direct',      label: 'UPI' },
  { key: 'cash',            label: 'Cash' },
  { key: 'card',            label: 'Card' },
  { key: 'payment_gateway', label: 'Gateway' },
];
const METHOD_HUE: Record<string, string | undefined> = {
  upi_direct: HUE.upi, cash: HUE.cash, card: HUE.card, payment_gateway: HUE.gateway,
};

type MciIcon = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
type ChannelFilter = 'all' | 'DINE_IN' | 'TAKEAWAY';
const CHANNEL_FILTERS: { key: ChannelFilter; label: string; icon?: MciIcon }[] = [
  { key: 'all',      label: 'All' },
  { key: 'DINE_IN',  label: 'Dine-in',  icon: 'table-furniture' },
  { key: 'TAKEAWAY', label: 'Takeaway', icon: 'shopping-outline' },
];

const LIMIT = 20;

// ── Small formatters ──────────────────────────────────────────────────────────
function toDayStr(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function fmtDayShort(d: Date): string {
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
function customRangeLabel(from: Date, to: Date): string {
  return from.getTime() === to.getTime() ? fmtDayShort(from) : `${fmtDayShort(from)} – ${fmtDayShort(to)}`;
}
function fmtMoney(n: number): string {
  return `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
}
/** "7:42 PM" */
function fmtStart(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

type Method = 'UPI_DIRECT' | 'CASH' | 'CARD' | 'PAYMENT_GATEWAY' | 'OTHER';
function normalizeMethod(raw: unknown): Method | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return null;
  if (s.includes('CASH')) return 'CASH';
  if (s.includes('UPI')) return 'UPI_DIRECT';
  // Card = the venue's own machine, entered by staff — not our gateway.
  if (s.includes('CARD')) return 'CARD';
  if (s.includes('OTHER')) return 'OTHER';
  if (s.includes('ONLINE') || s.includes('PG') || s.includes('RAZORPAY') || s.includes('GATEWAY')) return 'PAYMENT_GATEWAY';
  return null;
}
const METHOD_PILL: Record<Method, { label: string; color: string }> = {
  UPI_DIRECT:      { label: 'UPI',     color: HUE.upi },
  CASH:            { label: 'Cash',    color: HUE.cash },
  CARD:            { label: 'Card',    color: HUE.card },
  PAYMENT_GATEWAY: { label: 'Gateway', color: HUE.gateway },
  OTHER:           { label: 'Other',   color: QuinckleColors.textSecondary },
};

function sessionMethods(s: LedgerSession): Method[] {
  const top = (s.paymentMethodsUsed ?? []).map(normalizeMethod).filter((m): m is Method => Boolean(m));
  if (top.length > 0) return [...new Set(top)];
  const fromPayment = normalizeMethod(s.payment?.method);
  if (fromPayment) return [fromPayment];
  const fromOrders = (s.orders ?? []).flatMap((o) => {
    const methods = o.paymentSummary?.methods ?? [];
    if (methods.length > 0) return methods.map(normalizeMethod).filter((m): m is Method => Boolean(m));
    const inferred = normalizeMethod(o.paymentStatus);
    return inferred ? [inferred] : [];
  });
  return [...new Set(fromOrders)];
}

// ── Takings card ──────────────────────────────────────────────────────────────
type Part = { key: string; label: string; amount: number; color: string };

/**
 * Collected money by method, then what is still owed. Zero parts are left out.
 * The ledger summary only counts collected money, so `notPaid` comes from the
 * period's unpaid bills (see sumNotPaid).
 */
function takingsParts(summary: LedgerSummary, notPaid: number): Part[] {
  const b = summary.paymentBreakdown;
  const collected: Part[] = b ? [
    { key: 'upi', label: 'UPI', amount: b.upiDirect, color: HUE.upi },
    { key: 'cash', label: 'Cash', amount: b.cash, color: HUE.cash },
    { key: 'card', label: 'Card', amount: b.card ?? 0, color: HUE.card },
    ...(b.others ?? []).map((o) => ({ key: `o:${o.id}`, label: o.name, amount: o.amount, color: o.hex })),
    { key: 'gateway', label: 'Gateway', amount: b.gateway, color: HUE.gateway },
  ] : [];
  return [
    ...collected.filter((p) => p.amount > 0),
    ...(notPaid > 0 ? [{ key: 'notPaid', label: 'Not paid', amount: notPaid, color: HUE.notPaid }] : []),
  ];
}

/** What is still owed on open and payment-pending bills: bill total less anything already paid. */
function sumNotPaid(list: LedgerSession[]): number {
  return Math.round(list.reduce((sum, s) => {
    const owed = Number(s.billTotal || s.foodSubtotal || 0) - Number(s.grandTotal || 0);
    return sum + Math.max(0, owed);
  }, 0));
}

function TakingsCard({ summary, notPaid, loading, onPress }: {
  summary: LedgerSummary | null; notPaid: number; loading: boolean; onPress(): void;
}) {
  if (!summary) {
    return (
      <View style={styles.takings}>
        {loading ? (
          <>
            <Text style={styles.takingsCaption}>Takings</Text>
            <TakingsBones />
          </>
        ) : (
          <Text style={styles.takingsEmpty}>Takings show up here once orders load.</Text>
        )}
      </View>
    );
  }
  const parts = takingsParts(summary, notPaid);
  const barTotal = parts.reduce((s, p) => s + p.amount, 0);
  const orders = summary.totalSessions;
  return (
    <PressScale scaleTo={0.985}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${fmtMoney(barTotal)} from ${orders} orders. ${parts.map((p) => `${p.label} ${fmtMoney(p.amount)}`).join(', ')}`}
      style={[styles.takings]}
    >
      <Text style={styles.takingsCaption}>Takings</Text>
      <View style={styles.takingsTop}>
        <Text style={styles.takingsAmount} numberOfLines={1} adjustsFontSizeToFit>{fmtMoney(barTotal)}</Text>
        <View style={styles.takingsOrders}>
          <Text style={styles.takingsOrdersText}>{orders} order{orders === 1 ? '' : 's'}</Text>
          <Ionicons name="chevron-forward" size={15} color={QuinckleColors.textTertiary} />
        </View>
      </View>
      {barTotal === 0 && <Text style={styles.takingsEmpty}>No bills in this period yet.</Text>}
    </PressScale>
  );
}

// ── Takings chart (breakdown sheet) ──────────────────────────────────────────
type IonIcon = React.ComponentProps<typeof Ionicons>['name'];
function partIcon(key: string): IonIcon {
  if (key === 'upi') return 'qr-code-outline';
  if (key === 'cash') return 'cash-outline';
  if (key === 'card') return 'card-outline';
  if (key === 'gateway') return 'globe-outline';
  if (key === 'notPaid') return 'time-outline';
  return 'wallet-outline';
}

const DONUT = 188;
const RING = 10;
const GAP = 3;
/** One ring, a segment per part in its colour with small gaps; the total in
 *  the middle. Exact figures sit in the rows under it. */
function TakingsDonut({ parts, total, orders }: { parts: Part[]; total: number; orders: number }) {
  const r = (DONUT - RING) / 2;
  const c = 2 * Math.PI * r;
  const gap = parts.length > 1 ? GAP : 0;
  let start = 0;
  return (
    <View style={styles.donutWrap}>
      <View style={{ width: DONUT, height: DONUT }}>
        <Svg width={DONUT} height={DONUT}>
          {/* Start at 12 o'clock */}
          <G rotation={-90} origin={`${DONUT / 2}, ${DONUT / 2}`}>
          <Circle cx={DONUT / 2} cy={DONUT / 2} r={r} stroke={QuinckleColors.surface} strokeWidth={RING} fill="none" />
          {total > 0 && parts.map((p) => {
            const len = (p.amount / total) * c;
            const seg = Math.max(1, len - gap);
            const el = (
              <Circle key={p.key} cx={DONUT / 2} cy={DONUT / 2} r={r} fill="none"
                stroke={p.color} strokeWidth={RING}
                strokeDasharray={`${seg} ${c - seg}`} strokeDashoffset={-start} />
            );
            start += len;
            return el;
          })}
          </G>
        </Svg>
        <View style={styles.donutMiddle} pointerEvents="none">
          <Text style={styles.donutAmount} numberOfLines={1} adjustsFontSizeToFit>{fmtMoney(total)}</Text>
          <Text style={styles.donutSub}>{orders} order{orders === 1 ? '' : 's'}</Text>
        </View>
      </View>
    </View>
  );
}

// ── Order row (Partner §4.10) ─────────────────────────────────────────────────
const CHANNEL_ICON: Record<string, MciIcon> = {
  DINE_IN: 'table-furniture',
  TAKEAWAY: 'shopping-outline',
  DELIVERY: 'motorbike',
};

function Pill({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <Text style={[styles.pillText, { color }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const SessionRow = React.memo(function SessionRow({ session, onPress }: { session: LedgerSession; onPress(s: LedgerSession): void }) {
  const view = session.statusView ?? session.status;
  const channel = String(session.channel ?? 'DINE_IN').toUpperCase();
  const isOpen = view === 'OPEN';
  const isCancelled = view === 'CANCELLED';
  const methods = sessionMethods(session);
  const totalItems = (session.orders ?? []).reduce((sum, o) => sum + (o.items ?? []).reduce((s2, i) => s2 + (i.qty ?? 0), 0), 0);
  // A fully-voided session has ₹0 payable — strike through the original.
  const amount = isCancelled
    ? (session.cancelledValue ?? 0)
    : (session.grandTotal || session.billTotal || session.foodSubtotal || 0);

  const name = channel === 'TAKEAWAY' ? (session.pickupToken ?? 'Takeaway')
    : channel === 'DELIVERY' ? (session.pickupToken ?? 'Delivery')
    : session.tableNumber != null ? `Table ${session.tableNumber}` : 'Walk-in';
  const ref = session.invoiceNumber || shortOrderRef(session.sessionRef);
  const meta = [ref, totalItems > 0 ? `${totalItems} item${totalItems === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');

  const muted = { color: QuinckleColors.textSecondary, bg: QuinckleColors.surfaceElevated };
  const pills: { key: string; label: string; color: string; bg: string }[] =
    isCancelled ? [{ key: 'x', label: 'Cancelled', color: QuinckleColors.danger, bg: QuinckleColors.dangerSoft }]
    : view === 'CASH_PENDING' ? [{ key: 'cp', label: 'Payment pending', color: QuinckleColors.warning, bg: QuinckleColors.warningSoft }]
    : isOpen ? [{ key: 'o', label: 'Open', ...muted }]
    : methods.length > 0 ? (() => {
        // One method chip; a split bill adds a muted "+2" for the rest.
        const m = methods[0];
        // An owner-made method shows its own name and colour.
        const own = m === 'OTHER' ? session.otherMethods?.[0] : undefined;
        const color = own?.hex ?? METHOD_PILL[m].color;
        const first = { key: m, label: own?.name ?? METHOD_PILL[m].label, color, bg: tint(color, 0.16) };
        return methods.length > 1
          ? [first, { key: 'more', label: `+${methods.length - 1}`, ...muted }]
          : [first];
      })()
    : [{ key: 'c', label: view === 'PAID' ? 'Paid' : 'Closed', ...muted }];

  return (
    <TouchableOpacity
      style={styles.row}
      onPress={() => onPress(session)}
      activeOpacity={0.6}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${ref ? `${ref}, ` : ''}${fmtMoney(amount)}, ${
        methods.length > 1 && !isCancelled && view !== 'CASH_PENDING' && !isOpen
          ? `paid by ${methods.map((m) => METHOD_PILL[m].label).join(' and ')}`
          : pills.map((p) => p.label).join(' and ')}`}
    >
      <View style={styles.channelIcon}>
        <MaterialCommunityIcons name={CHANNEL_ICON[channel] ?? 'table-furniture'} size={21} color={QuinckleColors.textPrimary} />
        {isOpen && channel === 'DINE_IN' && <View style={styles.liveDot} />}
      </View>
      <View style={styles.rowMid}>
        <View style={styles.rowTop}>
          <Text style={styles.rowName} numberOfLines={1}>{name}</Text>
          <Text style={styles.rowTime} numberOfLines={1}>{fmtStart(session.openedAt)}</Text>
        </View>
        {meta ? <Text style={styles.rowMeta} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{meta}</Text> : null}
      </View>
      <View style={styles.rowRight}>
        <Text style={[styles.rowAmount, isCancelled && styles.rowAmountVoid]}>
          {amount > 0 ? fmtMoney(amount) : '—'}
        </Text>
        <View style={styles.pills}>
          {pills.map((p) => <Pill key={p.key} label={p.label} color={p.color} bg={p.bg} />)}
        </View>
      </View>
    </TouchableOpacity>
  );
});


// ── Loading placeholders ──────────────────────────────────────────────────────
/** A skeleton bar laid over a line of invisible text in the real text style,
 *  so a loading row is exactly as tall and wide as a real one and nothing
 *  shifts when the orders arrive. Bars don't animate on their own: the whole
 *  row (or card) fades as one step of the shared wave, so the shimmer rolls
 *  down the list row by row as on the menu page. */
function Bone({ text, style, inset = 3, radius = 6, wrap }: {
  text: string; style: StyleProp<TextStyle>; inset?: number; radius?: number; wrap?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={wrap}>
      <Text style={[style, styles.boneText]} numberOfLines={1}>{text}</Text>
      <View style={[styles.boneBar, { top: inset, bottom: inset, borderRadius: radius }]} />
    </View>
  );
}

/** The takings card's amount and order count, fading as one wave step. */
function TakingsBones() {
  const opacity = useSkeletonFade();
  return (
    <Animated.View style={[styles.takingsTop, { opacity }]}>
      <Bone text="₹00,000" style={styles.takingsAmount} inset={7} radius={8} />
      <View style={styles.takingsOrders}>
        <Bone text="00 orders" style={styles.takingsOrdersText} />
        <Ionicons name="chevron-forward" size={15} color={QuinckleColors.textMuted} />
      </View>
    </Animated.View>
  );
}

const BONE_ROWS = [
  { name: 'Table 12', time: '9:07 PM', meta: 'INV/26-27/000174 · 9 items', amount: '₹2,825', pill: 'Cash' },
  { name: 'Table 4', time: '8:40 PM', meta: 'INV/26-27/000173 · 4 items', amount: '₹1,158', pill: 'UPI' },
  { name: 'TK-23', time: '8:12 PM', meta: 'TK-23 · 2 items', amount: '₹420', pill: 'Cash' },
  { name: 'Table 7', time: '7:55 PM', meta: 'INV/26-27/000171 · 6 items', amount: '₹1,906', pill: 'Card' },
  { name: 'Table 1', time: '7:30 PM', meta: 'INV/26-27/000170 · 3 items', amount: '₹703', pill: 'UPI' },
  { name: 'Table 9', time: '7:02 PM', meta: 'INV/26-27/000169 · 5 items', amount: '₹1,218', pill: 'Cash' },
  { name: 'TK-22', time: '6:48 PM', meta: 'TK-22 · 1 item', amount: '₹250', pill: 'UPI' },
  { name: 'Table 3', time: '6:20 PM', meta: 'INV/26-27/000168 · 7 items', amount: '₹2,104', pill: 'Cash' },
];

/** An order row's exact shape (SessionRow), in skeleton. */
function RowBone({ name, time, meta, amount, pill }: typeof BONE_ROWS[number]) {
  const opacity = useSkeletonFade();
  return (
    <Animated.View style={[styles.row, { opacity }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.channelIcon, styles.boneFill]} />
      <View style={styles.rowMid}>
        <View style={styles.rowTop}>
          <Bone text={name} style={styles.rowName} />
          <Bone text={time} style={styles.rowTime} />
        </View>
        <Bone text={meta} style={styles.rowMeta} wrap={styles.boneLeft} />
      </View>
      <View style={styles.rowRight}>
        <Bone text={amount} style={styles.rowAmount} />
        <View style={styles.pills}>
          <Bone text={pill} style={styles.pillText} inset={0} radius={Radius.pill} wrap={styles.pill} />
        </View>
      </View>
    </Animated.View>
  );
}

// ── Filter sheet (Partner §4.11: settings rows, pills, custom-dates page) ─────
type FilterCategory = 'period' | 'type' | 'status' | 'payment';
/** The sheet spans the screen, so one page = the window width. */
const PAGE_W = Dimensions.get('window').width;

function FilterChip({ label, active, hue, icon, onPress }: {
  label: string; active: boolean; hue?: string; icon?: MciIcon | 'calendar'; onPress(): void;
}) {
  const fg = active ? (hue ?? QuinckleColors.background) : QuinckleColors.textSecondary;
  return (
    <PressScale scaleTo={0.96}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[fmStyles.chip,
        active && (hue ? { backgroundColor: tint(hue, 0.16), borderColor: tint(hue, 0.5) } : fmStyles.chipOn)]}
    >
      {hue ? <View style={[fmStyles.chipDot, { backgroundColor: hue }]} /> : null}
      {icon === 'calendar'
        ? <Ionicons name="calendar-outline" size={15} color={fg} />
        : icon ? <MaterialCommunityIcons name={icon} size={16} color={fg} /> : null}
      <Text style={[fmStyles.chipText, { color: fg }]} numberOfLines={1}>{label}</Text>
    </PressScale>
  );
}

/** Height-animated drawer; content is measured off-flow so it opens to its natural height. */
function Drawer({ open, children }: { open: boolean; children: React.ReactNode }) {
  const [h, setH] = useState(0);
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: open ? h : 0, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [open, h, anim]);
  return (
    <Animated.View style={[fmStyles.drawer, { height: anim }]}>
      <View style={fmStyles.drawerInner} onLayout={(e) => setH(e.nativeEvent.layout.height)}>
        {children}
      </View>
    </Animated.View>
  );
}

function FilterRow({ icon, label, value, valueColor, set, open, onPress }: {
  icon: React.ReactNode; label: string; value: string; valueColor?: string;
  set: boolean; open: boolean; onPress(): void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${label}: ${value}`}
      style={({ pressed }) => [fmStyles.row, (open || pressed) && fmStyles.rowOpen]}
    >
      <View style={fmStyles.rowIcon}>{icon}</View>
      <Text style={fmStyles.rowLabel}>{label}</Text>
      <Text style={[fmStyles.rowValue, set && fmStyles.rowValueSet, valueColor ? { color: valueColor } : null]} numberOfLines={1}>
        {value}
      </Text>
      <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={16} color={QuinckleColors.textMuted} />
    </Pressable>
  );
}

function FiltersSheet({
  visible, onClose, onApply, range, statusFilter, methodFilter, channelFilter,
  customActive, customFrom, customTo,
  onPickRange, onPickStatus, onPickMethod, onPickChannel, onActivateCustom, onCustomChange,
  onReset, activeFilterCount,
}: {
  visible: boolean; onClose(): void;
  range: LedgerRange; statusFilter: string; methodFilter: string; channelFilter: ChannelFilter;
  customActive: boolean; customFrom: Date | null; customTo: Date | null;
  onPickRange(v: LedgerRange): void; onPickStatus(v: string): void; onPickMethod(v: string): void;
  onPickChannel(v: ChannelFilter): void;
  onActivateCustom(): void; onCustomChange(f: Date | null, t: Date | null): void;
  onReset(): void; activeFilterCount: number; onApply(): void;
}) {
  const [open, setOpen] = useState<FilterCategory | null>(null);
  // Custom dates get their own page inside the sheet, sliding in from the right.
  const [picking, setPicking] = useState(false);
  const slide = useRef(new Animated.Value(0)).current;
  const clipH = useRef(new Animated.Value(0)).current;
  const rowsH = useRef(0);
  const calH = useRef(0);
  const [locked, setLocked] = useState(false);

  const goTo = (toCalendar: boolean) => {
    const from = toCalendar ? rowsH.current : calH.current;
    const to = toCalendar ? calH.current : rowsH.current;
    clipH.setValue(from);
    setLocked(true);
    setPicking(toCalendar);
    Animated.parallel([
      Animated.timing(slide, { toValue: toCalendar ? 1 : 0, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(clipH, { toValue: to, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
    ]).start(({ finished }) => { if (finished && !toCalendar) setLocked(false); });
  };

  useEffect(() => {
    if (!visible) return;
    setOpen(null); setPicking(false); setLocked(false);
    slide.setValue(0);
  }, [visible, slide]);

  const startCustom = () => { onActivateCustom(); goTo(true); };
  // Leaving without dates falls back to the preset that was selected before.
  const leavePicker = () => {
    if (!(customFrom && customTo)) onPickRange(range);
    goTo(false);
  };
  const onCalLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (Math.abs(h - calH.current) < 0.5) return;
    calH.current = h;
    if (picking) Animated.timing(clipH, { toValue: h, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  };

  const rowsX = slide.interpolate({ inputRange: [0, 1], outputRange: [0, -PAGE_W] });
  const calX = slide.interpolate({ inputRange: [0, 1], outputRange: [PAGE_W, 0] });
  const rowsOpacity = slide.interpolate({ inputRange: [0, 0.6], outputRange: [1, 0], extrapolate: 'clamp' });
  const calOpacity = slide.interpolate({ inputRange: [0.4, 1], outputRange: [0, 1], extrapolate: 'clamp' });

  const toggle = (c: FilterCategory) => setOpen((o) => (o === c ? null : c));

  const periodValue = customActive
    ? (customFrom && customTo ? customRangeLabel(customFrom, customTo) : 'Pick dates')
    : RANGES.find((r) => r.key === range)?.label ?? 'Today';
  const typeValue = CHANNEL_FILTERS.find((c) => c.key === channelFilter)?.label ?? 'All';
  const statusValue = STATUS_FILTERS.find((f) => f.key === statusFilter)?.label ?? 'All';
  const methodValue = METHOD_FILTERS.find((m) => m.key === methodFilter)?.label ?? 'All';
  const iconColor = QuinckleColors.textPrimary;

  return (
    <BottomSheet visible={visible} onClose={onClose} maxHeightRatio={0.94}>
      <Animated.View style={[fmStyles.pagerClip, locked && { height: clipH }]}>
        <Animated.View
          style={{ opacity: rowsOpacity, transform: [{ translateX: rowsX }] }}
          onLayout={(e) => { rowsH.current = e.nativeEvent.layout.height; }}
          pointerEvents={picking ? 'none' : 'auto'}
        >
          <View style={fmStyles.sheetTitleRow}>
            <Text style={fmStyles.sheetTitle}>Filters</Text>
          </View>
          <View style={fmStyles.group}>
            <FilterRow
              icon={<Ionicons name="calendar-outline" size={20} color={iconColor} />}
              label="Period" value={periodValue}
              set={customActive || range !== 'today'} open={open === 'period'} onPress={() => toggle('period')}
            />
            <Drawer open={open === 'period'}>
              <View style={fmStyles.chips}>
                {RANGES.map((r) => (
                  <FilterChip key={r.key} label={r.label} active={!customActive && range === r.key} onPress={() => onPickRange(r.key)} />
                ))}
                <FilterChip
                  label={customActive && customFrom && customTo ? customRangeLabel(customFrom, customTo) : 'Custom'}
                  icon="calendar" active={customActive} onPress={startCustom}
                />
              </View>
            </Drawer>

            <View style={fmStyles.sep} />
            <FilterRow
              icon={<MaterialCommunityIcons name={channelFilter === 'TAKEAWAY' ? 'shopping-outline' : 'table-furniture'} size={20} color={iconColor} />}
              label="Order type" value={typeValue}
              set={channelFilter !== 'all'} open={open === 'type'} onPress={() => toggle('type')}
            />
            <Drawer open={open === 'type'}>
              <View style={fmStyles.chips}>
                {CHANNEL_FILTERS.map((c) => (
                  <FilterChip key={c.key} label={c.label} icon={c.icon} active={channelFilter === c.key} onPress={() => onPickChannel(c.key)} />
                ))}
              </View>
            </Drawer>

            <View style={fmStyles.sep} />
            <FilterRow
              icon={<Ionicons name="checkmark-circle-outline" size={20} color={iconColor} />}
              label="Status" value={statusValue}
              set={statusFilter !== 'all'} open={open === 'status'} onPress={() => toggle('status')}
            />
            <Drawer open={open === 'status'}>
              <View style={fmStyles.chips}>
                {STATUS_FILTERS.map((f) => (
                  <FilterChip key={f.key} label={f.label} active={statusFilter === f.key} onPress={() => onPickStatus(f.key)} />
                ))}
              </View>
            </Drawer>

            <View style={fmStyles.sep} />
            <FilterRow
              icon={<Ionicons name="wallet-outline" size={20} color={iconColor} />}
              label="Payment" value={methodValue} valueColor={METHOD_HUE[methodFilter]}
              set={methodFilter !== 'all'} open={open === 'payment'} onPress={() => toggle('payment')}
            />
            <Drawer open={open === 'payment'}>
              <View style={fmStyles.chips}>
                {METHOD_FILTERS.map((m) => (
                  <FilterChip key={m.key} label={m.label} hue={METHOD_HUE[m.key]} active={methodFilter === m.key} onPress={() => onPickMethod(m.key)} />
                ))}
              </View>
            </Drawer>
          </View>

          <View style={fmStyles.footer}>
            <PressScale scaleTo={0.98}
              onPress={onReset}
              disabled={activeFilterCount === 0}
              accessibilityRole="button"
              style={[fmStyles.btnGhost, activeFilterCount === 0 && fmStyles.btnDisabled]}
            >
              <Text style={fmStyles.btnGhostText}>Reset</Text>
            </PressScale>
            <PressScale scaleTo={0.98}
              onPress={onApply}
              accessibilityRole="button"
              style={[fmStyles.btnSolid]}
            >
              <Text style={fmStyles.btnSolidText}>Apply</Text>
            </PressScale>
          </View>
        </Animated.View>

        <Animated.View
          style={[fmStyles.calPage, { opacity: calOpacity, transform: [{ translateX: calX }] }]}
          onLayout={onCalLayout}
          pointerEvents={picking ? 'auto' : 'none'}
        >
          <View style={fmStyles.pageHead}>
            <PressScale scaleTo={0.92}
              onPress={leavePicker}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Back to filters"
              style={[fmStyles.backBtn]}
            >
              <Ionicons name="chevron-back" size={20} color={QuinckleColors.textPrimary} />
            </PressScale>
            <Text style={fmStyles.pageTitle}>Custom range</Text>
            <Text style={[fmStyles.rowValue, customFrom && customTo ? fmStyles.rowValueSet : null]} numberOfLines={1}>
              {customFrom && customTo ? customRangeLabel(customFrom, customTo) : 'Tap a day'}
            </Text>
          </View>
          <View style={fmStyles.calendarCard}>
            <RangeCalendar from={customFrom} to={customTo} onChange={onCustomChange} />
          </View>
          <View style={fmStyles.footer}>
            <PressScale scaleTo={0.98}
              onPress={() => onCustomChange(null, null)}
              disabled={!customFrom}
              accessibilityRole="button"
              style={[fmStyles.btnGhost, !customFrom && fmStyles.btnDisabled]}
            >
              <Text style={fmStyles.btnGhostText}>Clear</Text>
            </PressScale>
            <PressScale scaleTo={0.98}
              onPress={() => goTo(false)}
              disabled={!(customFrom && customTo)}
              accessibilityRole="button"
              style={[fmStyles.btnSolid, !(customFrom && customTo) && fmStyles.btnDisabled]}
            >
              <Text style={fmStyles.btnSolidText}>Done</Text>
            </PressScale>
          </View>
        </Animated.View>
      </Animated.View>
    </BottomSheet>
  );
}

// ── Filter draft ──────────────────────────────────────────────────────────────
// Picks in the sheet are only a draft: nothing loads until Apply. Closing the
// sheet any other way throws the draft away.
type Filters = {
  range: LedgerRange; customActive: boolean; customFrom: Date | null; customTo: Date | null;
  status: string; method: string; channel: ChannelFilter;
};
const DEFAULT_FILTERS: Filters = {
  range: 'today', customActive: false, customFrom: null, customTo: null,
  status: 'all', method: 'all', channel: 'all',
};
function countFilters(f: Filters): number {
  const customComplete = f.customActive && f.customFrom != null && f.customTo != null;
  const dateSet = f.customActive ? customComplete : f.range !== 'today';
  return (dateSet ? 1 : 0) + (f.status !== 'all' ? 1 : 0) + (f.method !== 'all' ? 1 : 0) + (f.channel !== 'all' ? 1 : 0);
}

function FiltersModal({ visible, onClose, applied, onApply }: {
  visible: boolean; onClose(): void; applied: Filters; onApply(f: Filters): void;
}) {
  const [d, setD] = useState<Filters>(applied);
  // Each opening starts from what is applied now.
  useEffect(() => { if (visible) setD(applied); }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Partial<Filters>) => setD((prev) => ({ ...prev, ...patch }));
  const apply = () => {
    // A custom range with no dates picked falls back to the preset.
    const complete = d.customActive && d.customFrom != null && d.customTo != null;
    onApply(d.customActive && !complete ? { ...d, customActive: false } : d);
  };
  return (
    <FiltersSheet
      visible={visible}
      onClose={onClose}
      onApply={apply}
      range={d.range} statusFilter={d.status} methodFilter={d.method} channelFilter={d.channel}
      customActive={d.customActive} customFrom={d.customFrom} customTo={d.customTo}
      onPickRange={(v) => set({ range: v, customActive: false })}
      onPickStatus={(v) => set({ status: v })}
      onPickMethod={(v) => set({ method: v })}
      onPickChannel={(v) => set({ channel: v })}
      onActivateCustom={() => set({ customActive: true })}
      onCustomChange={(f, t) => set({ customFrom: f, customTo: t })}
      onReset={() => setD(DEFAULT_FILTERS)}
      activeFilterCount={countFilters(d)}
    />
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────
export default function OrderLedger() {
  const insets = useSafeAreaInsets();

  const [sessions, setSessions]       = useState<LedgerSession[]>([]);
  const [summary, setSummary]         = useState<LedgerSummary | null>(null);
  const [notPaid, setNotPaid]         = useState(0);
  const [pages, setPages]             = useState(1);
  const [page, setPage]               = useState(1);
  const [loading, setLoading]         = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing]   = useState(false);
  const [error, setError]             = useState<string | null>(null);

  const [range, setRange]             = useState<LedgerRange>('today');
  const [customActive, setCustomActive] = useState(false);
  const [customFrom, setCustomFrom]   = useState<Date | null>(null);
  const [customTo, setCustomTo]       = useState<Date | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch]           = useState('');
  const [filterOpen, setFilterOpen]   = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  // Debounce the search box into the applied search filter.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  // ── Loading ──
  // The card (period total, split, Not paid) and the list load separately, so
  // the list never waits for the card. A quick status button only reloads the
  // list; the card stays as it is because it always covers the whole period.

  // The period's query, without status. Its key decides when the card reloads
  // and when the per-status memory is thrown away.
  const base = useMemo(() => {
    const useCustom = customActive && customFrom != null && customTo != null;
    const channel = channelFilter as 'DINE_IN' | 'TAKEAWAY' | 'all';
    return search
      ? { sessionRef: search }
      : useCustom
        ? { from: toDayStr(customFrom!), to: toDayStr(customTo!), method: methodFilter, channel }
        : { range, method: methodFilter, channel };
  }, [search, customActive, customFrom, customTo, range, methodFilter, channelFilter]);
  const baseKey = JSON.stringify(base);

  // Lists already loaded for this period, by status, so going back is instant.
  type ListEntry = { sessions: LedgerSession[]; page: number; pages: number };
  const listMemo = useRef<{ key: string; byStatus: Map<string, ListEntry> }>({ key: '', byStatus: new Map() });
  const memoFor = (key: string) => {
    if (listMemo.current.key !== key) listMemo.current = { key, byStatus: new Map() };
    return listMemo.current.byStatus;
  };

  // Drop replies from an older filter that land after a newer one.
  const listReq = useRef(0);
  const cardReq = useRef(0);
  /** True while the list on screen belongs to the previous choice. */
  const [stale, setStale] = useState(false);

  const loadCard = useCallback(async () => {
    const id = ++cardReq.current;
    if (search) return;
    try {
      const [all, owed] = await Promise.all([
        crewSessions.getHistory({ ...base, page: 1, limit: 1 }),
        // Not paid isn't in the summary: add up the period's unpaid bills.
        (async () => {
          let sum = 0;
          for (let p = 1; p <= 10; p++) {
            const r = await crewSessions.getHistory({ ...base, status: 'unpaid', page: p, limit: 100 });
            sum += sumNotPaid(r.sessions);
            if (p >= r.pages) break;
          }
          return sum;
        })().catch(() => 0),
      ]);
      if (id !== cardReq.current) return;
      setSummary(all.summary);
      setNotPaid(owed);
    } catch {
      // The list shows the error; the card keeps what it had.
    }
  }, [baseKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadList = useCallback(
    async (pageToLoad: number, mode: 'replace' | 'append' | 'refresh') => {
      const id = ++listReq.current;
      const status = search ? 'all' : statusFilter;
      const memo = memoFor(baseKey);
      if (mode === 'replace') {
        const hit = memo.get(status);
        if (hit) {
          // Seen before: show it now, refresh it quietly behind.
          setSessions(hit.sessions); setPage(hit.page); setPages(hit.pages);
          setLoading(false); setStale(false); setError(null);
        } else {
          setLoading(true); setStale(true);
        }
      }
      if (mode === 'append') setLoadingMore(true);
      try {
        const res = await crewSessions.getHistory({
          ...base, status: search ? undefined : statusFilter, page: pageToLoad, limit: LIMIT,
        });
        if (id !== listReq.current) return;
        setError(null);
        setPages(res.pages);
        setPage(res.page);
        setSessions((prev) => {
          const next = mode === 'append' ? [...prev, ...res.sessions] : res.sessions;
          memo.set(status, { sessions: next, page: res.page, pages: res.pages });
          return next;
        });
      } catch (e: any) {
        if (id !== listReq.current) return;
        if (mode !== 'append') {
          setError(e?.message ?? "Couldn't load orders. Pull down to try again.");
          setSessions([]);
        }
      } finally {
        if (id === listReq.current) {
          setLoading(false);
          setLoadingMore(false);
          setRefreshing(false);
          setStale(false);
        }
      }
    },
    [baseKey, statusFilter], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // The card reloads only when the period's query changes.
  useEffect(() => { loadCard(); }, [loadCard]);
  // The list reloads when the query or the status changes.
  useEffect(() => { loadList(1, 'replace'); }, [loadList]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    memoFor('');  // forget every remembered list
    loadCard();
    loadList(1, 'refresh');
  }, [loadCard, loadList]);

  const onEndReached = useCallback(() => {
    if (!loadingMore && !loading && !stale && page < pages) loadList(page + 1, 'append');
  }, [loadingMore, loading, stale, page, pages, loadList]);

  // Old rows fade while the new choice loads, so a tap is answered at once.
  const listFade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.timing(listFade, {
      toValue: stale && sessions.length > 0 ? 0.35 : 1,
      duration: stale ? 120 : 180,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  }, [stale, sessions.length, listFade]);

  const openDetail = useCallback((s: LedgerSession) => {
    router.push({ pathname: '/(staff)/order-detail', params: { id: s.id, ref: orderLabel(s) ?? '' } });
  }, []);

  // A quick status button applies at once; it clears any ref search first.
  const clearSearch = () => { setSearchInput(''); setSearch(''); };
  const pickStatus = useCallback((k: string) => { clearSearch(); setStatusFilter(k); }, []);
  const appliedFilters: Filters = {
    range, customActive, customFrom, customTo, status: statusFilter, method: methodFilter, channel: channelFilter,
  };
  // The sheet's Apply: everything lands in one render, so one load.
  const applyFilters = useCallback((f: Filters) => {
    clearSearch();
    setRange(f.range); setCustomActive(f.customActive); setCustomFrom(f.customFrom); setCustomTo(f.customTo);
    setStatusFilter(f.status); setMethodFilter(f.method); setChannelFilter(f.channel);
    setFilterOpen(false);
  }, []);

  const customComplete = customActive && customFrom != null && customTo != null;
  const dateFilterActive = customActive ? customComplete : range !== 'today';
  const activeFilterCount =
    (dateFilterActive ? 1 : 0) + (statusFilter !== 'all' ? 1 : 0) + (methodFilter !== 'all' ? 1 : 0) + (channelFilter !== 'all' ? 1 : 0);
  // The filter button names the period; other filters show as a count.
  const periodLabel = customComplete
    ? customRangeLabel(customFrom!, customTo!)
    : RANGES.find((r) => r.key === range)?.label ?? 'Today';
  const otherFilterCount = activeFilterCount - (dateFilterActive ? 1 : 0);

  const breakdownParts = useMemo(() => (summary ? takingsParts(summary, notPaid) : []), [summary, notPaid]);
  const breakdownTotal = breakdownParts.reduce((s, p) => s + p.amount, 0);

  // ── Collapsing header ──
  // The search pill scrolls away with the list and fades; round search and
  // filter buttons fade into the top bar. Once the big total has passed under
  // the bar, a slim total stays pinned below it. All driven on the native
  // driver from one scroll value; the only state set while scrolling is a
  // boolean flipped when a threshold is crossed (for touch handling).
  const scrollY = useRef(new Animated.Value(0)).current;
  const listRef = useRef<FlatList<LedgerSession>>(null);
  const inputRef = useRef<TextInput>(null);
  const [card, setCard] = useState({ y: 80, h: 180 });
  const [collapsed, setCollapsed] = useState(false);
  const [pinned, setPinned] = useState(false);
  const collapsedRef = useRef(false);
  const pinnedRef = useRef(false);
  /** Where the whole takings card has gone under the bar. */
  const pinAt = card.y + card.h - 6;

  const onScroll = useMemo(() => Animated.event(
    [{ nativeEvent: { contentOffset: { y: scrollY } } }],
    {
      useNativeDriver: true,
      listener: (e: any) => {
        const y = e.nativeEvent.contentOffset.y;
        const c = y > 40;
        if (c !== collapsedRef.current) { collapsedRef.current = c; setCollapsed(c); }
        const pn = y > pinAt;
        if (pn !== pinnedRef.current) { pinnedRef.current = pn; setPinned(pn); }
      },
    },
  ), [scrollY, pinAt]);

  const searchOpacity = scrollY.interpolate({ inputRange: [0, 34], outputRange: [1, 0], extrapolate: 'clamp' });
  const searchScale = scrollY.interpolate({ inputRange: [0, 34], outputRange: [1, 0.96], extrapolate: 'clamp' });
  const iconsOpacity = scrollY.interpolate({ inputRange: [22, 54], outputRange: [0, 1], extrapolate: 'clamp' });
  const iconsShift = scrollY.interpolate({ inputRange: [22, 54], outputRange: [14, 0], extrapolate: 'clamp' });
  const iconsScale = scrollY.interpolate({ inputRange: [22, 54], outputRange: [0.85, 1], extrapolate: 'clamp' });
  const barLine = scrollY.interpolate({ inputRange: [0, 30], outputRange: [0, 1], extrapolate: 'clamp' });
  const pinOpacity = scrollY.interpolate({ inputRange: [pinAt - 14, pinAt], outputRange: [0, 1], extrapolate: 'clamp' });
  const pinShift = scrollY.interpolate({ inputRange: [pinAt - 14, pinAt], outputRange: [-8, 0], extrapolate: 'clamp' });

  const openSearch = () => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    setTimeout(() => inputRef.current?.focus(), 320);
  };

  const header = (
    <View>
      {/* Search pill with the filter button inside; scrolls away with the list */}
      <Animated.View style={[styles.search, { opacity: searchOpacity, transform: [{ scale: searchScale }] }]}>
        <Ionicons name="search" size={17} color={QuinckleColors.textTertiary} />
        <TextInput
          ref={inputRef}
          style={styles.searchInput}
          placeholder="Invoice no., DI-14 or TK-23"
          placeholderTextColor={QuinckleColors.textTertiary}
          value={searchInput}
          onChangeText={setSearchInput}
          autoCapitalize="characters"
          returnKeyType="search"
        />
        {searchInput.length > 0 && (
          <TouchableOpacity onPress={() => setSearchInput('')} hitSlop={8} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={17} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        )}
        <View style={styles.searchSep} />
        <PressScale scaleTo={0.96}
          onPress={() => setFilterOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Filters, ${periodLabel}${otherFilterCount > 0 ? `, ${otherFilterCount} more` : ''}`}
          hitSlop={6}
          style={[styles.filterBtn]}
        >
          <Ionicons name="filter" size={17} color={QuinckleColors.textPrimary} />
          <Text style={styles.filterText} numberOfLines={1}>{periodLabel}</Text>
          {otherFilterCount > 0 && (
            <View style={styles.filterBadge}>
              <Text style={styles.filterBadgeText}>{otherFilterCount}</Text>
            </View>
          )}
        </PressScale>
      </Animated.View>

      {!search && (
        <>
          <View style={styles.cardWrap} onLayout={(e) => { const l = e.nativeEvent.layout; setCard({ y: l.y, h: l.height }); }}>
            <TakingsCard summary={summary} notPaid={notPaid} loading={loading} onPress={() => setBreakdownOpen(true)} />
          </View>
          <View style={styles.quickRow}>
            {QUICK_STATUS.map((k) => {
              const active = statusFilter === k;
              return (
                <PressScale scaleTo={0.96}
                  key={k}
                  onPress={() => pickStatus(k)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[styles.quick, active && styles.quickOn]}
                >
                  <Text style={[styles.quickText, active && styles.quickTextOn]}>
                    {STATUS_FILTERS.find((f) => f.key === k)?.label}
                  </Text>
                </PressScale>
              );
            })}
          </View>
        </>
      )}
      {search ? <View style={{ height: Spacing.lg }} /> : null}
    </View>
  );

  const showLoader = loading && sessions.length === 0;

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.topArea}>
        <View style={styles.headerBar}>
          <PressScale scaleTo={0.92}
            style={[styles.backBtn]}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="chevron-back" size={22} color={QuinckleColors.textPrimary} />
          </PressScale>
          <Text style={styles.headerTitle}>Order ledger</Text>
          <Animated.View
            style={[styles.headerIcons, { opacity: iconsOpacity, transform: [{ translateX: iconsShift }, { scale: iconsScale }] }]}
            pointerEvents={collapsed ? 'auto' : 'none'}
          >
            <PressScale scaleTo={0.92}
              onPress={openSearch}
              accessibilityRole="button"
              accessibilityLabel="Search orders"
              style={[styles.backBtn]}
            >
              <Ionicons name="search" size={19} color={QuinckleColors.textPrimary} />
            </PressScale>
            <PressScale scaleTo={0.92}
              onPress={() => setFilterOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Filters, ${periodLabel}`}
              style={[styles.backBtn]}
            >
              <Ionicons name="filter" size={19} color={QuinckleColors.textPrimary} />
              {activeFilterCount > 0 && <View style={styles.iconDot} />}
            </PressScale>
          </Animated.View>
        </View>
        <Animated.View style={[styles.headerLine, { opacity: barLine }]} />

        {/* Pinned total, once the card's big amount has scrolled under the bar */}
        {summary && !search && (
          <Animated.View
            style={[styles.pinned, { opacity: pinOpacity, transform: [{ translateY: pinShift }] }]}
            pointerEvents={pinned ? 'auto' : 'none'}
          >
            <Pressable
              onPress={() => setBreakdownOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`${fmtMoney(breakdownTotal)}, ${periodLabel}, ${summary.totalSessions} orders`}
              style={styles.pinnedInner}
            >
              <View style={styles.pinnedTop}>
                <Text style={styles.pinnedAmount}>{fmtMoney(breakdownTotal)}</Text>
                <Text style={styles.pinnedMeta} numberOfLines={1}>
                  {periodLabel} · {summary.totalSessions} order{summary.totalSessions === 1 ? '' : 's'}
                </Text>
              </View>
            </Pressable>
          </Animated.View>
        )}
      </View>

      <Animated.FlatList
        ref={listRef}
        onScroll={onScroll}
        scrollEventThrottle={16}
        data={showLoader || error ? [] : sessions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + Spacing.huge }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={QuinckleColors.primary} />}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.4}
        ListHeaderComponent={header}
        renderItem={({ item, index }) => (
          <View style={[
            styles.listCard,
            index === 0 && styles.listCardFirst,
            index === sessions.length - 1 && styles.listCardLast,
          ]}>
            {index > 0 && <View style={styles.rowDivider} />}
            <Animated.View style={{ opacity: listFade }}>
              <SessionRow session={item} onPress={openDetail} />
            </Animated.View>
          </View>
        )}
        ListEmptyComponent={
          showLoader ? (
            <View>
              {BONE_ROWS.map((r, i) => (
                <View key={i} style={[styles.listCard, i === 0 && styles.listCardFirst, i === BONE_ROWS.length - 1 && styles.listCardLast]}>
                  {i > 0 && <View style={styles.rowDivider} />}
                  <RowBone {...r} />
                </View>
              ))}
            </View>
          ) : (
            <View style={styles.emptyState}>
              {error ? (
                <>
                  <Text style={styles.emptyText}>{error}</Text>
                  <TouchableOpacity onPress={() => { loadCard(); loadList(1, 'replace'); }} style={styles.retryBtn}>
                    <Text style={styles.retryText}>Try again</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <Text style={styles.emptyText}>
                  {search ? `No order matches “${search}”.` : 'No orders here. Orders show up as soon as they are placed.'}
                </Text>
              )}
            </View>
          )
        }
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footerLoad}>
              {BONE_ROWS.slice(0, 2).map((r, i) => (
                <View key={i} style={[styles.listCard, i === 0 && styles.listCardFirst, i === 1 && styles.listCardLast]}>
                  {i > 0 && <View style={styles.rowDivider} />}
                  <RowBone {...r} />
                </View>
              ))}
            </View>
          ) : null
        }
      />

      <FiltersModal
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        applied={appliedFilters}
        onApply={applyFilters}
      />

      {/* Takings breakdown, opened from the card */}
      {/* Fixed height whatever the number of methods; the rows scroll if they need more room */}
      <BottomSheet visible={breakdownOpen} onClose={() => setBreakdownOpen(false)} title={`Takings · ${periodLabel}`} maxHeightRatio={0.72} disableInternalScroll>
        <ScrollView style={styles.bdScroll} contentContainerStyle={styles.breakdown} showsVerticalScrollIndicator={false}>
          {summary && breakdownParts.length > 0 ? (
            <>
              <TakingsDonut parts={breakdownParts} total={breakdownTotal} orders={summary.totalSessions} />
              <View style={styles.bdGroup}>
                {breakdownParts.map((p, i) => {
                  const pct = breakdownTotal > 0 ? Math.round((p.amount / breakdownTotal) * 100) : 0;
                  const owed = p.key === 'notPaid';
                  return (
                    <View key={p.key}>
                      {i > 0 && <View style={styles.bdSep} />}
                      <View style={styles.bdRow}>
                        <View style={[styles.bdIcon, { backgroundColor: owed ? QuinckleColors.surface : tint(p.color, 0.18) }]}>
                          <Ionicons name={partIcon(p.key)} size={18} color={owed ? QuinckleColors.textTertiary : p.color} />
                        </View>
                        <View style={styles.bdMid}>
                          <Text style={styles.bdLabel} numberOfLines={1}>{p.label}</Text>
                          <Text style={styles.bdPct}>{pct}%</Text>
                        </View>
                        <Text style={[styles.bdAmount, owed && { color: QuinckleColors.textSecondary }]}>{fmtMoney(p.amount)}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          ) : (
            <Text style={styles.takingsEmpty}>No bills in this period yet.</Text>
          )}
        </ScrollView>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: QuinckleColors.background },

  // Top bar stays put; the list scrolls under it.
  topArea: { zIndex: 2, backgroundColor: QuinckleColors.background },
  headerBar: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm, paddingBottom: Spacing.md,
  },
  headerIcons: { marginLeft: 'auto', flexDirection: 'row', gap: Spacing.sm },
  iconDot: {
    position: 'absolute', top: 8, right: 8, width: 8, height: 8, borderRadius: 4,
    backgroundColor: QuinckleColors.primary,
    borderWidth: 1.5, borderColor: QuinckleColors.surfaceElevated,
  },
  headerLine: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border },
  pinned: {
    position: 'absolute', top: '100%', left: 0, right: 0,
    backgroundColor: QuinckleColors.background,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.border,
  },
  pinnedInner: { paddingHorizontal: Spacing.lg + 2, paddingTop: 10, paddingBottom: 12 },
  pinnedTop: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: Spacing.md },
  pinnedAmount: { fontSize: 22, fontWeight: '300', letterSpacing: -0.4, color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  pinnedMeta: { flexShrink: 1, fontSize: 13, fontWeight: '500', color: QuinckleColors.textSecondary },
  backBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: QuinckleColors.surfaceElevated,
    alignItems: 'center', justifyContent: 'center',
  },
  headerTitle: { ...Typography.title, color: QuinckleColors.textPrimary },

  search: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    height: 46, paddingLeft: 16, paddingRight: 6,
    borderRadius: Radius.pill,
    backgroundColor: QuinckleColors.surface,
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  searchInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 14.5, paddingVertical: 0 },
  searchSep: { width: StyleSheet.hairlineWidth, height: 22, backgroundColor: QuinckleColors.borderStrong },
  filterBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    height: 36, paddingHorizontal: 10, borderRadius: 18, maxWidth: 150,
  },
  filterText: { fontSize: 14, fontWeight: '600', color: QuinckleColors.textPrimary, flexShrink: 1 },
  filterBadge: {
    minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5,
    backgroundColor: QuinckleColors.textPrimary,
    alignItems: 'center', justifyContent: 'center',
  },
  filterBadgeText: { color: QuinckleColors.background, fontSize: 11, fontWeight: '700' },

  listContent: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.xs },
  cardWrap: { marginTop: Spacing.lg },

  // Takings card
  takings: {
    backgroundColor: QuinckleColors.surface,
    borderRadius: Radius.xl,
    borderWidth: 0.5, borderColor: QuinckleColors.border,
    paddingHorizontal: 18, paddingTop: 16, paddingBottom: 16,
  },
  takingsCaption: { ...Typography.caption, color: QuinckleColors.textSecondary, marginBottom: 2 },
  takingsTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.md },
  takingsAmount: {
    flexShrink: 1, fontSize: 34, fontWeight: '300', letterSpacing: -0.8,
    color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'],
  },
  takingsOrders: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  takingsOrdersText: { fontSize: 14, fontWeight: '500', color: QuinckleColors.textSecondary },
  takingsEmpty: { ...Typography.caption, color: QuinckleColors.textTertiary, marginTop: Spacing.sm },
  // The amount never truncates; a long method name gives way instead.

  // Quick status buttons
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.lg, marginBottom: Spacing.lg },
  quick: {
    height: 38, paddingHorizontal: 16, borderRadius: Radius.pill,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surface,
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  quickOn: { backgroundColor: QuinckleColors.textPrimary, borderColor: QuinckleColors.textPrimary },
  quickText: { fontSize: 14, fontWeight: '600', color: QuinckleColors.textSecondary },
  quickTextOn: { color: QuinckleColors.background },

  // Order list: rows sit in one card; each row draws its slice of the card's edge
  listCard: {
    backgroundColor: QuinckleColors.surface,
    borderLeftWidth: 0.5, borderRightWidth: 0.5, borderColor: QuinckleColors.border,
    overflow: 'hidden',
  },
  listCardFirst: { borderTopWidth: 0.5, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl },
  listCardLast: { borderBottomWidth: 0.5, borderBottomLeftRadius: Radius.xl, borderBottomRightRadius: Radius.xl },
  rowDivider: {
    height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border,
    // Inset after the icon, inside the card's side borders.
    marginLeft: 68,
  },
  row: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 14, paddingVertical: 13,
    gap: Spacing.md,
  },
  channelIcon: {
    width: 42, height: 42, borderRadius: 21,
    backgroundColor: QuinckleColors.surfaceElevated,
    alignItems: 'center', justifyContent: 'center',
  },
  liveDot: {
    position: 'absolute', right: -1, bottom: -1,
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: QuinckleColors.success,
    borderWidth: 2.5, borderColor: QuinckleColors.surface,
  },
  rowMid: { flex: 1, minWidth: 0 },
  rowTop: { flexDirection: 'row', alignItems: 'baseline', gap: 7 },
  rowName: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary, flexShrink: 0 },
  rowTime: { flexShrink: 1, fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textTertiary, fontVariant: ['tabular-nums'] },
  rowMeta: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textSecondary, marginTop: 3, fontVariant: ['tabular-nums'] },
  rowRight: { alignItems: 'flex-end' },
  rowAmount: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  rowAmountVoid: { color: QuinckleColors.textTertiary, textDecorationLine: 'line-through' },
  pills: { flexDirection: 'row', gap: 4, marginTop: 4 },
  pill: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: { fontSize: 11.5, fontWeight: '600' },

  emptyState: { alignItems: 'center', justifyContent: 'center', paddingTop: 40, gap: Spacing.md },
  emptyText: { color: QuinckleColors.textTertiary, fontSize: 13.5, textAlign: 'center', paddingHorizontal: Spacing.xl },
  retryBtn: {
    height: 40, paddingHorizontal: 18, borderRadius: Radius.pill,
    borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  retryText: { color: QuinckleColors.textPrimary, fontSize: 14, fontWeight: '600' },
  boneText: { color: 'transparent' },
  boneBar: { position: 'absolute', left: 0, right: 0, backgroundColor: QuinckleColors.skeleton },
  boneFill: { backgroundColor: QuinckleColors.skeleton },
  boneLeft: { alignSelf: 'flex-start' },
  footerLoad: { paddingTop: Spacing.sm },

  // Takings breakdown sheet
  breakdown: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs, paddingBottom: Spacing.md },
  donutWrap: { alignItems: 'center', paddingTop: Spacing.sm, paddingBottom: Spacing.xl },
  donutMiddle: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', paddingHorizontal: RING + 14 },
  donutAmount: { fontSize: 28, fontWeight: '300', letterSpacing: -0.8, color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  donutSub: { ...Typography.caption, color: QuinckleColors.textTertiary, marginTop: 2 },
  bdSep: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border, marginLeft: 64 },
  bdRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  bdIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  bdMid: { flex: 1 },
  bdLabel: { ...Typography.bodyStrong, color: QuinckleColors.textPrimary },
  bdPct: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textTertiary, marginTop: 1, fontVariant: ['tabular-nums'] },
  bdAmount: { textAlign: 'right', fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  bdScroll: { flex: 1 },
  bdGroup: { backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.lg, overflow: 'hidden' },
});

const fmStyles = StyleSheet.create({
  pagerClip: { overflow: 'hidden' },
  calPage: { position: 'absolute', top: 0, left: 0, width: PAGE_W },
  sheetTitleRow: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs, paddingBottom: Spacing.lg },
  sheetTitle: { ...Typography.subtitle, color: QuinckleColors.textPrimary },
  group: {
    marginHorizontal: Spacing.xl,
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: 14, paddingVertical: 14 },
  rowOpen: { backgroundColor: 'rgba(255,255,255,0.03)' },
  rowIcon: { width: 26, alignItems: 'center' },
  rowLabel: { flex: 1, ...Typography.body, color: QuinckleColors.textPrimary },
  rowValue: { maxWidth: 150, fontSize: 14, fontWeight: '500', color: QuinckleColors.textSecondary },
  rowValueSet: { color: QuinckleColors.textPrimary, fontWeight: '600' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border, marginLeft: 52 },

  drawer: { overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.03)' },
  drawerInner: { position: 'absolute', top: 0, left: 0, right: 0, paddingLeft: 52, paddingRight: 14, paddingBottom: 14, paddingTop: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  chip: {
    height: 36, paddingHorizontal: 14, borderRadius: Radius.pill,
    flexDirection: 'row', alignItems: 'center', gap: 7,
    backgroundColor: QuinckleColors.surface,
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  chipOn: { backgroundColor: QuinckleColors.textPrimary, borderColor: QuinckleColors.textPrimary },
  chipDot: { width: 7, height: 7, borderRadius: 3.5 },
  chipText: { fontSize: 13.5, fontWeight: '600' },
  pageHead: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingHorizontal: Spacing.lg, paddingTop: Spacing.xs, paddingBottom: Spacing.md,
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: QuinckleColors.surfaceElevated,
    alignItems: 'center', justifyContent: 'center',
  },
  pageTitle: { flex: 1, ...Typography.subtitle, color: QuinckleColors.textPrimary },
  calendarCard: {
    marginHorizontal: Spacing.xl,
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.lg,
    padding: Spacing.md,
  },

  footer: {
    flexDirection: 'row', gap: 10,
    marginTop: Spacing.xl, paddingTop: Spacing.lg, paddingHorizontal: Spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: QuinckleColors.border,
  },
  btnGhost: {
    width: 108, height: 50, borderRadius: Radius.md,
    borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  btnGhostText: { fontSize: 15, fontWeight: '600', color: QuinckleColors.textPrimary },
  btnSolid: {
    flex: 1, height: 50, borderRadius: Radius.md,
    backgroundColor: QuinckleColors.textPrimary,
    alignItems: 'center', justifyContent: 'center',
  },
  btnSolidText: { fontSize: 15, fontWeight: '600', color: QuinckleColors.background },
  btnDisabled: { opacity: 0.4 },
});
