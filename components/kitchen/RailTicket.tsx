/**
 * One order on the kitchen rail. The table number is the biggest thing on it so
 * it reads from across the kitchen. In Dual channel the cook ticks each item;
 * in Simple it is read-only and leaves when the waiter serves.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { isOffPremise, locationLabel } from '../../constants/channel';
import type { KitchenTicket, KitchenTicketItem } from '../../services/api';

/** "T4", "T4 · G2" for a second party at the table (as on the KOT), "TK-23". */
export const ticketPlace = (t: KitchenTicket) =>
  locationLabel(t.channel, { token: t.pickup_token, tableNumber: t.table_number })
  + (!isOffPremise(t.channel) && (t.party_slot ?? 1) > 1 ? ` · G${t.party_slot}` : '');

export const isReady = (t: KitchenTicket) => t.items.length > 0 && t.items.every((i) => i.item_status === 'done');

/** Partner-set minutes after placing: yellow from warnMinutes, red from lateMinutes. */
export type LateTimes = { warnMinutes: number; lateMinutes: number };
type Level = 'fresh' | 'warn' | 'late';

const levelAt = (ageS: number, t: LateTimes): Level =>
  ageS >= t.lateMinutes * 60 ? 'late' : ageS >= t.warnMinutes * 60 ? 'warn' : 'fresh';

const LEVEL_COLOR: Record<Level, string> = { fresh: C.success, warn: C.warning, late: C.danger };

/** The ticket's level, re-rendering only when it crosses a line, not every second. */
function useLevel(since: string, times: LateTimes, off: boolean): Level {
  const placed = new Date(since).getTime();
  const [level, setLevel] = useState<Level>(() => levelAt((Date.now() - placed) / 1000, times));
  useEffect(() => {
    if (off) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const age = (Date.now() - placed) / 1000;
      setLevel(levelAt(age, times));
      const next = [times.warnMinutes * 60, times.lateMinutes * 60].find((s) => s > age);
      if (next !== undefined) timer = setTimeout(check, (next - age) * 1000 + 50);
    };
    check();
    return () => clearTimeout(timer);
  }, [placed, times, off]);
  return off ? 'fresh' : level;
}

function Timer({ since, color }: { since: string; color: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  const text = s < 3600
    ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  const placed = new Date(since).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toUpperCase();
  return (
    <View style={st.timer}>
      <Text style={[st.timerText, { color }]}>{text}</Text>
      <Text style={st.placedAt}>{placed}</Text>
    </View>
  );
}

function Item({ item, onToggle }: { item: KitchenTicketItem; onToggle?: () => void }) {
  const done = !!onToggle && item.item_status === 'done';
  // Simple: read-only, so the tick only says the waiter has served this line.
  const served = !onToggle && item.served === true;
  const detail = [item.modifiers_summary, item.note].filter(Boolean).join(' · ');
  const body = (
    <>
      {onToggle ? (
        <View style={[st.tick, done && st.tickOn]}>
          {done && <Ionicons name="checkmark" size={18} color={C.background} />}
        </View>
      ) : (
        // One fixed slot, so a row does not shift when its dot becomes a tick.
        <View style={st.mark}>
          {served
            ? <Ionicons name="checkmark-circle" size={20} color={C.success} accessibilityLabel="Served" />
            : <View style={st.bullet} />}
        </View>
      )}
      <Text style={[st.qty, done && st.faded]}>{item.qty}×</Text>
      <View style={st.itemText}>
        <Text style={[st.itemName, done && st.itemDone, served && st.itemServed]}>{item.name}</Text>
        {!!detail && <Text style={st.itemDetail}>{detail}</Text>}
      </View>
    </>
  );
  if (!onToggle) return <View style={st.item}>{body}</View>;
  return (
    <TouchableOpacity
      style={st.item}
      activeOpacity={0.6}
      onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onToggle(); }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done }}
      accessibilityLabel={`${item.qty} ${item.name}`}
    >
      {body}
    </TouchableOpacity>
  );
}

