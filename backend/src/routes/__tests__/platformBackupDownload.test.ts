// The one-time backup download link (#518): it streams the file, and a file
// that can't be read ends the download instead of the backend.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-pb-'));
process.env.BACKUPS_DIR = root;

jest.mock('../../config/database');
jest.mock('../../config/redis', () => ({ redis: { getdel: jest.fn() } }));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  settingsReadAdminWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/platformBackup/service', () => ({ APP_VERSION: 'test', MIN_PASSPHRASE: 12 }));

import request from 'supertest';
import express from 'express';
import platformBackupRoutes from '../platformBackup';
import { queryOne } from '../../config/database';
import { redis } from '../../config/redis';

const TOKEN = 'a'.repeat(48);
const dir = path.join(root, 'platform');
const app = express();
app.use('/api/platform-backup', platformBackupRoutes);

beforeAll(() => fs.mkdirSync(dir, { recursive: true }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  jest.mocked(redis.getdel).mockResolvedValue('7');
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const backup = (fileName: string) => jest.mocked(queryOne).mockResolvedValue({ file_name: fileName });

it('streams the backup with its size and name', async () => {
  fs.writeFileSync(path.join(dir, 'mtm-1.mtmbak'), 'backup-bytes');
  backup('mtm-1.mtmbak');
  const res = await request(app).get(`/api/platform-backup/download/${TOKEN}`).buffer(true)
    .parse((r, cb) => { let s = ''; r.on('data', (c) => { s += c; }); r.on('end', () => cb(null, s)); });
  expect(res.status).toBe(200);
  expect(res.headers['content-length']).toBe('12');
  expect(res.headers['content-disposition']).toBe('attachment; filename="mtm-1.mtmbak"');
  expect(res.body).toBe('backup-bytes');
});

it('says so when the file is gone', async () => {
  backup('mtm-gone.mtmbak');
  const res = await request(app).get(`/api/platform-backup/download/${TOKEN}`);
  expect(res.status).toBe(404);
  expect(res.body.error).toMatch(/no longer on this server/);
});

it('ends the download, not the process, when the file cannot be read', async () => {
  // A directory opens but fails on the first read (EISDIR).
  fs.mkdirSync(path.join(dir, 'mtm-dir.mtmbak'));
  backup('mtm-dir.mtmbak');
  await expect(request(app).get(`/api/platform-backup/download/${TOKEN}`)).rejects.toThrow();
  expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/download of mtm-dir\.mtmbak failed/));
});
