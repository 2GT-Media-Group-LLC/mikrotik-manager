/**
 * LAN destinations in "Where it goes" (#649) against a real Postgres: the
 * LAN / Internet filter, local names from the traffic's own site, and site
 * scoping of both.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 *
 * Sites A and B use the same private range. In A the laptop talks to the NAS
 * on another VLAN, the router, and a public server; in B a printer holds the
 * NAS's address, and its traffic must not lend A's rows a name, nor be seen
 * by an account scoped to A.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
    const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
    if (user.siteRoles) req.siteId = Object.keys(user.siteRoles).map(Number);
    req.user = user;
    next();
  },
}));
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../../utils/reverseNames', () => ({ reverseNames: async () => new Map() }));
jest.mock('../../services/netflow/NetflowCollector', () => ({ netflowCollector: { getStats: () => ({}) } }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

interface Dest { remote: string; lan: boolean; local: { name: string; kind: string; mac?: string; device_id?: number } | null; client_count: number; total_bytes: number }

suite('LAN destinations (#649)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-landest-'));
  const id: Record<string, number> = {};
  const LAPTOP = 'aa:bb:cc:00:00:01';
  const NAS = 'aa:bb:cc:00:00:02';
  const PRINTER = 'aa:bb:cc:00:00:03';
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const get = async (q: string) => {
    const res = await request(app).get(`/api/traffic/destinations?range=24h&${q}`);
    expect(res.status).toBe(200);
    return res.body as { destinations: Dest[]; total_bytes: number; client_addresses: string[] | null };
  };

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_landest';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-landest-key-0123456789abcdef0123456789';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use('/api/traffic', require('../trafficAnalytics').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, ip: string, site: number, addrs: string[] = []) => one(
      `INSERT INTO devices (name, ip_address, ip_addresses_jsonb, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, $3::jsonb, 'u', 'x', 'router', $4, 'offline') RETURNING id`,
      [n, ip, JSON.stringify(addrs.map((address) => ({ address }))), site]);
    id.rA = await device('core-a', '192.0.2.1', id.A, ['10.0.10.1/24', '10.0.20.1/24']);
    id.rB = await device('core-b', '192.0.2.2', id.B, ['10.0.20.1/24']);
    id.apA = await device('ap-a', '192.0.2.3', id.A);
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, active, last_seen) VALUES
         ($1, $3, 'laptop', '10.0.10.5', TRUE, NOW()),
         ($1, $4, 'nas', '10.0.20.7', TRUE, NOW()),
         ($2, $5, 'printer-b', '10.0.20.7', TRUE, NOW()),
         ($6, $3, NULL, '10.0.10.99', FALSE, NOW() - INTERVAL '1 day')`,
      [id.rA, id.rB, LAPTOP, NAS, PRINTER, id.apA]);
    await db.query(`UPDATE clients SET custom_name = 'Office NAS' WHERE mac_address = $1`, [NAS]);
    const row = (site: number, mac: string, app: string, remote: string, up: number, down: number) => db.query(
      `INSERT INTO client_destinations (hour, site_id, mac, app, remote, upload_bytes, download_bytes)
       VALUES (date_trunc('hour', NOW()), $1, $2, $3, $4, $5, $6)`, [site, mac, app, remote, up, down]);
    await row(id.A, LAPTOP, 'LAN', '10.0.20.7', 5000, 1000);     // laptop → NAS, another VLAN
    await row(id.A, NAS, 'LAN', '10.0.10.5', 1000, 5000);        // and the NAS's side of it
    await row(id.A, LAPTOP, 'LAN', '10.0.10.1', 300, 300);       // laptop → router (DNS)
    await row(id.A, LAPTOP, 'HTTPS', '198.51.100.20', 200, 4000); // laptop → the internet
    await row(id.A, LAPTOP, 'LAN', '', 50, 50);                  // the rest, summed
    await row(id.B, PRINTER, 'LAN', '10.0.30.9', 700, 700);       // site B only
  });

  afterAll(async () => { await db?.pool?.end?.(); });
  beforeEach(() => { currentUser = { userId: 2, username: 'admin', role: 'admin' }; });

  it("lists a client's LAN and internet destinations together, LAN ones named", async () => {
    const body = await get(`mac=${LAPTOP}`);
    expect(body.destinations.map((d) => [d.remote, d.lan, d.local?.name ?? null])).toEqual([
      ['10.0.20.7', true, 'Office NAS'],
      ['198.51.100.20', false, null],
      ['10.0.10.1', true, 'core-a'],
    ]);
    expect(body.destinations[0].local).toEqual({ name: 'Office NAS', kind: 'client', mac: NAS });
    expect(body.destinations[2].local).toEqual({ name: 'core-a', kind: 'device', device_id: id.rA });
    // Its current address first (an AP still has an older one), for the link to Sessions.
    expect(body.client_addresses).toEqual(['10.0.10.5', '10.0.10.99']);
  });

  it('filters to LAN or internet, totals included', async () => {
    const lan = await get(`mac=${LAPTOP}&reach=lan`);
    expect(lan.destinations.map((d) => d.remote)).toEqual(['10.0.20.7', '10.0.10.1']);
    expect(lan.total_bytes).toBe(6000 + 600 + 100);
    const internet = await get(`mac=${LAPTOP}&reach=internet`);
    expect(internet.destinations.map((d) => d.remote)).toEqual(['198.51.100.20']);
    expect(internet.total_bytes).toBe(4200);
  });

  it("names an address from the traffic's own site only", async () => {
    // Fleet-wide, the printer's 10.0.30.9 has no holder; site B's printer
    // shares the NAS's address but A's rows keep A's name.
    const all = await get('reach=lan');
    const byRemote = new Map(all.destinations.map((d) => [d.remote, d]));
    expect(byRemote.get('10.0.20.7')?.local?.name).toBe('Office NAS');
    expect(byRemote.get('10.0.30.9')?.local).toBeNull();
  });

  it("shows a site-scoped account only its sites' destinations and names", async () => {
    currentUser = { userId: 1, username: 'op', role: 'operator', siteRoles: { [id.B]: 'viewer' } };
    const body = await get('reach=all');
    expect(body.destinations.map((d) => d.remote)).toEqual(['10.0.30.9']);
    expect((await get(`mac=${LAPTOP}`)).destinations).toEqual([]);
    currentUser = { userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'viewer' } };
    const a = await get(`mac=${LAPTOP}&reach=lan`);
    expect(a.destinations.map((d) => d.local?.name)).toEqual(['Office NAS', 'core-a']);
  });

  it('keeps LAN traffic out of Applications', async () => {
    const res = await request(app).get(`/api/traffic/applications?range=24h&mac=${LAPTOP}`);
    expect(res.status).toBe(200);
    expect(res.body.total_bytes).toBe(4200);
    expect(res.body.applications).toHaveLength(1);
  });
});
