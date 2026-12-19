/**
 * RailSkeleton — what the Kitchen device shows while the queue first loads.
 * Same footprint as RailTicket, in the same brick columns as TicketMasonry
 * on a tablet, one column on a phone.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Skeleton } from '../ui/Skeleton';
import { MASONRY_GAP, masonryColumns } from './TicketMasonry';
import { QuinckleColors as C, Spacing } from '../../constants/Colors';

const NAME_WIDTHS: `${number}%`[] = ['78%', '62%', '70%', '54%', '66%'];
const ITEM_COUNTS = [4, 3, 5, 3, 4, 2];

function TicketSkeleton({ items }: { items: number }) {
  return (
    <View style={st.ticket}>
      <View style={st.head}>
        <View style={st.headText}>
          <Skeleton width={96} height={30} radius={8} />
          <Skeleton width={110} height={11} radius={4} style={{ marginTop: 8 }} />
        </View>
        <Skeleton width={52} height={15} radius={4} style={{ marginTop: 8 }} />
      </View>
      <View style={st.gap} />
      {Array.from({ length: items }).map((_, i) => (
        <View key={i} style={st.item}>
          <Skeleton width={22} height={17} radius={4} />
          <Skeleton width={NAME_WIDTHS[i % NAME_WIDTHS.length]} height={15} radius={4} />
        </View>
      ))}
    </View>
  );
}

export function RailSkeleton({ narrow, width, minColW }: { narrow: boolean; width: number; minColW: number }) {
  if (narrow) {
    return (
      <View style={[st.wrap, st.column]} accessibilityLabel="Loading orders">
        <TicketSkeleton items={ITEM_COUNTS[0]} />
        <TicketSkeleton items={ITEM_COUNTS[1]} />
      </View>
    );
  }
  // Two tickets a column, uneven, so it reads like the brick layout it turns into.
  const { count, colW } = masonryColumns(width, Spacing.xl, minColW);
  return (
    <View style={[st.wrap, st.rail]} accessibilityLabel="Loading orders">
      {Array.from({ length: count }).map((_, c) => (
        <View key={c} style={[st.col, { width: colW }]}>
          <TicketSkeleton items={ITEM_COUNTS[c % ITEM_COUNTS.length]} />
          <TicketSkeleton items={ITEM_COUNTS[(c + 3) % ITEM_COUNTS.length]} />
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, gap: MASONRY_GAP, overflow: 'hidden' },
  col: { gap: MASONRY_GAP },
  column: { paddingHorizontal: Spacing.lg },
  rail: { flexDirection: 'row', paddingHorizontal: Spacing.xl, alignItems: 'flex-start' },
  ticket: {
    backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 18,
    paddingHorizontal: 18, paddingTop: 18, paddingBottom: Spacing.lg,
  },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.md },
  headText: { flex: 1 },
  gap: { height: 22 }, // header padding + gap on RailTicket
  item: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 48, paddingVertical: 6 },
});
