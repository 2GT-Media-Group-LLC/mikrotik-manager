import {
  portVlanState, planPortRevert, planIsEmpty, buildPortRevertScript, revertOnEvent, revertMismatches,
  parseDeviceClock, deviceStartFor, describePortState, revertWrites, changedSince, revertLogSummary,
} from '../timedPortRevert';

const bp = (o: Record<string, string> = {}) => ({
  '.id': '*5', interface: 'ether5', bridge: 'bridge1', pvid: '10', 'frame-types': 'admit-all', 'ingress-filtering': 'true', ...o,
});
const vlan = (id: string, ids: string, tagged: string, untagged: string, o: Record<string, string> = {}) => ({
  '.id': id, bridge: 'bridge1', 'vlan-ids': ids, tagged, untagged, ...o,
});

describe('portVlanState', () => {
  it('reads the port and its role in each static row of its bridge', () => {
    const s = portVlanState([bp(), bp({ '.id': '*6', interface: 'ether6' })], [
      vlan('*A', '10', 'ether1', 'ether5'),
      vlan('*B', '20,30', 'ether1,ether5', ''),
      vlan('*C', '40', 'ether1', ''),
      vlan('*D', '50', 'ether5', '', { dynamic: 'true' }),
      vlan('*E', '60', 'ether5', '', { bridge: 'bridge2' }),
    ], 'ether5');
    expect(s).toEqual({
      portId: '*5', bridge: 'bridge1', pvid: '10', frameTypes: 'admit-all', ingressFiltering: 'true',
      rows: { '*A': { vlanIds: '10', role: 'untagged' }, '*B': { vlanIds: '20,30', role: 'tagged' }, '*C': { vlanIds: '40', role: null } },
    });
  });

  it('has no rows for a port outside a bridge', () => {
    expect(portVlanState([], [vlan('*A', '10', 'ether5', '')], 'ether5')).toMatchObject({ portId: null, bridge: null, rows: {} });
  });
});

describe('planPortRevert', () => {
  const before = portVlanState([bp()], [vlan('*A', '10', '', 'ether5'), vlan('*B', '20', 'ether1,ether5', '')], 'ether5');

  it('puts back only what the change touched', () => {
    // Access on VLAN 30: a new row *C, and out of *A and *B.
    const after = portVlanState([bp({ pvid: '30', 'frame-types': 'admit-only-untagged-and-priority-tagged' })],
      [vlan('*A', '10', '', ''), vlan('*B', '20', 'ether1', ''), vlan('*C', '30', '', 'ether5')], 'ether5');
    expect(planPortRevert('ether5', before, after)).toEqual({
      port: 'ether5', portId: '*5',
      portProps: { pvid: '10', 'frame-types': 'admit-all' },
      rows: [
        { id: '*A', vlanIds: '10', role: 'untagged', created: false },
        { id: '*B', vlanIds: '20', role: 'tagged', created: false },
        { id: '*C', vlanIds: '30', role: null, created: true },
      ],
    });
  });

  it('is empty when nothing changed', () => {
    expect(planIsEmpty(planPortRevert('ether5', before, before))).toBe(true);
  });

  it('leaves a row another port joined alone', () => {
    const after = portVlanState([bp()], [vlan('*A', '10', '', 'ether5'), vlan('*B', '20', 'ether1,ether5,ether7', '')], 'ether5');
    expect(planIsEmpty(planPortRevert('ether5', before, after))).toBe(true);
  });
});

describe('buildPortRevertScript', () => {
  const plan = {
    port: 'ether5', portId: '*5', portProps: { pvid: '10', 'ingress-filtering': 'true' },
    rows: [
      { id: '*A', vlanIds: '10', role: 'untagged' as const, created: false },
      { id: '*C', vlanIds: '30', role: null, created: true },
    ],
  };
  const s = buildPortRevertScript(plan, 'bridge1', 'timed change 7');

  it('sets the bridge port back by id', () => {
    expect(s).toContain('/interface bridge port set *5 pvid="10" ingress-filtering="yes"');
  });

  it('puts the port back in its old list and keeps the other members', () => {
    expect(s).toContain(':foreach x in=[/interface bridge vlan get *A tagged] do={ :if ($x != $p) do={ :set t ($t, $x) } }');
    expect(s).toContain(':set u ($u, $p); /interface bridge vlan set *A tagged=$t untagged=$u');
    expect(s).toContain('/interface bridge vlan add bridge="bridge1" vlan-ids="10" untagged=$p');
  });

  it('removes a row the change made once it is empty', () => {
    expect(s).toContain(':if (([:len $t] + [:len $u]) = 0) do={ /interface bridge vlan remove *C }');
    expect(s).not.toContain('vlan-ids="30"');
  });

  it('quotes the port name', () => {
    expect(buildPortRevertScript({ ...plan, port: 'a"$b' }, 'bridge1', 'x')).toContain(':local p "a\\"\\$b"');
  });

  it('skips ids that are not RouterOS ids', () => {
    const bad = buildPortRevertScript({ ...plan, portId: 'x; /system reboot', rows: [{ id: '*A; /system reboot', vlanIds: '1', role: null, created: false }] }, 'b', 'x');
    expect(bad).not.toContain('reboot');
  });
});

