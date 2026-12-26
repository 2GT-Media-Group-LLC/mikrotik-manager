import type { Device } from '../types';
import { usesApiTls } from './apiTls';
import { parsePort } from './parsePort';

export const MOVE_NEEDS_PASSWORD =
  "Enter the device's API password to change its address or ports, or to turn API-SSL off. The saved one is only sent where it was saved for.";

/**
 * Whether an edit would send the saved password somewhere new: another
 * address, port or route, or the same one without API-SSL. The server asks
 * anyone but a fleet admin for the password then (PUT /devices/:id).
 */
export function deviceMoves(
  device: Pick<Device, 'ip_address' | 'api_port' | 'ssh_port' | 'api_tls' | 'jump_host_id'>,
  form: { address: string; apiPort: string; sshPort: string; apiSsl: boolean; jumpHostId: number | null },
): boolean {
  if (form.address !== '' && form.address !== device.ip_address) return true;
  if (form.jumpHostId !== (device.jump_host_id ?? null)) return true;
  // Port 0 waits to be detected; left empty, it stays so.
  if (!(device.api_port === 0 && !form.apiPort.trim()) && parsePort(form.apiPort, 8728) !== device.api_port) return true;
  if (parsePort(form.sshPort, 22) !== (device.ssh_port ?? 22)) return true;
  return usesApiTls(device) && !form.apiSsl;
}
