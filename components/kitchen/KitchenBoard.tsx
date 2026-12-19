/**
 * The kitchen board: cards laid out like bricks, each next one (oldest first)
 * into whichever column is shortest, in two arrangements of the same cards.
 *
 * orders: every order on its own.
 * tables: a table with two or more open orders gets one larger card around
 *         them; a table with a single order looks the same in both.
 *
 * Cards are placed by position, so switching view moves the very same cards:
 * they glide into their table while its card fades in behind them.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { QuinckleColors as C } from '../../constants/Colors';
import { MASONRY_GAP, Slot, masonryColumns, type Leave } from './TicketSlot';

export type BoardView = 'orders' | 'tables';
type Box = { x: number; y: number; width: number; height: number };

const PAD = 8;
const HEAD_H = 62;
const native = Platform.OS !== 'web';
const ease = { duration: 320, easing: Easing.out(Easing.cubic) };

/** The larger card behind a table's orders. box = null fades it out where it was. */
function TableCard({ box, title, detail }: { box: Box | null; title: string; detail: string }) {
  // Where and what it last was, so it fades out unchanged.
  const [last, setLast] = useState(box && { ...box, title, detail });
  if (box && (!last || box.x !== last.x || box.y !== last.y || box.height !== last.height || box.width !== last.width
    || title !== last.title || detail !== last.detail)) setLast({ ...box, title, detail });
  const on = box !== null;
  const fade = useRef(new Animated.Value(0)).current;
  const pos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const tall = useRef(new Animated.Value(0)).current;
  const wasOn = useRef(false);
  const { x = 0, y = 0, height = 0 } = last ?? {};

  useEffect(() => {
    Animated.timing(fade, { toValue: on ? 1 : 0, duration: on ? 260 : 160, delay: on ? 80 : 0, useNativeDriver: native }).start();
  }, [on, fade]);
  useEffect(() => {
    if (!on) { wasOn.current = false; return; }
    // Appears in place; after that it moves and stretches with its orders.
    if (!wasOn.current) { wasOn.current = true; pos.setValue({ x, y }); tall.setValue(height); return; }
    Animated.timing(pos, { toValue: { x, y }, ...ease, useNativeDriver: native }).start();
    Animated.timing(tall, { toValue: height, ...ease, useNativeDriver: false }).start();
  }, [on, x, y, height, pos, tall]);

  if (!last) return null;
  return (
    <Animated.View pointerEvents="none" aria-hidden={!on} style={[st.abs, { opacity: fade, transform: pos.getTranslateTransform() }]}>
      <Animated.View style={[st.card, { width: last.width, height: tall }]}>
        <View style={st.head}>
          <Text style={st.title} numberOfLines={1}>{last.title}</Text>
          <Text style={st.detail} numberOfLines={1}>{last.detail}</Text>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

export function KitchenBoard<T>({ data, view, keyOf, groupOf, groupTitle, groupDetail, estimate, renderItem, width, minColW, paddingH, paddingBottom, leaving, onGone }: {
  /** Oldest first. */
  data: T[];
  view: BoardView;
  keyOf: (item: T) => string;
  groupOf: (item: T) => string;
  groupTitle: (items: T[]) => string;
  groupDetail: (items: T[]) => string;
  estimate: (item: T) => number;
  renderItem: (item: T, inTable: boolean) => React.ReactNode;
  width: number;
  minColW: number;
  paddingH: number;
  paddingBottom: number;
  leaving?: Record<string, Leave>;
  onGone?: (key: string) => void;
}) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const { count, colW } = masonryColumns(width, paddingH, minColW);
  const heightOf = (item: T) => heights[keyOf(item)] ?? estimate(item);

  const groups = new Map<string, T[]>();
  for (const item of data) groups.set(groupOf(item), [...(groups.get(groupOf(item)) ?? []), item]);
  // One brick per order, or per table (a table sits where its oldest order would).
  const bricks = view === 'tables' ? [...groups.entries()] : data.map((i) => [groupOf(i), [i]] as [string, T[]]);

  const colH = new Array<number>(count).fill(0);
  const spots = new Map<string, { x: number; y: number; w: number; inTable: boolean }>();
  const boxes = new Map<string, Box>();
  for (const [key, items] of bricks) {
    const wrapped = items.length > 1;
    // A table's card is two columns wide where there is room, its orders side by side.
    const span = wrapped ? Math.min(2, count) : 1;
    const topAt = (c: number) => Math.max(...colH.slice(c, c + span));
    let c = 0;
    for (let i = 1; i + span <= count; i++) if (topAt(i) < topAt(c) - 1) c = i;
    const x = paddingH + c * (colW + MASONRY_GAP);
    const top = topAt(c);
    const width = colW * span + MASONRY_GAP * (span - 1);
    const pad = wrapped ? PAD : 0;
    const w = (width - pad * (span + 1)) / span;
    const inner = new Array<number>(span).fill(top + (wrapped ? HEAD_H : 0));
    for (const item of items) {
      const k = inner.indexOf(Math.min(...inner));
      spots.set(keyOf(item), { x: x + pad + k * (w + pad), y: inner[k], w, inTable: wrapped });
      inner[k] += heightOf(item) + pad;
    }
    const height = Math.max(...inner) - top;
    if (wrapped) boxes.set(key, { x, y: top, width, height });
    for (let i = c; i < c + span; i++) colH[i] = top + height + MASONRY_GAP;
  }
  const height = Math.max(0, ...colH) - (data.length ? MASONRY_GAP : 0);

  const measure = (key: string, h: number) =>
    setHeights((prev) => (Math.abs((prev[key] ?? -1) - h) < 1 ? prev : { ...prev, [key]: h }));

  return (
    <ScrollView style={st.scroll} contentContainerStyle={{ paddingBottom }} showsVerticalScrollIndicator={false}>
      <View style={{ height }}>
        {[...groups.entries()].map(([key, items]) => (
          <TableCard key={`table-${key}`} box={boxes.get(key) ?? null} title={groupTitle(items)} detail={groupDetail(items)} />
        ))}
        {data.map((item) => {
          const key = keyOf(item);
          const s = spots.get(key)!;
          return (
            <Slot key={key} x={s.x} y={s.y} width={s.w} leave={leaving?.[key]} onHeight={(h) => measure(key, h)} onGone={() => onGone?.(key)}>
              {renderItem(item, s.inTable)}
            </Slot>
          );
        })}
      </View>
    </ScrollView>
  );
}

const st = StyleSheet.create({
  scroll: { flex: 1 },
  abs: { position: 'absolute', left: 0, top: 0 },
  card: { backgroundColor: C.surfaceElevated, borderRadius: 24, borderWidth: 1, borderColor: C.borderStrong, overflow: 'hidden' },
  head: { height: HEAD_H, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 18 },
  title: { flexShrink: 1, color: C.textPrimary, fontSize: 30, lineHeight: 34, fontWeight: '800', letterSpacing: -1 },
  detail: { color: C.textSecondary, fontSize: 14, fontWeight: '600' },
});
