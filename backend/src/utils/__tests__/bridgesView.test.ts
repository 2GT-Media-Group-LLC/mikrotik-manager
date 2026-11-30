import { bridgesView } from '../bridgesView';

// Shaped like a CRS309 on RouterOS 7.24.5.
const bridge = { '.id': '*A', name: 'bridge', mtu: 'auto', 'actual-mtu': '1500', 'mac-address': 'C4:AD:34:D5:BC:B7', 'protocol-mode': 'rstp', priority: '0x8000', 'vlan-filtering': 'true', dynamic: 'false', running: 'true', disabled: 'false', comment: 'defconf' };
type Row = Record<string, string>;
const ports: Row[] = [
  { interface: 'sfp-sfpplus10', bridge: 'bridge', hw: 'true', pvid: '1', disabled: 'false', role: 'designated-port' },
  { interface: 'ether1', bridge: 'bridge', hw: 'true', pvid: '1', disabled: 'false', role: 'root-port' },
  { interface: 'sfp-sfpplus2', bridge: 'bridge', hw: 'true', pvid: '10', disabled: 'false', inactive: 'true', role: 'disabled-port' },
  { interface: 'ether9', bridge: 'guest', hw: 'false', pvid: '1', disabled: 'false' },
];
const vlans: Row[] = [
  { bridge: 'bridge', 'vlan-ids': '10', disabled: 'false' },
  { bridge: 'bridge', 'vlan-ids': '100-110', disabled: 'false' },
  { bridge: 'bridge', 'vlan-ids': '99', disabled: 'true' },
];
const addresses: Row[] = [
  { address: '192.168.0.51/24', interface: 'sfp-sfpplus1', 'actual-interface': 'bridge', disabled: 'false' },
  { address: '10.9.9.1/24', interface: 'guest', disabled: 'false' },
];

