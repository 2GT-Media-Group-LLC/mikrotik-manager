import { dhcpServerFor, rangesContain } from '../dhcpServerFor';

describe('rangesContain', () => {
  it('reads ranges, single addresses and prefixes', () => {
    expect(rangesContain('192.0.2.10-192.0.2.200', '192.0.2.7')).toBe(false);
    expect(rangesContain('192.0.2.10-192.0.2.200', '192.0.2.10')).toBe(true);
    expect(rangesContain('192.0.2.10-192.0.2.20, 192.0.2.250', '192.0.2.250')).toBe(true);
    expect(rangesContain('198.51.100.0/25', '198.51.100.127')).toBe(true);
    expect(rangesContain('198.51.100.0/25', '198.51.100.128')).toBe(false);
    expect(rangesContain('203.0.113.0/0', '203.0.113.9')).toBe(true);
    expect(rangesContain('garbage, 1.2.3', '192.0.2.1')).toBe(false);
  });
});

describe('dhcpServerFor (#683)', () => {
  const pools = [
    { name: 'pool-v10', ranges: '192.0.2.10-192.0.2.200' },
    { name: 'pool-v11', ranges: '198.51.100.10-198.51.100.200' },
  ];
  const servers = [
    { name: 'dhcp-v10', 'address-pool': 'pool-v10', disabled: 'false' },
    { name: 'dhcp-v11', 'address-pool': 'pool-v11', disabled: 'false' },
  ];

  it('picks the server whose pool covers the address, not the first one', () => {
    expect(dhcpServerFor('198.51.100.7', servers, pools)).toBeNull(); // outside both pools
    expect(dhcpServerFor('198.51.100.50', servers, pools)).toBe('dhcp-v11');
    expect(dhcpServerFor('192.0.2.50', servers, pools)).toBe('dhcp-v10');
  });

  it('prefers an enabled server and gives up when two still match', () => {
    const shared = [
      { name: 'old', 'address-pool': 'pool-v11', disabled: 'true' },
      { name: 'dhcp-v11', 'address-pool': 'pool-v11', disabled: 'false' },
    ];
    expect(dhcpServerFor('198.51.100.50', shared, pools)).toBe('dhcp-v11');
    const two = [...shared, { name: 'also', 'address-pool': 'pool-v11', disabled: 'false' }];
    expect(dhcpServerFor('198.51.100.50', two, pools)).toBeNull();
  });
});
