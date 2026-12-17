/**
 * The Go offline sheet, opened from the Menu screen's toggle.
 *
 * Three ways it can look:
 *  - confirm: what stops, who's covering, and "Hold to go offline".
 *  - printer: this phone runs a printer. It must be handed over first (the
 *    printer screen's Take over, on someone else's phone) or tickets stop.
 *    Stays open and turns green by itself when that happens.
 *  - last: nobody else on the floor is online, so this person has to stay on.
 *
 * The checks run here first so the right state shows straight away; the
 * server runs the same checks again when they hold (and wins).
 */

import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LogoLoader } from '@/components/ui/LogoLoader';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { crewOffline, printersApi, type CrewMate, type RegisteredPrinter } from '../../services/api';
import { getPrintDeviceId } from '../../services/printDevice';
import { subscribeChannel } from '../../services/realtime';
import { startOfflineTransition } from '../../stores/goOffline';
import { BottomSheet } from '../ui/BottomSheet';
import { HoldButton } from './HoldButton';

type HostedPrinter = Pick<RegisteredPrinter, 'id' | 'name' | 'role'> & { paperWidth?: number };

type Phase =
  | { kind: 'loading' }
  | { kind: 'confirm'; online: CrewMate[] }
  | { kind: 'printer'; printers: HostedPrinter[]; online: CrewMate[] }
  | { kind: 'handed'; online: CrewMate[]; names: string }
  | { kind: 'last'; offlineOthers: CrewMate[] }
  | { kind: 'error'; message: string };

const ROLE: Record<string, string> = { KOT: 'KOT', BILL: 'Bills', BOTH: 'KOT & bills' };

function names(list: CrewMate[]): string {
  if (list.length === 0) return 'Just you';
  const first = list.slice(0, 3).map(m => m.name.split(' ')[0]);
  return list.length > 3 ? `${first.join(', ')} +${list.length - 3}` : first.join(', ');
}

function or(list: CrewMate[]): string {
  const first = list.slice(0, 2).map(m => m.name.split(' ')[0]);
  return first.length === 2 ? `${first[0]} or ${first[1]}` : first[0] ?? 'a teammate';
}

