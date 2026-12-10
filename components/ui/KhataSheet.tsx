/**
 * Pay later: the same sheet as the other methods. The big figure is what will
 * go on the guest's khata; who they are and anything paid now sit under it.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { BottomSheet } from './BottomSheet';
import { SheetTextInput } from './SheetTextInput';
import type { SplitMethodOption } from './SplitSheet';

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

export function KhataSheet({
  visible, onClose, locationLabel, total, phone, onPhone, phoneValid, name, onName,
  paid, onPaid, method, onMethod, methods, busy, ebillOn, footer,
}: {
  visible: boolean;
  onClose: () => void;
  locationLabel: string;
  total: number;
  phone: string;
  onPhone: (digits: string) => void;
  phoneValid: boolean;
  name: string;
  onName: (name: string) => void;
  /** Received now, as typed; empty means nothing. */
  paid: string;
  onPaid: (digits: string) => void;
  method: string;
  onMethod: (key: string) => void;
  methods: SplitMethodOption[];
  busy: boolean;
  /** The e-bill switch is on: say why none will go. */
  ebillOn: boolean;
  /** The question and the swipe, pinned to the bottom. */
  footer: React.ReactNode;
}) {
  const paidNow = Number(paid || 0);
  const due = Math.max(0, total - paidNow);
  const covers = paidNow >= total && total > 0;

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (!busy) onClose(); return true; });
    return () => sub.remove();
  }, [visible, busy, onClose]);

  return (
    <BottomSheet visible={visible} onClose={onClose} dismissible={!busy} holdsForm closeButton fullHeight footerTint={C.warning} footerTintHeight={190}>
      <View style={s.root}>
        <View style={s.who}>
          <Text style={s.muted} numberOfLines={1}>Pay later · {locationLabel}</Text>
        </View>
        <Text style={s.amount}>{inr(due)}</Text>
        <Text style={[s.status, covers && { color: C.danger }]}>
          {covers ? 'That covers the bill. Take it as a payment instead'
            : paidNow > 0 ? `goes on khata, out of ${inr(total)}`
            : 'goes on khata'}
        </Text>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.form} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <Text style={s.label}>Guest&apos;s phone</Text>
          <View style={s.field}>
            <Text style={s.prefix}>+91</Text>
            <SheetTextInput
              value={phone}
              onChangeText={v => onPhone(v.replace(/\D/g, '').slice(0, 10))}
              keyboardType="phone-pad"
              placeholder="10-digit mobile"
              placeholderTextColor={C.textTertiary}
              style={s.input}
              autoFocus={!phone}
              editable={!busy}
              accessibilityLabel="Guest's phone"
            />
            {phoneValid && <Ionicons name="checkmark-circle" size={18} color={C.success} />}
          </View>

          <Text style={s.label}>Name (optional)</Text>
          <View style={s.field}>
            <TextInput
              value={name}
              onChangeText={onName}
              placeholder="Name"
              placeholderTextColor={C.textTertiary}
              style={s.input}
              autoCapitalize="words"
              editable={!busy}
              accessibilityLabel="Guest's name"
            />
          </View>

          <Text style={s.label}>Received now (optional)</Text>
          <View style={s.field}>
            <Text style={s.prefix}>₹</Text>
            <TextInput
              value={paid}
              onChangeText={v => onPaid(v.replace(/\D/g, '').slice(0, 7))}
              keyboardType="number-pad"
              placeholder="0"
              placeholderTextColor={C.textTertiary}
              style={s.input}
              editable={!busy}
              accessibilityLabel="Received now"
            />
          </View>
          {/* Always here, so nothing jumps; they matter once something is paid. */}
          <View style={[s.chips, paidNow <= 0 && { opacity: 0.4 }]}>
            {methods.map(m => {
              const on = paidNow > 0 && method === m.key;
              return (
                <TouchableOpacity
                  key={m.key}
                  style={[s.chip, on && { borderColor: m.tint, backgroundColor: `${m.tint}1F` }, m.disabled && { opacity: 0.4 }]}
                  onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onMethod(m.key); }}
                  disabled={busy || m.disabled || paidNow <= 0}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={`Received by ${m.name}`}
                  accessibilityState={{ selected: on }}
                >
                  <Ionicons name={m.icon} size={16} color={m.tint} />
                  <Text style={s.chipText}>{m.name}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {ebillOn && <Text style={s.note}>No e-bill for this one: they go only for fully paid bills.</Text>}
        </ScrollView>

        <View style={s.footer}>{footer}</View>
      </View>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: Spacing.xl },
  // As tall as the sheet's ✕, so the line sits level with it.
  who: { minHeight: 36, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  muted: { color: C.textSecondary, fontSize: 14 },
  amount: { color: C.textPrimary, fontSize: 34, fontWeight: '700', letterSpacing: -1, textAlign: 'center', marginTop: 4 },
  status: { color: C.warning, fontSize: 13, fontWeight: '600', textAlign: 'center', marginTop: 2, marginBottom: Spacing.sm },
  form: { paddingBottom: Spacing.lg },
  label: { color: C.textTertiary, fontSize: 12, marginTop: Spacing.md, marginBottom: 6 },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 52, paddingHorizontal: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceElevated,
  },
  prefix: { color: C.textSecondary, fontSize: 16 },
  input: { flex: 1, minWidth: 0, color: C.textPrimary, fontSize: 18, fontWeight: '600', padding: 0 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceMuted,
  },
  chipText: { color: C.textPrimary, fontSize: 14, fontWeight: '600' },
  note: { color: C.textTertiary, fontSize: 12, marginTop: Spacing.md },
  footer: { paddingTop: Spacing.sm },
});
