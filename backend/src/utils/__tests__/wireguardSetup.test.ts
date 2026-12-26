import { lockedChange, parseWgTunnel, planWgEnd, wgKeyPair, wgTunnelWarnings, type WgLive, type WgStep } from '../wireguardSetup';

type Row = Record<string, string>;

const empty = (): WgLive => ({
  interfaces: [], peers: [], nat: [], routes: [], ospfInstances: [], ospfAreas: [], ospfTemplates: [],
  addresses: [{ '.id': '*1', address: '203.0.113.1/24', interface: 'ether1' }, { '.id': '*2', address: '10.71.1.1/24', interface: 'bridge' }],
  filter: [
    { '.id': '*F1', chain: 'input', action: 'accept', 'connection-state': 'established,related' },
    { '.id': '*F2', chain: 'input', action: 'drop', 'in-interface-list': '!LAN' },
  ],
});

// The hub has a public address; the branch is behind NAT and connects to it.
const body = (over: Record<string, unknown> = {}) => ({
  name: 'branch-2', link: '172.31.254.0/30', routing: 'static',
  a: { deviceId: 1, name: 'Hub', subnets: ['10.71.1.0/24'], address: '203.0.113.1', port: 13231 },
  b: { deviceId: 2, name: 'Branch', subnets: ['10.72.1.0/24', '10.72.2.0/24'], address: '', port: 13231 },
  ...over,
});
function input(over: Record<string, unknown> = {}) {
  const r = parseWgTunnel(body(over));
  if ('error' in r) throw new Error(r.error);
  return r.input;
}
const keys = { own: 'cHJpdmF0ZS1rZXktb2YtdGhpcy1lbmQtMzItYnl0ZXM=', farPublic: 'cHVibGljLWtleS1vZi10aGUtb3RoZXItZW5kLTMyYnk=' };

/** The device after the steps, as RouterOS would print it, to plan again. */
function applied(live: WgLive, steps: WgStep[]): WgLive {
  const next = JSON.parse(JSON.stringify(live)) as WgLive;
  const menus: Record<string, keyof WgLive> = {
    '/interface/wireguard': 'interfaces', '/interface/wireguard/peers': 'peers', '/ip/address': 'addresses',
    '/ip/firewall/filter': 'filter', '/ip/firewall/nat': 'nat', '/routing/ospf/interface-template': 'ospfTemplates', '/ip/route': 'routes',
  };
  let n = 100;
  for (const s of steps) {
    const [, path, verb] = /^(.*)\/(add|set|remove)$/.exec(s.command)!;
    const rows = next[menus[path]] as Row[];
    if (verb === 'add') {
      const { 'place-before': before, 'private-key': _key, ...p } = s.params;
      const row: Row = { '.id': `*${n++}`, ...p };
      if (path === '/interface/wireguard') row['public-key'] = 'b3duLXB1YmxpYy1rZXk=';
      const at = before ? rows.findIndex((r) => r['.id'] === before) : -1;
      if (at >= 0) rows.splice(at, 0, row); else rows.push(row);
    } else if (verb === 'set') {
      Object.assign(rows.find((r) => r['.id'] === s.params['.id'])!, s.params);
    } else {
      rows.splice(rows.findIndex((r) => r['.id'] === s.params['.id']), 1);
    }
  }
  return next;
}

