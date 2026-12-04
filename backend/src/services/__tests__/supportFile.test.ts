jest.mock('../../config/database');
jest.mock('../../utils/crypto', () => ({ decrypt: () => 'pw' }));
jest.mock('../jumpHosts', () => ({ routeOf: () => null }));

const calls: { cmd: string; params?: Record<string, string> }[] = [];
let files: Record<string, string>[] = [];
let fileBytes = Buffer.alloc(0);
let failMake: string | null = null;
let freeBytes = 500_000_000;

jest.mock('../mikrotik/RouterOSClient', () => ({
  RouterOSClient: jest.fn().mockImplementation(() => ({
    connect: jest.fn(async () => {}),
    disconnect: jest.fn(),
    execute: jest.fn(async (cmd: string, params: Record<string, string> = {}, queries: string[] = []) => {
      calls.push({ cmd, params });
      if (cmd === '/file/print') {
        const q = queries[0]?.replace('?name=', '');
        return q ? files.filter((f) => f.name === q) : files;
      }
      if (cmd === '/system/resource/print') return [{ 'free-hdd-space': String(freeBytes), 'total-hdd-space': '1000000000' }];
      if (cmd === '/system/sup-output') {
        if (failMake) throw new Error(failMake);
        files.push({ name: `${params.name}.rif`, size: String(fileBytes.length) });
        return [];
      }
      if (cmd === '/file/remove') { files = files.filter((f) => f.name !== params.numbers); return []; }
      return [];
    }),
    readFileChunk: jest.fn(async (_f: string, off: number, n: number) => fileBytes.subarray(off, off + n)),
  })),
}));

import { query } from '../../config/database';
import { startSupportFile, supportFileStatus, takeSupportFile, resetSupportFileJobs, SUPPORT_FILE, timing } from '../supportFile';

timing.settleMs = 1;

const device = (over: Record<string, unknown> = {}) => ({
  id: 7, name: 'core', ip_address: '10.0.0.1', api_port: 8728, api_tls: false, api_username: 'u',
  api_password_encrypted: 'x', ssh_only: false, ros_version: '7.25.2', jump_host_id: null, ...over,
});

const settle = async () => {
  for (let i = 0; i < 50 && supportFileStatus(7).status === 'running'; i++) await new Promise((r) => setTimeout(r, 5));
};

beforeEach(() => {
  jest.useRealTimers();
  resetSupportFileJobs();
  calls.length = 0;
  files = [{ name: 'mtm-supout-aaaaaaaaaaaa.rif', size: '10' }, { name: 'flash/keep.rif', size: '5' }];
  fileBytes = Buffer.from('--BEGIN ROUTEROS SUPOUT SECTION\r\nabcd\r\n--END ROUTEROS SUPOUT SECTION\r\n'.repeat(3000));
  failMake = null;
  freeBytes = 500_000_000;
  (query as jest.Mock).mockResolvedValue([device()]);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

it('makes the file, reads it back whole, and removes it and earlier leftovers from the device', async () => {
  expect((await startSupportFile(7)).status).toBe('running');
  await settle();
  const view = supportFileStatus(7);
  expect(view).toMatchObject({ status: 'ready', bytes: fileBytes.length });
  expect(takeSupportFile(7)!.equals(fileBytes)).toBe(true);
  // Collected once.
  expect(takeSupportFile(7)).toBeNull();
  expect(supportFileStatus(7).status).toBe('none');
  // Only our files went: the leftover and this one; the device's own .rif stays.
  expect(files.map((f) => f.name)).toEqual(['flash/keep.rif']);
  const made = calls.find((c) => c.cmd === '/system/sup-output')!.params!.name;
  expect(SUPPORT_FILE.test(`${made}.rif`)).toBe(true);
});

it('refuses RouterOS before 7.13 and SSH-only devices without touching them', async () => {
  (query as jest.Mock).mockResolvedValue([device({ ros_version: '6.49.19' })]);
  await startSupportFile(7); await settle();
  expect(supportFileStatus(7)).toMatchObject({ status: 'failed', error: expect.stringMatching(/7\.13.*Winbox/) });
  (query as jest.Mock).mockResolvedValue([device({ ssh_only: true })]);
  await startSupportFile(7); await settle();
  expect(supportFileStatus(7).error).toMatch(/SSH only/);
  expect(calls).toEqual([]);
});

it('refuses when the device is short of storage', async () => {
  freeBytes = 2_000_000;
  await startSupportFile(7); await settle();
  expect(supportFileStatus(7)).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Not made: only .* making a support file needs/) });
  expect(calls.some((c) => c.cmd === '/system/sup-output')).toBe(false);
});

it('a failure is reported, and the file is removed anyway', async () => {
  failMake = 'not enough permissions (9)';
  await startSupportFile(7); await settle();
  expect(supportFileStatus(7)).toMatchObject({ status: 'failed', error: expect.stringMatching(/isn't allowed/) });
  expect(calls.filter((c) => c.cmd === '/file/remove').length).toBeGreaterThan(0);
  expect(takeSupportFile(7)).toBeNull();
});

it('a second start while one runs joins it', async () => {
  await startSupportFile(7);
  await startSupportFile(7);
  await settle();
  expect(calls.filter((c) => c.cmd === '/system/sup-output')).toHaveLength(1);
});
