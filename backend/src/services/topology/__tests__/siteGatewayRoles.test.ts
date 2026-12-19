/** #607: roles and shared system names, without a database. */
jest.mock('../../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn() }));
import { gatewayOf, withUniqueNames, isGatewayNeighbour, onePerDevice } from '../siteGateway';

const row = (id: number, address: string, sysName: string | null, role: 'gateway' | 'ap' = 'gateway', site = 1) => ({
  id, site_id: site, name: null, address, last_error: null, enabled: true, role,
  status: sysName ? { system: { name: sysName } } : null,
  nets: [{ cidr: '192.168.10.0/24', gateway: address, iface: 'br-lan0_zone0' }],
});

describe('SNMP devices by role (#607)', () => {
  it('keeps the role, and an older source without one is a gateway', () => {
    expect(gatewayOf(row(1, '10.0.5.11', 'Grandstream', 'ap')).role).toBe('ap');
    const { role: _r, ...old } = row(2, '10.0.0.1', 'fw');
    expect(gatewayOf(old).role).toBe('gateway');
  });

  it('knows a device by its system name only when no other in the site shares it', () => {
    const list = withUniqueNames([
      gatewayOf(row(1, '10.0.5.11', 'Grandstream', 'ap')),
      gatewayOf(row(2, '10.0.5.12', 'Grandstream', 'ap')),
      gatewayOf(row(3, '10.0.0.1', 'fw-efg')),
      // The same name in another site doesn't count.
      gatewayOf(row(4, '10.9.0.1', 'fw-efg', 'gateway', 2)),
    ]);
    const [ap1, ap2, fw] = list;
    expect([ap1.nameUnique, ap2.nameUnique, fw.nameUnique]).toEqual([false, false, true]);
    // By name: only the firewall.
    expect(isGatewayNeighbour(ap1, { address: '10.0.5.99', name: 'Grandstream' })).toBe(false);
    expect(isGatewayNeighbour(fw, { address: '10.9.9.9', name: 'FW-EFG' })).toBe(true);
    // By address: always.
    expect(isGatewayNeighbour(ap2, { address: '10.0.5.12', name: 'Grandstream' })).toBe(true);
  });

  it('counts one device answering on two sources (one per site) as one name', () => {
    const list = withUniqueNames([gatewayOf(row(1, '10.0.0.1', 'fw')), gatewayOf(row(2, '10.0.0.1', 'fw'))]);
    expect(list.every((g) => g.nameUnique)).toBe(true);
  });
});

describe('one map node per SNMP device', () => {
  it('draws a device added in two sites once, by its first source', () => {
    const list = [
      gatewayOf(row(2, '192.0.2.1', 'efg')),
      gatewayOf(row(3, '192.0.2.1', 'efg', 'gateway', 3)),
      gatewayOf(row(5, '192.0.2.127', 'ap3', 'ap')),
      gatewayOf(row(6, ' 192.0.2.1 ', 'efg', 'gateway', 4)),
    ];
    expect(onePerDevice(list).map((g) => g.sourceId)).toEqual([2, 5]);
  });
});
