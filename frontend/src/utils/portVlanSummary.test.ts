import { describe, expect, it } from 'vitest';
import type { BridgeVlanEntry } from '../types';
import { portVlanSummary } from './portVlanSummary';

const bp = (o: Partial<BridgeVlanEntry>): BridgeVlanEntry => ({ device_id: 1, bridge: 'bridge1', port: 'ether2', tagged: false, ...o });
const names = new Map([[10, 'Cameras'], [20, 'Staff'], [30, 'Guests']]);
const value = (s: ReturnType<typeof portVlanSummary>, label: string) => s?.rows.find((r) => r.label === label);

describe('portVlanSummary', () => {
  it('shows nothing for a port outside a bridge', () => {
    expect(portVlanSummary(null, true)).toBeNull();
    expect(portVlanSummary(bp({ bridge: '' }), true)).toBeNull();
  });

  it('shows an access port with its VLAN name', () => {
    const s = portVlanSummary(bp({ pvid: 10, untagged_vlan_ids: ['10'], config_json: { 'frame-types': 'admit-only-untagged-and-priority-tagged' } }), true, names);
    expect(value(s, 'Mode')?.value).toBe('Access');
    expect(value(s, 'VLAN (PVID)')?.value).toBe('10 Cameras');
    expect(value(s, 'Tagged')).toBeUndefined();
  });

  it('shows a trunk with its native VLAN and tagged VLANs', () => {
    const s = portVlanSummary(bp({ pvid: 1, tagged: true, tagged_vlan_ids: ['20', '30'], untagged_vlan_ids: ['1'] }), true, names);
    expect(value(s, 'Mode')?.value).toBe('Trunk');
    expect(value(s, 'Native VLAN')?.value).toBe('1');
    expect(value(s, 'Tagged')?.value).toBe('20 Staff, 30 Guests');
  });

  it('leaves the native VLAN out of a tagged-only trunk', () => {
    const s = portVlanSummary(bp({ pvid: 1, tagged: true, tagged_vlan_ids: ['20'], config_json: { 'frame-types': 'admit-only-vlan-tagged' } }), true);
    expect(value(s, 'Mode')?.value).toBe('Trunk, tagged only');
    expect(value(s, 'Native VLAN')).toBeUndefined();
  });

  it('shortens a long tagged list to ranges, with the names in the tooltip', () => {
    const s = portVlanSummary(bp({ tagged: true, tagged_vlan_ids: ['10', '11', '12', '13', '20'] }), true, names);
    expect(value(s, 'Tagged')).toEqual({ label: 'Tagged', value: '10-13, 20', title: '10 Cameras, 20 Staff' });
  });

  it('drops a name that only repeats the number', () => {
    const s = portVlanSummary(bp({ pvid: 1, tagged: true, tagged_vlan_ids: ['20', '40'] }), true, new Map([[1, 'VLAN 1'], [20, 'vlan20'], [40, 'VLAN-40 cams']]));
    expect(value(s, 'Native VLAN')?.value).toBe('1');
    expect(value(s, 'Tagged')?.value).toBe('20, 40 VLAN-40 cams');
  });

  it('flags untagged VLANs other than the PVID', () => {
    const s = portVlanSummary(bp({ pvid: 10, untagged_vlan_ids: ['10', '30'] }), true, names);
    expect(value(s, 'Also untagged')?.value).toBe('30 Guests');
  });

  it('says VLANs do nothing when the bridge has filtering off', () => {
    const s = portVlanSummary(bp({ pvid: 10 }), false);
    expect(s?.rows).toEqual([{ label: 'Bridge', value: 'bridge1' }]);
    expect(s?.note).toMatch(/filtering is off/);
  });
});
