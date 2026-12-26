/**
 * What an account limited to one site can see and change of another's, found
 * in the review of 1.2.0-rc.1, against a real Postgres.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise.
 */
let mockUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return { ...actual, requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
    const user = JSON.parse(JSON.stringify(mockUser)) as { siteRoles?: Record<string, string> };
    req.user = user;
    // As the real one does for a request that names no site: the account's own.
    if (user.siteRoles) { const ids = Object.keys(user.siteRoles).map(Number); req.siteId = ids.length === 1 ? ids[0] : ids; }
    next();
  } };
});
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready' : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
// No router answers: nothing here should get as far as one.
jest.mock('../../services/mikrotik/RouterOSClient', () => ({
  ...jest.requireActual('../../services/mikrotik/RouterOSClient'),
  RouterOSClient: class { async connect() { throw new Error('no router in this test'); } disconnect() { /* nothing */ } },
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

suite("one site's account and another site's things", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-cross-'));
  const id: Record<string, number> = {};
  const as = (role: string, sites?: Record<number, string>) => { mockUser = { userId: 1, username: 'u', role, ...(sites ? { siteRoles: sites } : {}) }; };
  const one = async (sql: string, p: unknown[] = []) => (await db.query<{ id: number }>(sql, p))[0].id;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_cross';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-crosssite-key-0123456789abcdef012345';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api', require('../../middleware/site').siteContext);
    app.use('/api/clients', require('../clients').default);
    app.use('/api/zerotier', require('../zerotier').default);
    app.use('/api/geo-lists', require('../geoLists').default);
    app.use('/api/shared-lists', require('../sharedLists').default);
    const { encrypt } = require('../../utils/crypto');
    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, ip: string, site: number) => one(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, device_type, status, site_id)
       VALUES ($1, $2, 8728, 'admin', $3, 'router', 'offline', $4) RETURNING id`, [n, ip, encrypt('x'), site]);
    id.a = await device('router-a', '192.0.2.1', id.A);
    id.b = await device('router-b', '192.0.2.2', id.B);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  describe('blocking a client seen in both sites', () => {
    const mac = 'aa:bb:cc:00:00:01';
    beforeEach(async () => {
      await db.query(`DELETE FROM clients`); await db.query(`DELETE FROM client_blocks`);
      await db.query(
        `INSERT INTO clients (device_id, mac_address, hostname, last_seen, active) VALUES ($1, $3, 'name-in-a', NOW() - INTERVAL '1 day', FALSE), ($2, $3, 'name-in-b', NOW(), TRUE)`,
        [id.a, id.b, mac]);
      await db.query(`INSERT INTO client_blocks (mac, site_id, reason, created_by, devices) VALUES ($1, $2, 'their reason', 'their admin', $3)`,
        [mac, id.B, JSON.stringify([{ device_id: id.b, name: 'router-b', ok: true, menus: [] }])]);
    });

    it("shows the other site's routers and block to nobody who can't see that site", async () => {
      as('viewer', { [id.A]: 'viewer' });
      const res = await request(app).get(`/api/clients/${mac}/block`).expect(200);
      expect(res.body).toMatchObject({ block: null, targets: [], refusal: expect.stringMatching(/another site/) });
      expect(JSON.stringify(res.body)).not.toMatch(/router-b|their/);
    });

    it('shows them to those who can', async () => {
      for (const sites of [{ [id.B]: 'viewer' }, undefined]) {
        as('admin', sites);
        const res = await request(app).get(`/api/clients/${mac}/block`).expect(200);
        expect(res.body.targets).toEqual([expect.objectContaining({ name: 'router-b' })]);
        expect(res.body.block).toMatchObject({ reason: 'their reason' });
      }
    });

    it("names a blocked client as the block's own site does", async () => {
      await db.query(`UPDATE client_blocks SET site_id = $1`, [id.A]);
      as('viewer', { [id.A]: 'viewer' });
      const res = await request(app).get('/api/clients/blocked').expect(200);
      expect(res.body.map((b: { name: string }) => b.name)).toEqual(['name-in-a']);
    });
  });

  it("can't rewrite a ZeroTier network that has another site's router in it", async () => {
    const net = await one(
      `INSERT INTO zerotier_networks (name, mode, network_id, config, configured, created_by) VALUES ('cloud', 'central', '1111111111111111', $1, $2, 'x') RETURNING id`,
      [JSON.stringify({ subnet: '', openFirewall: true, members: [{ deviceId: id.b, name: 'router-b', ip: '', lans: [] }] }), JSON.stringify({ [id.b]: true })]);
    const body = { id: net, networkId: 'aaaaaaaaaaaaaaaa', members: [{ deviceId: id.a }] };
    as('operator', { [id.A]: 'operator' });
    for (const url of ['/api/zerotier/plan', `/api/zerotier/apply?deviceId=${id.a}`]) {
      const res = await request(app).post(url).send(body).expect(403);
      expect(JSON.stringify(res.body)).not.toContain('router-b');
    }
    // Someone who manages both gets past the check, to the routers.
    as('operator', { [id.A]: 'operator', [id.B]: 'operator' });
    expect((await request(app).post('/api/zerotier/plan').send(body)).status).toBe(200);
    expect(await db.query(`SELECT network_id FROM zerotier_networks`)).toEqual([{ network_id: '1111111111111111' }]);
  });

  it.each([
    ['geo-lists', 'geo_address_list', { kind: 'country', codes: ['NL'], family: 'ipv4' }],
    ['shared-lists', 'shared_address_list', { family: 'ipv4', entries: [{ address: '198.51.100.1' }] }],
  ])("%s: can't put back another site's router that is waiting to be taken off", async (route, table, def) => {
    as('operator');
    const body = { name: `on-${route}`, notes: '', ...def };
    const made = await request(app).post(`/api/${route}`).send({ ...body, device_ids: [id.a, id.b] }).expect(201);
    await db.query(`UPDATE ${table}_devices SET state = CASE WHEN device_id = $1 THEN 'removing' ELSE 'done' END`, [id.b]);
    as('operator', { [id.A]: 'operator' });
    await request(app).put(`/api/${route}/${made.body.id}`).send({ ...body, device_ids: [id.a, id.b] }).then((r) => expect([r.status, r.body.error]).toEqual([200, undefined]));
    expect(await db.query(`SELECT state FROM ${table}_devices WHERE device_id = $1`, [id.b])).toEqual([{ state: 'removing' }]);
  });

  it("can't change a country list that is on no router yet, or make one", async () => {
    const list = await one(`INSERT INTO geo_address_lists (name, kind, codes, family) VALUES ('prepared', 'country', '{NL}', 'ipv4') RETURNING id`);
    as('operator', { [id.A]: 'operator' });
    const body = { name: 'prepared', kind: 'country', codes: ['DE'], family: 'ipv4', notes: '' };
    await request(app).put(`/api/geo-lists/${list}`).send({ ...body, device_ids: [id.a] }).expect(403);
    await request(app).put(`/api/geo-lists/${list}`).send({ ...body, device_ids: [] }).expect(403);
    await request(app).delete(`/api/geo-lists/${list}`).expect(403);
    await request(app).post('/api/geo-lists').send({ ...body, name: 'mine', device_ids: [] }).expect(400);
    as('operator');
    await request(app).put(`/api/geo-lists/${list}`).send({ ...body, device_ids: [] }).expect(200);
  });
});
