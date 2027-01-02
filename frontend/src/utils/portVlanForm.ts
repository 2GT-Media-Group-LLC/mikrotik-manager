import type { BridgeVlanEntry } from '../types';
import { portVlanMode, type PortVlanMode } from './portVlanMode';
import { formatVlanList, parseVlanList } from './vlanList';

/** A bridge port's VLAN role as the editors show it: a port's, or a bond's. */
export interface VlanRoleForm {
  vlan_mode: PortVlanMode;
  pvid: number;
  /** Comma-separated, ranges allowed. */
  tagged_vlans: string;
}

/** What PUT /ports/:name/vlan takes. */
export interface PortVlanData {
  pvid?: number;
  tagged_vlans?: number[];
  untagged_vlans?: number[];
  mode?: 'access' | 'trunk';
  replace_tagged?: boolean;
  tagged_only?: boolean;
  /** A timed change (#580): when the switch changes the port back, ISO. */
  revert_at?: string;
}

const taggedIds = (info: BridgeVlanEntry | null | undefined): number[] =>
  (info?.tagged_vlan_ids ?? []).map(Number).filter((n) => n > 0);

/** The form for a bridge port as it is now, so opening and saving changes nothing. */
export function vlanRoleFormFrom(info: BridgeVlanEntry | null | undefined): VlanRoleForm {
  return {
    // From frame admission first: leftover tagged rows made an access port read as a trunk.
    vlan_mode: portVlanMode(info),
    pvid: info?.pvid ?? 1,
    // Prefilled from the actual tagged membership so saving doesn't strip a trunk's VLANs.
    tagged_vlans: formatVlanList(taggedIds(info)),
  };
}

/**
 * What a new bond takes over from its members. Creating a bond moves it into
 * the bridge of the first member that's in one, with that member's port
 * settings (PVID, frame types), and onto every VLAN any member was on.
 */
export function inheritedVlanRole(members: (BridgeVlanEntry | null | undefined)[]): { bridge: string | null; form: VlanRoleForm } {
  const first = members.find((m) => m?.bridge) ?? null;
  const form = vlanRoleFormFrom(first);
  if (!first) return { bridge: null, form: { ...form, vlan_mode: 'none' } };
  const tagged = new Set<number>();
  for (const m of members) if (m?.bridge === first.bridge) taggedIds(m).forEach((n) => tagged.add(n));
  return {
    bridge: first.bridge,
    // "No change" by default: the bond keeps what it took over.
    form: { ...form, vlan_mode: 'none', tagged_vlans: formatVlanList([...tagged].sort((a, b) => a - b)) },
  };
}

const validVlanId = (n: number) => Number.isInteger(n) && n >= 1 && n <= 4094;

/** The request for a form, or null when the VLAN role is left alone. */
export function vlanRoleData(form: VlanRoleForm): PortVlanData | null {
  if (form.vlan_mode === 'none') return null;
  if (form.vlan_mode === 'access') {
    return { pvid: form.pvid, untagged_vlans: [form.pvid], tagged_vlans: [], mode: 'access' };
  }
  // To the server both are a trunk; one that takes tagged frames only has no
  // native VLAN. A hybrid port's native VLAN is untagged by definition, so it
  // isn't also sent as tagged.
  const taggedOnly = form.vlan_mode === 'trunk';
  const tagged = parseVlanList(form.tagged_vlans).filter((n) => taggedOnly || n !== form.pvid);
  // replace_tagged: the list is the port's whole tagged set, so an unticked
  // VLAN is removed rather than quietly left in place (#165).
  return {
    // A trunk's form doesn't show the PVID, so an emptied one isn't an error there.
    pvid: taggedOnly && !validVlanId(form.pvid) ? 1 : form.pvid,
    tagged_vlans: tagged, untagged_vlans: taggedOnly ? [] : [form.pvid],
    mode: 'trunk', replace_tagged: true, tagged_only: taggedOnly,
  };
}

/**
 * What's wrong with a form's VLAN ID, or null. The ID can be one the switch
 * doesn't have yet (#579: with MVRP a VLAN only appears once a port uses it),
 * so only the range is checked.
 */
export function vlanRoleError(form: VlanRoleForm): string | null {
  if (form.vlan_mode === 'none' || form.vlan_mode === 'trunk') return null;
  return validVlanId(form.pvid) ? null : 'Enter a VLAN ID from 1 to 4094.';
}

/** True when a form asks for something other than what it was opened with. */
export function vlanRoleChanged(before: VlanRoleForm, after: VlanRoleForm): boolean {
  if (after.vlan_mode === 'none') return false;
  return JSON.stringify(vlanRoleData(before)) !== JSON.stringify(vlanRoleData(after));
}