describe('revertOnEvent', () => {
  it('removes the scheduler before running the script', () => {
    const e = revertOnEvent('mtm-timed-3');
    expect(e.indexOf('/system scheduler remove')).toBeLessThan(e.indexOf('/system script run'));
    expect(e).toContain('/system script remove [find name="mtm-timed-3"]');
  });
});

describe('revertMismatches', () => {
  const plan = {
    port: 'ether5', portId: '*5', portProps: { pvid: '10' },
    rows: [{ id: '*A', vlanIds: '10', role: 'untagged' as const, created: false }, { id: '*C', vlanIds: '30', role: null, created: true }],
  };
  it('is empty once the port is back', () => {
    const now = portVlanState([bp()], [vlan('*A', '10', '', 'ether5')], 'ether5');
    expect(revertMismatches(plan, now)).toEqual([]);
  });
  it('lists what is still changed', () => {
    const now = portVlanState([bp({ pvid: '30' })], [vlan('*A', '10', '', ''), vlan('*C', '30', '', 'ether5')], 'ether5');
    expect(revertMismatches(plan, now)).toEqual(['pvid is 30, not 10', 'VLAN 10: not a member, not untagged', 'VLAN 30: untagged, not not a member']);
  });
});

describe('device clock', () => {
  it('reads both date formats', () => {
    expect(parseDeviceClock('2026-12-08', '15:04:05')).toBe(Date.UTC(2026, 11, 8, 15, 4, 5));
    expect(parseDeviceClock('dec/08/2026', '15:04:05')).toBe(Date.UTC(2026, 11, 8, 15, 4, 5));
    expect(parseDeviceClock('8.12.2026', '15:04:05')).toBeNull();
  });

  const now = new Date('2026-12-08T15:00:00Z');
  it('uses the device offset and keeps its date format', () => {
    const r = deviceStartFor({ date: '2026-12-08', time: '16:00:00', 'gmt-offset': '+01:00', 'time-zone-name': 'manual' }, now, new Date('2026-12-09T08:30:00Z'));
    expect(r).toEqual({ startDate: '2026-12-09', startTime: '09:30:00', skewSec: 0 });
    const old = deviceStartFor({ date: 'dec/08/2026', time: '16:00:00', 'gmt-offset': '+01:00' }, now, new Date('2026-12-09T08:30:00Z'));
    expect(old?.startDate).toBe('dec/09/2026');
  });

  it('fires at the right moment on a device whose clock is off', () => {
    const r = deviceStartFor({ date: '2026-12-08', time: '16:05:00', 'gmt-offset': '+01:00', 'time-zone-name': 'manual' }, now, new Date('2026-12-09T08:30:00Z'));
    expect(r).toEqual({ startDate: '2026-12-09', startTime: '09:35:00', skewSec: 300 });
  });

  it('follows a daylight-saving change in the device zone', () => {
    // Europe/Berlin: +01:00 in March before the 29th, +02:00 after.
    const n = new Date('2026-03-27T12:00:00Z');
    const r = deviceStartFor({ date: '2026-03-27', time: '13:00:00', 'gmt-offset': '+01:00', 'time-zone-name': 'Europe/Berlin' }, n, new Date('2026-03-30T08:00:00Z'));
    expect(r).toEqual({ startDate: '2026-03-30', startTime: '10:00:00', skewSec: 0 });
  });

  it('gives up on a clock it cannot read', () => {
    expect(deviceStartFor({ date: '', time: '' }, now, now)).toBeNull();
  });
});

