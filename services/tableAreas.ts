/**
 * Areas on this floor, and which area this device is working in.
 *
 * Filled whenever the floor loads:
 * - which area each table is in: the order screen loads that area's menu set
 *   (a Rooftop table on Bar menu gets Bar's dishes and prices) without every
 *   route carrying the area. A table missing here (app opened straight into an
 *   order) still gets the right menu: the server works out the area from the
 *   table id.
 * - the venue's areas (name, colour, order), for the header's area picker.
 *
 * The device's area is the header pick (All areas / Rooftop / Dhaba …),
 * remembered on the device per venue. A takeaway started here belongs to it:
 * its takeaway menu, printers and bill numbers.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

export type FloorArea = { id: string; name: string; color: string | null; sortOrder: number };
/** 'all' = every area; 'none' = tables outside any area; else an area id. */
export type AreaPick = 'all' | 'none' | string;

const areaByTable = new Map<string, string | null>();
let areas: FloorArea[] = [];
let hasLooseTables = false;
let pick: AreaPick = 'all';
let pickVenue: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((cb) => cb());
const storeKey = (restaurantId: string) => `crew:area-pick:${restaurantId}`;

export function setTableAreas(tables: {
  id: string;
  areaId?: string | null;
  areaName?: string | null;
  areaColor?: string | null;
  areaSortOrder?: number | null;
}[]): void {
  areaByTable.clear();
  const byId = new Map<string, FloorArea>();
  let loose = false;
  for (const t of tables) {
    areaByTable.set(t.id, t.areaId ?? null);
    if (!t.areaId) { loose = true; continue; }
    if (!byId.has(t.areaId)) {
      byId.set(t.areaId, { id: t.areaId, name: t.areaName ?? 'Area', color: t.areaColor ?? null, sortOrder: t.areaSortOrder ?? 0 });
    }
  }
  areas = [...byId.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  hasLooseTables = loose;
  // A remembered area that no longer exists falls back to every area.
  if (pick !== 'all' && pick !== 'none' && !byId.has(pick)) pick = 'all';
  if (pick === 'none' && !loose) pick = 'all';
  emit();
}

/** undefined = not known yet; null = the table has no area. */
export function areaForTable(tableDbId: string | null | undefined): string | null | undefined {
  if (!tableDbId) return undefined;
  return areaByTable.has(tableDbId) ? areaByTable.get(tableDbId)! : undefined;
}

export function floorAreas(): { areas: FloorArea[]; hasLooseTables: boolean } {
  return { areas, hasLooseTables };
}

/** The picker shows only when there is more than one group of tables to choose from. */
export function areaPickerNeeded(): boolean {
  return areas.length >= 2 || (areas.length === 1 && hasLooseTables);
}

/** Load this device's remembered pick for a venue (call once the venue is known). */
export async function loadAreaPick(restaurantId: string): Promise<void> {
  if (pickVenue === restaurantId) return;
  pickVenue = restaurantId;
  try {
    const saved = await AsyncStorage.getItem(storeKey(restaurantId));
    pick = saved || 'all';
  } catch {
    pick = 'all';
  }
  emit();
}

export function setAreaPick(next: AreaPick): void {
  pick = next;
  emit();
  if (pickVenue) AsyncStorage.setItem(storeKey(pickVenue), next).catch(() => {});
}

export function getAreaPick(): AreaPick {
  return pick;
}

/** The area a takeaway started on this device belongs to; null = venue-wide or not one area. */
export function takeawayAreaForDevice(): string | null {
  return pick !== 'all' && pick !== 'none' ? pick : null;
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
let snap = { pick, areas, hasLooseTables };
const getSnap = () => {
  if (snap.pick !== pick || snap.areas !== areas || snap.hasLooseTables !== hasLooseTables) snap = { pick, areas, hasLooseTables };
  return snap;
};

/** Live view of the device's pick and the floor's areas. */
export function useAreaPick() {
  return useSyncExternalStore(subscribe, getSnap, getSnap);
}
