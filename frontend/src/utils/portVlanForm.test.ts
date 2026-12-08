import { describe, it, expect } from 'vitest';
import { inheritedVlanRole, vlanRoleChanged, vlanRoleData, vlanRoleError, vlanRoleFormFrom } from './portVlanForm';
import { bondColors, bondMembers, BOND_COLORS } from './bondColors';
import type { BridgeVlanEntry } from '../types';

const bp = (over: Partial<BridgeVlanEntry>): BridgeVlanEntry => ({ device_id: 7, bridge: 'bridge', port: 'sfp28-11', tagged: false, ...over });

describe('vlanRoleFormFrom', () => {
  it('opens a trunk with its tagged VLANs and native VLAN', () => {
    const f = vlanRoleFormFrom(bp({ pvid: 10, tagged: true, tagged_vlan_ids: ['20', '30', '31', '32'] }));
    expect(f).toEqual({ vlan_mode: 'trunk', pvid: 10, tagged_vlans: '20,30-32', tagged_only: false });
  });
  it('opens a port in no bridge as no change', () => {
    expect(vlanRoleFormFrom(null)).toEqual({ vlan_mode: 'none', pvid: 1, tagged_vlans: '', tagged_only: false });
  });
});

describe('vlanRoleData', () => {
  it('sends nothing for no change', () => {
    expect(vlanRoleData({ vlan_mode: 'none', pvid: 5, tagged_vlans: '7', tagged_only: false })).toBeNull();
  });
  it('an access port leaves every VLAN but its own', () => {
    expect(vlanRoleData({ vlan_mode: 'access', pvid: 20, tagged_vlans: '30', tagged_only: false }))
      .toEqual({ pvid: 20, untagged_vlans: [20], tagged_vlans: [], mode: 'access' });
  });
  it('a trunk never tags its native VLAN, unless it is tagged-only', () => {
    expect(vlanRoleData({ vlan_mode: 'trunk', pvid: 10, tagged_vlans: '10-12', tagged_only: false }))
      .toEqual({ pvid: 10, tagged_vlans: [11, 12], untagged_vlans: [10], mode: 'trunk', replace_tagged: true, tagged_only: false });
    expect(vlanRoleData({ vlan_mode: 'trunk', pvid: 10, tagged_vlans: '10-12', tagged_only: true })?.tagged_vlans).toEqual([10, 11, 12]);
  });
});

describe('vlanRoleChanged', () => {
  const before = vlanRoleFormFrom(bp({ pvid: 1, tagged: true, tagged_vlan_ids: ['20'] }));
  it('is false when the form is as opened', () => {
    expect(vlanRoleChanged(before, { ...before })).toBe(false);
    // The same VLANs typed differently are the same request.
    expect(vlanRoleChanged(before, { ...before, tagged_vlans: ' 20 ' })).toBe(false);
  });
  it('is true when a VLAN is added', () => {
    expect(vlanRoleChanged(before, { ...before, tagged_vlans: '20,30' })).toBe(true);
  });
});

describe('inheritedVlanRole', () => {
  it('takes the first bridged member and every member VLAN in that bridge, as the server does', () => {
    const r = inheritedVlanRole([
      null,
      bp({ port: 'sfp28-11', pvid: 99, tagged: true, tagged_vlan_ids: ['20', '30'] }),
      bp({ port: 'sfp28-12', pvid: 1, tagged: true, tagged_vlan_ids: ['30', '40'] }),
    ]);
    expect(r.bridge).toBe('bridge');
    expect(r.form).toEqual({ vlan_mode: 'none', pvid: 99, tagged_vlans: '20,30,40', tagged_only: false });
  });
  it('says so when no member is bridged', () => {
    expect(inheritedVlanRole([null, undefined]).bridge).toBeNull();
  });
});

describe('bond colours', () => {
  const ports = [
    { name: 'sfp28-11', type: 'ether' },
    { name: 'Core-to-ToR', type: 'bond', config_json: { slaves: 'sfp28-11,sfp28-12' } },
    { name: 'bond-a', type: 'bond', config_json: { slaves: 'ether1, ether2' } },
  ];
  it('maps each member to its bond', () => {
    expect([...bondMembers(ports)]).toEqual([['sfp28-11', 'Core-to-ToR'], ['sfp28-12', 'Core-to-ToR'], ['ether1', 'bond-a'], ['ether2', 'bond-a']]);
  });
  it('gives each bond its own colour, in name order', () => {
    const c = bondColors(ports);
    expect(c.get('bond-a')).toBe(BOND_COLORS[0]);
    expect(c.get('Core-to-ToR')).toBe(BOND_COLORS[1]);
  });
});

describe('vlanRoleError (#579)', () => {
  const form = { vlan_mode: 'access' as const, pvid: 30, tagged_vlans: '', tagged_only: false };

  it('takes any VLAN ID from 1 to 4094, known to the switch or not', () => {
    expect(vlanRoleError(form)).toBeNull();
    expect(vlanRoleError({ ...form, pvid: 4094 })).toBeNull();
    expect(vlanRoleData({ ...form, pvid: 3001 })).toEqual({ pvid: 3001, untagged_vlans: [3001], tagged_vlans: [], mode: 'access' });
  });

  it('refuses an empty or out-of-range ID, and ignores the form when the role is left alone', () => {
    expect(vlanRoleError({ ...form, pvid: NaN })).toMatch(/1 to 4094/);
    expect(vlanRoleError({ ...form, pvid: 0 })).toMatch(/1 to 4094/);
    expect(vlanRoleError({ ...form, vlan_mode: 'trunk', pvid: 4095 })).toMatch(/1 to 4094/);
    expect(vlanRoleError({ ...form, vlan_mode: 'none', pvid: NaN })).toBeNull();
  });
});
