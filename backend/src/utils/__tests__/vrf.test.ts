import { gatewayTable, leaks, managementInterface, placeBefore, vrfProblem, vrfViews } from '../vrf';

const rows: Record<string, string>[] = [
  { '.id': '*1', name: 'cust_a', interfaces: 'ether5,vlan10' },
  { '.id': '*0', name: 'main', interfaces: 'all', builtin: 'true' },
  { '.id': '*2', name: 'late', interfaces: 'ether7' },
];
const ifaces = ['ether1', 'ether5', 'ether6', 'ether7', 'vlan10', 'bridge'];

describe('vrf', () => {
  it('reads the VRFs, and flags one below main as matching nothing', () => {
    expect(vrfViews(rows).map((v) => `${v.name} ${v.interfaces.join('+')} ${v.builtin ? 'builtin' : ''}${v.shadowed ? 'shadowed' : ''}`.trim())).toEqual([
      'cust_a ether5+vlan10', 'main all builtin', 'late ether7 shadowed',
    ]);
    expect(placeBefore(rows)).toBe('*0');
  });

  it('checks a VRF: its name, its interfaces, one VRF per interface, and never the management interface', () => {
    const ok = { name: 'cust_b', interfaces: ['ether6'], disabled: false };
    expect(vrfProblem(ok, rows, ifaces, 'bridge')).toBeNull();
    expect(vrfProblem({ ...ok, name: '1bad' }, rows, ifaces, 'bridge')).toMatch(/starting with a letter/);
    expect(vrfProblem({ ...ok, name: 'main' }, rows, ifaces, 'bridge')).toMatch(/built-in/);
    expect(vrfProblem({ ...ok, name: 'cust_a' }, rows, ifaces, 'bridge')).toMatch(/already/);
    expect(vrfProblem({ ...ok, interfaces: [] }, rows, ifaces, 'bridge')).toMatch(/Choose the interfaces/);
    expect(vrfProblem({ ...ok, interfaces: ['ether9'] }, rows, ifaces, 'bridge')).toMatch(/isn't an interface/);
    expect(vrfProblem({ ...ok, interfaces: ['ether5'] }, rows, ifaces, 'bridge')).toMatch(/in the VRF cust_a already/);
    expect(vrfProblem({ ...ok, interfaces: ['bridge'] }, rows, ifaces, 'bridge')).toMatch(/reaches this router through bridge/);
    // Editing cust_a may keep its own interfaces.
    expect(vrfProblem({ name: 'cust_a', interfaces: ['ether5'], disabled: false }, rows, ifaces, 'bridge', '*1')).toBeNull();
    expect(managementInterface([{ address: '192.168.88.1/24', interface: 'bridge' }], '192.168.88.1')).toBe('bridge');
    expect(managementInterface([{ address: '192.168.88.1/24', interface: 'bridge' }], '10.0.0.1')).toBeNull();
  });

  it('finds routes that leak from one table to another', () => {
    expect(gatewayTable('10.3.0.1@main')).toBe('main');
    expect(gatewayTable('10.3.0.1')).toBe('main');
    expect(gatewayTable('10.3.0.1@cust_a')).toBe('cust_a');
    const routes: Record<string, string>[] = [
      { '.id': '*A', 'dst-address': '0.0.0.0/0', gateway: '172.16.1.1@main', 'routing-table': 'cust_a' },
      { '.id': '*B', 'dst-address': '192.168.1.0/24', gateway: '10.5.0.1%ether5' },
      { '.id': '*C', 'dst-address': '10.9.0.0/24', gateway: '10.5.0.9@cust_a', 'routing-table': 'cust_a' },
      { '.id': '*D', 'dst-address': '10.0.0.0/8', gateway: '192.168.88.254' },
      { '.id': '*E', 'dst-address': '10.6.0.0/24', gateway: 'vlan10', dynamic: 'true' },
      // As RouterOS prints "10.0.2.2@main" in a VRF's table: no @ at all.
      { '.id': '*F', 'dst-address': '0.0.0.0/0', gateway: '10.0.2.2', 'routing-table': 'cust_a' },
    ];
    expect(leaks(routes, vrfViews(rows)).map((l) => `${l.dst}: ${l.table} via ${l.via}`)).toEqual([
      '0.0.0.0/0: cust_a via main', '192.168.1.0/24: main via cust_a', '0.0.0.0/0: cust_a via main',
    ]);
  });
});
