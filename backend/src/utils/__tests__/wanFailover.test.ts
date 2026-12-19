import {
  parseWanFailover, planWanFailover, planWanFailoverRemoval, activeUplink, uplinkTransition, routeInterface,
  hasFailoverItems, WF_COMMENT, type WfInput, type WfLive,
} from '../wanFailover';
import { describeWrite } from '../changePreview';

type Row = Record<string, string>;

const input = (over: Partial<WfInput> = {}): WfInput => ({
  mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1', backupGateway: '',
  probes: ['1.1.1.1', '9.9.9.9'], backupDistance: 10, ...over,
});

/** A router on fiber (ether1, static) with an LTE modem (lte1), as most branch sites look. */
const live = (over: Partial<WfLive> = {}): WfLive => ({
  rosMajor: 7,
  interfaces: [
    { name: 'ether1', type: 'ether', running: 'true', disabled: 'false' },
    { name: 'ether2', type: 'ether', running: 'true', disabled: 'false' },
    { name: 'lte1', type: 'lte', running: 'true', disabled: 'false' },
    { name: 'bridge', type: 'bridge', running: 'true', disabled: 'false' },
  ],
  addresses: [
    { address: '192.0.2.2/24', interface: 'ether1', 'actual-interface': 'ether1', disabled: 'false' },
    { address: '198.51.100.20/32', interface: 'lte1', 'actual-interface': 'lte1', disabled: 'false', dynamic: 'true' },
    { address: '192.168.88.1/24', interface: 'bridge', 'actual-interface': 'bridge', disabled: 'false' },
  ],
  routes: [
    { '.id': '*1', 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1', 'immediate-gw': '192.0.2.1%ether1', distance: '1', 'routing-table': 'main', active: 'true', disabled: 'false', dynamic: 'false', comment: 'isp' },
  ],
  dhcpClients: [],
  pppoeClients: [],
  nat: [],
  lists: [{ '.id': '*2000010', name: 'LAN' }],
  members: [{ '.id': '*1', list: 'LAN', interface: 'bridge', disabled: 'false' }],
  bridgePorts: [{ interface: 'ether2', bridge: 'bridge', disabled: 'false' }],
  dnsServers: [],
  ...over,
});

/** The plan's writes as RouterOS terminal commands, the way Review changes shows them. */
const cli = (steps: { command: string; params: Row }[]) => steps.map((s) => describeWrite('r', s.command, s.params, null).cli);

describe('parseWanFailover (#654)', () => {
  const ok = { mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1', backupGateway: '', probes: ['1.1.1.1'] };

  it('takes a complete form, with the default backup distance', () => {
    expect(parseWanFailover(ok)).toEqual({ input: { ...ok, probes: ['1.1.1.1'], backupDistance: 10 } });
  });

  it.each([
    [{ mainInterface: '' }, 'mainInterface', /main uplink/],
    [{ backupInterface: 'ether1' }, 'backupInterface', /different interfaces/],
    [{ mainGateway: '192.0.2' }, 'mainGateway', /isn't a gateway address/],
    [{ backupGateway: '224.0.0.1' }, 'backupGateway', /isn't a gateway address/],
    [{ backupGateway: '192.0.2.1' }, 'backupGateway', /gateways must be different/],
    [{ probes: [] }, 'probes', /at least one/],
    [{ probes: ['1.1.1.1', '9.9.9.9', '8.8.8.8'] }, 'probes', /At most 2/],
    [{ probes: ['127.0.0.1'] }, 'probes', /can ping/],
    [{ probes: ['192.0.2.1'] }, 'probes', /is a gateway/],
    [{ probes: ['1.1.1.1', '1.1.1.1'] }, 'probes', /must be different/],
    [{ probes: ['1.1.1.1', '9.9.9.9'], backupDistance: 2 }, 'backupDistance', /from 3 to 250/],
    [{ backupDistance: 'ten' }, 'backupDistance', /whole number/],
  ])('refuses %j', (over, field, msg) => {
    const r = parseWanFailover({ ...ok, ...over });
    expect(r).toEqual({ error: expect.stringMatching(msg), field });
  });

  it('answers any body without throwing', () => {
    for (const b of [null, undefined, 1, 'x', [], { probes: 'x' }, { probes: [1, null] }]) {
      expect('error' in parseWanFailover(b)).toBe(true);
    }
  });
});

describe('planWanFailover (#654)', () => {
  it('writes the recursive routes, the backup, NAT and the WAN list, then switches off the plain default route', () => {
    const plan = planWanFailover(input(), live());
    expect(plan.problems).toEqual([]);
    expect(cli(plan.steps)).toEqual([
      '/interface list add name=WAN comment="mtm wan-failover wan-list"',
      '/interface list member add list=WAN interface=ether1 comment="mtm wan-failover wan-list"',
      '/interface list member add list=WAN interface=lte1 comment="mtm wan-failover wan-list"',
      '/ip firewall nat add chain=srcnat out-interface=lte1 action=masquerade comment="mtm wan-failover nat"',
      '/ip route add dst-address=0.0.0.0/0 gateway=lte1 distance=10 comment="mtm wan-failover backup"',
      '/ip route add dst-address=1.1.1.1/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"',
      '/ip route add dst-address=9.9.9.9/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"',
      '/ip route add dst-address=0.0.0.0/0 gateway=1.1.1.1 check-gateway=ping target-scope=11 distance=1 comment="mtm wan-failover main"',
      '/ip route add dst-address=0.0.0.0/0 gateway=9.9.9.9 check-gateway=ping target-scope=11 distance=2 comment="mtm wan-failover main"',
      '/ip route set *1 disabled=yes',
    ]);
    expect(plan.disables).toEqual([{ id: '*1', gateway: '192.0.2.1', distance: '1' }]);
  });

  it('plans nothing once it is in place', () => {
    const now = live({
      lists: [{ '.id': '*2000010', name: 'LAN' }, { '.id': '*2000011', name: 'WAN', comment: WF_COMMENT.list }],
      members: [
        { '.id': '*1', list: 'LAN', interface: 'bridge' },
        { '.id': '*2', list: 'WAN', interface: 'ether1', comment: WF_COMMENT.list },
        { '.id': '*3', list: 'WAN', interface: 'lte1', comment: WF_COMMENT.list },
      ],
      nat: [{ '.id': '*4', chain: 'srcnat', action: 'masquerade', 'out-interface': 'lte1', comment: WF_COMMENT.nat }],
      routes: [
        { '.id': '*1', 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1', distance: '1', disabled: 'true', comment: 'isp' },
        { '.id': '*5', 'dst-address': '0.0.0.0/0', gateway: 'lte1', distance: '10', comment: WF_COMMENT.backup },
        { '.id': '*6', 'dst-address': '1.1.1.1/32', gateway: '192.0.2.1', scope: '10', comment: WF_COMMENT.probe },
        { '.id': '*7', 'dst-address': '9.9.9.9/32', gateway: '192.0.2.1', scope: '10', comment: WF_COMMENT.probe },
        { '.id': '*8', 'dst-address': '0.0.0.0/0', gateway: '1.1.1.1', 'check-gateway': 'ping', 'target-scope': '11', distance: '1', comment: WF_COMMENT.main },
        { '.id': '*9', 'dst-address': '0.0.0.0/0', gateway: '9.9.9.9', 'check-gateway': 'ping', 'target-scope': '11', distance: '2', comment: WF_COMMENT.main },
      ],
    });
    const plan = planWanFailover(input(), now);
    expect(plan.problems).toEqual([]);
    expect(plan.steps).toEqual([]);
    expect(hasFailoverItems(now)).toBe(true);

    // Edit: one probe, a farther backup. MTM's own items change in place; the spare probe goes.
    const edit = planWanFailover(input({ probes: ['9.9.9.9'], backupDistance: 20 }), now);
    expect(cli(edit.steps)).toEqual([
      '/ip route set *5 gateway=lte1 distance=20 disabled=no',
      '/ip route set *9 gateway=9.9.9.9 check-gateway=ping target-scope=11 distance=1 disabled=no',
      '/ip route remove *8',
      '/ip route remove *6',
    ]);
  });

  it('uses the default WAN masquerade where the backup joins WAN, and a gateway address for an Ethernet LTE unit', () => {
    const plan = planWanFailover(input({ backupInterface: 'ether3', backupGateway: '198.51.100.1' }), live({
      interfaces: [...live().interfaces, { name: 'ether3', type: 'ether', running: 'true' }],
      addresses: [...live().addresses, { address: '198.51.100.2/24', interface: 'ether3' }],
      lists: [{ '.id': '*a', name: 'WAN', comment: 'defconf' }],
      members: [{ '.id': '*1', list: 'WAN', interface: 'ether1', comment: 'defconf' }],
      nat: [{ '.id': '*2', chain: 'srcnat', action: 'masquerade', 'out-interface-list': 'WAN', comment: 'defconf: masquerade' }],
    }));
    expect(plan.problems).toEqual([]);
    expect(cli(plan.steps)).toEqual([
      '/interface list member add list=WAN interface=ether3 comment="mtm wan-failover wan-list"',
      '/ip route add dst-address=0.0.0.0/0 gateway=198.51.100.1 distance=10 comment="mtm wan-failover backup"',
      '/ip route add dst-address=1.1.1.1/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"',
      '/ip route add dst-address=9.9.9.9/32 gateway=192.0.2.1 scope=10 comment="mtm wan-failover probe"',
      '/ip route add dst-address=0.0.0.0/0 gateway=1.1.1.1 check-gateway=ping target-scope=11 distance=1 comment="mtm wan-failover main"',
      '/ip route add dst-address=0.0.0.0/0 gateway=9.9.9.9 check-gateway=ping target-scope=11 distance=2 comment="mtm wan-failover main"',
      '/ip route set *1 disabled=yes',
    ]);
    expect(plan.warnings).toEqual([]);
  });

  it('refuses a main uplink that gets its gateway by DHCP, saying why', () => {
    const plan = planWanFailover(input(), live({ dhcpClients: [{ interface: 'ether1', disabled: 'false', 'add-default-route': 'yes', 'default-route-distance': '1' }] }));
    expect(plan.steps).toEqual([]);
    expect(plan.problems.join(' ')).toMatch(/ether1 gets its address and gateway by DHCP.*static address/);
  });

  it('refuses a PPPoE main uplink that adds a competing default route, and takes one that waits behind the backup', () => {
    const pppoe = (dist: string) => live({
      interfaces: [...live().interfaces, { name: 'pppoe-out1', type: 'pppoe-out', running: 'true' }],
      pppoeClients: [{ name: 'pppoe-out1', disabled: 'false', 'add-default-route': 'yes', 'default-route-distance': dist }],
      routes: [{ '.id': '*d', 'dst-address': '0.0.0.0/0', gateway: 'pppoe-out1', 'immediate-gw': 'pppoe-out1', distance: dist, active: 'true', dynamic: 'true' }],
    });
    const i = input({ mainInterface: 'pppoe-out1', mainGateway: '' });
    expect(planWanFailover(i, pppoe('1')).problems.join(' ')).toMatch(/default route distance above 10/);
    const ok = planWanFailover(i, pppoe('20'));
    expect(ok.problems).toEqual([]);
    expect(cli(ok.steps)).toContain('/ip route add dst-address=1.1.1.1/32 gateway=pppoe-out1 scope=10 comment="mtm wan-failover probe"');
  });

  it('refuses an LTE default route that ties with the main uplink', () => {
    const plan = planWanFailover(input(), live({
      routes: [...live().routes, { '.id': '*l', 'dst-address': '0.0.0.0/0', gateway: 'lte1', 'immediate-gw': 'lte1', distance: '2', active: 'false', dynamic: 'true' }],
    }));
    expect(plan.problems.join(' ')).toMatch(/lte1 adds its own default route with distance 2/);
    // With one probe the main route is at 1 only, so the APN's default of 2 is fine.
    expect(planWanFailover(input({ probes: ['1.1.1.1'] }), live({
      routes: [...live().routes, { '.id': '*l', 'dst-address': '0.0.0.0/0', gateway: 'lte1', 'immediate-gw': 'lte1', distance: '2', dynamic: 'true' }],
    })).problems).toEqual([]);
  });

  it.each([
    ['RouterOS 6', input(), { rosMajor: 6 }, /needs RouterOS 7/],
    ['a missing interface', input({ backupInterface: 'lte9' }), {}, /no interface lte9/],
    ['a bridge port', input({ backupInterface: 'ether2', backupGateway: '198.51.100.1' }), {}, /port of the bridge bridge/],
    ['a gateway off the link', input({ mainGateway: '203.0.113.1' }), {}, /isn't on ether1's network/],
    ['the router\'s own address', input({ mainGateway: '192.0.2.2' }), {}, /router's own address/],
    ['an Ethernet port as its own gateway', input({ mainGateway: '' }), {}, /Ethernet-type interface/],
    ['a probe on a connected network', input({ probes: ['192.168.88.50'] }), {}, /directly connected/],
    ['a probe with a route of its own', input(), { routes: [...live().routes, { '.id': '*p', 'dst-address': '1.1.1.1/32', gateway: '192.0.2.1' }] }, /already a route to 1.1.1.1\/32/],
    ['another default route', input(), { routes: [...live().routes, { '.id': '*o', 'dst-address': '0.0.0.0/0', gateway: '10.9.9.9', 'immediate-gw': '10.9.9.9%ether9', distance: '5' }] }, /goes through neither uplink/],
  ] as [string, WfInput, Partial<WfLive>, RegExp][])('refuses %s', (_name, i, over, msg) => {
    const plan = planWanFailover(i, live(over));
    expect(plan.problems.join(' ')).toMatch(msg);
    expect(plan.steps).toEqual([]);
  });

  it('warns about a probe the router uses for DNS', () => {
    expect(planWanFailover(input(), live({ dnsServers: ['1.1.1.1'] })).warnings.join(' ')).toMatch(/1.1.1.1 is one of the router's DNS servers/);
  });

  it('leaves routes in other tables alone', () => {
    const plan = planWanFailover(input(), live({ routes: [...live().routes, { '.id': '*v', 'dst-address': '0.0.0.0/0', gateway: '10.9.9.9', 'routing-table': 'guest', distance: '1' }] }));
    expect(plan.problems).toEqual([]);
    expect(plan.disables.map((d) => d.id)).toEqual(['*1']);
  });
});

describe('planWanFailoverRemoval (#654)', () => {
  const installed = live({
    lists: [{ '.id': '*w', name: 'WAN', comment: WF_COMMENT.list }],
    members: [{ '.id': '*m1', list: 'WAN', interface: 'ether1', comment: WF_COMMENT.list }, { '.id': '*m2', list: 'WAN', interface: 'lte1', comment: WF_COMMENT.list }],
    nat: [{ '.id': '*n', chain: 'srcnat', action: 'masquerade', 'out-interface': 'lte1', comment: WF_COMMENT.nat }],
    routes: [
      { '.id': '*1', 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1', distance: '1', disabled: 'true', comment: 'isp' },
      { '.id': '*5', 'dst-address': '0.0.0.0/0', gateway: 'lte1', distance: '10', comment: WF_COMMENT.backup },
      { '.id': '*6', 'dst-address': '1.1.1.1/32', gateway: '192.0.2.1', comment: WF_COMMENT.probe },
      { '.id': '*8', 'dst-address': '0.0.0.0/0', gateway: '1.1.1.1', distance: '1', comment: WF_COMMENT.main },
    ],
  });

  it('switches the old default route back on first, then removes what setup added', () => {
    const plan = planWanFailoverRemoval(installed, input(), [{ id: '*1', gateway: '192.0.2.1', distance: '1' }]);
    expect(cli(plan.steps)).toEqual([
      '/ip route set *1 disabled=no',
      '/ip route remove *8',
      '/ip route remove *5',
      '/ip route remove *6',
      '/ip firewall nat remove *n',
      '/interface list member remove *m1',
      '/interface list member remove *m2',
      '/interface list remove *w',
    ]);
  });

  it('adds a plain default route when there was none to put back', () => {
    const plan = planWanFailoverRemoval({ ...installed, routes: installed.routes.filter((r) => r['.id'] !== '*1') }, input(), []);
    expect(cli(plan.steps)[0]).toBe('/ip route add dst-address=0.0.0.0/0 gateway=192.0.2.1');
  });

  it('finds a switched-off route by gateway when its id changed, and keeps a list others use', () => {
    const plan = planWanFailoverRemoval({
      ...installed,
      routes: installed.routes.map((r) => (r['.id'] === '*1' ? { ...r, '.id': '*99' } : r)),
      members: [...installed.members, { '.id': '*m3', list: 'WAN', interface: 'ether5' }],
    }, input(), [{ id: '*1', gateway: '192.0.2.1', distance: '1' }]);
    expect(cli(plan.steps)[0]).toBe('/ip route set *99 disabled=no');
    expect(cli(plan.steps)).not.toContain('/interface list remove *w');
  });
});

describe('active uplink from the route table (#654)', () => {
  const cfg = { mainInterface: 'ether1', backupInterface: 'lte1', mainGateway: '192.0.2.1', backupGateway: '' };
  const r = (o: Row): Row => ({ 'dst-address': '0.0.0.0/0', 'routing-table': 'main', active: 'false', disabled: 'false', ...o });

  it('names MTM\'s own routes by their comment', () => {
    expect(activeUplink([r({ gateway: '1.1.1.1', distance: '1', active: 'true', comment: WF_COMMENT.main }), r({ gateway: 'lte1', distance: '10', comment: WF_COMMENT.backup })], cfg).state).toBe('main');
    expect(activeUplink([r({ gateway: '1.1.1.1', distance: '1', comment: WF_COMMENT.main }), r({ gateway: 'lte1', distance: '10', active: 'true', comment: WF_COMMENT.backup })], cfg).state).toBe('backup');
  });

  it('names any other route by the interface it leaves through', () => {
    expect(activeUplink([r({ gateway: '10.64.0.1', 'immediate-gw': '10.64.0.1%lte1', distance: '2', active: 'true', dynamic: 'true' })], cfg).state).toBe('backup');
    expect(activeUplink([r({ gateway: '192.0.2.1', distance: '1', active: 'true' })], cfg).state).toBe('main');
    expect(activeUplink([r({ gateway: '10.9.9.9', 'immediate-gw': '10.9.9.9%wg0', active: 'true' })], cfg).state).toBe('other');
    expect(activeUplink([r({ gateway: '1.1.1.1', comment: WF_COMMENT.main }), r({ gateway: 'lte1', disabled: 'true', active: 'true' })], cfg).state).toBe('none');
    expect(activeUplink([r({ gateway: 'lte1', 'routing-table': 'guest', active: 'true' })], cfg).state).toBe('none');
  });

  it('reads the leaving interface from immediate-gw, the gateway or the subnets', () => {
    expect(routeInterface({ 'immediate-gw': '192.0.2.1%ether1' })).toBe('ether1');
    expect(routeInterface({ gateway: 'pppoe-out1', 'immediate-gw': 'pppoe-out1' })).toBe('pppoe-out1');
    expect(routeInterface({ gateway: '192.0.2.1%ether1' })).toBe('ether1');
    expect(routeInterface({ gateway: '192.0.2.1@main' }, [{ address: '192.0.2.2/24', interface: 'ether1' }])).toBe('ether1');
    expect(routeInterface({ gateway: '203.0.113.9' }, [{ address: '192.0.2.2/24', interface: 'ether1' }])).toBeNull();
    expect(routeInterface({})).toBeNull();
  });

  it('raises wan_failover on the switch to backup and wan_recovered on the way back, once each', () => {
    expect(uplinkTransition('main', 'backup')).toEqual({ uplink: 'backup', event: 'wan_failover' });
    expect(uplinkTransition(null, 'backup')).toEqual({ uplink: 'backup', event: 'wan_failover' });
    expect(uplinkTransition('backup', 'backup')).toEqual({ uplink: 'backup', event: null });
    expect(uplinkTransition('backup', 'main')).toEqual({ uplink: 'main', event: 'wan_recovered' });
    expect(uplinkTransition('main', 'main')).toEqual({ uplink: 'main', event: null });
    expect(uplinkTransition(null, 'main')).toEqual({ uplink: 'main', event: null });
    // No default route for a moment, or one via something else: not a switch either way.
    expect(uplinkTransition('backup', 'none')).toEqual({ uplink: 'backup', event: null });
    expect(uplinkTransition('main', 'other')).toEqual({ uplink: 'main', event: null });
  });
});
