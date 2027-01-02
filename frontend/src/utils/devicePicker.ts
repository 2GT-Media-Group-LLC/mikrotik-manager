import { filterRows, matchesWords } from './searchPicker';

export { PICKER_RENDER_LIMIT } from './searchPicker';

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
  return matchesWords(pickerHaystack(d), text);
}

/** The devices matching `text`, best first (see filterRows); ties keep the caller's order (usually by name). */
export function filterDevices<T extends PickerDevice>(devices: T[], text: string): T[] {
  return filterRows(devices, text, (d) => d.name, pickerHaystack);
}
