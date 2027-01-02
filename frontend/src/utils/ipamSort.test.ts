import { describe, expect, it } from 'vitest';
import type { IpamAddress, IpamSubnet } from '../services/api';
import { savedSort } from '../hooks/useRememberedSort';
import { ADDRESS_COLUMNS, SUBNET_COLUMNS, addressKey, nextSort, sortAddresses, sortSubnets } from './ipamSort';

const addr = (ip: string, o: Partial<IpamAddress> = {}): IpamAddress => ({ ip, kind: ['client'], name: null, macs: [], last_seen: null, device_name: null, reservation: null, in_pool: false, ...o });
const subnet = (cidr: string, o: Partial<IpamSubnet> = {}, used = 0, usable = 254): IpamSubnet => ({
  key: cidr, site_id: 1, site_name: 'HQ', cidr, name: null, vlan_id: null, gateway: null, notes: null, stored_id: null, manual: false, hidden: false, public: false,
  sources: [], pools: [], counts: { usable, used, free: usable - used, clients: 0, devices: 0, reservations: 0, pool: 0 }, overlaps: [], ...o,
});
const ips = (l: IpamAddress[]) => l.map((a) => a.ip);

describe('address order', () => {
  it('is that of the numbers, IPv4 before IPv6, a bigger subnet before one inside it', () => {
    const sorted = ['10.0.0.0/8', '10.0.0.0/24', '10.0.0.9', '10.0.0.10', '10.0.0.100', '172.16.0.1', '192.168.1.1', '2001:db8::9', '2001:db8::10', '2001:db8:0:1::', 'fd00::1'];
    const key = (a: string) => addressKey(a)!;
    expect([...sorted].reverse().sort((a, b) => (key(a) < key(b) ? -1 : 1))).toEqual(sorted);
  });
  it('reads the same address written differently as one, and refuses what is none', () => {
    expect(addressKey('2001:DB8:0:0:0:0:0:1')).toBe(addressKey('2001:db8::1'));
    expect(addressKey('::ffff:192.0.2.1')).toBe(addressKey('::ffff:c000:201'));
    expect(['', null, undefined, 'gateway', '10.0.0', '10.0.0.256', '1:2:3', '1::2::3', '1:2:3:4:5:6:7:8:9'].map(addressKey)).toEqual(Array(9).fill(null));
  });
});

describe('the addresses of a subnet', () => {
  const rows = [
    addr('10.0.0.10', { name: 'printer', macs: ['BB'], last_seen: '2026-12-01T10:00:00Z' }), addr('10.0.0.9', { name: 'AP 10', macs: ['AA'], kind: ['device'], last_seen: '2026-12-01T12:00:00Z' }),
    addr('10.0.0.1', { kind: ['gateway', 'device'] }), addr('10.0.0.100', { name: 'AP 9', kind: ['reserved'], reservation: { source: 'mtm', mac: 'CC' } as IpamAddress['reservation'] }),
  ];
  it('sort by each column', () => {
    const by = (by: (typeof ADDRESS_COLUMNS)[number]) => ips(sortAddresses(rows, { by, dir: 'asc' }));
    expect(by('address')).toEqual(['10.0.0.1', '10.0.0.9', '10.0.0.10', '10.0.0.100']);
    expect(by('what')).toEqual(['10.0.0.1', '10.0.0.9', '10.0.0.10', '10.0.0.100']);
    expect(by('name')).toEqual(['10.0.0.100', '10.0.0.9', '10.0.0.10', '10.0.0.1']);
    expect(by('mac')).toEqual(['10.0.0.9', '10.0.0.10', '10.0.0.100', '10.0.0.1']);
    expect(by('seen')).toEqual(['10.0.0.9', '10.0.0.10', '10.0.0.1', '10.0.0.100']);
    expect(by('reservation')).toEqual(['10.0.0.100', '10.0.0.1', '10.0.0.9', '10.0.0.10']);
  });
  it('keep blanks last the other way round too, and leave the list given alone', () => {
    expect(ips(sortAddresses(rows, { by: 'name', dir: 'desc' }))).toEqual(['10.0.0.10', '10.0.0.9', '10.0.0.100', '10.0.0.1']);
    expect(ips(sortAddresses(rows, { by: 'address', dir: 'desc' }))[0]).toBe('10.0.0.100');
    expect(rows[0].ip).toBe('10.0.0.10');
  });
});

describe('the subnets', () => {
  it('sort by how full they are, IPv6 below any that can fill up', () => {
    const rows = [subnet('10.0.1.0/24', {}, 25), subnet('10.0.2.0/28', {}, 12, 14), subnet('2001:db8::/64', { family: 6 }, 500), subnet('10.0.3.0/24')];
    expect(sortSubnets(rows, { by: 'usage', dir: 'desc' }).map((s) => s.cidr)).toEqual(['10.0.2.0/28', '10.0.1.0/24', '2001:db8::/64', '10.0.3.0/24']);
  });
  it('sort by VLAN and gateway as numbers, and by how much of their pools is leased', () => {
    const pool = (used: number, size: number) => ({ pools: [{ device_id: 1, device_name: 'r', name: 'p', ranges: '', size, used }] });
    const rows = [subnet('10.0.1.0/24', { vlan_id: 100, gateway: '10.0.1.1', ...pool(5, 100) }), subnet('10.0.2.0/24', { vlan_id: 20, gateway: '9.0.0.1', ...pool(9, 10) }), subnet('10.0.3.0/24')];
    const by = (by: (typeof SUBNET_COLUMNS)[number], dir: 'asc' | 'desc' = 'asc') => sortSubnets(rows, { by, dir }).map((s) => s.cidr[5]);
    expect([by('vlan'), by('gateway'), by('dhcp', 'desc')]).toEqual([['2', '1', '3'], ['2', '1', '3'], ['2', '1', '3']]);
  });
});

describe('the headers', () => {
  it('turn a sort round on a second click, and start usage with the fullest', () => {
    expect(nextSort(null, 'name')).toEqual({ by: 'name', dir: 'asc' });
    expect(nextSort(null, 'count', ['count'])).toEqual({ by: 'count', dir: 'desc' });
    expect(nextSort({ by: 'count', dir: 'desc' }, 'count', ['count'])).toEqual({ by: 'count', dir: 'asc' });
    expect(nextSort({ by: 'name', dir: 'asc' }, 'name')).toEqual({ by: 'name', dir: 'desc' });
    expect(nextSort<string>({ by: 'name', dir: 'desc' }, 'usage')).toEqual({ by: 'usage', dir: 'desc' });
  });
  it('remember only a sort that still makes sense', () => {
    expect(savedSort('{"by":"mac","dir":"desc"}', ADDRESS_COLUMNS)).toEqual({ by: 'mac', dir: 'desc' });
    expect(['{"by":"gone","dir":"asc"}', '{"by":"mac","dir":"up"}', 'junk', null].map((r) => savedSort(r, ADDRESS_COLUMNS))).toEqual([null, null, null, null]);
  });
});
