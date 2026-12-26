import {
  classifyPlanned, commandReboots, plannedOfflineItem, timeLeftPhrase, PLANNED_REBOOT_MIN,
  type PlannedDevice, type PlannedInput,
} from '../plannedDowntime';
import type { MaintenanceWindowRow } from '../maintenance';

// #674: which outages are planned, and until when.
const now = new Date('2026-09-06T02:30:00Z');
const min = (n: number) => new Date(now.getTime() + n * 60_000);
const dev = (name: string, site_id: number | null, upstream_device_id: number | null = null): PlannedDevice => ({ name, site_id, upstream_device_id });

const input = (over: Partial<PlannedInput>): PlannedInput => ({
  deviceIds: [],
  now,
  timeZone: 'UTC',
  windows: [],
  devices: new Map(),
  rebootUntil: new Map(),
  inRollout: new Set(),
  ...over,
});

const window = (over: Partial<MaintenanceWindowRow>): MaintenanceWindowRow => ({
  id: 7, name: 'Sunday updates', device_ids: [], site_id: null,
  start_at: '2026-09-06T02:00:00Z', end_at: '2026-09-06T04:00:00Z', recurring_cron: null, active: true, ...over,
});

describe('classifyPlanned', () => {
  it('marks a device in a maintenance window planned until the window ends', () => {
    const r = classifyPlanned(input({ deviceIds: [1], devices: new Map([[1, dev('sw1', 3)]]), windows: [window({ site_id: 3 })] }));
    expect(r.get(1)).toEqual({ kind: 'window', reason: 'the maintenance window "Sunday updates"', until: new Date('2026-09-06T04:00:00Z'), windowId: 7, byDeviceId: null });
  });

  it('leaves a device outside the window, or in another site, unplanned', () => {
    const r = classifyPlanned(input({
      deviceIds: [1, 2], devices: new Map([[1, dev('sw1', 4)], [2, dev('sw2', 3)]]),
      windows: [window({ site_id: 3, start_at: '2026-09-06T03:00:00Z' })],
    }));
    expect(r.size).toBe(0);
  });

  it('knows a reboot MikroMan sent and a rollout working on the device', () => {
    const r = classifyPlanned(input({
      deviceIds: [1, 2, 3], devices: new Map([[1, dev('a', null)], [2, dev('b', null)], [3, dev('c', null)]]),
      rebootUntil: new Map([[1, min(8)], [3, min(-1)]]), inRollout: new Set([2]),
    }));
    expect(r.get(1)).toMatchObject({ kind: 'reboot', until: min(8), reason: 'a reboot sent by MikroMan' });
    expect(r.get(2)).toMatchObject({ kind: 'rollout', until: min(PLANNED_REBOOT_MIN), reason: 'a firmware upgrade' });
    // A reboot that has run out doesn't count.
    expect(r.has(3)).toBe(false);
  });

  it('marks a device behind one MikroMan is upgrading, whatever its site', () => {
    const devices = new Map([[10, dev('core', 3)], [11, dev('access', 3, 10)], [12, dev('ap', 5, 11)]]);
    const r = classifyPlanned(input({ deviceIds: [11, 12], devices, inRollout: new Set([10]) }));
    expect(r.get(11)).toMatchObject({ kind: 'upstream', byDeviceId: 10, reason: "MikroMan's upgrade of core, which it is behind" });
    // In another site, so not named: whoever sees this device may not see that one.
    expect(r.get(12)).toMatchObject({ kind: 'upstream', byDeviceId: null, reason: "MikroMan's upgrade of the router it connects through" });
  });

  it('with a way up known, a device in the same site but not behind it stays unplanned', () => {
    const devices = new Map([[10, dev('core', 3)], [20, dev('edge', 3)], [11, dev('access', 3, 20)]]);
    const r = classifyPlanned(input({ deviceIds: [11], devices, rebootUntil: new Map([[10, min(5)]]) }));
    expect(r.has(11)).toBe(false);
  });

  it('with no way up known, falls back to another device in the same site', () => {
    const devices = new Map([[10, dev('core', 3)], [11, dev('access', 3)], [12, dev('other-site', 4)], [13, dev('no-site', null)]]);
    const r = classifyPlanned(input({ deviceIds: [11, 12, 13], devices, rebootUntil: new Map([[10, min(5)]]) }));
    expect(r.get(11)).toMatchObject({ kind: 'upstream', until: min(5), reason: "MikroMan's reboot of core, in the same site" });
    expect(r.has(12)).toBe(false);
    expect(r.has(13)).toBe(false);
  });

  it('a busy device is planned for its own reason, not its neighbor', () => {
    const devices = new Map([[10, dev('core', 3)], [11, dev('access', 3)]]);
    const r = classifyPlanned(input({ deviceIds: [10, 11], devices, inRollout: new Set([10, 11]) }));
    expect(r.get(10)?.kind).toBe('rollout');
    expect(r.get(11)?.kind).toBe('rollout');
  });

  it('names the window but runs to the latest end of every reason', () => {
    const r = classifyPlanned(input({
      deviceIds: [1], devices: new Map([[1, dev('sw1', 3)]]),
      windows: [window({ end_at: '2026-09-06T02:35:00Z' })], rebootUntil: new Map([[1, min(10)]]),
    }));
    expect(r.get(1)).toMatchObject({ kind: 'window', windowId: 7, until: min(10) });
  });

  it('takes the window that ends last when two cover the device', () => {
    const r = classifyPlanned(input({
      deviceIds: [1], devices: new Map([[1, dev('sw1', 3)]]),
      windows: [window({ id: 1, name: 'short', end_at: '2026-09-06T03:00:00Z' }), window({ id: 2, name: 'long' })],
    }));
    expect(r.get(1)).toMatchObject({ windowId: 2, reason: 'the maintenance window "long"' });
  });
});

