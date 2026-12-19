/**
 * KitchenSkeleton — placeholder for the cook ticket list.
 * Three placeholder cards matching the real KitchenTicketCard footprint.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Skeleton } from './Skeleton';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';

const CARD_COUNT          = 3;

function TicketSkeletonCard() {
  return (
    <View style={styles.card}>
      {/* Left accent strip */}
      <View style={styles.accent} />
      <View style={styles.body}>
        {/* Header */}
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <Skeleton width={42}  height={22} radius={6} />
            <Skeleton width={38}  height={20} radius={Radius.sm} style={{ marginLeft: Spacing.sm }} />
          </View>
          <Skeleton width={66} height={22} radius={Radius.sm} />
        </View>

        {/* Progress row */}
        <View style={styles.progressRow}>
          <Skeleton width={'92%' as any} height={4} radius={2} />
          <Skeleton width={24}  height={10} radius={3} style={{ marginLeft: Spacing.sm }} />
        </View>

        {/* Item rows */}
        {[0, 1, 2].map((i) => (
          <View key={i} style={styles.itemRow}>
            <Skeleton width={22} height={22} radius={11} />
            <View style={{ marginLeft: Spacing.sm, flex: 1 }}>
              <Skeleton
                width={i === 0 ? '76%' : i === 1 ? '64%' : '52%' as any}
                height={12}
                radius={4}
              />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

export function KitchenSkeleton() {
  return (
    <View style={styles.container}>
      {Array.from({ length: CARD_COUNT }).map((_, i) => (
        <TicketSkeletonCard key={i} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.md,
  },
  card: {
    flexDirection:   'row',
    backgroundColor: QuinckleColors.surface,
    borderRadius:    Radius.lg,
    borderWidth:     1,
    borderColor:     QuinckleColors.border,
    overflow:        'hidden',
  },
  accent: {
    width:           3,
    alignSelf:       'stretch',
    backgroundColor: QuinckleColors.borderStrong,
  },
  body: {
    flex:    1,
    padding: Spacing.lg,
  },
  headerRow: {
    flexDirection:  'row',
    alignItems:     'center',
    justifyContent: 'space-between',
    marginBottom:   Spacing.md,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems:    'center',
  },
  progressRow: {
    flexDirection: 'row',
    alignItems:    'center',
    marginBottom:  Spacing.md,
  },
  itemRow: {
    flexDirection:   'row',
    alignItems:      'center',
    paddingVertical: 6,
  },
});
