import type { ClientDetail } from '../services/api';
import type { Device } from '../types';

/**
 * The device a client's bandwidth limit belongs on: the router it goes up
 * through, or failing that a router in its site. A queue on the access point
 * or switch it is connected to (where Limit this client used to put it)
 * usually limits nothing: traffic a bridge forwards, or a switch chip
 * offloads, never reaches its queues.
 */
export function limitDeviceFor(
  client: Pick<ClientDetail, 'device_id' | 'device_type' | 'path'>,
  devices: Pick<Device, 'id' | 'device_type' | 'site_id' | 'status'>[],
): number | null {
  if (client.device_type === 'router' && client.device_id) return client.device_id;
  const hop = (client.path ?? []).find((h) => h.managed && !h.other_site && h.device_type === 'router' && h.device_id != null);
  if (hop?.device_id != null) return hop.device_id;
  const site = devices.find((d) => d.id === client.device_id)?.site_id ?? null;
  return devices.find((d) => d.device_type === 'router' && d.site_id === site && d.status === 'online')?.id ?? null;
}
