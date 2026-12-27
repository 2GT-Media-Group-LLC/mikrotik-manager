/** Cables to an SNMP switch that spanning tree proves (#729), on the reporter's network. */
import { snmpSwitchLinks, linkCosts, type Sighting, type SnmpMapSwitch } from '../snmpSwitchLinks';
import { resolveStpUpstreams, type StpBridge } from '../../../utils/stpUpstream';

const ROOT = '0x4000.02:58:B4:92:73:FC';
const SW_MAC = '02:25:3C:1C:3D:CD';
const SW = `0x5000.${SW_MAC}`;
const [ROUTER, HEX, CAP, WAP] = [1, 2, 3, 4];

const bridge = (device_id: number, o: Partial<StpBridge & { designated_cost: number | null }> = {}): StpBridge & { designated_cost?: number | null } => ({
  device_id, bridge_name: 'bridge', bridge_id: `0x8000.02:00:00:00:00:0${device_id}`, root_bridge: false, root_bridge_id: ROOT,
  root_port: 'ether1', root_path_cost: 40000, designated_bridge_id: SW, designated_cost: 20000, site_id: 1, ...o,
});
const router = bridge(ROUTER, { bridge_id: ROOT, root_bridge: true, root_port: 'none', root_path_cost: 0, designated_bridge_id: null, designated_cost: null });
const wap = bridge(WAP, { root_path_cost: 20000, designated_bridge_id: ROOT, designated_cost: 0 });
const heard = (from: number, port: string, o: Partial<Sighting> = {}): Sighting => ({
  from_device_id: from, from_interface: port, to_device_id: null, neighbor_address: '192.0.2.115', neighbor_mac: SW_MAC, link_type: 'mndp', ...o,
});
const behind = (id: number, o: Partial<Sighting> = {}) => heard(ROUTER, 'ether2', { to_device_id: id, neighbor_address: `192.0.2.${id}`, neighbor_mac: `02:00:00:00:00:0${id}`, ...o });
const sw = (o: Partial<SnmpMapSwitch> = {}): SnmpMapSwitch => ({
  extId: 'ext-snmp5', siteId: 1, name: 'poe-switch', address: '192.0.2.115', addresses: new Set(['192.0.2.115']), ...o,
});

function solve(o: { bridges?: ReturnType<typeof bridge>[]; links?: Sighting[]; switches?: SnmpMapSwitch[]; rate?: number | null; sites?: Record<number, number> } = {}) {
  const bridges = o.bridges ?? [router, bridge(HEX), bridge(CAP), wap];
  // The router hears the switch and both devices behind it on one port; the wAP hears it through the router.
  const links = o.links ?? [heard(ROUTER, 'ether2'), behind(HEX), behind(CAP), heard(WAP, 'ether1')];
  return snmpSwitchLinks({
    switches: o.switches ?? [sw()], bridges, links,
    verdicts: resolveStpUpstreams(bridges, links.map((l) => ({ ...l, from_device_id: l.from_device_id }))),
    siteOf: (id) => o.sites?.[id] ?? 1, rateOf: () => (o.rate === undefined ? 1000 : o.rate),
  });
}
const run = (o: Parameters<typeof solve>[0] = {}) => solve(o).links.map((l) => `${l.deviceId}:${l.port}>${l.extId}:${l.rootEnd}`);
const BELOW = [`${HEX}:ether1>ext-snmp5:from`, `${CAP}:ether1>ext-snmp5:from`];

describe('cables to an SNMP switch', () => {
  it('joins the devices below it by their root ports, and the router above it by its cost', () => {
    expect(run()).toEqual([...BELOW, `${ROUTER}:ether2>ext-snmp5:to`]);
  });

  it('draws nothing above it when another switch is in between', () => {
    const far = (id: number) => bridge(id, { root_path_cost: 60000, designated_cost: 40000 });
    expect(run({ bridges: [router, far(HEX), far(CAP), wap] })).toEqual(BELOW);
  });

  it('draws nothing above it when the port’s speed is unknown or its cost doesn’t fit', () => {
    expect(run({ rate: null })).toEqual(BELOW);
    expect(run({ rate: 10000 })).toEqual(BELOW);
  });

  it('draws nothing above it when the devices below disagree on its cost', () => {
    expect(run({ bridges: [router, bridge(HEX), bridge(CAP, { designated_cost: 4 }), wap] })).toEqual(BELOW);
  });

  it('draws nothing above it when LLDP names something else on the port, but a device below it is fine', () => {
    const other = heard(ROUTER, 'ether2', { neighbor_mac: '02:00:00:00:00:99', neighbor_address: '192.0.2.99', link_type: 'lldp' });
    expect(run({ links: [heard(ROUTER, 'ether2'), other] })).toEqual(BELOW);
    expect(run({ links: [heard(ROUTER, 'ether2'), behind(HEX, { link_type: 'lldp' })] })).toContain(`${ROUTER}:ether2>ext-snmp5:to`);
  });

  it('draws nothing above it when two devices fit equally', () => {
    const twin = bridge(WAP, { root_path_cost: 0, root_port: 'ether9', designated_bridge_id: ROOT, designated_cost: 0 });
    expect(run({ bridges: [router, bridge(HEX), bridge(CAP), twin], links: [heard(ROUTER, 'ether2'), heard(WAP, 'ether2')] })).toEqual(BELOW);
  });

  it('draws nothing without spanning tree, or when no device heard the switch’s MAC', () => {
    const none = (id: number) => bridge(id, { designated_bridge_id: null, designated_cost: null, root_bridge_id: null, root_port: null });
    expect(run({ bridges: [none(ROUTER), none(HEX)] })).toEqual([]);
    expect(run({ links: [behind(HEX)] })).toEqual([]);
  });

  it('keeps to the switch’s own site, where another site reuses its address', () => {
    expect(run({ switches: [sw({ siteId: 2 })] })).toEqual([]);
    expect(run({ sites: { [HEX]: 2 } })).toEqual([BELOW[1], `${ROUTER}:ether2>ext-snmp5:to`]);
  });

  it('names neither of two SNMP devices heard with one MAC', () => {
    expect(run({ switches: [sw(), sw({ extId: 'ext-snmp6', address: '192.0.2.116', addresses: new Set(['192.0.2.116']) })],
      links: [heard(ROUTER, 'ether2'), heard(ROUTER, 'ether3', { neighbor_address: '192.0.2.116' })] })).toEqual([]);
  });

  it('knows both of spanning tree’s cost tables', () => {
    expect([100, 1000, 2500, 10000].map(linkCosts)).toEqual([[200000, 19], [20000, 4], [8000], [2000, 2]]);
  });
});

