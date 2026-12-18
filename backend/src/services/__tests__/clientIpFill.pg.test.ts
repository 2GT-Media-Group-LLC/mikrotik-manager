/**
 * A read filling client addresses against a real Postgres (#595): a client
 * moved to another VLAN kept the old address a MikroTik switch had for it,
 * because a firewall's or UniFi console's read only replaced addresses a read
 * had filled. A MikroTik address no MikroTik has confirmed in 15 minutes is
 * replaced now; one still being confirmed is left alone.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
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

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('a read replacing a stale client address (#595)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let fill: typeof import('../clientIpSources').fillClientIps;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-ip-fill-'));
  let site = 0;
  let sw = 0;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_ip_fill';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-ip-fill-key-0123456789abcdef0123456789';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    fill = require('../clientIpSources').fillClientIps;
    site = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('HQ') RETURNING id`))[0]!.id;
    sw = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ('switch', '10.0.10.3', 'u', 'x', 'switch', $1, 'online') RETURNING id`, [site]))[0]!.id;
  });

  afterAll(async () => { await db?.pool?.end?.(); });

  const client = (mac: string, ip: string, seen: string) => db.query(
    `INSERT INTO clients (device_id, mac_address, ip_address, ip_source, ip_seen_at, active, last_seen, client_type)
     VALUES ($1, $2, $3, NULL, NOW() - $4::interval, TRUE, NOW(), 'wired')`, [sw, mac, ip, seen]);
  const row = async (mac: string) => (await db.query<{ ip_address: string; ip_source: string | null }>(
    `SELECT ip_address, ip_source FROM clients WHERE mac_address = $1`, [mac]))[0]!;

  it('replaces a MikroTik address nobody has confirmed lately', async () => {
    await client('aa:00:00:00:00:01', '10.0.10.50', '1 hour');
    expect(await fill(site, new Map([['aa:00:00:00:00:01', '10.0.20.50']]), 'firewall')).toBe(1);
    expect(await row('aa:00:00:00:00:01')).toEqual({ ip_address: '10.0.20.50', ip_source: 'firewall' });
  });

  it('leaves a MikroTik address confirmed in the last few minutes', async () => {
    await client('aa:00:00:00:00:02', '10.0.10.51', '2 minutes');
    expect(await fill(site, new Map([['aa:00:00:00:00:02', '10.0.20.51']]), 'firewall')).toBe(0);
    expect(await row('aa:00:00:00:00:02')).toEqual({ ip_address: '10.0.10.51', ip_source: null });
  });

  it("doesn't count the same address as a change", async () => {
    await client('aa:00:00:00:00:03', '10.0.10.52', '1 hour');
    expect(await fill(site, new Map([['aa:00:00:00:00:03', '10.0.10.52']]), 'unifi')).toBe(0);
    expect((await row('aa:00:00:00:00:03')).ip_source).toBeNull();
  });
});
