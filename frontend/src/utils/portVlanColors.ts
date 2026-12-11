import type { BridgeVlanEntry } from '../types';

/**
 * Port colors by VLAN (#590). Each VLAN ID has one color everywhere, so VLAN
 * 20 looks the same on every device; VLAN 1, the default nearly every port
 * has, is a plain grey so it doesn't drown out the rest.
 */
export function vlanColor(id: number): string {
  // A mid grey: it has to show on the light faceplate as well as the dark one.
  if (id === 1) return '#94a3b8';
  // The golden angle spreads neighbouring IDs (10, 20, 30) far apart on the
  // wheel; three lightness steps keep IDs whose hues land close apart.
  const hue = Math.round((id * 137.508) % 360);
  const light = [50, 63, 76][id % 3];
  return `hsl(${hue} 75% ${light}%)`;
}

export interface PortVlans {
  /** The VLAN untagged frames go into; null on a tagged-only trunk. */
  native: number | null;
  /** VLANs the port carries tagged, sorted. */
  tagged: number[];
}

const ids = (list: string[] | undefined): number[] =>
  [...new Set((list ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);

/**
 * What a bridge port carries, for its strip. Null when it isn't in a bridge,
 * or its bridge doesn't filter VLANs (then every VLAN passes as it comes, and
 * there's nothing port-specific to show).
 */
export function portVlans(info: BridgeVlanEntry | null | undefined, vlanFiltering: boolean | null): PortVlans | null {
  if (!info?.bridge || vlanFiltering === false) return null;
  const taggedOnly = info.config_json?.['frame-types'] === 'admit-only-vlan-tagged';
  const native = taggedOnly ? null : (info.pvid ?? 1);
  return { native, tagged: ids(info.tagged_vlan_ids).filter((n) => n !== native) };
}
