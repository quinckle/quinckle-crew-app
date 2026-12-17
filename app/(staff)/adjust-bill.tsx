/**
 * Adjust bill — party size, the charges a biller types per order (container,
 * delivery), the tip, and who the tip is for.
 *
 * A screen rather than a sheet. It is a form with four to six number fields and
 * a keyboard open over most of them; a sheet that tall is a screen wearing a
 * grabber, and a half-typed bill is not something to lose to an accidental
 * downward swipe. Back is guarded instead, which a sheet could not do.
 *
 * The tip's staff list lives behind one row (AssignTipSheet): it is the longest
 * block on the form and the least often touched, since most bills have no tip.
 *
 * Deliberately NO "new total" on screen. Charges carry their own tax treatment
 * — a ₹40 container can land as ₹44.80 — and re-deriving that here is how the
 * client and the server drift apart. The header shows the bill as it stands;
 * the true new total comes from the re-read after Save.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { Stack, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { crewSessions, type BillBreakdown, type HeldAdjustments } from '../../services/api';
import { splitBillTax } from '../../services/billTax';
import { QuinckleColors, Radius, Spacing, Typography } from '../../constants/Colors';
import { ThemedDialog } from '../../components/ui/themed-dialog';
import { AssignTipSheet, type Allocation, type Staff } from '../../components/ui/AssignTipSheet';
import { StaffAvatar } from '../../components/ui/StaffAvatar';
import { Skeleton } from '../../components/ui/Skeleton';
import { ReasonChips } from '../../components/ui/ReasonSheet';
import { useManagerApproval } from '../../components/ui/ManagerPinSheet';
import {
  EXEMPTION_REASONS,
  isReasonComplete,
  toReasonPayload,
  wouldZeroBill,
} from '../../constants/adjustmentReasons';

type VariableCharge = {
  id: string;
  name: string;
  amount: number | null;
  taxTreatment: 'FOLLOW_ITEMS' | 'FIXED_RATE' | 'EXEMPT';
  taxRatePercent: number | null;
  includesTax: boolean | null;
};

/** What the number the biller is about to type will mean on the bill. */
function taxHint(c: VariableCharge): string {
  if (c.taxTreatment === 'EXEMPT') return 'No GST';
  const incl = c.includesTax === true ? 'incl. GST' : c.includesTax === false ? '+ GST' : null;
  if (c.taxTreatment === 'FIXED_RATE' && c.taxRatePercent != null) {
    return incl ? `GST ${c.taxRatePercent}% · ${incl}` : `GST ${c.taxRatePercent}%`;
  }
  return incl ? `GST follows the food · ${incl}` : 'GST follows the food';
}

const money = (v: string) => v.replace(/[^0-9.]/g, '');

/**
 * Loading state shaped like the form it becomes — same gutter, same 48pt field
 * heights, same section rhythm — so nothing jumps when the data lands. A
 * spinner here would say "wait" without saying what for, on a screen that
 * arrives mid-lift and is mostly chrome the crew already knows.
 *
 * Charge count is unknown until the fetch returns; two is the common shape
 * (container, delivery) and guessing low avoids a collapse on arrival.
 */
function FormSkeleton() {
  const field = (key: string, labelWidth: number, hintWidth: number) => (
    <View key={key} style={s.field}>
      <View style={s.rowHead}>
        <Skeleton width={labelWidth} height={12} radius={4} />
        <Skeleton width={hintWidth} height={10} radius={4} />
      </View>
      <Skeleton width="100%" height={48} radius={Radius.md} />
    </View>
  );

  return (
    <View style={[s.scroll, { flex: 1 }]}>
      <Skeleton width={72} height={10} radius={4} style={{ marginTop: Spacing.xl, marginBottom: Spacing.md }} />
      {field('a', 78, 96)}
      <Skeleton width="88%" height={10} radius={4} style={{ marginTop: 2, marginBottom: Spacing.lg }} />
      {field('b', 68, 118)}
      {field('c', 58, 52)}

      <Skeleton width={40} height={10} radius={4} style={{ marginTop: Spacing.xl, marginBottom: Spacing.md }} />
      {field('d', 62, 74)}
    </View>
  );
}


type PreviewShape = {
  current: { subtotal: number; discount: number; total: number };
  projected: {
    subtotal: number; discount: number; chargesTotal: number;
    taxAmount: number; tip: number; roundOff?: number; total: number;
  };
  taxLines: { rate: number; taxableValue: number; amount: number; cgst: number; sgst: number }[];
  chargeLines: { id: string; name: string; amount: number }[];
  delta: number;
};

const rupees = (n: number, paise = false) =>
  `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: paise ? 2 : 0,
    maximumFractionDigits: paise ? 2 : 0,
  })}`;

/**
 * The bill as it would be, every line of it, priced by the server.
 *
 * Nothing here is computed — each figure is read straight off the preview
 * response, which came from the same engine that will price the save. The one
 * thing this component decides is which lines to mark as changed, and that is
 * a property of the form, not of the money.
 *
 * It dims rather than disappears while a fresh projection is in flight: a total
 * that blinks out on every keystroke is worse than one that is briefly a
 * keystroke behind, and Save never trusts this figure anyway.
 */
