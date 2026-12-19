/**
 * The next free tunnel address for a remote site (#567): in the subnet of the
 * hub's WireGuard interface, skipping the hub, the network and broadcast
 * addresses, and everything a peer or another site already has.
 */
import { nextFreeTunnelAddress, allowedAddresses } from '../tunnelAddress';

describe('nextFreeTunnelAddress', () => {
  it('takes the first free address of a /24 after the hub, its peers and other sites', () => {
    expect(nextFreeTunnelAddress('10.255.0.1/24', [])).toEqual({
      ok: true, address: '10.255.0.2', prefix: 24, cidr: '10.255.0.2/24', hubAddress: '10.255.0.1', network: '10.255.0.0/24',
    });
    expect(nextFreeTunnelAddress('10.255.0.1/24', ['10.255.0.2/32', '10.255.0.3', '10.255.0.5/32'])).toMatchObject({ ok: true, address: '10.255.0.4' });
  });

  it('skips a whole network a peer allows, and the hub wherever it is in the subnet', () => {
    expect(nextFreeTunnelAddress('10.255.0.9/24', ['10.255.0.0/29', '10.255.0.10/31'])).toMatchObject({ ok: true, address: '10.255.0.8' });
    expect(nextFreeTunnelAddress('10.255.0.2/24', ['10.255.0.1'])).toMatchObject({ ok: true, address: '10.255.0.3' });
  });

  it('ignores IPv6 and addresses outside the subnet', () => {
    expect(nextFreeTunnelAddress('10.255.0.1/24', ['fd00::2/128', '192.168.88.0/24', '10.255.1.2/32', 'junk'])).toMatchObject({ ok: true, address: '10.255.0.2' });
  });

  it('never gives the network or broadcast address of a /30, and refuses one that is full', () => {
    expect(nextFreeTunnelAddress('172.31.0.1/30', [])).toMatchObject({ ok: true, address: '172.31.0.2', cidr: '172.31.0.2/30' });
    expect(nextFreeTunnelAddress('172.31.0.2/30', [])).toMatchObject({ ok: true, address: '172.31.0.1' });
    expect(nextFreeTunnelAddress('172.31.0.1/30', ['172.31.0.2/32'])).toEqual({
      ok: false, status: 409,
      error: 'Every address in 172.31.0.0/30 is taken (by the hub, its peers or other remote sites). Give the hub a larger tunnel subnet, or remove a site you no longer need.',
    });
  });

  it('uses both addresses of a /31, which has no network or broadcast address', () => {
    expect(nextFreeTunnelAddress('172.31.0.0/31', [])).toMatchObject({ ok: true, address: '172.31.0.1', cidr: '172.31.0.1/31' });
    expect(nextFreeTunnelAddress('172.31.0.1/31', [])).toMatchObject({ ok: true, address: '172.31.0.0' });
    expect(nextFreeTunnelAddress('172.31.0.1/31', ['172.31.0.0'])).toMatchObject({ ok: false, status: 409 });
  });

  it('counts a peer that allows the whole subnet or more as taking it all', () => {
    expect(nextFreeTunnelAddress('10.255.0.1/24', ['0.0.0.0/0'])).toMatchObject({ ok: false, status: 409 });
  });

  it('refuses a /32, which leaves no room for a site', () => {
    expect(nextFreeTunnelAddress('10.255.0.1/32', [])).toEqual({
      ok: false, status: 400,
      error: "The hub's tunnel address 10.255.0.1/32 leaves no room for sites. Give its WireGuard interface a subnet, such as 10.255.0.1/24.",
    });
  });

  it('refuses IPv6 for now, with a reason', () => {
    expect(nextFreeTunnelAddress('fd00:255::1/64', [])).toEqual({
      ok: false, status: 400,
      error: "IPv6 tunnel addresses aren't supported yet. Give the hub's WireGuard interface an IPv4 address, such as 10.255.0.1/24.",
    });
  });

  it('refuses something that is not an address with a prefix', () => {
    for (const bad of ['', 'hub', '10.255.0.1/33', '10.255.0.300/24', '10.255.0.1/24/1']) {
      expect(nextFreeTunnelAddress(bad, [])).toEqual({
        ok: false, status: 400, error: `"${bad}" isn't an IPv4 address with a prefix, such as 10.255.0.1/24.`,
      });
    }
  });

  it('finds a free address in a large subnet without walking it', () => {
    const taken = Array.from({ length: 2000 }, (_, i) => `10.${Math.floor((i + 2) / 256)}.${(i + 2) % 256}.0/32`);
    const t = Date.now();
    expect(nextFreeTunnelAddress('10.0.0.1/8', ['10.0.0.2/31', '10.0.0.0/30'])).toMatchObject({ ok: true, address: '10.0.0.4' });
    expect(nextFreeTunnelAddress('10.0.0.1/8', ['10.0.0.0/9'])).toMatchObject({ ok: true, address: '10.128.0.0' });
    expect(nextFreeTunnelAddress('10.0.0.1/8', taken).ok).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe('allowedAddresses', () => {
  it('splits a RouterOS allowed-address list', () => {
    expect(allowedAddresses('10.255.0.2/32, 192.168.10.0/24,,fd00::2/128')).toEqual(['10.255.0.2/32', '192.168.10.0/24', 'fd00::2/128']);
    expect(allowedAddresses(undefined)).toEqual([]);
  });
});
