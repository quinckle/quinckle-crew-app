/**
 * Join from a staff invite link (the owner shares it from Partner). Opened by
 * the link itself — quincklecrew://invite?t=<token> — or by pasting it here.
 * The phone becomes that person's own device, already signed in.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Constants from 'expo-constants';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { landingStackFor } from '../constants/capabilities';
import { Arrive, Avatar, BackRow, DeviceScreen, Notice, PrimaryButton, deviceStyles as ds } from '../components/device/DeviceUI';

/** Accepts the whole link (…/join/qin_… or …?t=qin_…) or just the token. */
function tokenFrom(raw: string): string | null {
  const m = raw.match(/qin_[A-Za-z0-9_-]{20,}/);
  return m ? m[0] : null;
}

export default function Invite() {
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
      <DeviceScreen style={st.center}>
        <Arrive style={st.centerCol}>
          <Avatar name={welcome.name} size={84} />
          <Text style={[ds.title, { textAlign: 'center' }]}>Welcome, {welcome.name}</Text>
          <Text style={[ds.sub, { textAlign: 'center' }]}>{welcome.venue}</Text>
        </Arrive>
      </DeviceScreen>
    );
  }

  return (
    <DeviceScreen>
      <BackRow onPress={() => router.replace('/login')} />
      <Arrive style={st.body}>
        <Text style={ds.title}>Join with an invite</Text>
        <Text style={ds.sub}>Open the link your manager sent you, or paste it here.</Text>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="https://quinckle.com/join/…"
          placeholderTextColor={QuinckleColors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={st.input}
        />
        {!!error && <Notice text={error} tone="error" />}
      </Arrive>
      <PrimaryButton label="Join" onPress={() => redeem(text)} busy={busy} disabled={!text.trim()} />
    </DeviceScreen>
  );
}

const st = StyleSheet.create({
  body: { flex: 1, gap: Spacing.md, paddingTop: Spacing.lg },
  input: {
    height: 52, borderRadius: Radius.md, borderWidth: 1, borderColor: QuinckleColors.borderStrong,
    backgroundColor: QuinckleColors.surfaceElevated, color: QuinckleColors.textPrimary, fontSize: 15,
    paddingHorizontal: Spacing.md, marginTop: Spacing.sm,
  },
  center: { justifyContent: 'center', alignItems: 'center' },
  centerCol: { alignItems: 'center', gap: Spacing.md },
});
