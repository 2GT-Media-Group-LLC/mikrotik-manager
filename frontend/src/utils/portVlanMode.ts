import type { BridgeVlanEntry } from '../types';

export type PortVlanMode = 'access' | 'hybrid' | 'trunk' | 'none';

/**
 * Which mode the port editor opens a bridge port in. Frame admission says it
 * outright: accepting only untagged frames is access, only tagged is trunk.
 * Tagged membership alone called a port a trunk after it was set to access,
 * because the VLANs it had been tagged on were still listed. With admit-all,
 * membership decides: tagged anywhere is hybrid (tagged VLANs plus one
 * untagged, #735), a PVID other than 1 access.
 */
export function portVlanMode(info: BridgeVlanEntry | null | undefined): PortVlanMode {
  const frames = info?.config_json?.['frame-types'];
  if (frames === 'admit-only-untagged-and-priority-tagged') return 'access';
  if (frames === 'admit-only-vlan-tagged') return 'trunk';
  if (info?.tagged) return 'hybrid';
  return (info?.pvid ?? 1) > 1 ? 'access' : 'none';
}

export type PortKind = 'access' | 'hybrid' | 'trunk';

/** The letter a port's kind has on the faceplate (#735). */
export const PORT_KIND_LETTER: Record<PortKind, string> = { access: 'A', hybrid: 'H', trunk: 'T' };

/**
 * A port's kind for the faceplate and Port Info (#735), or null when it has
 * none: it isn't in a bridge, or the bridge doesn't filter VLANs. A port left
 * as RouterOS adds it (PVID 1, nothing tagged) is an access port in VLAN 1.
 */
export function portKind(info: BridgeVlanEntry | null | undefined, vlanFiltering: boolean | null): PortKind | null {
  if (!info?.bridge || vlanFiltering === false) return null;
  const mode = portVlanMode(info);
  return mode === 'none' ? 'access' : mode;
}
