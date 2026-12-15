import { applyOrder, externalSettings, farRouteWarnings, linkHosts, parseIpsecTunnel, planIpsecEnd, tunnelWarnings, type IpsecLive, type IpsecStep } from '../ipsecSetup';

type Row = Record<string, string>;

const empty = (): IpsecLive => ({
  profiles: [], proposals: [], peers: [], identities: [], policies: [], gre: [],
  addresses: [{ '.id': '*1', address: '203.0.113.1/24', interface: 'ether2' }, { '.id': '*2', address: '10.71.1.1/24', interface: 'lan' }],
  routes: [], filter: [], nat: [], addressLists: [],
});

const body = (over: Record<string, unknown> = {}) => ({
  name: 'office-2', mode: 'policy',
  a: { deviceId: 1, name: 'A', subnets: ['10.71.1.0/24'] },
  b: { deviceId: 2, name: 'B', subnets: ['10.72.1.0/24', '10.72.2.0/24'] },
  links: [{ aAddress: '203.0.113.1', bAddress: '203.0.113.2', tunnel: '172.31.255.0/30', distance: 1 }],
  initiator: 'a', dh: 'ecp256', cipher: 'aes-256-gcm', psk: 'abcdefghijklmnop0123',
  ...over,
});

function input(over: Record<string, unknown> = {}) {
  const r = parseIpsecTunnel(body(over));
  if ('error' in r) throw new Error(r.error);
  return r.input;
}

/** The device after the steps, as RouterOS would print it, to plan again. */
function applied(live: IpsecLive, steps: IpsecStep[]): IpsecLive {
  const next = JSON.parse(JSON.stringify(live)) as IpsecLive;
  const menus: Record<string, keyof IpsecLive> = {
    '/ip/ipsec/profile': 'profiles', '/ip/ipsec/proposal': 'proposals', '/ip/ipsec/peer': 'peers', '/ip/ipsec/identity': 'identities',
    '/ip/ipsec/policy': 'policies', '/interface/gre': 'gre', '/ip/address': 'addresses',
    '/ip/route': 'routes', '/ip/firewall/filter': 'filter', '/ip/firewall/nat': 'nat', '/ip/firewall/address-list': 'addressLists',
  };
  let n = 100;
  for (const s of steps) {
    const [, path, verb] = /^(.*)\/(add|set|remove)$/.exec(s.command)!;
    const list = next[menus[path]] as Row[];
    const { secret: _s, 'place-before': before, ...p } = s.params;
    const print = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === 'yes' ? 'true' : v === 'no' ? 'false' : v]));
    if (verb === 'add') {
      const row = { '.id': `*${n++}`, ...print };
      const at = before ? list.findIndex((r) => r['.id'] === before) : -1;
      if (at >= 0) list.splice(at, 0, row); else list.push(row);
    } else if (verb === 'set') {
      Object.assign(list.find((r) => r['.id'] === s.params['.id'])!, print);
    } else {
      list.splice(list.findIndex((r) => r['.id'] === s.params['.id']), 1);
    }
  }
  return next;
}

const cmds = (steps: IpsecStep[]) => steps.map((s) => `${s.command.replace(/^\/(ip\/)?/, '')} ${s.params.name ?? s.params['dst-address'] ?? s.params.comment ?? ''}`.trim());

