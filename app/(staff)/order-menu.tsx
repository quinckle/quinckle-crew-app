/**
 * order-menu.tsx — Full-screen manual order screen for crew staff.
 *
 * Navigated to from [tableId].tsx via router.push.
 * Handles the complete flow: menu → cart → identity → payment.
 *
 * Features:
 *  - Category dropdown next to search bar (not a chips row)
 *  - Full-bleed photo tiles: name/price on a scrim over the item photo,
 *    veg/non-veg icon, real & discounted price, discount % badge
 *  - Collapsible per-item note input
 *  - KeyboardAvoidingView so search bar never hides behind keyboard
 *  - Modifier bottom sheet (BottomSheet component)
 *  - Identity modal → CollectionSheet for payment
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  KeyboardAvoidingView,
  LayoutAnimation,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  UIManager,
  View,
} from 'react-native';
import { LogoLoader } from '@/components/ui/LogoLoader';
import { Spinner } from '@/components/ui/Spinner';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResponsive } from '../../hooks/useResponsive';
import { useAuth } from '../../context/AuthContext';
import { QuinckleColors, Radius, Spacing, Typography } from '../../constants/Colors';
import { normalizeChannel, isOffPremise, channelLabel } from '../../constants/channel';
import {
  crewSessions, crewOrders, crewDiners, crewMemberships, restaurantApi, crewOffers, crewPayments,
  type CollectSplitMethod,
} from '../../services/api';
import type { MenuItem, ModifierGroup, CrewOffer, CrewOrderPreview, CrewPriorLine, HeldAdjustments } from '../../services/api';
import { freeItemSet, hasQtyTrigger, offerProgress, type EngineLine } from '../../services/offer-engine';

/** What the offer bar above the menu shows. `add` = an earned free item to put on the order. */
type OfferNudge = {
  unlocked: boolean; name: string; reward: string; remaining: number; progress: number;
  text?: string; add?: { itemId: string; qty: number };
};
import { BottomSheet } from '../../components/ui/BottomSheet';
import { CartReviewSheet, type CartLine } from '../../components/ui/CartReviewSheet';
import { Skeleton } from '../../components/ui/Skeleton';
import { readCache, writeCache, cacheKeys } from '../../services/dataCache';
import { areaForTable, takeawayAreaForDevice } from '../../services/tableAreas';
import { useTableSessionStart, waitForTableSession, retryTableSession, startTableSession } from '../../services/tableSessionStart';
import { useTakeawaySessionStart, waitForTakeawaySession, retryTakeawaySession, startTakeawaySession } from '../../services/takeawaySessionStart';
import { GuestSheet } from '../../components/ui/GuestSheet';
import { UpiPaymentSheet } from '../../components/ui/UpiPaymentSheet';
import { SplitPaymentSheet } from '../../components/ui/SplitPaymentSheet';
import { DuePaymentSheet, type DuePaymentDetails } from '../../components/ui/DuePaymentSheet';
import { getHandoverOnCollect, setHandoverOnCollect } from '../../services/takeawayHandover';
import { AdjustBillForm } from './adjust-bill';
import { PlacingOrderOverlay, type PlacingOrderJob } from '../../components/ui/PlacingOrderOverlay';
import { SheetTextInput } from '../../components/ui/SheetTextInput';

// Takeaway is paid at the counter, usually right as it is punched — so the
// method is picked on the bottom bar BEFORE placing and collected in the same
// tap. Pending = pay later (the old flow: the payment screen opens after).
const PAYMENT_METHODS: { key: 'PENDING' | 'CASH' | 'UPI' | 'CARD' | 'SPLIT' | 'DUE'; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'PENDING', label: 'Pay later', icon: 'ellipsis-horizontal-circle-outline' },
  { key: 'CASH', label: 'Cash', icon: 'cash-outline' },
  { key: 'UPI', label: 'UPI', icon: 'qr-code-outline' },
  { key: 'CARD', label: 'Card', icon: 'card-outline' },
  { key: 'SPLIT', label: 'Split', icon: 'git-compare-outline' },
  { key: 'DUE', label: 'Due', icon: 'time-outline' },
];

// Hand over bump geometry (see styles.bump*). The socket's centre sits on the
// bar's top edge, so BUMP_STRIP is half its height.
const BUMP_SOCKET = 52;
const BUMP_BTN = 40;
const BUMP_STRIP = BUMP_SOCKET / 2;
const BUMP_RIGHT = Spacing.xl - 4;

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Smooth reflow when the CRM card (visits/membership) appears below the guest
// name field, pushing the Place Order button down instead of it snapping.
const GUEST_CRM_LAYOUT_PRESET = {
  duration: 320,
  create: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity },
  update: { type: LayoutAnimation.Types.spring, springDamping: 0.8 },
  delete: { duration: 200, type: LayoutAnimation.Types.easeIn, property: LayoutAnimation.Properties.opacity },
};

// ── Veg / Non-veg icon (Indian standard) ─────────────────────────────────────

function VegIcon({ isVeg }: { isVeg: boolean }) {
  const color = isVeg ? '#22c55e' : '#dc2626';
  return (
    <View style={[vegStyles.outer, { borderColor: color }]}>
      <View style={[vegStyles.inner, { backgroundColor: color }]} />
    </View>
  );
}
const vegStyles = StyleSheet.create({
  outer: { width: 14, height: 14, borderWidth: 1.5, borderRadius: 2, alignItems: 'center', justifyContent: 'center' },
  inner: { width: 6, height: 6, borderRadius: 3 },
});

// ── Skeleton row ──────────────────────────────────────────────────────────────

// ── Menu item row ─────────────────────────────────────────────────────────────

// media.quinckle.com uploads have Sharp-generated R2 variants (same convention
// as the diner web themes): `<base>.webp-thumb.webp` is the 400px thumb —
// enough for a ~170dp tile at 2-3x DPR. Legacy uploads without variants fall
// back to the base URL via onError.
const menuThumbUrl = (url: string) =>
  url.includes('media.quinckle.com') && url.endsWith('.webp') ? `${url}-thumb.webp` : url;

