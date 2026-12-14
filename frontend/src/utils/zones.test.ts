import { describe, it, expect } from 'vitest';
import type { ZonesData } from '../services/api';
import { initialDraft, draftErrors, policySummary, addZone, removeZone, setPolicy, zoneNameError, portsError, customError, customLabel, pairKey, ROUTER, logsDrops, setLogsDrops, applyPreset, ZONE_PRESETS, endpointError } from './zones';

const data = (over: Partial<ZonesData> = {}): ZonesData => ({
  enabled: false, config: null, applied_at: null, applied_by: null, eligible: true, foreign_rules: 0,
  lists: [
    { name: 'LAN', members: [{ interface: 'bridge', dynamic: false }] },
    { name: 'WAN', members: [{ interface: 'ether1', dynamic: false }, { interface: 'lte1', dynamic: true }] },
  ],
  interfaces: [], manager_ip: null, drift: null, services: { forward: [], router: [] }, ...over,
});

describe('zone editor (#369)', () => {
  it('starts from the device\'s LAN and WAN with the defaults\' rules', () => {
    const d = initialDraft(data());
    expect(d.config.zones).toEqual(['LAN', 'WAN']);
    expect(d.members).toEqual({ LAN: ['bridge'], WAN: ['ether1'] });
    expect(Object.keys(d.config.policies).sort()).toEqual(['LAN>@router', 'LAN>WAN', 'WAN>@router']);
    expect(d.config.policies['WAN>@router']).toEqual({ action: 'services', services: ['ping'], custom: [] });
  });

  it('starts from the saved setup when zones are on', () => {
    const config = { zones: ['WAN'], intra: { WAN: false }, policies: {}, fasttrack: false, logDrops: true };
    expect(initialDraft(data({ enabled: true, config }))).toEqual({ config, members: { WAN: ['ether1'] } });
  });

  it('adds and removes zones, taking their cells with them', () => {
    let d = initialDraft(data());
    d = addZone(d, ' DMZ ', ['ether3', 'bridge']);
    expect(d.members.DMZ).toEqual(['ether3']);
    d = setPolicy(d, pairKey('LAN', 'DMZ'), { action: 'allow', services: [], custom: [] });
    d = removeZone(d, 'DMZ');
    expect(d.config.zones).toEqual(['LAN', 'WAN']);
    expect(Object.keys(d.config.policies)).not.toContain('LAN>DMZ');
    expect(setPolicy(d, 'LAN>WAN', { action: 'deny', services: [], custom: [] }).config.policies['LAN>WAN']).toBeUndefined();
  });

  it('catches what the server would refuse', () => {
    const d = initialDraft(data());
    expect(draftErrors(d)).toEqual({});
    expect(draftErrors({ ...d, members: { LAN: ['bridge'], WAN: ['bridge'] } }).members).toMatch(/both LAN and WAN/);
    expect(draftErrors(setPolicy(d, 'LAN>WAN', { action: 'services', services: [], custom: [] }))['pair:LAN>WAN']).toMatch(/at least one/);
    expect(draftErrors(setPolicy(d, 'LAN>WAN', { action: 'services', services: [], custom: [{ protocol: 'tcp', ports: '8080-80' }] }))['pair:LAN>WAN']).toMatch(/valid/);
    expect(zoneNameError('all', [])).toMatch(/own lists/);
    expect(zoneNameError('router', [])).toMatch(/kept/);
    expect(zoneNameError('lan', ['LAN'])).toMatch(/already/);
    expect(portsError('80,443,5000-5010')).toBeNull();
    expect(portsError('http')).toMatch(/Numbers/);
  });

  it('sums up a cell', () => {
    const labels = { ping: 'Ping', ssh: 'SSH', dns: 'DNS' };
    expect(policySummary(undefined, labels)).toBe('Deny');
    expect(policySummary({ action: 'allow', services: [], custom: [] }, labels)).toBe('Allow all');
    expect(policySummary({ action: 'services', services: ['ping', 'ssh'], custom: [] }, labels)).toBe('Ping, SSH');
    expect(policySummary({ action: 'services', services: ['ping', 'ssh', 'dns'], custom: [{ protocol: 'udp', ports: '500' }] }, labels)).toBe('Ping, SSH +2');
    expect(ROUTER).toBe('@router');
  });
});

