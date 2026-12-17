import React from 'react';
import { StyleSheet, View } from 'react-native';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { Skeleton } from './Skeleton';

const CARD_COUNT = 4;

/** One placeholder takeaway card — mirrors the real card's top row (token +
 *  customer on the left, status/total on the right), a divider, and two item
 *  lines, so the swap to real data doesn't shift the layout. */
const SkeletonCard: React.FC = () => (
  <View style={styles.card}>
    <View style={styles.cardTop}>
      <View style={styles.cardLeft}>
        <Skeleton width={110} height={20} radius={6} />
        <Skeleton width={140} height={12} radius={4} style={{ marginTop: 10 }} />
      </View>
      <View style={styles.cardRight}>
        <Skeleton width={64} height={14} radius={4} />
        <Skeleton width={30} height={30} radius={Radius.md} style={{ marginTop: 10 }} />
      </View>
    </View>
    <View style={styles.divider} />
    <Skeleton width="70%" height={12} radius={4} />
    <Skeleton width="50%" height={12} radius={4} style={{ marginTop: 8 }} />
  </View>
);

export const TakeawaySkeleton: React.FC = () => {
  return (
    <View style={styles.list}>
      {Array.from({ length: CARD_COUNT }).map((_, i) => (
        <SkeletonCard key={i} />
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  list: {
    paddingBottom: 100,
    gap: Spacing.md,
  },
  card: {
    backgroundColor: QuinckleColors.surface,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    borderRadius: Radius.lg,
    padding: Spacing.lg,
    overflow: 'hidden',
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  cardLeft: {
    flex: 1,
  },
  cardRight: {
    alignItems: 'flex-end',
  },
  divider: {
    height: 1,
    backgroundColor: QuinckleColors.border,
    marginVertical: Spacing.md,
  },
});

export default TakeawaySkeleton;
