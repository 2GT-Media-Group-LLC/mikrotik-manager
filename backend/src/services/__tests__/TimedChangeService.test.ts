jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('../AlertService', () => ({ alertService: { dispatch: jest.fn() } }));
jest.mock('../mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn() }));

import { parseRevertAt, plannedChangeBack, check, MIN_LEAD_MS, type TimedChangeRow } from '../TimedChangeService';
import { query, queryOne } from '../../config/database';
import { DeviceCollector } from '../mikrotik/DeviceCollector';
import { portVlanState, planPortRevert } from '../../utils/timedPortRevert';

describe('parseRevertAt', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  it('takes a time far enough ahead', () => {
    expect(parseRevertAt('2026-12-09T12:00:00Z', now)).toEqual({ at: new Date('2026-12-09T12:00:00Z') });
  });
  it('refuses a missing, bad, too-soon or too-far time', () => {
    expect(parseRevertAt(undefined, now)).toHaveProperty('error');
    expect(parseRevertAt('tomorrow', now)).toHaveProperty('error');
    expect(parseRevertAt(new Date(now.getTime() + MIN_LEAD_MS - 1000).toISOString(), now)).toHaveProperty('error');
    expect(parseRevertAt('2028-01-01T00:00:00Z', now)).toHaveProperty('error');
  });
});

describe('plannedChangeBack', () => {
  const row = (frameTypes: string) => ({
    port: 'ether5',
    plan_json: {
      before: {
        portId: '*5', bridge: 'bridge1', pvid: '10', frameTypes, ingressFiltering: 'true',
        rows: { '*A': { vlanIds: '10', role: 'untagged' }, '*B': { vlanIds: '20-22', role: 'tagged' }, '*C': { vlanIds: '30', role: null } },
      },
    },
  }) as unknown as TimedChangeRow;

  it('describes the old trunk for Change Guard', () => {
    expect(plannedChangeBack(row('admit-all'))).toEqual({
      kind: 'port.vlan', port: 'ether5', pvid: 10, tagged: [20, 21, 22], untagged: [10],
      mode: 'trunk', replaceTagged: true, taggedOnly: false,
    });
  });
  it('and an old access port', () => {
    expect(plannedChangeBack(row('admit-only-untagged-and-priority-tagged'))).toMatchObject({ mode: 'access', replaceTagged: false });
  });
});

// #700: the entry is gone at the check both when it ran and when it was
// removed by hand, so the message comes from the switch's log, not a guess.
describe('check, when the port is not back', () => {
  const bp = (pvid: string, ft: string) => ({ '.id': '*5', interface: 'ether5', bridge: 'bridge1', pvid, 'frame-types': ft, 'ingress-filtering': 'true' });
  const rows = (untagged10: boolean, member: boolean) => [
    { '.id': '*A', bridge: 'bridge1', 'vlan-ids': '10', tagged: untagged10 ? 'bridge1' : 'bridge1,ether5', untagged: untagged10 ? 'ether5' : '' },
    { '.id': '*B', bridge: 'bridge1', 'vlan-ids': '11', tagged: member ? 'bridge1,ether5' : 'bridge1', untagged: '' },
  ];
  const before = portVlanState([bp('1', 'admit-only-vlan-tagged')], rows(false, true), 'ether5');
  const after = portVlanState([bp('10', 'admit-only-untagged-and-priority-tagged')], rows(true, false), 'ether5');
  const row = {
    id: 7, device_id: 3, kind: 'port.vlan', port: 'ether5', summary: 's', revert_at: '2026-12-18T17:50:00Z',
    scheduler_name: 'mtm-timed-7', plan_json: { plan: planPortRevert('ether5', before, after), before, after },
    bridge: 'bridge1', status: 'scheduled', message: null, created_by: 'admin', created_at: '', checked_at: null,
  } as unknown as TimedChangeRow;

  const run = async (log: string[] | Error) => {
    (queryOne as jest.Mock).mockResolvedValue({ id: 3, name: 'MT-RB962' });
    (query as jest.Mock).mockReset().mockResolvedValue([]);
    const exec = jest.fn(async (path: string) => {
      if (path === '/system/scheduler/print') return [];
      if (path === '/interface/bridge/port/print') return [bp('12', 'admit-all')];
      if (path === '/interface/bridge/vlan/print') return rows(true, false);
      if (path === '/log/print') { if (log instanceof Error) throw log; return log.map((message) => ({ message })); }
      return [];
    });
    (DeviceCollector as unknown as jest.Mock).mockImplementation(() => ({ connect: jest.fn(), disconnect: jest.fn(), exec }));
    await check(row, new Date('2026-12-18T17:55:00Z'));
    const finish = (query as jest.Mock).mock.calls.find((c) => String(c[0]).includes('finished_at'));
    return { status: finish?.[1][1], message: String(finish?.[1][2]) };
  };

  it("doesn't say it ran when the log has no sign of it, and says the port was changed again", async () => {
    const r = await run(['something else']);
    expect(r.status).toBe('failed');
    expect(r.message).not.toMatch(/^It ran/);
    expect(r.message).toMatch(/log has no sign of it running/);
    expect(r.message).toMatch(/ether5 was also changed after this was set: pvid 12 \(the change set 10\)/);
    expect(r.message).toMatch(/isn't back as it was: pvid is 12, not 1/);
  });

  it('quotes the failed steps when the log shows it ran', async () => {
    const r = await run(['MikroMan: could not set back bridge port ether5 (timed change 7)', 'MikroMan: changed ether5 back (timed change 7)']);
    expect(r.message).toMatch(/^It ran, but the switch logged: could not set back bridge port ether5\./);
  });

  it("says so when the log can't be read", async () => {
    const r = await run(new Error('no policy'));
    expect(r.message).toMatch(/log couldn't be read/);
  });
});
