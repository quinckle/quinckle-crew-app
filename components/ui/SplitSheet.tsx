/**
 * Split payment — a full-height sheet where the crew adds the methods the guest
 * used, one at a time, each taking whatever is still unpaid until typed over.
 * The swipe unlocks once the parts add up to the bill with at least two of them.
 *
 * It holds typed amounts, so only its ✕ (or Android back) closes it.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { BottomSheet } from './BottomSheet';
import { SwipeConfirm } from './SwipeConfirm';
import { SheetTextInput } from './SheetTextInput';

export type SplitMethodOption = {
  key: string;
  name: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  tint: string;
  disabled?: boolean;
};

type Part = { key: string; text: string };

/** Money is compared in paise so ₹0.10 + ₹0.20 is exactly ₹0.30. */
const paise = (text: string) => Math.round((Number(text) || 0) * 100);
const inr = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
/** Digits with at most one dot and two decimals. */
const cleanAmount = (raw: string) => {
  const [whole, ...rest] = raw.replace(/[^\d.]/g, '').split('.');
  const head = whole.slice(0, 7);
  return rest.length ? `${head}.${rest.join('').slice(0, 2)}` : head;
};

/**
 * One method's colour, reaching from the left edge to `end` (0–1) of the bar.
 * The methods before it lie on top, so only its own share shows. It only ever
 * slides (`translateX`, native driver), which stays smooth on a slow phone.
 */
function Fill({ end, color, width }: { end: number; color: string; width: number }) {
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const move = Animated.timing(at, { toValue: end, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    move.start();
    return () => move.stop();
  }, [at, end]);
  const translateX = at.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] });
  return <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color, transform: [{ translateX }] }]} />;
}

/** The bill filling up. Methods keep one fixed order, so nothing swaps places. */
function SplitBar({ segments }: { segments: { key: string; color: string; share: number }[] }) {
  const [width, setWidth] = useState(0);
  let reached = 0;
  const fills = segments.map(g => {
    reached = Math.min(1, reached + g.share);
    return { key: g.key, color: g.color, end: reached };
  });
  return (
    <View style={s.bar} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && fills.reverse().map(f => <Fill key={f.key} end={f.end} color={f.color} width={width} />)}
    </View>
  );
}

