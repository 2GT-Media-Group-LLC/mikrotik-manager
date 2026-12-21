import { describe, it, expect } from 'vitest';
import { leaseConflict } from './dhcpLeaseEdit';

const leases = [
  { '.id': '*1', address: '192.168.88.50', 'mac-address': 'AA:BB:CC:00:00:01', server: 'lan', dynamic: 'false' },
  { '.id': '*2', address: '192.168.88.51', 'mac-address': 'AA:BB:CC:00:00:02', server: 'lan', dynamic: 'false' },
  { '.id': '*3', address: '192.168.88.190', 'mac-address': 'AA:BB:CC:00:00:03', server: 'lan', dynamic: 'true' },
  { '.id': '*4', address: '10.0.0.50', 'mac-address': 'AA:BB:CC:00:00:04', server: 'guest', dynamic: 'false' },
];

describe('static lease form checks (#665)', () => {
  it('flags an address or MAC another lease on the server has', () => {
    expect(leaseConflict(leases, '*1', '192.168.88.51', 'AA:BB:CC:00:00:01', 'lan')).toMatch(/already reserved for AA:BB:CC:00:00:02/);
    expect(leaseConflict(leases, '*1', '192.168.88.190', 'AA:BB:CC:00:00:01', 'lan')).toMatch(/leased to AA:BB:CC:00:00:03 right now/);
    expect(leaseConflict(leases, '*1', '192.168.88.50', 'aa-bb-cc-00-00-02', 'lan')).toMatch(/already has a static lease, for 192.168.88.51/);
    // Adding a new lease: no id to skip.
    expect(leaseConflict(leases, null, '192.168.88.50', 'AA:BB:CC:00:00:09', 'lan')).toMatch(/already reserved/);
  });

  it('allows the lease itself, another server, and the client\'s own dynamic lease', () => {
    expect(leaseConflict(leases, '*1', '192.168.88.50', 'AA:BB:CC:00:00:01', 'lan')).toBeNull();
    expect(leaseConflict(leases, '*1', '10.0.0.50', 'AA:BB:CC:00:00:01', 'lan')).toBeNull();
    expect(leaseConflict(leases, null, '192.168.88.190', 'AA:BB:CC:00:00:03', 'lan')).toBeNull();
    expect(leaseConflict(leases, null, '', '', 'lan')).toBeNull();
  });
});
