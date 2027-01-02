import { buildTopology, findAmbiguousIdentifiers, type LinkRow, type TopoDevice } from '../buildTopology';

let nextId = 1;
function link(over: Partial<LinkRow>): LinkRow {
  return {
    id: nextId++,
    from_device_id: null, from_interface: null, to_interface: null, to_device_id: null,
    neighbor_address: null, neighbor_identity: null, neighbor_platform: null, neighbor_mac: null,
    stp_role: null, stp_state: null, bridge_name: null, neighbor_caps: null,
    link_type: 'mndp', discovered_by: null, from_device_name: null, to_device_name: null,
    ...over,
  };
}
const dev = (id: number, name: string, ip: string, extra: string[] = []): TopoDevice => ({
  id, name, ip_address: ip,
  ip_addresses_jsonb: extra.map((a) => ({ address: a })),
});

beforeEach(() => { nextId = 1; });

/**
 * The network from issue #90: three physically disconnected segments, each with a
 * VLAN named `management_vlan`, each reusing 10.2.0.0/24. gamma (segment 2) and
 * delta (segment 3) both answer on 10.2.0.1. Nothing in segment 1 can reach
 * segment 3, so no link between alpha and delta may ever appear.
 */
function segmentedFleet() {
  const devices = [
    dev(1, 'alpha',  '192.168.1.10', ['10.2.0.1']),
    dev(2, 'beta',   '192.168.1.11', ['10.2.0.2']),
    dev(3, 'gamma',  '192.168.1.12', ['10.2.0.1']),
    dev(4, 'delta',  '192.168.1.13', ['10.2.0.1']),
    dev(5, 'lambda', '192.168.1.14', ['10.2.0.2']),
  ];
  return devices;
}

describe('findAmbiguousIdentifiers', () => {
  it('flags an address claimed by more than one managed device', () => {
    const amb = findAmbiguousIdentifiers(segmentedFleet(), []);
    expect(amb.addresses.has('10.2.0.1')).toBe(true);  // alpha, gamma, delta
    expect(amb.addresses.has('10.2.0.2')).toBe(true);  // beta, lambda
    expect(amb.addresses.has('192.168.1.10')).toBe(false);
  });

  it('flags an address whose sightings disagree about who answers to it', () => {
    const amb = findAmbiguousIdentifiers([], [
      link({ from_device_id: 1, neighbor_address: '10.9.9.1', neighbor_identity: 'gamma' }),
      link({ from_device_id: 4, neighbor_address: '10.9.9.1', neighbor_identity: 'delta' }),
    ]);
    expect(amb.addresses.has('10.9.9.1')).toBe(true);
  });

  /**
   * Real data from a CRS510: a switch assigns a MAC per port, so the same device is
   * reported as ...74:0E by two neighbours and ...74:0F by a third. All three agree
   * on the identity, so this is one device with several uplinks — not a conflict.
   * An earlier version treated MAC divergence as ambiguity and refused to resolve
   * ordinary multi-port hardware.
   */
  it('does not flag a multi-port device reported under several port MACs', () => {
    const amb = findAmbiguousIdentifiers([dev(1, '2GT-NW-100G', '192.168.0.40')], [
      link({ from_device_id: 8, neighbor_address: '192.168.0.40', neighbor_mac: 'F4:1E:57:51:74:0E', neighbor_identity: '2GT-NW-100G', link_type: 'cdp' }),
      link({ from_device_id: 7, neighbor_address: '192.168.0.40', neighbor_mac: 'F4:1E:57:51:74:0F', neighbor_identity: '2GT-NW-100G', link_type: 'lldp' }),
      link({ from_device_id: 2, neighbor_address: '192.168.0.40', neighbor_mac: 'F4:1E:57:51:74:0E', neighbor_identity: '2GT-NW-100G', link_type: 'cdp' }),
    ]);
    expect(amb.addresses.has('192.168.0.40')).toBe(false);
  });

  it('flags an identity claimed by two managed devices', () => {
    const amb = findAmbiguousIdentifiers(
      [dev(1, 'MikroTik', '10.0.0.1'), dev(2, 'MikroTik', '10.0.0.2')],
      []
    );
    expect(amb.identities.has('mikrotik')).toBe(true);
  });
});

