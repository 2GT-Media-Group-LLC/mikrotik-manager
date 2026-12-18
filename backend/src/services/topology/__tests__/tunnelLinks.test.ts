import { tunnelTopologyLinks, farAddresses, type TunnelEndRow } from '../tunnelLinks';
import type { TopoDevice } from '../buildTopology';

const dev = (id: number, ip: string, extra: string[] = []): TopoDevice =>
  ({ id, name: `r${id}`, ip_address: ip, ip_addresses_jsonb: extra.map((a) => ({ address: `${a}/24` })) });
// r1 and r2 have public addresses; r3 is behind NAT (its WAN is 10.0.0.2, its public 198.51.100.9 is the NAT router's).
const devices = [
  dev(1, '192.168.88.1', ['203.0.113.1', '10.99.0.1']),
  dev(2, '192.168.89.1', ['203.0.113.2', '10.99.0.2']),
  dev(3, '192.168.90.1', ['10.0.0.2']),
];
const row = (over: Partial<TunnelEndRow>): TunnelEndRow =>
  ({ device_id: 1, kind: 'eoip', name: 'eoip-r2', remote: '203.0.113.2', allowed: null, up: true, ...over });

describe('farAddresses (#627)', () => {
  it('reads remote addresses, endpoints and single-host allowed addresses', () => {
    expect(farAddresses({ remote: '203.0.113.2' })).toEqual(['203.0.113.2']);
    expect(farAddresses({ remote: '203.0.113.2:13231', allowed: '10.99.0.2/32, 192.168.89.0/24, 0.0.0.0/0' })).toEqual(['203.0.113.2', '10.99.0.2']);
    expect(farAddresses({ remote: '[2001:db8::2]:13231' })).toEqual(['2001:db8::2']);
    expect(farAddresses({ remote: '0.0.0.0/0' })).toEqual([]);
    expect(farAddresses({ remote: null, allowed: null })).toEqual([]);
  });
});

describe('tunnelTopologyLinks (#627)', () => {
  it('joins the two ends of an EoIP tunnel once, with both names', () => {
    const links = tunnelTopologyLinks([
      row({}),
      row({ device_id: 2, name: 'eoip-r1', remote: '203.0.113.1' }),
    ], [], devices);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ from_device_id: 1, to_device_id: 2, from_interface: 'eoip-r2', to_interface: 'eoip-r1',
      link_type: 'tunnel', neighbor_platform: 'EoIP', from_interface_type: 'eoip', link_state: 'up' });
  });

  it('is up when either end is, down when neither is', () => {
    expect(tunnelTopologyLinks([row({ up: false }), row({ device_id: 2, name: 'eoip-r1', remote: '203.0.113.1' })], [], devices)[0].link_state).toBe('up');
    expect(tunnelTopologyLinks([row({ up: false }), row({ device_id: 2, name: 'eoip-r1', remote: '203.0.113.1', up: false })], [], devices)[0].link_state).toBe('down');
  });

  it('draws a tunnel only one end can name, from that end', () => {
    // r3's IPsec peer points at r1; r1 waits for any address and can't name r3.
    const links = tunnelTopologyLinks([
      row({ device_id: 3, kind: 'ipsec', name: 'to-r1', remote: '203.0.113.1' }),
      row({ kind: 'ipsec', name: 'any', remote: '0.0.0.0/0', up: false }),
    ], [], devices);
    expect(links).toEqual([expect.objectContaining({ from_device_id: 3, to_device_id: 1, from_interface: 'to-r1', neighbor_platform: 'IPsec' })]);
  });

  it('finds a WireGuard peer by its endpoint or by the far end\'s tunnel address', () => {
    const links = tunnelTopologyLinks([
      row({ kind: 'wireguard', name: 'wg-hub', remote: '203.0.113.2:13231', allowed: '10.99.0.2/32' }),
      row({ device_id: 3, kind: 'wireguard', name: 'wg0', remote: null, allowed: '10.99.0.1/32,192.168.88.0/24' }),
    ], [], devices);
    expect(links.map((l) => [l.from_device_id, l.to_device_id, l.from_interface, l.from_interface_type])).toEqual([
      [1, 2, 'wg-hub', 'wg'],
      [3, 1, 'wg0', 'wg'],
    ]);
  });

  it('leaves out a peer for a whole network, and one pointing at itself or at no managed device', () => {
    expect(tunnelTopologyLinks([
      row({ kind: 'wireguard', name: 'wg0', remote: null, allowed: '0.0.0.0/0' }),
      row({ remote: '192.168.88.1' }),
      row({ remote: '198.51.100.50' }),
    ], [], devices)).toEqual([]);
  });

  it('joins the ends of a tunnel the manager set up, through NAT, and takes its peers\' state', () => {
    const rows = [
      // r3's peer points at r1's public address; r1 waits for any (r3 is behind NAT).
      row({ device_id: 3, kind: 'ipsec', name: 'mtm-hq', remote: '203.0.113.1', up: false }),
      row({ kind: 'ipsec', name: 'mtm-hq', remote: '0.0.0.0/0', up: true }),
    ];
    const links = tunnelTopologyLinks(rows, [{ name: 'hq', a_device_id: 3, b_device_id: 1 }], devices);
    expect(links).toEqual([expect.objectContaining({ from_device_id: 3, to_device_id: 1, from_interface: 'hq', neighbor_platform: 'IPsec', link_state: 'up' })]);
  });

  it('leaves out a tunnel whose far end isn\'t on the map', () => {
    const one = [devices[0]];
    expect(tunnelTopologyLinks([row({})], [{ name: 'hq', a_device_id: 1, b_device_id: 2 }], one)).toEqual([]);
  });
});

