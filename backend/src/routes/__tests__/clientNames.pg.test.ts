/**
 * A client's name and address when the sighting that places it doesn't know
 * them (#514), against a real Postgres.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 *
 * Site A: R1 is the DHCP server and knows the phone's name and address; AP
 * has it in its registration table, which wins the placement, and knows
 * neither. Site B: R2 knows a different name for the same MAC, which site A
 * must not borrow, and its own AP sighting must not borrow site A's.
 */
jest.mock('../../middleware/auth', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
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

type Row = Record<string, unknown>;

suite('Client name and address from any sighting in its site (#514)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-clientnames-'));
  const id: Record<string, number> = {};
  const PHONE = 'aa:bb:cc:00:00:01';
  const LONE = 'aa:bb:cc:00:00:02';

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_clientnames';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-clientnames-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/clients', require('../clients').default);
    app.use('/api/metrics', require('../metrics').default);

    id.A = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('A') RETURNING id`))[0].id;
    id.B = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('B') RETURNING id`))[0].id;
    const devices: Array<[string, string, string, string, string]> = [
      ['r1', 'R1', '10.0.0.1', 'router', 'A'],
      ['ap1', 'AP1', '10.0.0.3', 'wireless_ap', 'A'],
      ['r2', 'R2', '10.1.0.1', 'router', 'B'],
      ['ap2', 'AP2', '10.1.0.3', 'wireless_ap', 'B'],
    ];
    for (const [key, n, ip, type, site] of devices) {
      id[key] = (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, status, site_id)
         VALUES ($1, $2, 'u', 'x', $3, 'online', $4) RETURNING id`,
        [n, ip, type, id[site]],
      ))[0].id;
    }
    const sight = (dev: string, mac: string, host: string | null, ip: string | null, iface: string, kind: string) =>
      db.query(
        `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, client_type, active, last_seen)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, NOW())`,
        [id[dev], mac, host, ip, iface, kind],
      );
    await sight('r1', PHONE, 'pixel-a', '10.0.0.50', 'bridge', 'wired');
    await sight('ap1', PHONE, null, null, 'wifi1', 'wireless');
    await sight('r2', PHONE, 'pixel-b', '10.1.0.50', 'bridge', 'wired');
    await sight('ap2', PHONE, '', null, 'wifi1', 'wireless');
    // Only ever seen by an AP: stays without a name.
    await sight('ap1', LONE, null, null, 'wifi1', 'wireless');
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const list = async (q = ''): Promise<Row[]> => {
    const r = await request(app).get(`/api/clients?limit=100${q}`);
    expect(r.status).toBe(200);
    return r.body.clients as Row[];
  };

  it('lists the client on the AP with the DHCP server\'s name and address', async () => {
    const byDevice = (await list(`&deviceId=${id.ap1}`)).find((c) => c.mac_address === PHONE)!;
    expect(byDevice.device_name).toBe('AP1');
    expect(byDevice.hostname).toBe('pixel-a');
    expect(byDevice.ip_address).toBe('10.0.0.50');
    const lone = (await list(`&deviceId=${id.ap1}`)).find((c) => c.mac_address === LONE)!;
    expect(lone.hostname).toBeNull();
    expect(lone.ip_address).toBeNull();
  });

  it('takes the name from the same site only', async () => {
    const b = (await list(`&deviceId=${id.ap2}`)).find((c) => c.mac_address === PHONE)!;
    expect(b.device_name).toBe('AP2');
    expect(b.hostname).toBe('pixel-b');
    expect(b.ip_address).toBe('10.1.0.50');
  });

  it('fills the detail view too, and sorts by the filled name', async () => {
    const r = await request(app).get(`/api/clients/${LONE}`);
    expect(r.status).toBe(200);
    expect(r.body.hostname).toBeNull();
    const d = await request(app).get(`/api/clients/${PHONE}`);
    expect(d.status).toBe(200);
    expect(['pixel-a', 'pixel-b']).toContain(d.body.hostname);
    expect(d.body.ip_address).toBeTruthy();
    // Blank names sort first. Unfilled, both were blank and tied on the MAC.
    const sorted = await list('&sort=hostname&dir=asc');
    expect(sorted.map((c) => c.mac_address)).toEqual([LONE, PHONE]);
  });

  it("names the Dashboard's counter-based top talkers, one row per client", async () => {
    // The AP's registration table has the counters; the AP knows no name.
    await db.query(`UPDATE clients SET tx_bytes = 900, rx_bytes = 100, custom_name = 'Kitchen tablet', vendor = 'Google'
                     WHERE device_id = $1 AND mac_address = $2`, [id.ap1, PHONE]);
    await db.query(`UPDATE clients SET tx_bytes = 50, rx_bytes = 50 WHERE device_id = $1 AND mac_address = $2`, [id.r1, PHONE]);
    await db.query(`UPDATE clients SET tx_bytes = 10, rx_bytes = 0, vendor = 'Acme' WHERE device_id = $1 AND mac_address = $2`, [id.ap1, LONE]);
    const r = await request(app).get('/api/metrics/top-clients?limit=10');
    expect(r.status).toBe(200);
    const rows = r.body as Row[];
    expect(rows.filter((c) => c.mac_address === PHONE)).toHaveLength(1);
    expect(rows.find((c) => c.mac_address === PHONE)).toMatchObject({
      custom_name: 'Kitchen tablet', hostname: 'pixel-a', vendor: 'Google', device_name: 'AP1', total_bytes: '1000',
    });
    expect(rows.find((c) => c.mac_address === LONE)).toMatchObject({ custom_name: null, hostname: null, vendor: 'Acme' });
  });
});
