/**
 * The lock screen of a paired venue device: who's working? Tap your face,
 * enter your 4-digit PIN. A personal phone shows only its owner.
 *
 * Locking keeps the previous session alive underneath (printing, realtime)
 * until the next person signs in; their sign-in replaces it on the server.
 *
 * No internet: the venue's main station lists the staff and checks the PIN
 * instead (desktop/STATION.md §11), with this device's own pass.
 *
 * The counter PC (the main station itself) shows no names: a manager types
 * their PIN and that says who it is. Other staff cannot open it.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LogoLoader } from '@/components/ui/LogoLoader';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { QuinckleColors, Spacing } from '../constants/Colors';
import { crewDevice, stationLock, type LockScreenStaff, type StaffInfo } from '../services/api';
import { isMainStationPass, usableDevicePass, type StationPass } from '../services/station';
import { getConnectivity } from '../stores/connectivity';
import { useAuth } from '../context/AuthContext';
import { landingStackFor } from '../constants/capabilities';
import { takeAuthNotice } from '../services/deviceSignals';
import { useResponsive } from '../hooks/useResponsive';
import { Arrive, Avatar, DeviceScreen, Notice, PIN_LENGTH, PinDots, PinPad, deviceStyles as ds } from '../components/device/DeviceUI';

const ROLE_LABEL: Record<string, string> = { ADMIN: 'Manager', CHEF: 'Kitchen', STEWARD: 'Staff', CASHIER: 'Cashier' };

function useClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).replace(/\s?(am|pm)$/i, '');
}

export default function LockScreen() {
  const { device, venue, deviceToken, login, forgetDevice, pairDevice, loginThroughStation } = useAuth();
  const { isWide, width } = useResponsive();
  const clock = useClock();
  const [staff, setStaff] = useState<LockScreenStaff[] | null>(null);
  const [notice, setNotice] = useState<string | null>(() => takeAuthNotice());
  const [picked, setPicked] = useState<LockScreenStaff | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  /** Set while the staff list came from the main station (no internet). */
  const [viaStation, setViaStation] = useState<StationPass | null>(null);
  /** This is the counter PC: a PIN pad for managers, no names. */
  const [passSaysMain, setPassSaysMain] = useState(false);
  const mainStation = device?.isMainStation === true || passSaysMain;
  useEffect(() => {
    void usableDevicePass(venue?.id).then((p) => setPassSaysMain(isMainStationPass(p)));
  }, [venue?.id]);

  /** No internet: ask the main station for the staff list. True if it answered. */
  const loadFromStation = useCallback(async (): Promise<boolean> => {
    const p = await usableDevicePass(venue?.id);
    if (!p) return false;
    try {
      const list = await stationLock.staff(p);
      setStaff(list);
      setViaStation(p);
      setLoadError('');
      if (device?.kind === 'PERSONAL' && list.length === 1) setPicked((x) => x ?? list[0]);
      return true;
    } catch {
      return false;
    }
  }, [venue?.id, device?.kind]);

  const load = useCallback(async () => {
    if (!deviceToken) return;
    try {
      const me = await crewDevice.me(deviceToken);
      setStaff(me.staff);
      setViaStation(null);
      // The owner may have renamed this device or changed its auto-lock.
      if (device && (me.device.autoLock !== device.autoLock || me.device.name !== device.name || !!me.device.isMainStation !== !!device.isMainStation)) {
        void pairDevice(deviceToken, me.device, me.restaurant, { goToLock: false });
      }
      setLoadError('');
      if (me.device.kind === 'PERSONAL' && me.staff.length === 1) setPicked((p) => p ?? me.staff[0]);
    } catch (e: any) {
      if (e?.code === 'DEVICE_REVOKED') {
        forgetDevice(`This device was removed from ${venue?.name ?? 'the venue'}.`);
        return;
      }
      if (!e?.code && mainStation) {
        // The PC checks a manager's PIN itself; there is no list to load.
        const p = await usableDevicePass(venue?.id);
        if (p) { setViaStation(p); setLoadError(''); return; }
      }
      if (!e?.code && !mainStation && (await loadFromStation())) return;
      setLoadError(staff ? '' : 'Could not load staff. Check the internet.');
    }
  }, [deviceToken, forgetDevice, staff, venue?.name, venue?.id, device, pairDevice, loadFromStation, mainStation]);

  useEffect(() => { void load(); }, [deviceToken]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void load(); });
    return () => sub.remove();
  }, [load]);

  useEffect(() => {
    if (!device) router.replace('/login');
    else if (device.kind === 'KITCHEN') router.replace('/kitchen');
  }, [device]);

  const choose = (s: LockScreenStaff) => {
    Haptics.selectionAsync();
    setNotice(null);
    setPin('');
    setMessage(s.hasPin ? '' : 'No PIN yet. Set one on your own phone, or ask the owner to add you.');
    setPicked(s);
  };

  const enter = (info: StaffInfo) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const stack = landingStackFor(info.capabilities, info.role);
    return stack;
  };

  /** PIN checked by the main station; the cloud sign-in follows once the internet is back. */
  const throughStation = async (p: StationPass, full: string) => {
    const r = mainStation ? await stationLock.managerSignIn(p, full) : await stationLock.signIn(p, picked!.id, full);
    const stack = enter(r.staff);
    await loginThroughStation(stack, r.staff, full, r, p);
    router.replace(stack === 'cook' ? '/(cook)' : '/(staff)');
  };

  const submit = async (full: string) => {
    if ((!picked && !mainStation) || !deviceToken) return;
    setBusy(true);
    try {
      // Already known to be without internet: don't wait for the cloud to time out.
      const direct = viaStation ?? (!getConnectivity().online ? await usableDevicePass(venue?.id) : null);
      if (direct) {
        await throughStation(direct, full);
        return;
      }
      try {
        const { crewToken, staff: info } = mainStation
          ? await crewDevice.managerSignIn(deviceToken, full)
          : await crewDevice.signIn(deviceToken, picked!.id, full);
        const stack = enter(info);
        login(stack, crewToken, info);
        router.replace(stack === 'cook' ? '/(cook)' : '/(staff)');
      } catch (cloudErr: any) {
        // No answer from the cloud at all: try the main station on the Wi-Fi.
        const p = !cloudErr?.code ? await usableDevicePass(venue?.id) : null;
        if (!p) throw cloudErr;
        await throughStation(p, full);
      }
    } catch (e: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setPin('');
      setShake((n) => n + 1);
      const code = e?.code;
      if (code === 'PIN_LOCKED_OUT') setMessage(mainStation ? 'Too many tries. Wait 15 minutes.' : 'Too many tries. Ask a manager, or wait 15 minutes.');
      else if (code === 'PIN_SHARED') setMessage('Two managers use this PIN. One of them must change it.');
      else if (code === 'MANAGERS_ONLY') setMessage('Only managers can open this PC.');
      else if (code === 'INVALID_PIN' && mainStation) setMessage('Wrong PIN. Only managers can open this PC.');
      else if (code === 'NO_PIN') setMessage('No PIN yet. Set one on your own phone, or ask the owner.');
      else if (code === 'DEVICE_REVOKED') forgetDevice(`This device was removed from ${venue?.name ?? 'the venue'}.`);
      else if (code === 'INVALID_PIN') setMessage('Wrong PIN. Try again.');
      else setMessage(e?.message || 'Could not sign in. Check the internet.');
    } finally {
      setBusy(false);
    }
  };

  const onDigit = (d: string) => {
    if (busy || (!mainStation && !picked?.hasPin) || pin.length >= PIN_LENGTH) return;
    const next = pin + d;
    setPin(next);
    setMessage('');
    if (next.length === PIN_LENGTH) void submit(next);
  };

  const columns = useMemo(() => (isWide ? 6 : width >= 600 ? 4 : 3), [isWide, width]);
  const personal = device?.kind === 'PERSONAL';

  // ── The counter PC: a manager's PIN, no names ──
  if (mainStation) {
    return (
      <DeviceScreen style={st.center}>
        <Arrive style={isWide ? st.pinWide : st.pinTall}>
          <View style={st.whoCol}>
            <Text style={st.clock}>{clock}</Text>
            <Text style={ds.sub}>{venue?.name ?? ''}{device ? ` · ${device.name}` : ''}</Text>
            {!!notice && <View style={st.noticeWrap}><Notice text={notice} /></View>}
            {!!viaStation && <View style={st.noticeWrap}><Notice text="No internet. This PC checks the PIN itself." /></View>}
            <Text style={[st.whoName, { marginTop: Spacing.xxl }]}>Manager PIN</Text>
            <Text style={[st.whoMsg, message && { color: QuinckleColors.danger }]}>
              {message || (busy ? 'Signing in…' : 'Only managers can open this PC')}
            </Text>
            <PinDots length={pin.length} error={!!message} shakeKey={shake} />
          </View>
          <PinPad onDigit={onDigit} onDelete={() => setPin((x) => x.slice(0, -1))} disabled={busy} />
        </Arrive>
      </DeviceScreen>
    );
  }

  // ── PIN entry ──
  if (picked) {
    const pad = <PinPad onDigit={onDigit} onDelete={() => setPin((p) => p.slice(0, -1))} disabled={busy || !picked.hasPin} />;
    const who = (
      <View style={st.whoCol}>
        <Avatar name={picked.name} photoUrl={picked.photoUrl} size={92} />
        <Text style={st.whoName}>{picked.name}</Text>
        <Text style={[st.whoMsg, message && { color: QuinckleColors.danger }]}>
          {message || (busy ? 'Signing in…' : 'Enter your PIN')}
        </Text>
        <PinDots length={pin.length} error={!!message && picked.hasPin} shakeKey={shake} />
        {!personal && (
          <TouchableOpacity onPress={() => { setPicked(null); setPin(''); setMessage(''); }} style={{ marginTop: Spacing.xl }}>
            <Text style={st.notYou}>Not you?</Text>
          </TouchableOpacity>
        )}
        {personal && (
          <TouchableOpacity onPress={() => forgetDevice()} style={{ marginTop: Spacing.xl }}>
            <Text style={st.notYou}>Use a different account</Text>
          </TouchableOpacity>
        )}
      </View>
    );
    return (
      <DeviceScreen style={st.center}>
        <Arrive style={isWide ? st.pinWide : st.pinTall}>
          {who}
          {pad}
        </Arrive>
      </DeviceScreen>
    );
  }

  // ── Who's working? ──
  return (
    <DeviceScreen>
      <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
        <Arrive style={st.top}>
          <Text style={st.clock}>{clock}</Text>
          <Text style={ds.sub}>{venue?.name ?? ''}{device ? ` · ${device.name}` : ''}</Text>
        </Arrive>

        {!!notice && <View style={st.noticeWrap}><Notice text={notice} /></View>}

        {!!viaStation && <View style={st.noticeWrap}><Notice text="No internet. Signing in through the main station." /></View>}

        <Text style={st.heading}>Who’s working?</Text>

        {staff === null && !loadError && <LogoLoader label="Loading staff" size={52} style={{ marginTop: Spacing.xl }} />}
        {!!loadError && <View style={st.noticeWrap}><Notice text={loadError} tone="error" /></View>}

        {staff && (
          <Arrive delay={100} style={[st.grid, { maxWidth: columns * 116 }]}>
            {staff.map((s) => (
              <TouchableOpacity
                key={s.id}
                onPress={() => choose(s)}
                activeOpacity={0.7}
                style={st.person}
                accessibilityRole="button"
                accessibilityLabel={`Sign in as ${s.name}`}
              >
                <Avatar name={s.name} photoUrl={s.photoUrl} size={72} />
                <Text style={st.personName} numberOfLines={1}>{s.name.split(' ')[0]}</Text>
                <Text style={st.personRole} numberOfLines={1}>{s.designation || ROLE_LABEL[s.role] || 'Staff'}</Text>
              </TouchableOpacity>
            ))}
          </Arrive>
        )}
      </ScrollView>
    </DeviceScreen>
  );
}