describe('commandReboots', () => {
  it.each([
    '/system reboot',
    '/system/reboot',
    'system reboot',
    ':delay 5s; /system reboot',
    '/system package update install',
    '/system/package/update/install',
    '/system package update\ninstall',
  ])('reboots: %s', (cmd) => expect(commandReboots(cmd)).toBe(true));

  it.each([
    '/system identity print',
    '/system routerboard print',
    '# /system reboot',
    '/system package update check-for-updates',
    '/system scheduler add name=reboot on-event=foo',
  ])('does not reboot: %s', (cmd) => expect(commandReboots(cmd)).toBe(false));
});

describe('plannedOfflineItem', () => {
  it('is info, says why and how long, and that it is not counted', () => {
    const item = plannedOfflineItem({ id: 4, name: 'sw1' }, {
      kind: 'window', reason: 'the maintenance window "Sunday updates"', until: min(25), windowId: 7, byDeviceId: null,
    }, now);
    expect(item).toMatchObject({ sev: 'info', category: 'availability', title: 'sw1 is in a maintenance window', path: '/devices/4' });
    expect(item.body).toContain('Offline during the maintenance window "Sunday updates", for about 25 more minutes.');
    expect(item.body).toContain('counted against availability');
  });

  it('calls other planned work what it is', () => {
    const item = plannedOfflineItem({ id: 4, name: 'sw1' }, {
      kind: 'reboot', reason: 'a reboot sent by MikroMan', until: min(5), windowId: null, byDeviceId: null,
    }, now);
    expect(item.title).toBe('sw1 is down for planned work');
  });

  it('leaves the time out for a window with no real end', () => {
    expect(timeLeftPhrase(new Date(now.getTime() + 100 * 365 * 86_400_000), now)).toBe('');
    expect(timeLeftPhrase(min(1), now)).toBe('about 1 more minute');
    expect(timeLeftPhrase(min(180), now)).toBe('about 3 more hours');
    expect(timeLeftPhrase(min(4 * 1440), now)).toBe('about 4 more days');
  });
});
