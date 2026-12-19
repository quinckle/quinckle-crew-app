/**
 * Swipe-to-confirm bar — the one ending for every payment method.
 *
 *   [ ✕ ]  [ →  Swipe to confirm  › ]
 *
 * ✕ cancels, and is left out when there is no `onCancel` (a sheet with its own
 * ✕) so the track takes the full width. Dragging the white handle past 85% of the track calls
 * `onConfirm`; the handle then parks at the end and shows `busyLabel` while
 * `busy` is true, and springs home when it goes false again (an error). If the
 * caller never goes busy (it stopped on a check of its own), it springs home
 * by itself. `disabled` greys the track and locks the handle.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Animated, PanResponder, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { QuinckleColors as C, Radius } from '../../constants/Colors';

const TRACK_H = 56;
const THUMB = 46;
const PAD = 4;

export function SwipeConfirm({
  onConfirm, onCancel, busy = false, disabled = false, label = 'Swipe to confirm', busyLabel = 'Recording…',
}: {
  onConfirm: () => void;
  onCancel?: () => void;
  busy?: boolean;
  disabled?: boolean;
  label?: string;
  busyLabel?: string;
}) {
  const x = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  const max = Math.max(0, width - THUMB - PAD * 2);
  // The pan handlers are created once, so they read the latest values here.
  const maxRef = useRef(0);
  const lockedRef = useRef(busy || disabled);
  const busyRef = useRef(busy);
  const confirmRef = useRef(onConfirm);
  useEffect(() => {
    maxRef.current = max; lockedRef.current = busy || disabled; busyRef.current = busy; confirmRef.current = onConfirm;
  });

  const home = () => Animated.spring(x, { toValue: 0, useNativeDriver: false, bounciness: 0, speed: 20 }).start();

  // Busy: park the handle at the end; idle again (after an error): bring it home.
  useEffect(() => {
    Animated.spring(x, { toValue: busy ? max : 0, useNativeDriver: false, bounciness: 0, speed: 20 }).start();
  }, [busy, x, max]);

  const fire = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    confirmRef.current();
    // The caller stopped before going busy (an alert of its own): come back.
    setTimeout(() => { if (!busyRef.current) home(); }, 700);
  };

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => !lockedRef.current,
    onMoveShouldSetPanResponder: (_, g) => !lockedRef.current && Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, Math.min(maxRef.current, g.dx))),
    onPanResponderRelease: (_, g) => {
      const m = maxRef.current;
      if (m > 0 && g.dx >= m * 0.85) {
        Animated.timing(x, { toValue: m, duration: 120, useNativeDriver: false }).start(() => fire());
      } else {
        home();
      }
    },
    onPanResponderTerminate: () => home(),
  })).current;

  const labelOpacity = x.interpolate({ inputRange: [0, Math.max(1, max * 0.6)], outputRange: [1, 0], extrapolate: 'clamp' });

  return (
    <View style={styles.row}>
      {onCancel && (
        <TouchableOpacity
          style={[styles.cancel, busy && { opacity: 0.4 }]}
          onPress={onCancel}
          disabled={busy}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <Ionicons name="close" size={22} color={C.textSecondary} />
        </TouchableOpacity>
      )}
      <View
        style={[styles.track, disabled && !busy && { opacity: 0.4 }]}
        onLayout={e => setWidth(e.nativeEvent.layout.width)}
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityState={{ disabled: disabled || busy, busy }}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={() => { if (!lockedRef.current) fire(); }}
      >
        <Animated.View style={[styles.fill, { width: Animated.add(x, THUMB + PAD * 2) }]} />
        {busy ? (
          <View style={[styles.label, { paddingLeft: 0, paddingRight: THUMB + PAD * 2 }]} pointerEvents="none">
            <Spinner size="small" color={C.textSecondary} />
            <Text style={styles.busyText}>{busyLabel}</Text>
          </View>
        ) : (
          <Animated.View style={[styles.label, { opacity: labelOpacity }]} pointerEvents="none">
            <Text style={styles.labelText}>{label}</Text>
            <Ionicons name="chevron-forward" size={16} color={C.textTertiary} />
          </Animated.View>
        )}
        <Animated.View {...pan.panHandlers} style={[styles.thumb, { transform: [{ translateX: x }] }]}>
          <Ionicons name="arrow-forward" size={20} color={C.background} />
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10 },
  cancel: {
    width: TRACK_H, height: TRACK_H, borderRadius: Radius.md,
    backgroundColor: C.surfaceMuted, borderWidth: 1, borderColor: C.border,
    alignItems: 'center', justifyContent: 'center',
  },
  track: {
    flex: 1, height: TRACK_H, borderRadius: Radius.md, backgroundColor: C.surfaceElevated,
    borderWidth: 1, borderColor: C.border, overflow: 'hidden', justifyContent: 'center',
  },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.06)' },
  label: {
    position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingLeft: THUMB,
  },
  labelText: { color: C.textPrimary, fontSize: 15, fontWeight: '700' },
  busyText: { color: C.textSecondary, fontSize: 14, fontWeight: '600' },
  thumb: {
    position: 'absolute', left: PAD, top: PAD - 1, width: THUMB, height: THUMB, borderRadius: 9,
    backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center',
  },
});