function ProjectedBill({
  preview, stale, changed,
}: {
  preview: PreviewShape;
  stale: boolean;
  changed: { discount: boolean; tip: boolean; charges: Set<string> };
}) {
  const b = preview.projected;
  const taxLines = preview.taxLines.filter((l) => l.amount > 0 || l.cgst > 0 || l.sgst > 0);
  const multiRate = taxLines.length > 1;
  const taxable = taxLines.reduce((n, l) => n + l.taxableValue, 0);
  const hasRoundOff = Math.abs(b.roundOff ?? 0) >= 0.005;
  // GST already inside the prices is not added, so it leaves the lines that
  // sum to the total and prints as a breakup under it (see billTax.ts).
  const taxSplit = splitBillTax({
    subtotal: b.subtotal, discount: b.discount, charges: b.chargesTotal,
    tip: b.tip, roundOff: b.roundOff, tax: b.taxAmount, total: b.total,
  });
  const taxIncluded = taxSplit.included > 0;
  const changeCount =
    (changed.discount ? 1 : 0) + (changed.tip ? 1 : 0) + changed.charges.size;

  const row = (
    key: string,
    label: string,
    value: string,
    opts?: { mark?: boolean; tone?: 'credit' | 'muted' },
  ) => (
    <View key={key} style={s.projRow}>
      <View style={s.projLabelWrap}>
        {opts?.mark ? <View style={s.projDot} /> : null}
        <Text style={[s.projLabel, opts?.tone === 'muted' && s.projMuted]} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={[
        s.projValue,
        opts?.tone === 'credit' && s.projCredit,
        opts?.tone === 'muted' && s.projMuted,
      ]}>{value}</Text>
    </View>
  );

  const gstRows = (tone?: 'muted') => (
    taxLines.length > 0 ? (
      <>
        {row('taxable', 'Taxable value', rupees(taxable, true), { tone })}
        {taxLines.map((l) => (
          <React.Fragment key={l.rate}>
            {row(
              `c${l.rate}`,
              multiRate ? `CGST ${l.rate / 2}% on ${rupees(l.taxableValue)}` : `CGST ${l.rate / 2}%`,
              rupees(l.cgst, true),
              { tone },
            )}
            {row(
              `s${l.rate}`,
              multiRate ? `SGST ${l.rate / 2}% on ${rupees(l.taxableValue)}` : `SGST ${l.rate / 2}%`,
              rupees(l.sgst, true),
              { tone },
            )}
          </React.Fragment>
        ))}
      </>
    ) : b.taxAmount > 0 ? (
      row('tax', 'Tax', rupees(b.taxAmount, true), { tone })
    ) : null
  );

  return (
    <>
      <View style={s.projHead}>
        <Text style={[s.section, { marginTop: 0, marginBottom: 0 }]}>Projected bill</Text>
        {changeCount > 0 && (
          <Text style={[s.projGroup, { marginBottom: 0, color: QuinckleColors.primary }]}>
            {changeCount} change{changeCount === 1 ? '' : 's'}
          </Text>
        )}
      </View>

      <View style={[s.projCard, stale && s.projStale]}>
        {row('subtotal', 'Subtotal', rupees(b.subtotal, true))}

        {b.discount > 0 && (
          <>
            <View style={s.projRule} />
            {row('discount', 'Discount', `−${rupees(b.discount, true)}`, {
              mark: changed.discount, tone: 'credit',
            })}
          </>
        )}

        {(preview.chargeLines.length > 0 || taxSplit.added > 0 || b.tip > 0 || hasRoundOff) && (
          <>
            <View style={s.projRule} />
            {preview.chargeLines.map((c) =>
              row(c.id, c.name, rupees(c.amount, true), { mark: changed.charges.has(c.id) }),
            )}

            {taxIncluded
              ? taxSplit.added > 0 && row('gstAdded', 'GST added', rupees(taxSplit.added, true))
              : gstRows()}

            {b.tip > 0 && row('tip', 'Tip', rupees(b.tip, true), { mark: changed.tip })}
            {hasRoundOff && row(
              'ro', 'Round off',
              `${(b.roundOff ?? 0) < 0 ? '−' : '+'}${rupees(Math.abs(b.roundOff ?? 0), true)}`,
              { tone: 'muted' },
            )}
          </>
        )}

        <View style={s.projTotalRule} />
        <View style={s.projRow}>
          <Text style={s.projTotalLabel}>Total payable</Text>
          <Text style={s.projTotalValue}>{rupees(b.total)}</Text>
        </View>
        {Math.abs(preview.delta) >= 0.005 && (
          <View style={s.projDeltaRow}>
            <Text style={s.projDeltaWas}>Now {rupees(preview.current.total)}</Text>
            <Text style={[
              s.projDelta,
              { color: preview.delta < 0 ? QuinckleColors.success : QuinckleColors.primary },
            ]}>
              {preview.delta < 0 ? '−' : '+'}{rupees(Math.abs(preview.delta))}
            </Text>
          </View>
        )}
        {taxIncluded && (
          <>
            <View style={s.projRule} />
            <Text style={s.projGroup}>{taxSplit.added > 0 ? 'GST breakup' : 'GST included in total'}</Text>
            {gstRows('muted')}
            {taxSplit.added > 0 && row('gstIncl', 'Already in prices', rupees(taxSplit.included, true), { tone: 'muted' })}
          </>
        )}
      </View>

      <View style={s.projFoot}>
        <Ionicons
          name={stale ? 'sync-outline' : 'shield-checkmark-outline'}
          size={14}
          color={QuinckleColors.textTertiary}
        />
        <Text style={s.projFootText}>
          {stale ? 'Re-pricing…' : 'Priced by the server, not worked out on this screen.'}
        </Text>
      </View>
    </>
  );
}