describe('buildTopology — disconnected segments reusing addresses (#90)', () => {
  it('does not resolve a neighbour to a device in another segment', () => {
    // alpha sees its own segment's 10.2.0.1 over MNDP with no MAC available.
    const graph = buildTopology(segmentedFleet(), [
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_address: '10.2.0.1' }),
    ], []);

    const resolved = graph.links.filter((l) => l.to_device_id != null);
    expect(resolved).toHaveLength(0);   // never silently becomes gamma or delta
  });

  it('keeps same-addressed neighbours in different segments as separate nodes', () => {
    const graph = buildTopology(segmentedFleet(), [
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_address: '10.2.0.9', neighbor_identity: 'switch' }),
      link({ from_device_id: 4, from_interface: 'ether1', neighbor_address: '10.2.0.9', neighbor_identity: 'switch' }),
    ], []);
    // Both report the same address with no MAC; the fleet proves 10.2.0.x is reused,
    // so they must not collapse into a single external node bridging the segments.
    const ext = graph.externalNodes.filter((n) => n.caps !== 'segment');
    expect(ext).toHaveLength(2);
  });

  it('reports which identifiers it distrusted', () => {
    const graph = buildTopology(segmentedFleet(), [], []);
    expect(graph.ambiguous.addresses.sort()).toEqual(['10.2.0.1', '10.2.0.2']);
  });
});

describe('buildTopology — behaviour preserved for unambiguous fleets', () => {
  const flat = [dev(1, 'sw1', '192.168.0.1'), dev(2, 'sw2', '192.168.0.2')];

  it('resolves a neighbour IP to a managed device', () => {
    const graph = buildTopology(flat, [
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_address: '192.168.0.2' }),
    ], []);
    expect(graph.links[0].to_device_id).toBe(2);
    expect(graph.links[0].to_device_name).toBe('sw2');
  });

  it('prefers LLDP over MNDP for the same neighbour', () => {
    const graph = buildTopology(flat, [
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'mndp' }),
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'lldp' }),
    ], []);
    expect(graph.links).toHaveLength(1);
    expect(graph.links[0].link_type).toBe('lldp');
  });

  it('suppresses a flooded CDP sighting of a neighbour LLDP already describes', () => {
    // sw3's port e2 sees several neighbours, so its CDP view of sw2 is flooding
    // across a bridge; sw2 is described precisely by LLDP from sw1.
    const four = [...flat, dev(3, 'sw3', '192.168.0.3'), dev(4, 'sw4', '192.168.0.4')];
    const graph = buildTopology(four, [
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'lldp' }),
      link({ from_device_id: 3, from_interface: 'e2', to_device_id: 2, link_type: 'cdp' }),
      link({ from_device_id: 3, from_interface: 'e2', to_device_id: 4, link_type: 'cdp' }),
    ], []);
    const cdpToSw2 = [...graph.links, ...graph.segConns.map((c) => ({ from: c.src }))]
      .filter((l) => 'to_device_id' in l && (l as { link_type?: string; to_device_id?: number }).link_type === 'cdp' && (l as { to_device_id?: number }).to_device_id === 2);
    expect(cdpToSw2).toHaveLength(0);
  });

  it('keeps a single-neighbour port even when LLDP elsewhere describes that neighbour (J6)', () => {
    // A port that sees exactly one neighbour is a cable: sw3-sw2 is real.
    const three = [...flat, dev(3, 'sw3', '192.168.0.3')];
    const graph = buildTopology(three, [
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'lldp' }),
      link({ from_device_id: 3, from_interface: 'e2', to_device_id: 2, link_type: 'cdp' }),
    ], []);
    expect(graph.links).toHaveLength(2);
  });

  it('keeps a CDP link when LLDP does not describe that neighbour at all', () => {
    // Asymmetric discovery — the case the reporting installation is in. sw2 has no
    // LLDP view of sw1, so dropping its CDP link would erase a real adjacency.
    const graph = buildTopology(flat, [
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'e9', to_device_id: 1, link_type: 'cdp' }),
    ], []);
    expect(graph.links).toHaveLength(2);
  });

  it('merges a bidirectional LLDP pair into one canonical link', () => {
    const graph = buildTopology(flat, [
      link({ from_device_id: 2, from_interface: 'e9', to_device_id: 1, link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, link_type: 'lldp' }),
    ], []);
    expect(graph.links).toHaveLength(1);
    expect(graph.links[0].from_device_id).toBe(1);
    expect(graph.links[0].to_interface).toBe('e9');
  });

  it('passes manual links through as synthetic rows', () => {
    const graph = buildTopology(flat, [], [
      { id: 7, from_device_id: 1, to_device_id: 2, label: 'fibre', from_name: 'sw1', to_name: 'sw2' },
    ]);
    const manual = graph.links.find((l) => l.link_type === 'manual');
    expect(manual?.id).toBe(-7);
    expect(manual?.from_interface).toBe('fibre');
  });

  it('does not link a device to itself through its own address', () => {
    const graph = buildTopology(flat, [
      link({ from_device_id: 1, from_interface: 'e1', neighbor_address: '192.168.0.1' }),
    ], []);
    expect(graph.links[0].to_device_id).toBeNull();
  });
});

