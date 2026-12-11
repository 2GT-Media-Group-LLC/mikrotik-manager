import { describe, it, expect } from 'vitest';
import { vlanColor, portVlans } from './portVlanColors';
import type { BridgeVlanEntry } from '../types';

const entry = (e: Partial<BridgeVlanEntry>): BridgeVlanEntry => ({ device_id: 1, bridge: 'bridge', port: 'ether2', tagged: false, ...e } as BridgeVlanEntry);

describe('vlanColor (#590)', () => {
  it('is the same for a VLAN every time, and differs between common ones', () => {
    expect(vlanColor(20)).toBe(vlanColor(20));
    expect(new Set([10, 20, 30, 40, 50].map(vlanColor)).size).toBe(5);
    expect(vlanColor(1)).toBe('#94a3b8');
  });
});

describe('portVlans (#590)', () => {
  it('reads an access port', () => {
    expect(portVlans(entry({ pvid: 10 }), true)).toEqual({ native: 10, tagged: [] });
  });
  it('reads a trunk with a native VLAN, leaving the native out of the tagged list', () => {
    expect(portVlans(entry({ pvid: 1, tagged_vlan_ids: ['30', '10', '20', '1', '10'] }), true)).toEqual({ native: 1, tagged: [10, 20, 30] });
  });
  it('has no native VLAN on a tagged-only trunk', () => {
    expect(portVlans(entry({ pvid: 1, tagged_vlan_ids: ['10'], config_json: { 'frame-types': 'admit-only-vlan-tagged' } }), true))
      .toEqual({ native: null, tagged: [10] });
  });
  it('shows nothing outside a bridge or where the bridge does not filter VLANs', () => {
    expect(portVlans(null, true)).toBeNull();
    expect(portVlans(entry({ pvid: 10 }), false)).toBeNull();
  });
});
