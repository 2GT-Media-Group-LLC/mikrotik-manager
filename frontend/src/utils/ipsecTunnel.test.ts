import { describe, expect, it } from 'vitest';
import { freeLinkSubnet, generatePsk, isPeerAddress, parseSubnets, pskError, tunnelNameError } from './ipsecTunnel';

describe('ipsecTunnel', () => {
  it('reads networks, one per word or comma, as their network', () => {
    expect(parseSubnets('10.1.0.1/24, 10.2.0.0/16 10.1.0.0/24')).toEqual({ subnets: ['10.1.0.0/24', '10.2.0.0/16'], error: null });
    expect(parseSubnets('10.1.0.0').error).toMatch(/isn't a network/);
    expect(parseSubnets('').error).toMatch(/at least one/);
  });

  it('finds a free link subnet', () => {
    expect(freeLinkSubnet([])).toBe('172.31.255.0/30');
    expect(freeLinkSubnet(['172.31.255.0/30', '172.31.255.6/31'])).toBe('172.31.255.8/30');
  });

  it('checks the name, the key and the addresses', () => {
    expect(tunnelNameError('office-2')).toBeNull();
    expect(tunnelNameError('Office 2')).toMatch(/lowercase/);
    expect(pskError('', true)).toBeNull();
    expect(pskError('', false)).toMatch(/Enter/);
    expect(pskError(generatePsk(), false)).toBeNull();
    expect(generatePsk()).toHaveLength(32);
    expect(isPeerAddress('203.0.113.1')).toBe(true);
    expect(isPeerAddress('office.sn.mynetname.net')).toBe(true);
    expect(isPeerAddress('nope')).toBe(false);
  });
});