/**
 * Issue #95. Two managed devices connected by a trunk port. LLDP across a trunk
 * carries no IP, so address matching has nothing to work with — but it does carry
 * the peer's port MAC. Without MAC resolution both devices were drawn twice: once
 * as themselves and once as an external node.
 */
describe('buildTopology — neighbours identified only by MAC (#95)', () => {
  const devices = [
    dev(12, 'legacy-core-rt-001', '10.99.0.1'),
    dev(13, 'legacy-core-sw-001', '10.99.0.2'),
  ];
  // Trunk-port MACs, which differ from the management-VLAN MACs the devices answer on.
  const macs = [
    { device_id: 12, mac_address: '04:F4:1C:9F:3D:A9' },
    { device_id: 13, mac_address: '04:F4:1C:36:B5:E9' },
  ];
  const trunkLinks = () => [
    link({
      from_device_id: 12, from_interface: 'trunk1', link_type: 'lldp',
      neighbor_mac: '04:F4:1C:36:B5:E9', neighbor_identity: 'legacy-core-sw-001',
      neighbor_address: null, from_device_name: 'legacy-core-rt-001',
    }),
    link({
      from_device_id: 13, from_interface: 'sfp-sfpplus2', link_type: 'lldp',
      neighbor_mac: '04:F4:1C:9F:3D:A9', neighbor_identity: 'legacy-core-rt-001',
      neighbor_address: null, from_device_name: 'legacy-core-sw-001',
    }),
  ];

  it('resolves both directions to the managed devices', () => {
    const graph = buildTopology(devices, trunkLinks(), [], macs);
    for (const l of graph.links) expect(l.to_device_id).not.toBeNull();
  });

  it('draws no external node duplicating a managed device', () => {
    const graph = buildTopology(devices, trunkLinks(), [], macs);
    expect(graph.externalNodes.filter((n) => n.caps !== 'segment')).toHaveLength(0);
  });

  it('collapses the bidirectional pair into one link', () => {
    const graph = buildTopology(devices, trunkLinks(), [], macs);
    expect(graph.links).toHaveLength(1);
    expect(graph.links[0].from_device_id).toBe(12);
    expect(graph.links[0].to_device_id).toBe(13);
  });

  it('still produces external nodes for genuinely unmanaged neighbours', () => {
    const graph = buildTopology(devices, [
      link({ from_device_id: 12, from_interface: 'ether5', link_type: 'lldp',
             neighbor_mac: 'FF:FF:FF:00:00:01', neighbor_identity: 'some-switch' }),
    ], [], macs);
    expect(graph.externalNodes.filter((n) => n.caps !== 'segment')).toHaveLength(1);
  });

  it('never resolves a device to itself through its own MAC', () => {
    const graph = buildTopology(devices, [
      link({ from_device_id: 12, from_interface: 'ether1', link_type: 'lldp',
             neighbor_mac: '04:F4:1C:9F:3D:A9' }),
    ], [], macs);
    expect(graph.links[0].to_device_id).toBeNull();
  });

  it('works without a MAC index, as before', () => {
    const graph = buildTopology(devices, trunkLinks(), []);
    expect(graph.links.every((l) => l.to_device_id === null)).toBe(true);
  });
});


