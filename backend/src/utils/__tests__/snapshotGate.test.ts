import { snapshotDue, isConfigChangeLine, SNAPSHOT_MAX_AGE_MS } from '../snapshotGate';

const now = new Date('2026-12-03T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const base = {
  onChange: true,
  lastExportAt: ago(3_600_000),
  logsReadAt: ago(60_000),
  logMark: 100,
  changeLogged: false,
  now,
};

describe('snapshotDue (#461)', () => {
  it('skips when the log was read since the last export and shows no change', () => {
    expect(snapshotDue(base)).toEqual({ due: false, reason: 'no-change' });
  });
  it('exports after a logged change', () => {
    expect(snapshotDue({ ...base, changeLogged: true })).toEqual({ due: true, reason: 'change-logged' });
  });
  it('exports every interval with the setting off', () => {
    expect(snapshotDue({ ...base, onChange: false }).due).toBe(true);
  });
  it('exports when it never exported, or has no log mark yet', () => {
    expect(snapshotDue({ ...base, lastExportAt: null }).reason).toBe('first');
    expect(snapshotDue({ ...base, logMark: null }).reason).toBe('first');
  });
  it('exports when the log was not read since the last export', () => {
    expect(snapshotDue({ ...base, logsReadAt: null }).reason).toBe('log-unread');
    expect(snapshotDue({ ...base, logsReadAt: ago(2 * 3_600_000) }).reason).toBe('log-unread');
  });
  it('exports at least daily', () => {
    expect(snapshotDue({ ...base, lastExportAt: ago(SNAPSHOT_MAX_AGE_MS) }).reason).toBe('daily');
    expect(snapshotDue({ ...base, lastExportAt: ago(SNAPSHOT_MAX_AGE_MS - 60_000) }).due).toBe(false);
  });
});

describe('isConfigChangeLine', () => {
  it.each([
    ['system,info', 'filter rule changed by api:admin@172.18.0.2/action:6 (/ip firewall filter set *4 disabled=yes)'],
    ['system,info', 'dhcp lease added by admin'],
    ['system,info', 'device removed by  (/interface wireguard remove back-to-home-vpn)'],
    ['system,info,account', 'route moved by winbox-3.41/tcp-msg(winbox):admin@192.168.88.2'],
  ])('%s: %s is a change', (topic, message) => {
    expect(isConfigChangeLine(topic, message)).toBe(true);
  });
  it.each([
    ['system,info,account', 'user admin logged in from 192.168.0.76 via api'],
    ['dhcp,info', 'defconf assigned 192.168.88.20 for 02:00:00:00:00:01'],
    ['wireless,info', 'something added by somebody'],
    ['system,info', 'router rebooted'],
  ])('%s: %s is not', (topic, message) => {
    expect(isConfigChangeLine(topic, message)).toBe(false);
  });
});
