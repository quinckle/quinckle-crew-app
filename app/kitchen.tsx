/**
 * What a Kitchen device opens to: the live order queue, no staff list, no PIN.
 * One ticket per order, oldest first; the round button groups them by table.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GhostButton } from '../components/device/DeviceUI';
import { HomeLogo } from '../components/splash/HomeLogo';
import { BottomNavbar, useBottomNavHeight, type BottomNavTab } from '../components/ui/BottomNavbar';
import { RailSkeleton } from '../components/kitchen/RailSkeleton';
import { RailTicket, isReady, ticketPlace } from '../components/kitchen/RailTicket';
import { KitchenBoard, type BoardView } from '../components/kitchen/KitchenBoard';
import { ViewButton } from '../components/kitchen/ViewButton';
import { QuinckleColors as C, Spacing } from '../constants/Colors';
import { useAuth } from '../context/AuthContext';
import { useKitchenQueue } from '../hooks/useKitchenQueue';
import { useLeavingTickets } from '../hooks/useLeavingTickets';
import { useKitchenPrinting } from '../hooks/useKitchenPrinting';
import { KitchenMenuPage } from '../components/kitchen/KitchenMenuPage';
import { MenuSlide, type MenuSlideHandle } from '../components/ui/MenuSlide';
import { useResponsive } from '../hooks/useResponsive';
import type { KitchenTicket } from '../services/api';

type Tab = 'active' | 'ready' | 'completed';
const TAB_ICON: Record<Tab, [BottomNavTab['icon'], BottomNavTab['icon']]> = {
  active: ['flame-outline', 'flame'],
  ready: ['checkmark-circle-outline', 'checkmark-circle'],
  completed: ['receipt-outline', 'receipt'],
};
/** Orders | tables, remembered on this tablet. */
const VIEW_KEY = 'quinckle:kitchen_view';
const TICKET_W = 288;
// One party's orders belong together; an older server sends only the table.
const partyOf = (t: KitchenTicket) => t.session_id ?? ticketPlace(t);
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
  const navHeight = useBottomNavHeight();
  const menuRef = useRef<MenuSlideHandle>(null);
  const { width } = useResponsive();
  const { device } = useAuth();
  const q = useKitchenQueue();
  const { loadCompleted } = q;
  useKitchenPrinting({ ready: q.ready, channel: q.channel, live: q.live, venueName: q.venueName });
  const [tab, setTab] = useState<Tab>('active');
  const narrow = width < 640;
  const [view, setView] = useState<BoardView>('orders');
  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY).then((v) => { if (v === 'tables') setView('tables'); }).catch(() => {});
  }, []);
  const changeView = (v: BoardView) => { setView(v); AsyncStorage.setItem(VIEW_KEY, v).catch(() => {}); };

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

  const queue = shownTab === 'ready' ? ready : q.tickets;
  // Served orders show "All served" and fade before they go; Completed never animates.
  const board = useLeavingTickets(shownTab === 'completed' ? null : queue, shownTab);
  const rows = shownTab === 'completed' ? q.completed : board.shown;
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'active', label: 'Active', count: active.length },
    ...(q.dualChannel ? [{ key: 'ready' as const, label: 'Ready', count: ready.length }] : []),
    { key: 'completed', label: 'Completed' },
  ];

  const tickable = q.dualChannel && shownTab !== 'completed';
  const ticket = (item: KitchenTicket, inTable: boolean) => (
    <RailTicket
      ticket={item}
      inTable={inTable}
      tickable={tickable}
      lateTimes={q.lateTimes}
      finished={shownTab === 'completed'}
      onToggleItem={(itemId, next) => q.toggleItem(item.order_id, itemId, next)}
      onMarkAll={() => q.markAllReady(item)}
    />
  );

  const navTabs: BottomNavTab<Tab>[] = tabs.map((t) => ({
    key: t.key,
    label: t.count !== undefined ? `${t.label} ${t.count}` : t.label,
    icon: TAB_ICON[t.key][0],
    iconActive: TAB_ICON[t.key][1],
  }));

  return (
    <MenuSlide
      ref={menuRef}
      style={[st.screen, { paddingTop: insets.top + Spacing.lg }]}
      menu={(close) => <KitchenMenuPage onClose={close} deviceName={q.deviceName} venueName={q.venueName} />}
    >
      <View style={st.bar}>
        <View style={st.title}>
          <HomeLogo height={34} />
        </View>
        {/* A phone has no room between the logo and the menu. */}
        {!narrow && (
          <View style={st.names}>
            <Text style={st.venue} numberOfLines={1}>{q.venueName}</Text>
            <Text style={st.device} numberOfLines={1}>{q.deviceName}</Text>
          </View>
        )}
        <View style={st.right}>
          {(q.tickets !== null || q.failed) && (
            <View style={st.live}>
              <View style={[st.liveDot, !q.live && { backgroundColor: C.warning }]} />
              <Text style={st.liveText}>{q.live ? 'Live' : 'Reconnecting'}</Text>
            </View>
          )}
          {!narrow && <Clock />}
          <TouchableOpacity style={st.menuBtn} onPress={() => menuRef.current?.open()} activeOpacity={0.6}
            accessibilityRole="button" accessibilityLabel="Menu">
            <Ionicons name="menu" size={25} color={C.textPrimary} />
          </TouchableOpacity>
        </View>
      </View>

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
          <KitchenBoard
            data={rows}
            view={shownTab === 'completed' ? 'orders' : view}
            groupOf={partyOf}
            groupTitle={(ts) => ticketPlace(ts[0])}
            groupDetail={(ts) => {
              const left = ts.flatMap((t) => t.items).filter((i) => (tickable ? i.item_status !== 'done' : !i.served)).length;
              return `${ts.length} orders${left ? ` · ${left} to ${tickable ? 'make' : 'serve'}` : ''}`;
            }}
            keyOf={(t) => t.order_id}
            estimate={(t) => estimateHeight(t, tickable)}
            renderItem={ticket}
            width={width}
            minColW={narrow ? width : TICKET_W}
            paddingH={narrow ? Spacing.lg : Spacing.xl}
            paddingBottom={navHeight + Spacing.lg}
            leaving={shownTab === 'completed' ? undefined : board.leaving}
            onGone={board.done}
          />
        )}
      </View>
      <BottomNavbar activeTab={shownTab} onTabChange={setTab} tabs={navTabs}
        side={<ViewButton view={view} onChange={changeView} disabled={shownTab === 'completed'} />}
      />
    </MenuSlide>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.background },
  bar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.lg, paddingHorizontal: Spacing.xl, paddingBottom: Spacing.lg },
  title: { flex: 1 },
  names: { flexShrink: 1, alignItems: 'center', maxWidth: '40%' },
  venue: { color: C.textPrimary, fontSize: 17, fontWeight: '700', letterSpacing: -0.3 },
  device: { color: C.textSecondary, fontSize: 12.5, marginTop: 1 },
  right: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: Spacing.lg },
  menuBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  live: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.success },
  liveText: { color: C.textSecondary, fontSize: 12, fontWeight: '500' },
  clock: { color: C.textSecondary, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  body: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  emptyTitle: { color: C.textPrimary, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  emptyText: { color: C.textSecondary, fontSize: 14, marginTop: 6, textAlign: 'center' },
  retry: { marginTop: Spacing.xl, width: 200 },
});
