import {
  facingPort, freeVlan, neighbourPort, portLeftovers, portReport, prepareSteps, vlanNaming,
} from '../adoptionPort';
import { collectCandidates, planInterface, TEMP_COMMENT, validatePlan, vlanNameProblem } from '../adoption';
import type { DeviceSnapshot, ManagementPath, RosRow } from '../../services/changeGuard/pathModel';
import { restoreScopeFor } from '../../services/changeGuard/scriptRestore';

/**
 * #702: a borrowed device on a VLAN-filtering bridge, as read from RouterOS
 * 7.25.3. ether2 is the uplink; the new device is on ether3.
 */
const port = (name: string, over: RosRow = {}): RosRow => ({
  '.id': `*${name}`, interface: name, bridge: 'bridge', pvid: '1', 'frame-types': 'admit-only-vlan-tagged', disabled: 'false', ...over,
});
const vlan = (id: number, tagged: string, untagged = ''): RosRow => ({
  bridge: 'bridge', 'vlan-ids': String(id), tagged, untagged, 'current-tagged': tagged, 'current-untagged': untagged, dynamic: 'false',
});
const snapshot = (over: Partial<Record<keyof DeviceSnapshot, RosRow[]>> = {}): DeviceSnapshot => ({
  addresses: [{ address: '10.0.10.2/24', interface: 'vlan10', disabled: 'false' }],
  interfaces: [], bonds: [], routes: [], arp: [], bridgeHosts: [], services: [], firewallFilter: [], mgmtConnections: [],
  bridges: [{ name: 'bridge', 'vlan-filtering': 'true', pvid: '1', 'frame-types': 'admit-only-vlan-tagged' }],
  bridgePorts: [port('ether2'), port('ether3')],
  bridgeVlans: [vlan(10, 'bridge,ether2,ether3'), vlan(11, 'bridge,ether2,ether3')],
  vlanInterfaces: [{ name: 'vlan10', interface: 'bridge', 'vlan-id': '10', disabled: 'false' }],
  ...over,
}) as unknown as DeviceSnapshot;
const path = (over: Partial<ManagementPath> = {}) => ({
  mgmtInterface: 'vlan10', bridge: 'bridge', ingressPort: 'ether2', ingressBond: null, mgmtParent: null, ...over,
}) as ManagementPath;

