/**
 * Join a venue from the station: scan the code on the station's "Add a device"
 * screen (or type it), choose Shared device / Just me, done. The station's code
 * changes every minute and only a signed-in manager can open it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Arrive, BackRow, DeviceScreen, GhostButton, Notice, PrimaryButton, deviceStyles as ds } from '../components/device/DeviceUI';

type Kind = 'SHARED' | 'PERSONAL';

/** quinckle://join?c=ABC123 → ABC123; anything else that looks like a code passes through. */
function readCode(raw: string): { code: string | null; wrongKind: boolean } {
  const t = raw.trim();
  if (/^quinckle:\/\/pair/i.test(t)) return { code: null, wrongKind: true };
  const m = t.match(/[?&]c=([A-Za-z0-9-]+)/);
  const c = (m ? m[1] : t).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return { code: c.length === 6 ? c : null, wrongKind: false };
}

export default function DeviceJoin() {
  const { pairDevice } = useAuth();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [kind, setKind] = useState<Kind>('SHARED');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const scanned = useRef(false);
  const line = useRef(new Animated.Value(0)).current;
  const canScan = Platform.OS !== 'web';

  useEffect(() => {
    if (canScan && permission && !permission.granted && permission.canAskAgain) void requestPermission();
  }, [canScan, permission, requestPermission]);

  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(line, { toValue: 1, duration: 1100, useNativeDriver: true }),
      Animated.timing(line, { toValue: 0, duration: 1100, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [line]);

  const accept = (raw: string) => {
    const r = readCode(raw);
    if (r.wrongKind) {
      setError("That's the owner's pairing code. Scan the code on the station's Add a device screen.");
      scanned.current = false;
      return;
    }
    if (!r.code) { setError('That code doesn’t look right. It has 6 letters and numbers.'); scanned.current = false; return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setError('');
    setCode(r.code);
  };

  const join = async () => {
    if (!code) return;
    setBusy(true);
    setError('');
    try {
      const r = await crewDevice.join(code, kind, Platform.OS, Constants.expoConfig?.version);
      await pairDevice(r.deviceToken, r.device, r.restaurant!);
    } catch (e: any) {
      setError(e?.message || 'Could not join. Scan the new code on the station and try again.');
      setCode(null);
      scanned.current = false;
    } finally {
      setBusy(false);
    }
  };

  // Step 2: choose how this device is used.
  if (code) {
    return (
      <DeviceScreen>
        <BackRow onPress={() => { setCode(null); scanned.current = false; }} />
        <Arrive style={st.chooseBody}>
          <Text style={ds.title}>Join the venue</Text>
          <Text style={ds.sub}>How will this device be used?</Text>
          <View style={st.choices}>
            <Choice
              selected={kind === 'SHARED'}
              title="Shared device"
              sub="Many staff. Each signs in with a PIN."
              onPress={() => setKind('SHARED')}
            />
            <Choice
              selected={kind === 'PERSONAL'}
              title="Just me"
              sub="My own phone. Stays signed in."
              onPress={() => setKind('PERSONAL')}
            />
          </View>
          {!!error && <Notice text={error} tone="error" />}
        </Arrive>
        <PrimaryButton label="Join" onPress={join} busy={busy} />
      </DeviceScreen>
    );
  }

  // Step 1: scan or type the station's code.
  return (
    <DeviceScreen>
      <BackRow onPress={() => router.replace('/device-setup')} />
      <View style={st.scanBody}>
        {canScan && permission?.granted ? (
          <View style={st.viewfinder}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={({ data }) => {
                if (scanned.current) return;
                scanned.current = true;
                accept(data);
              }}
            />
            <Animated.View
              style={[st.scanLine, { transform: [{ translateY: line.interpolate({ inputRange: [0, 1], outputRange: [16, 222] }) }] }]}
            />
          </View>
        ) : (
          <View style={[st.viewfinder, st.noCamera]}>
            <Text style={[ds.sub, { textAlign: 'center' }]}>
              {canScan ? 'Allow the camera to scan, or type the code below.' : 'Type the code shown on the station.'}
            </Text>
            {canScan && permission && !permission.granted && (
              <TouchableOpacity onPress={() => void requestPermission()} style={{ marginTop: Spacing.md }}>
                <Text style={st.link}>Allow camera</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        <Text style={[ds.sub, { textAlign: 'center' }]}>Scan the code on the station’s screen.</Text>
        {!!error && <Notice text={error} tone="error" />}
      </View>

      <View style={st.typeRow}>
        <TextInput
          value={typed}
          onChangeText={(t) => setTyped(t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
          placeholder="Or type the code"
          placeholderTextColor={QuinckleColors.textMuted}
          autoCapitalize="characters"
          autoCorrect={false}
          style={st.input}
        />
        <GhostButton label="Next" onPress={() => accept(typed)} style={{ minWidth: 96 }} />
      </View>
    </DeviceScreen>
  );
}

function Choice({ selected, title, sub, onPress }: { selected: boolean; title: string; sub: string; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={() => { Haptics.selectionAsync(); onPress(); }}
      activeOpacity={0.8}
      style={[st.choice, selected && { borderColor: QuinckleColors.textPrimary }]}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <Text style={st.choiceTitle}>{title}</Text>
      <Text style={st.choiceSub}>{sub}</Text>
    </TouchableOpacity>
  );
}

const st = StyleSheet.create({
  scanBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.xl },
  viewfinder: {
    width: 240, height: 240, borderRadius: 28, overflow: 'hidden',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', backgroundColor: '#000',
  },
  noCamera: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xl, backgroundColor: QuinckleColors.surface, borderColor: QuinckleColors.border },
  scanLine: { position: 'absolute', left: 14, right: 14, height: 2, borderRadius: 1, backgroundColor: QuinckleColors.primary },
  link: { color: QuinckleColors.primary, fontSize: 14, fontWeight: '600' },
  typeRow: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'center' },
  input: {
    flex: 1, height: 52, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.borderStrong,
    backgroundColor: QuinckleColors.surfaceElevated, color: QuinckleColors.textPrimary, fontSize: 18,
    fontWeight: '600', letterSpacing: 2, paddingHorizontal: Spacing.md,
  },
  chooseBody: { flex: 1, gap: Spacing.md, paddingTop: Spacing.lg },
  choices: { gap: Spacing.md, marginTop: Spacing.sm },
  choice: {
    padding: Spacing.lg, borderRadius: Radius.lg, backgroundColor: QuinckleColors.surface,
    borderWidth: 1.5, borderColor: QuinckleColors.border, gap: 6,
  },
  choiceTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '700' },
  choiceSub: { color: QuinckleColors.textSecondary, fontSize: 13.5 },
});
