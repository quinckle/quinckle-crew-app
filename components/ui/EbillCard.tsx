/**
 * "Send e-bill" on the collection screen: a card with a line saying where
 * things stand. Switched on, it opens downwards for the guest's number, and the
 * payment methods below glide down with it.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef } from 'react';
import { Animated, Easing, Keyboard, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';

const WHATSAPP = '#25D366';
const FIELD = 46;
/** The field plus the room under it. */
const DRAWER = FIELD + Spacing.md;

export function EbillCard({ open, onToggle, disabled, subtitle, phone, onPhone, phoneValid, editable }: {
  open: boolean;
  onToggle: () => void;
  /** Greyed; `subtitle` is where to say why. */
  disabled: boolean;
  subtitle: string;
  phone: string;
  onPhone: (digits: string) => void;
  phoneValid: boolean;
  editable: boolean;
}) {
  const progress = useRef(new Animated.Value(open ? 1 : 0)).current;
  useEffect(() => {
    if (!open) Keyboard.dismiss();
    // Height can't use the native driver; only this one view is driven.
    Animated.timing(progress, {
      toValue: open ? 1 : 0, duration: 260, easing: Easing.bezier(0.22, 1, 0.36, 1), useNativeDriver: false,
    }).start();
  }, [open, progress]);

  return (
    <View style={[s.card, disabled && { opacity: 0.5 }]}>
      <TouchableOpacity
        style={s.row}
        onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onToggle(); }}
        disabled={disabled}
        activeOpacity={0.7}
        accessibilityRole="switch"
        accessibilityLabel="Send e-bill"
        accessibilityState={{ checked: open, disabled }}
      >
        <Ionicons name="logo-whatsapp" size={24} color={disabled ? C.textSecondary : WHATSAPP} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Send e-bill</Text>
          <Text style={s.subtitle} numberOfLines={1}>{subtitle}</Text>
        </View>
        <Ionicons name={open ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={open ? WHATSAPP : C.textMuted} />
      </TouchableOpacity>

      <Animated.View
        style={{ overflow: 'hidden', height: progress.interpolate({ inputRange: [0, 1], outputRange: [0, DRAWER] }), opacity: progress }}
        pointerEvents={open ? 'auto' : 'none'}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      >
        <View style={s.field}>
          <Text style={s.prefix}>+91</Text>
          <TextInput
            style={s.input}
            selectionColor={WHATSAPP}
            cursorColor={WHATSAPP}
            value={phone}
            onChangeText={v => onPhone(v.replace(/\D/g, '').slice(0, 10))}
            placeholder="Guest's WhatsApp number"
            placeholderTextColor={C.textMuted}
            keyboardType="number-pad"
            maxLength={10}
            editable={editable && open}
            accessibilityLabel="Guest's WhatsApp number"
          />
          {phone.length > 0 && !phoneValid && <Text style={s.error}>10 digits</Text>}
        </View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginTop: Spacing.xl, borderRadius: Radius.lg, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 64, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm },
  title: { color: C.textPrimary, fontSize: 15, fontWeight: '600' },
  subtitle: { color: C.textTertiary, fontSize: 12, marginTop: 2 },
  field: {
    flexDirection: 'row', alignItems: 'center', height: FIELD, marginHorizontal: Spacing.md, paddingHorizontal: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceElevated,
  },
  prefix: { color: C.textSecondary, fontSize: 15, marginRight: 6 },
  input: { flex: 1, minWidth: 0, color: C.textPrimary, fontSize: 16, paddingVertical: 10 },
  error: { color: C.danger, fontSize: 12, fontWeight: '600' },
});