describe('custom rules with addresses (#369)', () => {
  it('needs a port or an address, and no ports with any protocol', () => {
    expect(customError({ protocol: 'tcp', ports: '443' })).toBeNull();
    expect(customError({ protocol: 'any', ports: '', src: '203.0.113.7' })).toBeNull();
    expect(customError({ protocol: 'udp', ports: '', dst: '10.0.0.10-10.0.0.20' })).toBeNull();
    expect(customError({ protocol: 'tcp', ports: '' })).toMatch(/port, or an address/);
    expect(customError({ protocol: 'any', ports: '80' })).toMatch(/TCP or UDP/);
    expect(customError({ protocol: 'tcp', ports: '', src: '10.0.0.0/40' })).toMatch(/0 to 32/);
    expect(customError({ protocol: 'tcp', ports: '', dst: '10.0.0.9-10.0.0.1' })).toMatch(/backwards/);
  });

  it('labels a rule in a few words', () => {
    expect(customLabel({ protocol: 'tcp', ports: '443', src: '203.0.113.7', dst: '10.0.0.5' })).toBe('TCP 443 from 203.0.113.7 to 10.0.0.5');
    expect(customLabel({ protocol: 'tcp', ports: '8080' })).toBe('TCP 8080');
  });
});

describe('ICMP and protocol numbers (#369)', () => {
  it('checks them as the server does', () => {
    expect(customError({ protocol: 'icmp', ports: '' })).toBeNull();
    expect(customError({ protocol: 'icmp', ports: '', icmp: '3:4' })).toBeNull();
    expect(customError({ protocol: 'icmp', ports: '', icmp: '300' })).toMatch(/type such as 8/);
    expect(customError({ protocol: 'other', ports: '', number: '89' })).toBeNull();
    expect(customError({ protocol: 'other', ports: '' })).toMatch(/89 for OSPF/);
    expect(customError({ protocol: 'other', ports: '', number: '256' })).toMatch(/1 to 255/);
    expect(customError({ protocol: 'other', ports: '', number: '47', src: '10.0.0.300' })).toMatch(/IPv4 address/);
  });

  it('names them in the matrix', () => {
    expect(customLabel({ protocol: 'icmp', ports: '', icmp: '8' })).toBe('ICMP type 8');
    expect(customLabel({ protocol: 'other', ports: '', number: '89', src: '10.0.0.0/24' })).toBe('OSPF from 10.0.0.0/24');
    expect(customLabel({ protocol: 'other', ports: '', number: '200' })).toBe('Protocol 200');
  });
});

describe('hostnames (#369)', () => {
  it('takes a hostname as source or destination, as the server does', () => {
    expect(customError({ protocol: 'tcp', ports: '587', dst: 'smtp.outlook.com' })).toBeNull();
    expect(customError({ protocol: 'any', ports: '', src: 'vpn.example.org' })).toBeNull();
    expect(customError({ protocol: 'tcp', ports: '587', dst: 'smtp outlook' })).toMatch(/or a hostname/);
    expect(customError({ protocol: 'tcp', ports: '', dst: '10.0.0.300' })).toMatch(/IPv4 address/);
    expect(customLabel({ protocol: 'tcp', ports: '587', dst: 'smtp.outlook.com' })).toBe('TCP 587 to smtp.outlook.com');
  });
});

describe('quiet zones (#415)', () => {
  it('turns a zone\'s drop logging off and on, and forgets a removed zone', () => {
    const d = initialDraft(data());
    expect(logsDrops(d, 'WAN')).toBe(true);
    const quiet = setLogsDrops(d, 'WAN', false);
    expect(quiet.config.quietZones).toEqual(['WAN']);
    expect(logsDrops(quiet, 'WAN')).toBe(false);
    expect(logsDrops(quiet, 'LAN')).toBe(true);
    expect(setLogsDrops(quiet, 'WAN', true).config).not.toHaveProperty('quietZones');
    expect(removeZone(quiet, 'WAN').config).not.toHaveProperty('quietZones');
    expect(logsDrops({ ...d, config: { ...d.config, logDrops: false } }, 'LAN')).toBe(false);
  });
});

