// Cancel during a download (#586): the download is stopped on the device and
// nothing reboots, rather than waiting out the download and carrying on.
const query = jest.fn();
const queryOne = jest.fn();
jest.mock('../../config/database', () => ({ query: (...a: unknown[]) => query(...a), queryOne: (...a: unknown[]) => queryOne(...a) }));
jest.mock('../BackupService', () => ({ BackupService: jest.fn() }));

/** Every collector made, so the test can see which one was asked to stop. */
const collectors: Record<string, jest.Mock>[] = [];
let stopDownload: (() => void) | null = null;
let downloadStatus = 'New version is available';
jest.mock('../mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation(() => {
    const c = {
      connect: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn(),
      checkForUpdates: jest.fn().mockResolvedValue({ 'installed-version': '7.25.2', 'latest-version': '7.25.3' }),
      getUptimeSeconds: jest.fn().mockResolvedValue(1000),
      getSystemResource: jest.fn().mockResolvedValue({ 'free-hdd-space': String(100 * 1048576) }),
      // Blocks, as RouterOS's download does, until something stops it.
      downloadUpdate: jest.fn().mockImplementation(() => new Promise((resolve) => {
        stopDownload = () => resolve({ status: { state: 'available', message: downloadStatus, percent: null, mib: null }, peakPercent: 40, rows: 3 });
      })),
      cancelUpdateDownload: jest.fn().mockImplementation(async () => { stopDownload?.(); }),
      getUpdateStatusParsed: jest.fn().mockImplementation(async () => (
        downloadStatus.startsWith('Downloaded')
          ? { state: 'downloaded', message: downloadStatus, percent: null, mib: null }
          : { state: 'available', message: downloadStatus, percent: null, mib: null })),
      reboot: jest.fn().mockResolvedValue(undefined),
    };
    collectors.push(c);
    return c;
  }),
}));

import { FirmwareOrchestrator } from '../FirmwareOrchestrator';

const device = { id: 8, name: 'TEST', ip_address: '192.168.0.51' };
const rollout = { id: 5, name: 'r', pre_backup: false, kind: 'routeros', package_source: 'mikrotik' };
const item = { id: 77, device_id: 8, wave: 1 };

type Internals = {
  activeRolloutId: number | null;
  upgradeDevice: (r: unknown, i: unknown) => Promise<boolean>;
};

/** What the item was last set to: status and error. */
const lastItemUpdate = () => {
  const sets = query.mock.calls.filter(([sql]) => /UPDATE firmware_rollout_devices SET status=/.test(String(sql)));
  const [, params] = sets[sets.length - 1];
  return params as unknown[];
};

beforeEach(() => {
  collectors.length = 0;
  stopDownload = null;
  downloadStatus = 'New version is available';
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockResolvedValue(device);
});

async function cancelMidDownload() {
  const o = new FirmwareOrchestrator();
  const inner = o as unknown as Internals;
  inner.activeRolloutId = rollout.id;
  const done = inner.upgradeDevice(rollout, item);
  // Wait until the download has started, then press Cancel.
  for (let i = 0; i < 50 && !stopDownload; i++) await new Promise((r) => setImmediate(r));
  expect(stopDownload).not.toBeNull();
  o.cancel(rollout.id);
  return done;
}

it('stops the download on the device and does not reboot', async () => {
  expect(await cancelMidDownload()).toBe(false);
  // The cancel went out on a connection of its own, as the download holds the first.
  expect(collectors.length).toBeGreaterThanOrEqual(2);
  expect(collectors[1].cancelUpdateDownload).toHaveBeenCalled();
  expect(collectors.every((c) => c.reboot.mock.calls.length === 0)).toBe(true);
  const [, status, error] = lastItemUpdate();
  expect(status).toBe('skipped');
  expect(error).toMatch(/Cancelled while downloading 7\.25\.3\. Nothing was rebooted, and the device stays on 7\.25\.2\.$/);
});

it('warns when the image had already landed, as RouterOS installs it at the next reboot', async () => {
  downloadStatus = 'Downloaded, please reboot router to upgrade it';
  expect(await cancelMidDownload()).toBe(false);
  expect(collectors.every((c) => c.reboot.mock.calls.length === 0)).toBe(true);
  const [, status, error] = lastItemUpdate();
  expect(status).toBe('skipped');
  expect(error).toMatch(/installs a downloaded image at its next reboot/);
});

it('leaves other rollouts alone', () => {
  const o = new FirmwareOrchestrator();
  (o as unknown as Internals).activeRolloutId = 6;
  o.cancel(rollout.id);
  expect(collectors).toHaveLength(0);
});
