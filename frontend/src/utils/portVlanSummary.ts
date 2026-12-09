import type { BridgeVlanEntry } from '../types';
import { portVlanMode } from './portVlanMode';
import { formatVlanList } from './vlanList';

/** One line of the Port Info card's VLAN section. */
export interface VlanInfoRow { label: string; value: string; title?: string }

const ids = (list: string[] | undefined): number[] =>
  (list ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0);

/** A name that only repeats the number ("VLAN 10", "vlan10") says nothing more. */
const usefulName = (id: number, name: string | undefined): string | undefined =>
  name && name.trim().toLowerCase().replace(/^vlan[\s_-]*0*/, '') !== String(id) ? name : undefined;

/** "10 Cameras", or just "10" when the VLAN has no name worth showing. */
const named = (id: number, names: Map<number, string>): string => {
  const name = usefulName(id, names.get(id));
  return name ? `${id} ${name}` : String(id);
};

/** A list of VLANs: names only while it's short, the full names in the tooltip. */
function vlanList(list: number[], names: Map<number, string>): { value: string; title?: string } {
  const sorted = [...new Set(list)].sort((a, b) => a - b);
  const withNames = sorted.filter((n) => usefulName(n, names.get(n))).map((n) => named(n, names));
  if (sorted.length <= 3) return { value: sorted.map((n) => named(n, names)).join(', ') };
  return { value: formatVlanList(sorted).replace(/,/g, ', '), title: withNames.length ? withNames.join(', ') : undefined };
}

/**
 * The VLAN section of the Port Info card (#582): which VLAN untagged traffic
 * goes into, and which VLANs the port carries tagged. Null when the port isn't
 * in a bridge, where there's nothing to show.
 */
export function portVlanSummary(
  info: BridgeVlanEntry | null | undefined,
  vlanFiltering: boolean | null,
  names: Map<number, string> = new Map(),
): { rows: VlanInfoRow[]; note?: string } | null {
  if (!info?.bridge) return null;
  const rows: VlanInfoRow[] = [{ label: 'Bridge', value: info.bridge }];
  if (vlanFiltering === false) {
    return { rows, note: `VLAN filtering is off on ${info.bridge}, so the port passes every VLAN as it comes.` };
  }

  const pvid = info.pvid ?? 1;
  const tagged = ids(info.tagged_vlan_ids);
  const taggedOnly = info.config_json?.['frame-types'] === 'admit-only-vlan-tagged';
  const mode = portVlanMode(info);
  rows.push({
    label: 'Mode',
    value: mode === 'access' ? 'Access' : mode === 'trunk' ? (taggedOnly ? 'Trunk, tagged only' : 'Trunk') : 'Untagged',
  });
  // A tagged-only trunk drops untagged frames, so its PVID carries nothing.
  if (!taggedOnly) rows.push({ label: mode === 'trunk' ? 'Native VLAN' : 'VLAN (PVID)', value: named(pvid, names) });
  // Untagged egress on VLANs other than the PVID is unusual, so it's worth seeing.
  const otherUntagged = ids(info.untagged_vlan_ids).filter((n) => n !== pvid);
  if (otherUntagged.length) rows.push({ label: 'Also untagged', ...vlanList(otherUntagged, names) });
  if (tagged.length) rows.push({ label: 'Tagged', ...vlanList(tagged, names) });
  return { rows };
}
