import { describe, it, expect } from 'vitest';
import { buildRsc, sectionOf, sectionSummary, splitRsc } from './rscSections';

const EXPORT = `# software id = DBTQ-Y4G5
#
# model = RB760iGS
/interface bridge
add name=bridge1
/interface wifi
add name=wifi1
/ip firewall address-list
add address=10.0.0.1 list=admins
/ip firewall filter
add action=accept chain=input comment=defconf \\
    connection-state=established
/ip dhcp-server
add interface=bridge1 name=dhcp1
/ip dhcp-server lease
add address=192.168.0.10 mac-address=AA:BB:CC:DD:EE:FF
/ip route
add gateway=192.168.0.1
/ip dns
set servers=1.1.1.1
/interface bridge
set bridge1 comment=again
`;

describe('sectionOf', () => {
  it('takes the longest matching prefix', () => {
    expect(sectionOf('/ip firewall filter')).toBe('firewall');
    expect(sectionOf('/ip firewall address-list')).toBe('address-lists');
    expect(sectionOf('/ipv6 firewall address-list')).toBe('address-lists');
    expect(sectionOf('/ip dhcp-server lease')).toBe('dhcp-leases');
    expect(sectionOf('/ip dhcp-server network')).toBe('dhcp-server');
    expect(sectionOf('/interface wifi security')).toBe('wireless');
    expect(sectionOf('/interface bridge port')).toBe('interfaces');
    expect(sectionOf('/routing ospf instance')).toBe('routing');
    expect(sectionOf('/system scheduler')).toBe('scripts');
    expect(sectionOf('/ip dns static')).toBe('other');
  });

  it('matches whole words only', () => {
    expect(sectionOf('/ip addresses-thing')).toBe('other');
    expect(sectionOf('/user-manager user')).toBe('other');
    expect(sectionOf('/system scripts')).toBe('other');
  });
});

describe('splitRsc', () => {
  const split = splitRsc(EXPORT);

  it('keeps the header and every block in order, continuation lines included', () => {
    expect(split.header).toEqual(['# software id = DBTQ-Y4G5', '#', '# model = RB760iGS']);
    expect(split.blocks.map((b) => b.path)).toEqual([
      '/interface bridge', '/interface wifi', '/ip firewall address-list', '/ip firewall filter',
      '/ip dhcp-server', '/ip dhcp-server lease', '/ip route', '/ip dns', '/interface bridge',
    ]);
    expect(split.blocks[3].lines).toEqual([
      '/ip firewall filter',
      'add action=accept chain=input comment=defconf \\',
      '    connection-state=established',
    ]);
  });

  it('counts lines per section, and a menu that appears twice once', () => {
    const sum = sectionSummary(split);
    expect(sum.get('interfaces')).toEqual({ paths: ['/interface bridge'], lines: 2 });
    expect(sum.get('firewall')?.lines).toBe(2);
    expect(sum.has('users')).toBe(false);
  });

  it('builds a file of the chosen sections in the export order', () => {
    const out = buildRsc(split, ['routing', 'interfaces'], 'Interfaces and routing from R1');
    expect(out).toBe([
      '# software id = DBTQ-Y4G5', '#', '# model = RB760iGS', '# Interfaces and routing from R1',
      '/interface bridge', 'add name=bridge1',
      '/ip route', 'add gateway=192.168.0.1',
      '/interface bridge', 'set bridge1 comment=again', '',
    ].join('\n'));
  });

  it('handles CRLF and an export with no header', () => {
    const s = splitRsc('/ip dns\r\nset servers=1.1.1.1\r\n');
    expect(s.header).toEqual([]);
    expect(s.blocks).toEqual([{ path: '/ip dns', section: 'other', lines: ['/ip dns', 'set servers=1.1.1.1'] }]);
  });
});
