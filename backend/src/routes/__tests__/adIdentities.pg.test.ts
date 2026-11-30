/**
 * Real PostgreSQL E2E tests for Active Directory client-identity migrations,
 * per-site isolation on overlapping RFC1918 subnets, AP sighting IP backfill
 * enrichment (#514), search by AD user, and logoff semantics.
 *
 * Runs when PG_E2E_URL names a test database; skipped otherwise.
 */
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { userId: 1, username: 'admin', role: 'admin' };
      next();
    },
    requireWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  };
});
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'eval' ? [1, 60000] : null)),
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

suite('Active Directory client identities (PostgreSQL E2E)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-ad-'));
  const ids = new Map<string, number>();
  const LAPTOP_A = 'aa:bb:cc:10:00:01';
  const LAPTOP_B = 'aa:bb:cc:20:00:02';

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_ad_identities';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-ad-identities-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/ad-identities', require('../adIdentities').default);
    app.use('/api/clients', require('../clients').default);
    app.use('/api/search', require('../search').default);

    ids.set('A', (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('Site A') RETURNING id`))[0].id);
    ids.set('B', (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('Site B') RETURNING id`))[0].id);

    for (const [key, devName, ip, type, site] of [
      ['r1', 'R1', '10.0.0.1', 'router', 'A'],
      ['ap1', 'AP1', '10.0.0.2', 'wireless_ap', 'A'],
      ['r2', 'R2', '10.1.0.1', 'router', 'B'],
    ] as const) {
      ids.set(key, (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, status, site_id)
         VALUES ($1, $2, 'u', 'x', $3, 'online', $4) RETURNING id`,
        [devName, ip, type, ids.get(site)],
      ))[0].id);
    }

    // Site A wireless client: router knows IP 10.0.0.50, AP wins placement with null IP (#514)
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, client_type, active, last_seen)
       VALUES ($1, $2, NULL, '10.0.0.50', 'bridge', 'wired', TRUE, NOW()),
              ($3, $2, NULL, NULL, 'wifi1', 'wireless', TRUE, NOW()),
              ($4, $5, 'branch-pc', '10.0.0.50', 'bridge', 'wired', TRUE, NOW())`,
      [ids.get('r1'), LAPTOP_A, ids.get('ap1'), ids.get('r2'), LAPTOP_B],
    );
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('enriches AP-placed client via site IP backfill, keeps overlapping site IPs isolated, and supports search', async () => {
    const src = await request(app)
      .post('/api/ad-identities/sources')
      .send({ name: 'DC-A', site_id: ids.get('A'), domain: 'CORP', session_ttl_minutes: 480 });
    expect(src.status).toBe(201);

    const push = await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${src.body.token}`)
      .send({
        ip: '10.0.0.50',
        username: 'jdoe',
        display_name: 'Jane Doe',
        hostname: 'WS-A-01',
        action: 'logon',
      });
    expect(push.status).toBe(200);
    expect(push.body.active_sessions).toBe(1);

    const list = await request(app).get('/api/clients?limit=100');
    expect(list.status).toBe(200);
    const a = list.body.clients.find((c: Record<string, unknown>) => c.mac_address === LAPTOP_A);
    const b = list.body.clients.find((c: Record<string, unknown>) => c.mac_address === LAPTOP_B);
    expect(a.device_name).toBe('AP1');
    expect(a.ip_address).toBe('10.0.0.50');
    expect(a.ad_username).toBe('jdoe');
    expect(a.ad_display_name).toBe('Jane Doe');
    expect(a.ad_hostname).toBe('WS-A-01');
    expect(b.ad_username).toBeNull();

    const detail = await request(app).get(`/api/clients/${LAPTOP_A}`);
    expect(detail.status).toBe(200);
    expect(detail.body.ad_username).toBe('jdoe');
    expect(detail.body.ad_source_name).toBe('DC-A');

    const byAdUser = await request(app).get('/api/clients?search=Jane+Doe');
    expect(byAdUser.status).toBe(200);
    expect(byAdUser.body.clients.map((c: Record<string, unknown>) => c.mac_address)).toEqual([LAPTOP_A]);
  });
});
