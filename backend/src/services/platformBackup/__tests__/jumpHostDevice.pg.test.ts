/**
 * A platform backup keeps the managed router a jump host is (#567), against a
 * real Postgres. Runs when PG_E2E_URL names a test database (CI and the
 * preflight start one); skipped otherwise. Works in a database of its own, so
 * it doesn't race roundtrip.pg.test.ts, which resets the shared one.
 *
 * jump_hosts comes before devices in a backup, so a jump host's device_id
 * names a device not restored yet: a configuration restore checks its
 * constraints at the end (SET CONSTRAINTS ALL DEFERRED), a full one loads
 * with them off.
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

suite("platform backup keeps a jump host's router against Postgres (#567)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-backup-jump-'));
  const file = path.join(dir, 'jump.mtmbackup');
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let engine: typeof import('../engine');
  let format: typeof import('../format');
  let compare: typeof import('../compare');
  let hubId = 0;

  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0];
  const routerOf = async (name: string) =>
    (await one<{ device_id: number | null }>(`SELECT device_id FROM jump_hosts WHERE name = $1`, [name]))!.device_id;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_backup_jump';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-backup-jump-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../../utils/secrets').initSecrets();
    db = require('../../../config/database');
    engine = require('../engine');
    format = require('../format');
    compare = require('../compare');
    await require('../../../db/migrate').runMigrations();
    const crypto: typeof import('../../../utils/crypto') = require('../../../utils/crypto');

    // A hub the manager monitors, the jump host it is, and a site router behind it.
    hubId = (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, status)
       VALUES ('hub-chr', '203.0.113.10', 'admin', $1, 'online') RETURNING id`, [crypto.encrypt('hub-pass')]))!.id;
    const jump = await one<{ id: number }>(
      `INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id)
       VALUES ('hub-jump', '203.0.113.10', 'jump', $1, $2) RETURNING id`, [crypto.encrypt('jump-secret'), hubId]);
    await db.query(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, status, jump_host_id)
       VALUES ('site-rtr', '10.200.0.2', 'admin', $1, 'online', $2)`, [crypto.encrypt('site-pass'), jump!.id]);

    await format.writeBackup(file, PASS, { appVersion: VERSION, contents: 'config+database' }, engine.exportRecords('config+database', VERSION));
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("restores the configuration with the jump host's router, even once the router was deleted", async () => {
    // Deleting the hub forgets it on the jump host (ON DELETE SET NULL); the
    // restore puts the jump host back first, naming a device not back yet.
    await db.query(`DELETE FROM devices WHERE id = $1`, [hubId]);
    expect(await routerOf('hub-jump')).toBeNull();

    await engine.restoreFromFile(file, PASS, 'config', VERSION);
    expect(await routerOf('hub-jump')).toBe(hubId);
    expect((await one<{ name: string }>(`SELECT name FROM devices WHERE id = $1`, [hubId]))!.name).toBe('hub-chr');
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });

  it("restores everything with the jump host's router", async () => {
    await db.query(`UPDATE jump_hosts SET device_id = NULL`);
    await engine.restoreFromFile(file, PASS, 'full', VERSION);
    expect(await routerOf('hub-jump')).toBe(hubId);
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });
});
