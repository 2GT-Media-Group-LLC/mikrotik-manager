/**
 * Floor plans against a real Postgres: who sees and changes a site's floors,
 * placing things once per site (placing again moves them), plans checked from
 * their own bytes, and satellite floors only with imagery set up.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        const roles = Object.values(user.siteRoles);
        user.role = roles.includes('admin') ? 'admin' : roles.includes('operator') ? 'operator' : 'viewer';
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

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}

suite('floor plans', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-floors-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;

  const operatorInA = () => ({ userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator' } });
  const viewerInA = () => ({ userId: 1, username: 'view', role: 'viewer', siteRoles: { [id.A]: 'viewer' } });
  const operatorInB = () => ({ userId: 1, username: 'opb', role: 'operator', siteRoles: { [id.B]: 'operator' } });

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_floor_plans';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-floor-plans-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/floor-plans', require('../floorPlans').default);

    id.A = await one(`INSERT INTO sites (name, location_lat, location_lng) VALUES ('A', 51.5, -0.12) RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number, ip: string, status: string) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, 'u', 'x', 'switch', $3, $4) RETURNING id`, [n, ip, site, status]);
    id.apA = await device('ap-in-A', id.A, '192.0.2.10', 'online');
    id.swA = await device('switch-in-A', id.A, '192.0.2.11', 'offline');
    id.devB = await device('switch-in-B', id.B, '198.51.100.1', 'online');
    id.nodeA = await one(`INSERT INTO topology_nodes (site_id, name, kind) VALUES ($1, 'Printer', 'printer') RETURNING id`, [id.A]);
    await db.query(
      `INSERT INTO client_ip_sources (site_id, name, address, version, enabled, last_error) VALUES ($1, 'Edge FW', '192.0.2.1', 'v2c', TRUE, NULL)`, [id.A]);
  });
  afterAll(async () => { await db?.pool?.end?.(); });
  beforeEach(() => { currentUser = operatorInA(); });

  it('an operator makes floors; a viewer sees them but cannot; another site sees nothing', async () => {
    const made = await request(app).post('/api/floor-plans').send({ site_id: id.A, name: ' Ground   floor ', kind: 'image' });
    expect(made.status).toBe(201);
    id.ground = made.body.id;
    id.first = (await request(app).post('/api/floor-plans').send({ site_id: id.A, name: 'First floor', kind: 'image' })).body.id;

    currentUser = viewerInA();
    const seen = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(seen.status).toBe(200);
    expect(seen.body.can_write).toBe(false);
    expect(seen.body.available).toBeUndefined();
    expect(seen.body.floors.map((f: { name: string }) => f.name)).toEqual(['Ground floor', 'First floor']);
    expect((await request(app).post('/api/floor-plans').send({ site_id: id.A, name: 'X', kind: 'image' })).status).toBe(403);
    expect((await request(app).delete(`/api/floor-plans/${id.ground}`)).status).toBe(403);

    currentUser = operatorInB();
    expect((await request(app).get('/api/floor-plans').query({ site_id: id.A })).status).toBe(404);
    expect((await request(app).get(`/api/floor-plans/${id.ground}/image`)).status).toBe(404);
    expect((await request(app).patch(`/api/floor-plans/${id.ground}`).send({ name: 'Mine' })).status).toBe(404);
  });

  it('a plan is checked from its bytes, and served back', async () => {
    const svg = await request(app).put(`/api/floor-plans/${id.ground}/image`).set('Content-Type', 'image/png').send(Buffer.from('<svg></svg>'));
    expect(svg.status).toBe(400);
    const ok = await request(app).put(`/api/floor-plans/${id.ground}/image`).set('Content-Type', 'image/png').send(png(1200, 800));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ width: 1200, height: 800 });
    const got = await request(app).get(`/api/floor-plans/${id.ground}/image`).query({ v: 1 }).buffer(true);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['cache-control']).toContain('immutable');
    const list = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(list.body.floors[0].image).toMatchObject({ width: 1200, height: 800 });
  });

  it('places things once per site: placing again moves it, even to another floor', async () => {
    const put = (floor: number, body: Record<string, unknown>) => request(app).post(`/api/floor-plans/${floor}/pins`).send(body);
    expect((await put(id.ground, { kind: 'device', ref: id.apA, x: 0.25, y: 0.5 })).status).toBe(201);
    expect((await put(id.ground, { kind: 'device', ref: id.swA, x: 0.75, y: 0.5 })).status).toBe(201);
    expect((await put(id.ground, { kind: 'gateway', ref: '192.0.2.1', x: 0.1, y: 0.1 })).status).toBe(201);
    expect((await put(id.ground, { kind: 'node', ref: id.nodeA, x: 0.2, y: 0.9 })).status).toBe(201);
    expect((await put(id.ground, { kind: 'external', ref: 'ext-0a1b2c', name: 'Camera 3', x: 0.3, y: 0.3 })).status).toBe(201);
    expect((await put(id.ground, { kind: 'label', name: 'IDF closet', x: 0.9, y: 0.9 })).status).toBe(201);
    // The AP again, on the first floor: it moves.
    expect((await put(id.first, { kind: 'device', ref: id.apA, x: 0.5, y: 0.5 })).status).toBe(201);

    const res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    const pins = res.body.pins as { kind: string; ref: unknown; floor_id: number; status: string | null; name: string }[];
    expect(pins.filter((p) => p.kind === 'device' && p.ref === id.apA)).toHaveLength(1);
    expect(pins.find((p) => p.ref === id.apA)).toMatchObject({ floor_id: id.first, status: 'online', name: 'ap-in-A' });
    expect(pins.find((p) => p.ref === id.swA)).toMatchObject({ status: 'offline' });
    expect(pins.find((p) => p.kind === 'gateway')).toMatchObject({ name: 'Edge FW', status: 'online' });
    expect(pins.find((p) => p.kind === 'node')).toMatchObject({ name: 'Printer', status: null });
    expect(pins.find((p) => p.kind === 'external')).toMatchObject({ name: 'Camera 3' });
    expect(res.body.available.devices.find((d: { id: number }) => d.id === id.apA).floor_id).toBe(id.first);
    expect(res.body.available.externals_placed).toEqual({ 'ext-0a1b2c': id.ground });
  });

  it('refuses what is not in the site, and positions off the plan', async () => {
    const put = (body: Record<string, unknown>) => request(app).post(`/api/floor-plans/${id.ground}/pins`).send(body);
    expect((await put({ kind: 'device', ref: id.devB, x: 0.5, y: 0.5 })).body.error).toMatch(/isn’t in this site/);
    expect((await put({ kind: 'gateway', ref: '203.0.113.9', x: 0.5, y: 0.5 })).status).toBe(400);
    expect((await put({ kind: 'external', ref: 'not-a-ref', x: 0.5, y: 0.5 })).status).toBe(400);
    expect((await put({ kind: 'device', ref: id.swA, x: 1.5, y: 0.5 })).body.error).toMatch(/on the plan/);
    expect((await put({ kind: 'label', name: '   ', x: 0.5, y: 0.5 })).status).toBe(400);
  });

  it('moves and removes a pin, and a device moved to another site leaves the floor', async () => {
    let res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    const label = res.body.pins.find((p: { kind: string }) => p.kind === 'label');
    expect((await request(app).patch(`/api/floor-plans/pins/${label.id}`).send({ x: 0.4, y: 0.6, name: 'MDF' })).status).toBe(200);
    expect((await request(app).patch(`/api/floor-plans/pins/${label.id}`).send({ floor_id: id.first, x: 0.1, y: 0.1 })).status).toBe(200);
    const sw = res.body.pins.find((p: { ref: unknown }) => p.ref === id.swA);
    expect((await request(app).patch(`/api/floor-plans/pins/${sw.id}`).send({ name: 'x' })).status).toBe(400);

    await db.query(`UPDATE devices SET site_id = $1 WHERE id = $2`, [id.B, id.swA]);
    res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(res.body.pins.find((p: { ref: unknown }) => p.ref === id.swA)).toBeUndefined();
    expect(res.body.pins.find((p: { id: number }) => p.id === label.id)).toMatchObject({ name: 'MDF', floor_id: id.first, x: 0.1 });

    expect((await request(app).delete(`/api/floor-plans/pins/${label.id}`)).status).toBe(200);
    currentUser = operatorInB();
    const gw = res.body.pins.find((p: { kind: string }) => p.kind === 'gateway');
    expect((await request(app).delete(`/api/floor-plans/pins/${gw.id}`)).status).toBe(404);
  });

  it('reorders floors, and deleting one takes its pins', async () => {
    expect((await request(app).put('/api/floor-plans/order').send({ site_id: id.A, ids: [id.first] })).status).toBe(400);
    expect((await request(app).put('/api/floor-plans/order').send({ site_id: id.A, ids: [id.first, id.ground] })).status).toBe(200);
    let res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(res.body.floors.map((f: { id: number }) => f.id)).toEqual([id.first, id.ground]);
    expect((await request(app).delete(`/api/floor-plans/${id.first}`)).status).toBe(200);
    res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(res.body.pins.every((p: { floor_id: number }) => p.floor_id === id.ground)).toBe(true);
  });

  it('a satellite floor needs imagery set up, and maps on', async () => {
    const make = () => request(app).post('/api/floor-plans').send({ site_id: id.A, name: 'Campus', kind: 'satellite' });
    expect((await make()).body.error).toMatch(/Satellite imagery isn’t set up/);
    await db.query(`INSERT INTO app_settings (key, value) VALUES ('satellite_imagery', $1)
                    ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify({ provider: 'maptiler', key: 'AbCdEf0123456789' })]);
    const made = await make();
    expect(made.status).toBe(201);
    let res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(res.body.satellite.url).toContain('api.maptiler.com');
    // It starts at the site's pin.
    expect(res.body.floors.find((f: { id: number }) => f.id === made.body.id)).toMatchObject({ kind: 'satellite', center: { lat: 51.5, lng: -0.12 }, zoom: 18 });
    expect((await request(app).post(`/api/floor-plans/${made.body.id}/pins`).send({ kind: 'device', ref: id.apA, x: -0.1201, y: 51.5002 })).status).toBe(201);
    expect((await request(app).patch(`/api/floor-plans/${made.body.id}`).send({ center: { lat: 51.6, lng: -0.1 }, zoom: 19.5 })).status).toBe(200);
    expect((await request(app).patch(`/api/floor-plans/${id.ground}`).send({ center: { lat: 1, lng: 1 }, zoom: 3 })).status).toBe(400);

    await db.query(`INSERT INTO app_settings (key, value) VALUES ('maps_enabled', 'false') ON CONFLICT (key) DO UPDATE SET value = 'false'`);
    res = await request(app).get('/api/floor-plans').query({ site_id: id.A });
    expect(res.body.satellite).toBeNull();
    expect(res.body.maps_enabled).toBe(false);
  });
});
