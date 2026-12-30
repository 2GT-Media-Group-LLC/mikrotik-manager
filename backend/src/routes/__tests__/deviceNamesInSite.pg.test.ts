/**
 * Pages that name a device keep to the sites the account can see, against a
 * real Postgres (GHSA-cgwm-mqj7-837c): User Manager's RADIUS clients, the
 * warnings before disconnecting a PPP session or a Wi-Fi client, and package
 * servers.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        user.role = actual.highestRole(Object.values(user.siteRoles));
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
// The router in A: User Manager with one RADIUS client, and one PPP session, at the same address.
const SHARED = '198.51.100.3';
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn(() => ({
    connect: async () => undefined,
    disconnect: () => undefined,
    commandRunner: () => ({ execute: async (cmd: string) => (cmd === '/user-manager/router/print' ? [{ '.id': '*1', name: 'nas', address: SHARED }] : []) }),
    getPpp: async () => ({ sessions: [{ '.id': '*9', name: 'dialin', address: SHARED }], users: [], servers: [], profiles: [] }),
  })),
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('devices in other sites are not named (GHSA-cgwm-mqj7-837c)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-cgwm-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const inA = (role: string) => { currentUser = { userId: 1, username: 'a', role, siteRoles: { [id.A]: role } }; };
  const fleet = (role: string) => { currentUser = { userId: 2, username: 'f', role }; };
  const MAC = '02:00:00:00:00:0b';

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_cgwm';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-cgwm-key-0123456789abcdef0123456789ab';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/user-manager', require('../userManager').default);
    app.use('/api/tunnels', require('../tunnels').default);
    app.use('/api/clients', require('../clients').default);
    app.use('/api/firmware/mirrors', require('../firmwareMirror').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number, ip: string) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status, ros_version, user_manager)
       VALUES ($1, $2, 'u', 'x', 'router', $3, 'online', '7.25.3', TRUE) RETURNING id`, [n, ip, site]);
    id.devA = await device('in-A', id.A, '192.0.2.1');
    id.devB = await device('secret-in-B', id.B, SHARED);
    // B's device is also a Wi-Fi client of A's.
    await db.query(`INSERT INTO interfaces (device_id, name, mac_address) VALUES ($1, 'wlan1', $2)`, [id.devB, MAC]);
    await db.query(`INSERT INTO clients (device_id, mac_address, client_type, active) VALUES ($1, $2, 'wireless', TRUE)`, [id.devA, MAC]);
  });

  afterAll(async () => { await db?.pool?.end?.(); });

  it('User Manager links a RADIUS client only for an account that can see the device', async () => {
    inA('viewer');
    const res = await request(app).get(`/api/user-manager/${id.devA}`);
    expect(res.status).toBe(200);
    expect(res.body.routers).toEqual([{ row: expect.objectContaining({ address: SHARED }), managed_device: null }]);
    fleet('viewer');
    expect((await request(app).get(`/api/user-manager/${id.devA}`)).body.routers[0].managed_device).toEqual({ id: id.devB, name: 'secret-in-B' });
  });

  it.each([
    ['a PPP session', () => request(app).post(`/api/tunnels/ppp/disconnect?deviceId=${id.devA}`).send({ id: '*9', name: 'dialin' })],
    ['a Wi-Fi client', () => request(app).post(`/api/clients/${MAC}/disconnect`).send({})],
  ])('disconnecting %s that is a managed device still warns, without its name', async (_what, drop) => {
    inA('operator');
    const res = await drop();
    expect(res.status).toBe(409);
    expect(res.body.managed_device).toBe('another managed device');
    expect(JSON.stringify(res.body)).not.toContain('secret-in-B');
    fleet('operator');
    const all = await drop();
    expect(all.status).toBe(409);
    expect(all.body.managed_device).toBe('secret-in-B');
    expect(all.body.error).toContain('secret-in-B, a managed device');
  });

  it('a package server or client moved to another site is no longer shown', async () => {
    const mirror = await one(
      `INSERT INTO firmware_mirrors (device_id, site_id, status, last_error) VALUES ($1, $2, 'error', 'secret-in-B has 3 MB free') RETURNING id`, [id.devB, id.A]);
    await db.query(`INSERT INTO firmware_mirror_clients (device_id, mirror_id, status) VALUES ($1, $3, 'ok'), ($2, $3, 'ok')`, [id.devA, id.devB, mirror]);
    inA('viewer');
    const res = await request(app).get('/api/firmware/mirrors');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/secret-in-B|198\.51\.100\.3/);
    expect(res.body.mirrors[0]).toMatchObject({ server: null, server_elsewhere: true, effective_address: '' });
    expect(res.body.mirrors[0].clients).toEqual([{ device_id: id.devA, name: 'in-A', status: 'ok', error: null }]);
    fleet('viewer');
    const all = (await request(app).get('/api/firmware/mirrors')).body.mirrors[0];
    expect(all).toMatchObject({ server: { name: 'secret-in-B', ip_address: SHARED }, server_elsewhere: false, last_error: 'secret-in-B has 3 MB free' });
    expect(all.clients).toHaveLength(2);
  });
});
