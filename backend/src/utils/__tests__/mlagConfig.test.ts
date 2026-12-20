import { mlagConfigFindings, mlagBondConfigs, mlagPairConfigFindings, peerPortMissingVlans, type MlagConfigSnapshot } from '../mlagConfig';
import { fixFor, mlagPeerFix, noFixReason } from '../configHealthFixes';
import { ruleL3HwOffloadOff } from '../../services/changeGuard/configHealth';
import { mlagFindings, type MlagBond, type MlagBridge } from '../mlag';
import type { DeviceSnapshot } from '../../services/changeGuard/pathModel';

/**
 * One peer of a CRS317 pair on 7.25.3, set up as MikroTik's MLAG guide does:
 * peer port bond-peer (sfp-sfpplus15,16), client bond bond-srv1 with mlag-id
 * 10, PVID 10 and tagged VLAN 20, the peer port tagged in both.
 */
function peer(): MlagConfigSnapshot {
  return {
    bridges: [{ '.id': '*1', name: 'bridge1', 'vlan-filtering': 'true', 'protocol-mode': 'rstp', priority: '0x1000',
      'mlag-peer-port': 'bond-peer', 'mlag-priority': '50', disabled: 'false' }],
    bonds: [
      { '.id': '*A', name: 'bond-peer', mode: '802.3ad', slaves: 'sfp-sfpplus15,sfp-sfpplus16', 'lacp-rate': '1sec', 'mlag-id': 'none', mtu: '1500', disabled: 'false' },
      { '.id': '*B', name: 'bond-srv1', mode: '802.3ad', slaves: 'sfp-sfpplus1', 'lacp-rate': '1sec', 'mlag-id': '10', mtu: '1500', disabled: 'false' },
    ],
    bridgePorts: [
      { '.id': '*10', bridge: 'bridge1', interface: 'bond-peer', pvid: '1', 'frame-types': 'admit-only-vlan-tagged', priority: '0x80', 'path-cost': '10', edge: 'auto', disabled: 'false' },
      { '.id': '*11', bridge: 'bridge1', interface: 'bond-srv1', pvid: '10', 'frame-types': 'admit-all', priority: '0x80', 'path-cost': '10', edge: 'yes', disabled: 'false' },
      { '.id': '*12', bridge: 'bridge1', interface: 'ether1', pvid: '99', 'frame-types': 'admit-all', priority: '0x80', 'path-cost': '10', edge: 'auto', disabled: 'false' },
    ],
    bridgeVlans: [
      { '.id': '*20', bridge: 'bridge1', 'vlan-ids': '10', tagged: 'bond-peer', untagged: '', 'current-tagged': 'bond-peer', 'current-untagged': 'bond-srv1', dynamic: 'false', disabled: 'false' },
      { '.id': '*21', bridge: 'bridge1', 'vlan-ids': '20', tagged: 'bond-peer,bond-srv1', untagged: '', 'current-tagged': 'bond-peer,bond-srv1', 'current-untagged': '', dynamic: 'false', disabled: 'false' },
      { '.id': '*22', bridge: 'bridge1', 'vlan-ids': '99', tagged: '', untagged: 'ether1', 'current-tagged': '', 'current-untagged': 'ether1', dynamic: 'true', disabled: 'false' },
    ],
    switches: [{ '.id': '*0', name: 'switch1', type: 'Marvell-98DX8216', 'l3-hw-offloading': 'false' }],
  };
}
const rules = (s: MlagConfigSnapshot) => mlagConfigFindings(s).map((f) => f.rule);

