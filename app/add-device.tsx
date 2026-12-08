/**
 * Add a device (manager, on the station or a shared tablet): a code that
 * changes every minute. A new tablet scans it from "Scan the station's code"
 * and joins the venue.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import QRCode from 'react-native-qrcode-svg';
import { QuinckleColors, Radius, Spacing } from '../constants/Colors';
import { crewDevice } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useResponsive } from '../hooks/useResponsive';
import { Arrive, BackRow, DeviceScreen, Notice, deviceStyles as ds } from '../components/device/DeviceUI';

export default function AddDevice() {
  const { deviceToken } = useAuth();
  const { isWide } = useResponsive();
  const [code, setCode] = useState<{ code: string; qr: string } | null>(null);
  const [secs, setSecs] = useState(0);
  const [error, setError] = useState('');

  const fetchCode = useCallback(async () => {
    if (!deviceToken) { setError('Only a paired station or shared tablet can add devices.'); return; }
    try {
      const r = await crewDevice.joinCode(deviceToken);
      setCode({ code: r.code, qr: r.qr });
      setSecs(r.expiresIn);
      setError('');
    } catch (e: any) {
      setError(e?.code === 'MANAGER_ONLY' ? 'Only a manager can add devices.' : (e?.message || 'Could not get a code.'));
    }
  }, [deviceToken]);

  useEffect(() => { void fetchCode(); }, [fetchCode]);

  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => {
      setSecs((s) => {
        if (s <= 1) { void fetchCode(); return 0; }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [code, fetchCode]);

  return (
    <DeviceScreen>
      <BackRow onPress={() => router.back()} />
      <View style={[st.body, isWide && st.bodyWide]}>
        <Arrive style={[st.textCol, isWide && { maxWidth: 360 }]}>
          <Text style={ds.title}>Add a device</Text>
          <Text style={ds.sub}>
            On the new tablet, open Quinckle Crew, tap Set up this device, then Scan the station’s code.
          </Text>
          {code && <Text style={st.code} selectable>{code.code.slice(0, 3)} · {code.code.slice(3)}</Text>}
          {code && <Text style={ds.hint}>New code in 0:{String(secs).padStart(2, '0')}</Text>}
          {!!error && <Notice text={error} tone="error" />}
        </Arrive>
        {code && (
          <Arrive delay={100} style={st.qrCard}>
            <QRCode value={code.qr} size={200} color={QuinckleColors.background} backgroundColor="#FAFAFA" />
          </Arrive>
        )}
      </View>
    </DeviceScreen>
  );
}

const st = StyleSheet.create({
  body: { flex: 1, justifyContent: 'center', gap: Spacing.xxxl },
  bodyWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.huge },
  textCol: { gap: Spacing.md },
  code: { color: QuinckleColors.textPrimary, fontSize: 30, fontWeight: '700', letterSpacing: 3, marginTop: Spacing.sm },
  qrCard: { alignSelf: 'center', padding: 16, borderRadius: Radius.xl, backgroundColor: '#FAFAFA' },
});