describe('ipsecSetup', () => {
  it('checks the request', () => {
    const err = (over: Record<string, unknown>) => { const r = parseIpsecTunnel(body(over)); return 'error' in r ? r.error : null; };
    expect(err({})).toBeNull();
    expect(err({ name: 'Office 2' })).toMatch(/lowercase/);
    expect(err({ b: { deviceId: 2, subnets: ['10.71.1.128/25'] } })).toMatch(/overlap/);
    expect(err({ b: { deviceId: 1, subnets: ['10.72.1.0/24'] } })).toMatch(/two different devices/);
    expect(err({ a: { deviceId: null, name: 'X', subnets: ['10.1.0.0/24'] }, b: { deviceId: null, name: 'Y', subnets: ['10.2.0.0/24'] } })).toMatch(/At least one/);
    expect(err({ psk: 'short' })).toMatch(/16/);
    expect(err({ psk: 'has"quote-in-it-0123' })).toMatch(/quotes/);
    // The end that waits needs an address; the one that starts may have none.
    expect(err({ links: [{ aAddress: '', bAddress: '203.0.113.2' }] })).toBeNull();
    expect(err({ links: [{ aAddress: '203.0.113.1', bAddress: '' }] })).toMatch(/waits for the tunnel/);
    expect(err({ links: [{ aAddress: 'office.example.com', bAddress: 'not an address' }] })).toMatch(/IPv4 address or a DNS name/);
    expect(err({ links: [{ aAddress: '203.0.113.1', bAddress: '203.0.113.2' }, { aAddress: '198.51.100.1', bAddress: '198.51.100.2' }] })).toMatch(/one link/);
    const two = (l2: Record<string, unknown>) => err({ mode: 'route', links: [
      { aAddress: '203.0.113.1', bAddress: '203.0.113.2', tunnel: '172.31.255.0/30', distance: 1 },
      { aAddress: '198.51.100.1', bAddress: '198.51.100.2', tunnel: '172.31.255.4/30', distance: 2, ...l2 }] });
    expect(two({})).toBeNull();
    expect(two({ distance: 1 })).toMatch(/different distances/);
    expect(two({ tunnel: '172.31.255.0/31' })).toMatch(/different link subnets/);
    expect(two({ bAddress: '203.0.113.2' })).toMatch(/same address/);
    expect(err({ mode: 'route', links: [{ aAddress: '203.0.113.1', bAddress: '203.0.113.2', tunnel: '10.72.1.0/30' }] })).toMatch(/overlaps/);
    // An edit keeps the name and mode, and an empty key keeps the device's.
    const edit = parseIpsecTunnel(body({ name: 'other', mode: 'route', psk: '' }), { name: 'office-2', mode: 'policy' });
    expect('input' in edit && edit.input).toMatchObject({ name: 'office-2', mode: 'policy', psk: '' });
  });

  it('plans a policy-based end, with a policy per pair of networks, and nothing more on a second run', () => {
    const live = empty();
    const plan = planIpsecEnd('office-2', input(), 'a', live);
    expect(plan.problems).toEqual([]);
    expect(cmds(plan.steps)).toEqual([
      'ipsec/profile/add mtm-office-2', 'ipsec/proposal/add mtm-office-2', 'ipsec/peer/add mtm-office-2',
      'ipsec/identity/add mtm ipsec office-2', 'ipsec/policy/add 10.72.1.0/24', 'ipsec/policy/add 10.72.2.0/24',
    ]);
    expect(plan.steps[1].params).toMatchObject({ 'auth-algorithms': '', 'enc-algorithms': 'aes-256-gcm', 'pfs-group': 'ecp256' });
    expect(plan.steps[2].params).toMatchObject({ address: '203.0.113.2/32', 'local-address': '203.0.113.1', passive: 'no', 'exchange-mode': 'ike2' });
    expect(plan.steps[3].params).toMatchObject({ peer: 'mtm-office-2', secret: 'abcdefghijklmnop0123' });
    expect(plan.steps[4].params).toMatchObject({ 'src-address': '10.71.1.0/24', 'dst-address': '10.72.1.0/24', level: 'unique', tunnel: 'yes' });

    // B waits for A.
    const b = planIpsecEnd('office-2', input(), 'b', { ...empty(), addresses: [{ '.id': '*1', address: '203.0.113.2/24', interface: 'ether2' }] });
    expect(b.steps.find((s) => s.command.endsWith('peer/add'))!.params).toMatchObject({ address: '203.0.113.1/32', passive: 'yes' });
    expect(b.steps.filter((s) => s.command.endsWith('policy/add')).map((s) => `${s.params['src-address']}>${s.params['dst-address']}`))
      .toEqual(['10.72.1.0/24>10.71.1.0/24', '10.72.2.0/24>10.71.1.0/24']);

    // Again, without a key: nothing to do.
    const again = planIpsecEnd('office-2', { ...input(), psk: '' }, 'a', applied(live, plan.steps));
    expect(again).toEqual({ steps: [], warnings: [], problems: [] });
    // A new key is sent; one network fewer removes its policy.
    const changed = planIpsecEnd('office-2', input({ b: { deviceId: 2, name: 'B', subnets: ['10.72.1.0/24'] } }), 'a', applied(live, plan.steps));
    expect(changed.steps.map((s) => s.description)).toEqual([
      'Remove the policy 10.71.1.0/24 to 10.72.2.0/24', 'Update the identity for mtm-office-2 (pre-shared key)',
    ]);
  });

  it('plans a route-based end with two links: GRE over IPsec, and routes by distance', () => {
    const wan2 = { '.id': '*3', address: '198.51.100.1/24', interface: 'ether3' };
    const live = { ...empty(), addresses: [...empty().addresses, wan2] };
    const inp = input({ mode: 'route', links: [
      { aAddress: '203.0.113.1', bAddress: '203.0.113.2', tunnel: '172.31.255.0/30', distance: 1 },
      { aAddress: '198.51.100.1', bAddress: '198.51.100.2', tunnel: '172.31.255.4/30', distance: 2 }] });
    const plan = planIpsecEnd('office-2', inp, 'a', live);
    expect(plan.problems).toEqual([]);
    const add = (path: string) => plan.steps.filter((s) => s.command === `${path}/add`).map((s) => s.params);
    expect(add('/interface/gre')).toEqual([
      { name: 'mtm-office-2', 'local-address': '203.0.113.1', 'remote-address': '203.0.113.2', keepalive: '5s,4', mtu: '1400', comment: 'mtm ipsec office-2' },
      { name: 'mtm-office-2-2', 'local-address': '198.51.100.1', 'remote-address': '198.51.100.2', keepalive: '5s,4', mtu: '1400', comment: 'mtm ipsec office-2' }]);
    expect(add('/ip/address').map((p) => `${p.address} ${p.interface}`)).toEqual(['172.31.255.1/30 mtm-office-2', '172.31.255.5/30 mtm-office-2-2']);
    // Each link's IPsec policy takes only GRE between its two addresses, in transport mode.
    expect(add('/ip/ipsec/policy')).toEqual([
      { peer: 'mtm-office-2', tunnel: 'no', protocol: 'gre', 'src-address': '203.0.113.1/32', 'dst-address': '203.0.113.2/32', proposal: 'mtm-office-2', comment: 'mtm ipsec office-2' },
      { peer: 'mtm-office-2-2', tunnel: 'no', protocol: 'gre', 'src-address': '198.51.100.1/32', 'dst-address': '198.51.100.2/32', proposal: 'mtm-office-2', comment: 'mtm ipsec office-2' }]);
    expect(add('/ip/ipsec/identity')[1]).toEqual({ peer: 'mtm-office-2-2', 'auth-method': 'pre-shared-key', comment: 'mtm ipsec office-2', secret: 'abcdefghijklmnop0123' });
    expect(add('/ip/route').map((p) => `${p['dst-address']} ${p.gateway} ${p.distance}`)).toEqual([
      '10.72.1.0/24 172.31.255.2 1', '10.72.2.0/24 172.31.255.2 1', '10.72.1.0/24 172.31.255.6 2', '10.72.2.0/24 172.31.255.6 2']);
    // B takes the second address of each link, and routes to A's networks via A's.
    const b = planIpsecEnd('office-2', inp, 'b', { ...empty(), addresses: [{ '.id': '*1', address: '203.0.113.2/24', interface: 'ether2' }, { '.id': '*2', address: '198.51.100.2/24', interface: 'ether3' }] });
    expect(b.problems).toEqual([]);
    expect(b.steps.filter((s) => s.command === '/ip/address/add').map((s) => s.params.address)).toEqual(['172.31.255.2/30', '172.31.255.6/30']);
    expect(b.steps.filter((s) => s.command === '/ip/route/add').map((s) => s.params.gateway)).toEqual(['172.31.255.1', '172.31.255.5']);

    // Again: nothing. Back to one link: the second link's items go, routes first.
    const after = applied(live, plan.steps);
    expect(planIpsecEnd('office-2', { ...inp, psk: '' }, 'a', after).steps).toEqual([]);
    const one = planIpsecEnd('office-2', { ...inp, psk: '', links: [inp.links[0]] }, 'a', after);
    expect(one.steps.map((s) => s.description)).toEqual([
      'Remove the route to 10.72.1.0/24 via 172.31.255.6', 'Remove the route to 10.72.2.0/24 via 172.31.255.6',
      'Remove the policy 198.51.100.1/32 to 198.51.100.2/32', 'Remove the identity for mtm-office-2-2', 'Remove the peer mtm-office-2-2',
      'Remove the address 172.31.255.5/30 on mtm-office-2-2', 'Remove the GRE interface mtm-office-2-2',
    ]);
  });

  it('refuses route-based through NAT or to a DNS name, and a link subnet already in use', () => {
    expect(parseIpsecTunnel(body({ mode: 'route', links: [{ aAddress: '203.0.113.1', bAddress: 'b.example.net', tunnel: '172.31.255.0/30' }] })))
      .toEqual({ error: expect.stringMatching(/needs an IPv4 address.*policy-based/) });
    expect(parseIpsecTunnel(body({ mode: 'route', links: [{ aAddress: '', bAddress: '203.0.113.2', tunnel: '172.31.255.0/30' }] })))
      .toEqual({ error: expect.stringMatching(/needs an IPv4 address/) });
    const inp = input({ mode: 'route' });
    // 203.0.113.1 isn't on this device: behind NAT.
    expect(planIpsecEnd('office-2', inp, 'a', { ...empty(), addresses: [] }).problems[0]).toMatch(/isn't an address of A\. Route-based needs/);
    const used = { ...empty(), addresses: [...empty().addresses, { '.id': '*9', address: '172.31.255.1/24', interface: 'vlan9' }] };
    expect(planIpsecEnd('office-2', inp, 'a', used).problems[0]).toMatch(/overlaps 172\.31\.255\.1\/24 on vlan9/);
  });

  it('opens the firewall, and keeps NAT and FastTrack away from the tunnel, only where needed', () => {
    const hostile: IpsecLive = {
      ...empty(),
      filter: [
        { '.id': '*F1', chain: 'input', action: 'accept', 'connection-state': 'established,related' },
        { '.id': '*F2', chain: 'input', action: 'drop' },
        { '.id': '*F3', chain: 'forward', action: 'fasttrack-connection', 'connection-state': 'established,related' },
      ],
      nat: [{ '.id': '*N1', chain: 'srcnat', action: 'masquerade', comment: 'all' }],
    };
    const plan = planIpsecEnd('office-2', input(), 'a', hostile);
    const rules = plan.steps.filter((s) => /firewall\/(filter|nat)\/add/.test(s.command)).map((s) => `${s.params.comment} before ${s.params['place-before']}`);
    expect(rules).toEqual([
      'mtm ipsec office-2: IKE before *F2', 'mtm ipsec office-2: ESP before *F2',
      'mtm ipsec office-2: no FastTrack out before *F3', 'mtm ipsec office-2: no FastTrack in before *F3',
      'mtm ipsec office-2: no NAT before *N1',
    ]);
    expect(plan.steps.filter((s) => s.command.endsWith('address-list/add')).map((s) => `${s.params.list} ${s.params.address}`)).toEqual([
      'mtm-office-2-peers 203.0.113.2', 'mtm-office-2-local 10.71.1.0/24', 'mtm-office-2-remote 10.72.1.0/24', 'mtm-office-2-remote 10.72.2.0/24']);
    // Again, as RouterOS prints it (a false flag left out): nothing to do, no second set of rules.
    const after = applied(hostile, plan.steps);
    for (const p of after.peers) if (p.passive === 'false') delete p.passive;
    expect(planIpsecEnd('office-2', { ...input(), psk: '' }, 'a', after).steps).toEqual([]);

    // The default configuration needs none of it but the input rules.
    const defconf: IpsecLive = {
      ...hostile,
      filter: [
        { '.id': '*F1', chain: 'input', action: 'drop', comment: 'defconf: drop all not coming from LAN' },
        { '.id': '*F4', chain: 'forward', action: 'accept', 'ipsec-policy': 'in,ipsec' },
        { '.id': '*F5', chain: 'forward', action: 'accept', 'ipsec-policy': 'out,ipsec' },
        { '.id': '*F3', chain: 'forward', action: 'fasttrack-connection' },
      ],
      nat: [{ '.id': '*N1', chain: 'srcnat', action: 'masquerade', 'out-interface-list': 'WAN', 'ipsec-policy': 'out,none' }],
    };
    expect(planIpsecEnd('office-2', input(), 'a', defconf).steps.filter((s) => s.command.includes('firewall')).map((s) => s.params.list ?? s.params.comment))
      .toEqual(['mtm-office-2-peers', 'mtm ipsec office-2: IKE', 'mtm ipsec office-2: ESP']);
    // Route-based: a masquerade limited to an out-interface leaves the GRE interface alone,
    // FastTrack is no matter, and GRE is accepted only from IPsec.
    const routeNat = { ...empty(), nat: [{ '.id': '*N1', chain: 'srcnat', action: 'masquerade', 'out-interface': 'ether1' }] };
    expect(planIpsecEnd('office-2', input({ mode: 'route' }), 'a', routeNat).steps.some((s) => s.command.includes('nat'))).toBe(false);
    const routeRules = planIpsecEnd('office-2', input({ mode: 'route' }), 'a', hostile).steps.filter((s) => /firewall\/(filter|nat)\/add/.test(s.command));
    expect(routeRules.map((s) => s.params.comment)).toEqual(['mtm ipsec office-2: IKE', 'mtm ipsec office-2: ESP', 'mtm ipsec office-2: GRE', 'mtm ipsec office-2: no NAT']);
    expect(routeRules[2].params).toMatchObject({ protocol: 'gre', 'ipsec-policy': 'in,ipsec', 'src-address-list': 'mtm-office-2-peers' });
  });

  it('lets an end without a fixed address start the tunnel, known by name', () => {
    const inp = input({ links: [{ aAddress: '', bAddress: 'b.example.net' }] });
    const a = planIpsecEnd('office-2', inp, 'a', empty());
    expect(a.steps.find((s) => s.command.endsWith('peer/add'))!.params).toMatchObject({ address: 'b.example.net', passive: 'no' });
    expect(a.steps.find((s) => s.command.endsWith('identity/add'))!.params).toMatchObject({ 'my-id': 'fqdn:mtm-office-2-a', 'remote-id': 'fqdn:mtm-office-2-b' });
    const b = planIpsecEnd('office-2', inp, 'b', empty());
    expect(b.steps.find((s) => s.command.endsWith('peer/add'))!.params).toMatchObject({ address: '0.0.0.0/0', passive: 'yes' });
    expect(b.warnings.join(' ')).not.toMatch(/accepts IKE/); // no drop rule, so no input rules
    // Again, as RouterOS prints a peer for any address (no address at all): nothing to do.
    const bAfter = applied(empty(), b.steps);
    delete bAfter.peers[0].address;
    expect(planIpsecEnd('office-2', { ...inp, psk: '' }, 'b', bAfter).steps).toEqual([]);
    const taken = { ...empty(), peers: [{ '.id': '*P', name: 'road-warriors', address: '0.0.0.0/0', passive: 'true' }] };
    expect(planIpsecEnd('office-2', inp, 'b', taken).problems[0]).toMatch(/already has a peer for any address \(road-warriors\)/);
  });

  it('waits for any address when the end that starts has only a DNS name (#605)', () => {
    // A starts from behind NAT and is known by a dynamic DNS name; B waits.
    const inp = input({ links: [{ aAddress: 'cc.example.net', bAddress: '203.0.113.2' }] });
    const b = planIpsecEnd('office-2', inp, 'b', empty());
    expect(b.problems).toEqual([]);
    const peer = b.steps.find((s) => s.command.endsWith('peer/add'))!;
    expect(peer.params).toMatchObject({ address: '0.0.0.0/0', passive: 'yes' });
    expect(peer.description).toMatch(/any address \(cc\.example\.net is a DNS name/);
    expect(b.steps.find((s) => s.command.endsWith('identity/add'))!.params).toMatchObject({ 'my-id': 'fqdn:mtm-office-2-b', 'remote-id': 'fqdn:mtm-office-2-a' });
    // The starting end keeps the waiting end's address and names itself to match.
    const a = planIpsecEnd('office-2', inp, 'a', empty());
    expect(a.steps.find((s) => s.command.endsWith('peer/add'))!.params).toMatchObject({ address: '203.0.113.2/32', passive: 'no' });
    expect(a.steps.find((s) => s.command.endsWith('identity/add'))!.params).toMatchObject({ 'my-id': 'fqdn:mtm-office-2-a', 'remote-id': 'fqdn:mtm-office-2-b' });
    // Behind a drop rule, IKE and ESP are still only taken from the DNS name's address.
    const guarded = { ...empty(), filter: [{ '.id': '*F', chain: 'input', action: 'drop' }] };
    const bg = planIpsecEnd('office-2', inp, 'b', guarded).steps;
    expect(bg.find((s) => s.command.includes('address-list/add'))!.params).toMatchObject({ list: 'mtm-office-2-peers', address: 'cc.example.net' });
    expect(bg.find((s) => s.params.comment === 'mtm ipsec office-2: IKE')!.params).toMatchObject({ 'src-address-list': 'mtm-office-2-peers' });
    // Planned again as RouterOS prints it: nothing to do.
    const bAfter = applied(empty(), b.steps);
    expect(planIpsecEnd('office-2', { ...inp, psk: '' }, 'b', bAfter).steps).toEqual([]);
    // A second waiting-for-any peer on B is refused, as for an end with no address.
    const taken = { ...empty(), peers: [{ '.id': '*P', name: 'road-warriors', address: '0.0.0.0/0', passive: 'true' }] };
    expect(planIpsecEnd('office-2', inp, 'b', taken).problems[0]).toMatch(/already has a peer for any address .*fixed IPv4 address\./);
  });

  it('leaves a DNS name to a waiting end set up by hand, and gives it the IDs when they are by name', () => {
    // B outside MTM may take a DNS name for its peer: unchanged, no IDs.
    const ext = input({ b: { deviceId: null, name: 'Fortigate', subnets: ['10.72.1.0/24'] }, links: [{ aAddress: 'cc.example.net', bAddress: '203.0.113.2' }] });
    expect(planIpsecEnd('office-2', ext, 'a', empty()).steps.find((s) => s.command.endsWith('identity/add'))!.params['my-id']).toBeUndefined();
    expect(externalSettings(ext, 'b').some((r) => r.label.startsWith('Identities'))).toBe(false);
    // A outside MTM with no address, B waiting on MTM: A is told its IDs.
    const noAddr = input({ a: { deviceId: null, name: 'Fortigate', subnets: ['10.71.1.0/24'] }, links: [{ aAddress: '', bAddress: '203.0.113.2' }] });
    expect(externalSettings(noAddr, 'a').find((r) => r.label.startsWith('Identities'))!.value).toBe('its own ID FQDN mtm-office-2-a, the remote ID FQDN mtm-office-2-b');
  });

  it('removes everything the tunnel made, and nothing else', () => {
    const live = empty();
    const made = applied(live, planIpsecEnd('office-2', input({ mode: 'route' }), 'a', live).steps);
    made.peers.push({ '.id': '*X', name: 'someone-else', address: '192.0.2.1/32' });
    const gone = planIpsecEnd('office-2', null, 'a', made);
    expect(gone.steps.every((s) => s.command.endsWith('/remove'))).toBe(true);
    expect(gone.steps[0].description).toBe('Remove the route to 10.72.1.0/24 via 172.31.255.2');
    expect(gone.steps.at(-1)!.description).toBe('Remove the profile mtm-office-2');
    const after = applied(made, gone.steps);
    expect(after.peers.map((p) => p.name)).toEqual(['someone-else']);
    expect(after.addresses).toEqual(live.addresses);
  });

  it('warns when the other end\'s networks are already routed elsewhere or are local (#605)', () => {
    // Ron's C & C: the far site's networks already went over wg0.
    const live: IpsecLive = { ...empty(), routes: [
      { '.id': '*R1', 'dst-address': '10.72.1.0/24', gateway: '192.168.254.1', 'immediate-gw': '192.168.254.1%wg0', 'routing-table': 'main' } as Row,
      { '.id': '*R2', 'dst-address': '0.0.0.0/0', gateway: '203.0.113.254', 'immediate-gw': '203.0.113.254%ether2' },
    ] };
    const plan = planIpsecEnd('office-2', input(), 'a', live);
    expect(plan.warnings.filter((w) => /instead of through the tunnel/.test(w))).toEqual([
      'A already routes 10.72.1.0/24 through wg0, which covers 10.72.1.0/24: its traffic can go that way instead of through the tunnel. Remove that route, or use networks that don\'t overlap.',
    ]);
    expect(plan.problems).toEqual([]);

    const c = 'mtm ipsec office-2';
    const ok = (routes: Row[]) => farRouteWarnings('A', ['10.72.1.0/24'], { addresses: empty().addresses, routes }, c);
    // A wider route counts; the tunnel's own, another table's, a disabled one, a connected one and a default don't.
    expect(ok([{ 'dst-address': '10.72.0.0/16', gateway: 'gre-hq' }])[0]).toMatch(/routes 10\.72\.0\.0\/16 through gre-hq, which covers 10\.72\.1\.0\/24/);
    expect(ok([
      { 'dst-address': '10.72.1.0/24', gateway: '172.31.255.2', comment: c },
      { 'dst-address': '10.72.1.0/24', gateway: '192.0.2.1', 'routing-table': 'vpn' },
      { 'dst-address': '10.72.1.0/24', gateway: '192.0.2.1', disabled: 'true' },
      { 'dst-address': '10.72.1.0/24', gateway: 'bridge', connect: 'true' },
      { 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1' },
    ])).toEqual([]);
    // The far network on one of this end's own interfaces.
    expect(farRouteWarnings('A', ['10.71.1.128/25'], { addresses: empty().addresses, routes: [] }, c)).toEqual([
      '10.71.1.128/25 overlaps 10.71.1.1/24 on A\'s lan: traffic for it stays on A instead of going through the tunnel. Use networks that don\'t overlap.',
    ]);
  });

  it('warns about weak choices, configures first the end MTM could lose, and describes an outside end', () => {
    expect(tunnelWarnings(input({ dh: 'modp2048', cipher: 'aes-256-cbc' })).join(' ')).toMatch(/group 14.*AES-CBC/);
    expect(tunnelWarnings(input({ mode: 'route' })).join(' ')).toMatch(/One link/);
    expect(applyOrder(input(), { a: '192.168.0.1', b: '10.72.1.1' })).toMatchObject({ order: ['b', 'a'] });
    expect(applyOrder(input(), { a: '192.168.0.1', b: '203.0.113.2' })).toEqual({ order: ['a', 'b'], warnings: [] });
    const ext = externalSettings(input({ b: { deviceId: null, name: 'Fortigate', subnets: ['10.72.1.0/24'] } }), 'b');
    expect(Object.fromEntries(ext.map((x) => [x.label, x.value]))).toMatchObject({
      'Remote gateway': '203.0.113.1', 'Local networks': '10.72.1.0/24', 'Remote networks': '10.71.1.0/24',
      'Phase 1': 'AES-256, SHA-256, DH group 19 (ecp256)', 'Starts the tunnel': 'A (this device waits for it)',
    });
    expect(linkHosts('172.31.255.0/31')).toEqual({ a: '172.31.255.0', b: '172.31.255.1', prefix: 31 });
  });
});
