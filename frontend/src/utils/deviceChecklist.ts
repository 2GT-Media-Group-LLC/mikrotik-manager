import { matchesDeviceQuery, type PickerDevice } from './devicePicker';

/**
 * Search for the device checklist (DevicePicker, #218). Kept apart from the
 * picker so the page around it can apply the same search: "All" and the tag
 * buttons on Bulk Commands select only the devices the search shows, never
 * ones it hides.
 */
export interface ChecklistDevice extends PickerDevice {
  tags?: { name: string }[] | null;
}

/** True when the device matches the typed search (empty search matches all). */
export function checklistMatches(d: ChecklistDevice, search: string, siteNames?: ReadonlyMap<number, string>): boolean {
  return matchesDeviceQuery({
    ...d,
    site_name: d.site_id == null ? null : siteNames?.get(d.site_id),
    search_terms: d.tags?.map((t) => t.name),
  }, search);
}

/** The devices the search shows. */
export function checklistShown<T extends ChecklistDevice>(devices: T[], search: string, siteNames?: ReadonlyMap<number, string>): T[] {
  return devices.filter((d) => checklistMatches(d, search, siteNames));
}

/** How many selected devices the search is hiding. */
export function hiddenSelectedCount(devices: ChecklistDevice[], selected: number[], search: string, siteNames?: ReadonlyMap<number, string>): number {
  if (!search.trim()) return 0;
  const chosen = new Set(selected);
  return devices.filter((d) => chosen.has(d.id) && !checklistMatches(d, search, siteNames)).length;
}
