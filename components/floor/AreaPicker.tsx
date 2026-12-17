/**
 * Floor header's area dropdown ("● Dhaba ▾") and its sheet, plus the
 * "Takeaway for" sheet asked when a device on All areas starts a takeaway.
 *
 * Shown only when the floor has more than one group of tables (2+ areas, or
 * one area plus tables outside it): see areaPickerNeeded() in
 * services/tableAreas.ts. The pick is remembered on the device per venue, so
 * the Dhaba counter tablet stays on Dhaba.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { BottomSheet } from '../ui/BottomSheet';
import { setAreaPick, useAreaPick, type AreaPick, type FloorArea } from '../../services/tableAreas';

/** Tables and occupied counts per pick, from the floor the screen already has. */
export type AreaCounts = Record<string, { tables: number; occupied: number }>;

const NO_AREA_COLOR = 'rgba(255,255,255,0.3)';

function Dot({ color, big }: { color: string | null; big?: boolean }) {
  const size = big ? 11 : 9;
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color ?? QuinckleColors.textTertiary }} />;
}

function labelFor(pick: AreaPick, areas: FloorArea[]): { name: string; color: string | null } {
  if (pick === 'all') return { name: 'All areas', color: null };
  if (pick === 'none') return { name: 'No area', color: NO_AREA_COLOR };
  const a = areas.find((x) => x.id === pick);
  return { name: a?.name ?? 'All areas', color: a?.color ?? null };
}

/** The header button. */
export function AreaPickerButton({ onPress, counts }: { onPress: () => void; counts: AreaCounts }) {
  const { pick, areas } = useAreaPick();
  const { name, color } = labelFor(pick, areas);
  const n = counts[pick]?.tables;
  return (
    <TouchableOpacity style={styles.button} onPress={onPress} activeOpacity={0.7} accessibilityLabel={`Showing ${name}. Change area`}>
      {pick === 'all' ? <Ionicons name="layers-outline" size={15} color={QuinckleColors.textPrimary} /> : <Dot color={color} />}
      <Text style={styles.buttonText} numberOfLines={1}>{name}</Text>
      {typeof n === 'number' && <Text style={styles.buttonCount}>{n}</Text>}
      <Ionicons name="chevron-down" size={13} color={QuinckleColors.textTertiary} />
    </TouchableOpacity>
  );
}

type Row = { key: AreaPick; name: string; color: string | null; icon?: boolean };

function rowsFor(areas: FloorArea[], hasLooseTables: boolean, withAll: boolean): Row[] {
  return [
    ...(withAll ? [{ key: 'all' as AreaPick, name: 'All areas', color: null, icon: true }] : []),
    ...areas.map((a) => ({ key: a.id as AreaPick, name: a.name, color: a.color })),
    ...(hasLooseTables ? [{ key: 'none' as AreaPick, name: withAll ? 'No area' : 'Whole venue', color: NO_AREA_COLOR }] : []),
  ];
}

/** "Show tables in" sheet: picks the floor's area and remembers it on the device. */
export function AreaPickerSheet({ visible, onClose, counts }: { visible: boolean; onClose: () => void; counts: AreaCounts }) {
  const { pick, areas, hasLooseTables } = useAreaPick();
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Show tables in">
      <View style={styles.body}>
        {rowsFor(areas, hasLooseTables, true).map((r) => {
          const on = r.key === pick;
          const c = counts[r.key];
          return (
            <TouchableOpacity key={r.key} style={[styles.row, on && styles.rowOn]} activeOpacity={0.7}
              onPress={() => { setAreaPick(r.key); onClose(); }}>
              {r.icon ? <Ionicons name="layers-outline" size={17} color={QuinckleColors.textPrimary} /> : <Dot color={r.color} big />}
              <Text style={[styles.rowText, on && styles.rowTextOn]} numberOfLines={1}>{r.name}</Text>
              {c && <Text style={styles.rowCount}>{c.tables} · {c.occupied} occupied</Text>}
              {on && <Ionicons name="checkmark" size={16} color={QuinckleColors.primary} />}
            </TouchableOpacity>
          );
        })}
        <Text style={styles.hint}>This device remembers your pick.</Text>
      </View>
    </BottomSheet>
  );
}

/**
 * "Takeaway for" — asked when a device on All areas starts a takeaway, so the
 * order gets the right counter's prices, printer and bill numbers. Picking an
 * area here also sets it as the device's area, so the next takeaway doesn't ask.
 */
export function TakeawayAreaSheet({ visible, onClose, onPick }: {
  visible: boolean;
  onClose: () => void;
  onPick: (areaId: string | null) => void;
}) {
  const { areas, hasLooseTables } = useAreaPick();
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Takeaway for">
      <View style={styles.body}>
        {rowsFor(areas, hasLooseTables, false).map((r) => (
          <TouchableOpacity key={r.key} style={styles.row} activeOpacity={0.7}
            onPress={() => { if (r.key !== 'none') setAreaPick(r.key); onPick(r.key === 'none' ? null : r.key); }}>
            <Dot color={r.color} big />
            <Text style={styles.rowText} numberOfLines={1}>{r.name}</Text>
            <Ionicons name="chevron-forward" size={16} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        ))}
        <Text style={styles.hint}>Its prices, printer and bill numbers. This device stays on it for the next takeaway.</Text>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row', alignItems: 'center', gap: 7, height: 42, paddingHorizontal: 12, maxWidth: 190,
    borderRadius: 14, backgroundColor: QuinckleColors.surface, borderWidth: 1, borderColor: QuinckleColors.border,
  },
  buttonText: { color: QuinckleColors.textPrimary, fontSize: 13.5, fontWeight: '600', flexShrink: 1 },
  buttonCount: { color: QuinckleColors.textTertiary, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  body: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.md, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: Spacing.md, borderRadius: Radius.md },
  rowOn: { backgroundColor: QuinckleColors.surfaceMutedHover },
  rowText: { flex: 1, color: QuinckleColors.textSecondary, fontSize: 15, fontWeight: '500' },
  rowTextOn: { color: QuinckleColors.textPrimary, fontWeight: '700' },
  rowCount: { color: QuinckleColors.textTertiary, fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  hint: { color: QuinckleColors.textTertiary, fontSize: 12, textAlign: 'center', marginTop: 8 },
});
