import React from 'react';
import { StyleSheet, View } from 'react-native';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { Skeleton } from './Skeleton';

const CARD_COUNT = 6;

const SkeletonCard: React.FC = () => (
  <View style={styles.card}>
    <View style={styles.cardHeader}>
      <View>
        <Skeleton width={56} height={22} radius={6} />
        <Skeleton
          width={48}
          height={10}
          radius={4}
          style={{ marginTop: 8 }}
        />
      </View>
      <Skeleton width={72} height={20} radius={Radius.pill} />
    </View>

    <View style={styles.cardBottom}>
      <Skeleton width={80} height={18} radius={6} />
      <Skeleton
        width={60}
        height={10}
        radius={4}
        style={{ marginTop: 6 }}
      />
    </View>
  </View>
);

export const TableSkeleton: React.FC = () => {
  // Build (CARD_COUNT / 2) rows of 2 cards each — mirrors FlatList numColumns=2
  // with columnWrapperStyle so the layout matches pixel-for-pixel.
  const rowCount = Math.ceil(CARD_COUNT / 2);

  return (
    <View style={styles.grid}>
      {Array.from({ length: rowCount }).map((_, rowIdx) => (
        <View key={rowIdx} style={styles.row}>
          <SkeletonCard />
          <SkeletonCard />
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  grid: {
    paddingBottom: 100,
    gap: Spacing.md,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  card: {
    flex: 1,
    maxWidth: '49%',
    minHeight: 130,
    backgroundColor: QuinckleColors.surface,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    borderRadius: Radius.lg,
    padding: Spacing.lg,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  cardBottom: {
    marginTop: Spacing.md,
  },
});

export default TableSkeleton;