// One tile for every width — phone gets two columns, wider screens more.
// The photo IS the card: it fills the tile and the name/price sit on a scrim
// over its bottom edge, so a grid of food reads as food and not as a grid of
// buttons. Tapping anywhere adds one (items with options open the options
// sheet, same as before); the - qty + control appears on the scrim once
// something is in the order. Items with no photo keep the same tile shape and
// fall back to a watermark glyph, so rows never go ragged.
// Memoized: every prop is a per-card slice and every callback is identity-
// stable in the parent, so a tap re-renders only the card that changed.
const MenuItemCard = React.memo(function MenuItemCard({
  item, qty, note, onAdd, onRemove, onEditNote,
}: {
  item: MenuItem;
  qty: number;
  note: string;
  onAdd: (item: MenuItem) => void;
  onRemove: (itemId: string) => void;
  onEditNote: (itemId: string) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const hasImage = !!item.imageUrl;
  const price = parseFloat(item.price);
  const origPrice = item.originalPrice ? parseFloat(item.originalPrice) : null;
  const discountPct = origPrice && origPrice > price
    ? Math.round(((origPrice - price) / origPrice) * 100) : 0;
  const hasMods = (item.modifierGroups?.length ?? 0) > 0;

  const add = () => {
    void Haptics.selectionAsync();
    onAdd(item);
  };

  return (
    <Pressable
      onPress={add}
      style={({ pressed }) => [cardStyles.card, qty > 0 && cardStyles.cardActive, pressed && cardStyles.cardPressed]}
      accessibilityRole="button"
      accessibilityLabel={`Add ${item.name}, ₹${price.toFixed(0)}${qty > 0 ? `, ${qty} in order` : ''}`}
    >
      {hasImage ? (
        <>
          <Image
            source={{ uri: imgFailed ? item.imageUrl! : menuThumbUrl(item.imageUrl!) }}
            style={cardStyles.img}
            contentFit="cover"
            cachePolicy="disk"
            transition={0}
            onError={() => setImgFailed(true)}
          />
          {/* Keeps the name legible over a bright photo without dimming the dish. */}
          <LinearGradient
            colors={['transparent', 'rgba(10,10,11,0.55)', 'rgba(10,10,11,0.94)']}
            locations={[0, 0.45, 1]}
            style={cardStyles.scrim}
            pointerEvents="none"
          />
        </>
      ) : (
        <View style={cardStyles.watermark} pointerEvents="none">
          <Ionicons name="fast-food-outline" size={34} color={QuinckleColors.textMuted} />
        </View>
      )}

      {discountPct > 0 && (
        <View style={cardStyles.discountBadge}>
          <Text style={cardStyles.discountText}>{discountPct}% OFF</Text>
        </View>
      )}
      {/* How many are in the order, readable from across the grid. */}
      {qty > 0 && (
        <View style={cardStyles.qtyBadge}>
          <Text style={cardStyles.qtyBadgeText}>{qty}</Text>
        </View>
      )}

      <View style={cardStyles.info}>
        <View style={cardStyles.nameRow}>
          <VegIcon isVeg={item.isVeg} />
          <Text style={cardStyles.name} numberOfLines={2}>{item.name}</Text>
        </View>
        <View style={cardStyles.priceRow}>
          <Text style={cardStyles.price}>₹{price.toFixed(0)}</Text>
          {origPrice && discountPct > 0 && (
            <Text style={cardStyles.originalPrice}>₹{origPrice.toFixed(0)}</Text>
          )}
          {hasMods && <Text style={cardStyles.optionsLabel}>+ options</Text>}
        </View>
        {!!note && <Text style={cardStyles.note} numberOfLines={1}>{note}</Text>}

        {/* Only once something is in the order — an empty tile stays all photo.
            The buttons take their own presses, so - never also adds. */}
        {qty > 0 && (
          <View style={cardStyles.controls}>
            <View style={cardStyles.qtyControl}>
              <TouchableOpacity onPress={() => onRemove(item.id)} style={cardStyles.qtyBtn} hitSlop={6} accessibilityLabel={`One less ${item.name}`}>
                <Ionicons name="remove" size={17} color={QuinckleColors.primary} />
              </TouchableOpacity>
              <Text style={cardStyles.qtyText}>{qty}</Text>
              <TouchableOpacity onPress={add} style={cardStyles.qtyBtn} hitSlop={6} accessibilityLabel={`One more ${item.name}`}>
                <Ionicons name="add" size={17} color={QuinckleColors.primary} />
              </TouchableOpacity>
            </View>
            <TouchableOpacity
              onPress={() => onEditNote(item.id)}
              style={[cardStyles.noteBtn, !!note && cardStyles.noteBtnOn]}
              hitSlop={4}
              accessibilityLabel={note ? `Edit note for ${item.name}` : `Add note for ${item.name}`}
            >
              <Ionicons name="create-outline" size={15} color={note ? QuinckleColors.primary : QuinckleColors.textSecondary} />
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Pressable>
  );
});

function CardSkeleton() {
  // Darker than the tile so the pulsing block reads against it.
  return (
    <View style={[cardStyles.card, { backgroundColor: QuinckleColors.surface }]}>
      <Skeleton radius={0} style={StyleSheet.absoluteFillObject} />
    </View>
  );
}

const cardStyles = StyleSheet.create({
  // Portrait tile: tall enough for the photo to carry the card, short enough
  // that two rows still fit on a phone screen.
  card: {
    flex: 1,
    aspectRatio: 0.82,
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  cardActive: { borderColor: QuinckleColors.primary, borderWidth: 2 },
  cardPressed: { opacity: 0.85 },
  img: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '62%' },
  watermark: { position: 'absolute', left: 0, right: 0, top: 0, height: '58%', alignItems: 'center', justifyContent: 'center' },
  discountBadge: {
    position: 'absolute', top: 7, left: 7,
    backgroundColor: QuinckleColors.success, borderRadius: Radius.pill,
    paddingHorizontal: 7, paddingVertical: 3,
  },
  discountText: { fontSize: 10, fontWeight: '700', color: '#0A0A0B' },
  qtyBadge: {
    position: 'absolute', top: 7, right: 7, minWidth: 26, height: 26, paddingHorizontal: 7,
    borderRadius: 13, backgroundColor: QuinckleColors.primary, alignItems: 'center', justifyContent: 'center',
  },
  qtyBadgeText: { color: '#fff', fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  info: { padding: Spacing.sm + 2, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 5 },
  name: { flex: 1, ...Typography.caption, color: '#FAFAFA', fontWeight: '600', lineHeight: 16 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5, flexWrap: 'wrap' },
  price: { fontSize: 15, fontWeight: '700', color: '#FAFAFA', letterSpacing: -0.3 },
  originalPrice: { fontSize: 11, color: 'rgba(255,255,255,0.55)', textDecorationLine: 'line-through' },
  optionsLabel: { fontSize: 10, fontWeight: '600', color: QuinckleColors.primaryLight },
  note: { fontSize: 11, color: 'rgba(255,255,255,0.6)', fontStyle: 'italic' },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  qtyControl: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: 'rgba(10,10,11,0.72)', borderRadius: Radius.md,
    borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder, height: 32, overflow: 'hidden',
  },
  qtyBtn: { width: 34, height: '100%', alignItems: 'center', justifyContent: 'center' },
  qtyText: { fontSize: 14, color: QuinckleColors.primary, fontWeight: '700', minWidth: 16, textAlign: 'center' },
  noteBtn: {
    width: 32, height: 32, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: QuinckleColors.borderStrong, backgroundColor: 'rgba(10,10,11,0.72)',
  },
  noteBtnOn: { borderColor: QuinckleColors.primarySoftBorder },
});

// ── Modifier bottom sheet ─────────────────────────────────────────────────────

function ModifierSheet({
  item, pending, onToggle, onConfirm, onCancel,
}: {
  item: MenuItem | null;
  pending: Record<string, string[]>;
  onToggle: (gId: string, oId: string, max: number) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <BottomSheet visible={!!item} onClose={onCancel} title={item?.name ?? ''} maxHeightRatio={0.75}>
      {item?.modifierGroups?.map((group: ModifierGroup) => (
        <View key={group.id} style={styles.modGroup}>
          <View style={styles.modGroupHeader}>
            <Text style={styles.modGroupName}>{group.name}</Text>
            <Text style={styles.modGroupHint}>
              {group.minSelections > 0 ? 'Required · ' : ''}
              {group.maxSelections === 1 ? 'Pick 1' : `Up to ${group.maxSelections}`}
            </Text>
          </View>
          {group.options.map(opt => {
            const selected = (pending[group.id] ?? []).includes(opt.id);
            const adj = parseFloat(opt.priceAdjustment ?? '0');
            return (
              <TouchableOpacity
                key={opt.id}
                style={[styles.modOption, selected && styles.modOptionActive]}
                onPress={() => onToggle(group.id, opt.id, group.maxSelections)}
                activeOpacity={0.75}
              >
                <View style={[styles.modCheck, selected && styles.modCheckActive,
                  group.maxSelections === 1 && { borderRadius: 9 }]}>
                  {selected && <Ionicons name="checkmark" size={11} color="#fff" />}
                </View>
                <Text style={styles.modOptionName}>{opt.name}</Text>
                {adj !== 0 && (
                  <Text style={[styles.modAdj, adj < 0 && { color: QuinckleColors.success }]}>
                    {adj > 0 ? '+' : ''}₹{Math.abs(adj).toFixed(0)}
                  </Text>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
      <TouchableOpacity style={styles.modConfirmBtn} onPress={onConfirm} activeOpacity={0.85}>
        <Text style={styles.modConfirmText}>Add to order</Text>
      </TouchableOpacity>
    </BottomSheet>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

// Left category rail width in the tablet-landscape two-pane layout.
const RAIL_WIDTH = 208;

/** The success card's line for the takeaway bill the server auto-printed. */
function autoInvoiceLine(
  r: { status: 'sent'; printer_name: string } | { status: 'failed'; reason: string } | undefined,
): { ok: boolean; text: string } | undefined {
  if (!r) return undefined;
  if (r.status === 'sent') return { ok: true, text: `Invoice printing at ${r.printer_name || 'the counter'}` };
  const why = r.reason === 'NO_BILL_PRINTER'
    ? 'no invoice printer is set up'
    : r.reason === 'PRINTER_NO_HOST'
      ? 'the invoice printer is not connected to any device'
      : 'it could not be sent';
  return { ok: false, text: `Invoice not printed — ${why}. Print it from the takeaway list.` };
}

export default function OrderMenuScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { staffInfo } = useAuth();
  const { isWide, width, height } = useResponsive();

  // Grid columns for the wide POS layout — target ~200dp per card in the space
  // left of the category rail, clamped so cards never get comically wide/thin.
  // Off the wide layout (phones, tablet portrait) the grid has the full width:
  // two cards on a phone, three or four on a tablet held upright.
  const gridColumns = useMemo(() => {
    const avail = isWide ? width - RAIL_WIDTH - Spacing.xl * 2 : width - Spacing.lg * 2;
    const target = isWide ? 200 : 170;
    return Math.max(2, Math.min(isWide ? 5 : 4, Math.floor(avail / target)));
  }, [width, isWide]);

  const {
    tableId,
    tableNum: paramTableNum,
    tableDbId,
    sessionId: paramSessionId,
    customerPhone: paramPhone,
    customerName: paramName,
    channel: paramChannel,
    pickupToken: paramPickupToken,
    zoneName: paramZoneName,
    pendingStart,
  } = useLocalSearchParams<{
    tableId: string;
    tableNum: string;
    tableDbId: string;
    sessionId: string;
    customerPhone: string;
    customerName: string;
    channel: string;
    pickupToken: string;
    zoneName?: string;
    /** '1' = a free table opened straight from the grid; its session is still being created. */
    pendingStart?: string;
  }>();

  // Off-premise covers TAKEAWAY *and* DELIVERY — both are tableless and both
  // take the packed-food price. `channel` is kept exact where it matters (the
  // menu fetch below), because a delivery order must load the DELIVERY menu.
  const channel = normalizeChannel(paramChannel);
  const isTakeaway = isOffPremise(channel);
  const orderLabel = channelLabel(channel);
  const tableNum = paramTableNum ?? String(tableId ?? '').padStart(2, '0');

  // A free table opened from the grid arrives with no session yet: it is being
  // created in the background (services/tableSessionStart.ts). Browsing the
  // menu and building a cart never needed it — only the bill preview and
  // placing do — so the menu opens at once and picks the id up here.
  // A takeaway opened from '+' arrives the same way (services/takeawaySessionStart.ts).
  const waitsOnStart = pendingStart === '1' && !paramSessionId && (isTakeaway || !!tableDbId);
  const bgStart = useTableSessionStart(waitsOnStart && !isTakeaway ? tableDbId : undefined);
  const bgTakeawayStart = useTakeawaySessionStart(waitsOnStart && isTakeaway);
  const sessionId = paramSessionId
    || (bgStart?.phase === 'ready' ? bgStart.sessionId : '')
    || (bgTakeawayStart?.phase === 'ready' ? bgTakeawayStart.sessionId : '');

  // The route survives an app reload; the in-memory start does not. Begin (or
  // adopt) the session again so the cart is never stranded.
  useEffect(() => {
    if (!waitsOnStart) return;
    if (isTakeaway) { if (!bgTakeawayStart) void startTakeawaySession().catch(() => {}); }
    else if (!bgStart) void startTableSession(tableDbId!).catch(() => {});
  }, [waitsOnStart, isTakeaway, bgStart, bgTakeawayStart, tableDbId]);

  /** Resolve the session id, waiting on (or retrying) the background start. */
  const resolveSessionId = async (): Promise<string> => {
    if (sessionId) return sessionId;
    if (isTakeaway) {
      return (bgTakeawayStart?.phase === 'failed' ? await retryTakeawaySession() : await waitForTakeawaySession()).sessionId;
    }
    return bgStart?.phase === 'failed' ? await retryTableSession(tableDbId!) : await waitForTableSession(tableDbId!);
  };

  // A new counter takeaway has no TK number until its first order lands (the
  // backend mints it then and placeOrder returns it). A pushed order, or an
  // older backend, already has one.
  const [pickupToken, setPickupToken] = useState<string | null>(paramPickupToken || null);
  useEffect(() => {
    if (bgTakeawayStart?.phase === 'ready' && bgTakeawayStart.pickupToken) setPickupToken(bgTakeawayStart.pickupToken);
  }, [bgTakeawayStart]);

  // Takeaway payment picked on the bottom bar (see PAYMENT_METHODS).
  const [paymentMethod, setPaymentMethod] = useState<'PENDING' | 'CASH' | 'UPI' | 'CARD' | 'SPLIT' | 'DUE'>('PENDING');
  const [upiSheetOpen, setUpiSheetOpen] = useState(false);
  const [splitSheetOpen, setSplitSheetOpen] = useState(false);
  const [splitDetails, setSplitDetails] = useState<{ cash: number; upi: number } | null>(null);
  const [dueSheetOpen, setDueSheetOpen] = useState(false);
  const [dueDetails, setDueDetails] = useState<DuePaymentDetails | null>(null);
  // Discount/tip entered in Adjust bill before this session's first order.
  // Nothing to write them onto yet, so they ride along with placeOrder, which
  // applies them before pricing the response and printing the invoice.
  const [heldAdjust, setHeldAdjust] = useState<HeldAdjustments | null>(null);
  const holdsAdjustments = pendingStart === '1';
  // "10% off · ₹20 tip" — what the crew typed, not a priced amount; the
  // server prices it on placing.
  const heldLabel = holdsAdjustments && heldAdjust
    ? [
        heldAdjust.discount
          ? (heldAdjust.discount.type === 'PERCENT' ? `${heldAdjust.discount.value}% off` : `₹${heldAdjust.discount.value} off`)
          : null,
        heldAdjust.tip ? `₹${heldAdjust.tip} tip` : null,
      ].filter(Boolean).join(' · ')
    : '';

  // "Hand over after payment" — the same per-phone switch the payment screen
  // shows (services/takeawayHandover), so flipping it here flips it there.
  // Paid on the bar, the hand-over happens right after the collect below;
  // on Pay later the payment screen reads the same setting and does it there.
  // Takeaway only: the backend refuses to hand over a delivery order.
  const canAutoHandover = channel === 'TAKEAWAY';
  const [autoHandover, setAutoHandover] = useState(true);
  useEffect(() => {
    if (!canAutoHandover) return;
    void getHandoverOnCollect().then(setAutoHandover);
  }, [canAutoHandover]);
  const toggleAutoHandover = () => {
    const next = !autoHandover;
    void Haptics.selectionAsync().catch(() => {});
    setAutoHandover(next);
    void setHandoverOnCollect(next);
  };

  // ── Menu data ──────────────────────────────────────────────────────────────
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [offers, setOffers] = useState<CrewOffer[]>([]);
  const [priorSubtotal, setPriorSubtotal] = useState(0);
  // Earlier rounds line by line, so "buy 2 biryani" counts across rounds.
  const [priorLines, setPriorLines] = useState<CrewPriorLine[]>([]);
  const [menuCategories, setMenuCategories] = useState<string[]>(['All']);
  const [isMenuLoading, setIsMenuLoading] = useState(true);

  // ── Filter state ───────────────────────────────────────────────────────────
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('All');
  const [catDropOpen, setCatDropOpen] = useState(false);

  // ── Cart ───────────────────────────────────────────────────────────────────
  const [cart, setCart] = useState<Record<string, number>>({});
  const [cartNotes, setCartNotes] = useState<Record<string, string>>({});
  const [cartModifiers, setCartModifiers] = useState<Record<string, { groupId: string; optionId: string }[]>>({});
  const [reviewOpen, setReviewOpen] = useState(false);

  // ── Modifiers ──────────────────────────────────────────────────────────────
  const [modifierItem, setModifierItem] = useState<MenuItem | null>(null);
  const [pendingMods, setPendingMods] = useState<Record<string, string[]>>({});

  // ── Footer animation refs (effect wired after cartCount is declared below) ──
  const footerAnim = useRef(new Animated.Value(0)).current;
  const [footerMounted, setFooterMounted] = useState(false);

  // ── Checkout / Identity ────────────────────────────────────────────────────
  // Customer name + phone live in an optional sheet off the footer. Place Order
  // places at once; nobody is made to step through a guest screen first.
  const [contactOpen, setContactOpen] = useState(false);
  const [coPhone, setCoPhone] = useState('');
  const [coName, setCoName] = useState('');
  const [coLooking, setCoLooking] = useState(false);
  const [coFound, setCoFound] = useState<boolean | null>(null);
  const [coLookupFailed, setCoLookupFailed] = useState(false);
  const [coVisits, setCoVisits] = useState<number | null>(null);
  const [coMember, setCoMember] = useState<boolean | null>(null);
  // WhatsApp offers for this guest. undefined = the venue doesn't ask.
  const [coOffers, setCoOffers] = useState<'none' | 'yes' | 'saved' | 'stopped' | undefined>(undefined);
  const offersPhone = useRef('');
  // Brief "order placed" confirmation shown before opening payment collection.
  const [placed, setPlaced] = useState<{
    amount: number;
    /** Set when the venue auto-prints takeaway invoices (Printer screen). */
    invoice?: { ok: boolean; text: string };
  } | null>(null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (navTimerRef.current) clearTimeout(navTimerRef.current); }, []);
  // Card scale/fade-in, then the checkmark pops in a beat later — makes the
  // wait before payment-collect feel shorter than a static "Order placed" card.
  const placedCardAnim = useRef(new Animated.Value(0)).current;
  const placedTickAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!placed) return;
    placedCardAnim.setValue(0);
    placedTickAnim.setValue(0);
    Animated.spring(placedCardAnim, {
      toValue: 1, damping: 16, stiffness: 220, mass: 0.7, useNativeDriver: true,
    }).start();
    Animated.spring(placedTickAnim, {
      toValue: 1, damping: 9, stiffness: 200, mass: 0.6, delay: 100, useNativeDriver: true,
    }).start();
  }, [placed, placedCardAnim, placedTickAnim]);
  const [coSubmitting, setCoSubmitting] = useState(false);
  // Orbit overlay while the order (and, for Place & Collect, the payment) is
  // in flight. Phases move only on real responses; a failure clears it.
  const [placingJob, setPlacingJob] = useState<PlacingOrderJob | null>(null);
  const [coError, setCoError] = useState<string | null>(null);

  // Keep session customer for pre-fill
  const [sessionCustomerPhone, setSessionCustomerPhone] = useState(paramPhone || null);
  const [sessionCustomerName, setSessionCustomerName] = useState(paramName || null);

  // ── Load menu + offers on mount — stale-while-revalidate ──────────────────
  // The cached copy paints instantly (no skeleton on repeat opens); the fresh
  // fetch always runs and replaces it, so the list is at most one open stale.
  useEffect(() => {
    const rid = staffInfo?.restaurantId;
    if (!rid) return;
    // DINE_IN uses the CREW catalogue (dine-in items + staff special charges);
    // off-premise channels use their own, so a delivery order gets exactly the
    // items the owner marked deliverable.
    const menuChannel = isTakeaway ? channel : 'CREW';
    // Dine-in: the table's area may sell from its own menu set. The cache is
    // per area (per table only when the area isn't known yet).
    const areaId = isTakeaway ? null : areaForTable(tableDbId);
    // A takeaway takes this device's area (the dhaba counter's prices); the
    // server prices the order from the session's own area either way.
    const tkArea = channel === 'TAKEAWAY' ? takeawayAreaForDevice() : null;
    const place = isTakeaway ? (tkArea ? { area: tkArea } : undefined)
      : areaId ? { area: areaId } : areaId === null ? undefined : tableDbId ? { table: tableDbId } : undefined;
    const cacheSlot = place?.area ? `${menuChannel}:area:${place.area}` : place?.table ? `${menuChannel}:table:${place.table}` : menuChannel;
    let cancelled = false;
    let freshLanded = false;

    const applyMenu = (cats: any[]) => {
      const items = cats.flatMap((c: any) =>
        (c.items ?? []).map((i: any) => ({ ...i, category: i.category || c.name }))
      ).filter((i: any) => i.isAvailable !== false);
      setMenuItems(items);
      setMenuCategories(['All', ...cats.map((c: any) => c.name).filter(Boolean)]);
      setIsMenuLoading(false);
    };

    setIsMenuLoading(true);
    readCache<any[]>(cacheKeys.crewOrderMenu(rid, cacheSlot)).then(cats => {
      if (!cancelled && !freshLanded && cats?.length) applyMenu(cats);
    });

    // 'CREW' → dine-in menu + crew-only special charges (e.g. birthday fees)
    // that diners never see but staff can add to a bill.
    // Takeaway sessions get the TAKEAWAY menu so per-channel availability is
    // respected (CREW-only special charges stay dine-in).
    restaurantApi.getMenu(rid, menuChannel, place)
      .then(res => {
        const cats: any[] = (res as any)?.data ?? [];
        writeCache(cacheKeys.crewOrderMenu(rid, cacheSlot), cats);
        if (cancelled) return;
        freshLanded = true;
        applyMenu(cats);
      })
      .catch(() => { if (!cancelled) setIsMenuLoading(false); });

    return () => { cancelled = true; };
  }, [staffInfo?.restaurantId, isTakeaway, channel, tableDbId]);

  // Offers are keyed on the session too (what the table already owes counts
  // towards a threshold). Separate from the menu so a session that lands in the
  // background re-reads offers without re-painting the menu.
  useEffect(() => {
    const rid = staffInfo?.restaurantId;
    if (!rid) return;
    let cancelled = false;
    // Offers list is cacheable per restaurant; sessionSubtotalBeforeCart is
    // session-specific so it only ever comes from the fresh response.
    readCache<CrewOffer[]>(cacheKeys.crewOffers(rid)).then(cached => {
      if (!cancelled && cached) setOffers(prev => (prev.length ? prev : cached));
    });
    crewOffers.list(sessionId || undefined)
      .then(res => {
        const d = (res as any)?.data;
        if (d?.offers) writeCache(cacheKeys.crewOffers(rid), d.offers);
        if (cancelled) return;
        setOffers(d?.offers ?? []);
        setPriorSubtotal(Number(d?.sessionSubtotalBeforeCart ?? 0));
        setPriorLines(Array.isArray(d?.priorLines) ? d.priorLines : []);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [staffInfo?.restaurantId, sessionId]);

  // ── Cart helpers — identity-stable so MenuItemCard's React.memo holds ──────
  const addToCart = useCallback((itemId: string, mods?: { groupId: string; optionId: string }[]) => {
    setCart(prev => ({ ...prev, [itemId]: (prev[itemId] ?? 0) + 1 }));
    if (mods) setCartModifiers(prev => ({ ...prev, [itemId]: mods }));
  }, []);

  const removeFromCart = useCallback((itemId: string) => {
    setCart(prev => {
      const qty = (prev[itemId] ?? 0) - 1;
      if (qty <= 0) {
        const next = { ...prev }; delete next[itemId];
        setCartModifiers(pm => { const nm = { ...pm }; delete nm[itemId]; return nm; });
        return next;
      }
      return { ...prev, [itemId]: qty };
    });
  }, []);

  const cartLineValue = useCallback((id: string, qty: number) => {
    const item = menuItems.find(m => m.id === id);
    let base = parseFloat(item?.price ?? '0') * qty;
    (cartModifiers[id] ?? []).forEach(({ groupId, optionId }) => {
      const g = item?.modifierGroups?.find(g => g.id === groupId);
      const opt = g?.options.find(o => o.id === optionId);
      if (opt) base += parseFloat(opt.priceAdjustment ?? '0') * qty;
    });
    return base;
  }, [menuItems, cartModifiers]);

  const cartTotal = useMemo(() => Object.entries(cart).reduce(
    (sum, [id, qty]) => sum + cartLineValue(id, qty), 0,
  ), [cart, cartLineValue]);

  // Flattened cart lines for the review sheet — one entry per cart key (an item
  // keeps a single line regardless of qty), with its modifier-adjusted unit
  // price and a readable modifier summary.
  const cartLines = useMemo<CartLine[]>(() => Object.entries(cart).map(([id, qty]) => {
    const item = menuItems.find(m => m.id === id);
    const mods = cartModifiers[id] ?? [];
    let unit = parseFloat(item?.price ?? '0');
    const names: string[] = [];
    mods.forEach(({ groupId, optionId }) => {
      const g = item?.modifierGroups?.find(g => g.id === groupId);
      const opt = g?.options.find(o => o.id === optionId);
      if (opt) { unit += parseFloat(opt.priceAdjustment ?? '0'); if (opt.name) names.push(opt.name); }
    });
    return {
      id,
      name: item?.name ?? 'Item',
      qty,
      unitPrice: unit,
      lineTotal: unit * qty,
      modSummary: names.length ? names.join(', ') : null,
      note: cartNotes[id]?.trim() || null,
      imageUrl: item?.imageUrl ?? null,
    };
  }), [cart, menuItems, cartModifiers, cartNotes]);

  // Offer nudge: buy-N-get-M (free item to add, or "N more for…"), then the
  // nearest unmet spend threshold (or the best already-unlocked one).
  // Item-triggered offers are skipped here (no "remaining amount" to show).
  const offerNudge = useMemo(() => {
    const reward = (o: CrewOffer) =>
      o.type === 'PERCENTAGE_OFF' ? `${o.discountPct}% off`
      : o.type === 'FLAT_OFF'     ? `₹${o.discountFlat} off`
      : 'a free item';
    // ── Buy N get M first: an earned free item waiting to be added beats any
    // progress bar, then "1 more Biryani for a free Kebab". Same engine as the
    // server, so what this says is what the bill does.
    const nameOf = (id: string) => menuItems.find(m => m.id === id)?.name ?? 'item';
    const engineLines: EngineLine[] = [
      ...priorLines.map(l => ({ ...l, category: l.category ?? null })),
      ...Object.entries(cart).map(([id, qty]) => {
        const item = menuItems.find(m => m.id === id);
        return { menuItemId: id, quantity: qty, unitPrice: parseFloat(item?.price ?? '0'), category: item?.category ?? null };
      }),
    ];
    const qtyOffers = offers.filter(o => hasQtyTrigger(o));
    for (const o of offers) {
      if (o.type !== 'FREE_ITEM') continue;
      // Spend-unlocked free items too: the bill only discounts one that is on the order.
      const spendBase = o.minOrderValue != null ? (o.priorTowardThreshold ?? priorSubtotal) + cartTotal : undefined;
      const p = offerProgress(o, engineLines, spendBase);
      if (p.unclaimed <= 0) continue;
      const ids = [...freeItemSet(o)];
      const freeId = ids.find(id => cart[id]) ?? ids[0];
      if (!freeId) continue;
      return {
        unlocked: true, name: o.name, reward: `${p.unclaimed} × ${nameOf(freeId)} free`, remaining: 0, progress: 1,
        text: `${p.unclaimed > 1 ? `${p.unclaimed} × ` : ''}${nameOf(freeId)} free — tap to add`,
        add: { itemId: freeId, qty: p.unclaimed },
      };
    }
    let closest: { o: CrewOffer; p: ReturnType<typeof offerProgress> } | null = null;
    for (const o of qtyOffers) {
      const p = offerProgress(o, engineLines);
      if (!p.next || p.triggerUnits === 0) continue;
      if (!closest || p.next.needMore < (closest.p.next?.needMore ?? Infinity)) closest = { o, p };
    }
    const next = closest?.p.next;
    if (closest && next) {
      const { o, p } = closest;
      const tIds = [...new Set([...(o.triggerItemIds ?? []), ...(o.triggerItemId ? [o.triggerItemId] : [])])];
      const what = tIds.length === 1 ? nameOf(tIds[0]) : (o.triggerCategories ?? [])[0] ?? 'item';
      const freeId = [...freeItemSet(o)][0];
      const rew = o.type === 'FREE_ITEM'
        ? `${next.rewardQty > 1 ? `${next.rewardQty} × ` : ''}free ${freeId ? nameOf(freeId) : 'item'}`
        : reward(o);
      const target = p.triggerUnits + next.needMore;
      return {
        unlocked: false, name: o.name, reward: rew, remaining: 0, progress: p.triggerUnits / target,
        text: `${next.needMore} more ${what} for ${rew}`,
      };
    }
    const freeNow = qtyOffers.find(o => o.type === 'FREE_ITEM' && offerProgress(o, engineLines).freeQty > 0);
    if (freeNow) {
      return { unlocked: true, name: freeNow.name, reward: 'free item', remaining: 0, progress: 1, text: `Free item applied — ${freeNow.name}` };
    }

    const spendOffers = offers.filter(o => o.minOrderValue != null && o.minOrderValue > 0);
    if (spendOffers.length === 0) return null;

    // Same threshold base the discount engine uses (resolve-discount.service):
    // the table's earlier rounds that count toward THIS offer, plus the cart —
    // minus the offer's excluded items/categories unless the partner chose
    // "excluded items still count toward the minimum".
    const baseFor = (o: CrewOffer) => {
      const prior = o.priorTowardThreshold ?? priorSubtotal;
      if (o.excludedCountToThreshold !== false) return prior + cartTotal;
      const exIds = new Set(o.excludedItemIds ?? []);
      const exCats = new Set(o.excludedCategories ?? []);
      let counted = 0;
      for (const [id, qty] of Object.entries(cart)) {
        const cat = menuItems.find(m => m.id === id)?.category;
        if (exIds.has(id) || (cat && exCats.has(cat))) continue;
        counted += cartLineValue(id, qty);
      }
      return prior + counted;
    };

    const locked = spendOffers
      .filter(o => baseFor(o) < (o.minOrderValue as number))
      .sort((a, b) => (a.minOrderValue as number) - (b.minOrderValue as number));
    if (locked.length > 0) {
      const o = locked[0];
      const min = o.minOrderValue as number;
      const base = baseFor(o);
      return {
        unlocked: false,
        name: o.name,
        reward: reward(o),
        remaining: Math.max(0, Math.round(min - base)),
        progress: Math.max(0, Math.min(base / min, 1)),
      };
    }
    // All spend offers met → celebrate the highest-threshold one.
    const best = spendOffers.sort((a, b) => (b.minOrderValue as number) - (a.minOrderValue as number))[0];
    return { unlocked: true, name: best.name, reward: reward(best), remaining: 0, progress: 1 };
  }, [offers, cart, cartTotal, priorSubtotal, priorLines, menuItems, cartLineValue]) as OfferNudge | null;

  // ── Offer nudge animations ──────────────────────────────────────────────────
  const offerProgressAnim = useRef(new Animated.Value(0)).current; // 0→1 bar fill
  const offerUnlockAnim   = useRef(new Animated.Value(0)).current; // 0=orange, 1=green
  const offerSectionAnim  = useRef(new Animated.Value(0)).current; // mount/expand
  const [nudgeMounted, setNudgeMounted] = useState(false);
  const lastNudge = useRef(offerNudge);
  if (offerNudge) lastNudge.current = offerNudge; // keep latest for exit frames

  // Animate the bar fill (smooth left/right) + colour (orange ⇄ green).
  useEffect(() => {
    if (!offerNudge) return;
    Animated.spring(offerProgressAnim, { toValue: offerNudge.progress, useNativeDriver: false, damping: 18, stiffness: 140, mass: 0.7 }).start();
    Animated.timing(offerUnlockAnim, { toValue: offerNudge.unlocked ? 1 : 0, duration: 320, useNativeDriver: false }).start();
  }, [offerNudge, offerProgressAnim, offerUnlockAnim]);

  // Smoothly reveal / collapse the whole section as offers (dis)appear.
  useEffect(() => {
    if (offerNudge) {
      setNudgeMounted(true);
      Animated.spring(offerSectionAnim, { toValue: 1, useNativeDriver: false, damping: 20, stiffness: 200, mass: 0.8 }).start();
    } else if (nudgeMounted) {
      Animated.timing(offerSectionAnim, { toValue: 0, duration: 200, useNativeDriver: false })
        .start(({ finished }) => { if (finished) setNudgeMounted(false); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!offerNudge]);

  const cartCount = useMemo(() =>
    Object.values(cart).reduce((a, b) => a + b, 0), [cart]);

  // ── Footer spring-in / slide-out ─────────────────────────────────────────
  useEffect(() => {
    if (cartCount > 0 && !footerMounted) {
      setFooterMounted(true);
      Animated.spring(footerAnim, { toValue: 1, damping: 22, stiffness: 280, useNativeDriver: true }).start();
    } else if (cartCount > 0) {
      Animated.spring(footerAnim, { toValue: 1, damping: 22, stiffness: 280, useNativeDriver: true }).start();
    } else if (cartCount === 0 && footerMounted) {
      Animated.timing(footerAnim, { toValue: 0, duration: 160, useNativeDriver: true }).start(() => {
        setFooterMounted(false);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartCount]);

  // ── Add item (with modifier check) ────────────────────────────────────────
  const handleAddPress = useCallback((item: MenuItem) => {
    if ((item.modifierGroups?.length ?? 0) > 0) {
      const init: Record<string, string[]> = {};
      item.modifierGroups!.forEach(g => { init[g.id] = []; });
      setPendingMods(init);
      setModifierItem(item);
    } else {
      addToCart(item.id);
    }
  }, [addToCart]);

  // Notes live in a sheet now — a two-column card has no room for an inline
  // field. The pencil on a card that's in the order opens it.
  const [noteItemId, setNoteItemId] = useState<string | null>(null);
  const handleEditNote = useCallback((itemId: string) => setNoteItemId(itemId), []);

  const handleChangeNote = useCallback((itemId: string, text: string) => {
    setCartNotes(prev => ({ ...prev, [itemId]: text }));
  }, []);

  const handleToggleMod = (gId: string, oId: string, max: number) => {
    setPendingMods(prev => {
      const cur = prev[gId] ?? [];
      if (cur.includes(oId)) return { ...prev, [gId]: cur.filter(id => id !== oId) };
      if (max === 1) return { ...prev, [gId]: [oId] };
      if (cur.length >= max) return prev;
      return { ...prev, [gId]: [...cur, oId] };
    });
  };

  const handleConfirmMods = () => {
    if (!modifierItem) return;
    const flat: { groupId: string; optionId: string }[] = [];
    Object.entries(pendingMods).forEach(([gId, opts]) =>
      opts.forEach(oId => flat.push({ groupId: gId, optionId: oId })));
    addToCart(modifierItem.id, flat);
    setModifierItem(null);
  };

  // ── Filtered list ──────────────────────────────────────────────────────────
  const filteredItems = useMemo(() => menuItems.filter(item => {
    const matchSearch = item.name.toLowerCase().includes(search.toLowerCase());
    const matchCat = activeCategory === 'All' || item.category === activeCategory;
    return matchSearch && matchCat;
  }), [menuItems, search, activeCategory]);

  // ── Customer (optional) ────────────────────────────────────────────────────
  // A table that already has a saved customer starts with them filled in, so
  // the sheet only needs opening to change who it is.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current) return;
    prefilled.current = true;
    const digits = (sessionCustomerPhone ?? '').replace(/\D/g, '').slice(-10);
    if (digits.length !== 10) return;
    setCoPhone(digits);
    setCoName(sessionCustomerName ?? '');
    setCoFound(true);
    void lookupGuest(digits, { keepName: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Looks up diner history (visit count) and membership status in parallel.
  // `keepName` is used when re-opening for an already-known session customer,
  // so a slower membership lookup can't blank out the name field meanwhile.
  const lookupGuest = async (digits: string, opts?: { keepName?: boolean }) => {
    setCoLooking(true);
    offersPhone.current = digits;
    const [dinerRes, memberRes] = await Promise.allSettled([
      crewDiners.lookup(digits),
      crewMemberships.lookup(digits),
    ]);
    if (dinerRes.status === 'fulfilled') {
      const { found, name, totalSessions, offers } = dinerRes.value.data;
      // A slow answer for an earlier number must not decide this guest's tick.
      if (offersPhone.current === digits) {
        setCoOffers(offers === 'yes' ? 'saved' : offers ?? undefined);
      }
      if (found) {
        if (!opts?.keepName) setCoName(name ?? '');
        setCoFound(true);
      } else {
        setCoFound(false);
      }
      setCoVisits(totalSessions ?? 0);
    } else {
      // A failed lookup must NOT masquerade as a new diner — leave coFound
      // unresolved and flag the failure so the UI stays neutral.
      setCoLookupFailed(true);
    }
    if (memberRes.status === 'fulfilled') {
      setCoMember(memberRes.value.data.alreadyMember);
    }
    // The CRM card is about to appear (or the "new guest" hint change) below
    // the name field — glide the Place Order button down instead of a snap.
    LayoutAnimation.configureNext(GUEST_CRM_LAYOUT_PRESET);
    setCoLooking(false);
  };

  const onCoPhoneChange = async (v: string) => {
    const digits = v.replace(/\D/g, '').slice(0, 10);
    // Phone cleared/edited — the CRM card (if showing) is about to disappear,
    // so the button glides back up instead of snapping.
    LayoutAnimation.configureNext(GUEST_CRM_LAYOUT_PRESET);
    setCoPhone(digits); setCoFound(null); setCoName(''); setCoLookupFailed(false);
    setCoVisits(null); setCoMember(null);
    offersPhone.current = digits; setCoOffers(undefined);
    if (digits.length === 10) void lookupGuest(digits);
  };

  // The exact payload placeOrder sends — the bill preview posts the same one,
  // so the projection is priced from what will actually be ordered.
  const buildOrderItems = useCallback(() => Object.entries(cart).map(([item_id, qty]) => {
    const mods = cartModifiers[item_id];
    const menuItem = menuItems.find(m => m.id === item_id);
    const modSummary = mods?.length
      ? mods.map(({ groupId, optionId }) => {
        const g = menuItem?.modifierGroups?.find(g => g.id === groupId);
        return g?.options.find(o => o.id === optionId)?.name;
      }).filter(Boolean).join(', ')
      : undefined;
    return {
      item_id, qty,
      ...(cartNotes[item_id]?.trim() ? { note: cartNotes[item_id].trim() } : {}),
      ...(mods?.length ? { selectedModifiers: mods, modifiers_summary: modSummary } : {}),
    };
  }), [cart, cartModifiers, cartNotes, menuItems]);

  // Projected bill for the order summary (dine-in): this order plus what the
  // table already owes, CGST/SGST split, priced by the server with the same
  // code that places the order. Nothing is computed here. Debounced, and a
  // late answer for an older cart never overwrites a newer one.
  const [billPreview, setBillPreview] = useState<CrewOrderPreview | null>(null);
  const [billPreviewState, setBillPreviewState] = useState<'idle' | 'loading' | 'error'>('idle');
  const previewSeq = useRef(0);
  const showBillPreview = !!sessionId;
  // Bumped after Adjust bill saves, so the projection re-prices with it.
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);
  useEffect(() => {
    if (!reviewOpen || !showBillPreview) return;
    const items = buildOrderItems();
    if (items.length === 0) { setBillPreview(null); return; }
    const seq = ++previewSeq.current;
    setBillPreviewState('loading');
    const t = setTimeout(() => {
      crewOrders.previewOrder(sessionId!, items)
        .then((res) => {
          if (seq !== previewSeq.current) return;
          setBillPreview(res.data);
          setBillPreviewState('idle');
        })
        .catch(() => { if (seq === previewSeq.current) setBillPreviewState('error'); });
    }, 300);
    return () => clearTimeout(t);
  }, [reviewOpen, showBillPreview, sessionId, buildOrderItems, previewRefreshKey]);

  const confirmAndPlace = async () => {
    const phone = coPhone.replace(/\D/g, '');
    if (phone.length > 0 && phone.length !== 10) {
      setCoError('Enter a valid 10-digit number, or leave blank for a walk-in guest.');
      setContactOpen(true);
      return;
    }
    if (coSubmitting) return;
    const items = buildOrderItems();
    if (items.length === 0) { setCoError('Cart is empty.'); return; }
    if (!sessionId && !waitsOnStart) { setCoError('No active session. Go back and try again.'); return; }
    if (isTakeaway && paymentMethod === 'SPLIT' && !splitDetails) { setSplitSheetOpen(true); return; }
    if (isTakeaway && paymentMethod === 'DUE' && !dueDetails) { setDueSheetOpen(true); return; }

    const snapshotTotal = cartTotal;
    const snapshotCount = cartCount;
    const guestPhone = phone.length === 10 ? phone : '';
    const guestName = coName.trim() || null;

    setCoSubmitting(true);
    setCoError(null);
    const placeStartedAt = Date.now();
    // Keep the overlay up long enough to read once the backend is fast — a
    // 300 ms flash looks like a glitch.
    const holdOverlay = async (minMs: number) => {
      const left = minMs - (Date.now() - placeStartedAt);
      if (left > 0) await new Promise((r) => setTimeout(r, left));
    };
    setPlacingJob({
      phase: 'placing',
      title: 'Placing order…',
      subtitle: `${isTakeaway ? `New ${orderLabel} order` : `Table T${tableNum}`} · ₹${Math.round(snapshotTotal)}`,
    });
    try {
      // Normally ready long before Place is pressed. If not, wait for it here —
      // the button is already showing its spinner — rather than failing.
      const sid = await resolveSessionId();
      if (guestPhone) {
        crewSessions.saveCustomer(sid, guestPhone, guestName).catch(() => {});
        if (coOffers === 'yes') {
          crewDiners.saveOffers(guestPhone, true)
            .then((r) => setCoOffers(r.data.status === 'STOPPED' ? 'stopped' : 'saved'))
            .catch(() => {});
        }
        setSessionCustomerPhone(guestPhone);
        if (guestName) setSessionCustomerName(guestName);
      }

      const sentHeld = holdsAdjustments ? heldAdjust : null;
      const orderRes = await crewOrders.placeOrder(sid, items, sentHeld);
      const adjustmentsError = sentHeld ? orderRes?.adjustments_error : undefined;
      const orderId = orderRes?.order_id ?? '';
      const token = orderRes?.pickup_token || pickupToken || null;
      if (token) setPickupToken(token);
      const disc = isTakeaway
        ? { caption: token ? 'TOKEN' : orderLabel.toUpperCase(), value: token ?? '✓' }
        : { caption: 'TABLE', value: `T${tableNum}` };
      const placedTitle = isTakeaway ? `${token ?? orderLabel} placed` : 'Order placed';

      setCart({});
      setCartNotes({});
      setCartModifiers({});
      setHeldAdjust(null);

      // placeOrder already returns the full payable total (tax included) —
      // payment-collect re-fetches its own context anyway, so no extra
      // round trip here.
      let orderTotal = Number(orderRes?.total ?? 0);
      if (!Number.isFinite(orderTotal) || orderTotal <= 0) orderTotal = snapshotTotal;

      if (!Number.isFinite(orderTotal) || orderTotal <= 0) {
        setPlacingJob(null);
        if (waitsOnStart) router.replace({ pathname: '/(staff)/[tableId]', params: { tableId: String(tableId ?? 0), sessionId: sid, tableDbId: tableDbId ?? '', zoneName: paramZoneName ?? '' } });
        else router.back();
        return;
      }

      // Leave at once — the confirmation is a toast on the screen we land on
      // (SuccessToast), not a card this screen holds first. Only a FAILED
      // takeaway auto-invoice still holds the card, long enough to read why.
      const invoice = autoInvoiceLine(orderRes?.auto_invoice);
      const placedAmount = String(Math.round(orderTotal));
      const placedCount = String(snapshotCount);

      // Takeaway paid on the bar: record it here with the same call the
      // payment screen makes, and skip that screen. If recording fails the
      // order is still placed, so it falls back to the payment screen for this
      // order — the crew collects there instead of trusting a toast.
      let collectedLabel = '';
      let collectFailed = false;
      // Don't collect a figure the crew didn't agree to: if the held discount
      // or tip was refused, or it moved the bill away from a split / part
      // payment typed against the old total, the payment screen re-reads the
      // real bill and the crew collects there.
      let collectSkip: string | null = null;
      if (isTakeaway && paymentMethod !== 'PENDING') {
        if (adjustmentsError) {
          collectSkip = 'Discount or tip not added. Add it and collect on the next screen.';
        } else if (paymentMethod === 'SPLIT' && splitDetails && Math.abs(splitDetails.cash + splitDetails.upi - orderTotal) > 1) {
          collectSkip = `Bill is ₹${Math.round(orderTotal)} after the discount. Split it on the next screen.`;
        } else if (paymentMethod === 'DUE' && dueDetails && dueDetails.paidNow >= orderTotal) {
          collectSkip = `Bill is ₹${Math.round(orderTotal)} after the discount. Collect it on the next screen.`;
        }
        if (collectSkip) collectFailed = true;
      }
      if (isTakeaway && paymentMethod !== 'PENDING' && !collectSkip) {
        const splits: { method: CollectSplitMethod; amount: number }[] = [];
        let dueOptions: { customerPhone: string; customerName?: string | null } | null = null;
        if (paymentMethod === 'CASH') splits.push({ method: 'CASH', amount: orderTotal });
        else if (paymentMethod === 'UPI') splits.push({ method: 'UPI_DIRECT', amount: orderTotal });
        else if (paymentMethod === 'CARD') splits.push({ method: 'CARD', amount: orderTotal });
        else if (paymentMethod === 'SPLIT' && splitDetails) {
          splits.push({ method: 'CASH', amount: splitDetails.cash });
          splits.push({ method: 'UPI_DIRECT', amount: splitDetails.upi });
        } else if (paymentMethod === 'DUE' && dueDetails) {
          if (dueDetails.paidNow > 0) splits.push({ method: dueDetails.paidMethod, amount: dueDetails.paidNow });
          splits.push({ method: 'DUE', amount: Math.max(0, orderTotal - dueDetails.paidNow) });
          dueOptions = { customerPhone: dueDetails.phone, customerName: dueDetails.name || null };
        }
        collectedLabel = paymentMethod === 'DUE' ? 'on khata'
          : paymentMethod === 'SPLIT' ? 'split collected'
          : paymentMethod === 'UPI' ? 'UPI collected'
          : paymentMethod === 'CARD' ? 'card collected'
          : 'cash collected';
        setPlacingJob({
          phase: 'collecting',
          disc,
          title: placedTitle,
          subtitle: paymentMethod === 'DUE' ? 'Adding to khata…'
            : paymentMethod === 'SPLIT' ? 'Recording split payment…'
            : paymentMethod === 'UPI' ? 'Recording UPI payment…'
            : paymentMethod === 'CARD' ? 'Recording card payment…'
            : 'Recording cash payment…',
        });
        try {
          if (!splits.length || !orderId || !staffInfo?.id) throw new Error('missing');
          const sig = splits.map((x) => `${x.method}:${x.amount.toFixed(2)}`).join('|');
          await crewPayments.collectPayment(orderId, staffInfo.id, splits, `crew-collect:${orderId}:${sig}`, null, dueOptions);
        } catch {
          collectFailed = true;
        }
      }

      // Same contract as the payment screen: the money is already banked, so
      // a failed hand-over only means staff tap Hand Over on the Takeaway tab.
      let handoverNote = '';
      if (isTakeaway && paymentMethod !== 'PENDING' && !collectFailed && autoHandover && canAutoHandover && orderId) {
        setPlacingJob({ phase: 'collecting', disc, title: placedTitle, subtitle: 'Handing over…' });
        try {
          await crewOrders.handoverTakeaway(orderId);
          handoverNote = ' · handed over';
        } catch {
          handoverNote = ' · not handed over, use Hand Over';
        }
      }

      const go = () => {
        if (isTakeaway && paymentMethod !== 'PENDING' && !collectFailed) {
          // Back to the floor (the Takeaway tab it was opened from).
          router.dismissTo({
            pathname: '/(staff)',
            params: { placedAmount, placedCount, placedLabel: `${token ?? orderLabel} · ${collectedLabel}${handoverNote}` },
          });
        } else if (isTakeaway) {
          router.replace({
            pathname: '/(staff)/payment-collect',
            params: {
              orderId,
              tableNumber: String(tableId ?? 0),
              channel,
              pickupToken: token ?? '',
              amount: String(orderTotal),
              customerName: guestName ?? '',
              customerPhone: guestPhone,
            },
          });
        } else {
          // Dine-in lands back on the table screen with the bill closed — the
          // toast confirms the order, and the bill is one tap away if wanted.
          // Opened straight from the grid there is no table screen underneath,
          // so this one takes the menu's place; otherwise dismissTo pops back
          // to the table screen we came from (replace there would stack a
          // second one — Back twice to leave).
          const params = {
            tableId: String(tableId ?? 0),
            sessionId: sid,
            tableDbId: tableDbId ?? '',
            zoneName: paramZoneName ?? '',
            placedAmount,
            placedCount,
          };
          if (waitsOnStart) router.replace({ pathname: '/(staff)/[tableId]', params });
          else router.dismissTo({ pathname: '/(staff)/[tableId]', params });
        }
      };
      await holdOverlay(1200);
      setPlacingJob({
        phase: 'done',
        disc,
        title: placedTitle,
        subtitle: !isTakeaway ? (adjustmentsError ? 'Sent to the kitchen. Discount or tip not added.' : 'Sent to the kitchen')
          : paymentMethod === 'PENDING' ? (adjustmentsError ? 'Discount or tip not added. Add it on the next screen.' : 'Collect payment on the next screen')
          : collectSkip ? collectSkip
          : collectFailed ? 'Payment not recorded. Collect it on the next screen.'
          : collectedLabel.charAt(0).toUpperCase() + collectedLabel.slice(1),
      });
      // Let the check land before the screen changes.
      await new Promise((r) => setTimeout(r, 650));

      if (invoice && !invoice.ok) {
        setPlacingJob(null);
        setPlaced({ amount: orderTotal, invoice });
        navTimerRef.current = setTimeout(go, 2500);
      } else {
        go();
      }
    } catch (e: any) {
      setPlacingJob(null);
      setCoError(e?.message ?? 'Failed to place order. Try again.');
    } finally {
      setCoSubmitting(false);
    }
  };

  // ── Adjust bill from the order summary ─────────────────────────────────────
  // Same form as the table screen's Adjust bill, in a sheet. Before the first
  // order only party size and charges can be saved (AdjustBillForm's preOrder);
  // its changes land on the session, so the projected bill re-prices.
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [adjustSheetOpen, setAdjustSheetOpen] = useState(false);
  const [adjustSessionId, setAdjustSessionId] = useState('');
  const openAdjustBill = async () => {
    if (adjustBusy) return;
    setAdjustBusy(true);
    try {
      setAdjustSessionId(await resolveSessionId());
      setAdjustSheetOpen(true);
    } catch (e: any) {
      setCoError(e?.message ?? 'Could not open Adjust bill. Try again.');
    } finally {
      setAdjustBusy(false);
    }
  };

  // Pad the last grid row with invisible fillers so an incomplete final row
  // doesn't let its flex:1 cards stretch to fill the width (FlatList would
  // otherwise blow up 2 leftover cards to half-screen each).
  const gridData = useMemo(() => {
    const remainder = filteredItems.length % gridColumns;
    if (remainder === 0) return filteredItems;
    const fillers = Array.from({ length: gridColumns - remainder }, (_, i) => ({
      id: `__filler_${i}`, __filler: true,
    })) as unknown as MenuItem[];
    return [...filteredItems, ...fillers];
  }, [filteredItems, gridColumns]);

  // Grid card renderer — phone and tablet alike.
  const renderCard = useCallback(({ item }: { item: MenuItem }) => {
    if ((item as any).__filler) return <View style={{ flex: 1 }} />;
    return (
      <MenuItemCard
        item={item}
        qty={cart[item.id] ?? 0}
        note={cartNotes[item.id] ?? ''}
        onAdd={handleAddPress}
        onRemove={removeFromCart}
        onEditNote={handleEditNote}
      />
    );
  }, [cart, cartNotes, handleAddPress, removeFromCart, handleEditNote]);

  const noteItem = noteItemId ? menuItems.find(m => m.id === noteItemId) ?? null : null;
  const noteSheetJsx = (
    <BottomSheet visible={!!noteItem} onClose={() => setNoteItemId(null)} title={noteItem ? `Note · ${noteItem.name}` : 'Note'}>
      <View style={{ paddingHorizontal: Spacing.xl, paddingBottom: Spacing.lg, gap: Spacing.md }}>
        <SheetTextInput
          style={styles.noteSheetInput}
          placeholder="e.g. no onions, extra spicy…"
          placeholderTextColor={QuinckleColors.textMuted}
          value={noteItemId ? cartNotes[noteItemId] ?? '' : ''}
          onChangeText={text => noteItemId && handleChangeNote(noteItemId, text)}
          returnKeyType="done"
          onSubmitEditing={() => setNoteItemId(null)}
          autoFocus
          maxLength={200}
        />
        <TouchableOpacity style={styles.coConfirm} onPress={() => setNoteItemId(null)} activeOpacity={0.8}>
          <Text style={styles.coConfirmText}>Done</Text>
        </TouchableOpacity>
      </View>
    </BottomSheet>
  );

  // ── Order placed — a short success card, then on to the bill / payment ──
  if (placed) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <View style={styles.placedScreenWrap}>
          <Animated.View
            style={[
              styles.placedCard,
              {
                opacity: placedCardAnim,
                transform: [{
                  scale: placedCardAnim.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }),
                }],
              },
            ]}
          >
            <Animated.View
              style={[
                styles.placedIcon,
                {
                  transform: [{
                    scale: placedTickAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 1] }),
                  }],
                },
              ]}
            >
              <Ionicons name="checkmark" size={34} color="#fff" />
            </Animated.View>
            <Text style={styles.placedTitle}>Order placed</Text>
            <Text style={styles.placedSub}>
              {isTakeaway ? (pickupToken ?? orderLabel) : `Table T${tableNum}`} · ₹{placed.amount.toFixed(0)}
            </Text>
            {placed.invoice && (
              <Text style={[styles.placedInvoice, !placed.invoice.ok && styles.placedInvoiceFailed]}>
                {placed.invoice.text}
              </Text>
            )}
            <Text style={styles.placedHint}>{isTakeaway ? 'Opening payment collection…' : 'Opening the bill…'}</Text>
          </Animated.View>
        </View>
      </View>
    );
  }

  // ── UI ─────────────────────────────────────────────────────────────────────

  // ── Shared bits, hoisted so the phone and tablet-landscape layouts reuse the
  //    exact same offer nudge / search input / footer without duplication. ──

  const offerNudgeJsx = nudgeMounted && lastNudge.current && (
    <Animated.View
      style={{
        overflow: 'hidden',
        opacity: offerSectionAnim,
        maxHeight: offerSectionAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 140] }),
        transform: [{ translateY: offerSectionAnim.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }],
      }}
    >
      <Animated.View
        style={[
          styles.offerBar,
          {
            backgroundColor: offerUnlockAnim.interpolate({ inputRange: [0, 1], outputRange: [QuinckleColors.primarySoft, QuinckleColors.successSoft] }),
            borderColor: offerUnlockAnim.interpolate({ inputRange: [0, 1], outputRange: [QuinckleColors.primarySoftBorder, QuinckleColors.successBorder] }),
          },
        ]}
      >
        <View style={styles.offerBarRow}>
          <Ionicons
            name={lastNudge.current.unlocked ? 'checkmark-circle' : 'pricetag'}
            size={14}
            color={lastNudge.current.unlocked ? QuinckleColors.success : QuinckleColors.primary}
          />
          <Text style={styles.offerBarText} numberOfLines={1}>
            {lastNudge.current.text ?? (lastNudge.current.unlocked
              ? `${lastNudge.current.reward} unlocked — ${lastNudge.current.name}`
              : `Add ₹${lastNudge.current.remaining} more to unlock ${lastNudge.current.reward}`)}
          </Text>
          {lastNudge.current.add && (
            <TouchableOpacity
              style={styles.offerAddBtn}
              activeOpacity={0.8}
              accessibilityLabel="Add the free item"
              onPress={() => {
                const add = lastNudge.current?.add;
                if (add) setCart(prev => ({ ...prev, [add.itemId]: (prev[add.itemId] ?? 0) + add.qty }));
              }}
            >
              <Ionicons name="add" size={13} color="#fff" />
              <Text style={styles.offerAddText}>Add free</Text>
            </TouchableOpacity>
          )}
        </View>
        <View style={styles.offerTrack}>
          <Animated.View
            style={[
              styles.offerFill,
              {
                width: offerProgressAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'], extrapolate: 'clamp' }),
                backgroundColor: offerUnlockAnim.interpolate({ inputRange: [0, 1], outputRange: [QuinckleColors.primary, QuinckleColors.success] }),
              },
            ]}
          />
        </View>
      </Animated.View>
    </Animated.View>
  );

  const searchBarJsx = (
    <View style={styles.searchBar}>
      <Ionicons name="search" size={15} color={QuinckleColors.textMuted} />
      <TextInput
        style={styles.searchInput}
        placeholder="Search menu…"
        placeholderTextColor={QuinckleColors.textMuted}
        value={search}
        onChangeText={setSearch}
        returnKeyType="search"
      />
      {search.length > 0 && (
        <TouchableOpacity onPress={() => setSearch('')} hitSlop={8}>
          <Ionicons name="close-circle" size={15} color={QuinckleColors.textMuted} />
        </TouchableOpacity>
      )}
    </View>
  );

  const footerJsx = footerMounted && (
    // The outer layer animates and holds the Hand over bump; the visible bar
    // is the panel inside it. The bump needs a strip ABOVE the bar that still
    // belongs to this view: Android never delivers a touch to the part of a
    // child that pokes outside its parent, so a bump drawn over the bar's top
    // edge would be half dead. box-none lets taps on the empty strip fall
    // through to the menu behind it.
    <Animated.View
      pointerEvents="box-none"
      style={{
        opacity: footerAnim,
        transform: [{ translateY: footerAnim.interpolate({ inputRange: [0, 1], outputRange: [56, 0] }) }],
      }}
    >
      {canAutoHandover && (
        <>
          <View pointerEvents="none" style={styles.bumpStrip} />
          {/* The bar-coloured disc whose top half is the bump's outline; the
              panel below paints over its bottom half. */}
          <View pointerEvents="none" style={styles.bumpSocket} />
        </>
      )}
    <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.sm }]}>
      {/* A failed placement shows here while the customer sheet is closed —
          the sheet shows its own copy. Tap to dismiss. */}
      {coError && !contactOpen ? (
        <TouchableOpacity
          style={[styles.footerError, canAutoHandover && { marginRight: BUMP_SOCKET }]}
          onPress={() => setCoError(null)}
          activeOpacity={0.85}
        >
          <Ionicons name="alert-circle" size={14} color={QuinckleColors.danger} />
          <Text style={styles.footerErrorText} numberOfLines={2}>{coError}</Text>
        </TouchableOpacity>
      ) : null}
      {isTakeaway && (
        <View style={styles.paymentBar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.paymentChipRow}
          style={[styles.paymentChipScroll, canAutoHandover && styles.paymentChipScrollBump]}
          keyboardShouldPersistTaps="handled"
        >
          {PAYMENT_METHODS.map((m) => {
            const on = paymentMethod === m.key;
            // Split and Due need numbers first — the chip opens the sheet that
            // takes them (and re-opens it, filled in, to edit).
            const label =
              m.key === 'SPLIT' && splitDetails && on ? `Split · ₹${splitDetails.cash}+₹${splitDetails.upi}`
              : m.key === 'DUE' && dueDetails && on ? `Due · ₹${Math.max(0, Math.round(cartTotal - dueDetails.paidNow))}`
              : m.label;
            return (
              <TouchableOpacity
                key={m.key}
                style={[styles.paymentChip, on && styles.paymentChipOn]}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  if (m.key === 'UPI') setUpiSheetOpen(true);
                  else if (m.key === 'SPLIT') setSplitSheetOpen(true);
                  else if (m.key === 'DUE') setDueSheetOpen(true);
                  else setPaymentMethod(m.key);
                }}
                activeOpacity={0.75}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
              >
                <Ionicons name={m.icon} size={13} color={on ? '#fff' : QuinckleColors.primary} />
                <Text style={[styles.paymentChipText, on && styles.paymentChipTextOn]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        </View>
      )}
      <View style={styles.footerMainRow}>
        <View style={styles.footerLeft}>
          {/* Adjust bill and customer, side by side — both optional. The bill
              breakdown is the chevron on the total. */}
          <View style={styles.footerIconPair}>
            <TouchableOpacity
              style={styles.footerIconBtn}
              onPress={() => { void openAdjustBill(); }}
              disabled={adjustBusy}
              activeOpacity={0.7}
              accessibilityLabel="Adjust bill"
            >
              {adjustBusy
                ? <Spinner size="small" color={QuinckleColors.primary} />
                : <Ionicons name="options" size={18} color={QuinckleColors.primary} />}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.footerIconBtn}
              onPress={() => setContactOpen(true)}
              activeOpacity={0.7}
              accessibilityLabel="Customer name and phone"
            >
              <Ionicons name="person-circle" size={22} color={QuinckleColors.primary} />
              {(coPhone || coName.trim()) ? <View style={styles.footerIconDot} /> : null}
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.footerTotalBtn}
            onPress={() => setReviewOpen(true)}
            activeOpacity={0.7}
            accessibilityLabel="Show bill details"
          >
            <View>
              <Text style={styles.footerCount} numberOfLines={1}>
                {cartCount} item{cartCount !== 1 ? 's' : ''}{heldLabel ? ` · ${heldLabel}` : ''}
              </Text>
              <Text style={styles.footerTotal}>₹{cartTotal.toFixed(0)}</Text>
            </View>
            <Ionicons name="chevron-up" size={16} color={QuinckleColors.textSecondary} style={styles.footerChevron} />
          </TouchableOpacity>
        </View>
        <TouchableOpacity
          style={[styles.placeBtn, coSubmitting && { opacity: 0.7 }]}
          onPress={confirmAndPlace}
          disabled={coSubmitting}
          activeOpacity={0.85}
        >
          {coSubmitting
            ? <Spinner size="small" color="#fff" />
            : <Text style={styles.placeBtnText}>
                {isTakeaway && paymentMethod !== 'PENDING' ? 'Place & Collect' : 'Place Order'}
              </Text>}
        </TouchableOpacity>
      </View>
    </View>
      {canAutoHandover && (
        <>
          <TouchableOpacity
            style={[styles.bumpBtn, autoHandover ? styles.bumpBtnOn : styles.bumpBtnOff]}
            onPress={toggleAutoHandover}
            disabled={coSubmitting}
            activeOpacity={0.8}
            hitSlop={6}
            accessibilityRole="switch"
            accessibilityState={{ checked: autoHandover }}
            accessibilityLabel="Hand over after payment"
          >
            <Ionicons
              name="bag-check-outline"
              size={19}
              color={autoHandover ? '#fff' : QuinckleColors.textSecondary}
            />
          </TouchableOpacity>
          <Text
            pointerEvents="none"
            style={[styles.bumpCaption, { color: autoHandover ? QuinckleColors.success : QuinckleColors.textSecondary }]}
          >
            Hand over
          </Text>
        </>
      )}
    </Animated.View>
  );

  // Opened from the bottom bar's Adjust bill button; mounted on the screen.
  const adjustBillSheetJsx = (
    <BottomSheet
      visible={adjustSheetOpen}
      onClose={() => setAdjustSheetOpen(false)}
      dismissible={false}
      disableInternalScroll
      maxHeightRatio={0.88}
    >
      {adjustSheetOpen && adjustSessionId ? (
        <AdjustBillForm
          embedded
          preOrder={pendingStart === '1'}
          held={holdsAdjustments ? heldAdjust : null}
          onHold={holdsAdjustments ? setHeldAdjust : undefined}
          sessionId={adjustSessionId}
          subtitle={isTakeaway ? `New ${orderLabel} order` : `Table T${tableNum}`}
          billTotal={billPreview?.projected.total ?? cartTotal}
          onClose={() => setAdjustSheetOpen(false)}
          onSaved={() => setPreviewRefreshKey((k) => k + 1)}
        />
      ) : null}
    </BottomSheet>
  );

  const cartReviewJsx = (
    <CartReviewSheet
      visible={reviewOpen && cartLines.length > 0}
      onClose={() => setReviewOpen(false)}
      isWide={isWide}
      lines={cartLines}
      total={cartTotal}
      onInc={addToCart}
      onDec={removeFromCart}
      onCheckout={() => { setReviewOpen(false); void confirmAndPlace(); }}
      ctaLabel={isTakeaway && paymentMethod !== 'PENDING' ? 'Place & Collect' : 'Place Order'}
      bill={showBillPreview ? { data: billPreview, state: billPreviewState } : undefined}
      heldNote={heldLabel ? `Added when the order is placed: ${heldLabel}` : undefined}
    />
  );

  const guestSheetJsx = (
    <GuestSheet
      visible={contactOpen}
      onClose={() => setContactOpen(false)}
      isWide={isWide}
      phone={coPhone}
      name={coName}
      onPhoneChange={(v) => { setCoError(null); void onCoPhoneChange(v); }}
      onNameChange={setCoName}
      looking={coLooking}
      found={coFound}
      lookupFailed={coLookupFailed}
      visits={coVisits}
      member={coMember}
      error={coError}
      offers={coOffers}
      onOffersChange={(yes) => setCoOffers(yes ? 'yes' : 'none')}
    />
  );

  const paymentSheetsJsx = isTakeaway ? (
    <>
      <UpiPaymentSheet
        visible={upiSheetOpen}
        onClose={() => setUpiSheetOpen(false)}
        isWide={isWide}
        total={cartTotal}
        restaurantId={staffInfo?.restaurantId}
        onConfirm={() => setPaymentMethod('UPI')}
      />
      <SplitPaymentSheet
        visible={splitSheetOpen}
        onClose={() => setSplitSheetOpen(false)}
        isWide={isWide}
        total={cartTotal}
        initialCash={splitDetails?.cash ?? null}
        onConfirm={(cash, upi) => { setSplitDetails({ cash, upi }); setPaymentMethod('SPLIT'); }}
      />
      <DuePaymentSheet
        visible={dueSheetOpen}
        onClose={() => setDueSheetOpen(false)}
        isWide={isWide}
        total={cartTotal}
        initial={dueDetails}
        fallbackPhone={coPhone}
        fallbackName={coName}
        onConfirm={(details) => { setDueDetails(details); setPaymentMethod('DUE'); }}
      />
    </>
  ) : null;

  const headerJsx = (
    <View style={styles.header}>
      <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} activeOpacity={0.7}>
        <Ionicons name="chevron-back" size={20} color={QuinckleColors.textPrimary} />
      </TouchableOpacity>
      <View style={{ flex: 1 }}>
        <Text style={styles.headerTitle}>{isTakeaway ? `New ${orderLabel} Order` : 'Add Items'}</Text>
        <Text style={[styles.headerSub, isTakeaway && { color: QuinckleColors.primary, fontWeight: '700' }]}>
          {isTakeaway ? `${orderLabel.toUpperCase()}${pickupToken ? ` · ${pickupToken}` : ''}` : `Table T${tableNum}`}
        </Text>
      </View>
      {cartCount > 0 && (
        <View style={styles.cartBadge}>
          <Text style={styles.cartBadgeText}>{cartCount} item{cartCount !== 1 ? 's' : ''}</Text>
        </View>
      )}
    </View>
  );

  const emptyJsx = (
    <View style={styles.empty}>
      <Ionicons name="search-outline" size={32} color={QuinckleColors.textMuted} />
      <Text style={styles.emptyText}>
        {menuItems.length === 0 ? 'No items available' : 'No items match your search'}
      </Text>
    </View>
  );

  // ── Tablet-landscape "full POS" layout: category rail on the left, a grid of
  //    square item cards on the right (multi-column, like a till). ──
  if (isWide) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        {headerJsx}
        {offerNudgeJsx}

        <View style={styles.wideRow}>
          {/* Category rail */}
          <View style={styles.rail}>
            <View style={styles.railSearch}>{searchBarJsx}</View>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingVertical: Spacing.sm }}>
              {menuCategories.map(cat => {
                const active = activeCategory === cat;
                return (
                  <TouchableOpacity
                    key={cat}
                    style={[styles.railItem, active && styles.railItemActive]}
                    onPress={() => setActiveCategory(cat)}
                    activeOpacity={0.75}
                  >
                    <View style={[styles.railAccent, active && styles.railAccentActive]} />
                    <Text
                      style={[styles.railText, active && styles.railTextActive]}
                      numberOfLines={2}
                    >
                      {cat}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          <View style={styles.wideDivider} />

          {/* Item grid */}
          <View style={styles.wideRightPane}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
              keyboardVerticalOffset={0}
            >
              {isMenuLoading ? (
                <LogoLoader label="Loading the menu" style={{ marginTop: Spacing.huge }} />
              ) : filteredItems.length === 0 ? (
                emptyJsx
              ) : (
                <FlatList
                  key={`grid-${gridColumns}`}
                  data={gridData}
                  keyExtractor={item => item.id}
                  renderItem={renderCard}
                  numColumns={gridColumns}
                  columnWrapperStyle={{ gap: Spacing.md }}
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{
                    padding: Spacing.xl,
                    gap: Spacing.md,
                    paddingBottom: footerMounted ? 110 + (canAutoHandover ? BUMP_STRIP : 0) : Spacing.xxl,
                  }}
                />
              )}
              {footerJsx}
            </KeyboardAvoidingView>
          </View>
        </View>

        {/* ── Modifier sheet ── */}
        <ModifierSheet
          item={modifierItem}
          pending={pendingMods}
          onToggle={handleToggleMod}
          onConfirm={handleConfirmMods}
          onCancel={() => setModifierItem(null)}
        />

        {/* ── Cart review (right-side drawer on tablet-landscape) ── */}
        {cartReviewJsx}
        {adjustBillSheetJsx}
        {guestSheetJsx}
        {paymentSheetsJsx}
        {noteSheetJsx}
        <PlacingOrderOverlay job={placingJob} />
      </View>
    );
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>

      {/* ── Header ── */}
      {headerJsx}

      {/* ── Offer progress nudge ── */}
      {offerNudgeJsx}

      {/* ── Search + Category dropdown ── */}
      <View style={styles.searchRow}>
        {searchBarJsx}

        {/* Category dropdown trigger */}
        <TouchableOpacity
          style={styles.catDropTrigger}
          onPress={() => setCatDropOpen(true)}
          activeOpacity={0.8}
        >
          <Text style={styles.catDropLabel} numberOfLines={1}>
            {activeCategory === 'All' ? 'All' : activeCategory}
          </Text>
          <Ionicons name="chevron-down" size={12} color={QuinckleColors.textSecondary} />
        </TouchableOpacity>
      </View>

      {/* ── Category dropdown modal ──
          A venue can have 40+ categories, so the sheet is capped at 70% of the
          window and the list scrolls inside it. The backdrop sits behind the
          menu (rather than wrapping it) so taps on the menu's own padding
          don't dismiss it and the list keeps its scroll gestures. */}
      <Modal visible={catDropOpen} transparent animationType="fade" onRequestClose={() => setCatDropOpen(false)}>
        <View style={styles.dropBackdrop}>
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => setCatDropOpen(false)}
          />
          <View style={[styles.dropMenu, { maxHeight: Math.max(240, height * 0.7) }]}>
            <View style={styles.dropHeader}>
              <Text style={styles.dropTitle}>Category</Text>
              <TouchableOpacity onPress={() => setCatDropOpen(false)} hitSlop={10}>
                <Ionicons name="close" size={18} color={QuinckleColors.textMuted} />
              </TouchableOpacity>
            </View>
            <ScrollView
              style={styles.dropScroll}
              contentContainerStyle={styles.dropScrollContent}
              showsVerticalScrollIndicator
              bounces={false}
              keyboardShouldPersistTaps="handled"
            >
              {menuCategories.map(cat => (
                <TouchableOpacity
                  key={cat}
                  style={[styles.dropItem, activeCategory === cat && styles.dropItemActive]}
                  onPress={() => { setActiveCategory(cat); setCatDropOpen(false); }}
                  activeOpacity={0.75}
                >
                  <Text
                    style={[styles.dropItemText, activeCategory === cat && styles.dropItemTextActive]}
                    numberOfLines={2}
                  >
                    {cat}
                  </Text>
                  {activeCategory === cat && (
                    <Ionicons name="checkmark" size={15} color={QuinckleColors.primary} />
                  )}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ── List (KeyboardAvoidingView keeps footer visible when keyboard opens) ── */}
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={0}
      >
        {isMenuLoading ? (
          <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={styles.gridSkeleton}>
            {Array.from({ length: gridColumns * 3 }).map((_, i) => (
              <View key={i} style={{ width: `${100 / gridColumns - 3}%` }}><CardSkeleton /></View>
            ))}
          </ScrollView>
        ) : filteredItems.length === 0 ? (
          emptyJsx
        ) : (
          <FlatList
            key={`grid-${gridColumns}`}
            data={gridData}
            keyExtractor={item => item.id}
            renderItem={renderCard}
            numColumns={gridColumns}
            columnWrapperStyle={{ gap: Spacing.sm + 2 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={gridColumns * 4}
            windowSize={7}
            contentContainerStyle={{
              paddingHorizontal: Spacing.lg,
              paddingTop: Spacing.sm,
              gap: Spacing.sm + 2,
              paddingBottom: footerMounted ? 100 + (canAutoHandover ? BUMP_STRIP : 0) : Spacing.xxl,
            }}
          />
        )}

        {/* ── Footer CTA — springs up, fades out smoothly ── */}
        {footerJsx}
      </KeyboardAvoidingView>

      {/* ── Modifier sheet ── */}
      <ModifierSheet
        item={modifierItem}
        pending={pendingMods}
        onToggle={handleToggleMod}
        onConfirm={handleConfirmMods}
        onCancel={() => setModifierItem(null)}
      />

      {/* ── Cart review (bottom sheet on phone) ── */}
      {cartReviewJsx}
      {adjustBillSheetJsx}
      {guestSheetJsx}
      {paymentSheetsJsx}
      {noteSheetJsx}
      <PlacingOrderOverlay job={placingJob} />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: QuinckleColors.background },

  // Header
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md, gap: Spacing.md },
  backBtn: { width: 38, height: 38, borderRadius: Radius.md, backgroundColor: QuinckleColors.surfaceMuted, borderWidth: 1, borderColor: QuinckleColors.border, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...Typography.subtitle, color: QuinckleColors.textPrimary },
  headerSub: { ...Typography.micro, color: QuinckleColors.textMuted, marginTop: 1 },
  cartBadge: { backgroundColor: QuinckleColors.primarySoft, borderRadius: Radius.pill, paddingHorizontal: Spacing.md, paddingVertical: 4, borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder },
  cartBadgeText: { ...Typography.micro, color: QuinckleColors.primary, fontWeight: '700' },

  // Offer progress nudge
  offerBar: {
    marginHorizontal: Spacing.xl,
    marginBottom: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm + 2,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: QuinckleColors.primarySoftBorder,
    backgroundColor: QuinckleColors.primarySoft,
    gap: 8,
  },
  offerBarRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  offerBarText: { ...Typography.caption, color: QuinckleColors.textPrimary, fontWeight: '600', flex: 1 },
  offerAddBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingHorizontal: Spacing.md, paddingVertical: 6,
    borderRadius: Radius.pill, backgroundColor: QuinckleColors.success,
  },
  offerAddText: { ...Typography.micro, color: '#fff', fontWeight: '700' },
  offerTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: QuinckleColors.surfaceMuted,
    overflow: 'hidden',
  },
  offerFill: {
    height: '100%',
    borderRadius: 3,
  },

  // Tablet-landscape two-pane POS layout
  wideRow: { flex: 1, flexDirection: 'row' },
  rail: { width: RAIL_WIDTH, paddingLeft: Spacing.md },
  railSearch: { flexDirection: 'row', paddingRight: Spacing.md, paddingTop: Spacing.sm, paddingBottom: Spacing.sm },
  railItem: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingVertical: 12, paddingRight: Spacing.md, borderRadius: Radius.md, marginBottom: 2,
  },
  railItemActive: { backgroundColor: QuinckleColors.primarySoft },
  railAccent: { width: 3, height: 20, borderRadius: 2, backgroundColor: 'transparent' },
  railAccentActive: { backgroundColor: QuinckleColors.primary },
  railText: { ...Typography.body, color: QuinckleColors.textSecondary, fontWeight: '500', flex: 1 },
  railTextActive: { color: QuinckleColors.primary, fontWeight: '700' },
  wideDivider: { width: 1, backgroundColor: QuinckleColors.border, marginHorizontal: Spacing.sm },
  wideRightPane: { flex: 1 },

  // Search row
  searchRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.xl, marginBottom: Spacing.md, gap: Spacing.sm },
  searchBar: { flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.border, paddingHorizontal: Spacing.md, height: 44, gap: Spacing.sm },
  searchInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 14 },
  catDropTrigger: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.border, paddingHorizontal: Spacing.md, height: 44, minWidth: 72, maxWidth: 100 },
  catDropLabel: { ...Typography.micro, color: QuinckleColors.textPrimary, fontWeight: '600', flex: 1 },

  // Category dropdown
  dropBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: Spacing.xl },
  dropMenu: { width: '85%', maxWidth: 460, backgroundColor: QuinckleColors.surface, borderRadius: Radius.xl, borderWidth: 1, borderColor: QuinckleColors.border, overflow: 'hidden' },
  dropHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.borderSubtle },
  dropTitle: { ...Typography.label, color: QuinckleColors.textMuted },
  // flexShrink lets the list give way to the menu's maxHeight instead of
  // overflowing it (RN children don't shrink by default).
  dropScroll: { flexGrow: 0, flexShrink: 1 },
  dropScrollContent: { paddingVertical: Spacing.sm },
  dropItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, borderRadius: Radius.md, marginHorizontal: Spacing.sm },
  dropItemActive: { backgroundColor: QuinckleColors.primarySoft },
  dropItemText: { ...Typography.body, color: QuinckleColors.textSecondary, flexShrink: 1 },
  dropItemTextActive: { color: QuinckleColors.primary, fontWeight: '600' },

  // Item row
  itemRow: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: Spacing.xl, paddingVertical: Spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.borderSubtle, gap: Spacing.md },
  itemImg: { width: 76, height: 76, borderRadius: Radius.md, backgroundColor: QuinckleColors.surfaceElevated, flexShrink: 0 },
  itemImgPlaceholder: { width: 76, height: 76, borderRadius: Radius.md, backgroundColor: QuinckleColors.surfaceElevated, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  itemInfo: { flex: 1, gap: 5 },
  itemName: { ...Typography.body, color: QuinckleColors.textPrimary, fontWeight: '600', lineHeight: 20 },
  itemMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  catChip: { backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.pill, paddingHorizontal: 7, paddingVertical: 2 },
  catChipText: { fontSize: 10, fontWeight: '600', color: QuinckleColors.textTertiary },
  optionsLabel: { fontSize: 10, fontWeight: '600', color: QuinckleColors.primary },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  price: { fontSize: 16, fontWeight: '700', color: QuinckleColors.primary, letterSpacing: -0.3 },
  originalPrice: { fontSize: 13, color: QuinckleColors.textMuted, textDecorationLine: 'line-through' },
  discountBadge: { backgroundColor: QuinckleColors.successSoft, borderRadius: Radius.pill, paddingHorizontal: 6, paddingVertical: 2, borderWidth: 1, borderColor: QuinckleColors.successBorder },
  discountText: { fontSize: 10, fontWeight: '700', color: QuinckleColors.success },
  modSummary: { fontSize: 11, color: QuinckleColors.textMuted, fontStyle: 'italic' },

  // Note toggle + input
  noteToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  noteToggleText: { fontSize: 11, color: QuinckleColors.textMuted, fontWeight: '500' },
  noteSheetInput: { backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.border, paddingHorizontal: Spacing.md, paddingVertical: 12, color: QuinckleColors.textPrimary, fontSize: 15 },
  gridSkeleton: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: Spacing.sm + 2, paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm },
  noteInput: { marginTop: 6, backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.sm, borderWidth: 1, borderColor: QuinckleColors.border, paddingHorizontal: Spacing.sm, paddingVertical: 6, color: QuinckleColors.textPrimary, fontSize: 12 },

  // Qty + Add
  qtyWrap: { alignItems: 'center', justifyContent: 'flex-start', paddingTop: 2, flexShrink: 0 },
  qtyControl: { flexDirection: 'row', alignItems: 'center', backgroundColor: QuinckleColors.primarySoft, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder, overflow: 'hidden' },
  qtyBtn: { width: 30, height: 34, alignItems: 'center', justifyContent: 'center' },
  qtyText: { ...Typography.body, color: QuinckleColors.primary, fontWeight: '700', minWidth: 18, textAlign: 'center' },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: QuinckleColors.primarySoft, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder, paddingHorizontal: Spacing.md, height: 34 },
  addBtnText: { fontSize: 13, color: QuinckleColors.primary, fontWeight: '700' },

  // Empty
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md, paddingVertical: Spacing.huge },
  emptyText: { ...Typography.caption, color: QuinckleColors.textMuted },

  // Footer
  footer: { backgroundColor: QuinckleColors.surface, borderTopWidth: 1, borderTopColor: QuinckleColors.border, paddingHorizontal: Spacing.xl, paddingTop: Spacing.md },
  footerMainRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  paymentBar: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.sm },
  paymentChipScroll: { flex: 1 },
  // Clears the Hand over bump, which sinks into this row at the right.
  paymentChipScrollBump: { marginRight: BUMP_SOCKET + Spacing.sm },

  // Hand over bump (takeaway): a round button half-sunk into the bar's top
  // edge. BUMP_STRIP is the transparent band above the bar it rises into.
  bumpStrip: { height: BUMP_STRIP },
  bumpSocket: {
    position: 'absolute', top: 0, right: BUMP_RIGHT,
    width: BUMP_SOCKET, height: BUMP_SOCKET, borderRadius: BUMP_SOCKET / 2,
    backgroundColor: QuinckleColors.surface, borderWidth: 1, borderColor: QuinckleColors.border,
  },
  bumpBtn: {
    position: 'absolute', top: (BUMP_SOCKET - BUMP_BTN) / 2, right: BUMP_RIGHT + (BUMP_SOCKET - BUMP_BTN) / 2,
    width: BUMP_BTN, height: BUMP_BTN, borderRadius: BUMP_BTN / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  bumpBtnOn: { backgroundColor: QuinckleColors.success },
  bumpBtnOff: { backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 1, borderColor: QuinckleColors.border },
  bumpCaption: {
    position: 'absolute', top: BUMP_SOCKET - 4, right: BUMP_RIGHT - 6, width: BUMP_SOCKET + 12,
    textAlign: 'center', fontSize: 10, fontWeight: '700',
  },
  paymentChipRow: { flexDirection: 'row', gap: 6 },
  paymentChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 11, paddingVertical: 7, borderRadius: Radius.pill,
    borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder, backgroundColor: QuinckleColors.primarySoft,
  },
  paymentChipOn: { backgroundColor: QuinckleColors.primary, borderColor: QuinckleColors.primary },
  paymentChipText: { fontSize: 11, fontWeight: '700', color: QuinckleColors.primary },
  paymentChipTextOn: { color: '#fff' },
  footerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  footerIconPair: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  footerIconBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: QuinckleColors.primarySoft, borderWidth: 1, borderColor: QuinckleColors.primarySoftBorder,
    alignItems: 'center', justifyContent: 'center',
  },
  // Says "a customer is attached" without opening the sheet.
  footerIconDot: {
    position: 'absolute', top: -1, right: -1, width: 9, height: 9, borderRadius: 5,
    backgroundColor: QuinckleColors.success, borderWidth: 1.5, borderColor: QuinckleColors.surface,
  },
  footerError: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    marginBottom: Spacing.sm, paddingVertical: 8, paddingHorizontal: 12, borderRadius: Radius.pill,
    backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 1, borderColor: QuinckleColors.danger,
  },
  footerErrorText: { ...Typography.caption, color: QuinckleColors.danger, flexShrink: 1 },
  footerTotalBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  footerChevron: { marginTop: 10 },
  footerCount: { ...Typography.micro, color: QuinckleColors.textSecondary },
  footerTotal: { ...Typography.subtitle, color: QuinckleColors.textPrimary, marginTop: 1 },
  placeBtn: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: QuinckleColors.primary, paddingHorizontal: Spacing.xl, paddingVertical: 13, borderRadius: Radius.md },
  placeBtnText: { ...Typography.bodyStrong, color: '#fff' },

  // Guest details screen
  coScreenBody: { padding: Spacing.lg, paddingBottom: Spacing.xxl },
  coInputWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: QuinckleColors.surfaceElevated, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.border, height: 48, overflow: 'hidden' },
  coCode: { paddingHorizontal: 12, height: '100%', justifyContent: 'center' },
  coCodeText: { ...Typography.body, color: QuinckleColors.textSecondary, fontWeight: '600' },
  coDivider: { width: 1, height: '60%', backgroundColor: QuinckleColors.border },
  coInput: { flex: 1, color: QuinckleColors.textPrimary, fontSize: 15, paddingHorizontal: 12, height: '100%' },
  notFoundText: { fontSize: 12, color: QuinckleColors.textMuted, marginTop: 6, fontStyle: 'italic' },
  coErrorText: { fontSize: 12, color: QuinckleColors.danger, marginTop: 6 },
  crmCard: { marginTop: 14, backgroundColor: QuinckleColors.surface, borderRadius: Radius.lg, borderWidth: 1, borderColor: QuinckleColors.border, overflow: 'hidden' },
  crmRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16 },
  crmCol: { flex: 1 },
  crmDivider: { width: 1, height: 34, backgroundColor: QuinckleColors.border, marginHorizontal: 14 },
  crmLabel: { fontSize: 11, color: QuinckleColors.textSecondary, marginBottom: 3 },
  crmValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5 },
  crmValueNum: { fontSize: 20, fontWeight: '700', color: QuinckleColors.textPrimary },
  crmValueUnit: { fontSize: 12, color: QuinckleColors.textSecondary },
  crmMemberRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  crmMemberText: { fontSize: 14, fontWeight: '700', color: QuinckleColors.warning },
  crmNotMemberText: { fontSize: 13, color: QuinckleColors.textSecondary },
  crmDiscountStrip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: QuinckleColors.warningSoft, borderTopWidth: 1, borderTopColor: QuinckleColors.warningBorder, paddingVertical: 8, paddingHorizontal: 16 },
  crmDiscountText: { fontSize: 12, fontWeight: '600', color: QuinckleColors.warning },
  coConfirm: { backgroundColor: QuinckleColors.success, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
  coConfirmText: { ...Typography.bodyStrong, color: '#fff' },

  // Modifier sheet
  modGroup: { paddingHorizontal: Spacing.xl, marginBottom: Spacing.lg },
  modGroupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: Spacing.md },
  modGroupName: { ...Typography.caption, color: QuinckleColors.textPrimary, fontWeight: '700' },
  modGroupHint: { ...Typography.micro, color: QuinckleColors.textMuted },
  modOption: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.md, paddingHorizontal: Spacing.md, borderRadius: Radius.md, marginBottom: 4, backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 1, borderColor: QuinckleColors.border },
  modOptionActive: { backgroundColor: QuinckleColors.primarySoft, borderColor: QuinckleColors.primarySoftBorder },
  modCheck: { width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: QuinckleColors.borderStrong, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  modCheckActive: { borderColor: QuinckleColors.primary, backgroundColor: QuinckleColors.primary },
  modOptionName: { ...Typography.body, color: QuinckleColors.textPrimary, flex: 1 },
  modAdj: { ...Typography.caption, color: QuinckleColors.textSecondary },
  modConfirmBtn: { marginHorizontal: Spacing.xl, marginTop: Spacing.sm, marginBottom: Spacing.md, backgroundColor: QuinckleColors.primary, borderRadius: Radius.lg, paddingVertical: Spacing.lg, alignItems: 'center' },
  modConfirmText: { ...Typography.bodyStrong, color: '#fff' },

  // Order-placed confirmation — takes over the guest-details screen in place
  placedScreenWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  placedCard: { alignItems: 'center', gap: 8, paddingHorizontal: Spacing.xl },
  placedIcon: { width: 72, height: 72, borderRadius: 36, backgroundColor: QuinckleColors.success, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  placedTitle: { ...Typography.title, color: QuinckleColors.textPrimary, fontWeight: '800' },
  placedSub: { ...Typography.body, color: QuinckleColors.textSecondary },
  placedHint: { ...Typography.caption, color: QuinckleColors.textTertiary, marginTop: 6 },
  placedInvoice: { ...Typography.caption, color: QuinckleColors.success, fontWeight: '600', marginTop: 8, textAlign: 'center' },
  placedInvoiceFailed: { color: QuinckleColors.danger },
});