describe('one SNMP switch behind another', () => {
  // The kitchen switch hangs off the PoE switch, and an access point off it; the router hears both on ether2.
  const MAC2 = '02:98:3E:20:E0:17';
  const AP = 5;
  const kitchen = sw({ extId: 'ext-snmp6', name: 'kitchen', address: '192.0.2.116', addresses: new Set(['192.0.2.116']) });
  const below2 = (o: Parameters<typeof bridge>[1] = {}) => bridge(AP, { designated_bridge_id: `0x6000.${MAC2}`, designated_cost: 40000, root_path_cost: 60000, ...o });
  const heard2 = (from: number, port: string, o: Partial<Sighting> = {}) => heard(from, port, { neighbor_address: '192.0.2.116', neighbor_mac: MAC2, ...o });
  const trunks = (o: { ap?: ReturnType<typeof bridge>; links?: Sighting[]; switches?: SnmpMapSwitch[]; bridges?: ReturnType<typeof bridge>[]; rate?: number | null } = {}) => solve({
    switches: o.switches ?? [sw(), kitchen], bridges: o.bridges ?? [router, bridge(HEX), wap, o.ap ?? below2()], rate: o.rate,
    links: o.links ?? [heard(ROUTER, 'ether2'), heard2(ROUTER, 'ether2'), behind(HEX), behind(AP), heard(WAP, 'ether1'), heard2(WAP, 'ether1')],
  }).trunks;
  const JOINED = [{ source: 'ext-snmp5', target: 'ext-snmp6' }];

  it('joins the two when the second is one link further from the root on the same port (#729)', () => {
    expect(trunks()).toEqual(JOINED);
    expect(trunks({ switches: [kitchen, sw()] })).toEqual(JOINED);
  });

  it('draws nothing when another switch is in between, or could be', () => {
    expect(trunks({ ap: below2({ designated_cost: 60000 }) })).toEqual([]);
    // 4,000: two links at 10 G with something between them, or one at 5 G.
    expect(trunks({ ap: below2({ designated_cost: 24000 }) })).toEqual([]);
  });

  it('draws nothing when the first switch’s own place above isn’t proven', () => {
    expect(trunks({ rate: null })).toEqual([]);
  });

  it('draws nothing when the second is heard on another port, or not at all', () => {
    expect(trunks({ links: [heard(ROUTER, 'ether2'), heard2(ROUTER, 'ether3'), behind(HEX)] })).toEqual([]);
    expect(trunks({ links: [heard(ROUTER, 'ether2'), behind(HEX)] })).toEqual([]);
  });

  it('draws nothing for a switch with no managed device below it', () => {
    expect(trunks({ bridges: [router, bridge(HEX), wap] })).toEqual([]);
  });

  it('draws nothing across trees or sites', () => {
    expect(trunks({ ap: below2({ root_bridge_id: '0x1000.02:00:00:00:00:99' }) })).toEqual([]);
    expect(trunks({ switches: [sw(), { ...kitchen, siteId: 2 }] })).toEqual([]);
  });

  it('goes no deeper, where two switches can cost the same', () => {
    const MAC3 = '02:9D:AD:19:F7:2A';
    const third = sw({ extId: 'ext-snmp7', address: '192.0.2.117', addresses: new Set(['192.0.2.117']) });
    const out = trunks({ switches: [sw(), kitchen, third],
      bridges: [router, bridge(HEX), below2(), bridge(6, { designated_bridge_id: `0x7000.${MAC3}`, designated_cost: 60000, root_path_cost: 80000 })],
      links: [heard(ROUTER, 'ether2'), heard2(ROUTER, 'ether2'), heard(ROUTER, 'ether2', { neighbor_address: '192.0.2.117', neighbor_mac: MAC3 })] });
    expect(out).toEqual(JOINED);
  });
});
