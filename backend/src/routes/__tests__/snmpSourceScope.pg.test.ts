/**
 * An SNMP device's status, history and walk belong to the source that read
 * them, against a real Postgres. An address is only what someone typed, and
 * private ones repeat: a source in one site at the same address as another
 * site's must not show, read or walk the other one.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
let user: Record<string, unknown> = { userId: 1, username: 'admin', role: 'admin' };
let siteId: number | number[] | null = null;
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      req.user = user;
      req.siteId = siteId;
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
jest.mock('../../config/influxdb', () => ({
  getQueryApi: () => ({ collectRows: async () => undefined }), getWriteApi: jest.fn(), bucket: 'test',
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

suite('SNMP sources stay in their own site', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-snmp-scope-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const as = (roles: Record<number, string> | null, view: number | number[] | null = null) => {
    user = roles ? { userId: 2, username: 'site', role: 'operator', siteRoles: roles } : { userId: 1, username: 'admin', role: 'admin' };
    siteId = view ?? (roles ? Object.keys(roles).map(Number) : null);
  };
  const roleOf = async (src: number) => (await db.query<{ role: string }>(`SELECT role FROM client_ip_sources WHERE id = $1`, [src]))[0]!.role;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_snmp_scope';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-snmp-scope-key-0123456789abcdef01234';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/gateways', require('../gateways').default);
    app.use('/api/client-ip-sources', require('../clientIpSources').default);

    id.hq = await one(`INSERT INTO sites (name) VALUES ('HQ') RETURNING id`);
    id.branch = await one(`INSERT INTO sites (name) VALUES ('Branch') RETURNING id`);
    id.lab = await one(`INSERT INTO sites (name) VALUES ('Lab') RETURNING id`);
    const community = require('../../utils/crypto').encrypt('public');
    const source = (site: number, n: string, enabled = true) => one(
      `INSERT INTO client_ip_sources (site_id, name, address, version, community_encrypted, enabled)
       VALUES ($1, $2, '10.0.0.1', 'v2c', $3, $4) RETURNING id`,
      [site, n, community, enabled]);
    // Two different gateways that happen to share a private address, and a
    // disabled source at it in a third site that has never read anything.
    id.hqGw = await source(id.hq, 'HQ gateway');
    id.branchGw = await source(id.branch, 'Branch gateway');
    id.labAlias = await source(id.lab, 'Lab alias', false);
    const status = (src: number, sys: string) => db.query(
      `INSERT INTO gateway_status (source_id, status) VALUES ($1, $2::jsonb)`,
      [src, JSON.stringify({ system: { name: sys }, identity: {}, interfaces: [] })]);
    await status(id.hqGw, 'hq-gw');
    await status(id.branchGw, 'branch-gw');
  });
  afterAll(async () => { await db?.pool?.end?.(); });

  it('lists each site\'s own status at a shared address', async () => {
    as({ [id.branch]: 'viewer' });
    const res = await request(app).get('/api/gateways');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: id.branchGw, source_ids: [id.branchGw] });
    expect(res.body[0].status.system.name).toBe('branch-gw');
  });

  it('a disabled source at the address shows nothing of another site\'s', async () => {
    as({ [id.lab]: 'admin' });
    const res = await request(app).get('/api/gateways');
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: id.labAlias, status: null });
  });

  it('history needs the source itself in view, not one at the same address', async () => {
    as({ [id.lab]: 'admin' });
    expect((await request(app).get(`/api/gateways/${id.hqGw}/history`)).status).toBe(404);
    expect((await request(app).get(`/api/gateways/${id.labAlias}/history`)).status).toBe(200);
    as(null);
    expect((await request(app).get(`/api/gateways/${id.hqGw}/history`)).status).toBe(200);
  });

  it('a walk needs write access to the source\'s own site', async () => {
    // An admin elsewhere, with its own source at the same address.
    as({ [id.lab]: 'admin' });
    let res = await request(app).get(`/api/gateways/${id.hqGw}/walk/status`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Gateway not found');
    // A viewer of HQ who operates another site.
    as({ [id.hq]: 'viewer', [id.lab]: 'operator' }, [id.hq, id.lab]);
    res = await request(app).get(`/api/gateways/${id.hqGw}/walk/status`);
    expect(res.body.error).toBe('Gateway not found');
    // An operator of HQ gets past the check (no walk has run, so no record).
    as({ [id.hq]: 'operator' });
    res = await request(app).get(`/api/gateways/${id.hqGw}/walk/status`);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/no record of a walk/);
  });

  it('a role set in one site only reaches sources in sites the account administers', async () => {
    as({ [id.branch]: 'admin' });
    expect((await request(app).put(`/api/client-ip-sources/${id.branchGw}`).send({ role: 'other' })).status).toBe(200);
    expect(await roleOf(id.branchGw)).toBe('other');
    expect(await roleOf(id.hqGw)).toBe('gateway');
    expect(await roleOf(id.labAlias)).toBe('gateway');

    // A fleet admin's change is the device's role everywhere, as before.
    as(null);
    expect((await request(app).put(`/api/client-ip-sources/${id.hqGw}`).send({ role: 'switch' })).status).toBe(200);
    expect(await roleOf(id.branchGw)).toBe('switch');
    expect(await roleOf(id.labAlias)).toBe('switch');
  });
});
