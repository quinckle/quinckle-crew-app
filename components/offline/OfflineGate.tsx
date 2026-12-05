/**
 * Go offline, the app side (stores/goOffline).
 *
 * While the staffer is offline this covers the WHOLE app with the "You're
 * offline" screen: no tables, no tabs, no menu. One way out: hold to go back
 * online. It also hosts the online/offline transition animation, which has to
 * sit above every screen (the hold that starts going offline is in a sheet on
 * the Menu modal).
 *
 * A transparent RN Modal, the same way StaffCallAlert sits above the native
 * stack. Mounted in both the staff and cook layouts.
 */

import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors as C, Spacing } from '../../constants/Colors';
import { useAuth } from '../../context/AuthContext';
import { crewOffline } from '../../services/api';
import {
  applyGoOffline,
  endOfflineTransition,
  startOfflineTransition,
  useGoOffline,
  useOfflineTransition,
} from '../../stores/goOffline';
import { HoldButton } from './HoldButton';
import { OfflineTransition } from './OfflineTransition';

export function OfflineGate() {
  const data = useGoOffline();
  const transition = useOfflineTransition();
  const visible = data.offline || transition !== null;

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={() => { /* no way out but the hold */ }}>
      {data.offline && <OfflineScreen since={data.since} />}
      {transition && (
        <OfflineTransition
          key={transition.key}
          kind={transition.kind}
          x={transition.x}
          y={transition.y}
          onSwap={() => applyGoOffline(transition.data)}
          onDone={endOfflineTransition}
        />
      )}
    </Modal>
  );
}

function pad(n: number) { return String(n).padStart(2, '0'); }

/** 00:22, 16:24, 1:05:09 */
export function formatOfflineFor(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 3:42 pm */
export function formatClock(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const h = d.getHours(), m = d.getMinutes();
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'am' : 'pm'}`;
}

const OFF_ROWS: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; value: string; good?: boolean }[] = [
  { icon: 'receipt-outline', label: 'New orders', value: 'Off' },
  { icon: 'hand-left-outline', label: 'Call Staff', value: 'Off' },
  { icon: 'notifications-off-outline', label: 'Notifications & sounds', value: 'Off' },
  { icon: 'grid-outline', label: 'Tables & live updates', value: 'Hidden' },
  { icon: 'time-outline', label: 'Attendance', value: 'Clocked in', good: true },
];

function OfflineScreen({ since }: { since: string | null }) {
  const insets = useSafeAreaInsets();
  const { staffInfo } = useAuth();
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [holdKey, setHoldKey] = useState(0);
  const breathe = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(breathe, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(breathe, { toValue: 0, duration: 1600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [breathe]);

  const goOnline = async (centre: { x: number; y: number }) => {
    setBusy(true);
    setError(null);
    try {
      const res = await crewOffline.set(false);
      startOfflineTransition('on', centre.x, centre.y, res.data);
    } catch {
      setError("Couldn't reach Quinckle. Check the internet and hold again.");
      setHoldKey(k => k + 1);
    } finally {
      setBusy(false);
    }
  };

  const scale = breathe.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });
  const sinceMs = since ? Date.parse(since) : now;

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={['#F35D3B', 'rgba(178,31,12,0.75)', 'rgba(10,10,11,0)']}
        locations={[0, 0.32, 1]}
        style={styles.wash}
      />
      <View style={[styles.body, { paddingTop: insets.top + 44, paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.hero}>
          <Animated.View style={[styles.glyph, { transform: [{ scale }] }]}>
            <Ionicons name="power" size={34} color="#fff" />
          </Animated.View>
          <Text style={styles.title}>{"You're offline"}</Text>
          <Text style={styles.sub} numberOfLines={1}>
            {[staffInfo?.name, since ? `since ${formatClock(since)}` : null].filter(Boolean).join(' · ')}
          </Text>
          <Text style={styles.timer}>{formatOfflineFor(now - sinceMs)}</Text>
          <Text style={styles.timerLabel}>OFFLINE FOR</Text>
        </View>

        <View style={styles.list}>
          {OFF_ROWS.map((r, i) => (
            <View key={r.label} style={[styles.row, i > 0 && styles.rowBorder]}>
              <Ionicons name={r.icon} size={16} color={C.textTertiary} />
              <Text style={styles.rowLabel}>{r.label}</Text>
              <Text style={[styles.rowValue, r.good && styles.rowGood]}>{r.value}</Text>
            </View>
          ))}
        </View>

        <View style={{ flex: 1 }} />
        {error && <Text style={styles.error}>{error}</Text>}
        <HoldButton
          key={holdKey}
          tone="on"
          label={busy ? 'Going online…' : 'Hold to go back online'}
          disabled={busy}
          onComplete={goOnline}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.background },
  wash: { position: 'absolute', left: 0, right: 0, top: 0, height: 420 },
  body: { flex: 1, paddingHorizontal: Spacing.xl },
  hero: { alignItems: 'center' },
  glyph: {
    width: 76, height: 76, borderRadius: 38,
    backgroundColor: 'rgba(255,255,255,0.16)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center', justifyContent: 'center',
  },
  title: { color: '#fff', fontSize: 28, fontWeight: '800', letterSpacing: -0.6, marginTop: 16 },
  sub: { color: 'rgba(255,255,255,0.85)', fontSize: 13.5, marginTop: 6 },
  timer: { color: '#fff', fontSize: 44, fontWeight: '700', letterSpacing: -1.5, marginTop: 14, fontVariant: ['tabular-nums'] },
  timerLabel: { color: 'rgba(255,255,255,0.6)', fontSize: 11, letterSpacing: 0.6 },
  list: {
    marginTop: 22, borderRadius: 14, borderWidth: 1, borderColor: C.border,
    backgroundColor: 'rgba(20,20,22,0.7)',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12 },
  rowBorder: { borderTopWidth: 1, borderTopColor: C.borderSubtle },
  rowLabel: { color: C.textPrimary, fontSize: 13, flex: 1 },
  rowValue: { color: C.textTertiary, fontSize: 12, fontWeight: '600' },
  rowGood: { color: C.success },
  error: { color: C.danger, fontSize: 12.5, textAlign: 'center', marginBottom: Spacing.sm },
});
