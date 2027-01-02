/**
 * The Firmware page's release dates and last upgrades (#755) against a real
 * Postgres: a poll records a change of version once, whoever made it, and an
 * upgrade MikroMan did is never one from outside.
 *
 * Runs when PG_E2E_URL names a test database; skipped otherwise.
 */
jest.mock('../../middleware/auth', () => ({
  ...jest.requireActual('../../middleware/auth'),
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 1, username: 'alice', role: 'admin' }; next(); },
}));
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready' : () => Promise.resolve(null)),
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
import type { DeviceRow } from '../../services/mikrotik/DeviceCollector';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

interface Change { change: string; from_version: string; to_version: string; source: string; by: string | null; rollout_id: number | null }

suite('last upgrades and release dates against Postgres (#755)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const database = 'mtm_e2e_last_upgrade';
  let db: typeof import('../../config/database');
  let app: express.Express;
  let admin: Client;
  let device: number;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-last-upgrade-'));
  const fetched: string[] = [];
  const realFetch = global.fetch;

  beforeAll(async () => {
    const url = new URL(PG!);
    if (!/test|e2e/i.test(url.pathname)) throw new Error('PG_E2E_URL must name a test database');
    admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${database}`);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    process.env.BACKUPS_DIR = dir;
    jest.resetModules();
    db = require('../../config/database');
    const { runMigrations } = require('../../db/migrate');
    await runMigrations();
    await runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api', require('../../middleware/site').siteContext);
    app.use('/api/firmware', require('../firmware').default);
    await db.query(`INSERT INTO users (id, username, email, password_hash, role) VALUES (901, 'bob', 'bob@example.net', 'x', 'operator')`);
    global.fetch = (async (u: string) => {
      fetched.push(u);
      const v = /routeros\/([^/]+)\//.exec(u)![1];
      return v === '7.99' ? { ok: false, status: 404 } : { ok: true, status: 200, text: async () => `What's new in ${v} (2026-Nov-12 10:31):\n` };
    }) as unknown as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await db?.pool.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.end();
    delete process.env.BACKUPS_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    fetched.length = 0;
    await db.query(`DELETE FROM devices`);
    await db.query(`DELETE FROM firmware_rollouts`);
    await db.query(`DELETE FROM ros_release_dates`);
    device = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, serial_number) VALUES ('r1', '192.0.2.1', 8729, 'u', 'x', 'AAA') RETURNING id`))[0].id;
  });

  /** A poll of the device over the API, which reads this version. */
  const poll = async (version: string, serial = 'AAA') => {
    const { DeviceCollector } = require('../../services/mikrotik/DeviceCollector') as typeof import('../../services/mikrotik/DeviceCollector');
    const [row] = await db.query<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [device]);
    const c: InstanceType<typeof DeviceCollector> = Object.create(DeviceCollector.prototype);
    Object.defineProperty(c, 'device', { value: row });
    Object.defineProperty(c, 'client', { value: { execute: async (cmd: string) => (
      cmd === '/system/resource/print' ? [{ version: `${version} (stable)` }] : cmd === '/system/routerboard/print' ? [{ 'serial-number': serial }] : []) } });
    await c.collectSystemInfo();
    expect((await db.query<{ ros_version: string }>(`SELECT ros_version FROM devices WHERE id = $1`, [device]))[0].ros_version).toBe(version);
  };
  const overview = async () => (await request(app).get('/api/firmware/overview')).body as { devices: { last_ros_change: Change | null }[]; releaseDates: Record<string, string> };
  const last = async () => (await overview()).devices[0].last_ros_change;
  /** A RouterOS rollout of the device, as the orchestrator leaves it at some step. */
  const rollout = async (o: { from: string; to: string | null; status: string; by?: number | null; started?: string; kind?: string }) => {
    const [r] = await db.query<{ id: number }>(
      `INSERT INTO firmware_rollouts (name, kind, status, created_by_user_id) VALUES ('x', $1, 'running', $2) RETURNING id`, [o.kind ?? 'routeros', o.by === undefined ? 901 : o.by]);
    await db.query(
      `INSERT INTO firmware_rollout_devices (rollout_id, device_id, status, from_version, to_version, started_at, finished_at)
       VALUES ($1, $2, $3::text, $4, $5, NOW() - $6::interval, CASE WHEN $3::text IN ('success', 'failed') THEN NOW() END)`,
      [r.id, device, o.status, o.from, o.to, o.started ?? '10 minutes']);
    return r.id;
  };

  it('records nothing for the first poll, then one change from outside, and a downgrade as one', async () => {
    await poll('7.20');
    expect(await last()).toBeNull();
    await poll('7.20');
    expect(await last()).toBeNull();
    await poll('7.21');
    const first = await last();
    expect(first).toMatchObject({ change: 'upgrade', from_version: '7.20', to_version: '7.21', source: 'outside', by: null, rollout_id: null });
    await poll('7.21');
    expect(await last()).toEqual(first);
    await poll('7.20.1');
    expect(await last()).toMatchObject({ change: 'downgrade', from_version: '7.21', to_version: '7.20.1', source: 'outside' });
  });

  it('records nothing when another router answers at the address', async () => {
    await poll('7.20');
    await poll('7.21', 'BBB');
    expect(await last()).toBeNull();
  });

  it('gives a rollout its upgrade when a poll sees it first, and after it gave up', async () => {
    await poll('7.20');
    const id = await rollout({ from: '7.20', to: '7.21', status: 'rebooting' });
    await poll('7.21');
    expect(await last()).toMatchObject({ source: 'rollout', by: 'bob', to_version: '7.21' });
    await db.query(`UPDATE firmware_rollout_devices SET status = 'success', finished_at = NOW() + INTERVAL '1 minute'`);
    expect(await last()).toMatchObject({ source: 'rollout', by: 'bob', rollout_id: id });
    // The next one doesn't come back in time, and is polled on its new version later.
    await rollout({ from: '7.21', to: '7.22', status: 'failed', started: '2 days' });
    await poll('7.22');
    await db.query(`UPDATE device_ros_changes SET changed_at = NOW() + INTERVAL '2 minutes'`);
    expect(await last()).toMatchObject({ source: 'rollout', by: 'bob', from_version: '7.21', to_version: '7.22' });
  });

  it('shows rollouts from before this was recorded, but not one that changed nothing or only RouterBOOT', async () => {
    await poll('7.21');
    await rollout({ from: '7.21', to: '7.21', status: 'success' });
    await rollout({ from: '7.20', to: '7.21', status: 'success', kind: 'routerboot' });
    expect(await last()).toBeNull();
    await rollout({ from: '7.20', to: '7.21', status: 'success', by: null });
    expect(await last()).toMatchObject({ source: 'rollout', by: null, to_version: '7.21' });
  });

  it('gives an install from the device\'s page to who pressed it, and another version to nobody', async () => {
    const { rosInstallStarted } = require('../../services/rosChanges') as typeof import('../../services/rosChanges');
    await poll('7.20');
    await rosInstallStarted(device, '7.21', 'carol');
    expect(await last()).toBeNull();
    await poll('7.21');
    expect(await last()).toMatchObject({ source: 'device', by: 'carol', to_version: '7.21' });
    await rosInstallStarted(device, '7.22', 'carol');
    await poll('7.22.1');
    expect(await last()).toMatchObject({ source: 'outside', by: null, to_version: '7.22.1' });
  });

  it('records a change seen over SSH too, and goes with the device', async () => {
    const { refreshOverSsh } = require('../../services/sshOnly') as typeof import('../../services/sshOnly');
    const info = (rosVersion: string) => ({ identity: null, rosVersion, model: null, serial: 'AAA', firmware: null, architecture: null });
    const [row] = await db.query<never>(`SELECT * FROM devices WHERE id = $1`, [device]);
    await refreshOverSsh(row, info('7.20'));
    await refreshOverSsh(row, info('7.21'));
    expect(await last()).toMatchObject({ change: 'upgrade', source: 'outside', to_version: '7.21' });
    await db.query(`DELETE FROM devices`);
    expect(await db.query(`SELECT 1 FROM device_ros_changes`)).toEqual([]);
  });

  it('gives release dates once read, asks MikroTik once, and neither in Local-Only Mode', async () => {
    const { releaseDatesRead } = require('../../services/releaseDates') as typeof import('../../services/releaseDates');
    const offer = (v: string) => db.query(`UPDATE devices SET latest_ros_version = $1`, [v]);
    const allow = (on: boolean) => db.query(
      `INSERT INTO app_settings (key, value) VALUES ('firmware_changelog_enabled', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(on)]);
    await allow(false);
    await offer('7.24.2');
    expect((await overview()).releaseDates).toEqual({});
    expect(fetched).toEqual([]);
    await allow(true);
    expect((await overview()).releaseDates).toEqual({});
    await releaseDatesRead();
    expect((await overview()).releaseDates).toEqual({ '7.24.2': '2026-11-12' });
    await overview();
    expect(fetched).toEqual(['https://download.mikrotik.com/routeros/7.24.2/CHANGELOG']);
    // One MikroTik doesn't have isn't asked for again and again.
    await offer('7.99');
    await overview(); await releaseDatesRead(); await overview(); await releaseDatesRead();
    expect(fetched).toHaveLength(2);
    // What a device reports never makes up a URL.
    await offer('7.1/../../x');
    await overview(); await releaseDatesRead();
    expect(fetched).toHaveLength(2);
    await offer('7.24.2');
    await allow(false);
    expect((await overview()).releaseDates).toEqual({});
  });
});
