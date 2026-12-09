/**
 * Set up this device: show a QR + code the owner scans in Quinckle Partner
 * (Devices → Add device). The page gives them 5 minutes, then closes. Once
 * approved the device is paired and opens its lock screen. See docs/DEVICE_SIGNIN_PLAN.md in the backend repo.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import QRCode from 'react-native-qrcode-svg';
import Svg, { Circle } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { listenPairing } from '../services/deviceRealtime';
import { useAuth } from '../context/AuthContext';
import { useResponsive } from '../hooks/useResponsive';
import { SuccessTick } from '../components/auth/SuccessTick';
import { CodeBoxes } from '../components/auth/CodeBoxes';
import { authStyles as au } from '../components/auth/authStyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Arrive, BackRow, DeviceScreen, GhostButton, Notice } from '../components/device/DeviceUI';


export function deviceLabel(): string {
  if (Platform.OS === 'web') return 'Computer';
  if (Platform.OS === 'ios') return 'iPhone or iPad';
  return 'Android device';
}

const SCAN_WINDOW_MS = 5 * 60 * 1000;

const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A small pie that empties as the time runs out. */
function TimePie({ fraction }: { fraction: number }) {
  const length = 2 * Math.PI * 3.5;
  return (
    <View style={{ transform: [{ rotate: '-90deg' }] }}>
      <Svg width={14} height={14}>
        <Circle cx={7} cy={7} r={6.25} stroke={QuinckleColors.textTertiary} strokeWidth={1} fill="none" />
        <Circle
          cx={7} cy={7} r={3.5} stroke={QuinckleColors.textTertiary} strokeWidth={7} fill="none"
          strokeDasharray={`${length * fraction} ${length}`}
        />
      </Svg>
    </View>
  );
}