describe('bridgesView', () => {
  it('reads the MTU setting and each port\'s L2 MTU', () => {
    const [main] = bridgesView({ bridges: [bridge], ports, vlans, addresses,
      interfaces: [{ name: 'ether1', l2mtu: '1508', 'max-l2mtu': '2028' }, { name: 'sfp-sfpplus10', l2mtu: '10218' }] });
    expect(main.mtuSetting).toBe('auto');
    expect(main.ports.map((p) => [p.name, p.l2mtu, p.maxL2mtu])).toEqual([['ether1', 1508, 2028], ['sfp-sfpplus2', null, null], ['sfp-sfpplus10', 10218, null]]);
    expect(bridgesView({ bridges: [{ ...bridge, mtu: '9000' }], ports: [], vlans: [], addresses: [] })[0].mtuSetting).toBe('9000');
  });

  it('builds each bridge with its ports, VLANs and addresses', () => {
    const [main, guest] = bridgesView({ bridges: [bridge, { '.id': '*B', name: 'guest', 'protocol-mode': 'none', disabled: 'false', running: 'false' }], ports, vlans, addresses });
    expect(main).toMatchObject({
      id: '*A', name: 'bridge', protocolMode: 'rstp', priority: '0x8000', vlanFiltering: true, running: true,
      comment: 'defconf', mtu: '1500', vlans: ['10', '100-110'], addresses: ['192.168.0.51/24'],
    });
    // Natural order, so sfp-sfpplus10 comes after sfp-sfpplus2.
    expect(main.ports.map((p) => p.name)).toEqual(['ether1', 'sfp-sfpplus2', 'sfp-sfpplus10']);
    expect(main.ports[1]).toMatchObject({ inactive: true, pvid: '10' });
    expect(guest).toMatchObject({ name: 'guest', protocolMode: 'none', running: false, vlanFiltering: false, addresses: ['10.9.9.1/24'] });
    expect(guest.ports).toEqual([{ name: 'ether9', hw: false, pvid: '1', disabled: false, inactive: false, dynamic: false, role: null, l2mtu: null, maxL2mtu: null,
      tagStacking: false, mvrpApplicant: null, mvrpRegistrar: null, registeredVlans: null, declaredVlans: null,
      stpPriority: null, pathCost: null, edge: null, pointToPoint: null, bpduGuard: null, restrictedRole: null,
      restrictedTcn: null, edgePort: null, status: null, trusted: null, horizon: null }]);
  });

  it('lists each VLAN once, keeping dynamic-only ones apart (#284)', () => {
    // Orhideous's router: three configured entries, and RouterOS's own for PVIDs and wifi.
    const rows: Row[] = [
      { bridge: 'bridge1', 'vlan-ids': '20', dynamic: 'false', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '99', dynamic: 'false', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '10', dynamic: 'false', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '1', dynamic: 'true', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '10', dynamic: 'true', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '10', dynamic: 'true', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '10', dynamic: 'true', disabled: 'false' },
      { bridge: 'bridge1', 'vlan-ids': '30,40', dynamic: 'false', disabled: 'false' },
    ];
    const [b] = bridgesView({ bridges: [{ '.id': '*1', name: 'bridge1' }], ports: [], vlans: rows, addresses: [] });
    expect(b.vlans).toEqual(['10', '20', '30', '40', '99']);
    expect(b.dynamicVlans).toEqual(['1']);
  });

  it('reads Q-in-Q and MVRP (#449)', () => {
    const [plain] = bridgesView({ bridges: [bridge], ports, vlans: [], addresses: [] });
    expect(plain.etherType).toBe('0x8100');
    expect(plain.mvrp).toBeNull();
    // Filtering off: RouterOS doesn't print ether-type, so it isn't known.
    expect(bridgesView({ bridges: [{ ...bridge, 'vlan-filtering': 'false' }], ports: [], vlans: [], addresses: [] })[0].etherType).toBeNull();
    expect(plain.ports[0]).toMatchObject({ tagStacking: false, mvrpApplicant: null, registeredVlans: null });

    const [b] = bridgesView({
      bridges: [{ ...bridge, 'ether-type': '0x88a8', mvrp: 'true' }],
      ports: [{ ...ports[1], 'tag-stacking': 'true', 'mvrp-applicant-state': 'normal-participant', 'mvrp-registrar-state': 'fixed' }],
      vlans: [], addresses: [],
      mvrp: [{ interface: 'ether1', 'registered-vlan-ids': '1,10,20-21', 'declared-vlan-ids': '1,10' }],
    });
    expect(b).toMatchObject({ etherType: '0x88a8', mvrp: true });
    expect(b.ports[0]).toMatchObject({
      tagStacking: true, mvrpApplicant: 'normal-participant', mvrpRegistrar: 'fixed', registeredVlans: '1,10,20-21', declaredVlans: '1,10',
    });
  });

  it('shows a port\'s spanning-tree settings and state', () => {
    const [b] = bridgesView({
      bridges: [bridge],
      ports: [{ ...ports[1], priority: '0x40', 'path-cost': '2000', edge: 'auto', 'point-to-point': 'auto',
        'bpdu-guard': 'true', 'restricted-role': 'false', 'restricted-tcn': 'false', 'edge-port': 'true', status: 'in-bridge', role: 'designated-port' }],
      vlans: [], addresses: [],
    });
    expect(b.ports[0]).toMatchObject({
      stpPriority: '0x40', pathCost: '2000', edge: 'auto', pointToPoint: 'auto', bpduGuard: true,
      restrictedRole: false, restrictedTcn: false, edgePort: true, status: 'in-bridge', role: 'designated-port',
    });
  });

  it('reads ARP, DHCP snooping, trust and horizon (#485, #506)', () => {
    const [b] = bridgesView({
      bridges: [{ '.id': '*1', name: 'bridge', arp: 'reply-only', 'dhcp-snooping': 'true' }],
      ports: [
        { interface: 'ether1', bridge: 'bridge', trusted: 'true', horizon: 'none' },
        { interface: 'ether2', bridge: 'bridge', trusted: 'false', horizon: '2' },
        { interface: 'ether3', bridge: 'bridge' },
      ],
      vlans: [], addresses: [],
    });
    expect(b).toMatchObject({ arp: 'reply-only', dhcpSnooping: true });
    expect(b.ports.map((p) => [p.name, p.trusted, p.horizon])).toEqual([
      ['ether1', true, 'none'], ['ether2', false, '2'], ['ether3', null, null],
    ]);
  });
});