function minsAgo(iso?: string): string {
  if (!iso) return '';
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

type Props = { visible: boolean; onClose: () => void; restaurantId?: string | null };

export function GoOfflineSheet({ visible, onClose, restaurantId }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [holdKey, setHoldKey] = useState(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const check = useCallback(async () => {
    try {
      const [me, list, deviceId] = await Promise.all([
        crewOffline.get(),
        printersApi.list().catch(() => ({ data: [] as RegisteredPrinter[] })),
        getPrintDeviceId().catch(() => ''),
      ]);
      const online = me.data.online;
      const hosted = (list.data ?? []).filter(p => p.enabled !== false && !!deviceId && p.hostDeviceId === deviceId);
      const prev = phaseRef.current;
      if (hosted.length > 0) {
        setPhase({ kind: 'printer', printers: hosted, online });
      } else if (prev.kind === 'printer' || prev.kind === 'handed') {
        // It was ours a moment ago: someone took it over while the sheet was open.
        const was = prev.kind === 'printer' ? prev.printers.map(p => p.name).join(' and ') : prev.names;
        setPhase({ kind: 'handed', online, names: was });
      } else if (online.length === 0) {
        setPhase({ kind: 'last', offlineOthers: me.data.offlineOthers });
      } else {
        setPhase({ kind: 'confirm', online });
      }
    } catch {
      setPhase({ kind: 'error', message: "Couldn't reach Quinckle. Check the internet and try again." });
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setPhase({ kind: 'loading' });
    setNote(null);
    setHoldKey(k => k + 1);
    void check();
    if (!restaurantId) return;
    // Live: a printer moved to another phone, or someone went on/offline.
    const offPrinters = subscribeChannel(`partner:${restaurantId}`, 'printers_changed', () => { void check(); });
    const offOffline = subscribeChannel(`waiter:${restaurantId}`, 'crew_offline_changed', () => { void check(); });
    return () => { offPrinters(); offOffline(); };
  }, [visible, restaurantId, check]);

  const goOffline = async (centre: { x: number; y: number }) => {
    setBusy(true);
    setNote(null);
    try {
      const res = await crewOffline.set(true, await getPrintDeviceId().catch(() => null));
      startOfflineTransition('off', centre.x, centre.y, res.data);
      onClose();
      // Close the Menu underneath while the ripple covers it, so coming back
      // online lands on the tables.
      setTimeout(() => { if (router.canGoBack()) router.back(); }, 700);
    } catch (e) {
      const err = e as Error & { code?: string; details?: any };
      if (err.code === 'PRINTER_HOST' && err.details) {
        setPhase({ kind: 'printer', printers: err.details.printers ?? [], online: err.details.online ?? [] });
      } else if (err.code === 'LAST_ONLINE') {
        setPhase({ kind: 'last', offlineOthers: err.details?.offlineOthers ?? [] });
      } else if (err.code === 'BUSY') {
        setNote('Someone else is switching right now. Hold again.');
      } else {
        setNote("Couldn't reach Quinckle. Check the internet and hold again.");
      }
      setHoldKey(k => k + 1);
    } finally {
      setBusy(false);
    }
  };

  const title =
    phase.kind === 'printer' ? 'Hand over the printer first'
    : phase.kind === 'handed' ? 'Printer handed over'
    : phase.kind === 'last' ? 'Someone has to stay on'
    : 'Go offline?';

  return (
    <BottomSheet visible={visible} onClose={() => { if (!busy) onClose(); }} title={title} dismissible={!busy} maxWidth={480}>
      <View style={styles.body}>
        {phase.kind === 'loading' && (
          <View style={styles.loading}><LogoLoader label="Checking your orders" size={52} /></View>
        )}

        {phase.kind === 'error' && (
          <>
            <Text style={styles.plain}>{phase.message}</Text>
            <TouchableOpacity style={[styles.btn, styles.btnSolid]} onPress={() => { setPhase({ kind: 'loading' }); void check(); }} activeOpacity={0.8}>
              <Text style={styles.btnSolidText}>Try again</Text>
            </TouchableOpacity>
          </>
        )}

        {(phase.kind === 'confirm' || phase.kind === 'handed') && (
          <>
            {phase.kind === 'handed' ? (
              <View style={[styles.card, styles.cardGood]}>
                <Ionicons name="checkmark-circle" size={20} color={C.success} style={styles.cardIcon} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.cardTitle, { color: C.success }]}>Another phone prints now</Text>
                  <Text style={styles.cardBody}>{phase.names} moved off this phone.</Text>
                </View>
              </View>
            ) : (
              <Text style={styles.plain}>{"You won't see tables or get any orders, calls or alerts until you come back online."}</Text>
            )}
            <View style={styles.list}>
              {phase.kind === 'confirm' && (
                <>
                  <View style={styles.li}><Text style={styles.liText}>Orders, tables & bills</Text><Text style={styles.liMuted}>Hidden</Text></View>
                  <View style={[styles.li, styles.liBorder]}><Text style={styles.liText}>Call Staff & order alerts</Text><Text style={styles.liMuted}>Stopped</Text></View>
                  <View style={[styles.li, styles.liBorder]}><Text style={styles.liText}>Attendance</Text><Text style={styles.liGood}>Still clocked in</Text></View>
                </>
              )}
              <View style={[styles.li, phase.kind === 'confirm' && styles.liBorder]}>
                <Text style={styles.liText}>Online right now</Text>
                <Text style={styles.liStrong}>{names(phase.online)}</Text>
              </View>
            </View>
            {phase.kind === 'handed' && phase.online.length === 0 ? (
              <Text style={styles.plain}>Nobody else is online right now, so you need to stay on.</Text>
            ) : (
              <>
                {note && <Text style={styles.note}>{note}</Text>}
                <HoldButton key={holdKey} tone="off" label={busy ? 'Going offline…' : 'Hold to go offline'} disabled={busy} onComplete={goOffline} />
              </>
            )}
          </>
        )}

        {phase.kind === 'printer' && (
          <>
            <View style={[styles.card, styles.cardWarn]}>
              <Ionicons name="print-outline" size={20} color={C.warning} style={styles.cardIcon} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: C.warning }]}>This phone prints</Text>
                <Text style={styles.cardBody}>Tickets and bills will stop if you go offline.</Text>
              </View>
            </View>
            <View style={styles.list}>
              {phase.printers.map((p, i) => (
                <View key={p.id} style={[styles.li, i > 0 && styles.liBorder]}>
                  <Text style={styles.liStrong}>{p.name}</Text>
                  <Text style={styles.liText}>{[ROLE[p.role] ?? p.role, p.paperWidth ? `${p.paperWidth}mm` : null].filter(Boolean).join(' · ')}</Text>
                </View>
              ))}
            </View>
            <Text style={styles.plain}>
              Ask <Text style={styles.strong}>{or(phase.online)}</Text> to open Menu → KOT printer → Take over on their phone. Or remove it here.
            </Text>
            <View style={styles.btnRow}>
              <TouchableOpacity style={[styles.btn, styles.btnHalf, styles.btnGhost]} onPress={() => { onClose(); router.push('/printer'); }} activeOpacity={0.8}>
                <Text style={styles.btnGhostText}>Printer settings</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btn, styles.btnHalf, styles.btnSolid]} onPress={onClose} activeOpacity={0.8}>
                <Text style={styles.btnSolidText}>OK</Text>
              </TouchableOpacity>
            </View>
          </>
        )}

        {phase.kind === 'last' && (
          <>
            <View style={[styles.card, styles.cardWarn]}>
              <Ionicons name="people-outline" size={20} color={C.warning} style={styles.cardIcon} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: C.warning }]}>{"You're the only one online"}</Text>
                <Text style={styles.cardBody}>At least one person needs to stay online for orders and guest calls.</Text>
              </View>
            </View>
            <View style={styles.list}>
              <View style={styles.li}><Text style={styles.liText}>Online right now</Text><Text style={styles.liStrong}>Just you</Text></View>
              {phase.offlineOthers.slice(0, 4).map(m => (
                <View key={m.id} style={[styles.li, styles.liBorder]}>
                  <Text style={styles.liText}>Offline</Text>
                  <Text style={styles.liText}>{m.name.split(' ')[0]} · {minsAgo(m.since)}</Text>
                </View>
              ))}
            </View>
            <Text style={styles.plain}>Ask someone to come back online, then try again.</Text>
            <TouchableOpacity style={[styles.btn, styles.btnSolid]} onPress={onClose} activeOpacity={0.8}>
              <Text style={styles.btnSolidText}>OK</Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.lg, gap: Spacing.sm },
  loading: { height: 120, alignItems: 'center', justifyContent: 'center' },
  plain: { color: C.textSecondary, fontSize: 13.5, lineHeight: 19 },
  strong: { color: C.textPrimary, fontWeight: '600' },
  note: { color: C.warning, fontSize: 12.5 },

  list: { borderRadius: Radius.md, borderWidth: 1, borderColor: C.border },
  li: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.md, paddingVertical: 9 },
  liBorder: { borderTopWidth: 1, borderTopColor: C.borderSubtle },
  liText: { color: C.textSecondary, fontSize: 12.5 },
  liMuted: { color: C.textTertiary, fontSize: 12.5 },
  liGood: { color: C.success, fontSize: 12.5, fontWeight: '600' },
  liStrong: { color: C.textPrimary, fontSize: 12.5, fontWeight: '600' },

  card: { flexDirection: 'row', gap: Spacing.md, padding: Spacing.md, borderRadius: Radius.md, borderWidth: 1 },
  cardWarn: { backgroundColor: C.warningSoft, borderColor: C.warningBorder },
  cardGood: { backgroundColor: C.successSoft, borderColor: C.successBorder },
  cardIcon: { marginTop: 1 },
  cardTitle: { fontSize: 15, fontWeight: '800' },
  cardBody: { color: C.textSecondary, fontSize: 12.5, marginTop: 2, lineHeight: 17 },

  btnRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: 4 },
  btn: { height: 52, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  btnHalf: { flex: 1 },
  btnGhost: { borderWidth: 1, borderColor: C.borderStrong },
  btnGhostText: { color: C.textPrimary, fontSize: 14, fontWeight: '800' },
  btnSolid: { backgroundColor: C.textPrimary },
  btnSolidText: { color: C.background, fontSize: 15, fontWeight: '800' },
});
