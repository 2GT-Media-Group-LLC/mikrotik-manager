import { assignAddresses, ipRange, parseZtNetwork, planZtController, planZtMember, ztNameTaken, ztAddress, ztReadiness, ztRoutes, type ZtLive } from '../zerotierSetup';

const MiB = 1024 * 1024;
const live = (over: Partial<ZtLive> = {}): ZtLive => ({
  architecture: 'arm64',
  deviceMode: { mode: 'advanced', zerotier: 'true' },
  packages: [{ '.id': '*1', name: 'routeros' }, { '.id': '*Z', name: 'zerotier', available: 'true', disabled: 'true', size: String(900 * 1024) }],
  resource: { 'architecture-name': 'arm64', 'free-hdd-space': String(70 * MiB), 'total-hdd-space': String(128 * MiB) },
  instances: null, interfaces: null, controllers: null, members: null,
  filter: [],
  ...over,
});
const installed = (over: Partial<ZtLive> = {}) => live({
  packages: [{ '.id': '*Z', name: 'zerotier', disabled: 'false' }],
  instances: [{ '.id': '*I', name: 'zt1', disabled: 'true', 'identity.public': 'daf4d8238e:0:a816684eac8f' }],
  interfaces: [], controllers: [], members: [],
  ...over,
});

const body = (over: Record<string, unknown> = {}) => ({
  name: 'sites', mode: 'hosted', controllerId: 1, subnet: '172.27.27.0/24',
  members: [{ deviceId: 1, lans: ['10.1.0.0/24'] }, { deviceId: 2, lans: ['10.2.0.0/24'] }, { deviceId: 3 }],
  ...over,
});
function input(over: Record<string, unknown> = {}) {
  const r = parseZtNetwork(body(over));
  if ('error' in r) throw new Error(r.error);
  return r.input;
}

