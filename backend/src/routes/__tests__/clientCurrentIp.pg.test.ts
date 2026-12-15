/**
 * A client's current address against a real Postgres (#628): a switch's row
 * keeps an address the client gave up, and IPAM counted it as in use, so one
 * PC "used" four addresses and clashed with whoever had the other three. IPAM
 * and the Clients list take the address confirmed most recently, a router's
 * own first, and a real clash is still found.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { userId: 1, username: 'admin', role: 'admin' };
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

suite('a client\'s current address (#628)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-client-ip-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const PC = 'aa:00:00:00:00:01';

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_client_ip';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-client-ip-key-0123456789abcdef012345';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/ipam', require('../ipam').default);
    app.use('/api/clients', require('../clients').default);

    id.site = await one(`INSERT INTO sites (name) VALUES ('HQ') RETURNING id`);
    const device = (n: string, type: string, ip: string) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, 'u', 'x', $3, $4, 'online') RETURNING id`, [n, ip, type, id.site]);
    id.router = await device('main-router', 'router', '10.0.10.1');
    id.router2 = await device('second-router', 'router', '10.0.10.2');
    id.swA = await device('access-a', 'switch', '10.0.10.3');
    id.swB = await device('access-b', 'switch', '10.0.10.4');

    const client = (dev: number, mac: string, ip: string, source: string | null, seen: string | null) => db.query(
      `INSERT INTO clients (device_id, mac_address, ip_address, ip_source, ip_seen_at, active, last_seen, client_type)
       VALUES ($1, $2, $3, $4, ${seen === null ? 'NULL' : `NOW() - INTERVAL '${seen}'`}, TRUE, NOW(), 'wired')`, [dev, mac, ip, source]);
    // The PC, as Aziz's install had it: every row live, four addresses.
    await client(id.router, PC, '10.0.10.16', null, '1 minute');
    await client(id.router2, PC, '10.0.10.12', null, null); // kept from before ip_seen_at
    await client(id.swA, PC, '10.0.10.13', null, null);
    await client(id.swB, PC, '10.0.10.34', 'mac-scan', '3 hours');
    // Who really has 10.0.10.13 and 10.0.10.34 now.
    await client(id.router, 'aa:00:00:00:00:02', '10.0.10.13', null, '1 minute');
    await client(id.router, 'aa:00:00:00:00:03', '10.0.10.34', null, '1 minute');
    // A real clash: two clients the routers both put on 10.0.10.50 just now.
    await client(id.router, 'bb:00:00:00:04:00', '10.0.10.50', null, '1 minute');
    await client(id.router2, 'cc:00:00:00:05:00', '10.0.10.50', null, '2 minutes');
  });
  afterAll(async () => { await db?.pool?.end?.(); });

  it('IPAM counts each client once, at its current address, and still finds a real clash', async () => {
    const res = await request(app).get('/api/ipam/subnets');
    expect(res.status).toBe(200);
    const dups = (res.body.problems as { kind: string; text: string }[]).filter((p) => p.kind === 'duplicate').map((p) => p.text);
    expect(dups).toEqual(['10.0.10.50 is in use by 2 devices right now']);
  });

  it('the Clients list shows the address a router confirmed, not one a switch kept', async () => {
    const res = await request(app).get('/api/clients').query({ search: PC });
    expect(res.status).toBe(200);
    const rows = (res.body.clients ?? res.body.data ?? res.body) as { mac_address: string; ip_address: string }[];
    expect(rows.find((r) => r.mac_address === PC)?.ip_address).toBe('10.0.10.16');
  });
});