// Outside review J6.
describe('buildTopology physical links and views', () => {
  const pair = [dev(1, 'sw1', '192.168.0.1'), dev(2, 'sw2', '192.168.0.2')];

  it('keeps two parallel cables between the same switches as two links', () => {
    const graph = buildTopology(pair, [
      link({ from_device_id: 1, from_interface: 'sfp1', to_device_id: 2, to_interface: 'sfp1', link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'sfp2', to_device_id: 2, to_interface: 'sfp2', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'sfp1', to_device_id: 1, to_interface: 'sfp1', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'sfp2', to_device_id: 1, to_interface: 'sfp2', link_type: 'lldp' }),
    ], []);
    expect(graph.links.map((l) => `${l.from_interface}-${l.to_interface}`).sort()).toEqual(['sfp1-sfp1', 'sfp2-sfp2']);
  });

  it("doesn't fill one cable's missing port from another cable's report", () => {
    const graph = buildTopology(pair, [
      link({ from_device_id: 1, from_interface: 'sfp1', to_device_id: 2, to_interface: 'sfp1', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'sfp9', to_device_id: 1, to_interface: 'sfp9', link_type: 'lldp' }),
    ], []);
    expect(graph.links).toHaveLength(2);
  });

  it('turns a link to a device outside the view into an external neighbour', () => {
    const graph = buildTopology([pair[0]], [
      link({ from_device_id: 1, from_interface: 'e1', to_device_id: 2, to_device_name: 'sw2', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'e1', to_device_id: 1, link_type: 'lldp' }),
    ], []);
    expect(graph.links.every((l) => l.to_device_id !== 2 && l.from_device_id !== 2)).toBe(true);
    expect(graph.externalNodes.some((n) => n.name === 'sw2')).toBe(true);
  });

});

describe('opposite LLDP and CDP reports', () => {
  const devices = [dev(1, 'core', '192.0.2.1'), dev(2, 'edge', '192.0.2.2'), dev(3, 'other', '192.0.2.3')];
  const lldp = (over: Partial<LinkRow> = {}) => link({
    from_device_id: 2, from_interface: 'ether5', to_device_id: 1, to_interface: 'bridge/ether9',
    link_type: 'lldp', discovered_by: 'cdp,lldp,mndp', stp_role: 'designated', ...over,
  });
  const cdp = (over: Partial<LinkRow> = {}) => link({
    from_device_id: 1, from_interface: 'ether9', to_device_id: 2, to_interface: 'lan/ether5',
    link_type: 'cdp', discovered_by: 'cdp,mndp', ...over,
  });

  it('keeps the LLDP cable and the blocked CDP end in either poll order', () => {
    const edge = lldp();
    const core = cdp({ stp_role: 'alternate', stp_state: 'blocking' });
    for (const reports of [[edge, core], [core, edge]]) {
      expect(buildTopology(devices, reports, []).links).toEqual([
        { ...edge, stp_role: 'alternate', stp_state: 'blocking' },
      ]);
    }
    expect(edge.stp_role).toBe('designated');
  });

  it('draws one designated cable when both ends report the same role', () => {
    const edge = lldp();
    const core = cdp({ stp_role: 'designated' });
    expect(buildTopology(devices, [core, edge], []).links).toEqual([edge]);
  });

  it('pairs each of two parallel cables with its own reverse report', () => {
    const a = lldp();
    const b = lldp({ from_interface: 'ether6', to_interface: 'ether10' });
    const reverse = cdp({ from_interface: 'ether10', to_interface: 'ether6', stp_role: 'root' });
    const graph = buildTopology(devices, [reverse, a, cdp(), b], []);
    expect(graph.links).toEqual([a, { ...b, stp_role: 'root', root_end: 'to' }]);
  });

  it.each([
    ['different device', { from_device_id: 3 }],
    ['different near port', { from_interface: 'ether10' }],
    ['different far port', { to_interface: 'lan/ether6' }],
    ['missing near port', { from_interface: null }],
    ['missing far port', { to_interface: null }],
    ['empty port after bridge', { to_interface: 'lan/' }],
    ['MNDP only', { link_type: 'mndp', discovered_by: 'mndp' }],
  ] as const)('keeps separate reports with %s', (_, change) => {
    expect(buildTopology(devices, [lldp(), cdp(change)], []).links).toHaveLength(2);
  });

  it('requires a known far port on the LLDP report too', () => {
    expect(buildTopology(devices, [lldp({ to_interface: null }), cdp()], []).links).toHaveLength(2);
  });

  it('does not shorten two different local port names to their last component', () => {
    const reports = [lldp({ to_interface: 'Gi1/0/1' }), cdp({ from_interface: 'Gi2/0/1' })];
    expect(buildTopology(devices, reports, []).links).toHaveLength(2);
  });

  it('does not transfer a blocked role from a flooded CDP port', () => {
    const edge = lldp();
    const reports = [edge, cdp({ stp_role: 'alternate' }), cdp({ to_device_id: 3 })];
    expect(buildTopology(devices, reports, []).links).toEqual([edge]);
  });
});

