import {
  networkOf, vlanFromInterface, parseRanges, freeSummary, overlaps, inSubnet, unassignedGroups,
  duplicateAddresses, inUseNow, gatewayNetworks, IP_AD_ENT_IFINDEX, IP_AD_ENT_NETMASK, IF_NAME,
} from '../ipam';
import { ipToInt } from '../ipv4Renumber';

const n = (ip: string) => ipToInt(ip)!;

describe('networkOf', () => {
  it('turns an interface address into its subnet and gateway', () => {
    expect(networkOf('192.168.88.1/24')).toEqual({ cidr: '192.168.88.0/24', gateway: '192.168.88.1' });
    expect(networkOf('10.20.30.254/23')).toEqual({ cidr: '10.20.30.0/23', gateway: '10.20.30.254' });
  });
  it('skips host routes, loopback, link-local and no prefix', () => {
    for (const a of ['10.0.0.1/32', '10.0.0.1/31', '127.0.0.1/8', '169.254.1.1/16', '192.168.1.1', '0.0.0.0/0', '224.0.0.1/4']) {
      expect(networkOf(a)).toBeNull();
    }
  });
});

describe('vlanFromInterface', () => {
  it('reads the VLAN from common names across vendors', () => {
    expect(vlanFromInterface('vlan10')).toBe(10);
    expect(vlanFromInterface('VLAN-200')).toBe(200);
    expect(vlanFromInterface('switch0.1212')).toBe(1212);
    expect(vlanFromInterface('igb0.30')).toBe(30);
    expect(vlanFromInterface('br666')).toBe(666);
    expect(vlanFromInterface('lan_vlan40')).toBe(40);
  });
  it('says nothing when the name says nothing', () => {
    for (const name of ['bridge', 'ether1', 'br0', 'wgsrv1', '', null, 'eth0.5000']) expect(vlanFromInterface(name)).toBeNull();
  });
});

describe('pools and free space', () => {
  it('reads RouterOS pool ranges', () => {
    expect(parseRanges('10.0.0.10-10.0.0.20, 10.0.0.30')).toEqual([[n('10.0.0.10'), n('10.0.0.20')], [n('10.0.0.30'), n('10.0.0.30')]]);
    expect(parseRanges('junk,10.0.0.9-10.0.0.1')).toEqual([]);
  });
  it('counts what is free outside the used addresses and the pools', () => {
    const used = new Set([n('192.168.1.1'), n('192.168.1.2'), n('192.168.1.5')]);
    const s = freeSummary('192.168.1.0/24', used, parseRanges('192.168.1.100-192.168.1.199'));
    expect(s.usable).toBe(254);
    expect(s.used).toBe(3);
    expect(s.free).toBe(254 - 3 - 100);
    expect(s.nextFree).toBe('192.168.1.3');
    expect(s.freeRanges.slice(0, 3)).toEqual(['192.168.1.3–192.168.1.4', '192.168.1.6–192.168.1.99', '192.168.1.200–192.168.1.254']);
  });
  it('has no next free address in a full subnet', () => {
    const used = new Set([n('10.9.9.1'), n('10.9.9.2')]);
    expect(freeSummary('10.9.9.0/30', used, []).nextFree).toBeNull();
  });
});

describe('subnet relations', () => {
  it('knows overlap and membership', () => {
    expect(overlaps('10.0.0.0/16', '10.0.5.0/24')).toBe(true);
    expect(overlaps('10.0.5.0/24', '10.0.0.0/16')).toBe(true);
    expect(overlaps('10.0.5.0/24', '10.0.6.0/24')).toBe(false);
    expect(inSubnet('10.0.5.9', '10.0.5.0/24')).toBe(true);
    expect(inSubnet('10.0.6.9', '10.0.5.0/24')).toBe(false);
  });
  it('groups addresses no subnet covers into /24s, per site', () => {
    const groups = unassignedGroups(
      [{ siteId: 1, ip: '172.24.10.5' }, { siteId: 1, ip: '172.24.10.9' }, { siteId: 1, ip: '192.168.0.4' }, { siteId: 2, ip: '172.24.10.5' }],
      [{ siteId: 1, cidr: '192.168.0.0/24' }],
    );
    expect(groups).toEqual([{ siteId: 1, cidr: '172.24.10.0/24', count: 2 }, { siteId: 2, cidr: '172.24.10.0/24', count: 1 }]);
  });
  it('flags an address seen with two MACs', () => {
    const d = duplicateAddresses([{ ip: '10.0.0.5', mac: 'AA:00' }, { ip: '10.0.0.5', mac: 'aa:00' }, { ip: '10.0.0.5', mac: 'bb:00' }, { ip: '10.0.0.6', mac: 'cc:00' }]);
    expect([...d.entries()]).toEqual([['10.0.0.5', ['aa:00', 'bb:00']]]);
  });
});

describe('gatewayNetworks (SNMP IP-MIB)', () => {
  it("reads a third-party gateway's networks and VLANs", () => {
    // Shaped like a UniFi gateway: br10 on 10.20.10.1/24, the loopback ignored.
    const idx = [
      { oid: `${IP_AD_ENT_IFINDEX}.10.20.10.1`, value: 40 },
      { oid: `${IP_AD_ENT_IFINDEX}.127.0.0.1`, value: 1 },
      { oid: `${IP_AD_ENT_IFINDEX}.192.168.0.1`, value: 39 },
    ];
    const masks = [
      { oid: `${IP_AD_ENT_NETMASK}.10.20.10.1`, value: Buffer.from([255, 255, 255, 0]) },
      { oid: `${IP_AD_ENT_NETMASK}.127.0.0.1`, value: Buffer.from([255, 0, 0, 0]) },
      { oid: `${IP_AD_ENT_NETMASK}.192.168.0.1`, value: '255.255.255.0' },
    ];
    const names = [{ oid: `${IF_NAME}.40`, value: Buffer.from('br10') }, { oid: `${IF_NAME}.39`, value: Buffer.from('br0') }];
    expect(gatewayNetworks(idx, masks, names)).toEqual([
      { cidr: '10.20.10.0/24', gateway: '10.20.10.1', iface: 'br10', vlanId: 10 },
      { cidr: '192.168.0.0/24', gateway: '192.168.0.1', iface: 'br0', vlanId: null },
    ]);
  });
});

describe('inUseNow (#628)', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();

  it('counts a live client whose address was just confirmed', () => {
    expect(inUseNow({ active: true, last_seen: ago(1), ip_seen_at: ago(2) }, now)).toBe(true);
  });

  it('leaves out an address nothing has confirmed', () => {
    expect(inUseNow({ active: true, last_seen: ago(1), ip_seen_at: null }, now)).toBe(false);
  });

  it('leaves out an address last confirmed long ago', () => {
    expect(inUseNow({ active: true, last_seen: ago(1), ip_seen_at: ago(120) }, now)).toBe(false);
  });

  it('leaves out a client not seen lately', () => {
    expect(inUseNow({ active: false, last_seen: ago(90), ip_seen_at: ago(90) }, now)).toBe(false);
  });
});