describe('tunnel ends matched by their own subnet (#627)', () => {
  // Both routers behind NAT: each GRE's remote address is the other's public one, on no device.
  const nat = (id: number, gre: string, net: string, more: object[] = []): TopoDevice =>
    ({ id, name: `n${id}`, ip_address: `192.168.4${id}.1`, ip_addresses_jsonb: [{ address: net, interface: gre }, ...more] });
  const gre = (over: Partial<TunnelEndRow>): TunnelEndRow =>
    ({ device_id: 1, kind: 'gre', name: 'gre-b', remote: '198.51.100.20', allowed: null, up: true, ...over });

  it('joins two GRE ends whose interfaces share a /30, through NAT', () => {
    const devs = [nat(1, 'gre-b', '10.255.0.1/30'), nat(2, 'gre-a', '10.255.0.2/30')];
    const links = tunnelTopologyLinks([gre({}), gre({ device_id: 2, name: 'gre-a', remote: '198.51.100.10' })], [], devs);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ from_device_id: 1, to_device_id: 2, from_interface: 'gre-b', to_interface: 'gre-a', neighbor_platform: 'GRE' });
  });

  it('joins point-to-point /32 ends by their peer address', () => {
    const devs = [
      { ...nat(1, 'gre-b', '10.255.0.1/32'), ip_addresses_jsonb: [{ address: '10.255.0.1/32', interface: 'gre-b', network: '10.255.0.2' }] },
      { ...nat(2, 'gre-a', '10.255.0.2/32'), ip_addresses_jsonb: [{ address: '10.255.0.2/32', interface: 'gre-a', network: '10.255.0.1' }] },
    ];
    expect(tunnelTopologyLinks([gre({}), gre({ device_id: 2, name: 'gre-a' })], [], devs)).toHaveLength(1);
  });

  it('draws nothing when three devices share the subnet, or the kinds differ', () => {
    const three = [nat(1, 'gre-b', '10.255.0.1/29'), nat(2, 'gre-a', '10.255.0.2/29'), nat(3, 'gre-c', '10.255.0.3/29')];
    expect(tunnelTopologyLinks([gre({}), gre({ device_id: 2, name: 'gre-a' }), gre({ device_id: 3, name: 'gre-c' })], [], three)).toEqual([]);
    const two = [nat(1, 'gre-b', '10.255.0.1/30'), nat(2, 'gre-a', '10.255.0.2/30')];
    expect(tunnelTopologyLinks([gre({}), gre({ device_id: 2, name: 'gre-a', kind: 'ipip' })], [], two)).toEqual([]);
  });

  it("doesn't count a LAN subnet on another interface", () => {
    const devs = [nat(1, 'gre-b', '10.255.0.1/30'), nat(2, 'bridge', '10.255.0.2/30')];
    expect(tunnelTopologyLinks([gre({})], [], devs)).toEqual([]);
  });
});