describe('buildTopology LLDP port names', () => {
  it('merges a pair whose far-end port is reported as bridge/port', () => {
    const graph = buildTopology([dev(1, 'a', '10.0.0.1'), dev(7, 'b', '10.0.0.7')], [
      link({ from_device_id: 1, from_interface: 'sfp28-2', to_device_id: 7, to_interface: 'bridge/sfp28-2', link_type: 'lldp' }),
      link({ from_device_id: 7, from_interface: 'sfp28-2', to_device_id: 1, to_interface: 'bridge/sfp28-2', link_type: 'lldp' }),
    ], []);
    expect(graph.links).toHaveLength(1);
  });
});

describe('spanning-tree role of a merged cable (#147)', () => {
  const devices = [dev(1, 'core', '10.0.0.1'), dev(2, 'access', '10.0.0.2')];
  it('keeps a blocked port reported by the end that is merged away', () => {
    const g = buildTopology(devices, [
      link({ link_type: 'lldp', from_device_id: 1, to_device_id: 2, from_interface: 'sfp9', to_interface: 'sfp2', stp_role: 'designated' }),
      link({ link_type: 'lldp', from_device_id: 2, to_device_id: 1, from_interface: 'sfp2', to_interface: 'sfp9', stp_role: 'alternate', stp_state: 'blocking' }),
    ], [], []);
    const lldp = g.links.filter((l) => l.link_type === 'lldp');
    expect(lldp).toHaveLength(1);
    expect(lldp[0]).toMatchObject({ stp_role: 'alternate', stp_state: 'blocking' });
  });
  it('shows the uplink end of a forwarding cable', () => {
    const g = buildTopology(devices, [
      link({ link_type: 'lldp', from_device_id: 1, to_device_id: 2, from_interface: 'sfp2', to_interface: 'sfp1', stp_role: 'designated' }),
      link({ link_type: 'lldp', from_device_id: 2, to_device_id: 1, from_interface: 'sfp1', to_interface: 'sfp2', stp_role: 'root' }),
    ], [], []);
    expect(g.links.filter((l) => l.link_type === 'lldp')[0].stp_role).toBe('root');
  });
  it('says which end the root port is on, since the row keeps the lower id as from', () => {
    const merged = (rootFrom: number) => buildTopology(devices, [
      link({ link_type: 'lldp', from_device_id: 1, to_device_id: 2, from_interface: 'sfp2', to_interface: 'sfp1', stp_role: rootFrom === 1 ? 'root' : 'designated' }),
      link({ link_type: 'lldp', from_device_id: 2, to_device_id: 1, from_interface: 'sfp1', to_interface: 'sfp2', stp_role: rootFrom === 2 ? 'root' : 'designated' }),
    ], [], []).links.filter((l) => l.link_type === 'lldp')[0];
    expect(merged(2)).toMatchObject({ from_device_id: 1, stp_role: 'root', root_end: 'to' });
    expect(merged(1)).toMatchObject({ from_device_id: 1, stp_role: 'root', root_end: 'from' });
  });
});

