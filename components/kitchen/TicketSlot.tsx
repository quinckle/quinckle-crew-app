/**
 * One card's place on the kitchen board (KitchenBoard): it sits at a position,
 * glides when that changes, and shows "All served" before it leaves. Also the
 * column maths the board and its skeleton share.
 */
import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text } from 'react-native';
import { QuinckleColors as C } from '../../constants/Colors';

export const MASONRY_GAP = 14;
const native = Platform.OS !== 'web';

/** How a card leaves: served shows the tick first; gone (cancelled, moved) just fades. */
export type Leave = 'served' | 'gone';
/** Tick shown this long before the card fades. */
export const SERVED_HOLD_MS = 1100;
const FADE_MS = 240;
const GLIDE_MS = 320;

/** How many columns fit, and how wide each one is once they fill the row. */
export function masonryColumns(width: number, paddingH: number, minColW: number) {
  const inner = Math.max(0, width - paddingH * 2);
  const count = Math.max(1, Math.floor((inner + MASONRY_GAP) / (minColW + MASONRY_GAP)));
  return { count, colW: (inner - MASONRY_GAP * (count - 1)) / count };
}

function ServedCover() {
  const fade = useRef(new Animated.Value(0)).current;
  const grow = useRef(new Animated.Value(0.6)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: native }),
      Animated.timing(grow, { toValue: 1, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: native }),
    ]).start();
  }, [fade, grow]);
  return (
    <Animated.View style={[st.cover, { opacity: fade }]} accessibilityLabel="All served">
      <Animated.View style={{ transform: [{ scale: grow }] }}>
        <Ionicons name="checkmark-circle" size={64} color={C.success} />
      </Animated.View>
      <Text style={st.coverText}>All served</Text>
    </Animated.View>
  );
}

export function Slot({ x, y, width, leave, onHeight, onGone, children }: {
  x: number; y: number; width: number; leave?: Leave;
  onHeight: (h: number) => void; onGone: () => void; children: React.ReactNode;
}) {
  const pos = useRef(new Animated.ValueXY({ x, y })).current;
  const fade = useRef(new Animated.Value(0)).current;
  const shrink = useRef(new Animated.Value(1)).current;
  const placed = useRef(false);

  // Arrive: a short fade in place.
  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: native }).start();
  }, [fade]);

  // Glide to a new spot; the first placement is instant.
  useEffect(() => {
    if (!placed.current) { placed.current = true; pos.setValue({ x, y }); return; }
    Animated.timing(pos, { toValue: { x, y }, duration: GLIDE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
  }, [x, y, pos]);

  // Leave: served holds the tick, then fades; the parent drops the card after.
  const goneRef = useRef(onGone);
  useEffect(() => { goneRef.current = onGone; });
  useEffect(() => {
    if (!leave) return;
    const hold = leave === 'served' ? SERVED_HOLD_MS : 0;
    let cancelled = false;
    const t = setTimeout(() => {
      Animated.parallel([
        Animated.timing(fade, { toValue: 0, duration: FADE_MS, easing: Easing.in(Easing.quad), useNativeDriver: native }),
        Animated.timing(shrink, { toValue: 0.96, duration: FADE_MS, easing: Easing.in(Easing.quad), useNativeDriver: native }),
      ]).start(({ finished }) => { if (finished && !cancelled) goneRef.current(); });
    }, hold);
    // Called off mid-way (a waiter undid the last serve): the card comes back.
    return () => {
      cancelled = true;
      clearTimeout(t);
      Animated.parallel([
        Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: native }),
        Animated.timing(shrink, { toValue: 1, duration: 200, useNativeDriver: native }),
      ]).start();
    };
  }, [leave, fade, shrink]);

  return (
    <Animated.View
      onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
      pointerEvents={leave ? 'none' : 'auto'}
      style={[st.slot, { width, opacity: fade, transform: [...pos.getTranslateTransform(), { scale: shrink }] }]}
    >
      {children}
      {leave === 'served' && <ServedCover />}
    </Animated.View>
  );
}

const st = StyleSheet.create({
  slot: { position: 'absolute', left: 0, top: 0 },
  cover: {
    ...StyleSheet.absoluteFillObject, borderRadius: 18, backgroundColor: 'rgba(9,9,11,0.84)',
    alignItems: 'center', justifyContent: 'center', gap: 10,
  },
  coverText: { color: C.textPrimary, fontSize: 18, fontWeight: '700' },
});
