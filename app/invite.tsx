/**
 * Join from a staff invite link (the owner shares it from Partner). Opened by
 * the link itself — quincklecrew://invite?t=<token> — or by pasting it here.
 * The phone becomes that person's own device, already signed in.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { landingStackFor } from '../constants/capabilities';
import { useResponsive } from '../hooks/useResponsive';
import { SuccessTick } from '../components/auth/SuccessTick';
import { authStyles as au } from '../components/auth/authStyles';
import { Arrive, BackRow, DeviceScreen } from '../components/device/DeviceUI';

/** Accepts the whole link (…/join/qin_… or …?t=qin_…) or just the token. */
function tokenFrom(raw: string): string | null {
  const m = raw.match(/qin_[A-Za-z0-9_-]{20,}/);
  return m ? m[0] : null;
}

/** `onBack` is set when this is shown inside the sign-in page, not as its own screen. */
export default function Invite({ onBack, onJoined }: { onBack?: () => void; onJoined?: () => void }) {
  const embedded = !!onBack;
  const { isWide } = useResponsive();
  const insets = useSafeAreaInsets();
  const [focused, setFocused] = useState(false);
  const Screen = embedded ? View : DeviceScreen;
  const params = useLocalSearchParams<{ t?: string }>();
  const { pairDevice, login } = useAuth();
  const [text, setText] = useState(params.t ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [welcome, setWelcome] = useState<{ name: string; venue: string } | null>(null);
  const tried = useRef(false);

  const redeem = async (raw: string) => {
    const token = tokenFrom(raw);
    if (!token) { setError('Paste the whole invite link you were sent.'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await crewDevice.redeemInvite(token, Platform.OS, Constants.expoConfig?.version);
      await pairDevice(r.deviceToken, r.device, r.restaurant, { goToLock: false });
      const stack = landingStackFor(r.staff.capabilities, r.staff.role);
      login(stack, r.crewToken, r.staff);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setWelcome({ name: r.staff.name.split(' ')[0], venue: r.restaurant.name });
      onJoined?.();
      setTimeout(() => {
        if (r.needsPin) router.replace('/set-pin');
        else router.replace(stack === 'cook' ? '/(cook)' : '/(staff)');
      }, 1500);
    } catch (e: any) {
      setError(e?.message || 'This link has expired or was already used. Ask for a new one.');
    } finally {
      setBusy(false);
    }
  };

  // Opened straight from the link: redeem at once.
  useEffect(() => {
    if (params.t && !tried.current) {
      tried.current = true;
      void redeem(params.t);
    }
  }, [params.t]); // eslint-disable-line react-hooks/exhaustive-deps

  if (welcome) {
    return (
      <Screen style={embedded ? st.centerCol : st.center}>
        <Arrive style={st.centerCol}>
          <SuccessTick />
          <Text style={[au.title, isWide && au.titleWide, { marginTop: Spacing.xl }]}>Welcome, {welcome.name}</Text>
          <Text style={[au.subtitle, isWide && au.subtitleWide]}>You’re signed in at {welcome.venue}.</Text>
        </Arrive>
      </Screen>
    );
  }

  const off = !text.trim() || busy;

  return (
    <Screen>
      {/* Inside the sign-in page, that page places Back in its own corner. */}
      {!embedded && (
        <View style={[st.corner, { top: insets.top + Spacing.sm }]}>
          <BackRow onPress={() => router.replace('/login')} />
        </View>
      )}
      <Arrive>
        <View style={[au.header, isWide ? au.headerWide : au.headerNarrow]}>
          <Text style={[au.title, isWide && au.titleWide]}>Join with an invite</Text>
          <Text style={[au.subtitle, isWide && au.subtitleWide]}>{'Open the link your manager sent you,\nor paste it here.'}</Text>
        </View>
        <View style={au.form}>
          <TextInput
            value={text}
            onChangeText={(v) => { setText(v); setError(''); }}
            placeholder="https://quinckle.com/join/…"
            placeholderTextColor={QuinckleColors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={!params.t}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSubmitEditing={() => { if (!off) void redeem(text); }}
            style={[st.input, focused && st.inputFocused]}
          />
          {!!error && (
            <View style={au.errorRow}>
              <Ionicons name="alert-circle" size={16} color={QuinckleColors.danger} />
              <Text style={au.errorText}>{error}</Text>
            </View>
          )}
          <TouchableOpacity
            style={[au.cta, off && au.ctaDisabled]}
            onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); void redeem(text); }}
            activeOpacity={0.85}
            disabled={off}
            accessibilityRole="button"
          >
            {busy ? <Spinner color="#fff" size="small" /> : <Text style={au.ctaText}>Join</Text>}
          </TouchableOpacity>
        </View>
      </Arrive>
    </Screen>
  );
}

const st = StyleSheet.create({
  corner: { position: 'absolute', left: Spacing.xl, zIndex: 1 },
  input: {
    height: 60, borderRadius: Radius.lg, borderWidth: 1, borderColor: QuinckleColors.border,
    backgroundColor: QuinckleColors.surfaceMuted, color: QuinckleColors.textPrimary, fontSize: 15,
    paddingHorizontal: Spacing.lg, marginBottom: Spacing.lg,
  },
  inputFocused: { borderColor: QuinckleColors.primary },
  center: { justifyContent: 'center', alignItems: 'center' },
  centerCol: { alignItems: 'center' },
});
