import { describe, it, expect } from 'vitest';
import { fallbackFrom, fallbackValue, fallbackError, defaultFallback } from './dot1xFallback';

const filtering = { pvid: 20, vlan_filtering: true };
const plain = { pvid: 1, vlan_filtering: false };

describe('802.1X fallback VLANs (#656)', () => {
  it('starts a new port at its PVID, or none where it has no usable one', () => {
    expect(defaultFallback(filtering)).toEqual({ mode: 'pvid', vlan: '' });
    expect(defaultFallback(plain)).toEqual({ mode: 'none', vlan: '' });
    expect(defaultFallback(undefined)).toEqual({ mode: 'none', vlan: '' });
  });

  it('reads an existing VLAN equal to the PVID as the PVID, and leaves the rest as they are', () => {
    expect(fallbackFrom('20', filtering)).toEqual({ mode: 'pvid', vlan: '' });
    expect(fallbackFrom('99', filtering)).toEqual({ mode: 'vlan', vlan: '99' });
    expect(fallbackFrom('', filtering)).toEqual({ mode: 'none', vlan: '' });
    expect(fallbackFrom(undefined, filtering)).toEqual({ mode: 'none', vlan: '' });
    expect(fallbackFrom('1', plain)).toEqual({ mode: 'vlan', vlan: '1' });
  });

  it('sends the PVID as its number', () => {
    expect(fallbackValue({ mode: 'pvid', vlan: '' }, filtering)).toBe(20);
    expect(fallbackValue({ mode: 'vlan', vlan: '30' }, filtering)).toBe(30);
    expect(fallbackValue({ mode: 'none', vlan: '30' }, filtering)).toBeNull();
  });

  it('refuses a PVID the port can’t use, and a bad VLAN', () => {
    expect(fallbackError({ mode: 'pvid', vlan: '' }, filtering)).toBeNull();
    expect(fallbackError({ mode: 'pvid', vlan: '' }, plain)).toMatch(/doesn’t filter VLANs/);
    expect(fallbackError({ mode: 'pvid', vlan: '' }, undefined)).toMatch(/isn’t in a bridge/);
    expect(fallbackError({ mode: 'vlan', vlan: '' }, filtering)).toBe('Enter a VLAN ID');
    expect(fallbackError({ mode: 'vlan', vlan: '4095' }, filtering)).toBe('1 to 4094');
    expect(fallbackError({ mode: 'none', vlan: '' }, plain)).toBeNull();
  });
});
