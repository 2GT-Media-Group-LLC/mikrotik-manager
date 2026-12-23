import type { AdoptionHelper } from '../services/api';

/** The name adoption gives a management VLAN interface when none is chosen. */
export const defaultVlanName = (vlanId: string): string => `bridge-vlan${vlanId}`;

/**
 * The management VLAN interface name to suggest (#702): the borrowed device's
 * own name for that VLAN, else a name built the way its others are, else the
 * default.
 */
export function suggestVlanName(naming: AdoptionHelper['naming'] | undefined, vlanId: string): string {
  if (!vlanId) return '';
  const own = naming?.names[Number(vlanId)];
  const name = own ?? (naming?.prefix ? `${naming.prefix}${Number(vlanId)}` : null);
  return name && !vlanNameProblem(name) ? name : defaultVlanName(vlanId);
}

/** As the server's vlanNameProblem (utils/adoption.ts). */
export function vlanNameProblem(name: string): string | null {
  return /^[A-Za-z0-9_](?:[A-Za-z0-9_ .:@+()/-]{0,61}[A-Za-z0-9_)])?$/.test(name) ? null
    : 'Letters, digits, spaces and _ . : @ + - / ( ), up to 63 characters.';
}

/**
 * Why adoption can't go ahead through this port as the form is filled in, or
 * null. As the server's portRefusal, so nothing is refused after Adopt.
 */
export function portProblem(port: AdoptionHelper['port'], vlanId: string, allowed: boolean): string | null {
  if (!port || port.state === 'ready') return null;
  if (port.state === 'blocked') return port.blocker;
  if (!vlanId) return 'Enter a management VLAN below: once the port is put back, only tagged VLANs reach the new device.';
  if (!port.taggedVlans.includes(Number(vlanId))) {
    return `${port.port} doesn't carry VLAN ${vlanId} tagged, so the new device couldn't be managed on it.`
      + (port.taggedVlans.length ? ` It carries ${port.taggedVlans.join(', ')}.` : '');
  }
  return allowed ? null : 'Tick the box to allow it.';
}
