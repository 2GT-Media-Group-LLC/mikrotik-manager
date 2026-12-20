import { parseLeaseEdit, leaseEditConflict, leaseEditParams, normalizeMac, type LeaseEdit } from '../dhcpLeaseEdit';

const leases: Record<string, string>[] = [
  { '.id': '*1', address: '192.168.88.50', 'mac-address': 'AA:BB:CC:00:00:01', server: 'lan', comment: 'Printer', dynamic: 'false' },
  { '.id': '*2', address: '192.168.88.51', 'mac-address': 'AA:BB:CC:00:00:02', server: 'lan', dynamic: 'false' },
  { '.id': '*3', address: '192.168.88.190', 'mac-address': 'AA:BB:CC:00:00:03', server: 'lan', dynamic: 'true' },
  { '.id': '*4', address: '10.0.0.50', 'mac-address': 'AA:BB:CC:00:00:04', server: 'guest', dynamic: 'false' },
  { '.id': '*5', address: '192.168.88.191', 'mac-address': 'AA:BB:CC:00:00:09', server: 'lan', dynamic: 'true' },
];
const edit = (e: Partial<LeaseEdit>): LeaseEdit => ({ address: '192.168.88.50', client: 'AA:BB:CC:00:00:01', ...e });

describe('editing a static DHCP lease (#665)', () => {
  it('parses and normalizes the body, and refuses what is not an address, MAC or DUID', () => {
    expect(parseLeaseEdit({ address: ' 192.168.88.60 ', 'mac-address': 'aa-bb-cc-00-00-01', comment: 'x' }, 'ipv4'))
      .toEqual({ address: '192.168.88.60', client: 'AA:BB:CC:00:00:01', comment: 'x' });
    expect(normalizeMac('aabbcc000001')).toBe('AA:BB:CC:00:00:01');
    expect(parseLeaseEdit({ address: '192.168.88.300', 'mac-address': 'AA:BB:CC:00:00:01' }, 'ipv4')).toEqual({ error: expect.stringMatching(/IPv4/) });
    expect(parseLeaseEdit({ address: '192.168.88.60', 'mac-address': 'AA:BB:CC:00:00' }, 'ipv4')).toEqual({ error: expect.stringMatching(/MAC/) });
    expect(parseLeaseEdit({ address: '192.168.88.60', 'mac-address': 'AA:BB:CC:00:00:01', server: 'a"b' }, 'ipv4')).toEqual({ error: expect.stringMatching(/server/) });
    expect(parseLeaseEdit({ address: '2001:db8:1::/64', duid: '0x000100012a3b4c5d001122334455' }, 'ipv6'))
      .toEqual({ address: '2001:db8:1::/64', client: '0x000100012a3b4c5d001122334455' });
    expect(parseLeaseEdit({ address: '2001:db8:1::/129', duid: '0x0001' }, 'ipv6')).toEqual({ error: expect.stringMatching(/IPv6/) });
    expect(parseLeaseEdit({ address: '2001:db8:1::/64', 'mac-address': 'AA:BB:CC:00:00:01' }, 'ipv6')).toEqual({ error: expect.stringMatching(/DUID/) });
  });

  it('refuses an address another lease on the server has, or a MAC that has a static lease', () => {
    expect(leaseEditConflict(leases, '*1', edit({ address: '192.168.88.51' }), 'ipv4')).toMatch(/already reserved for AA:BB:CC:00:00:02/);
    expect(leaseEditConflict(leases, '*1', edit({ address: '192.168.88.190' }), 'ipv4')).toMatch(/leased to AA:BB:CC:00:00:03 right now/);
    expect(leaseEditConflict(leases, '*1', edit({ client: 'AA:BB:CC:00:00:02' }), 'ipv4')).toMatch(/already has a static lease, for 192.168.88.51/);
  });

  it('allows the same address on another server, the client\'s own dynamic lease, and no change', () => {
    expect(leaseEditConflict(leases, '*1', edit({ address: '10.0.0.50' }), 'ipv4')).toBeNull();
    // A replaced device: its new MAC holds .191 dynamically, and the reservation takes both.
    expect(leaseEditConflict(leases, '*1', edit({ address: '192.168.88.191', client: 'AA:BB:CC:00:00:09' }), 'ipv4')).toBeNull();
    expect(leaseEditConflict(leases, '*1', edit({}), 'ipv4')).toBeNull();
    // Moving it to the guest server meets the guest reservation.
    expect(leaseEditConflict(leases, '*1', edit({ address: '10.0.0.50', server: 'guest' }), 'ipv4')).toMatch(/already reserved/);
  });

  it('only edits a static lease that is still there', () => {
    expect(leaseEditConflict(leases, '*3', edit({ address: '192.168.88.190', client: 'AA:BB:CC:00:00:03' }), 'ipv4')).toMatch(/Make it static first/);
    expect(leaseEditConflict(leases, '*99', edit({}), 'ipv4')).toMatch(/no longer on the device/);
  });

  it('sets only what changed', () => {
    expect(leaseEditParams(leases[0], edit({ comment: 'Printer' }), 'ipv4')).toBeNull();
    expect(leaseEditParams(leases[0], edit({ address: '192.168.88.60', client: 'AA:BB:CC:00:00:0A', comment: '' }), 'ipv4'))
      .toEqual({ '.id': '*1', address: '192.168.88.60', 'mac-address': 'AA:BB:CC:00:00:0A', comment: '' });
    expect(leaseEditParams(leases[0], edit({ server: 'lan' }), 'ipv4')).toBeNull();
  });
});
