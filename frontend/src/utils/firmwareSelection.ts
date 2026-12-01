import type { FirmwareDeviceRow } from '../services/api';
import { matchesDeviceQuery } from './devicePicker';

type FirmwareFilterDevice = Pick<FirmwareDeviceRow,
  'id' | 'name' | 'model' | 'ros_version' | 'latest_ros_version' | 'mirror_version'
  | 'firmware_version' | 'upgrade_firmware_version'>
  & Partial<Pick<FirmwareDeviceRow, 'site_id' | 'ip_address' | 'ros_identity' | 'device_type'>>
  & { tags?: { name: string }[] };

export const MAX_FIRMWARE_WAVE = 9;

export function filterFirmwareDevices<T extends FirmwareFilterDevice>(
  devices: T[], showCurrent: boolean, isCurrent: (device: T) => boolean, search: string,
  siteNames: ReadonlyMap<number, string> = new Map(),
): T[] {
  return devices.filter(d => (showCurrent || !isCurrent(d)) && matchesDeviceQuery({
    id: d.id,
    name: d.name,
    ip_address: d.ip_address,
    site_name: d.site_id == null ? null : siteNames.get(d.site_id),
    model: d.model,
    ros_identity: d.ros_identity,
    device_type: d.device_type,
    search_terms: [
      d.ros_version, d.latest_ros_version, d.mirror_version, d.firmware_version,
      d.upgrade_firmware_version, ...(d.tags ?? []).map(t => t.name),
    ],
  }, search));
}

export function visibleUpdatableDevices<T extends { id: number }>(visible: T[], updatable: readonly { id: number }[]): T[] {
  const updatableIds = new Set(updatable.map((d) => d.id));
  return visible.filter((d) => updatableIds.has(d.id));
}

export function defaultFirmwareWaves(ids: readonly number[]): Map<number, number> {
  return new Map(ids.map((id, i) => [id, i === 0 ? 1 : 2]));
}

export function setFirmwareSiteSelection(
  selected: ReadonlyMap<number, number>, ids: readonly number[], checked: boolean,
): Map<number, number> {
  const next = new Map(selected);
  if (checked) {
    const wave = selected.size ? Math.min(MAX_FIRMWARE_WAVE, Math.max(...selected.values()) + 1) : 1;
    for (const id of ids) if (!next.has(id)) next.set(id, wave);
  } else {
    for (const id of ids) next.delete(id);
  }
  return next;
}

export function addFirmwareTagSelection<T extends { id: number; tags?: readonly { id: number }[] | null }>(
  selected: ReadonlyMap<number, number>, devices: readonly T[], tagId: number,
): Map<number, number> {
  const next = new Map(selected);
  const wave = selected.size ? Math.min(MAX_FIRMWARE_WAVE, Math.max(...selected.values()) + 1) : 1;
  for (const device of devices) {
    if (!next.has(device.id) && device.tags?.some(tag => tag.id === tagId)) next.set(device.id, wave);
  }
  return next;
}
