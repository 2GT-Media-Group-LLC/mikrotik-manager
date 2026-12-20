import { parseSiteVlan, parseDeploySpec, planSiteVlans, siteVlanCoverage, chooseBridge, SITE_VLAN_WRITE_COMMANDS, type SiteVlan, type SiteVlanLive } from '../siteVlans';

const defs: SiteVlan[] = [
  { vlanId: 10, name: 'Staff', description: null },
  { vlanId: 20, name: 'Cameras', description: null },
  { vlanId: 30, name: 'Guest', description: 'Internet only' },
];

/** A switch: VLAN filtering on, trunks ether1 and the bridge, ether5 an access port in VLAN 10. */
const live = (): SiteVlanLive => ({
  bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'true' }],
  bridgeVlans: [
    { '.id': '*V1', bridge: 'bridge', 'vlan-ids': '10', tagged: 'bridge,ether1', untagged: 'ether5', comment: 'staff' },
    { '.id': '*V2', bridge: 'bridge', 'vlan-ids': '99', tagged: 'bridge,ether1', untagged: '', comment: 'Mgmt' },
    { '.id': '*D1', bridge: 'bridge', 'vlan-ids': '1', tagged: '', untagged: 'ether2', dynamic: 'true' },
  ],
  bridgePorts: [
    { '.id': '*P1', bridge: 'bridge', interface: 'ether1', pvid: '1' },
    { '.id': '*P2', bridge: 'bridge', interface: 'ether2', pvid: '1' },
    { '.id': '*P5', bridge: 'bridge', interface: 'ether5', pvid: '10' },
  ],
});

