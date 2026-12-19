/**
 * Kitchen tickets laid out like bricks: as many columns as fit across the
 * screen, and each next ticket (oldest first) drops into whichever column is
 * shortest, so cards of different heights sit snug under each other and the
 * screen scrolls down, not sideways.
 *
 * Every card is placed by position, not by column, so when one leaves the rest
 * glide to their new spots, even into another column.
 */
import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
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

function Slot({ x, y, width, leave, onHeight, onGone, children }: {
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

export function TicketMasonry<T>({ data, keyOf, estimate, renderItem, width, minColW, paddingH, paddingBottom, leaving, onGone }: {
  data: T[];
  keyOf: (item: T) => string;
  /** Height guess until a card has been measured, so the first layout is close. */
  estimate: (item: T) => number;
  renderItem: (item: T) => React.ReactNode;
  width: number;
  minColW: number;
  paddingH: number;
  paddingBottom: number;
  /** Cards on their way out, and how. They keep their spot until gone. */
  leaving?: Record<string, Leave>;
  onGone?: (key: string) => void;
}) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const { count, colW } = masonryColumns(width, paddingH, minColW);

  // Oldest first, each into the shortest column (leftmost wins a tie).
  const colH = new Array<number>(count).fill(0);
  const spots = data.map((item) => {
    let c = 0;
    for (let i = 1; i < count; i++) if (colH[i] < colH[c] - 1) c = i;
    const y = colH[c];
    colH[c] += (heights[keyOf(item)] ?? estimate(item)) + MASONRY_GAP;
    return { item, x: paddingH + c * (colW + MASONRY_GAP), y };
  });
  const height = Math.max(0, ...colH) - (data.length ? MASONRY_GAP : 0);

  const measure = (key: string, h: number) =>
    setHeights((prev) => (Math.abs((prev[key] ?? -1) - h) < 1 ? prev : { ...prev, [key]: h }));

  return (
    <ScrollView style={st.scroll} contentContainerStyle={{ paddingBottom }} showsVerticalScrollIndicator={false}>
      <View style={{ height }}>
        {spots.map(({ item, x, y }) => {
          const key = keyOf(item);
          return (
            <Slot
              key={key}
              x={x}
              y={y}
              width={colW}
              leave={leaving?.[key]}
              onHeight={(h) => measure(key, h)}
              onGone={() => onGone?.(key)}
            >
              {renderItem(item)}
            </Slot>
          );
        })}
      </View>
    </ScrollView>
  );
}

const st = StyleSheet.create({
  scroll: { flex: 1 },
  slot: { position: 'absolute', left: 0, top: 0 },
  cover: {
    ...StyleSheet.absoluteFillObject, borderRadius: 18, backgroundColor: 'rgba(9,9,11,0.84)',
    alignItems: 'center', justifyContent: 'center', gap: 10,
  },
  coverText: { color: C.textPrimary, fontSize: 18, fontWeight: '700' },
});
