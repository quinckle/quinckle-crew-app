/**
 * "Print failed" strip for kitchen tickets that print by themselves
 * (services/printFailures). Sits where the No internet strip sits, below it
 * when both show, and stays until the ticket prints or someone closes it.
 *
 * Below it, "KOT not printed" for tickets no printer in the venue put on paper
 * (services/unprintedKots), with Retry to wake the printer's device. Hidden
 * while this device has its own failures: that strip already says it.
 */

import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors, Radius } from '../../constants/Colors';
import { clearAllPrintFailures, retryPrintFailures, usePrintFailures } from '../../services/printFailures';
import { dismissUnprinted, nudgeUnprinted, useUnprintedKots } from '../../services/unprintedKots';

const ROW_H = 48;

export function PrintFailedFrame({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { failures, retrying } = usePrintFailures();
  const unprinted = useUnprintedKots();
  const showFailed = failures.length > 0;
  const showUnprinted = !showFailed && unprinted.orders.length > 0;
  const visible = showFailed || showUnprinted;

  return (
    <View style={styles.fill}>
      {showUnprinted && (
        <View
          style={[styles.bar, { paddingTop: insets.top, height: insets.top + ROW_H }]}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          <View style={styles.row}>
            <Ionicons name="print-outline" size={17} color={QuinckleColors.warning} />
            <Text style={styles.title} numberOfLines={1}>
              KOT not printed
              <Text style={styles.sub}>
                {unprinted.orders.length === 1 ? ` · ${unprinted.orders[0].label}` : ` · ${unprinted.orders.length} orders`}
                {unprinted.printerName ? ` · ${unprinted.printerName}` : ''}
              </Text>
            </Text>
            <TouchableOpacity
              style={[styles.button, unprinted.nudging && styles.buttonBusy]}
              onPress={() => void nudgeUnprinted()}
              disabled={unprinted.nudging}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{unprinted.nudging ? 'Trying…' : 'Retry'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={dismissUnprinted}
              hitSlop={{ top: 12, bottom: 12, left: 4, right: 12 }}
              accessibilityRole="button"
              accessibilityLabel="Close KOT not printed message"
            >
              <Ionicons name="close" size={18} color={QuinckleColors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      )}
      {showFailed && (
        <View
          style={[styles.bar, { paddingTop: insets.top, height: insets.top + ROW_H }]}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          <View style={styles.row}>
            <Ionicons name="print-outline" size={17} color={QuinckleColors.danger} />
            <Text style={styles.title} numberOfLines={1}>
              Print failed
              <Text style={styles.sub}>
                {failures.length === 1 ? ` · ${failures[0].label}` : ` · ${failures.length} prints`}
              </Text>
            </Text>
            <TouchableOpacity
              style={[styles.button, retrying && styles.buttonBusy]}
              onPress={() => void retryPrintFailures()}
              disabled={retrying}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 4 }}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{retrying ? 'Printing…' : 'Reprint'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={clearAllPrintFailures}
              hitSlop={{ top: 12, bottom: 12, left: 4, right: 12 }}
              accessibilityRole="button"
              accessibilityLabel="Close print failed message"
            >
              <Ionicons name="close" size={18} color={QuinckleColors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      )}
      <SafeAreaInsetsContext.Provider value={visible ? { ...insets, top: 0 } : insets}>
        <View style={styles.fill}>{children}</View>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: {
    backgroundColor: QuinckleColors.surfaceElevated,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: QuinckleColors.border,
  },
  row: { height: ROW_H, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  title: { flex: 1, fontSize: 14, fontWeight: '600', color: QuinckleColors.textPrimary },
  sub: { fontWeight: '400', color: QuinckleColors.textSecondary },
  button: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: Radius.sm,
    justifyContent: 'center',
    backgroundColor: QuinckleColors.primary,
  },
  buttonBusy: { opacity: 0.6 },
  buttonText: { fontSize: 13, fontWeight: '700', color: '#fff' },
});
