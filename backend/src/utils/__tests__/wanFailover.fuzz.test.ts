/**
 * Fuzzing WAN failover (#654): the route rows come from the device on every
 * fast poll, and the form's body from the user. Any rows must be read without
 * throwing, as one of the four states; any body must be answered, and one
 * accepted must plan only the writes the collector allows.
 */
import fc from 'fast-check';
import {
  activeUplink, routeInterface, uplinkTransition, parseWanFailover, planWanFailover, planWanFailoverRemoval,
  WF_COMMENT, WF_WRITE_COMMANDS, type WfLive,
} from '../wanFailover';
import { fuzz, FUZZ_TIMEOUT_MS } from '../../test/fuzz';

jest.setTimeout(FUZZ_TIMEOUT_MS);

const octet = fc.integer({ min: 0, max: 300 });
const ip = fc.tuple(octet, octet, octet, octet).map((o) => o.join('.'));
const iface = fc.constantFrom('ether1', 'ether2', 'lte1', 'pppoe-out1', 'wg0', 'bridge', '', 'ether1%x', '@main');
const gatewayText = fc.oneof(
  ip, iface,
  fc.tuple(ip, iface).map(([a, b]) => `${a}%${b}`),
  fc.tuple(ip, fc.constantFrom('main', 'guest', '')).map(([a, b]) => `${a}@${b}`),
  fc.array(ip, { maxLength: 3 }).map((a) => a.join(',')),
  fc.string({ maxLength: 20 }),
);
const flag = fc.constantFrom('true', 'false', 'yes', 'no', '', 'maybe');
const route = fc.record({
  '.id': fc.oneof(fc.constant('*1'), fc.string({ maxLength: 4 })),
  'dst-address': fc.oneof(fc.constant('0.0.0.0/0'), fc.constant('1.1.1.1/32'), fc.string({ maxLength: 18 })),
  gateway: gatewayText,
  'immediate-gw': gatewayText,
  distance: fc.oneof(fc.integer({ min: 0, max: 300 }).map(String), fc.string({ maxLength: 4 })),
  'routing-table': fc.constantFrom('main', 'guest', ''),
  active: flag, disabled: flag, dynamic: flag,
  comment: fc.oneof(fc.constantFrom(...Object.values(WF_COMMENT), '', 'isp'), fc.string({ maxLength: 12 })),
}, { requiredKeys: [] });
const address = fc.record({
  address: fc.oneof(fc.tuple(ip, fc.integer({ min: 0, max: 40 })).map(([a, l]) => `${a}/${l}`), fc.string({ maxLength: 18 })),
  interface: iface, 'actual-interface': iface, disabled: flag, invalid: flag,
}, { requiredKeys: [] });

describe('WAN failover parsers, fuzzed (#654)', () => {
  it('reads any route rows as one of the four states', () => {
    fc.assert(fc.property(fc.array(route, { maxLength: 8 }), fc.array(address, { maxLength: 4 }), (routes, addresses) => {
      const r = activeUplink(routes, { mainInterface: 'ether1', backupInterface: 'lte1', mainGateway: '192.0.2.1', backupGateway: '' }, addresses);
      expect(['main', 'backup', 'none', 'other']).toContain(r.state);
      expect(r.state === 'none').toBe(r.route === null);
      for (const row of routes) {
        const i = routeInterface(row, addresses);
        expect(i === null || typeof i === 'string').toBe(true);
      }
      const t = uplinkTransition(null, r.state);
      expect(t.event === null || t.event === 'wan_failover').toBe(true);
    }), fuzz());
  });

  const body = fc.record({
    mainInterface: fc.oneof(iface, fc.string({ maxLength: 70 })),
    mainGateway: fc.oneof(ip, fc.constant(''), fc.string({ maxLength: 16 })),
    backupInterface: fc.oneof(iface, fc.string({ maxLength: 70 })),
    backupGateway: fc.oneof(ip, fc.constant(''), fc.string({ maxLength: 16 })),
    probes: fc.oneof(fc.array(fc.oneof(ip, fc.string({ maxLength: 16 })), { maxLength: 3 }), fc.anything()),
    backupDistance: fc.oneof(fc.integer({ min: -5, max: 300 }), fc.string({ maxLength: 4 }), fc.constant(undefined)),
  }, { requiredKeys: [] });

  it('answers any body, and plans only allowed writes for one it accepts', () => {
    fc.assert(fc.property(body, fc.array(route, { maxLength: 6 }), fc.array(address, { maxLength: 4 }), (b, routes, addresses) => {
      const parsed = parseWanFailover(b);
      if ('error' in parsed) { expect(typeof parsed.error).toBe('string'); return; }
      const { input } = parsed;
      expect(input.mainInterface).not.toBe(input.backupInterface);
      expect(input.probes.length).toBeGreaterThan(0);
      expect(input.backupDistance).toBeGreaterThan(input.probes.length);
      const live: WfLive = {
        rosMajor: 7,
        interfaces: [input.mainInterface, input.backupInterface].map((name) => ({ name, type: 'ether' })),
        addresses, routes, dhcpClients: [], pppoeClients: [], nat: [], lists: [], members: [], bridgePorts: [], dnsServers: [],
      };
      for (const plan of [planWanFailover(input, live), planWanFailoverRemoval(live, input, [])]) {
        for (const s of plan.steps) expect(WF_WRITE_COMMANDS.has(s.command)).toBe(true);
        if (plan.problems.length) expect(plan.steps).toEqual([]);
      }
    }), fuzz());
  });
});