describe('zerotierSetup', () => {
  it('says whether a router can run ZeroTier, and why not', () => {
    expect(ztReadiness(live())).toMatchObject({ state: 'install', problems: [], package: { id: '*Z', size: 900 * 1024 } });
    expect(ztReadiness(installed()).state).toBe('ready');
    // Another architecture: that's the reason, whatever its device mode says.
    expect(ztReadiness(live({ resource: { 'architecture-name': 'mipsbe' }, deviceMode: { zerotier: 'false' } })).problems).toEqual([
      'ZeroTier runs only on ARM and ARM64 routers; this one is mipsbe.']);
    expect(ztReadiness(live({ deviceMode: { zerotier: 'false' } })).problems[0]).toMatch(/device-mode\/update zerotier=yes/);
    // Ron's hAP ac2: 16 MB of flash, about 200 KB free.
    const tiny = ztReadiness(live({ resource: { 'architecture-name': 'arm', 'free-hdd-space': String(200 * 1024), 'total-hdd-space': String(16 * MiB) } }));
    expect(tiny.state).toBe('blocked');
    expect(tiny.problems[0]).toMatch(/0\.2 MB of flash free/);
    expect(ztReadiness(live({ packages: [{ name: 'routeros' }] })).problems[0]).toMatch(/doesn't offer the zerotier package/);
    const pending = live({ packages: [...live().packages, { name: 'container', scheduled: 'scheduled for install' }] });
    expect(ztReadiness(pending).problems[0]).toMatch(/Other package changes/);
    expect(ztAddress({ 'identity.public': 'daf4d8238e:0:abc' })).toBe('daf4d8238e');
    expect(ztAddress({})).toBeNull();
  });

  it('checks the request and gives each router a fixed address, the host first', () => {
    const i = input();
    expect(i.members.map((m) => `${m.deviceId} ${m.ip} ${m.lans.join(',')}`)).toEqual(['1 172.27.27.1 10.1.0.0/24', '2 172.27.27.2 10.2.0.0/24', '3 172.27.27.3 ']);
    expect(ztRoutes(i)).toBe('172.27.27.0/24,10.1.0.0/24@172.27.27.1,10.2.0.0/24@172.27.27.2');
    expect(ipRange('172.27.27.0/24')).toBe('172.27.27.128-172.27.27.254');
    expect(assignAddresses('172.27.27.0/30', [1, 2, 3])).toBeNull();
    const err = (over: Record<string, unknown>) => { const r = parseZtNetwork(body(over)); return 'error' in r ? r.error : null; };
    expect(err({ name: 'Sites!' })).toMatch(/lowercase/);
    expect(err({ subnet: '8.8.8.0/24' })).toMatch(/private subnet/);
    expect(err({ members: [{ deviceId: 1 }] })).toMatch(/besides the one that hosts it/);
    expect(err({ members: [{ deviceId: 1, lans: ['10.1.0.0/16'] }, { deviceId: 2, lans: ['10.1.5.0/24'] }] })).toMatch(/shared by two routers/);
    expect(err({ members: [{ deviceId: 1, lans: ['172.27.0.0/16'] }, { deviceId: 2 }] })).toMatch(/overlaps the ZeroTier subnet/);
    expect(err({ mode: 'central', networkId: 'nope' })).toMatch(/16-character/);
    expect(err({ mode: 'central', networkId: '1d71939404912b40' })).toBeNull();
    // An edit keeps the addresses routers already have.
    const kept = parseZtNetwork(body({ members: [{ deviceId: 3 }, { deviceId: 2 }] }),
      { name: 'sites', mode: 'hosted', network_id: 'abc', members: [{ deviceId: 1, name: '', ip: '172.27.27.1', lans: [] }, { deviceId: 3, name: '', ip: '172.27.27.9', lans: [] }] });
    expect('input' in kept && kept.input.members.map((m) => m.ip)).toEqual(['172.27.27.1', '172.27.27.9', '172.27.27.2']);
  });

  it("plans a router's part: the instance on, the interface, and the firewall only where it drops", () => {
    const i = { ...input(), networkId: 'daf4d8238e0001aa' };
    const hostile = installed({ filter: [{ '.id': '*F1', chain: 'input', action: 'accept' }, { '.id': '*F2', chain: 'input', action: 'drop', comment: 'defconf: drop all not coming from LAN' }] });
    const p = planZtMember('sites', i, hostile);
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/zerotier/set', { '.id': '*I', disabled: 'no' }],
      ['/zerotier/interface/add', { instance: 'zt1', name: 'zt-sites', network: 'daf4d8238e0001aa', comment: 'mtm zerotier sites' }],
      ['/ip/firewall/filter/add', { chain: 'input', action: 'accept', 'in-interface': 'zt-sites', comment: 'mtm zerotier sites', 'place-before': '*F2' }],
    ]);
    // Done: nothing more. Firewall left closed: the rule goes. Removed: the rule, then the interface.
    const done = installed({
      instances: [{ '.id': '*I', name: 'zt1', disabled: 'false' }],
      interfaces: [{ '.id': '*N', name: 'zt-sites', network: 'daf4d8238e0001aa', disabled: 'false' }],
      filter: [...hostile.filter, { '.id': '*R', chain: 'input', action: 'accept', comment: 'mtm zerotier sites' }],
    });
    expect(planZtMember('sites', i, done).steps).toEqual([]);
    expect(planZtMember('sites', { ...i, openFirewall: false }, done).steps.map((s) => s.description)).toEqual(['Remove the firewall rule for zt-sites']);
    expect(planZtMember('sites', null, done).steps.map((s) => s.command)).toEqual(['/ip/firewall/filter/remove', '/zerotier/interface/remove']);
  });

  it("plans the host's network and admits the routers it knows, leaving anyone else's members alone", () => {
    const i = input();
    const p = planZtController('sites', i, installed(), { 1: 'daf4d8238e', 2: 'aaaaaaaaaa', 3: null });
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/zerotier/controller/add', { instance: 'zt1', name: 'sites', private: 'yes', 'ip-range': '172.27.27.128-172.27.27.254', routes: '172.27.27.0/24,10.1.0.0/24@172.27.27.1,10.2.0.0/24@172.27.27.2' }],
      ['/zerotier/controller/member/add', { network: 'sites', 'zt-address': 'daf4d8238e', name: '', authorized: 'yes', 'ip-address': '172.27.27.1' }],
      ['/zerotier/controller/member/add', { network: 'sites', 'zt-address': 'aaaaaaaaaa', name: '', authorized: 'yes', 'ip-address': '172.27.27.2' }],
    ]);
    expect(p.warnings[0]).toMatch(/no ZeroTier address yet/);
    const has = installed({
      controllers: [{ '.id': '*C', name: 'sites', network: 'daf4d8238e0001aa', private: 'true', 'ip-range': '172.27.27.128-172.27.27.254', routes: '172.27.27.0/24' }],
      members: [
        { '.id': '*M1', network: 'sites', 'zt-address': 'daf4d8238e', name: '', authorized: 'true', 'ip-address': '172.27.27.1' },
        { '.id': '*M9', network: 'sites', 'zt-address': '9999999999', name: 'phone', authorized: 'true', 'ip-address': '172.27.27.140' },
        { '.id': '*MX', network: 'sites', 'zt-address': 'bbbbbbbbbb', name: 'old', authorized: 'true' },
      ],
    });
    const again = planZtController('sites', i, has, { 1: 'daf4d8238e', 2: 'aaaaaaaaaa' }, ['bbbbbbbbbb']);
    expect(again.steps.map((s) => s.description)).toEqual([
      'Update the network sites (routes)', 'Admit  (aaaaaaaaaa) as 172.27.27.2', 'Remove the member old (bbbbbbbbbb)',
    ]);
    // The phone stays. Removing the network: every member entry, then the network.
    expect(planZtController('sites', null, has, {}).steps.map((s) => s.command)).toEqual([
      '/zerotier/controller/member/remove', '/zerotier/controller/member/remove', '/zerotier/controller/member/remove', '/zerotier/controller/remove']);
  });

  it("doesn't take over an interface or network somebody else made", () => {
    const theirs = live({ interfaces: [{ '.id': '*1', name: 'zt-sites', network: '1111111111111111', comment: '' }], controllers: [] });
    expect(ztNameTaken('sites', theirs, { controller: false, known: false })).toMatch(/interface zt-sites that MikroMan didn't make/);
    expect(ztNameTaken('sites', theirs, { controller: false, known: true })).toBeNull();
    expect(ztNameTaken('other', theirs, { controller: true, known: false })).toBeNull();
    expect(ztNameTaken('sites', live({ interfaces: [], controllers: [{ '.id': '*2', name: 'sites' }] }), { controller: true, known: false })).toMatch(/already hosts/);
  });

  it('keeps an existing network on its own ID', () => {
    const r = parseZtNetwork({ networkId: 'aaaaaaaaaaaaaaaa', members: [{ deviceId: 5 }] }, { name: 'cloud', mode: 'central', network_id: '1111111111111111', members: [] });
    expect(r).toMatchObject({ input: { networkId: '1111111111111111' } });
  });
});
