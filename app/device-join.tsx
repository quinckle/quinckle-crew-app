/**
 * Join a venue from the station: scan the code on the station's "Add a device"
 * screen (or type it), choose Shared device / Just me, done. The station's code
 * changes every minute and only a signed-in manager can open it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useResponsive } from '../hooks/useResponsive';
import { CodeBoxes } from '../components/auth/CodeBoxes';
import { SuccessTick } from '../components/auth/SuccessTick';
import { authStyles as au } from '../components/auth/authStyles';
import { Arrive, BackRow, DeviceScreen, Notice, PrimaryButton, deviceStyles as ds } from '../components/device/DeviceUI';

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
  const [joined, setJoined] = useState<string | null>(null);
  const scanned = useRef(false);
  const line = useRef(new Animated.Value(0)).current;
  const canScan = Platform.OS !== 'web';
  const { isWide } = useResponsive();
  const [focused, setFocused] = useState(false);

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
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setJoined(r.restaurant!.name);
      // Long enough to see the tick.
      setTimeout(() => { void pairDevice(r.deviceToken, r.device, r.restaurant!); }, 1800);
    } catch (e: any) {
      setError(e?.message || 'Could not join. Scan the new code on the station and try again.');
      setCode(null);
      scanned.current = false;
    } finally {
      setBusy(false);
    }
  };

  if (joined) {
    return (
      <DeviceScreen style={st.done}>
        <Arrive style={st.doneCol}>
          <SuccessTick />
          <Text style={[au.title, isWide && au.titleWide, { marginTop: Spacing.xl }]}>Paired</Text>
          <Text style={[au.subtitle, isWide && au.subtitleWide]}>This device now belongs to {joined}.</Text>
        </Arrive>
      </DeviceScreen>
    );
  }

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
  const complete = typed.length === 6;

  return (
    <DeviceScreen>
      <BackRow onPress={() => router.replace('/login?step=setup')} />
      {/* Keeps the code boxes above the keyboard; the scanner gives up the room. */}
      <KeyboardAvoidingView style={st.fill} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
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
              <Ionicons name="qr-code-outline" size={44} color={QuinckleColors.textMuted} />
              <Text style={st.noCameraText}>
                {canScan ? 'Allow the camera to scan.' : 'The scanner works on phones and tablets.'}
              </Text>
              {canScan && permission && !permission.granted && (
                <TouchableOpacity onPress={() => void requestPermission()} hitSlop={10}>
                  <Text style={st.link}>Allow camera</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
          <Text style={[ds.sub, { textAlign: 'center' }]}>Scan the code on the station’s screen.</Text>
        </View>

        <View style={au.form}>
          <Text style={st.orType}>or type the code</Text>
          <View style={st.codeEntry}>
            <CodeBoxes code={typed} wide={isWide} activeIndex={focused ? typed.length : undefined} />
            {/* Invisible, on top of the boxes: tapping them opens the keyboard. */}
            <TextInput
              value={typed}
              onChangeText={(t) => { setError(''); setTyped(t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)); }}
              autoCapitalize="characters"
              autoCorrect={false}
              autoFocus={!canScan}
              caretHidden
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onSubmitEditing={() => { if (complete) accept(typed); }}
              style={st.hiddenInput}
              accessibilityLabel="Station code"
            />
          </View>

          {!!error && (
            <View style={au.errorRow}>
              <Ionicons name="alert-circle" size={16} color={QuinckleColors.danger} />
              <Text style={au.errorText}>{error}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[au.cta, !complete && au.ctaDisabled]}
            onPress={() => accept(typed)}
            activeOpacity={0.85}
            disabled={!complete}
            accessibilityRole="button"
          >
            <Text style={au.ctaText}>Next</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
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
  done: { justifyContent: 'center', alignItems: 'center' },
  doneCol: { alignItems: 'center' },
  fill: { flex: 1 },
  scanBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.xl, overflow: 'hidden' },
  viewfinder: {
    width: 240, height: 240, borderRadius: 28, overflow: 'hidden',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)', backgroundColor: '#000',
  },
  noCamera: {
    alignItems: 'center', justifyContent: 'center', gap: Spacing.md, padding: Spacing.xl,
    backgroundColor: QuinckleColors.surface, borderColor: QuinckleColors.border,
  },
  noCameraText: { color: QuinckleColors.textSecondary, fontSize: 13.5, textAlign: 'center' },
  scanLine: { position: 'absolute', left: 14, right: 14, height: 2, borderRadius: 1, backgroundColor: QuinckleColors.primary },
  link: { color: QuinckleColors.primary, fontSize: 14, fontWeight: '600' },
  orType: { color: QuinckleColors.textTertiary, fontSize: 13, textAlign: 'center', marginBottom: 10 },
  codeEntry: { marginBottom: Spacing.lg },
  hiddenInput: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, opacity: 0 },
  chooseBody: { flex: 1, gap: Spacing.md, paddingTop: Spacing.lg },
  choices: { gap: Spacing.md, marginTop: Spacing.sm },
  choice: {
    padding: Spacing.lg, borderRadius: Radius.lg, backgroundColor: QuinckleColors.surface,
    borderWidth: 1.5, borderColor: QuinckleColors.border, gap: 6,
  },
  choiceTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '700' },
  choiceSub: { color: QuinckleColors.textSecondary, fontSize: 13.5 },
});