describe('wireguardSetup (#626)', () => {
  it('checks the form', () => {
    expect(parseWgTunnel(body({ name: 'Bad Name!' }))).toEqual({ error: expect.stringMatching(/^Name the tunnel/) });
    expect(parseWgTunnel(body({ a: { ...body().a, address: '' } }))).toEqual({ error: expect.stringMatching(/both behind NAT/) });
    expect(parseWgTunnel(body({ link: '172.31.254.0/29' }))).toEqual({ error: expect.stringMatching(/\/30 or \/31/) });
    expect(parseWgTunnel(body({ link: '10.71.1.0/30' }))).toEqual({ error: 'The link subnet 10.71.1.0/30 overlaps 10.71.1.0/24.' });
    expect(parseWgTunnel(body({ b: { ...body().b, subnets: ['10.71.0.0/16'] } }))).toEqual({ error: expect.stringMatching(/overlap/) });
    expect(parseWgTunnel(body({ b: { ...body().b, deviceId: 1 } }))).toEqual({ error: 'Choose two different devices.' });
    expect(input({ b: { ...body().b, port: '' } }).b.port).toBe(13231);
  });

  it('sets up the end with an address to listen, and the one behind NAT to connect with a keepalive', () => {
    const hub = planWgEnd('branch-2', input(), 'a', empty(), keys);
    expect(hub.problems).toEqual([]);
    expect(hub.steps.map((s) => s.description)).toEqual([
      'Add the WireGuard interface wg-branch-2, listening on UDP 13231',
      'Add 172.31.254.1/30 to wg-branch-2',
      'Add Branch as the peer on wg-branch-2; it connects from behind NAT',
      "Accept WireGuard (UDP 13231) before the input chain's first drop",
      'Route 10.72.1.0/24 through the tunnel, via 172.31.254.2',
      'Route 10.72.2.0/24 through the tunnel, via 172.31.254.2',
    ]);
    expect(hub.steps[0].params).toMatchObject({ name: 'wg-branch-2', 'listen-port': '13231', 'private-key': keys.own });
    expect(hub.steps[2].params).toEqual({
      interface: 'wg-branch-2', 'public-key': keys.farPublic, 'allowed-address': '172.31.254.2/32,10.72.1.0/24,10.72.2.0/24', comment: 'mtm wireguard branch-2',
    });
    expect(hub.steps[3].params['place-before']).toBe('*F2');

    const branch = planWgEnd('branch-2', input(), 'b', empty(), keys);
    const peer = branch.steps.find((s) => s.command === '/interface/wireguard/peers/add')!;
    expect(peer.params).toMatchObject({ 'endpoint-address': '203.0.113.1', 'endpoint-port': '13231', 'persistent-keepalive': '25s', 'allowed-address': '172.31.254.1/32,10.71.1.0/24' });
    // Nothing reaches the branch, so its firewall isn't opened.
    expect(branch.steps.some((s) => s.command.startsWith('/ip/firewall/filter'))).toBe(false);
  });

  it('plans nothing more once it is set up, and updates only what changed', () => {
    const live = applied(empty(), planWgEnd('branch-2', input(), 'b', empty(), keys).steps);
    // The interface is there now: no key needed, nothing to do.
    expect(planWgEnd('branch-2', input(), 'b', live, { own: null, farPublic: keys.farPublic }).steps).toEqual([]);
    const more = planWgEnd('branch-2', input({ a: { ...body().a, subnets: ['10.71.1.0/24', '10.71.9.0/24'] } }), 'b', live, { own: null, farPublic: keys.farPublic });
    expect(more.steps.map((s) => s.description)).toEqual([
      "Update the peer on wg-branch-2 (allowed-address)",
      'Route 10.71.9.0/24 through the tunnel, via 172.31.254.1',
    ]);
  });

  it('removes everything it made, routes first, and nothing else', () => {
    const live = applied(empty(), planWgEnd('branch-2', input(), 'a', empty(), keys).steps);
    live.peers.push({ '.id': '*X', interface: 'wg-roadwarrior', comment: 'laptop' });
    const gone = planWgEnd('branch-2', null, 'a', live);
    expect(gone.steps[0].description).toBe('Remove the route to 10.72.1.0/24 via 172.31.254.2');
    expect(gone.steps.at(-1)!.description).toBe('Remove the WireGuard interface wg-branch-2');
    const after = applied(live, gone.steps);
    expect(after.peers.map((p) => p['.id'])).toEqual(['*X']);
    expect(after.addresses).toEqual(empty().addresses);
    expect(after.filter).toEqual(empty().filter);
  });

  it('runs OSPF on the interface where the router has it, and says so where it hasn\'t', () => {
    const none = planWgEnd('branch-2', input({ routing: 'ospf' }), 'a', empty(), keys);
    expect(none.problems).toEqual(['Hub doesn\'t run OSPF. Set it up under Routing → OSPF first, or use static routes.']);
    const live = { ...empty(), ospfInstances: [{ '.id': '*O', name: 'default-v2' }], ospfAreas: [{ '.id': '*A1', name: 'office', 'area-id': '0.0.0.1' }, { '.id': '*A0', name: 'backbone', 'area-id': '0.0.0.0' }] };
    const ospf = planWgEnd('branch-2', input({ routing: 'ospf' }), 'a', live, keys);
    expect(ospf.problems).toEqual([]);
    expect(ospf.steps.find((s) => s.command === '/routing/ospf/interface-template/add')!.params).toEqual({ interfaces: 'wg-branch-2', area: 'backbone', type: 'ptp', comment: 'mtm wireguard branch-2' });
    expect(ospf.steps.find((s) => s.command === '/interface/wireguard/peers/add')!.params['allowed-address']).toBe('0.0.0.0/0');
    expect(ospf.steps.some((s) => s.command === '/ip/route/add')).toBe(false);
    expect(ospf.steps.find((s) => s.params.protocol === 'ospf')).toBeTruthy();
  });

  it('refuses a link subnet or port the device already uses, and a key it doesn\'t have', () => {
    const live = { ...empty(), addresses: [...empty().addresses, { '.id': '*3', address: '172.31.254.5/29', interface: 'vlan99' }],
      interfaces: [{ '.id': '*W', name: 'wg-other', 'listen-port': '13231' }] };
    expect(planWgEnd('branch-2', input(), 'a', live, keys).problems).toEqual([
      "The link subnet 172.31.254.0/30 overlaps 172.31.254.5/29 on Hub's vlan99. Choose another.",
      "Hub's wg-other already listens on UDP 13231. Choose another port.",
    ]);
    expect(planWgEnd('branch-2', input(), 'a', empty(), { own: null, farPublic: null }).problems).toEqual([
      "No key for Hub's new interface.",
      "Branch's public key isn't known yet: set up Branch first, or show the plan again.",
    ]);
  });

  it('leaves out of source NAT only where a rule would catch the tunnel', () => {
    const live = { ...empty(), nat: [{ '.id': '*N', chain: 'srcnat', action: 'masquerade' }] };
    const plan = planWgEnd('branch-2', input(), 'a', live, keys);
    expect(plan.steps.find((s) => s.command === '/ip/firewall/nat/add')!.params).toMatchObject({ action: 'accept', 'out-interface': 'wg-branch-2', 'place-before': '*N' });
    const wan = { ...empty(), nat: [{ '.id': '*N', chain: 'srcnat', action: 'masquerade', 'out-interface-list': 'WAN' }] };
    expect(planWgEnd('branch-2', input(), 'a', wan, keys).steps.some((s) => s.command.startsWith('/ip/firewall/nat'))).toBe(false);
  });

  it('lets a locked tunnel change only its networks', () => {
    expect(lockedChange(input(), input({ b: { ...body().b, subnets: ['10.72.1.0/24'] } }))).toBeNull();
    expect(lockedChange(input(), input({ link: '172.31.253.0/30' }))).toMatch(/locked/);
    expect(lockedChange(input(), input({ routing: 'ospf' }))).toMatch(/locked/);
  });

  it('makes key pairs and warns where an end can\'t be reached', () => {
    const k = wgKeyPair();
    expect(Buffer.from(k.privateKey, 'base64')).toHaveLength(32);
    expect(Buffer.from(k.publicKey, 'base64')).toHaveLength(32);
    expect(wgKeyPair().publicKey).not.toBe(k.publicKey);
    expect(wgTunnelWarnings(input()).join(' ')).toMatch(/Branch has no address.*Hub accepts it on UDP 13231/);
    expect(wgTunnelWarnings(input({ a: { ...body().a, address: '192.168.1.4' } })).join(' ')).toMatch(/private address/);
  });

  it("leaves somebody's own interface of the same name alone", () => {
    const theirs = { ...empty(), interfaces: [{ '.id': '*9', name: 'wg-branch-2', 'listen-port': '51820', comment: 'office VPN', 'public-key': 'x' }] };
    const setup = planWgEnd('branch-2', input(), 'a', theirs, keys);
    expect(setup.problems).toEqual([expect.stringMatching(/already has a WireGuard interface wg-branch-2 that MikroMan didn't make/)]);
    expect(planWgEnd('branch-2', null, 'a', theirs).steps).toEqual([]);
    // Set up here, and its comment changed since: still this tunnel's.
    expect(planWgEnd('branch-2', input(), 'a', theirs, keys, true).problems).toEqual([]);
    expect(planWgEnd('branch-2', null, 'a', theirs, undefined, true).steps.map((s) => s.command)).toEqual(['/interface/wireguard/remove']);
  });
});
