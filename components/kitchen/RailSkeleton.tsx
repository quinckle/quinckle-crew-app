/**
 * RailSkeleton — what the Kitchen device shows while the queue first loads.
 * Same footprint as RailTicket: a rail of tickets on a tablet, a column on a phone.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Skeleton } from '../ui/Skeleton';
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

export function RailSkeleton({ narrow, width, ticketWidth }: { narrow: boolean; width: number; ticketWidth: number }) {
  // Enough tickets to fill the rail edge to edge, so nothing pops in at the side.
  const count = narrow ? 2 : Math.min(6, Math.max(1, Math.ceil((width - Spacing.xl * 2) / (ticketWidth + 14))));
  return (
    <View style={[st.wrap, narrow ? st.column : st.rail]} accessibilityLabel="Loading orders">
      {Array.from({ length: count }).map((_, i) => (
        <View key={i} style={narrow ? undefined : { width: ticketWidth }}>
          <TicketSkeleton items={ITEM_COUNTS[i % ITEM_COUNTS.length]} />
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, gap: 14, overflow: 'hidden' },
  column: { paddingHorizontal: Spacing.lg },
  rail: { flexDirection: 'row', paddingHorizontal: Spacing.xl, alignItems: 'flex-start' },
  ticket: {
    backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 18,
    paddingHorizontal: 18, paddingTop: 18, paddingBottom: Spacing.lg,
  },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.md },
  headText: { flex: 1 },
  gap: { height: Spacing.lg },
  item: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 48, paddingVertical: 6 },
});