describe('MLAG configuration checks (Discussion #85)', () => {
  it('a switch set up as the guide does has nothing to report', () => {
    expect(mlagConfigFindings(peer())).toEqual([]);
  });

  it('a switch without MLAG is left alone', () => {
    const s = peer();
    s.bridges[0]['mlag-peer-port'] = 'none';
    s.bonds[1]['mode'] = 'balance-rr';
    expect(mlagConfigFindings(s)).toEqual([]);
  });

  it('L3 hardware offloading on: critical, and the "turn it on" advice is never given to an MLAG switch', () => {
    const s = peer();
    s.switches![0]['l3-hw-offloading'] = 'true';
    expect(mlagConfigFindings(s)).toEqual([expect.objectContaining({ rule: 'mlag-l3-hw-offload', severity: 'critical', objects: ['switch1'] })]);
    const off = { ...peer(), vlanInterfaces: [{ name: 'vlan10', interface: 'bridge1' }, { name: 'vlan20', interface: 'bridge1' }],
      addresses: [{ address: '10.10.0.1/24', interface: 'vlan10' }, { address: '10.20.0.1/24', interface: 'vlan20' }] } as unknown as DeviceSnapshot;
    expect(ruleL3HwOffloadOff(off)).toEqual([]);
    expect(ruleL3HwOffloadOff({ ...off, bridges: [] } as DeviceSnapshot).map((f) => f.rule)).toEqual(['l3-hw-offload-off']);
  });

  it('VLAN filtering off on the MLAG bridge', () => {
    const s = peer();
    s.bridges[0]['vlan-filtering'] = 'false';
    expect(rules(s)).toEqual(['mlag-vlan-filtering-off']);
  });

  it('peer port not in the bridge', () => {
    const s = peer();
    s.bridgePorts = s.bridgePorts.filter((p) => p['interface'] !== 'bond-peer');
    expect(mlagConfigFindings(s)).toEqual([expect.objectContaining({ rule: 'mlag-peer-port-not-in-bridge', severity: 'critical', objects: ['bridge1', 'bond-peer'] })]);
  });

  it('peer port taking untagged frames in a VLAN other ports use', () => {
    const s = peer();
    Object.assign(s.bridgePorts[0], { 'frame-types': 'admit-all', pvid: '99' });
    expect(mlagConfigFindings(s)).toEqual([expect.objectContaining({ rule: 'mlag-peer-port-untagged-shared', severity: 'info', objects: ['bridge1', 'bond-peer', '99'] })]);
    // Its own untagged VLAN is fine.
    s.bridgePorts[0]['pvid'] = '4000';
    expect(rules(s)).toEqual([]);
  });

  it('a VLAN on an MLAG bond the peer port isn\'t tagged in, including the bond\'s PVID', () => {
    const s = peer();
    s.bridgeVlans[1] = { ...s.bridgeVlans[1], tagged: 'bond-srv1', 'current-tagged': 'bond-srv1' };
    s.bridgeVlans[0] = { ...s.bridgeVlans[0], tagged: '', 'current-tagged': '', 'current-untagged': '' };
    expect(peerPortMissingVlans(s, s.bridges[0])).toEqual([10, 20]);
    const [f] = mlagConfigFindings(s);
    expect(f).toMatchObject({ rule: 'mlag-peer-port-missing-vlans', severity: 'warning', objects: ['bridge1', 'bond-peer', '10', '20'] });
    // A VLAN only on a single-homed port (ether1, VLAN 99) doesn't need the peer link.
    expect(f.objects).not.toContain('99');
  });

  it('a peer port that\'s down still counts as tagged where it\'s configured', () => {
    // RouterOS 7.25.3 (a CHR) leaves an inactive port out of current-tagged:
    // the peer bond had no LACP partner, so only its configured tagged had it.
    const s = peer();
    s.bridgeVlans[0] = { ...s.bridgeVlans[0], 'current-tagged': '', 'current-untagged': 'bond-srv1' };
    s.bridgeVlans[1] = { ...s.bridgeVlans[1], 'current-tagged': 'bond-srv1' };
    expect(peerPortMissingVlans(s, s.bridges[0])).toEqual([]);
    expect(rules(s)).toEqual([]);
  });

  it('bond checks: not LACP, not in a bridge, slow LACP', () => {
    const s = peer();
    Object.assign(s.bonds[1], { mode: 'balance-xor', 'lacp-rate': '30secs' });
    // lacp-rate means nothing off 802.3ad (RouterOS 7.25.3 still prints it).
    expect(rules(s)).toEqual(['mlag-bond-not-lacp']);
    s.bonds[1]['mode'] = '802.3ad';
    expect(rules(s)).toEqual(['mlag-lacp-rate-slow']);
    const t = peer();
    t.bridgePorts = t.bridgePorts.filter((p) => p['interface'] !== 'bond-srv1');
    expect(mlagConfigFindings(t)).toEqual([expect.objectContaining({ rule: 'mlag-bond-not-in-bridge', objects: ['bond-srv1', '10', 'bridge1'] })]);
  });

  it('only the peer-port VLAN fix has a button, and its input is checked', () => {
    expect(fixFor('mlag-peer-port-missing-vlans', ['bridge1', 'bond-peer', '10', '20'])).toMatchObject({
      summary: 'Tag MLAG peer port bond-peer in VLANs 10, 20 on bridge1',
    });
    expect(mlagPeerFix(['bridge1', 'bond peer;', '10'])).toBeNull();
    expect(mlagPeerFix(['bridge1', 'bond-peer', '5000'])).toBeNull();
    expect(mlagPeerFix(['bridge1', 'bond-peer'])).toBeNull();
    for (const r of ['mlag-l3-hw-offload', 'mlag-vlan-filtering-off', 'mlag-peer-port-not-in-bridge', 'mlag-peer-port-untagged-shared',
      'mlag-bond-not-lacp', 'mlag-bond-not-in-bridge', 'mlag-lacp-rate-slow']) {
      expect(fixFor(r, ['x', 'y'])).toBeNull();
      expect(noFixReason(r)).not.toMatch(/more than one reasonable fix/);
    }
  });
});