describe('describePortState', () => {
  it('names the port type', () => {
    expect(describePortState({ pvid: '20', frameTypes: 'admit-only-untagged-and-priority-tagged' })).toBe('PVID 20, access');
    const tagged = { '*1': { vlanIds: '20', role: 'tagged' as const } };
    expect(describePortState({ pvid: '1', frameTypes: 'admit-all', rows: tagged })).toBe('PVID 1, hybrid');
    expect(describePortState({ pvid: '1', frameTypes: 'admit-only-vlan-tagged', rows: tagged })).toBe('PVID 1, trunk');
    expect(describePortState({ pvid: '1', frameTypes: 'admit-all', rows: {} })).toBe('PVID 1, access');
    expect(describePortState({ pvid: null, frameTypes: null })).toBe('PVID 1');
  });
});

describe('revertWrites', () => {
  const plan = {
    port: 'ether5', portId: '*5', portProps: { pvid: '10' },
    rows: [
      { id: '*A', vlanIds: '10', role: 'untagged' as const, created: false },
      { id: '*B', vlanIds: '20', role: 'tagged' as const, created: false },
      { id: '*C', vlanIds: '30', role: null, created: true },
      { id: '*D', vlanIds: '40', role: null, created: true },
    ],
  };
  it('sets the port back, keeps other members, and removes an emptied new row', () => {
    const w = revertWrites(plan, [bp({ pvid: '30' })], [
      vlan('*A', '10', 'ether1', ''),
      vlan('*C', '30', '', 'ether5'),
      vlan('*D', '40', 'ether7', 'ether5'),
    ], 'bridge1');
    expect(w).toEqual([
      { path: '/interface/bridge/port/set', params: { '.id': '*5', pvid: '10' } },
      { path: '/interface/bridge/vlan/set', params: { '.id': '*A', tagged: 'ether1', untagged: 'ether5' } },
      { path: '/interface/bridge/vlan/add', params: { bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether5' } },
      { path: '/interface/bridge/vlan/remove', params: { '.id': '*C' } },
      { path: '/interface/bridge/vlan/set', params: { '.id': '*D', tagged: 'ether7', untagged: '' } },
    ]);
  });
  it('leaves a bridge port that is gone', () => {
    expect(revertWrites({ ...plan, rows: [] }, [], [], 'bridge1')).toEqual([]);
  });
});

// #700: ebs-10's case. ether5 was PVID 1, tagged only on VLANs 10-13, set to
// PVID 10 access, and found at the check as PVID 12, admit-all.
describe('changedSince and revertLogSummary (#700)', () => {
  const ports = (pvid: string, ft: string) => [bp({ pvid, 'frame-types': ft })];
  const rows = (role10: 'tagged' | 'untagged', others: boolean) => [
    vlan('*A', '10', role10 === 'tagged' ? 'bridge1,ether5' : 'bridge1', role10 === 'untagged' ? 'ether5' : ''),
    ...['11', '12', '13'].map((v, i) => vlan(`*${'BCD'[i]}`, v, others ? 'bridge1,ether5' : 'bridge1', '')),
  ];
  const before = portVlanState(ports('1', 'admit-only-vlan-tagged'), rows('tagged', true), 'ether5');
  const after = portVlanState(ports('10', 'admit-only-untagged-and-priority-tagged'), rows('untagged', false), 'ether5');
  const plan = planPortRevert('ether5', before, after);

  it('names what was changed again after the timed change was set', () => {
    const now = portVlanState(ports('12', 'admit-all'), rows('untagged', false), 'ether5');
    expect(changedSince(plan, after, now)).toEqual([
      'pvid 12 (the change set 10)',
      'frame-types admit-all (the change set admit-only-untagged-and-priority-tagged)',
    ]);
  });

  it('is empty when the port is still as the change left it, or back as it was', () => {
    expect(changedSince(plan, after, after)).toEqual([]);
    expect(changedSince(plan, after, before)).toEqual([]);
  });

  it('reads whether the script ran, and its failed steps, from the switch log', () => {
    const name = 'mtm-timed-7';
    const label = 'timed change 7';
    expect(revertLogSummary(['dhcp lease', 'MikroMan: changed ether5 back (timed change 7)'], name, label))
      .toEqual({ ran: true, failed: [] });
    expect(revertLogSummary([
      'MikroMan: could not set back VLAN 10 on ether5 (timed change 7)',
      'MikroMan: changed ether5 back (timed change 7)',
      'MikroMan: could not set back VLAN 10 on ether5 (timed change 17)',
    ], name, label)).toEqual({ ran: true, failed: ['could not set back VLAN 10 on ether5'] });
    expect(revertLogSummary(['MikroMan: mtm-timed-7 failed'], name, label))
      .toEqual({ ran: true, failed: ['the script stopped with an error'] });
    expect(revertLogSummary(['MikroMan: changed ether5 back (timed change 17)'], name, label))
      .toEqual({ ran: null, failed: [] });
  });
});
