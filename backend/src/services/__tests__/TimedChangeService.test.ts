jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('../AlertService', () => ({ alertService: { dispatch: jest.fn() } }));
jest.mock('../mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn() }));

import { parseRevertAt, plannedChangeBack, MIN_LEAD_MS, type TimedChangeRow } from '../TimedChangeService';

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
