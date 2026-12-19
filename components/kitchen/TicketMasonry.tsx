/**
 * Kitchen tickets laid out like bricks: as many columns as fit across the
 * screen, and each next ticket (oldest first) drops into whichever column is
 * shortest, so cards of different heights sit snug under each other and the
 * screen scrolls down, not sideways.
 */
import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

export const MASONRY_GAP = 14;

/** How many columns fit, and how wide each one is once they fill the row. */
export function masonryColumns(width: number, paddingH: number, minColW: number) {
  const inner = Math.max(0, width - paddingH * 2);
  const count = Math.max(1, Math.floor((inner + MASONRY_GAP) / (minColW + MASONRY_GAP)));
  return { count, colW: (inner - MASONRY_GAP * (count - 1)) / count };
}

export function TicketMasonry<T>({ data, keyOf, estimate, renderItem, width, minColW, paddingH, paddingBottom }: {
  data: T[];
  keyOf: (item: T) => string;
  /** Height guess until a card has been measured, so the first layout is close. */
  estimate: (item: T) => number;
  renderItem: (item: T) => React.ReactNode;
  width: number;
  minColW: number;
  paddingH: number;
  paddingBottom: number;
}) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const { count, colW } = masonryColumns(width, paddingH, minColW);

  // Oldest first, each into the shortest column (leftmost wins a tie).
  const columns: T[][] = Array.from({ length: count }, () => []);
  const colH = new Array<number>(count).fill(0);
  for (const item of data) {
    let c = 0;
    for (let i = 1; i < count; i++) if (colH[i] < colH[c] - 1) c = i;
    columns[c].push(item);
    colH[c] += (heights[keyOf(item)] ?? estimate(item)) + MASONRY_GAP;
  }

  const measure = (key: string, h: number) =>
    setHeights((prev) => (Math.abs((prev[key] ?? -1) - h) < 1 ? prev : { ...prev, [key]: h }));

  return (
    <ScrollView
      style={st.scroll}
      contentContainerStyle={[st.row, { paddingHorizontal: paddingH, paddingBottom }]}
      showsVerticalScrollIndicator={false}
    >
      {columns.map((col, i) => (
        <View key={i} style={[st.col, { width: colW }]}>
          {col.map((item) => {
            const key = keyOf(item);
            return (
              <View key={key} onLayout={(e) => measure(key, e.nativeEvent.layout.height)}>
                {renderItem(item)}
              </View>
            );
          })}
        </View>
      ))}
    </ScrollView>
  );
}

const st = StyleSheet.create({
  scroll: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: MASONRY_GAP },
  col: { gap: MASONRY_GAP },
});