/** `onBack` is set when this is shown inside the sign-in page, not as its own screen. */
export default function DeviceSetup({ onBack, onPaired, onExpired }: {
  onBack?: () => void;
  onPaired?: () => void;
  onExpired?: () => void;
}) {
  const embedded = !!onBack;
  const Screen = embedded ? View : DeviceScreen;
  const { pairDevice } = useAuth();
  const { isWide } = useResponsive();
  const insets = useSafeAreaInsets();
  const [pairing, setPairing] = useState<{ id: string; secret: string; code: string; qr: string } | null>(null);
  const [error, setError] = useState('');
  const [approved, setApproved] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [left, setLeft] = useState(SCAN_WINDOW_MS);
  const alive = useRef(true);
  const claiming = useRef<Promise<boolean> | null>(null);

  const start = useCallback(async () => {
    setError('');
    try {
      const p = await crewDevice.startPairing(deviceLabel(), Platform.OS, Constants.expoConfig?.version);
      if (alive.current) {
        setPairing({ id: p.pairingId, secret: p.pollSecret, code: p.code, qr: p.qr });
        setDeadline(Date.now() + SCAN_WINDOW_MS);
      }
    } catch {
      if (alive.current) setError('Could not reach Quinckle. Check the internet and try again.');
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void start();
    return () => { alive.current = false; };
  }, [start]);

  const expire = useCallback(() => {
    if (onExpired) onExpired(); else router.replace('/login');
  }, [onExpired]);

  // One check: did the owner approve? Called when "approved" arrives, and as a
  // catch-up on reconnect, on app-open, from "Check again" and once when the
  // countdown ends — never on a timer. Resolves true once approved.
  const claim = useCallback((): Promise<boolean> => {
    if (!pairing || approved) return Promise.resolve(!!approved);
    claiming.current ??= (async () => {
      try {
        const r = await crewDevice.pollPairing(pairing.id, pairing.secret);
        if (!alive.current) return false;
        if (r.status === 'APPROVED') {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setApproved(r.restaurant.name);
          onPaired?.();
          // Long enough to see the tick.
          setTimeout(() => { void pairDevice(r.deviceToken, r.device, r.restaurant); }, 2200);
          return true;
        }
        if (r.status === 'EXPIRED') expire();
        return false;
      } catch {
        return false; // offline: the next reconnect / app-open checks again
      } finally {
        claiming.current = null;
      }
    })();
    return claiming.current;
  }, [pairing, approved, pairDevice, onPaired, expire]);

  // The countdown. Wall-clock based, so a sleeping screen still expires on time.
  useEffect(() => {
    if (!deadline || approved) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      const ms = Math.max(0, deadline - Date.now());
      setLeft(ms);
      if (ms > 0) return;
      if (timer) clearInterval(timer);
      void claim().then((ok) => { if (!ok && alive.current) expire(); });
    };
    timer = setInterval(tick, 250);
    tick();
    return () => { if (timer) clearInterval(timer); };
  }, [deadline, approved, claim, expire]);

  // Push, not poll: listen on this pairing's own channel.
  useEffect(() => {
    if (!pairing || approved) return;
    const stop = listenPairing(pairing.id, pairing.secret, () => void claim(), () => void claim());
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void claim(); });
    return () => { stop(); sub.remove(); };
  }, [pairing, approved, claim]);

  const back = !embedded && (
    <View style={[st.corner, { top: insets.top + Spacing.sm }]}><BackRow onPress={() => router.replace('/login')} /></View>
  );

  if (approved) {
    return (
      <Screen style={embedded ? st.stack : st.page}>
        <Arrive style={st.stack}>
          <SuccessTick />
          <Text style={[au.title, isWide && au.titleWide, { marginTop: Spacing.xl }]}>Paired</Text>
          <Text style={[au.subtitle, isWide && au.subtitleWide]}>This device now belongs to {approved}.</Text>
        </Arrive>
      </Screen>
    );
  }

  const qrSize = isWide ? 188 : 150;

  return (
    <Screen style={embedded ? undefined : st.page}>
      {back}
      <Arrive style={[st.stack, !isWide && st.stackNarrow]}>
        <Text style={[au.title, isWide && au.titleWide]}>Add this device</Text>
        <Text style={[au.subtitle, isWide && au.subtitleWide]}>In Quinckle Partner, open Devices and tap Add device.</Text>

        <View style={st.qrTile}>
          {pairing
            ? <QRCode value={pairing.qr} size={qrSize} color="#000" backgroundColor="#fff" />
            : <View style={{ width: qrSize, height: qrSize }} />}
        </View>

        <Text style={st.orCode}>or enter this code</Text>
        <CodeBoxes code={pairing?.code ?? ''} wide={isWide} />

        {!error && (
          <View style={st.timeRow}>
            {pairing && <TimePie fraction={left / SCAN_WINDOW_MS} />}
            <Text style={st.timeText}>{pairing ? `Expires in ${clock(left)}` : 'Getting a code…'}</Text>
            {pairing && (
              <TouchableOpacity onPress={() => void claim()} hitSlop={8}>
                <Text style={st.timeText}>·  <Text style={st.link}>Check again</Text></Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        {!!error && (
          <View style={st.errorBlock}>
            <Notice text={error} tone="error" />
            <GhostButton label="Try again" onPress={() => void start()} />
          </View>
        )}

        <TouchableOpacity onPress={() => router.replace('/device-join')} hitSlop={10} style={st.altRow}>
          <Text style={st.link}>Scan the station’s code instead</Text>
        </TouchableOpacity>
      </Arrive>
    </Screen>
  );
}

const st = StyleSheet.create({
  page: { justifyContent: 'center' },
  corner: { position: 'absolute', left: Spacing.xl, zIndex: 1 },
  stack: { alignItems: 'center' },
  stackNarrow: { paddingTop: Spacing.xxl },
  qrTile: { marginTop: 28, marginBottom: 24, padding: 16, borderRadius: 24, backgroundColor: '#fff' },
  orCode: { color: QuinckleColors.textTertiary, fontSize: 13, marginBottom: 10 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 20 },
  timeText: { color: QuinckleColors.textTertiary, fontSize: 13, fontVariant: ['tabular-nums'] },
  errorBlock: { alignSelf: 'stretch', gap: Spacing.sm, marginTop: 20 },
  altRow: { marginTop: 28 },
  link: { color: QuinckleColors.primary, fontSize: 13.5, fontWeight: '500' },
});