describe('zone presets (#330)', () => {
  const data = {
    enabled: false, config: null, applied_at: null, applied_by: null, eligible: true, foreign_rules: 0,
    lists: [
      { name: 'LAN', members: [{ interface: 'bridge', dynamic: false }] },
      { name: 'WAN', members: [{ interface: 'ether1', dynamic: false }, { interface: 'pppoe-out1', dynamic: true }] },
      { name: 'OLD', members: [{ interface: 'ether9', dynamic: false }] },
    ],
    interfaces: [], manager_ip: null, drift: null, services: { forward: [], router: [] },
  } as unknown as Parameters<typeof applyPreset>[1];
  const current = initialDraft(data);

  it('lays out the zones and matrix, keeping the interfaces of lists with the same names', () => {
    const d = applyPreset(current, data, ZONE_PRESETS.find((p) => p.key === 'guests')!);
    expect(d.config.zones).toEqual(['LAN', 'GUEST', 'WAN']);
    expect(d.members).toEqual({ LAN: ['bridge'], GUEST: [], WAN: ['ether1'] });
    expect(d.config.intra).toEqual({ LAN: true, GUEST: false, WAN: true });
    expect(d.config.policies['GUEST>@router']).toEqual({ action: 'services', services: ['dns', 'dhcp', 'ping'], custom: [] });
    expect(d.config.policies['GUEST>LAN']).toBeUndefined();
    expect(d.config.fasttrack).toBe(current.config.fasttrack);
  });

  it('only uses services the zone form knows', () => {
    const forward = ['ping', 'web', 'dns', 'ssh', 'rdp', 'smb', 'ntp'];
    const router = ['ping', 'winbox', 'ssh', 'web', 'api', 'dns', 'dhcp', 'ntp', 'snmp'];
    for (const p of ZONE_PRESETS) {
      for (const [k, v] of Object.entries(p.policies)) {
        const [from, to] = k.split('>');
        expect(p.zones).toContain(from);
        if (to !== '@router') expect(p.zones).toContain(to);
        if (Array.isArray(v)) for (const s of v) expect(to === '@router' ? router : forward).toContain(s);
      }
    }
  });
});

describe('logging accepted traffic (Ron, #369)', () => {
  const draft = { config: { zones: ['LAN', 'WAN'], intra: {}, policies: {}, fasttrack: true, logDrops: true }, members: { LAN: [], WAN: [] } };

  it('lets an allow-everything pair log some of it, with no services needed', () => {
    const d = setPolicy(draft, pairKey('LAN', 'WAN'), { action: 'allow', services: [], custom: [{ protocol: 'tcp', ports: '25', log: true }] });
    expect(draftErrors(d)).toEqual({});
    expect(policySummary(d.config.policies['LAN>WAN'], {})).toBe('Allow all, 1 logged');
    expect(customLabel({ protocol: 'tcp', ports: '25', log: true })).toBe('TCP 25 (logged)');
  });

  it('still checks a logging row', () => {
    const d = setPolicy(draft, pairKey('LAN', 'WAN'), { action: 'allow', services: [], custom: [{ protocol: 'tcp', ports: '', log: true }] });
    expect(draftErrors(d)['pair:LAN>WAN']).toMatch(/port, or an address/);
  });
});

describe('IPv6 addresses in custom rules (#565)', () => {
  it('takes addresses, prefixes and ranges, as the server does', () => {
    expect(endpointError('2001:db8::5')).toBeNull();
    expect(endpointError('2001:db8:10::/48')).toBeNull();
    expect(endpointError('2001:db8::10-2001:db8::20')).toBeNull();
    expect(endpointError('2001:db8::/129')).toMatch(/0 to 128/);
    expect(endpointError('2001:db8::zz')).toMatch(/IPv6 address/);
    expect(endpointError('10.0.0.0/24')).toBeNull();
  });
});

describe('address lists in custom rules (#600)', () => {
  it('takes a list for either end, and refuses a bad name as the server does', () => {
    expect(customError({ protocol: 'any', ports: '', srcList: 'office-pcs' })).toBeNull();
    expect(customError({ protocol: 'tcp', ports: '', dstList: 'geo-allow' })).toBeNull();
    expect(customError({ protocol: 'tcp', ports: '', dstList: 'a"b' })).toMatch(/address list name/);
    // An empty list box is like an empty address.
    expect(customError({ protocol: 'tcp', ports: '', srcList: '' })).toMatch(/port, or an address/);
    expect(customLabel({ protocol: 'tcp', ports: '443', srcList: 'office-pcs', dst: '10.0.0.1' })).toBe('TCP 443 from list office-pcs to 10.0.0.1');
  });
});
