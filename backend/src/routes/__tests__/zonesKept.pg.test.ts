/**
 * A removed device's zone setup is kept by its serial number and can be taken
 * back when the device is added again (#713), against a real Postgres.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    // As the real middleware leaves a site-scoped account with no site chosen:
    // its sites as the scope, its highest role.
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        const roles = Object.values(user.siteRoles);
        user.role = roles.includes('admin') ? 'admin' : roles.includes('operator') ? 'operator' : 'viewer';
        req.siteId = Object.keys(user.siteRoles).map(Number);
      }
      req.user = user;
      next();
    },
  };
});
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('zones of a device that was removed (#713)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let removeDevice: typeof import('../../services/deviceRemoval').removeDevice;
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-zoneskept-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_zoneskept';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-zoneskept-key-0123456789abcdef0123456';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    removeDevice = require('../../services/deviceRemoval').removeDevice;
    app = express();
    app.use(express.json());
    app.use('/api/devices', require('../devices').default);
  });
  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const add = async (serial: string | null) => (await db.query<{ id: number }>(
    `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, serial_number) VALUES ('gw', '192.0.2.1', 'u', 'x', $1) RETURNING id`, [serial]))[0]!.id;
  const zones = (id: number, enabled = true, zone = 'LAN') => db.query(
    `INSERT INTO firewall_zone_configs (device_id, config, desired, enabled, applied_at, applied_by, interface_zones)
     VALUES ($1, $2, '[]', $3, NOW(), 'ron', '{"bridge":"LAN"}')`, [id, JSON.stringify({ zones: [zone] }), enabled]);
  const kept = () => db.query<{ serial_number: string; config: { zones: string[] } }>(`SELECT serial_number, config FROM firewall_zone_kept ORDER BY 1`);
  const restore = (id: number) => request(app).post(`/api/devices/${id}/firewall/zones/restore`);

  beforeEach(async () => {
    currentUser = { userId: 2, username: 'admin', role: 'admin' };
    await db.query('DELETE FROM devices');
    await db.query('DELETE FROM firewall_zone_kept');
  });

  it('comes back with the device, once', async () => {
    const first = await add('SER1');
    await zones(first);
    expect(await removeDevice(first)).toBe(true);
    expect(await kept()).toHaveLength(1);

    const again = await add('SER1');
    expect((await restore(again)).status).toBe(200);
    expect(await db.query(`SELECT device_id, enabled, applied_by, interface_zones FROM firewall_zone_configs`))
      .toEqual([{ device_id: again, enabled: true, applied_by: 'ron', interface_zones: { bridge: 'LAN' } }]);
    expect(await kept()).toEqual([]);
    expect((await restore(again)).status).toBe(409);
  });

  it('keeps the latest setup, and nothing for zones that were off or a device with no serial', async () => {
    for (const zone of ['OLD', 'NEW']) { const d = await add('SER1'); await zones(d, true, zone); await removeDevice(d); }
    const off = await add('SER2'); await zones(off, false); await removeDevice(off);
    const none = await add(null); await zones(none); await removeDevice(none);
    expect((await kept()).map((k) => [k.serial_number, k.config.zones])).toEqual([['SER1', ['NEW']]]);
  });

  it('replaces one kept over a year ago, and drops the others that old', async () => {
    for (const s of ['SER1', 'SER3']) { const d = await add(s); await zones(d); await removeDevice(d); }
    await db.query(`UPDATE firewall_zone_kept SET removed_at = NOW() - INTERVAL '2 years'`);
    const d = await add('SER1'); await zones(d); await removeDevice(d);
    expect((await kept()).map((k) => k.serial_number)).toEqual(['SER1']);
  });

  it('gives nothing to another device, over zones that are on, or to a viewer', async () => {
    const d = await add('SER1'); await zones(d); await removeDevice(d);
    const other = await add('SER9');
    expect((await restore(other)).status).toBe(409);
    await db.query('DELETE FROM devices');
    const again = await add('SER1');
    currentUser = { userId: 3, username: 'v', role: 'viewer' };
    expect((await restore(again)).status).toBe(403);
    currentUser = { userId: 2, username: 'admin', role: 'admin' };
    await zones(again, true, 'MINE');
    expect((await restore(again)).status).toBe(409);
    expect(await kept()).toHaveLength(1);
  });

  it("isn't offered to an account of another site the router turns up in", async () => {
    const [a, b] = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('kept-a'), ('kept-b') RETURNING id`)).map((x) => x.id);
    const inSite = async (site: number) => { const d = await add('SER1'); await db.query('UPDATE devices SET site_id = $2 WHERE id = $1', [d, site]); return d; };
    const first = await inSite(a); await zones(first); await removeDevice(first);
    const moved = await inSite(b);
    currentUser = { userId: 4, username: 'op', role: 'operator', siteRoles: { [b]: 'operator' } };
    expect((await restore(moved)).status).toBe(409);
    expect(await kept()).toHaveLength(1);
    await db.query('UPDATE devices SET site_id = $2 WHERE id = $1', [moved, a]);
    currentUser = { userId: 4, username: 'op', role: 'operator', siteRoles: { [a]: 'operator' } };
    expect((await restore(moved)).status).toBe(200);
  });
});