describe('no shared segments (#147)', () => {
  const devices = [dev(1, 'core', '10.0.0.1'), dev(2, 'sw', '10.0.0.2')];
  it('draws nothing for a port where MNDP sees half the LAN, and lists no stray neighbours', () => {
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_mac: 'AA:00:00:00:00:01', neighbor_identity: 'a' }),
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_mac: 'AA:00:00:00:00:02', neighbor_identity: 'b' }),
      link({ from_device_id: 1, from_interface: 'ether1', neighbor_mac: 'AA:00:00:00:00:03', neighbor_identity: 'c' }),
    ], [], []);
    expect(g.links).toHaveLength(0);
    expect(g.externalNodes).toHaveLength(0);
    expect(g.segConns).toHaveLength(0);
  });
  it('still draws a port with a single MNDP neighbour', () => {
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether5', neighbor_mac: 'AA:00:00:00:00:09', neighbor_identity: 'printer-switch' }),
    ], [], []);
    expect(g.links).toHaveLength(1);
    expect(g.externalNodes.map((n) => n.name)).toEqual(['printer-switch']);
  });
});

// Discussion #85: RouterOS bridges forward LLDP, so an AP heard a new switch
// through the router as if cabled to it.
describe('an unmanaged neighbour heard through the network', () => {
  const devices = [dev(1, 'router', '10.0.0.1'), dev(2, 'ap', '10.0.0.2')];
  const sw = { neighbor_mac: 'AA:BB:CC:00:00:01', neighbor_identity: 'new-switch', link_type: 'lldp' };
  // The AP's ether1 is its uplink: it also hears the router.
  const apUplink = link({ from_device_id: 2, from_interface: 'ether1', to_device_id: 1, to_interface: 'ether3', link_type: 'lldp' });
  const routerToAp = link({ from_device_id: 1, from_interface: 'ether3', to_device_id: 2, to_interface: 'ether1', link_type: 'lldp' });
  const drawnTo = (g: ReturnType<typeof buildTopology>) =>
    g.links.filter((l) => l.neighbor_identity === 'new-switch').map((l) => `${l.from_device_id}:${l.from_interface}`);

  it('keeps the cable and drops the uplink sighting of the same switch port', () => {
    const g = buildTopology(devices, [
      apUplink, routerToAp,
      link({ ...sw, from_device_id: 1, from_interface: 'ether5', to_interface: 'port24' }),
      link({ ...sw, from_device_id: 2, from_interface: 'ether1', to_interface: 'port24' }),
    ], []);
    expect(drawnTo(g)).toEqual(['1:ether5']);
  });

  it('leaves both when they name different ports of the switch: both can be cables', () => {
    const g = buildTopology(devices, [
      apUplink, routerToAp,
      link({ ...sw, from_device_id: 1, from_interface: 'ether5', to_interface: 'Port 5' }),
      link({ ...sw, from_device_id: 2, from_interface: 'ether1', to_interface: 'Port 6' }),
    ], []);
    expect(drawnTo(g).sort()).toEqual(['1:ether5', '2:ether1']);
  });

  it('leaves both when it cannot tell (both on edge ports, or both on uplinks)', () => {
    const edges = buildTopology(devices, [
      link({ ...sw, from_device_id: 1, from_interface: 'ether5', to_interface: 'port24' }),
      link({ ...sw, from_device_id: 2, from_interface: 'ether7', to_interface: 'port24' }),
    ], []);
    expect(drawnTo(edges)).toHaveLength(2);
    const uplinks = buildTopology(devices, [
      apUplink, routerToAp,
      link({ ...sw, from_device_id: 1, from_interface: 'ether3', to_interface: 'port24' }),
      link({ ...sw, from_device_id: 2, from_interface: 'ether1', to_interface: 'port24' }),
    ], []);
    expect(drawnTo(uplinks)).toHaveLength(2);
  });

  it('compares the port, not a bridge prefix', () => {
    const g = buildTopology(devices, [
      apUplink, routerToAp,
      link({ ...sw, from_device_id: 1, from_interface: 'ether5', to_interface: 'bridge/port24' }),
      link({ ...sw, from_device_id: 2, from_interface: 'ether1', to_interface: 'port24' }),
    ], []);
    expect(drawnTo(g)).toEqual(['1:ether5']);
  });
});

