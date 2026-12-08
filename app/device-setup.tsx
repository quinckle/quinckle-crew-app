/**
 * Set up this device: show a QR + code the owner scans in Quinckle Partner
 * (Devices → Add device). Polls until approved, then the device is paired and
 * opens its lock screen. See docs/DEVICE_SIGNIN_PLAN.md in the backend repo.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, AppState, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import QRCode from 'react-native-qrcode-svg';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { listenPairing } from '../services/deviceRealtime';
import { useAuth } from '../context/AuthContext';
import { useResponsive } from '../hooks/useResponsive';
import { Arrive, BackRow, DeviceScreen, GhostButton, Notice, deviceStyles as ds } from '../components/device/DeviceUI';


export function deviceLabel(): string {
  if (Platform.OS === 'web') return 'Computer';
  if (Platform.OS === 'ios') return 'iPhone or iPad';
  return 'Android device';
}

const prettyCode = (c: string) => (c.length === 6 ? `${c.slice(0, 3)} · ${c.slice(3)}` : c);

export default function DeviceSetup() {
  const { pairDevice } = useAuth();
  const { isWide } = useResponsive();
  const [pairing, setPairing] = useState<{ id: string; secret: string; code: string; qr: string } | null>(null);
  const [error, setError] = useState('');
  const [approved, setApproved] = useState<string | null>(null);
  const alive = useRef(true);
  const claiming = useRef(false);
  const pulse = useRef(new Animated.Value(0.35)).current;

  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.35, duration: 800, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const start = useCallback(async () => {
    setError('');
    try {
      const p = await crewDevice.startPairing(deviceLabel(), Platform.OS, Constants.expoConfig?.version);
      if (alive.current) setPairing({ id: p.pairingId, secret: p.pollSecret, code: p.code, qr: p.qr });
    } catch {
      if (alive.current) setError('Could not reach Quinckle. Check the internet and try again.');
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void start();
    return () => { alive.current = false; };
  }, [start]);

  // One check: did the owner approve? Called when "approved" arrives, and as a
  // catch-up on reconnect, on app-open and from "Check again" — never on a timer.
  const claim = useCallback(async () => {
    if (!pairing || approved || claiming.current) return;
    claiming.current = true;
    try {
      const r = await crewDevice.pollPairing(pairing.id, pairing.secret);
      if (!alive.current) return;
      if (r.status === 'APPROVED') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setApproved(r.restaurant.name);
        setTimeout(() => { void pairDevice(r.deviceToken, r.device, r.restaurant); }, 1400);
      } else if (r.status === 'EXPIRED') {
        void start(); // a fresh code; the old one ran out after 10 minutes
      }
    } catch { /* offline: the next reconnect / app-open checks again */ } finally {
      claiming.current = false;
    }
  }, [pairing, approved, pairDevice, start]);

  // Push, not poll: listen on this pairing's own channel.
  useEffect(() => {
    if (!pairing || approved) return;
    const stop = listenPairing(pairing.id, pairing.secret, () => void claim(), () => void claim());
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void claim(); });
    return () => { stop(); sub.remove(); };
  }, [pairing, approved, claim]);

  if (approved) {
    return (
      <DeviceScreen style={st.center}>
        <Arrive style={st.centerCol}>
          <View style={st.okRing}><Text style={st.okTick}>✓</Text></View>
          <Text style={[ds.title, { textAlign: 'center' }]}>Paired to {approved}</Text>
          <Text style={[ds.sub, { textAlign: 'center' }]}>Opening the staff sign-in…</Text>
        </Arrive>
      </DeviceScreen>
    );
  }

  const qrSize = isWide ? 220 : 200;

  return (
    <DeviceScreen>
      <BackRow onPress={() => router.replace('/login')} />
      <View style={[st.body, isWide && st.bodyWide]}>
        <Arrive style={[st.textCol, isWide && { maxWidth: 380 }]}>
          <Text style={ds.title}>Set up this device</Text>
          <Text style={ds.sub}>
            On the owner’s phone, open Quinckle Partner, go to Devices, tap Add device, and scan this code.
          </Text>
          {pairing && (
            <View style={{ gap: 6, marginTop: Spacing.sm }}>
              <Text style={ds.hint}>Or type this code</Text>
              <Text style={st.code} selectable>{prettyCode(pairing.code)}</Text>
            </View>
          )}
          {!error && (
            <View style={st.waitRow}>
              <Animated.View style={[st.waitDot, { opacity: pulse }]} />
              <Text style={st.waitText}>{pairing ? 'Waiting for the owner…' : 'Getting a code…'}</Text>
              {pairing && (
                <TouchableOpacity onPress={() => void claim()} hitSlop={8}>
                  <Text style={st.checkAgain}>Check again</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
          {!!error && <Notice text={error} tone="error" />}
          {!!error && <GhostButton label="Try again" onPress={() => void start()} />}
        </Arrive>

        <Arrive delay={120} style={st.qrCard}>
          {pairing
            ? <QRCode value={pairing.qr} size={qrSize} color={QuinckleColors.background} backgroundColor="#FAFAFA" />
            : <View style={{ width: qrSize, height: qrSize }} />}
        </Arrive>
      </View>

      <View style={st.footer}>
        <GhostButton label="Scan the station's code instead" onPress={() => router.replace('/device-join')} />
      </View>
    </DeviceScreen>
  );
}

const st = StyleSheet.create({
  body: { flex: 1, justifyContent: 'center', gap: Spacing.xxxl, paddingVertical: Spacing.xl },
  bodyWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.huge },
  textCol: { gap: Spacing.md },
  code: { color: QuinckleColors.textPrimary, fontSize: 30, fontWeight: '700', letterSpacing: 3, fontVariant: ['tabular-nums'] },
  waitRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
  waitDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: QuinckleColors.primary },
  waitText: { color: QuinckleColors.textSecondary, fontSize: 13.5 },
  checkAgain: { color: QuinckleColors.textTertiary, fontSize: 13, marginLeft: Spacing.sm, textDecorationLine: 'underline' },
  qrCard: { alignSelf: 'center', padding: 16, borderRadius: Radius.xl, backgroundColor: '#FAFAFA' },
  footer: { gap: Spacing.sm },
  center: { justifyContent: 'center', alignItems: 'center' },
  centerCol: { alignItems: 'center', gap: Spacing.md },
  okRing: {
    width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.successSoft, borderWidth: 1, borderColor: QuinckleColors.successBorder, marginBottom: Spacing.sm,
  },
  okTick: { color: QuinckleColors.success, fontSize: 36, fontWeight: '700' },
});