describe('Site VLANs (#662)', () => {
  it('checks a VLAN', () => {
    expect(parseSiteVlan({ vlan_id: '20', name: ' Cameras ', description: '' })).toEqual({ vlanId: 20, name: 'Cameras', description: null });
    expect(parseSiteVlan({ vlan_id: 4095, name: 'x' })).toEqual({ error: expect.stringMatching(/1 to 4094/) });
    expect(parseSiteVlan({ vlan_id: 5, name: '' })).toEqual({ error: expect.stringMatching(/name/) });
    expect(parseSiteVlan({ vlan_id: 5, name: 'a\nb' })).toEqual({ error: expect.stringMatching(/one line/) });
  });

  it('checks a deploy against the site list and the ports', () => {
    expect(parseDeploySpec({ vlan_ids: [40] }, [10, 20])).toEqual({ error: "VLAN 40 is not in this site's list" });
    expect(parseDeploySpec({ vlan_ids: [10], ports: { 10: { tagged: ['ether1'], untagged: ['ether1'] } } }, [10]))
      .toEqual({ error: "VLAN 10: ether1 can't be both tagged and an access port" });
    expect(parseDeploySpec({ vlan_ids: [10, 20], ports: { 10: { untagged: ['ether3'] }, 20: { untagged: ['ether3'] } } }, [10, 20]))
      .toEqual({ error: expect.stringMatching(/one VLAN only/) });
  });

  it('a new VLAN goes on with its name, tagged on the trunks by default', () => {
    const p = planSiteVlans(defs, live(), { vlanIds: [20], bridge: null });
    expect(p.bridge).toBe('bridge');
    expect(p.trunks).toEqual(['bridge', 'ether1']);
    expect(p.steps).toEqual([{ command: '/interface/bridge/vlan/add', params: { bridge: 'bridge', 'vlan-ids': '20', comment: 'Cameras', tagged: 'bridge,ether1' }, description: expect.any(String) }]);
    expect(p.cells).toEqual([{ vlanId: 20, name: 'Cameras', state: 'add', notes: [] }]);
    expect(p.steps.every((s) => SITE_VLAN_WRITE_COMMANDS.has(s.command))).toBe(true);
  });

  it('a VLAN already there gets its name; ports are only added, never taken away', () => {
    const p = planSiteVlans(defs, live(), { vlanIds: [10], bridge: null, ports: { 10: { tagged: ['ether2'], untagged: [] } } });
    expect(p.steps.map((s) => s.params)).toEqual([{ '.id': '*V1', tagged: 'bridge,ether1,ether2', comment: 'Staff' }]);
    expect(p.cells[0]).toEqual({ vlanId: 10, name: 'Staff', state: 'update', notes: ['tagged + ether2', 'name staff → Staff'] });
  });

  it('nothing to do when the device already matches', () => {
    const l = live();
    l.bridgeVlans[0]['comment'] = 'Staff';
    const p = planSiteVlans(defs, l, { vlanIds: [10], bridge: null });
    expect(p.steps).toEqual([]);
    expect(p.cells[0].state).toBe('ok');
  });

  it('an access port moves: out of its old VLAN first, into the new one, then its PVID', () => {
    const p = planSiteVlans(defs, live(), { vlanIds: [30], bridge: null, ports: { 30: { tagged: ['ether1'], untagged: ['ether5'] } } });
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/interface/bridge/vlan/set', { '.id': '*V1', untagged: '' }],
      ['/interface/bridge/vlan/add', { bridge: 'bridge', 'vlan-ids': '30', comment: 'Guest', tagged: 'ether1', untagged: 'ether5' }],
      ['/interface/bridge/port/set', { '.id': '*P5', pvid: '30' }],
    ]);
    expect(p.change).toEqual({ kind: 'batch', changes: expect.arrayContaining([
      { kind: 'port.vlan', port: 'ether5', pvid: 30, tagged: [], untagged: [30] },
      { kind: 'vlan.add', bridge: 'bridge', vlanId: 30, tagged: ['ether1'], untagged: ['ether5'] },
    ]) });
  });

  it('an entry shared by several VLANs keeps its name and isn\'t edited', () => {
    const l = live();
    l.bridgeVlans.push({ '.id': '*V3', bridge: 'bridge', 'vlan-ids': '20,21', tagged: 'ether1', untagged: '', comment: 'cams' });
    const ok = planSiteVlans(defs, l, { vlanIds: [20], bridge: null, ports: { 20: { tagged: ['ether1'], untagged: [] } } });
    expect(ok.steps).toEqual([]);
    expect(ok.cells[0]).toMatchObject({ state: 'ok', notes: [expect.stringMatching(/name stays/)] });
    const more = planSiteVlans(defs, l, { vlanIds: [20], bridge: null, ports: { 20: { tagged: ['ether2'], untagged: [] } } });
    expect(more.cells[0].state).toBe('blocked');
    expect(more.steps).toEqual([]);
  });

  it('refuses ports not in the bridge, the bridge as an access port, and tagging an access port', () => {
    expect(planSiteVlans(defs, live(), { vlanIds: [20], bridge: null, ports: { 20: { tagged: ['sfp1'], untagged: [] } } }).cells[0])
      .toMatchObject({ state: 'blocked', notes: ['Not in bridge: sfp1'] });
    expect(planSiteVlans(defs, live(), { vlanIds: [20], bridge: null, ports: { 20: { tagged: [], untagged: ['bridge'] } } }).cells[0].state).toBe('blocked');
    expect(planSiteVlans(defs, live(), { vlanIds: [10], bridge: null, ports: { 10: { tagged: ['ether5'], untagged: [] } } }).cells[0])
      .toMatchObject({ state: 'blocked', notes: [expect.stringMatching(/ether5 is an access port/)] });
  });

  it('says when VLAN filtering is off, and picks or asks for the bridge', () => {
    const l = live();
    l.bridges[0]['vlan-filtering'] = 'false';
    expect(planSiteVlans(defs, l, { vlanIds: [20], bridge: null }).cautions).toEqual([expect.stringMatching(/VLAN filtering is off/)]);
    const two: SiteVlanLive = { ...live(), bridges: [{ name: 'a' }, { name: 'b' }] };
    expect(chooseBridge(two, null)).toEqual({ error: expect.stringMatching(/choose one/) });
    expect(chooseBridge(two, 'b')).toEqual({ bridge: 'b' });
    expect(planSiteVlans(defs, { bridges: [], bridgeVlans: [], bridgePorts: [] }, { vlanIds: [10], bridge: null }).blocked).toMatch(/no bridge/);
  });

  it('coverage: present, named differently, unnamed, missing, and VLANs not in the list', () => {
    const cov = siteVlanCoverage(defs, [
      { device_id: 1, vlan_id: 10, name: 'Staff' }, { device_id: 1, vlan_id: 20, name: 'cams' },
      { device_id: 1, vlan_id: 30, name: 'VLAN 30' }, { device_id: 1, vlan_id: 99, name: 'Mgmt' },
      { device_id: 1, vlan_id: 1, name: 'VLAN 1' }, // the default PVID: not worth listing
    ], [1, 2]);
    expect(cov[0].vlans.map((v) => v.state)).toEqual(['ok', 'renamed', 'unnamed']);
    expect(cov[0].vlans[1].device_name).toBe('cams');
    expect(cov[0].extra).toEqual([{ vlan_id: 99, name: 'Mgmt' }]);
    expect(cov[1].vlans.every((v) => v.state === 'missing')).toBe(true);
  });
});
