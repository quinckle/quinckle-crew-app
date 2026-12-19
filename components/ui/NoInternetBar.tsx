/**
 * "No internet" strip across the top of every Crew screen while this device
 * can't reach the cloud (stores/connectivity). Diners never see anything: QR
 * orders wait in the cloud and print on reconnect, marked LATE.
 *
 * The strip takes the status-bar area plus one row, and the screens below are
 * told the top inset is 0 so they sit right under it instead of leaving a gap.
 * "Back online" shows for a moment after reconnecting, then the strip goes.
 *
 * Says "No internet", never "offline": "Go offline" is the staff switch.
 */

import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors } from '../../constants/Colors';
import { useConnectivity } from '../../stores/connectivity';
import { useStation } from '../../services/station';

const ROW_H = 32;
const BACK_MS = 2500;

function minutesSince(ms: number, now: number) {
  const m = Math.floor((now - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function ConnectivityFrame({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { online, offlineSince, backAt } = useConnectivity();
  const station = useStation();
  // The venue's PC is the till. This phone may still have mobile data, but
  // the venue has no internet, so say so here too.
  const onStation = station.servingSince != null;
  const since = station.servingSince ?? offlineSince;
  const down = !online || onStation;
  const [now, setNow] = useState(() => Date.now());

  // Tick for the elapsed time while offline, and to drop "Back online".
  useEffect(() => {
    if (down) {
      const t = setInterval(() => setNow(Date.now()), 30000);
      setNow(Date.now());
      return () => clearInterval(t);
    }
    if (backAt) {
      setNow(Date.now());
      const t = setTimeout(() => setNow(Date.now()), BACK_MS + 50);
      return () => clearTimeout(t);
    }
  }, [down, backAt]);

  const showBack = !down && backAt != null && now - backAt < BACK_MS;
  const visible = down || showBack;

  return (
    <View style={styles.fill}>
      {visible && (
        <View
          style={[styles.bar, { paddingTop: insets.top, height: insets.top + ROW_H }]}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          {!down ? (
            <View style={styles.row}>
              <Ionicons name="checkmark" size={15} color={QuinckleColors.success} />
              <Text style={styles.title}>Back online</Text>
            </View>
          ) : (
            <View style={styles.row}>
              <Ionicons name="cloud-offline-outline" size={15} color={QuinckleColors.warning} />
              <Text style={styles.title}>No internet</Text>
              <Text style={styles.sub} numberOfLines={1}>
                {onStation ? '· Working through the main station'
                  : station.available ? '· Looking for the main station' : "· QR orders come in when it's back"}
              </Text>
              {since != null && (
                <Text style={styles.time}>{minutesSince(since, now)}</Text>
              )}
            </View>
          )}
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
    justifyContent: 'center',
  },
  row: {
    height: ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
  },
  title: { fontSize: 13, fontWeight: '600', color: QuinckleColors.textPrimary },
  sub: { flex: 1, fontSize: 13, color: QuinckleColors.textSecondary },
  time: { fontSize: 12, color: QuinckleColors.textTertiary, fontVariant: ['tabular-nums'] },
});