export function RailTicket({ ticket, inTable, tickable, finished, maxHeight, lateTimes, onToggleItem, onMarkAll }: {
  ticket: KitchenTicket;
  lateTimes: LateTimes;
  /** Inside a table's card, which already says the table: head with the order instead. */
  inTable?: boolean;
  /** Dual channel and still open: items can be ticked. */
  tickable: boolean;
  /** On the Completed tab. */
  finished?: boolean;
  /** Rail: long orders scroll inside the ticket. Unset on a phone's single column. */
  maxHeight?: number;
  onToggleItem: (itemId: string, next: 'done' | 'pending') => void;
  onMarkAll: () => void;
}) {
  const ready = tickable && isReady(ticket);
  const no = ticket.order_number;
  const level = useLevel(ticket.placed_at, lateTimes, !!finished);
  const doneCount = ticket.items.filter((i) => i.item_status === 'done').length;
  const items = ticket.items.map((i) => (
    <Item
      key={i.item_id}
      item={i}
      onToggle={tickable ? () => onToggleItem(i.item_id, i.item_status === 'done' ? 'pending' : 'done') : undefined}
    />
  ));
  return (
    <View style={[
      st.ticket,
      ready && st.ticketReady,
      maxHeight ? { maxHeight } : null,
    ]}>
      {/* Seen from across the kitchen: the header turns yellow, then red. Not once the
          kitchen is done (ready) — then it is the waiter's wait, not the cook's. */}
      <View style={[st.head, !ready && !finished && HEAD_FILL[level]]}>
        <View style={st.headText}>
          <Text style={[st.table, inTable && st.tableInner]} numberOfLines={1} adjustsFontSizeToFit>
            {inTable ? (no ? `Order #${no}` : 'Order') : ticketPlace(ticket)}
          </Text>
          <Text style={st.order}>
            {inTable || !no ? '' : `Order #${no} · `}{ticket.items.length} {ticket.items.length === 1 ? 'item' : 'items'}
          </Text>
        </View>
        {finished ? <Text style={st.served}>Served</Text> : <Timer since={ticket.placed_at} color={LEVEL_COLOR[level]} />}
      </View>

      {tickable ? (
        <View style={st.progress}>
          <View style={[st.progressFill, { width: `${(doneCount / Math.max(1, ticket.items.length)) * 100}%` }]} />
        </View>
      ) : <View style={st.gap} />}

      {maxHeight
        ? <ScrollView style={st.scroll} showsVerticalScrollIndicator={false} nestedScrollEnabled>{items}</ScrollView>
        : items}

      {tickable && (
        // Greyed once everything is ready, not removed, so nothing jumps.
        <TouchableOpacity
          style={[st.cta, ready && st.ctaOff]}
          disabled={ready}
          activeOpacity={0.85}
          onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); onMarkAll(); }}
          accessibilityRole="button"
        >
          <Ionicons name="checkmark-done" size={19} color={ready ? C.success : '#FFFFFF'} />
          <Text style={[st.ctaText, ready && st.ctaTextOff]}>{ready ? 'Ready, waiter told' : 'Mark all ready'}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  ticket: {
    backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 18,
    paddingHorizontal: 18, paddingTop: 18, paddingBottom: Spacing.lg, overflow: 'hidden',
  },
  // Flat fill, no gradient (crew UI rule); full card width under the rounded top.
  headFresh: { backgroundColor: 'rgba(34,197,94,0.18)' },
  headWarn: { backgroundColor: 'rgba(245,158,11,0.22)' },
  headLate: { backgroundColor: 'rgba(239,68,68,0.24)' },
  ticketReady: { borderColor: C.successBorder },
  head: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.md,
    marginHorizontal: -18, marginTop: -18, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 14,
  },
  headText: { flex: 1 },
  table: { color: C.textPrimary, fontSize: 30, lineHeight: 34, fontWeight: '800', letterSpacing: -1 },
  // Same line height as `table`, so a card keeps its height when the view changes.
  tableInner: { fontSize: 21, letterSpacing: -0.5 },
  order: { color: C.textTertiary, fontSize: 12, marginTop: 3 },
  timer: { alignItems: 'flex-end', paddingTop: 3 },
  timerText: { fontSize: 24, lineHeight: 28, fontWeight: '700', letterSpacing: -0.5, fontVariant: ['tabular-nums'] },
  placedAt: { color: C.textSecondary, fontSize: 15, fontWeight: '600', marginTop: 2, fontVariant: ['tabular-nums'] },
  served: { color: C.textTertiary, fontSize: 13, fontWeight: '600', paddingTop: 9 },
  progress: { height: 3, borderRadius: 2, backgroundColor: C.border, overflow: 'hidden', marginTop: 12, marginBottom: Spacing.sm },
  progressFill: { height: '100%', backgroundColor: C.success },
  gap: { height: Spacing.sm },
  scroll: { flexShrink: 1, flexGrow: 0 },
  item: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 48, paddingVertical: 6 },
  tick: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: C.borderStrong, alignItems: 'center', justifyContent: 'center' },
  tickOn: { backgroundColor: C.success, borderColor: C.success },
  mark: { width: 20, alignItems: 'center' },
  bullet: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.textMuted },
  qty: { color: C.textPrimary, fontSize: 17, fontWeight: '800', minWidth: 30, fontVariant: ['tabular-nums'] },
  faded: { color: C.textTertiary },
  itemText: { flex: 1 },
  itemName: { color: C.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  itemDone: { color: C.textTertiary, textDecorationLine: 'line-through' },
  itemServed: { color: C.textSecondary },
  itemDetail: { color: C.textSecondary, fontSize: 13, marginTop: 1 },
  cta: {
    height: 48, borderRadius: Radius.md, backgroundColor: C.primary, marginTop: Spacing.md,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
  },
  ctaOff: { backgroundColor: C.surfaceElevated, borderWidth: 1, borderColor: C.border },
  ctaText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  ctaTextOff: { color: C.textTertiary },
});

const HEAD_FILL = { fresh: st.headFresh, warn: st.headWarn, late: st.headLate } as const;
