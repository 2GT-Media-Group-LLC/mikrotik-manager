import { describe, it, expect } from 'vitest';
import { portKind, portVlanMode } from './portVlanMode';
import type { BridgeVlanEntry } from '../types';

const port = (over: Partial<BridgeVlanEntry>): BridgeVlanEntry => ({ device_id: 8, bridge: 'bridge', port: 'sfp-sfpplus1', tagged: false, ...over });

describe('portVlanMode', () => {
  it('reads access from frame admission, even with tagged VLANs left over', () => {
    // TEST's sfp-sfpplus1 after the old access save: still tagged on five VLANs.
    expect(portVlanMode(port({ pvid: 1, tagged: true, config_json: { 'frame-types': 'admit-only-untagged-and-priority-tagged' } }))).toBe('access');
  });
  it('reads trunk from frame admission', () => {
    expect(portVlanMode(port({ pvid: 1, tagged: false, config_json: { 'frame-types': 'admit-only-vlan-tagged' } }))).toBe('trunk');
  });
  it('falls back to membership when every frame is admitted', () => {
    expect(portVlanMode(port({ tagged: true, config_json: { 'frame-types': 'admit-all' } }))).toBe('hybrid');
    expect(portVlanMode(port({ pvid: 20, config_json: { 'frame-types': 'admit-all' } }))).toBe('access');
    expect(portVlanMode(port({ pvid: 1 }))).toBe('none');
    expect(portVlanMode(null)).toBe('none');
  });
});

describe('portKind (#735)', () => {
  const only = (t: string) => ({ config_json: { 'frame-types': t } });
  it('tells access, hybrid and trunk apart', () => {
    expect(portKind(port({ pvid: 20 }), true)).toBe('access');
    expect(portKind(port({ pvid: 1, tagged: true }), true)).toBe('hybrid');
    expect(portKind(port({ pvid: 1, tagged: true, ...only('admit-only-vlan-tagged') }), true)).toBe('trunk');
    expect(portKind(port({ pvid: 1, tagged: true, ...only('admit-only-untagged-and-priority-tagged') }), true)).toBe('access');
  });
  it('calls a port left as RouterOS adds it an access port in VLAN 1', () => {
    expect(portKind(port({ pvid: 1 }), true)).toBe('access');
  });
  it('has none outside a bridge, or where VLANs are not filtered', () => {
    expect(portKind(null, true)).toBeNull();
    expect(portKind(port({ bridge: '' }), true)).toBeNull();
    expect(portKind(port({ pvid: 20 }), false)).toBeNull();
  });
});