describe('portReport', () => {
  it('offers to prepare a tagged-only port, with a VLAN nothing uses', () => {
    const r = portReport(snapshot(), path(), 'ether3');
    expect(r).toMatchObject({ state: 'prepare', port: 'ether3', bridge: 'bridge', access: null, taggedVlans: [10, 11], tempVlan: 4090 });
    expect(r.reason).toMatch(/only takes tagged frames/);
  });

  it('needs nothing without VLAN filtering, or off a bridge', () => {
    expect(portReport(snapshot({ bridges: [{ name: 'bridge', 'vlan-filtering': 'false' }] }), path(), 'ether3'))
      .toMatchObject({ state: 'ready', access: 'bridge' });
    expect(portReport(snapshot(), path(), 'ether9')).toMatchObject({ state: 'ready', access: 'ether9', bridge: null });
  });

  it("uses the VLAN interface an access port's frames reach, not the bridge", () => {
    const s = snapshot({
      bridgePorts: [port('ether2'), port('ether3', { pvid: '10', 'frame-types': 'admit-all' })],
      bridgeVlans: [vlan(10, 'bridge,ether2', 'ether3')],
    });
    expect(portReport(s, path(), 'ether3')).toMatchObject({ state: 'ready', access: 'vlan10' });
  });

  it('uses the bridge when it is in the PVID itself', () => {
    const s = snapshot({
      bridges: [{ name: 'bridge', 'vlan-filtering': 'true', pvid: '1', 'frame-types': 'admit-all' }],
      bridgePorts: [port('ether2'), port('ether3', { 'frame-types': 'admit-all' })],
      bridgeVlans: [vlan(1, '', 'bridge,ether3'), vlan(10, 'bridge,ether2')],
    });
    expect(portReport(s, path(), 'ether3')).toMatchObject({ state: 'ready', access: 'bridge' });
  });

  it('prepares an access port in a VLAN the device has no interface in', () => {
    const s = snapshot({
      bridgePorts: [port('ether2'), port('ether3', { pvid: '30', 'frame-types': 'admit-all' })],
      bridgeVlans: [vlan(10, 'bridge,ether2,ether3'), vlan(30, 'ether2', 'ether3')],
    });
    const r = portReport(s, path(), 'ether3');
    expect(r.state).toBe('prepare');
    expect(r.reason).toMatch(/VLAN 30/);
  });

  it('never prepares the port the manager comes in on, or one that could be it', () => {
    expect(portReport(snapshot(), path({ ingressPort: 'ether3' }), 'ether3').blocker).toMatch(/reaches this device through ether3/);
    expect(portReport(snapshot(), path({ ingressBond: 'ether3' }), 'ether3').state).toBe('blocked');
    expect(portReport(snapshot(), path({ ingressPort: null }), 'ether3').blocker).toMatch(/can't tell/);
    expect(portReport(snapshot(), path({ mgmtInterface: null, bridge: null }), 'ether3').state).toBe('blocked');
    // Management on another interface altogether: this bridge's ports aren't it.
    expect(portReport(snapshot(), path({ mgmtInterface: 'ether1', bridge: null, ingressPort: null }), 'ether3').state).toBe('prepare');
  });

  it('leaves alone a port something else is behind, and a device already in 192.168.88.0/24', () => {
    expect(portReport(snapshot(), path(), 'ether3', [{ name: 'core-sw' }]).blocker).toMatch(/core-sw is connected through ether3 too/);
    const s = snapshot({ addresses: [{ address: '192.168.88.5/24', interface: 'ether5', disabled: 'false' }] });
    expect(portReport(s, path(), 'ether3').blocker).toMatch(/192\.168\.88\.0\/24/);
  });
});

describe('preparing the port and putting it back', () => {
  it('changes the port last, and never its tagged VLANs', () => {
    const steps = prepareSteps('bridge', 'ether3', '*1', 4090);
    expect(steps.map((s) => s.command)).toEqual(['/interface/vlan/add', '/interface/bridge/vlan/add', '/interface/bridge/port/set']);
    expect(steps[1].params).toMatchObject({ tagged: 'bridge', untagged: 'ether3', 'vlan-ids': '4090' });
    expect(steps[2].params).toEqual({ '.id': '*1', pvid: '4090', 'frame-types': 'admit-all' });
  });

  it('says what is still not as it was', () => {
    const before = port('ether3');
    expect(portLeftovers(before, 4090, { ports: [port('ether3')], vlans: [vlan(10, 'bridge')], vlanInterfaces: [] })).toEqual([]);
    const left = portLeftovers(before, 4090, {
      ports: [port('ether3', { pvid: '4090', 'frame-types': 'admit-all' })],
      vlans: [{ ...vlan(4090, 'bridge', 'ether3'), comment: TEMP_COMMENT }], vlanInterfaces: [{ name: 'mtm-adopt-4090' }],
    });
    expect(left).toHaveLength(4);
    expect(portLeftovers(before, 4090, { ports: [], vlans: [], vlanInterfaces: [] })[0]).toMatch(/no longer a bridge port/);
  });

  it('is covered by the restore the device runs by itself', () => {
    expect(restoreScopeFor('adoption.port')).toEqual(['vlanInterface', 'bridgePort', 'bridgeVlan', 'ipAddress']);
  });

  it('picks a VLAN free in rows, ranges, interfaces and PVIDs', () => {
    expect(freeVlan(snapshot({
      bridgeVlans: [vlan(0, ''), { bridge: 'bridge', 'vlan-ids': '4088-4090' }],
      vlanInterfaces: [{ 'vlan-id': '4087' }], bridgePorts: [port('ether2', { pvid: '4086' })],
    }))).toBe(4085);
    expect(freeVlan(snapshot({ bridgeVlans: [{ bridge: 'bridge', 'vlan-ids': '2-4094' }] }))).toBeNull();
  });
});

describe('which port the new device is on', () => {
  it('reads the port out of what discovery reports', () => {
    expect(neighbourPort('ether3,bridge')).toBe('ether3');
    expect(neighbourPort('bridge/ether3')).toBe('ether3');
    expect(neighbourPort('')).toBeNull();
  });
  it('ignores a VLAN interface it is seen on too, and refuses to choose between ports', () => {
    expect(facingPort(['ether3,bridge', 'L3_VLAN10_Server'], [port('ether3')])).toBe('ether3');
    expect(facingPort(['ether2', 'ether3'], [port('ether2'), port('ether3')])).toBeNull();
    expect(facingPort(['ether7'], [])).toBe('ether7');
  });
  it('keeps the port with each device that sees it', () => {
    const row = { neighbor_mac: 'AA:BB:CC:00:00:01', neighbor_address: '192.168.88.1', neighbor_identity: null, neighbor_platform: 'MikroTik' };
    expect(collectCandidates([
      { ...row, from_device_id: 1, from_interface: 'ether3' }, { ...row, from_device_id: 2, from_interface: 'sfp1' },
    ])[0].ports).toEqual({ 1: 'ether3', 2: 'sfp1' });
  });
});

describe('VLAN interface names', () => {
  const v = (name: string, id: number, parent = 'bridge') => ({ name, 'vlan-id': String(id), interface: parent });
  it("learns the borrowed device's way of naming", () => {
    expect(vlanNaming([v('L3_VLAN10_Server', 10), v('L3_VLAN11_Guest', 11)])).toEqual({
      names: { 10: 'L3_VLAN10_Server', 11: 'L3_VLAN11_Guest' }, prefix: 'L3_VLAN',
    });
    expect(vlanNaming([v('mgmt', 10), v('guest', 20)]).prefix).toBeNull();
    // VLAN 1 isn't in "vlan10", and a bare number isn't a way of naming.
    expect(vlanNaming([v('vlan10', 1)]).prefix).toBeNull();
    expect(vlanNaming([v('10', 10)]).prefix).toBeNull();
  });
  it('prefers the name on the bridge the new device is on', () => {
    expect(vlanNaming([v('wan10', 10, 'ether1'), v('lan10', 10)], 'bridge').names[10]).toBe('lan10');
  });
  it('uses the chosen name, and refuses one RouterOS lists would break on', () => {
    expect(planInterface({ mode: 'dhcp', vlanId: 10, vlanName: 'L3_VLAN10_Server' })).toBe('L3_VLAN10_Server');
    expect(planInterface({ mode: 'dhcp', vlanId: 10 })).toBe('bridge-vlan10');
    expect(vlanNameProblem('a,b')).not.toBeNull();
    expect(vlanNameProblem('x"y')).not.toBeNull();
    expect(vlanNameProblem(' lead')).not.toBeNull();
    expect(vlanNameProblem('V')).toBeNull();
    expect(validatePlan({ mode: 'dhcp', vlanId: 10, vlanName: 'a;b' }).ok).toBe(false);
  });
});
