/**
 * Choose your 4-digit PIN (after joining from an invite). The same PIN signs
 * you in on the venue's shared tablets and clocks you in.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { QuinckleColors, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { landingStackFor } from '../constants/capabilities';
import { Arrive, DeviceScreen, PIN_LENGTH, PinDots, PinPad } from '../components/device/DeviceUI';

export default function SetPin() {
  const { staffInfo } = useAuth();
  const [first, setFirst] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);

  const goOn = () => {
    const stack = landingStackFor(staffInfo?.capabilities, staffInfo?.role);
    router.replace(stack === 'cook' ? '/(cook)' : '/(staff)');
  };

  const done = async (full: string) => {
    if (first === null) {
      setFirst(full);
      setPin('');
      return;
    }
    if (full !== first) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setShake((n) => n + 1);
      setMessage("Those didn't match. Start again.");
      setFirst(null);
      setPin('');
      return;
    }
    setBusy(true);
    try {
      await crewDevice.setPin(full);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      goOn();
    } catch (e: any) {
      setMessage(e?.message || 'Could not save the PIN. Try again.');
      setFirst(null);
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const onDigit = (d: string) => {
    if (busy || pin.length >= PIN_LENGTH) return;
    const next = pin + d;
    setPin(next);
    setMessage('');
    if (next.length === PIN_LENGTH) setTimeout(() => void done(next), 120);
  };

  return (
    <DeviceScreen style={st.center}>
      <Arrive style={st.col}>
        <Text style={st.title}>{first === null ? 'Choose a PIN' : 'Enter it again'}</Text>
        <Text style={[st.msg, message && { color: QuinckleColors.danger }]}>
          {message || 'You will use it on the venue’s shared tablets.'}
        </Text>
        <PinDots length={pin.length} error={!!message} shakeKey={shake} />
        <View style={{ height: Spacing.xl }} />
        <PinPad onDigit={onDigit} onDelete={() => setPin((p) => p.slice(0, -1))} disabled={busy} />
        <TouchableOpacity onPress={goOn} style={{ marginTop: Spacing.xl }}>
          <Text style={st.later}>Later</Text>
        </TouchableOpacity>
      </Arrive>
    </DeviceScreen>
  );
}

const st = StyleSheet.create({
  center: { justifyContent: 'center', alignItems: 'center' },
  col: { alignItems: 'center', gap: Spacing.md },
  title: { color: QuinckleColors.textPrimary, fontSize: 24, fontWeight: '700', letterSpacing: -0.4 },
  msg: { color: QuinckleColors.textSecondary, fontSize: 14, textAlign: 'center', minHeight: 20 },
  later: { color: QuinckleColors.textSecondary, fontSize: 14, fontWeight: '500' },
});
