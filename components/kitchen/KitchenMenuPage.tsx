/**
 * What the burger opens on a Kitchen device. Same look and slide as the floor's
 * More page (MorePage): round back, grouped cards, Partner rows.
 *
 * Only what this tablet needs: its KOT printer, the new-order voice, the app
 * version with updates, and unpairing. Nobody is signed in here, so nothing
 * that belongs to a person (profile, attendance, ledgers) appears.
 */
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PressScale } from '../ui/PressScale';
import { ThemedDialog } from '../ui/themed-dialog';
import UpdateStatus from '../ui/UpdateStatus';
import { VoiceAlertsCard } from '../ui/VoiceAlertsCard';
import { QuinckleColors as C, Radius, Spacing, Typography } from '../../constants/Colors';
import { useAuth } from '../../context/AuthContext';
import { getConfig } from '../../services/printer';

/** Partner's red for the one destructive row. */
const DANGER = '#F87171';

export const KitchenMenuPage = React.memo(function KitchenMenuPage({ onClose, deviceName, venueName }: {
  onClose: () => void;
  deviceName: string;
  venueName: string;
}) {
  const insets = useSafeAreaInsets();
  const { forgetDevice } = useAuth();
  const [confirm, setConfirm] = useState(false);
  // Re-read on return from the printer page.
  const [printer, setPrinter] = useState(() => getConfig()?.name ?? null);
  useFocusEffect(useCallback(() => { setPrinter(getConfig()?.name ?? null); }, []));

  return (
    <View style={[st.container, { paddingTop: insets.top }]}>
      <View style={st.header}>
        <PressScale scaleTo={0.92} style={st.backBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={22} color={C.textPrimary} />
        </PressScale>
        <Text style={st.headerTitle}>Menu</Text>
      </View>

      <ScrollView contentContainerStyle={[st.scroll, { paddingBottom: insets.bottom + Spacing.xxl }]} showsVerticalScrollIndicator={false}>
        <Text style={[st.sectionLabel, st.first]}>Printer</Text>
        <View style={st.card}>
          <Pressable
            style={({ pressed }) => [st.row, pressed && st.rowPressed]}
            onPress={() => router.push('/printer')}
            accessibilityRole="button"
            accessibilityLabel={printer ? `KOT printer, ${printer}` : 'KOT printer, not set up'}
          >
            <Ionicons name="print-outline" size={21} color={C.textPrimary} />
            <View style={st.rowText}>
              <Text style={st.rowLabel}>KOT printer</Text>
              <Text style={st.rowSub} numberOfLines={1}>{printer ?? 'Not set up on this tablet'}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={C.textMuted} />
          </Pressable>
        </View>

        <Text style={st.sectionLabel}>New order alerts</Text>
        <VoiceAlertsCard />

        <Text style={st.sectionLabel}>App</Text>
        <View style={st.card}>
          <View style={st.row}>
            <Ionicons name="information-circle-outline" size={21} color={C.textPrimary} />
            <Text style={[st.rowLabel, st.rowText]}>Version</Text>
            <Text style={st.value}>{Constants.expoConfig?.version ?? '—'}</Text>
          </View>
        </View>
        <View style={st.cardGap}>
          <UpdateStatus />
        </View>

        <View style={[st.card, st.cardGap]}>
          <Pressable
            style={({ pressed }) => [st.row, pressed && st.rowPressed]}
            onPress={() => setConfirm(true)}
            accessibilityRole="button"
            accessibilityLabel="Unpair this tablet"
          >
            <Ionicons name="unlink-outline" size={21} color={DANGER} />
            <Text style={[st.rowLabel, st.rowText, { color: DANGER }]}>Unpair this tablet</Text>
          </Pressable>
        </View>
      </ScrollView>

      <ThemedDialog
        visible={confirm}
        title="Unpair this tablet?"
        message={`${deviceName} stops showing ${venueName || 'the venue'}'s orders. A manager has to pair it again from the Partner app.`}
        onClose={() => setConfirm(false)}
        actions={[
          { label: 'Cancel', onPress: () => setConfirm(false) },
          { label: 'Unpair', variant: 'danger', onPress: () => { setConfirm(false); onClose(); forgetDevice(); } },
        ]}
      />
    </View>
  );
});

const st = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md },
  backBtn: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: C.surface, borderWidth: 0.5, borderColor: C.borderStrong,
  },
  headerTitle: { ...Typography.title, color: C.textPrimary, paddingLeft: Spacing.xs },
  scroll: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs, width: '100%', maxWidth: 560, alignSelf: 'center' },
  card: { backgroundColor: C.surface, borderRadius: Radius.xl, overflow: 'hidden', borderWidth: 0.5, borderColor: C.border },
  cardGap: { marginTop: Spacing.lg },
  sectionLabel: { ...Typography.label, color: C.textSecondary, marginTop: Spacing.xl, marginBottom: Spacing.sm },
  first: { marginTop: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, minHeight: 52, paddingVertical: 12 },
  rowPressed: { backgroundColor: C.surfaceElevated },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...Typography.body, color: C.textPrimary },
  rowSub: { fontSize: 12.5, fontWeight: '500', color: C.textTertiary, marginTop: 1 },
  value: { fontSize: 14, fontWeight: '600', color: C.textSecondary, fontVariant: ['tabular-nums'] },
});
