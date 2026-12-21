import { describe, it, expect } from 'vitest';
import { vlanColor, portVlans, portHorizon, toHex, vlanColorMap } from './portVlanColors';
import type { BridgeVlanEntry } from '../types';

const entry = (e: Partial<BridgeVlanEntry>): BridgeVlanEntry => ({ device_id: 1, bridge: 'bridge', port: 'ether2', tagged: false, ...e } as BridgeVlanEntry);

describe('vlanColor (#590)', () => {
  it('is the same for a VLAN every time, and differs between common ones', () => {
    expect(vlanColor(20)).toBe(vlanColor(20));
    expect(new Set([10, 20, 30, 40, 50].map((id) => vlanColor(id))).size).toBe(5);
    expect(vlanColor(1)).toBe('#94a3b8');
  });
  it('takes a color picked for the VLAN instead', () => {
    const picked = vlanColorMap({ '20': '#ff0000', x: '#00ff00' });
    expect(vlanColor(20, picked)).toBe('#ff0000');
    expect(vlanColor(30, picked)).toBe(vlanColor(30));
    expect(picked.size).toBe(1);
  });
  it('gives any color as #rrggbb for the color input', () => {
    expect(toHex('#AABBCC')).toBe('#aabbcc');
    expect(toHex('hsl(0 100% 50%)')).toBe('#ff0000');
    expect(toHex('hsl(120 100% 25%)')).toBe('#008000');
    expect(toHex('hsl(240 75% 50%)')).toBe('#2020df');
    expect(toHex(vlanColor(20))).toMatch(/^#[0-9a-f]{6}$/);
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
    // 802.1X's VLAN rides along (#656); without one there's no dot1x key.
    expect(portVlans(entry({ pvid: 10, dot1x_vlan_id: 30, dot1x_vlan_source: 'radius' }), true))
      .toEqual({ native: 10, tagged: [], dot1x: { vlan: 30, source: 'radius' } });
    expect(portVlans(entry({ pvid: 10, dot1x_vlan_id: null }), true)).toEqual({ native: 10, tagged: [] });
  });
});

describe('portHorizon (#643)', () => {
  it('reads the bridge port horizon, or null for none', () => {
    expect(portHorizon(entry({ config_json: { horizon: '1' } }))).toBe(1);
    expect(portHorizon(entry({ config_json: { horizon: 'none' } }))).toBeNull();
    expect(portHorizon(entry({ config_json: null }))).toBeNull();
    expect(portHorizon(null)).toBeNull();
  });
});
