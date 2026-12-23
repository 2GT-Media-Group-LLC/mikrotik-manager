/**
 * A poll's clients go to Postgres in one statement a batch (#442), against a
 * real database: a mocked query can't tell that the SQL itself is refused.
 * The batch statement once named an alias it never declared, so every batch
 * failed and fell back to a statement per client, unnoticed.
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

suite('clients are stored a batch to a statement', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let collector: typeof import('../../services/mikrotik/DeviceCollector');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-clientsbatch-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_clientsbatch';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-clientsbatch-key-0123456789abcdef012345';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../migrate').runMigrations();
    collector = require('../../services/mikrotik/DeviceCollector');
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes every client in one statement, and updates them on the next poll', async () => {
    const [d] = await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted)
       VALUES ('batch-test', '192.0.2.1', 'admin', 'x') RETURNING id`);
    type Row = Parameters<typeof collector.upsertClients>[2][number];
    const rows: Row[] = [
      ['aa:bb:cc:00:00:01', 'laptop', '192.0.2.10', 'ether2', 10, 100, 200, null, 'wired', 1000, 2000],
      ['aa:bb:cc:00:00:02', null, '192.0.2.11', 'wlan1', null, 5, 6, -61, 'wireless', null, null],
      ['aa:bb:cc:00:00:03', 'printer', null, 'ether3', null, 0, 0, null, 'wired', null, null],
    ];
    const spy = jest.spyOn(db, 'query');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const sql = (re: RegExp) => spy.mock.calls.filter(([text]) => re.test(String(text))).length;
    expect(await collector.upsertClients(d.id, 'batch-test', rows)).toEqual(rows.map((r) => r[0]));
    // One statement for the batch, and one more because the rows are new: they
    // take any name the client already has (utils/clientOverrides).
    expect(sql(/INSERT INTO clients \(/)).toBe(1);
    expect(sql(/UPDATE clients c/)).toBe(1);
    expect(warn).not.toHaveBeenCalled();

    const again: Row[] = [['aa:bb:cc:00:00:01', null, '192.0.2.12', 'ether2', 10, 300, 400, null, 'wired', null, null]];
    const before = spy.mock.calls.length;
    await collector.upsertClients(d.id, 'batch-test', again);
    expect(spy.mock.calls.length - before).toBe(1); // only updated, so nothing to inherit or report
    spy.mockRestore();

    const stored = await db.query<{ mac_address: string; hostname: string | null; ip_address: string | null; vlan_id: number | null; signal_strength: number | null; tx_bytes: string; active: boolean }>(
      `SELECT mac_address, hostname, ip_address, vlan_id, signal_strength, tx_bytes, active
         FROM clients WHERE device_id = $1 ORDER BY mac_address`, [d.id]);
    expect(stored).toEqual([
      // The hostname stays when the next sighting has none; the address moves.
      { mac_address: 'aa:bb:cc:00:00:01', hostname: 'laptop', ip_address: '192.0.2.12', vlan_id: 10, signal_strength: null, tx_bytes: '300', active: true },
      { mac_address: 'aa:bb:cc:00:00:02', hostname: null, ip_address: '192.0.2.11', vlan_id: null, signal_strength: -61, tx_bytes: '5', active: true },
      { mac_address: 'aa:bb:cc:00:00:03', hostname: 'printer', ip_address: null, vlan_id: null, signal_strength: null, tx_bytes: '0', active: true },
    ]);

    // Its registration went and the bridge still lists it: wired now, but when
    // it was last on Wi-Fi stays (#712). A wired client never gets one.
    await collector.upsertClients(d.id, 'batch-test', [['aa:bb:cc:00:00:02', null, null, 'wlan1', null, 0, 0, null, 'wired', null, null]]);
    const wifi = await db.query<{ client_type: string; wifi: boolean }>(
      `SELECT client_type, wifi_seen_at IS NOT NULL AS wifi FROM clients WHERE device_id = $1 ORDER BY mac_address`, [d.id]);
    expect(wifi).toEqual([{ client_type: 'wired', wifi: false }, { client_type: 'wired', wifi: true }, { client_type: 'wired', wifi: false }]);
  });

  it("gives a device's new row the name and category the client already has, in its own site only", async () => {
    const [s1] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('names-a') RETURNING id`);
    const [s2] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('names-b') RETURNING id`);
    const dev = async (name: string, site: number) => (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       VALUES ($1, '192.0.2.2', 'admin', 'x', $2) RETURNING id`, [name, site]))[0].id;
    const router = await dev('names-router', s1.id);
    const sw = await dev('names-switch', s1.id);
    const other = await dev('names-other-site', s2.id);
    type Row = Parameters<typeof collector.upsertClients>[2][number];
    const seen = (mac: string): Row => [mac, null, null, 'ether2', null, 0, 0, null, 'wired', null, null];

    // Renamed while only the router saw it.
    await collector.upsertClients(router, 'names-router', [seen('AA:BB:CC:00:01:01')]);
    await db.query(`UPDATE clients SET custom_name = 'Office PC', custom_category = 'computer' WHERE device_id = $1`, [router]);

    // Then the switch and a device in another site see it for the first time.
    await collector.upsertClients(sw, 'names-switch', [seen('AA:BB:CC:00:01:01')]);
    await collector.upsertClients(other, 'names-other-site', [seen('AA:BB:CC:00:01:01')]);
    const rows = await db.query<{ device_id: number; custom_name: string | null; custom_category: string | null }>(
      `SELECT device_id, custom_name, custom_category FROM clients WHERE mac_address = 'AA:BB:CC:00:01:01' ORDER BY device_id`);
    expect(rows).toEqual([
      { device_id: router, custom_name: 'Office PC', custom_category: 'computer' },
      { device_id: sw, custom_name: 'Office PC', custom_category: 'computer' },
      { device_id: other, custom_name: null, custom_category: null },
    ]);
  });

  it('fills the rows already stored without a name, and changes no name', async () => {
    const [site] = await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('backfill') RETURNING id`);
    const ids = await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id)
       SELECT 'bf-' || n, '192.0.2.3', 'admin', 'x', $1 FROM generate_series(1, 3) n RETURNING id`, [site.id]);
    const [a, b, c] = ids.map((r) => r.id);
    // As an older build left them: named on one row, blank on a later one,
    // and a row of its own name that must stay.
    await db.query(
      `INSERT INTO clients (device_id, mac_address, custom_name, custom_category, last_seen) VALUES
         ($1, 'aa:bb:cc:00:02:01', 'Old name', NULL, NOW() - INTERVAL '2 days'),
         ($2, 'aa:bb:cc:00:02:01', 'TV', 'tv', NOW() - INTERVAL '1 day'),
         ($3, 'aa:bb:cc:00:02:01', '', NULL, NOW())`, [a, b, c]);
    const pg = await db.pool.connect();
    try {
      expect(await require('../../utils/clientOverrides').fillClientOverrides(pg)).toBe(2);
      expect(await require('../../utils/clientOverrides').fillClientOverrides(pg)).toBe(0);
    } finally {
      pg.release();
    }
    const rows = await db.query<{ device_id: number; custom_name: string | null; custom_category: string | null }>(
      `SELECT device_id, custom_name, custom_category FROM clients WHERE mac_address = 'aa:bb:cc:00:02:01' ORDER BY device_id`);
    expect(rows).toEqual([
      { device_id: a, custom_name: 'Old name', custom_category: 'tv' },
      { device_id: b, custom_name: 'TV', custom_category: 'tv' },
      // The most recently seen named row wins.
      { device_id: c, custom_name: 'TV', custom_category: 'tv' },
    ]);
  });
});