describe('MLAG settings compared between the peers (Discussion #85)', () => {
  const side = (s: MlagConfigSnapshot, name: string) => ({
    device_name: name, bridgePriority: s.bridges[0]['priority'],
    bonds: new Map([...mlagBondConfigs(s, 'bridge1')].map(([, c]) => [10, c])),
  });

  it('reads each MLAG bond\'s settings, not the peer port\'s', () => {
    const c = mlagBondConfigs(peer(), 'bridge1');
    expect([...c.keys()]).toEqual(['bond-srv1']);
    expect(c.get('bond-srv1')).toEqual({ mode: '802.3ad', lacpRate: '1sec', pvid: 10, tagged: [20], untagged: [10], stpPriority: '0x80', pathCost: '10', edge: 'yes' });
  });

  it('two peers set up alike agree', () => {
    expect(mlagPairConfigFindings(side(peer(), 'sw1'), side(peer(), 'sw2'))).toEqual([]);
  });

  it('flags a different bridge priority, STP port settings, PVID, VLANs and LACP rate', () => {
    const b = peer();
    b.bridges[0]['priority'] = '0x8000';
    Object.assign(b.bridgePorts[1], { edge: 'auto', 'path-cost': '20', pvid: '11' });
    b.bridgeVlans[1] = { ...b.bridgeVlans[1], tagged: 'bond-peer', 'current-tagged': 'bond-peer' };
    b.bridgeVlans.push({ bridge: 'bridge1', 'vlan-ids': '30', tagged: 'bond-peer,bond-srv1', dynamic: 'false' });
    b.bonds[1]['lacp-rate'] = '30secs';
    const f = mlagPairConfigFindings(side(peer(), 'sw1'), side(b, 'sw2'));
    expect(f.map((x) => [x.code, x.severity])).toEqual([
      ['bridge-priority', 'warning'], ['bond-stp', 'warning'], ['bond-pvid', 'critical'], ['bond-vlans', 'warning'], ['bond-lacp-rate', 'warning'],
    ]);
    expect(f[1].text).toMatch(/path-cost 10 \/ 20, edge yes \/ auto/);
    expect(f[3].text).toMatch(/VLAN 20 only on sw1; VLAN 30 only on sw2/);
  });

  it('shows up among a pair\'s MLAG findings, once both sides have recorded their settings', () => {
    const br = (id: number, name: string, prio: string): MlagBridge => ({
      device_id: id, device_name: name, ros_version: '7.25.3', bridge_name: 'bridge1', mlag_peer_port: 'bond-peer', mlag_priority: 50,
      mlag_heartbeat: '5s', mlag_init_delay: '5s', mlag_lacp_fallback: false, mlag_state: 'connected', mlag_role: id === 1 ? 'primary' : 'secondary',
      mlag_state_changed_at: null, mlag_missing_vlans: [], mlag_bridge_priority: prio,
    });
    const bond = (id: number, pvid: number | null): MlagBond => ({
      device_id: id, bond: 'bond-srv1', bridge: 'bridge1', mlag_id: 10, is_peer_link: false, slaves: 'sfp-sfpplus1', running: true,
      active_ports: 'sfp-sfpplus1', inactive_ports: null, partner_sys_id: '02:00:00:00:00:01',
      config: pvid === null ? null : { mode: '802.3ad', lacpRate: '1sec', pvid, tagged: [20], untagged: [pvid], stpPriority: '0x80', pathCost: '10', edge: 'yes' },
    });
    const codes = (bonds: MlagBond[], p2 = '0x1000') => mlagFindings(br(1, 'sw1', '0x1000'), br(2, 'sw2', p2), bonds, new Map()).map((x) => x.code);
    expect(codes([bond(1, 10), bond(2, 10)])).toEqual([]);
    expect(codes([bond(1, 10), bond(2, 11)])).toEqual(['bond-pvid']);
    expect(codes([bond(1, 10), bond(2, null)], '0x8000')).toEqual(['bridge-priority']);
  });
});
