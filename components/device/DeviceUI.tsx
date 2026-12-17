/**
 * Shared pieces for the device sign-in screens (lock screen, pairing, join,
 * invite, set PIN). Plain and quiet on purpose: the app's own surfaces, white
 * solid / ghost buttons, no gradients or glows.
 */
import React, { useEffect, useRef } from 'react';
import {
  Animated, Image, Pressable, StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';

export const PIN_LENGTH = 4;

export function DeviceScreen({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.screen, { paddingTop: insets.top + Spacing.lg, paddingBottom: insets.bottom + Spacing.lg }, style]}>
      {children}
    </View>
  );
}

/** Fades and lifts its children in once, so screens arrive instead of cutting. */
export function Arrive({ children, delay = 0, style }: { children: React.ReactNode; delay?: number; style?: StyleProp<ViewStyle> }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: 380, delay, useNativeDriver: true }).start();
  }, [v, delay]);
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

export function BackRow({ onPress, label = 'Back' }: { onPress: () => void; label?: string }) {
  return (
    <TouchableOpacity onPress={onPress} style={s.back} activeOpacity={0.7} accessibilityRole="button">
      <Ionicons name="chevron-back" size={20} color={QuinckleColors.textSecondary} />
      <Text style={s.backText}>{label}</Text>
    </TouchableOpacity>
  );
}

export function PrimaryButton({ label, onPress, busy, disabled, style }: {
  label: string; onPress: () => void; busy?: boolean; disabled?: boolean; style?: ViewStyle;
}) {
  const off = disabled || busy;
  return (
    <TouchableOpacity
      onPress={() => { if (off) return; Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); onPress(); }}
      activeOpacity={0.85}
      style={[s.btn, s.btnPrimary, off && { opacity: 0.5 }, style]}
      accessibilityRole="button"
    >
      {busy ? <Spinner color={QuinckleColors.background} /> : <Text style={s.btnPrimaryText}>{label}</Text>}
    </TouchableOpacity>
  );
}

export function GhostButton({ label, onPress, style }: { label: string; onPress: () => void; style?: ViewStyle }) {
  return (
    <TouchableOpacity
      onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onPress(); }}
      activeOpacity={0.7}
      style={[s.btn, s.btnGhost, style]}
      accessibilityRole="button"
    >
      <Text style={s.btnGhostText}>{label}</Text>
    </TouchableOpacity>
  );
}

export function Avatar({ name, photoUrl, size = 72 }: { name: string; photoUrl?: string | null; size?: number }) {
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <View style={[s.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      {photoUrl
        ? <Image source={{ uri: photoUrl }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        : <Text style={[s.avatarText, { fontSize: size * 0.32 }]}>{initial}</Text>}
    </View>
  );
}

/** One-line tinted notice (done / error / info), like the e-bill sheet's result card. */
export function Notice({ text, tone = 'info' }: { text: string; tone?: 'info' | 'error' | 'done' }) {
  const t = tone === 'error'
    ? { bg: QuinckleColors.dangerSoft, border: QuinckleColors.dangerBorder, fg: QuinckleColors.danger }
    : tone === 'done'
      ? { bg: QuinckleColors.successSoft, border: QuinckleColors.successBorder, fg: QuinckleColors.success }
      : { bg: QuinckleColors.surfaceElevated, border: QuinckleColors.borderStrong, fg: QuinckleColors.textPrimary };
  return (
    <View style={[s.notice, { backgroundColor: t.bg, borderColor: t.border }]}>
      <Text style={[s.noticeText, { color: t.fg }]}>{text}</Text>
    </View>
  );
}

/** Four dots that fill as digits are typed, and shake on a wrong PIN. */
export function PinDots({ length, error, shakeKey }: { length: number; error?: boolean; shakeKey: number }) {
  const x = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!shakeKey) return;
    Animated.sequence([
      Animated.timing(x, { toValue: -10, duration: 50, useNativeDriver: true }),
      Animated.timing(x, { toValue: 9, duration: 50, useNativeDriver: true }),
      Animated.timing(x, { toValue: -6, duration: 50, useNativeDriver: true }),
      Animated.timing(x, { toValue: 4, duration: 50, useNativeDriver: true }),
      Animated.timing(x, { toValue: 0, duration: 50, useNativeDriver: true }),
    ]).start();
  }, [shakeKey, x]);
  return (
    <Animated.View style={[s.dots, { transform: [{ translateX: x }] }]}>
      {Array.from({ length: PIN_LENGTH }).map((_, i) => (
        <View
          key={i}
          style={[s.dot, { borderColor: error ? QuinckleColors.danger : QuinckleColors.textTertiary },
            i < length && { backgroundColor: QuinckleColors.textPrimary, borderColor: QuinckleColors.textPrimary }]}
        />
      ))}
    </Animated.View>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];