/**
 * The form itself, with no opinion about what is holding it.
 *
 * The route below wraps it in a pushed screen; the desktop table panel puts it
 * in a BottomSheet beside the ticket, the same way Swap table and Extend time
 * open there. Both get identical fields, validation and save order — the only
 * difference is what `onClose` means and whether there is a status bar to
 * clear.
 */
export function AdjustBillForm({
  sessionId,
  subtitle = '',
  billTotal = null,
  embedded = false,
  preOrder = false,
  held = null,
  onHold,
  onClose,
  onSaved,
}: {
  sessionId: string;
  /** "Table T02 · Rooftop", already joined by the caller. */
  subtitle?: string;
  /** The bill as it stands, for the header. */
  billTotal?: number | null;
  /** In a sheet: no status-bar inset, no route chrome, no slide to wait out. */
  embedded?: boolean;
  /**
   * Opened before this session has ever had an order (quinckle-crew-app's
   * order-menu.tsx, while still building a takeaway cart). Discount and tip
   * both land on an EXISTING order's row — there isn't one yet — so both
   * sections hide rather than let staff type into a field Save can never
   * write. Charges and party size are genuinely session-level (checkout-
   * pricing.service.ts reads them independent of any order), so those still
   * work and are what this mode is for.
   */
  preOrder?: boolean;
  /**
   * Pre-order only. When given, discount and tip are NOT hidden: Save hands
   * them back through `onHold` instead of writing them, and the host sends
   * them with placeOrder, which applies them once the order row exists
   * (services/api.ts HeldAdjustments). `held` is what is already held, so
   * reopening shows it. Charges and party size still save to the session.
   */
  held?: HeldAdjustments | null;
  onHold?: (held: HeldAdjustments | null) => void;
  /** Leave without saving — pop the route, or close the sheet. */
  onClose: () => void;
  /** Something was written, so the host should re-read the bill. */
  onSaved?: () => void;
}) {
  const insets = useSafeAreaInsets();
  // Pre-order with a host that holds discount/tip until the order is placed.
  const holdMode = preOrder && !!onHold;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [charges, setCharges] = useState<VariableCharge[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [covers, setCovers] = useState('');
  const [capacity, setCapacity] = useState<number | null>(null);
  const [tip, setTip] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  const [allocations, setAllocations] = useState<Allocation[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);

  const [discountType, setDiscountType] = useState<'PERCENT' | 'FLAT'>('FLAT');
  const [discountValue, setDiscountValue] = useState('');
  const [discountNote, setDiscountNote] = useState('');
  const [exemptCode, setExemptCode] = useState<string | null>(null);
  const [exemptText, setExemptText] = useState('');
  const { sheet: managerPinSheet, runWithApproval } = useManagerApproval();

  type Preview = {
    current: BillBreakdown;
    projected: BillBreakdown;
    taxLines: { rate: number; taxableValue: number; amount: number; cgst: number; sgst: number }[];
    chargeLines: { id: string; name: string; amount: number }[];
    delta: number;
    zeroesTheBill: boolean;
  };
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewing, setPreviewing] = useState(false);

  // The slide itself is the native stack's (see _layout.tsx) — it runs on the
  // UI thread, so nothing here can make it stutter. What CAN is mounting the
  // form mid-slide: charges, inputs and the staff list landing in one commit
  // while the screen is still moving. So the skeleton holds until the slide has
  // settled, even if the data came back first. The timer is a floor in case
  // transitionEnd never arrives (it is not guaranteed on every platform).
  // In a sheet there is no route transition to wait out — the sheet's own
  // spring is already running and the form is what it is lifting.
  const navigation = useNavigation();
  const [settled, setSettled] = useState(embedded);
  useEffect(() => {
    if (embedded) return;
    const fallback = setTimeout(() => setSettled(true), 450);
    const unsub = navigation.addListener('transitionEnd' as any, (e: any) => {
      if (!e?.data?.closing) setSettled(true);
    });
    return () => { clearTimeout(fallback); unsub(); };
  }, [navigation, embedded]);

  const [dialog, setDialog] = useState<{ title: string; message: string } | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  // What the server had on open, so Save can tell a real edit from an untouched
  // field and skip work that would needlessly re-price the session and void its
  // payment request.
  const loaded = useRef({ covers: '', tip: '', allocations: '', discount: '' });

  const allocKey = useCallback(
    (list: Allocation[]) =>
      JSON.stringify(
        list
          .filter((a) => a.amount > 0)
          .map((a) => [a.staffMemberId, a.amount] as [string, number])
          .sort(),
      ),
    [],
  );

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([crewSessions.getAdjustments(sessionId), crewSessions.getTip(sessionId)])
      .then(([adj, tp]) => {
        if (cancelled) return;
        const a = adj.data;
        const t = tp.data;

        setCharges(a.charges);
        setAmounts(Object.fromEntries(
          a.charges.map((c) => [c.id, c.amount != null ? String(c.amount) : '']),
        ));
        const covs = a.coverCount != null ? String(a.coverCount) : '';
        setCovers(covs);
        setCapacity(a.tableCapacity ?? null);

        const tipStr = t.amount > 0 ? String(t.amount) : '';
        setTip(tipStr);
        setStaff(t.staff);
        const allocs = t.allocations.map((x) => ({ staffMemberId: x.staffMemberId, amount: x.amount }));
        setAllocations(allocs);

        // Reopens on Flat ₹ because only the rupee amount is stored — a bill
        // discounted 10%% comes back as the ₹124 it actually came to.
        const discStr = a.manualDiscount > 0 ? String(a.manualDiscount) : '';
        setDiscountType('FLAT');
        setDiscountValue(discStr);
        setDiscountNote(a.manualDiscountNote ?? '');

        // Nothing is on the session yet in hold mode — what the host is
        // holding is the starting point, and the baseline Save diffs against.
        let tipBase = tipStr;
        let discBase = discStr;
        if (holdMode) {
          tipBase = held?.tip ? String(held.tip) : '';
          setTip(tipBase);
          const d = held?.discount;
          discBase = d ? String(d.value) : '';
          setDiscountType(d?.type ?? 'FLAT');
          setDiscountValue(discBase);
          setDiscountNote(d?.note ?? '');
        }

        loaded.current = {
          covers: covs,
          tip: tipBase,
          allocations: allocKey(allocs),
          discount: discBase,
        };
      })
      .catch(() => {
        if (!cancelled) setDialog({ title: 'Could not load', message: 'Please try again.' });
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // `held` is read once per open — the sheet remounts each time it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, allocKey]);

  const tipNum = Number(tip) || 0;
  const assigned = useMemo(
    () => Number(allocations.reduce((s, a) => s + a.amount, 0).toFixed(2)),
    [allocations],
  );
  const tipRemainder = Number((tipNum - assigned).toFixed(2));

  const chargesChanged = useMemo(
    () => charges.some((c) => {
      const raw = (amounts[c.id] ?? '').trim();
      if (raw === '') return c.amount != null;
      return Number(raw) !== c.amount;
    }),
    [charges, amounts],
  );
  const discountChanged = discountValue.trim() !== loaded.current.discount;
  const discountNum = Number(discountValue) || 0;

  const dirty =
    covers.trim() !== loaded.current.covers ||
    tip.trim() !== loaded.current.tip ||
    allocKey(allocations) !== loaded.current.allocations ||
    discountChanged ||
    chargesChanged;

  /** Only send a discount the biller actually touched — undefined means "leave
   *  whatever is on the bill alone", which is not the same as ₹0. */
  const pendingDiscount = discountChanged
    ? { type: discountType, value: discountNum }
    : undefined;

  // A discount that leaves nothing to collect is an exemption: a reason and a
  // manager's PIN. The server is authoritative (and answers 403 on Save either
  // way); this only decides whether to ASK, so the preview's answer is used
  // when it has arrived and the local mirror covers the gap while it hasn't.
  const zeroesBill = discountChanged && discountNum > 0
    ? (preview?.zeroesTheBill ?? wouldZeroBill(discountType, discountNum, preview?.current.subtotal ?? (holdMode ? (billTotal ?? 0) : 0)))
    : false;
  const exemptionReady = !zeroesBill || isReasonComplete(exemptCode, exemptText);

  // ── Projected bill ──────────────────────────────────────────────────────────
  // Debounced because this is a write transaction server-side (rolled back, but
  // still a transaction) — not something to fire on every keystroke.
  useEffect(() => {
    // No order to diff a projection against yet — see `preOrder` above.
    if (loading || !sessionId || preOrder) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreviewing(true);
      crewSessions
        .previewAdjustments(sessionId, {
          ...(covers.trim() !== loaded.current.covers
            ? { coverCount: covers.trim() === '' ? null : Number(covers) }
            : {}),
          charges: charges
            .map((c) => ({ chargeId: c.id, amount: Number(amounts[c.id] ?? '') }))
            .filter((c) => Number.isFinite(c.amount)),
          ...(tip.trim() !== loaded.current.tip ? { tipAmount: tipNum } : {}),
          ...(pendingDiscount ? { discount: pendingDiscount } : {}),
        })
        .then((res) => { if (!cancelled) setPreview(res.data as Preview); })
        // A projection that cannot be fetched is left as it was rather than
        // blanked: a stale total with a spinner beats the number vanishing
        // mid-type, and Save never trusts this figure anyway.
        .catch(() => {})
        .finally(() => { if (!cancelled) setPreviewing(false); });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, sessionId, preOrder, covers, amounts, tip, discountType, discountValue, charges]);

  const leave = onClose;
  const onBack = () => { if (dirty && !saving) setConfirmLeave(true); else leave(); };

  const handleSave = async () => {
    // Validate everything BEFORE writing anything, so a bad tip cannot land
    // after the charges have already been saved.
    const coverCount = covers.trim() === '' ? null : Number(covers);
    if (coverCount != null && (!Number.isInteger(coverCount) || coverCount < 1 || coverCount > 200)) {
      setDialog({ title: 'Check the party size', message: 'Enter a whole number of guests between 1 and 200.' });
      return;
    }

    const typed: { chargeId: string; amount: number }[] = [];
    for (const c of charges) {
      const raw = (amounts[c.id] ?? '').trim();
      if (raw === '') continue;   // untouched blank ≠ a deliberate ₹0
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        setDialog({ title: 'Check the amount', message: `${c.name} must be a number, or left blank.` });
        return;
      }
      if (c.amount === n) continue;   // unchanged
      typed.push({ chargeId: c.id, amount: n });
    }

    if (tip.trim() !== '' && (!Number.isFinite(tipNum) || tipNum < 0)) {
      setDialog({ title: 'Check the tip', message: 'Enter a tip of zero or more.' });
      return;
    }
    if (tipNum > 0 && tipRemainder < 0) {
      setDialog({ title: 'Check the split', message: 'The shares add up to more than the tip.' });
      return;
    }
    if (discountChanged && (!Number.isFinite(discountNum) || discountNum < 0)) {
      setDialog({ title: 'Check the discount', message: 'Enter a discount of zero or more.' });
      return;
    }
    if (discountChanged && discountType === 'PERCENT' && discountNum > 100) {
      setDialog({ title: 'Check the discount', message: 'A percentage cannot go above 100%.' });
      return;
    }
    if (zeroesBill && holdMode) {
      // Clearing a bill needs a manager's PIN, which can't be asked in the
      // middle of Place & Collect. Waive it from the payment screen instead.
      setDialog({
        title: 'Can\'t clear the whole bill here',
        message: 'Choose Pay later, place the order, then clear it from Adjust bill on the payment screen.',
      });
      return;
    }
    if (zeroesBill && !exemptionReady) {
      setDialog({ title: 'Say why', message: 'Clearing the whole bill has to carry a reason.' });
      return;
    }

    const coversChanged = covers.trim() !== loaded.current.covers;
    const tipChanged = tip.trim() !== loaded.current.tip;
    const allocChanged = allocKey(allocations) !== loaded.current.allocations;

    if (!coversChanged && typed.length === 0 && !tipChanged && !allocChanged && !discountChanged) {
      leave();
      return;
    }

    setSaving(true);
    try {
      // The discount goes FIRST, and not for pricing reasons — the charges
      // carry it through untouched either way. It is because clearing a bill
      // needs a manager's PIN, and runWithApproval only learns that from the
      // server's 403. Doing it first means the PIN is asked before anything
      // else has been written, so refusing it leaves the bill exactly as it
      // was rather than half-adjusted.
      if (discountChanged && !holdMode) {
        const coded = zeroesBill ? toReasonPayload(exemptCode!, exemptText) : undefined;
        await runWithApproval(
          { action: 'EXEMPT_SESSION', amount: preview?.current.subtotal ?? null },
          async (mint) => {
            const grantId = mint ? await mint(sessionId, null) : undefined;
            await crewSessions.applyDiscount(
              sessionId, discountType, discountNum, discountNote.trim() || null, coded, grantId,
            );
          },
        );
      }

      // Then the rest: the charges and the tip each re-price the session, and
      // allocations can only hang off a tip that already exists.
      if (coversChanged || typed.length > 0) {
        await crewSessions.saveAdjustments(sessionId, {
          ...(coversChanged ? { coverCount } : {}),
          ...(typed.length > 0 ? { charges: typed } : {}),
        });
      }
      if (holdMode) {
        // Nothing to write discount/tip onto yet — the host sends them with
        // the order. Only what the biller actually entered is held.
        const next: HeldAdjustments = {
          ...(discountNum > 0 ? { discount: { type: discountType, value: discountNum, note: discountNote.trim() || null } } : {}),
          ...(tipNum > 0 ? { tip: tipNum } : {}),
        };
        onHold?.(next.discount || next.tip ? next : null);
      } else {
        if (tipChanged) {
          await crewSessions.setTip(sessionId, tipNum);
        }
        if (tipNum > 0 && (allocChanged || tipChanged)) {
          await crewSessions.allocateTip(sessionId, allocations.filter((a) => a.amount > 0));
        }
      }
      // The route's callers re-read the bill on focus, so going back IS the
      // refresh there. A sheet never blurs the screen underneath it, so it
      // has to say so.
      onSaved?.();
      leave();
    } catch (e: any) {
      const code = e?.code as string | undefined;
      const msg =
        code === 'NO_COLLECTIBLE_ORDERS' || code === 'NO_DISCOUNTABLE_ORDERS'
          ? 'This bill is already paid — nothing left to adjust.'
          : code === 'ADMIN_REQUIRED' || code === 'AUTHORIZATION_REQUIRED'
            ? 'A manager must approve clearing the whole bill.'
          : code === 'CHARGE_WRONG_CHANNEL'
            ? 'That charge does not apply to this kind of order.'
            : code === 'CHARGE_INACTIVE'
              ? 'That charge has been switched off in settings.'
              : code === 'ALLOCATION_EXCEEDS_TIP'
                ? 'The shares add up to more than the tip.'
                : (typeof e?.message === 'string' && e.message) || 'Please try again.';
      setDialog({ title: 'Could not save', message: msg });
    } finally {
      setSaving(false);
    }
  };

  // Which projected lines this form is responsible for, so the projection can
  // be read as a diff instead of a second bill to reconcile by eye.
  const changedLines = useMemo(() => ({
    discount: discountChanged,
    tip: tip.trim() !== loaded.current.tip,
    charges: new Set(
      charges
        .filter((c) => {
          const raw = (amounts[c.id] ?? '').trim();
          return raw === '' ? c.amount != null : Number(raw) !== c.amount;
        })
        .map((c) => c.id),
    ),
  }), [discountChanged, tip, charges, amounts]);

  // ── The one row that stands in for the whole staff list ──
  const assignedStaff = allocations
    .map((a) => staff.find((m) => m.id === a.staffMemberId))
    .filter((m): m is Staff => !!m);

  const assignSummary =
    assignedStaff.length === 0 ? 'Unassigned'
      : assignedStaff.length === 1 ? assignedStaff[0]!.name
        : assignedStaff.length === 2 ? `${assignedStaff[0]!.name} +1`
          : `${assignedStaff.length} people`;

  const field = (
    key: string,
    label: string,
    hint: string,
    prefix: React.ReactNode,
    value: string,
    onChange: (v: string) => void,
    placeholder: string,
    keyboard: 'number-pad' | 'decimal-pad',
    maxLength?: number,
  ) => (
    <View key={key} style={s.field}>
      <View style={s.rowHead}>
        <Text style={s.label}>{label}</Text>
        <Text style={s.taxHint}>{hint}</Text>
      </View>
      <View style={s.inputWrap}>
        <View style={s.prefix}>{prefix}</View>
        <View style={s.divider} />
        <TextInput
          style={s.input}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={QuinckleColors.textMuted}
          keyboardType={keyboard}
          returnKeyType="done"
          maxLength={maxLength}
          editable={!saving}
        />
      </View>
    </View>
  );

  return (
    <View style={s.fill}>
      {!embedded && <Stack.Screen options={{ headerShown: false }} />}

      <View style={[s.root, embedded && s.rootEmbedded, { paddingTop: embedded ? 0 : insets.top }]}>

      <View style={s.header}>
        <TouchableOpacity
          onPress={onBack}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Ionicons name="chevron-down" size={24} color={QuinckleColors.textPrimary} />
        </TouchableOpacity>
        <View>
          <Text style={s.headerTitle}>Adjust bill</Text>
          {!!subtitle && <Text style={s.headerSub}>{subtitle}</Text>}
        </View>
        {billTotal != null
          ? <Text style={s.headerTotal}>₹{billTotal.toFixed(0)}</Text>
          : <View style={s.headerSpacer} />}
      </View>

      {loading || !settled ? (
        <FormSkeleton />
      ) : (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={insets.top + 52}
        >
          <ScrollView
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={s.scroll}
          >
            <Text style={s.section}>Charges</Text>

            {field(
              'covers', 'Party size', capacity ? `Table seats ${capacity}` : 'Optional',
              <Ionicons name="people-outline" size={17} color={QuinckleColors.textSecondary} />,
              covers, (v) => setCovers(v.replace(/[^0-9]/g, '')),
              'Number of guests', 'number-pad', 3,
            )}
            <Text style={s.hint}>For per-guest charges. Leave blank if you don&apos;t charge per head.</Text>

            <View style={{ height: Spacing.lg }} />

            {charges.map((c) => field(
              c.id, c.name, taxHint(c),
              <Text style={s.prefixText}>₹</Text>,
              amounts[c.id] ?? '', (v) => setAmounts((a) => ({ ...a, [c.id]: money(v) })),
              '0', 'decimal-pad',
            ))}

            {charges.length === 0 && (
              <Text style={s.hint}>
                No charges on this bill are set to be entered by staff. An owner can turn
                that on for a charge in Settings → Billing.
              </Text>
            )}

            {(!preOrder || holdMode) && (
            <>
            <Text style={s.section}>Discount</Text>

            {/* Underline tabs rather than a filled segment: the discount is the
                one field on this screen that changes MEANING, not just value,
                and an underline reads as "which kind" without competing with
                the amount below it for weight. */}
            <View style={s.tabs}>
              {(['PERCENT', 'FLAT'] as const).map((k) => {
                const on = discountType === k;
                return (
                  <TouchableOpacity
                    key={k}
                    style={[s.tab, on && s.tabOn]}
                    onPress={() => setDiscountType(k)}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[s.tabText, on && s.tabTextOn]}>{k === 'PERCENT' ? 'Percent' : 'Flat ₹'}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={s.inputWrap}>
              <View style={s.prefix}>
                <Text style={s.prefixText}>{discountType === 'PERCENT' ? '%' : '₹'}</Text>
              </View>
              <View style={s.divider} />
              <TextInput
                style={s.input}
                value={discountValue}
                onChangeText={(v) => setDiscountValue(money(v))}
                placeholder="0"
                placeholderTextColor={QuinckleColors.textMuted}
                keyboardType="decimal-pad"
                returnKeyType="done"
                editable={!saving}
              />
              {/* The rupees it comes to are the server's answer, not arithmetic
                  done here — which is why it only appears once the projection
                  has caught up. */}
              {discountChanged && discountNum > 0 && preview && preview.projected.discount > 0 ? (
                <View style={s.inputSuffix}>
                  <Text style={s.inputSuffixText}>−₹{preview.projected.discount.toFixed(0)}</Text>
                </View>
              ) : null}
            </View>

            <View style={[s.inputWrap, { marginTop: Spacing.sm }]}>
              <TextInput
                style={[s.input, { paddingHorizontal: Spacing.lg }]}
                value={discountNote}
                onChangeText={setDiscountNote}
                placeholder="Note — why this discount"
                placeholderTextColor={QuinckleColors.textMuted}
                maxLength={200}
                returnKeyType="done"
                editable={!saving}
              />
            </View>
            <Text style={s.hint}>
              Optional. It shows on the bill breakdown and in the adjustments report.
            </Text>

            {zeroesBill && !holdMode && (
              <View style={{ marginTop: Spacing.md }}>
                <View style={s.warnRow}>
                  <Ionicons name="lock-closed-outline" size={15} color={QuinckleColors.warning} />
                  <Text style={s.warnText}>
                    This clears the whole bill — a manager approves it, and it needs a reason.
                  </Text>
                </View>
                <ReasonChips
                  reasons={EXEMPTION_REASONS}
                  prompt="Why is nothing being collected?"
                  code={exemptCode}
                  text={exemptText}
                  onPickCode={setExemptCode}
                  onChangeText={setExemptText}
                  disabled={saving}
                />
              </View>
            )}
            </>
            )}

            {(!preOrder || holdMode) && (
            <>
            <Text style={s.section}>Tip</Text>

            {field(
              'tip', 'Amount', 'Never taxed',
              <Text style={s.prefixText}>₹</Text>,
              tip,
              // Editing the amount never touches the split. Backspacing ₹50 to
              // ₹5 on the way to ₹60 would otherwise wipe it, and re-deciding
              // who gets what is a worse interruption than a red line saying
              // the shares are over.
              (v) => setTip(money(v)),
              '0', 'decimal-pad',
            )}

            {tipNum > 0 && !holdMode && (
              <>
                <TouchableOpacity
                  style={s.assignRow}
                  onPress={() => setAssignOpen(true)}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel={`Tip goes to ${assignSummary}`}
                >
                  {assignedStaff.length === 0 ? (
                    <View style={s.assignEmpty}>
                      <Ionicons name="add" size={16} color={QuinckleColors.textTertiary} />
                    </View>
                  ) : (
                    <View style={s.stack}>
                      {assignedStaff.slice(0, 3).map((m, i) => (
                        <View key={m.id} style={[s.stackItem, i > 0 && s.stackOverlap]}>
                          <StaffAvatar id={m.id} name={m.name} photoUrl={m.photoUrl} size={32} />
                        </View>
                      ))}
                    </View>
                  )}
                  <View style={s.assignWho}>
                    <Text style={s.assignLabel}>Tip goes to</Text>
                    <Text style={[s.assignValue, assignedStaff.length === 0 && s.assignValueEmpty]} numberOfLines={1}>
                      {assignSummary}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textTertiary} />
                </TouchableOpacity>

                <Text style={[s.hint, tipRemainder < 0 && { color: QuinckleColors.danger }]}>
                  {tipRemainder < 0
                    ? `₹${Math.abs(tipRemainder).toFixed(0)} more than the tip is handed out.`
                    : tipRemainder > 0 && assignedStaff.length > 0
                      ? `₹${tipRemainder.toFixed(0)} of it is still unassigned.`
                      : 'The dashboard lists unassigned tips for someone to sort out later.'}
                </Text>
              </>
            )}
            </>
            )}

            {holdMode ? (
              <Text style={s.hint}>
                Discount and tip are added to the bill when the order is placed. Split the tip
                between staff afterwards, from Adjust bill on the order.
              </Text>
            ) : preOrder ? (
              <Text style={s.hint}>
                Discount and tip become available once the first item is ordered.
              </Text>
            ) : (
              preview && <ProjectedBill preview={preview} stale={previewing} changed={changedLines} />
            )}
          </ScrollView>

          {/* The sheet already floats clear of the home indicator and pads its
              own floor, so the inset would be counted twice inside one. */}
          <View style={[s.footer, { paddingBottom: embedded ? Spacing.lg : insets.bottom + Spacing.lg }]}>
            <TouchableOpacity
              style={[s.save, (saving || !dirty || tipRemainder < 0) && s.saveOff]}
              onPress={() => void handleSave()}
              disabled={saving || !dirty || tipRemainder < 0}
              activeOpacity={0.85}
            >
              {saving
                ? <Spinner size="small" color="#fff" />
                : (
                  <Text style={s.saveText}>
                    {tipRemainder < 0 ? 'Shares are over the tip'
                      : dirty ? 'Save changes'
                        : 'Nothing to save'}
                  </Text>
                )}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      )}

      </View>

      {/* Outside the animated card: it is its own overlay, and inheriting the
          lift's scale would shrink the keypad someone is typing a PIN into. */}
      {managerPinSheet}

      <AssignTipSheet
        visible={assignOpen}
        tip={tipNum}
        staff={staff}
        value={allocations}
        onClose={() => setAssignOpen(false)}
        onDone={(next) => { setAllocations(next); setAssignOpen(false); }}
      />

      <ThemedDialog
        visible={!!dialog}
        title={dialog?.title ?? ''}
        message={dialog?.message ?? ''}
        actions={[{ label: 'OK', onPress: () => setDialog(null) }]}
        onClose={() => setDialog(null)}
      />

      <ThemedDialog
        visible={confirmLeave}
        title="Discard changes?"
        message="What you typed on this bill has not been saved."
        actions={[
          { label: 'Keep editing', onPress: () => setConfirmLeave(false) },
          { label: 'Discard', variant: 'danger', onPress: () => { setConfirmLeave(false); leave(); } },
        ]}
        onClose={() => setConfirmLeave(false)}
      />
    </View>
  );
}

/**
 * The pushed screen — phone, tablet, and any desktop entry point that is not
 * the table panel (the takeaway ledger still links here).
 */
export default function AdjustBillScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    sessionId: string; subtitle?: string; total?: string; zone?: string;
  }>();
  const zone = (params.zone ?? '').trim();
  // Callers pass the zone, or "Dine-in" for a table in a venue without zones
  // (matching the table screen's header). Takeaway passes nothing — its order
  // label already says what it is.
  const subtitle = [params.subtitle ? String(params.subtitle) : '', zone]
    .filter(Boolean)
    .join(' · ');

  return (
    <AdjustBillForm
      sessionId={String(params.sessionId ?? '')}
      subtitle={subtitle}
      billTotal={params.total != null ? Number(params.total) : null}
      onClose={() => router.back()}
    />
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  root: { flex: 1, backgroundColor: QuinckleColors.background },
  // Inside a sheet the card behind it already paints the surface; a second
  // opaque background here would square off its rounded top corners.
  rootEmbedded: { backgroundColor: 'transparent' },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, height: 52,
  },
  headerTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  headerSub: { color: QuinckleColors.textTertiary, fontSize: 11, textAlign: 'center', marginTop: 1 },
  headerTotal: {
    color: QuinckleColors.textSecondary, fontSize: 14, fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  headerSpacer: { width: 24 },

  scroll: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.xxl },

  section: {
    ...Typography.label,
    color: QuinckleColors.textTertiary,
    marginTop: Spacing.xl,
    marginBottom: Spacing.md,
  },

  field: { marginBottom: Spacing.md },
  // The margin lives here, not on the label, so the hint on the right sits
  // level with it instead of riding high.
  rowHead: {
    flexDirection: 'row', alignItems: 'baseline',
    justifyContent: 'space-between', marginBottom: 6,
  },
  label: { ...Typography.caption, color: QuinckleColors.textPrimary },
  taxHint: { fontSize: 11, color: QuinckleColors.textTertiary },
  hint: { fontSize: 11.5, lineHeight: 16, color: QuinckleColors.textTertiary, marginTop: 6 },

  inputWrap: {
    flexDirection: 'row', height: 48, overflow: 'hidden',
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: QuinckleColors.border,
  },
  // A fixed width, not height:'100%' — every field's value then starts on the
  // same left edge down the column.
  prefix: {
    width: 44, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surfaceMuted,
  },
  prefixText: { fontSize: 15, color: QuinckleColors.textSecondary },
  // A fixed 20, not 60% of 48 — 28.8px lands off-pixel and renders soft.
  divider: {
    width: StyleSheet.hairlineWidth, height: 20, alignSelf: 'center',
    backgroundColor: QuinckleColors.border,
  },
  input: {
    flex: 1, height: '100%', paddingHorizontal: Spacing.md,
    fontSize: 15, color: QuinckleColors.textPrimary,
  },

  // Underline tabs. The rule sits on the container and each tab overlaps it by
  // its own hairline, so the active underline replaces the rule rather than
  // stacking a second line under it.
  tabs: {
    flexDirection: 'row',
    gap: Spacing.xl,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: QuinckleColors.border,
    marginBottom: Spacing.lg,
  },
  tab: {
    paddingBottom: 9,
    marginBottom: -StyleSheet.hairlineWidth,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabOn: { borderBottomColor: QuinckleColors.primary },
  tabText: { fontSize: 13, color: QuinckleColors.textSecondary },
  tabTextOn: { color: QuinckleColors.textPrimary, fontWeight: '600' },

  inputSuffix: { justifyContent: 'center', paddingRight: Spacing.md },
  inputSuffixText: {
    fontSize: 12, color: QuinckleColors.primary, fontVariant: ['tabular-nums'],
  },

  warnRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: Spacing.md },
  warnText: { flex: 1, fontSize: 12, lineHeight: 17, color: QuinckleColors.warning },

  // ── Projected bill ──
  projHead: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    marginTop: Spacing.xl, marginBottom: Spacing.md,
  },
  projCard: {
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
  },
  projStale: { opacity: 0.45 },
  projGroup: { ...Typography.label, color: QuinckleColors.textTertiary, marginBottom: Spacing.sm },
  projRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 3 },
  projLabelWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, paddingRight: Spacing.sm },
  projLabel: { fontSize: 13, color: QuinckleColors.textSecondary },
  projValue: { fontSize: 13, color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  projCredit: { color: QuinckleColors.success },
  projMuted: { color: QuinckleColors.textTertiary },
  // Marks a line this form is changing, so the projection reads as a diff
  // rather than a second bill to reconcile by eye.
  projDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: QuinckleColors.primary },
  projRule: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border, marginVertical: Spacing.sm },
  projTotalRule: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.borderStrong, marginTop: Spacing.md, marginBottom: Spacing.sm },
  projTotalLabel: { fontSize: 15, color: QuinckleColors.textPrimary },
  projTotalValue: { fontSize: 17, fontWeight: '700', color: QuinckleColors.textPrimary, fontVariant: ['tabular-nums'] },
  projDeltaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 },
  projDeltaWas: { fontSize: 11.5, color: QuinckleColors.textTertiary },
  projDelta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  projFoot: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: Spacing.md },
  projFootText: { flex: 1, fontSize: 11.5, lineHeight: 16, color: QuinckleColors.textTertiary },

  assignRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    minHeight: 60, paddingHorizontal: Spacing.lg,
    backgroundColor: QuinckleColors.surfaceElevated,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: QuinckleColors.border,
  },
  assignEmpty: {
    width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: QuinckleColors.borderStrong, borderStyle: 'dashed',
  },
  stack: { flexDirection: 'row' },
  stackItem: {
    borderRadius: 18, borderWidth: 2,
    borderColor: QuinckleColors.surfaceElevated,
  },
  stackOverlap: { marginLeft: -12 },
  assignWho: { flex: 1 },
  assignLabel: { fontSize: 12, color: QuinckleColors.textSecondary },
  assignValue: { fontSize: 14, color: QuinckleColors.textPrimary, marginTop: 2 },
  assignValueEmpty: { color: QuinckleColors.textTertiary },

  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: QuinckleColors.border,
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.lg,
  },
  save: {
    height: 52, borderRadius: Radius.lg,
    alignItems: 'center', justifyContent: 'center',
    // Not success green — in this app that means money collected.
    backgroundColor: QuinckleColors.primary,
  },
  saveOff: { opacity: 0.4 },
  saveText: { ...Typography.bodyStrong, color: '#fff' },
});
