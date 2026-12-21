// 802.1X fallback VLANs (#656): the guest, reject and server-down VLANs an
// authenticator puts a port in when RADIUS doesn't place the device.

/**
 * A fallback VLAN: none (the port stays closed to the device), the
 * port's PVID (where the device would be without 802.1X), or another VLAN.
 * "The port's PVID" is sent as the number; a fallback equal to the PVID is
 * read back as following it, and moves with it when the PVID is changed here.
 */
export type FallbackMode = 'none' | 'pvid' | 'vlan';
export interface Fallback { mode: FallbackMode; vlan: string }
export type FallbackKey = 'guest' | 'reject' | 'fail';
/** A port's PVID and whether its bridge filters VLANs, as GET /dot1x gives it; undefined outside a bridge. */
export type PortPvid = { pvid: number; vlan_filtering: boolean } | undefined;

function vlanError(v: string): string | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 4094 ? null : '1 to 4094';
}

/** A port's PVID when fallback VLANs can use it: a port of a VLAN-filtering bridge. */
export const usablePvid = (p: PortPvid): number | null => (p?.vlan_filtering ? p.pvid : null);

/** An existing fallback VLAN as the form shows it. */
export function fallbackFrom(value: string | undefined, port: PortPvid): Fallback {
  if (!value) return { mode: 'none', vlan: '' };
  return Number(value) === usablePvid(port) ? { mode: 'pvid', vlan: '' } : { mode: 'vlan', vlan: value };
}

/** What a new authenticator starts with: the port's PVID where it has a usable one. */
export const defaultFallback = (port: PortPvid): Fallback => ({ mode: usablePvid(port) != null ? 'pvid' : 'none', vlan: '' });

/** The VLAN a fallback sends, null for none. */
export function fallbackValue(f: Fallback, port: PortPvid): number | null {
  if (f.mode === 'none') return null;
  if (f.mode === 'pvid') return usablePvid(port);
  return f.vlan.trim() ? Number(f.vlan) : null;
}

/** Why a fallback can't be saved, or null. */
export function fallbackError(f: Fallback, port: PortPvid): string | null {
  if (f.mode === 'pvid' && usablePvid(port) == null) {
    return !port ? 'This port isn’t in a bridge, so it has no PVID' : 'Its bridge doesn’t filter VLANs, so fallback VLANs don’t work';
  }
  if (f.mode === 'vlan') return f.vlan.trim() ? vlanError(f.vlan) : 'Enter a VLAN ID';
  return null;
}

/**
 * Picked ports a bulk add (#670) can't give "the port's PVID": those outside a
 * VLAN-filtering bridge, when any fallback uses the PVID. Empty otherwise.
 */
export function portsWithoutPvid(ports: string[], fallbacks: Fallback[], pvidOf: (port: string) => PortPvid): string[] {
  if (!fallbacks.some((f) => f.mode === 'pvid')) return [];
  return ports.filter((p) => usablePvid(pvidOf(p)) == null);
}
