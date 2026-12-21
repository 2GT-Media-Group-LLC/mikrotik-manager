jest.mock('../../config/redis', () => ({ redis: {}, createRedisConnection: jest.fn() }));
jest.mock('../../config/database');
jest.mock('../../config/influxdb');
jest.mock('../mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn() }));
jest.mock('../AlertService', () => ({ alertService: { dispatch: jest.fn().mockResolvedValue(undefined) } }));

import { query } from '../../config/database';
import { alertService } from '../AlertService';
import { PollerService } from '../PollerService';
import { extendPlannedOutage, openOutage, plannedReasons, CLOSE_PLANNED_SQL } from '../plannedDowntime';
import { plannedOutages } from '../offlineAlerts';

// #674: outages in a maintenance window are recorded as planned, and their
// offline alert is held back.
const HOUR = 3_600_000;
let windows: Record<string, unknown>[] = [];
let openRows: { id: number }[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  windows = [{
    id: 7, name: 'Sunday updates', device_ids: [], site_id: 3, active: true, recurring_cron: null,
    start_at: new Date(Date.now() - HOUR), end_at: new Date(Date.now() + HOUR),
  }];
  openRows = [];
  jest.mocked(query).mockImplementation((async (sql: string) => {
    if (sql.includes('reboot_expected_until > NOW()')) return [];
    if (sql.includes('firmware_rollout_devices')) return [];
    if (sql.includes('FROM maintenance_windows')) return windows;
    if (sql.includes('app_timezone')) return [{ value: 'UTC' }];
    if (sql.includes('upstream_device_id FROM devices')) return [{ id: 45, name: 'sw1', site_id: 3, upstream_device_id: null }];
    if (sql.includes('SELECT id FROM device_availability')) return openRows;
    return [];
  }) as never);
});

const calls = (needle: string) => jest.mocked(query).mock.calls.filter(([sql]) => String(sql).includes(needle));

describe('planned downtime in the outage history', () => {
  it('finds the window covering a device', async () => {
    const r = (await plannedReasons([45])).get(45);
    expect(r).toMatchObject({ kind: 'window', windowId: 7, reason: 'the maintenance window "Sunday updates"' });
    expect((await plannedOutages([45])).get(45)).toBe('the maintenance window "Sunday updates"');
  });

  it('opens a planned outage in a window, and a plain one outside it', async () => {
    await openOutage(45);
    let [, params] = calls('INSERT INTO device_availability')[0];
    expect(params).toEqual([45, windows[0].end_at, 'window', 'the maintenance window "Sunday updates"', 7]);

    windows = [];
    jest.mocked(query).mockClear();
    await openOutage(45);
    [, params] = calls('INSERT INTO device_availability')[0];
    expect(params).toEqual([45, null, null, null, null]);
  });

  it('still opens the outage when the planned check fails', async () => {
    jest.mocked(query).mockImplementation((async (sql: string) => {
      if (sql.includes('INSERT')) return [];
      throw new Error('db down');
    }) as never);
    await openOutage(45);
    expect(calls('INSERT INTO device_availability')[0][1]).toEqual([45, null, null, null, null]);
  });

  it('extends an open planned outage while its reason lasts, and only then', async () => {
    await extendPlannedOutage(45);
    expect(calls('UPDATE device_availability')).toHaveLength(0); // nothing open

    openRows = [{ id: 9 }];
    await extendPlannedOutage(45);
    expect(calls('UPDATE device_availability')[0][1]).toEqual([9, windows[0].end_at]);

    jest.mocked(query).mockClear();
    windows = [];
    await extendPlannedOutage(45);
    expect(calls('UPDATE device_availability')).toHaveLength(0);
  });

  it('closes a planned part still running at the moment the device came back', () => {
    expect(CLOSE_PLANNED_SQL).toContain('WHEN planned_until >= NOW() - make_interval(secs => 120) THEN NOW()');
  });
});

describe('offline alerts in a maintenance window', () => {
  type TestPoller = {
    announceOffline(deviceId: number, device: unknown, prevStatus: string, message: string): Promise<void>;
  };
  const poller = Object.create(PollerService.prototype) as TestPoller;
  const device = { id: 45, name: 'sw1', site_id: 3, intermittent: false };

  it('holds the alert back while the window is on', async () => {
    await poller.announceOffline(45, device, 'online', 'timed out');
    expect(alertService.dispatch).not.toHaveBeenCalled();
    expect(calls('UPDATE devices SET offline_alert')[0][1]).toEqual([45, 'deferred']);
  });

  it('leaves it to the device above when that one is still down too', async () => {
    windows = [];
    const graph = [{ id: 45, name: 'sw1', status: 'offline', upstream_device_id: 10, failing: true },
      { id: 10, name: 'core', status: 'offline', upstream_device_id: null, failing: true }];
    const base = jest.mocked(query).getMockImplementation()!;
    jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) =>
      (sql.includes('AS failing') ? graph : base(sql, params as never))) as never);
    await poller.announceOffline(45, { ...device, offline_alert: 'deferred' }, 'offline', 'timed out');
    expect(alertService.dispatch).not.toHaveBeenCalled();
    expect(calls('UPDATE devices SET offline_alert')[0][1]).toEqual([45, 'behind']);
  });

  it('alerts once the window is over and the device is still down', async () => {
    windows = [];
    await poller.announceOffline(45, { ...device, offline_alert: 'deferred' }, 'offline', 'timed out');
    expect(alertService.dispatch).toHaveBeenCalledWith('device_offline',
      expect.stringContaining('sw1 is still offline after'), expect.objectContaining({ deviceId: 45 }));
  });
});
