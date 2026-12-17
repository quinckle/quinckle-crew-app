import React from 'react';
import { StyleSheet, View } from 'react-native';
import { QuinckleColors, Spacing } from '../../constants/Colors';
import { Skeleton } from './Skeleton';

const ACTIVE_CARD_COUNT = 3;
const CONFIRMED_ROW_COUNT = 4;

const ActiveCardSkeleton: React.FC = () => (
  <View style={styles.activeCard}>
    <View style={styles.activeTop}>
      <View style={styles.titleCluster}>
        <Skeleton width={78} height={28} radius={8} />
        <Skeleton width={90} height={18} radius={999} style={{ marginTop: 8 }} />
      </View>
      <Skeleton width={52} height={12} radius={4} />
    </View>

    <View style={styles.activeBody}>
      <Skeleton width={90} height={11} radius={4} />
      <Skeleton width="62%" height={34} radius={8} style={{ marginTop: 6 }} />
      <Skeleton width="48%" height={13} radius={4} style={{ marginTop: 12 }} />
      <Skeleton width="38%" height={13} radius={4} style={{ marginTop: 8 }} />
    </View>

    <Skeleton width="100%" height={44} radius={14} />
  </View>
);

const ConfirmedRowSkeleton: React.FC = () => (
  <View style={styles.confirmedRow}>
    <View style={styles.confirmedLeft}>
      <View style={styles.confirmedTopLine}>
        <Skeleton width={78} height={14} radius={4} />
        <Skeleton width={84} height={18} radius={999} />
      </View>
      <Skeleton width="54%" height={11} radius={4} style={{ marginTop: 9 }} />
      <Skeleton width="42%" height={11} radius={4} style={{ marginTop: 6 }} />
    </View>
    <View style={styles.confirmedRight}>
      <Skeleton width={48} height={11} radius={4} />
      <Skeleton width={72} height={18} radius={4} style={{ marginTop: 8 }} />
    </View>
  </View>
);

const SectionSkeleton: React.FC<{
  titleWidth: number;
  subtitleWidth: number;
  active?: boolean;
}> = ({ titleWidth, subtitleWidth, active }) => (
  <View style={styles.section}>
    <View style={[styles.sectionHeader, active && styles.sectionHeaderActive]}>
      <Skeleton width={titleWidth} height={14} radius={4} />
      <Skeleton width={subtitleWidth} height={12} radius={4} />
    </View>
    <View style={styles.sectionBody}>
      {active
        ? Array.from({ length: ACTIVE_CARD_COUNT }).map((_, idx) => (
            <ActiveCardSkeleton key={idx} />
          ))
        : Array.from({ length: CONFIRMED_ROW_COUNT }).map((_, idx) => (
            <ConfirmedRowSkeleton key={idx} />
          ))}
    </View>
  </View>
);

export const CashCollectionSkeleton: React.FC = () => {
  return (
    <View style={styles.container}>
      <SectionSkeleton
        active
       
        titleWidth={138}
        subtitleWidth={110}
      />
      <SectionSkeleton
       
        titleWidth={124}
        subtitleWidth={96}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingBottom: 100,
  },
  section: {
    paddingTop: Spacing.sm,
    marginBottom: Spacing.md,
  },
  sectionHeader: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  sectionHeaderActive: {
    marginTop: Spacing.xs,
  },
  sectionBody: {
    gap: Spacing.sm,
  },
  activeCard: {
    marginHorizontal: Spacing.lg,
    backgroundColor: QuinckleColors.surface,
    borderRadius: 22,
    padding: Spacing.lg,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    overflow: 'hidden',
  },
  activeTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  titleCluster: {
    flex: 1,
    paddingRight: 12,
  },
  activeBody: {
    marginBottom: 14,
  },
  confirmedRow: {
    marginHorizontal: Spacing.lg,
    paddingVertical: 12,
    paddingHorizontal: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: QuinckleColors.border,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
  },
  confirmedLeft: {
    flex: 1,
    paddingRight: 8,
  },
  confirmedRight: {
    alignItems: 'flex-end',
    minWidth: 74,
  },
  confirmedTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});

export default CashCollectionSkeleton;