// #367: a device heard over MNDP or CDP on a port where LLDP names another
// neighbour is behind that neighbour, not cabled to the port.
describe('a device heard through the neighbour LLDP names on that port', () => {
  const pairs = (g: ReturnType<typeof buildTopology>) =>
    g.links.map((l) => [l.from_device_id, l.to_device_id ?? l.neighbor_identity].join('-')).sort();

  it('draws router-switch-AP, not router-AP (RB5009 → CRS328 → wAP)', () => {
    const devices = [dev(1, 'R1', '10.0.0.1'), dev(2, 'SW', '10.0.0.2'), dev(3, 'WAP', '10.0.0.3')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether2', to_device_id: 2, to_interface: 'ether24', link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'ether2', to_device_id: 3, to_interface: 'bridge/ether1', link_type: 'mndp' }),
      link({ from_device_id: 2, from_interface: 'ether5', to_device_id: 3, to_interface: 'ether1', link_type: 'lldp' }),
    ], []);
    expect(pairs(g)).toEqual(['1-2', '2-3']);
  });

  it('draws no cable between two devices that hear each other through unmanaged switches', () => {
    // The lab: AP4 is on TOR, TEST on STUDIO; both also hear the core switches over CDP.
    const devices = [dev(1, 'core', '10.0.0.1'), dev(2, 'big', '10.0.0.2'), dev(3, 'ap4', '10.0.0.3'), dev(4, 'test', '10.0.0.4')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'sfp2', to_device_id: 2, to_interface: 'sfp2', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'sfp2', to_device_id: 1, to_interface: 'sfp2', link_type: 'lldp' }),
      link({ from_device_id: 3, from_interface: 'ether2', neighbor_mac: 'AA:00:00:00:00:13', neighbor_identity: 'TOR', to_interface: 'Port 13', link_type: 'lldp' }),
      link({ from_device_id: 3, from_interface: 'ether2', to_device_id: 1, link_type: 'cdp' }),
      link({ from_device_id: 3, from_interface: 'ether2', to_device_id: 2, link_type: 'cdp' }),
      link({ from_device_id: 3, from_interface: 'ether2', to_device_id: 4, link_type: 'cdp' }),
      link({ from_device_id: 4, from_interface: 'ether1', neighbor_mac: 'AA:00:00:00:00:05', neighbor_identity: 'STUDIO', to_interface: 'Port 5', link_type: 'lldp' }),
      link({ from_device_id: 4, from_interface: 'ether1', to_device_id: 1, link_type: 'cdp' }),
      link({ from_device_id: 4, from_interface: 'ether1', to_device_id: 2, link_type: 'cdp' }),
      link({ from_device_id: 4, from_interface: 'ether1', to_device_id: 3, link_type: 'cdp' }),
    ], []);
    expect(pairs(g)).toEqual(['1-2', '3-TOR', '4-STUDIO']);
  });

  it('still draws a port whose only neighbour was heard over MNDP', () => {
    const devices = [dev(1, 'R1', '10.0.0.1'), dev(2, 'WAP', '10.0.0.2')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether3', to_device_id: 2, link_type: 'mndp' }),
    ], []);
    expect(pairs(g)).toEqual(['1-2']);
  });
});

