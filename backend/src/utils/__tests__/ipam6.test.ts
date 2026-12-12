import {
  parse6, text6, parseCidr6, cidrText6, inSubnet6, overlaps6, network6, nextFree6, unassignedGroups6,
  gatewayNetworks6, neighbors6, isUla6, compare6, IP_ADDRESS_IFINDEX, IP_ADDRESS_PREFIX, IP_NET_TO_PHYSICAL_PHYS,
} from '../ipam6';

const oct = (ip: string) => { const n = parse6(ip)!; return Array.from({ length: 16 }, (_, i) => Number((n >> BigInt((15 - i) * 8)) & 0xffn)).join('.'); };

describe('IPAM for IPv6', () => {
  it('writes addresses in their shortest form', () => {
    expect(text6(parse6('2001:0db8:0000:0000:0000:0000:0000:0001')!)).toBe('2001:db8::1');
    expect(text6(parse6('2001:db8:0:1:0:0:0:0')!)).toBe('2001:db8:0:1::');
    expect(text6(parse6('2001:db8:1:0:1:0:0:1')!)).toBe('2001:db8:1:0:1::1');
    expect(text6(parse6('fe80::')!)).toBe('fe80::');
    expect(text6(0n)).toBe('::');
    expect(cidrText6(parseCidr6('2001:DB8:1::77/64')!)).toBe('2001:db8:1::/64');
  });

  it('finds the subnet of an interface address and skips link-local', () => {
    expect(network6('2001:db8:1::1/64')).toEqual({ cidr: '2001:db8:1::/64', gateway: '2001:db8:1::1' });
    expect(network6('fd12:3456:789a:10::1/64')).toEqual({ cidr: 'fd12:3456:789a:10::/64', gateway: 'fd12:3456:789a:10::1' });
    expect(network6('fe80::1/64')).toBeNull();
    expect(network6('::1/128')).toBeNull();
    expect(network6('2001:db8::5/128')).toBeNull();
    expect(network6('2001:db8::5')).toBeNull();
    expect(isUla6(parse6('fd00::1')!)).toBe(true);
    expect(isUla6(parse6('2001:db8::1')!)).toBe(false);
  });

  it('tests membership and overlap', () => {
    expect(inSubnet6('2001:db8:1::abcd', '2001:db8:1::/64')).toBe(true);
    expect(inSubnet6('2001:db8:2::1', '2001:db8:1::/64')).toBe(false);
    expect(overlaps6('2001:db8::/48', '2001:db8:0:5::/64')).toBe(true);
    expect(overlaps6('2001:db8:1::/64', '2001:db8:2::/64')).toBe(false);
    expect(compare6('2001:db8::2', '2001:db8::10')).toBeLessThan(0);
  });

  it('gives the first unused address from ::1 up', () => {
    expect(nextFree6('2001:db8:1::/64', new Set(['2001:db8:1::1', '2001:db8:1::2']))).toBe('2001:db8:1::3');
    expect(nextFree6('2001:db8:1::/126', new Set(['2001:db8:1::1', '2001:db8:1::2', '2001:db8:1::3']))).toBeNull();
  });

  it('groups addresses outside any subnet by /64', () => {
    const g = unassignedGroups6(
      [{ siteId: 1, ip: '2001:db8:9::10' }, { siteId: 1, ip: '2001:db8:9::11' }, { siteId: 1, ip: '2001:db8:1::5' }, { siteId: 1, ip: 'fe80::1' }],
      [{ siteId: 1, cidr: '2001:db8:1::/64' }]);
    expect(g).toEqual([{ siteId: 1, cidr: '2001:db8:9::/64', count: 2 }]);
  });

  it('reads a gateway\'s IPv6 networks from ipAddressTable', () => {
    const rows = (ip: string, ifIndex: number, len: number) => ({
      idx: { oid: `${IP_ADDRESS_IFINDEX}.2.16.${oct(ip)}`, value: ifIndex },
      pfx: { oid: `${IP_ADDRESS_PREFIX}.2.16.${oct(ip)}`, value: `1.3.6.1.2.1.4.32.1.5.${ifIndex}.2.16.${oct(ip)}.${len}` },
    });
    const a = rows('2001:db8:10::1', 7, 64); const b = rows('fe80::1', 7, 64); const c = rows('::1', 1, 128);
    const nets = gatewayNetworks6([a.idx, b.idx, c.idx], [a.pfx, b.pfx, c.pfx], [{ oid: '1.3.6.1.2.1.31.1.1.1.1.7', value: Buffer.from('br10') }]);
    expect(nets).toEqual([{ cidr: '2001:db8:10::/64', gateway: '2001:db8:10::1', iface: 'br10', vlanId: 10 }]);
  });

  it('reads IPv6 neighbours with their MACs, without link-local ones', () => {
    const mac = Buffer.from([0x3a, 0x32, 0x7a, 0xff, 0xfe, 0x0a]);
    const n = neighbors6([
      { oid: `${IP_NET_TO_PHYSICAL_PHYS}.48.2.16.${oct('2001:db8:10::55')}`, value: mac },
      { oid: `${IP_NET_TO_PHYSICAL_PHYS}.48.2.16.${oct('fe80::55')}`, value: mac },
      { oid: `${IP_NET_TO_PHYSICAL_PHYS}.48.2.16.${oct('2001:db8:10::56')}`, value: Buffer.alloc(0) },
      { oid: `${IP_NET_TO_PHYSICAL_PHYS}.48.1.4.10.0.0.1`, value: mac },
    ]);
    expect(n).toEqual([{ ip: '2001:db8:10::55', mac: '3a:32:7a:ff:fe:0a' }]);
  });
});
