/**
 * Which area each table is in, filled whenever the floor loads. The order
 * screen reads it to load that area's menu set (a Rooftop table on Bar menu
 * gets Bar's dishes and prices) without every route carrying the area.
 * A table missing here (app opened straight into an order) still gets the
 * right menu: the server works out the area from the table id.
 */
const areaByTable = new Map<string, string | null>();

export function setTableAreas(tables: { id: string; areaId?: string | null }[]): void {
  areaByTable.clear();
  for (const t of tables) areaByTable.set(t.id, t.areaId ?? null);
}

/** undefined = not known yet; null = the table has no area. */
export function areaForTable(tableDbId: string | null | undefined): string | null | undefined {
  if (!tableDbId) return undefined;
  return areaByTable.has(tableDbId) ? areaByTable.get(tableDbId)! : undefined;
}