export function PinPad({ onDigit, onDelete, disabled, size = 72 }: {
  onDigit: (d: string) => void; onDelete: () => void; disabled?: boolean; size?: number;
}) {
  return (
    <View style={[s.pad, { width: size * 3 + 22 * 2 }]}>
      {KEYS.map((k, i) => (
        <Pressable
          key={i}
          disabled={!k || disabled}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            if (k === 'del') onDelete(); else onDigit(k);
          }}
          accessibilityRole="button"
          accessibilityLabel={k === 'del' ? 'Delete' : k}
          style={({ pressed }) => [
            s.key,
            { width: size, height: size, borderRadius: size / 2 },
            k === 'del' && { backgroundColor: 'transparent' },
            !k && { opacity: 0 },
            pressed && { backgroundColor: QuinckleColors.surfaceMutedHover },
            disabled && { opacity: 0.4 },
          ]}
        >
          {k === 'del'
            ? <Ionicons name="backspace-outline" size={24} color={QuinckleColors.textPrimary} />
            : <Text style={s.keyText}>{k}</Text>}
        </Pressable>
      ))}
    </View>
  );
}

export const deviceStyles = StyleSheet.create({
  title: { color: QuinckleColors.textPrimary, fontSize: 26, fontWeight: '700', letterSpacing: -0.6 },
  sub: { color: QuinckleColors.textSecondary, fontSize: 15, lineHeight: 21 },
  hint: { color: QuinckleColors.textTertiary, fontSize: 12.5 },
  label: { color: QuinckleColors.textSecondary, fontSize: 12.5, fontWeight: '600' },
});

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: QuinckleColors.background, paddingHorizontal: Spacing.xl },
  back: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, alignSelf: 'flex-start', paddingVertical: Spacing.sm },
  backText: { color: QuinckleColors.textSecondary, fontSize: 15, fontWeight: '500' },
  btn: { height: 52, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.lg },
  btnPrimary: { backgroundColor: QuinckleColors.textPrimary },
  btnPrimaryText: { color: QuinckleColors.background, fontSize: 15, fontWeight: '800' },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: QuinckleColors.borderStrong },
  btnGhostText: { color: QuinckleColors.textPrimary, fontSize: 15, fontWeight: '700' },
  avatar: {
    backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 1, borderColor: QuinckleColors.border,
    alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
  },
  avatarText: { color: QuinckleColors.textPrimary, fontWeight: '700' },
  notice: { paddingHorizontal: Spacing.md, paddingVertical: 10, borderRadius: Radius.md, borderWidth: 1 },
  noticeText: { fontSize: 13.5, fontWeight: '600' },
  dots: { flexDirection: 'row', gap: 18, justifyContent: 'center' },
  dot: { width: 15, height: 15, borderRadius: 8, borderWidth: 1.5 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 14, justifyContent: 'center' },
  key: { backgroundColor: QuinckleColors.surfaceElevated, alignItems: 'center', justifyContent: 'center' },
  keyText: { color: QuinckleColors.textPrimary, fontSize: 28, fontWeight: '400' },
});
