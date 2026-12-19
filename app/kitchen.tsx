/**
 * What a Kitchen device opens to: the live order queue, no staff list, no PIN.
 * One tall ticket per order, oldest on the left; a single column on a phone.
 */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GhostButton } from '../components/device/DeviceUI';
import { RailSkeleton } from '../components/kitchen/RailSkeleton';
import { RailTicket, isReady } from '../components/kitchen/RailTicket';
import { TicketMasonry } from '../components/kitchen/TicketMasonry';
import { QuinckleColors as C, Radius, Spacing } from '../constants/Colors';
import { useAuth } from '../context/AuthContext';
import { useKitchenQueue } from '../hooks/useKitchenQueue';
import { useResponsive } from '../hooks/useResponsive';
import type { KitchenTicket } from '../services/api';

type Tab = 'active' | 'ready' | 'completed';
const TICKET_W = 288;
// Rough RailTicket height before it is measured: head, rows, and the button in Dual channel.
const estimateHeight = (t: KitchenTicket, withButton: boolean) =>
  110 + t.items.length * 54 + (withButton ? 60 : 0);

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return <Text style={st.clock}>{now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toUpperCase()}</Text>;
}

export default function KitchenScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useResponsive();
  const { device } = useAuth();
  const q = useKitchenQueue();
  const { loadCompleted } = q;
  const [tab, setTab] = useState<Tab>('active');
  const narrow = width < 640;

  useEffect(() => {
    if (!device) router.replace('/login');
    else if (device.kind !== 'KITCHEN') router.replace('/lock');
  }, [device]);

  // The screen on the wall never sleeps.
  useEffect(() => {
    activateKeepAwakeAsync('kitchen-device').catch(() => {});
    return () => { void Promise.resolve(deactivateKeepAwake('kitchen-device')).catch(() => {}); };
  }, []);

  const active = q.tickets ?? [];
  const ready = active.filter(isReady);
  // Tickets leave Active when served, so refresh Completed while it is open.
  useEffect(() => { if (tab === 'completed') void loadCompleted(); }, [tab, loadCompleted, active.length]);
  // Switched to Simple while on Ready, which only Dual channel has.
  const shownTab: Tab = tab === 'ready' && !q.dualChannel ? 'active' : tab;

  const rows = shownTab === 'completed' ? q.completed : shownTab === 'ready' ? ready : q.tickets;
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'active', label: 'Active', count: active.length },
    ...(q.dualChannel ? [{ key: 'ready' as const, label: 'Ready', count: ready.length }] : []),
    { key: 'completed', label: 'Completed' },
  ];

  const tickable = q.dualChannel && shownTab !== 'completed';
  const ticket = (item: KitchenTicket) => (
    <RailTicket
      ticket={item}
      number={active.indexOf(item) + 1}
      tickable={tickable}
      lateTimes={q.lateTimes}
      finished={shownTab === 'completed'}
      onToggleItem={(itemId, next) => q.toggleItem(item.order_id, itemId, next)}
      onMarkAll={() => q.markAllReady(item)}
    />
  );

  const segment = (
    <View style={[st.tabs, narrow && st.tabsNarrow]}>
      {tabs.map((t) => {
        const on = t.key === shownTab;
        return (
          <TouchableOpacity
            key={t.key}
            onPress={() => setTab(t.key)}
            activeOpacity={0.7}
            style={[st.tab, narrow && st.tabNarrow, on && st.tabOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
          >
            <Text style={[st.tabText, on && st.tabTextOn]}>
              {t.label}{t.count !== undefined && <Text style={st.tabCount}>  {t.count}</Text>}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  return (
    <View style={[st.screen, { paddingTop: insets.top + Spacing.lg }]}>
      <View style={st.bar}>
        <View style={st.title}>
          <Text style={st.name} numberOfLines={1}>{q.deviceName}</Text>
          <Text style={st.venue} numberOfLines={1}>
            {q.venueName}{q.tickets !== null && ` · ${q.dualChannel ? 'Dual channel' : 'Simple'}`}
          </Text>
        </View>
        {!narrow && segment}
        <View style={st.right}>
          {(q.tickets !== null || q.failed) && (
            <View style={st.live}>
              <View style={[st.liveDot, !q.live && { backgroundColor: C.warning }]} />
              <Text style={st.liveText}>{q.live ? 'Live' : 'Reconnecting'}</Text>
            </View>
          )}
          <Clock />
        </View>
      </View>
      {narrow && segment}

      <View style={st.body}>
        {rows === null ? (
          q.failed ? (
            <View style={st.center}>
              <Text style={st.emptyTitle}>Could not open the kitchen</Text>
              <Text style={st.emptyText}>Check the internet. It keeps trying by itself.</Text>
              <View style={st.retry}><GhostButton label="Try again" onPress={q.retry} /></View>
            </View>
          ) : <RailSkeleton narrow={narrow} width={width} minColW={TICKET_W} />
        ) : rows.length === 0 ? (
          <View style={st.center}>
            <Text style={st.emptyTitle}>
              {shownTab === 'active' ? 'No orders waiting' : shownTab === 'ready' ? 'Nothing ready yet' : 'Nothing served yet'}
            </Text>
            {shownTab === 'active' && <Text style={st.emptyText}>New orders show up here by themselves.</Text>}
          </View>
        ) : (
          narrow ? (
            <FlatList
              data={rows}
              keyExtractor={(t) => t.order_id}
              renderItem={({ item }) => ticket(item)}
              contentContainerStyle={[st.list, { paddingBottom: insets.bottom + Spacing.lg }]}
              showsVerticalScrollIndicator={false}
            />
          ) : (
            <TicketMasonry
              data={rows}
              keyOf={(t) => t.order_id}
              estimate={(t) => estimateHeight(t, tickable)}
              renderItem={ticket}
              width={width}
              minColW={TICKET_W}
              paddingH={Spacing.xl}
              paddingBottom={insets.bottom + Spacing.lg}
            />
          )
        )}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.background },
  bar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.lg, paddingHorizontal: Spacing.xl, paddingBottom: Spacing.lg },
  title: { flex: 1 },
  name: { color: C.textPrimary, fontSize: 22, fontWeight: '700', letterSpacing: -0.4 },
  venue: { color: C.textSecondary, fontSize: 12.5, marginTop: 2 },
  right: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: Spacing.lg },
  live: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.success },
  liveText: { color: C.textSecondary, fontSize: 12, fontWeight: '500' },
  clock: { color: C.textSecondary, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  tabs: { flexDirection: 'row', gap: 4, padding: 3, borderRadius: Radius.md, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border },
  tabsNarrow: { marginHorizontal: Spacing.lg, marginBottom: Spacing.md },
  tab: { paddingHorizontal: Spacing.lg, height: 40, borderRadius: 9, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  tabNarrow: { flex: 1, paddingHorizontal: Spacing.xs },
  tabOn: { backgroundColor: C.surfaceElevated, borderColor: C.borderStrong },
  tabText: { color: C.textSecondary, fontSize: 13.5, fontWeight: '600' },
  tabTextOn: { color: C.textPrimary },
  tabCount: { color: C.textTertiary, fontVariant: ['tabular-nums'] },
  body: { flex: 1 },
  list: { paddingHorizontal: Spacing.lg, gap: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  emptyTitle: { color: C.textPrimary, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  emptyText: { color: C.textSecondary, fontSize: 14, marginTop: 6, textAlign: 'center' },
  retry: { marginTop: Spacing.xl, width: 200 },
});
