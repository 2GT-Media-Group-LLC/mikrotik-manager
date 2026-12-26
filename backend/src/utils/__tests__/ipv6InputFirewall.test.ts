import { inputDrops, missingIpv6InputFirewall } from '../ipv6InputFirewall';
import { planPreset } from '../firewallPresets';
import { compileZones, parseZoneInput } from '../zoneFirewall';

const global6 = { address: '2001:db8:1::1/64', interface: 'ether1' };
const linkLocal = { address: 'fe80::1/64', interface: 'ether1' };

describe('IPv6 input firewall check (#312)', () => {
  it('flags routable IPv6 with no input drop', () => {
    expect(missingIpv6InputFirewall([global6, linkLocal], [{ chain: 'forward', action: 'drop' }])).toBe('none');
  });
  it('is satisfied by an enabled input drop or reject', () => {
    expect(missingIpv6InputFirewall([global6], [{ chain: 'input', action: 'drop' }])).toBe(false);
    expect(missingIpv6InputFirewall([global6], [{ chain: 'input', action: 'reject' }])).toBe(false);
  });
  it('a disabled rule does not count', () => {
    expect(missingIpv6InputFirewall([global6], [{ chain: 'input', action: 'drop', disabled: 'true' }])).toBe('none');
  });
  it('link-local only, or disabled addresses, are not flagged', () => {
    expect(missingIpv6InputFirewall([linkLocal], [])).toBe(false);
    expect(missingIpv6InputFirewall([{ ...global6, disabled: 'true' }], [])).toBe(false);
  });
  it('says nothing when the IPv6 menus could not be read', () => {
    expect(missingIpv6InputFirewall(null, [])).toBeNull();
    expect(missingIpv6InputFirewall([global6], null)).toBeNull();
  });
});

// "drop invalid" on its own took the warning away (#726).
describe('inputDrops', () => {
  const rule = (over: Record<string, string>) => ({ '.id': '*1', chain: 'input', action: 'drop', bytes: '12', packets: '3', 'log-prefix': '', disabled: 'false', ...over });

  it.each([
    ['everything', {}], ['from outside the LAN', { 'in-interface-list': '!LAN' }], ['on the WAN port', { 'in-interface': 'ether1' }],
    ['not from an address list', { 'src-address-list': '!mgmt' }], ['what is not established', { 'connection-state': '!established,related' }],
    ['new connections', { 'connection-state': 'invalid,new' }], ['with a reject', { action: 'reject', 'reject-with': 'icmp-admin-prohibited' }],
  ])('counts a drop of %s', (_what, over) => expect(inputDrops([rule(over)])).toBe('general'));

  it.each([
    ['invalid packets', { 'connection-state': 'invalid' }], ['a blacklist', { 'src-address-list': 'banned' }], ['some ports', { protocol: 'tcp', 'dst-port': '22' }],
    ['office hours', { time: '8h-17h,mon' }], ['one address', { 'src-address': '198.51.100.1' }],
  ])('does not take a drop of %s for a firewall', (_what, over) => expect(inputDrops([rule(over)])).toBe('some'));

  it('follows jumps, however they loop, and only the wide ones', () => {
    const inChain = rule({ chain: 'from-wan' });
    expect(inputDrops([rule({ action: 'jump', 'jump-target': 'from-wan', 'in-interface-list': 'WAN' }), inChain])).toBe('general');
    expect(inputDrops([rule({ action: 'jump', 'jump-target': 'from-wan', protocol: 'tcp' }), inChain])).toBe('some');
    expect(inputDrops([rule({ action: 'jump', 'jump-target': 'a' }), rule({ chain: 'a', action: 'jump', 'jump-target': 'a' })])).toBe('none');
    expect(inputDrops([inChain])).toBe('none');
  });

  it('is satisfied by the firewalls set up here: Input Basics and zones', () => {
    const steps = planPreset('input-basics', { lan: { kind: 'list', name: 'LAN' } }, {
      family: 'ip', filter: [], nat: [], addressLists: [], interfaceLists: ['LAN'], interfaces: ['bridge'], services: [], managerIp: null, rosMajor: 7, fasttrackHwOffload: true,
    }).steps.map((x, i) => ({ '.id': `*${i}`, ...x.params }));
    expect(inputDrops(steps)).toBe('general');
    const { input } = parseZoneInput({ config: { zones: ['LAN', 'WAN'], policies: [] } }, { lists: ['LAN', 'WAN'], interfaces: ['bridge', 'ether1'] });
    const rules = compileZones(input!.config, { services: [], rosMajor: 7, fasttrackHwOffload: true, managerIp: '192.0.2.1', hasLoopback: true });
    expect(inputDrops(rules.map((r) => r.params))).toBe('general');
  });
});
