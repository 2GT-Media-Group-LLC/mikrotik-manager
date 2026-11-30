/**
 * Matching for searchable device lists (#304). Every word typed must appear in
 * the device's name, address, site, model, identity, type, or supplied search
 * terms, in any order.
 */
export interface PickerDevice {
  id: number;
  name: string;
  ip_address?: string | null;
  site_id?: number | null;
  /** Filled in by the picker from site_id where the row doesn't carry it. */
  site_name?: string | null;
  model?: string | null;
  ros_identity?: string | null;
  status?: string | null;
  device_type?: string | null;
  search_terms?: readonly (string | null | undefined)[];
}

export function pickerHaystack(d: PickerDevice): string {
  return [d.name, d.ip_address, d.site_name, d.model, d.ros_identity, d.device_type, ...(d.search_terms ?? [])]
    .filter(Boolean).join(' ').toLowerCase();
}

/** Match every search word against the device's searchable fields. */
export function matchesDeviceQuery(d: PickerDevice, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = pickerHaystack(d);
  return words.every((word) => hay.includes(word));
}

/**
 * The devices matching `text`, best first: name starts with what was typed,
 * then name contains it, then a match anywhere else; ties keep the caller's
 * order (usually by name).
 */
export function filterDevices<T extends PickerDevice>(devices: T[], text: string): T[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return devices;
  const first = words[0];
  const scored: { d: T; rank: number; i: number }[] = [];
  devices.forEach((d, i) => {
    if (!matchesDeviceQuery(d, text)) return;
    const name = d.name.toLowerCase();
    const rank = name.startsWith(first) ? 0 : name.includes(first) ? 1 : 2;
    scored.push({ d, rank, i });
  });
  return scored.sort((a, b) => a.rank - b.rank || a.i - b.i).map((s) => s.d);
}

/** How many rows the open list renders; past this, typing narrows it. */
export const PICKER_RENDER_LIMIT = 200;
