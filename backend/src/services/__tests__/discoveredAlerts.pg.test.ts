/**
 * The New device discovered alert reports each unmanaged neighbour once (#521),
 * against a real database: it used to report every neighbour again whenever the
 * rule's cooldown ran out, and after every restart.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('new device discovered is reported once (#521)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let migrate: typeof import('../../db/migrate');
  let found: typeof import('../discoveredAlerts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-discovered-'));
  let site1 = 0;
  let site2 = 0;
  let dev1 = 0;
  let dev2 = 0;

  // One neighbour per port here; a poll rewrites a port's rows the same way.
  const link = async (dev: number, iface: string, address: string, mac: string | null, identity: string | null) => {
    await db.query(`DELETE FROM topology_links WHERE from_device_id = $1 AND from_interface = $2`, [dev, iface]);
    await db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, neighbor_address, neighbor_mac, neighbor_identity)
       VALUES ($1, $2, $3, $4, $5)`,
      [dev, iface, address, mac, identity]);
  };

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_discovered';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-discovered-key-0123456789abcdef0123456';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    migrate = require('../../db/migrate');
    await migrate.runMigrations();
    found = require('../discoveredAlerts');
    [{ id: site1 }] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('disc-a') RETURNING id`);
    [{ id: site2 }] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('disc-b') RETURNING id`);
    [{ id: dev1 }] = await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       VALUES ('disc-1', '192.0.2.1', 'admin', 'x', $1) RETURNING id`, [site1]);
    [{ id: dev2 }] = await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       VALUES ('disc-2', '192.0.2.2', 'admin', 'x', $1) RETURNING id`, [site2]);
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports a neighbour on the first poll that hears it, and not on the next', async () => {
    await link(dev1, 'ether2', '192.0.2.50', 'AA:BB:CC:00:00:50', 'cam-1');
    await link(dev1, 'ether3', '192.0.2.51', null, null);
    const first = await found.newlyDiscovered(dev1, site1);
    expect(first.map((n) => n.neighbor_address).sort()).toEqual(['192.0.2.50', '192.0.2.51']);
    expect(first.find((n) => n.neighbor_address === '192.0.2.50')?.neighbor_identity).toBe('cam-1');
    expect(await found.newlyDiscovered(dev1, site1)).toEqual([]);
  });

  it('knows a neighbour by its MAC, so a new address is not a new device', async () => {
    await link(dev1, 'ether2', '192.0.2.60', 'aa:bb:cc:00:00:50', 'cam-1');
    expect(await found.newlyDiscovered(dev1, site1)).toEqual([]);
  });

  it('reports a new neighbour, and the same neighbour again in another site', async () => {
    await link(dev1, 'ether4', '192.0.2.52', 'aa:bb:cc:00:00:52', null);
    expect((await found.newlyDiscovered(dev1, site1)).map((n) => n.neighbor_address)).toEqual(['192.0.2.52']);
    await link(dev2, 'ether2', '192.0.2.52', 'aa:bb:cc:00:00:52', null);
    expect((await found.newlyDiscovered(dev2, site2)).map((n) => n.neighbor_address)).toEqual(['192.0.2.52']);
  });

  it('starts from the neighbours already heard when the table is made, so an update reports none of them', async () => {
    await db.query(`DROP TABLE discovered_alerted`);
    await link(dev1, 'ether5', '192.0.2.53', 'aa:bb:cc:00:00:53', null);
    await migrate.runMigrations();
    expect(await found.newlyDiscovered(dev1, site1)).toEqual([]);
    expect(await found.newlyDiscovered(dev2, site2)).toEqual([]);
    await link(dev1, 'ether6', '192.0.2.54', null, null);
    expect((await found.newlyDiscovered(dev1, site1)).map((n) => n.neighbor_address)).toEqual(['192.0.2.54']);
  });
});