const st = StyleSheet.create({
  scroll: { alignItems: 'center', paddingBottom: Spacing.huge },
  top: { alignItems: 'center', marginTop: Spacing.xxl },
  clock: { color: QuinckleColors.textPrimary, fontSize: 64, fontWeight: '300', letterSpacing: -2, fontVariant: ['tabular-nums'] },
  heading: { color: QuinckleColors.textPrimary, fontSize: 18, fontWeight: '600', marginTop: Spacing.huge, marginBottom: Spacing.xl },
  noticeWrap: { marginTop: Spacing.xl, alignSelf: 'stretch', maxWidth: 520, width: '100%' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', rowGap: Spacing.xl },
  person: { width: 116, alignItems: 'center', gap: 6 },
  personName: { color: QuinckleColors.textPrimary, fontSize: 14, fontWeight: '600', marginTop: 4, maxWidth: 104 },
  personRole: { color: QuinckleColors.textTertiary, fontSize: 11.5, maxWidth: 104 },
  center: { justifyContent: 'center', alignItems: 'center' },
  pinTall: { alignItems: 'center', gap: Spacing.huge },
  pinWide: { flexDirection: 'row', alignItems: 'center', gap: 96 },
  whoCol: { alignItems: 'center', gap: Spacing.md, width: 280 },
  whoName: { color: QuinckleColors.textPrimary, fontSize: 24, fontWeight: '700', letterSpacing: -0.4 },
  whoMsg: { color: QuinckleColors.textSecondary, fontSize: 14, minHeight: 20, textAlign: 'center' },
  notYou: { color: QuinckleColors.textSecondary, fontSize: 14, fontWeight: '500' },
});
