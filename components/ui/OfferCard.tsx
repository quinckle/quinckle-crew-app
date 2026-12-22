/**
 * WhatsApp offer on the collection screen, in the e-bill card's look.
 *   applied   — "15% off applied · We miss you offer · ₹180 off" + Remove
 *   ready     — the guest has an offer that was taken off: Apply puts it back
 *   waiting   — the guest has an offer, but the bill is under its minimum
 *   no offer  — "Have an offer code?" opens a field, like the e-bill number
 *
 * `compact` is the table screen's version: a slim row above the total, and
 * nothing at all when the guest has no offer (codes are typed at payment).
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Keyboard, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { Spinner } from './Spinner';
import type { WaOffer } from '../../services/api';

const GREEN = '#22C55E';
const FIELD = 46;
const DRAWER = FIELD + Spacing.md;

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
/** "15% off on bills over ₹300" → "15% off". */
const headline = (o: WaOffer) => o.offer.split(' on bills')[0].replace(/ \(up to .*\)$/, '');

export function OfferCard({ applied, available, busy, error, disabled, onRemove, onApply, onCode, compact }: {
  applied: WaOffer | null;
  available: WaOffer | null;
  busy: boolean;
  error: string | null;
  disabled: boolean;
  onRemove: () => void;
  /** Put the guest's own offer on (found by the bill's phone). */
  onApply: () => void;
  onCode: (code: string) => void;
  compact?: boolean;
}) {
  const card = compact ? [s.card, s.cardCompact] : s.card;
  const row = compact ? [s.row, s.rowCompact] : s.row;
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const progress = useRef(new Animated.Value(0)).current;
  const showField = open && !applied;
  useEffect(() => {
    if (!showField) Keyboard.dismiss();
    Animated.timing(progress, {
      toValue: showField ? 1 : 0, duration: 260, easing: Easing.bezier(0.22, 1, 0.36, 1), useNativeDriver: false,
    }).start();
  }, [showField, progress]);
  useEffect(() => { if (applied) { setOpen(false); setCode(''); } }, [applied]);

  if (applied) {
    return (
      <View style={[card, disabled && { opacity: 0.5 }]}>
        <View style={row}>
          <Ionicons name="pricetag-outline" size={22} color={GREEN} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{headline(applied)} applied</Text>
            <Text style={s.subtitle} numberOfLines={1}>{applied.title} offer · {rupees(applied.amount)} off</Text>
          </View>
          {busy ? <Spinner size="small" color={C.textTertiary} /> : (
            <TouchableOpacity onPress={onRemove} disabled={disabled} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} accessibilityRole="button" accessibilityLabel="Remove offer">
              <Text style={s.action}>Remove</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  }

  if (available && available.meetsMinBill) {
    return (
      <View style={[card, disabled && { opacity: 0.5 }]}>
        <View style={row}>
          <Ionicons name="pricetag-outline" size={22} color={GREEN} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{available.title} offer</Text>
            <Text style={[s.subtitle, error ? { color: C.danger } : null]} numberOfLines={1}>{error ?? `${headline(available)} · ${rupees(available.amount)} off`}</Text>
          </View>
          {busy ? <Spinner size="small" color={C.textTertiary} /> : (
            <TouchableOpacity onPress={onApply} disabled={disabled} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} accessibilityRole="button" accessibilityLabel="Apply offer">
              <Text style={[s.action, { color: C.primary }]}>Apply</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  }

  if (available && !available.meetsMinBill) {
    return (
      <View style={card}>
        <View style={row}>
          <Ionicons name="pricetag-outline" size={22} color={C.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{available.title} offer</Text>
            <Text style={s.subtitle} numberOfLines={1}>{headline(available)} once the bill is over {rupees(available.minBill ?? 0)}</Text>
          </View>
        </View>
      </View>
    );
  }

  if (compact) return null;

  const ready = code.trim().length >= 4;
  return (
    <View style={[card, disabled && { opacity: 0.5 }]}>
      <TouchableOpacity
        style={s.row}
        onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setOpen(o => !o); }}
        disabled={disabled}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel="Have an offer code?"
      >
        <Ionicons name="pricetag-outline" size={22} color={C.textSecondary} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Have an offer code?</Text>
          <Text style={[s.subtitle, error ? { color: C.danger } : null]} numberOfLines={1}>{error ?? 'From the guest’s WhatsApp offer'}</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={C.textTertiary} />
      </TouchableOpacity>

      <Animated.View
        style={{ overflow: 'hidden', height: progress.interpolate({ inputRange: [0, 1], outputRange: [0, DRAWER] }), opacity: progress }}
        pointerEvents={showField ? 'auto' : 'none'}
        accessibilityElementsHidden={!showField}
        importantForAccessibility={showField ? 'auto' : 'no-hide-descendants'}
      >
        <View style={s.field}>
          <TextInput
            style={s.input}
            value={code}
            onChangeText={v => setCode(v.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8))}
            placeholder="Offer code, e.g. K7P4QX"
            placeholderTextColor={C.textMuted}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={showField && !busy}
            returnKeyType="done"
            onSubmitEditing={() => ready && onCode(code.trim())}
            accessibilityLabel="Offer code"
          />
          {busy ? <Spinner size="small" color={C.textTertiary} /> : (
            <TouchableOpacity onPress={() => onCode(code.trim())} disabled={!ready} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={[s.action, { color: ready ? C.primary : C.textMuted }]}>Apply</Text>
            </TouchableOpacity>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginTop: Spacing.xl, borderRadius: Radius.lg, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface },
  cardCompact: { marginTop: 0, marginBottom: Spacing.md },
  rowCompact: { minHeight: 50, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 64, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm },
  title: { color: C.textPrimary, fontSize: 15, fontWeight: '600' },
  subtitle: { color: C.textTertiary, fontSize: 12, marginTop: 2 },
  action: { color: C.textSecondary, fontSize: 14, fontWeight: '600' },
  field: {
    flexDirection: 'row', alignItems: 'center', height: FIELD, marginHorizontal: Spacing.md, paddingHorizontal: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceElevated,
  },
  input: { flex: 1, minWidth: 0, color: C.textPrimary, fontSize: 16, letterSpacing: 1.5, paddingVertical: 10 },
});
