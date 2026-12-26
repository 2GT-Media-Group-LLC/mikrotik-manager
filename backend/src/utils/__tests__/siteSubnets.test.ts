import { inSubnets, parseSiteSubnets, subnetConflict, subnetsOverlap, type SubnetNeighbours } from '../siteSubnets';

describe('parseSiteSubnets (#711)', () => {
  it('takes private networks, and nothing as none', () => {
    expect(parseSiteSubnets(undefined)).toEqual({ ok: true, subnets: [] });
    expect(parseSiteSubnets([' 192.168.62.0/24 ', '10.9.0.0/16', '172.31.0.0/16', '100.64.1.0/24', '10.20.0.5/32']))
      .toEqual({ ok: true, subnets: ['192.168.62.0/24', '10.9.0.0/16', '172.31.0.0/16', '100.64.1.0/24', '10.20.0.5/32'] });
  });

  it.each([
    ['192.168.62.0/24', 'subnets must be a list'],
    [[7], 'subnets must be a list'],
    [['192.168.62.0'], "isn't an IPv4 network"],
    [['fd00::/64'], "isn't an IPv4 network"],
    [['192.168.62.0/33'], "isn't an IPv4 network"],
    [['192.168.62.1/24'], 'Did you mean 192.168.62.0/24?'],
    [['8.8.8.0/24'], "isn't a private network"],
    [['224.0.0.5/32'], 'Site-to-site WireGuard'],
    [['0.0.0.0/0'], "isn't a private network"],
    [['192.0.0.0/8'], "isn't a private network"],
    [['192.168.62.0/24', '192.168.62.0/24'], 'listed twice'],
    [['192.168.0.0/16', '192.168.62.0/24'], 'overlap'],
    [Array.from({ length: 17 }, (_, n) => `10.0.${n}.0/24`), 'up to 16'],
  ])('refuses %j', (v, why) => {
    const r = parseSiteSubnets(v);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining(why) as string });
  });
});

describe('subnetConflict', () => {
  const base: SubnetNeighbours = {
    hubName: 'core', tunnel: '10.255.0.1/24', hubNetworks: ['10.255.0.1/24', '192.168.0.1/24'],
    peers: [{ allowed: '10.8.0.0/24', name: 'laptop' }], sites: [{ name: 'Lyon', subnets: ['192.168.88.0/24'] }],
  };
  it('finds what a subnet overlaps, and says which', () => {
    expect(subnetConflict(['192.168.62.0/24'], base)).toBeNull();
    expect(subnetConflict(['10.255.0.0/25'], base)).toContain('overlaps the tunnel subnet 10.255.0.0/24');
    expect(subnetConflict(['192.168.0.0/16'], { ...base, sites: [] })).toBe('192.168.0.0/16 overlaps 192.168.0.0/24, a network core is on itself.');
    expect(subnetConflict(['10.8.0.0/16'], base)).toContain("which core's WireGuard peer laptop already has");
    expect(subnetConflict(['192.168.88.0/24'], base)).toContain("two sites with the same LAN can't both be reached this way");
    expect(subnetConflict(['192.168.88.128/25'], base)).toContain('already behind the remote site Lyon (192.168.88.0/24)');
  });
});

it('tells whether networks overlap and hold an address', () => {
  expect(subnetsOverlap('10.0.0.0/8', '10.1.2.0/24')).toBe(true);
  expect(subnetsOverlap('10.1.2.0/24', '10.1.3.0/24')).toBe(false);
  expect(subnetsOverlap('fd00::/8', '10.1.3.0/24')).toBe(false);
  expect(inSubnets('192.168.62.5', ['10.0.0.0/8', '192.168.62.0/24'])).toBe(true);
  expect(inSubnets('192.168.63.5', ['192.168.62.0/24'])).toBe(false);
  expect(inSubnets('switch.example', ['192.168.62.0/24'])).toBe(false);
});