export function SplitSheet({
  visible, onClose, onConfirm, total, locationLabel, methods, upiUri, upiVpa, cardRef, onCardRef, busy, ready,
}: {
  visible: boolean;
  onClose: () => void;
  onConfirm: (parts: { key: string; amount: number }[]) => void;
  total: number;
  locationLabel: string;
  methods: SplitMethodOption[];
  /** The UPI link for a part of the bill, or '' when there is no UPI ID. */
  upiUri: (amount: number) => string;
  upiVpa: string | null;
  cardRef: string;
  onCardRef: (v: string) => void;
  busy: boolean;
  /** False while the bill is still being read back from the server. */
  ready: boolean;
}) {
  const [parts, setParts] = useState<Part[]>([]);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  // Start empty each time it opens; the parts stay put while it slides away.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) { setParts([]); setFocusKey(null); setShowQr(false); }
  }

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (!busy) onClose(); return true; });
    return () => sub.remove();
  }, [visible, busy, onClose]);

  const totalP = Math.round(total * 100);
  const leftP = totalP - parts.reduce((sum, p) => sum + paise(p.text), 0);
  // A method that has since been switched off drops out of the split.
  const optionOf = (key: string) => methods.find(m => m.key === key);
  const used = parts.filter(p => paise(p.text) > 0 && optionOf(p.key));
  const valid = leftP === 0 && used.length >= 2;
  const spare = methods.filter(m => !parts.some(p => p.key === m.key));

  const status =
    leftP > 0 ? `${inr(leftP)} left`
    : leftP < 0 ? `${inr(-leftP)} over`
    : used.length < 2 ? 'Add at least two methods'
    : 'Fully split';
  const statusColor = leftP < 0 ? C.danger : valid ? C.success : C.textSecondary;

  const add = (key: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // The first one gets the whole bill and the keyboard, to be typed over.
    setFocusKey(parts.length === 0 ? key : null);
    setParts([...parts, { key, text: leftP > 0 ? String(leftP / 100) : '' }]);
  };
  const remove = (key: string) => {
    setParts(parts.filter(p => p.key !== key));
    if (key === 'CARD') onCardRef('');
    if (key === 'UPI_DIRECT') setShowQr(false);
  };
  const type = (key: string, raw: string) =>
    setParts(parts.map(p => (p.key === key ? { ...p, text: cleanAmount(raw) } : p)));

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      fullHeight
      holdsForm
      dismissible={!busy}
      closeButton
      footerTint={used.map(p => optionOf(p.key)!.tint)}
      footerTintHeight={170}
    >
      <View style={s.root}>
        <View style={s.who}>
          <Text style={s.muted} numberOfLines={1}>Split · {locationLabel}</Text>
        </View>
        <Text style={s.total}>{inr(totalP)}</Text>

        <SplitBar
          segments={methods.map(m => ({
            key: m.key,
            color: m.tint,
            share: totalP > 0 ? paise(parts.find(p => p.key === m.key)?.text ?? '') / totalP : 0,
          }))}
        />
        <Text style={[s.status, { color: statusColor }]}>{status}</Text>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.list} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {parts.map(p => {
            const m = optionOf(p.key);
            if (!m) return null;
            const amount = paise(p.text) / 100;
            const qr = p.key === 'UPI_DIRECT' ? upiUri(amount) : '';
            return (
              <View key={p.key}>
                <View style={s.row}>
                  <Ionicons name={m.icon} size={20} color={m.tint} />
                  <Text style={s.name} numberOfLines={1}>{m.name}</Text>
                  <View style={s.field}>
                    <Text style={s.muted}>₹</Text>
                    <SheetTextInput
                      value={p.text}
                      onChangeText={v => type(p.key, v)}
                      keyboardType="decimal-pad"
                      placeholder="0"
                      placeholderTextColor={C.textTertiary}
                      style={s.input}
                      autoFocus={p.key === focusKey}
                      selectTextOnFocus
                      editable={!busy}
                      accessibilityLabel={`${m.name} amount`}
                    />
                  </View>
                  <TouchableOpacity onPress={() => remove(p.key)} disabled={busy} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Remove ${m.name}`}>
                    <Ionicons name="close" size={18} color={C.textTertiary} />
                  </TouchableOpacity>
                </View>

                {!!qr && (
                  <>
                    <TouchableOpacity style={s.qrToggle} onPress={() => setShowQr(v => !v)} hitSlop={8} accessibilityRole="button">
                      <Text style={s.qrToggleText}>{showQr ? 'Hide QR' : 'Show QR'}</Text>
                    </TouchableOpacity>
                    {showQr && (
                      <View style={s.qrBlock}>
                        <Text style={s.muted}>Scan to pay {inr(paise(p.text))}</Text>
                        <View style={s.qrFrame}>
                          <QRCode value={qr} size={180} backgroundColor="#ffffff" color="#000000" />
                        </View>
                        {upiVpa && <Text style={s.vpa}>{upiVpa}</Text>}
                      </View>
                    )}
                  </>
                )}

                {p.key === 'CARD' && amount > 0 && (
                  <View style={s.refField}>
                    <Ionicons name="card-outline" size={16} color={C.textTertiary} />
                    <TextInput
                      value={cardRef}
                      onChangeText={v => onCardRef(v.replace(/[^0-9A-Za-z]/g, '').slice(0, 12))}
                      placeholder="Card slip: last 4 digits or approval code (optional)"
                      placeholderTextColor={C.textTertiary}
                      style={s.refInput}
                      autoCapitalize="characters"
                      editable={!busy}
                      accessibilityLabel="Card slip reference"
                    />
                  </View>
                )}
              </View>
            );
          })}

          {spare.length > 0 && (
            <View style={{ gap: Spacing.sm, marginTop: Spacing.sm }}>
              <Text style={s.addLabel}>{parts.length === 0 ? 'Tap how they paid' : 'Add another'}</Text>
              <View style={s.chips}>
                {spare.map(m => (
                  <TouchableOpacity
                    key={m.key}
                    style={[s.chip, (m.disabled || busy) && { opacity: 0.4 }]}
                    onPress={() => add(m.key)}
                    disabled={m.disabled || busy}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityLabel={`Add ${m.name}`}
                  >
                    <Ionicons name="add" size={16} color={m.tint} />
                    <Text style={s.chipText}>{m.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}
        </ScrollView>

        <View style={s.footer}>
          <SwipeConfirm
            busy={busy}
            disabled={!valid || !ready}
            onConfirm={() => { if (valid) onConfirm(used.map(p => ({ key: p.key, amount: paise(p.text) / 100 }))); }}
          />
        </View>
      </View>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: Spacing.xl },
  // As tall as the sheet's ✕, so the line sits level with it.
  who: { minHeight: 36, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  muted: { color: C.textSecondary, fontSize: 14 },
  total: { color: C.textPrimary, fontSize: 34, fontWeight: '700', letterSpacing: -1, textAlign: 'center', marginTop: 4 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: C.surfaceElevated, marginTop: Spacing.md },
  status: { fontSize: 13, fontWeight: '600', textAlign: 'center', marginTop: Spacing.sm, marginBottom: Spacing.md },
  list: { paddingBottom: Spacing.lg },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 60,
    borderRadius: Radius.lg, borderWidth: 1, borderColor: C.border,
    paddingHorizontal: Spacing.md, marginBottom: Spacing.sm,
  },
  name: { flex: 1, color: C.textPrimary, fontSize: 16, fontWeight: '600' },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: 2, width: 112, height: 42, paddingHorizontal: Spacing.sm,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceElevated,
  },
  input: { flex: 1, minWidth: 0, color: C.textPrimary, fontSize: 18, fontWeight: '600', textAlign: 'right', padding: 0 },
  qrToggle: { alignSelf: 'flex-end', marginBottom: Spacing.sm },
  qrToggleText: { color: C.primary, fontSize: 13, fontWeight: '600' },
  qrBlock: { alignItems: 'center', gap: 10, marginBottom: Spacing.md },
  qrFrame: { padding: 16, backgroundColor: '#fff', borderRadius: Radius.md },
  vpa: { color: C.textTertiary, fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  refField: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, height: 48, marginBottom: Spacing.sm,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.border, paddingHorizontal: Spacing.md,
  },
  refInput: { flex: 1, minWidth: 0, color: C.textPrimary, fontSize: 14, padding: 0 },
  addLabel: { color: C.textTertiary, fontSize: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceMuted,
  },
  chipText: { color: C.textPrimary, fontSize: 14, fontWeight: '600' },
  footer: { paddingTop: Spacing.md },
});
