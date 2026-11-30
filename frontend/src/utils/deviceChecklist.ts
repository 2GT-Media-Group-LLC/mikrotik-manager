/**
 * Search for the device checklist (DevicePicker, #218). Kept apart from the
 * picker so the page around it can apply the same search: "All" and the tag
 * buttons on Bulk Commands select only the devices the search shows, never
 * ones it hides.
 */
export interface ChecklistDevice {
  id: number;
  name: string;
  ip_address?: string | null;
  model?: string | null;
  tags?: { name: string }[] | null;
}

/** True when the device matches the typed search (empty search matches all). */
export function checklistMatches(d: ChecklistDevice, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return [d.name, d.ip_address, d.model, ...(d.tags ?? []).map((t) => t.name)]
    .some((v) => v && String(v).toLowerCase().includes(q));
}

/** The devices the search shows. */
export function checklistShown<T extends ChecklistDevice>(devices: T[], search: string): T[] {
  return devices.filter((d) => checklistMatches(d, search));
}

/** How many selected devices the search is hiding. */
export function hiddenSelectedCount(devices: ChecklistDevice[], selected: number[], search: string): number {
  if (!search.trim()) return 0;
  const chosen = new Set(selected);
  return devices.filter((d) => chosen.has(d.id) && !checklistMatches(d, search)).length;
}