// #367: a computer whose network card sends LLDP has no system name and no
// capabilities; the map groups those under their switch.
describe('neighbours that are end hosts', () => {
  it('marks a neighbour with no name and no capabilities as a host', () => {
    const devices = [dev(1, 'ASW', '10.0.0.1')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether3', neighbor_mac: '00:E0:4C:00:00:01', link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'ether4', neighbor_mac: '00:E0:4C:00:00:02', neighbor_address: '10.0.0.50', link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'ether5', neighbor_mac: 'AA:00:00:00:00:03', neighbor_identity: 'AP-2F', neighbor_caps: 'bridge,wlan-ap', link_type: 'lldp' }),
      link({ from_device_id: 1, from_interface: 'ether6', neighbor_mac: 'AA:00:00:00:00:04', neighbor_caps: 'bridge', link_type: 'lldp' }),
    ], []);
    const byMac = Object.fromEntries(g.externalNodes.map((n) => [n.mac, n.host]));
    expect(byMac).toEqual({
      '00:E0:4C:00:00:01': true, '00:E0:4C:00:00:02': true,
      'AA:00:00:00:00:03': false, 'AA:00:00:00:00:04': false,
    });
    // The links table goes by the same rule (#750).
    const nodeOf = Object.fromEntries(g.externalNodes.map((n) => [n.mac, n.id]));
    expect(Object.fromEntries(g.links.map((l) => [l.neighbor_mac, l.host_id]))).toEqual({
      '00:E0:4C:00:00:01': nodeOf['00:E0:4C:00:00:01'], '00:E0:4C:00:00:02': nodeOf['00:E0:4C:00:00:02'],
      'AA:00:00:00:00:03': undefined, 'AA:00:00:00:00:04': undefined,
    });
  });

  it('is not a host if any sighting gave a name', () => {
    const devices = [dev(1, 'ASW1', '10.0.0.1'), dev(2, 'ASW2', '10.0.0.2')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether3', neighbor_mac: 'AA:00:00:00:00:09', link_type: 'lldp' }),
      link({ from_device_id: 2, from_interface: 'ether7', neighbor_mac: 'AA:00:00:00:00:09', neighbor_identity: 'printer-3f', link_type: 'mndp' }),
    ], []);
    expect(g.externalNodes).toHaveLength(1);
    expect(g.externalNodes[0].host).toBe(false);
    expect(g.links.some((l) => l.host_id)).toBe(false);
  });

  it('carries the LLDP system description, from whichever sighting had one', () => {
    // A Cisco 9120 whose platform is only "Cisco" (#367).
    const devices = [dev(1, 'ASW1', '10.0.0.1'), dev(2, 'ASW2', '10.0.0.2')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'ether3', neighbor_mac: 'AA:00:00:00:00:91', neighbor_identity: '9120AX', neighbor_platform: 'Cisco', neighbor_caps: 'bridge', link_type: 'cdp' }),
      link({ from_device_id: 2, from_interface: 'ether3', neighbor_mac: 'AA:00:00:00:00:91', neighbor_identity: '9120AX', neighbor_platform: 'Cisco', neighbor_caps: 'bridge', link_type: 'lldp',
        neighbor_description: 'Cisco AP Software, C9120AXI-B Software (AP1G6A), Version 17.9.4a' }),
    ], []);
    expect(g.externalNodes).toHaveLength(1);
    expect(g.externalNodes[0].description).toMatch(/^Cisco AP Software/);
  });

  it('passes the reporting port\'s interface type through', () => {
    const devices = [dev(1, 'R1', '10.0.0.1'), dev(2, 'R2', '10.0.0.2')];
    const g = buildTopology(devices, [
      link({ from_device_id: 1, from_interface: 'vlan10', to_device_id: 2, link_type: 'cdp', from_interface_type: 'vlan' }),
    ], []);
    expect(g.links[0].from_interface_type).toBe('vlan');
  });
});

describe('ports, not VLAN interfaces, at both ends (#676)', () => {
  const devices = [dev(1, 'R1', '10.0.0.1'), dev(2, 'R2', '10.0.0.2')];
  it('gives the far end the port its own device worked out', () => {
    for (const type of ['mndp', 'lldp']) {
      const g = buildTopology(devices, [
        link({ link_type: type, from_device_id: 1, to_device_id: 2, from_interface: 'ether5', from_interface_via: 'VLAN10_Server', to_interface: 'L3-VLAN10_Server' }),
        link({ link_type: type, from_device_id: 2, to_device_id: 1, from_interface: 'sfp1', from_interface_via: 'L3-VLAN10_Server', to_interface: 'VLAN10_Server' }),
      ], [], []);
      const ends = g.links.map((l) => `${l.from_interface}>${l.to_interface}`).sort();
      expect([type, ends]).toEqual([type, type === 'lldp' ? ['ether5>sfp1'] : ['ether5>sfp1', 'sfp1>ether5']]);
    }
  });
  it('keeps the reported name where the far end has no report of its own', () => {
    const g = buildTopology(devices, [
      link({ from_device_id: 1, to_device_id: 2, from_interface: 'ether5', from_interface_via: 'VLAN10_Server', to_interface: 'L3-VLAN10_Server' }),
    ], [], []);
    expect(g.links[0]).toMatchObject({ from_interface: 'ether5', to_interface: 'L3-VLAN10_Server' });
  });
});
