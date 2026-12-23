import { describe, expect, it } from 'vitest';
import { portProblem, suggestVlanName, vlanNameProblem } from './adoptVlanName';
import type { AdoptionHelper } from '../services/api';

describe('suggestVlanName (#702)', () => {
  const naming = { names: { 10: 'L3_VLAN10_Server' }, prefix: 'L3_VLAN' };
  it("uses the borrowed device's name for the VLAN, then its way of naming, then the default", () => {
    expect(suggestVlanName(naming, '10')).toBe('L3_VLAN10_Server');
    expect(suggestVlanName(naming, '20')).toBe('L3_VLAN20');
    expect(suggestVlanName({ names: {}, prefix: null }, '20')).toBe('bridge-vlan20');
    expect(suggestVlanName(undefined, '20')).toBe('bridge-vlan20');
    expect(suggestVlanName(naming, '')).toBe('');
  });
  it('falls back to the default for a name the server would refuse', () => {
    expect(suggestVlanName({ names: { 10: 'mgmt,"x"' }, prefix: null }, '10')).toBe('bridge-vlan10');
    expect(vlanNameProblem('')).not.toBeNull();
  });
});

describe('portProblem (#702)', () => {
  const port = (over: object = {}) => ({
    state: 'prepare', port: 'ether3', bridge: 'bridge', reason: 'why', blocker: null, taggedVlans: [10, 11], tempVlan: 4090, access: null, ...over,
  }) as NonNullable<AdoptionHelper['port']>;
  it('asks for a VLAN the port carries, and for permission', () => {
    expect(portProblem(port(), '', true)).toMatch(/management VLAN/);
    expect(portProblem(port(), '20', true)).toMatch(/carries 10, 11/);
    expect(portProblem(port(), '10', false)).toMatch(/Tick the box/);
    expect(portProblem(port(), '10', true)).toBeNull();
  });
  it('has nothing to say about a port that is ready, or unknown', () => {
    expect(portProblem(port({ state: 'ready' }), '', false)).toBeNull();
    expect(portProblem(null, '', false)).toBeNull();
    expect(portProblem(port({ state: 'blocked', blocker: 'no' }), '10', true)).toBe('no');
  });
});
