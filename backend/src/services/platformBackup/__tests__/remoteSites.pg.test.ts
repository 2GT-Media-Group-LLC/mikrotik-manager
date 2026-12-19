/**
 * A platform backup keeps remote sites (#567), against a real Postgres. Runs
 * when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, so it doesn't race
 * roundtrip.pg.test.ts, which resets the shared one.
 *
 * A site names its hub, which can't be deleted while it does, its router and
 * the hub's jump host. A configuration restore puts them back in dependency
 * order and checks those references at the end; a full one loads with them
 * off.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(180_000);

const PASS = 'correct horse battery staple';
const VERSION = '0.0.0-e2e';
const SITE_KEY = 'ZTg4WEhwZXFTKzAyTGFNYmE4Qkk2Sk9EMzk5bnh2Vk4=';

suite('platform backup keeps remote sites against Postgres (#567)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-backup-remote-'));
  const file = path.join(dir, 'remote.mtmbackup');
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let engine: typeof import('../engine');
  let format: typeof import('../format');
  let compare: typeof import('../compare');
  const ids: Record<string, number> = {};

  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0];
  const site = () => one<{ id: number; hub_device_id: number; device_id: number | null; jump_host_id: number | null; public_key: string; tunnel_address: string }>(
    `SELECT * FROM remote_sites WHERE name = 'branch'`);

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_backup_remote_sites';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-backup-remote-key-0123456789abcdef012';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../../utils/secrets').initSecrets();
    db = require('../../../config/database');
    engine = require('../engine');
    format = require('../format');
    compare = require('../compare');
    await require('../../../db/migrate').runMigrations();
    const crypto: typeof import('../../../utils/crypto') = require('../../../utils/crypto');

    // A hub, the jump host it is, the site router behind it, and the site.
    ids.hub = (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, status)
       VALUES ('hub-chr', '203.0.113.10', 'admin', $1, 'online') RETURNING id`, [crypto.encrypt('hub-pass')]))!.id;
    ids.jump = (await one<{ id: number }>(
      `INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id)
       VALUES ('hub-chr (hub)', '203.0.113.10', 'admin', $1, $2) RETURNING id`, [crypto.encrypt('hub-pass'), ids.hub]))!.id;
    ids.router = (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, status, jump_host_id)
       VALUES ('branch-rtr', '10.255.0.2', 'admin', $1, 'online', $2) RETURNING id`, [crypto.encrypt('site-pass'), ids.jump]))!.id;
    ids.site = (await one<{ id: number }>(
      `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, hub_endpoint, public_key, jump_host_id, device_id, created_by)
       VALUES ('branch', $1, 'wg-sites', '10.255.0.2/24', '10.255.0.1/24', 'hub.example.net', $2, $3, $4, 'admin') RETURNING id`,
      [ids.hub, SITE_KEY, ids.jump, ids.router]))!.id;

    await format.writeBackup(file, PASS, { appVersion: VERSION, contents: 'config+database' }, engine.exportRecords('config+database', VERSION));
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('restores the configuration with the site, after the site, its router and its hub were removed', async () => {
    // As removing the site does: the record, then its router; then the hub.
    await db.query(`DELETE FROM remote_sites`);
    await db.query(`DELETE FROM devices WHERE id IN ($1, $2)`, [ids.router, ids.hub]);
    expect(await site()).toBeUndefined();

    await engine.restoreFromFile(file, PASS, 'config', VERSION);
    expect(await site()).toMatchObject({ id: ids.site, hub_device_id: ids.hub, device_id: ids.router, jump_host_id: ids.jump, public_key: SITE_KEY, tunnel_address: '10.255.0.2/24' });
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });

  it('restores the configuration over a site that moved to another hub', async () => {
    // The backup's hub is gone and the site now names another one: the restore
    // removes that hub while the site still names it, and puts the site back on
    // its own hub before the references are checked.
    const other = (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('hub-2', '203.0.113.20', 'a', 'x') RETURNING id`))!.id;
    await db.query(`UPDATE remote_sites SET hub_device_id = $1 WHERE id = $2`, [other, ids.site]);
    await engine.restoreFromFile(file, PASS, 'config', VERSION);
    expect((await site())!.hub_device_id).toBe(ids.hub);
    expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [other])).toEqual([]);
  });

  it('restores everything with the site', async () => {
    await db.query(`UPDATE remote_sites SET device_id = NULL, jump_host_id = NULL`);
    await engine.restoreFromFile(file, PASS, 'full', VERSION);
    expect(await site()).toMatchObject({ hub_device_id: ids.hub, device_id: ids.router, jump_host_id: ids.jump });
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });

  it('names remote sites in a comparison', async () => {
    await db.query(`UPDATE remote_sites SET hub_endpoint = 'other.example.net'`);
    const diff = await compare.compareWithFile(file, PASS);
    expect(diff.tables).toEqual([expect.objectContaining({ table: 'remote_sites', label: 'Remote sites', changed: 1 })]);
  });
});
