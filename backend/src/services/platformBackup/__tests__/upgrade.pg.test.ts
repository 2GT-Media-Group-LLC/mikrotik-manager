/**
 * The backup made before an update to a new minor version, against a real
 * Postgres. Runs when PG_E2E_URL names a test database; skipped otherwise.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);
const OWN_KEY = 'my-own-encryption-key-0123456789';
const TO = '1.2.0';

suite('the backup before an update', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let up: typeof import('../upgrade');
  let crypto: typeof import('../../../utils/crypto');
  let format: typeof import('../format');
  let engine: typeof import('../engine');
  let migrate: typeof import('../../../db/migrate').runMigrations;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-upgrade-'));
  const one = async <T>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p))[0];
  const local = () => path.join(process.env.BACKUPS_DIR!, 'platform');
  const files = () => (fs.existsSync(local()) ? fs.readdirSync(local()).filter((f) => !f.startsWith('.')) : []);
  const passFiles = () => { const d = path.join(process.env.SECRETS_DIR!, 'upgrade-backups'); return fs.existsSync(d) ? fs.readdirSync(d) : []; };

  /** A 1.1 install as its database looks, with `key` in the environment or MikroMan keeping its own. */
  let n = 0;
  async function install11(key: string | null): Promise<void> {
    await db?.pool.end().catch(() => undefined);
    const name = `mtm_e2e_upgrade_${++n}`;
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = path.join(root, `${n}-data`);
    process.env.BACKUPS_DIR = path.join(root, `${n}-backups`);
    if (key) process.env.ENCRYPTION_KEY = key; else delete process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    const secrets = require('../../../utils/secrets') as typeof import('../../../utils/secrets');
    secrets.initSecrets();
    db = require('../../../config/database');
    crypto = require('../../../utils/crypto');
    format = require('../format');
    engine = require('../engine');
    up = require('../upgrade');
    migrate = require('../../../db/migrate').runMigrations;
    await migrate();
    secrets.confirmEncryptionKey(0);
    await db.query(`DROP TABLE client_macs_seen, remote_sites CASCADE`);
    await db.query(`ALTER TABLE platform_backup_settings DROP COLUMN installed_version, DROP COLUMN upgrade_notice`);
    await db.query(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('core', '192.0.2.1', 'a', $1)`, [crypto.encrypt('router-secret')]);
  }
  /** Restore the file as 1.1 would, into this database, and say what the router's password reads as. */
  async function goBack(file: string, passphrase: string): Promise<string> {
    const { header } = await format.readHeader(path.join(local(), file));
    expect(engine.versionNotNewer(header.app_version, '1.1.44')).toBe(true);
    await db.query(`DELETE FROM devices`);
    await engine.restoreFromFile(path.join(local(), file), passphrase, 'config', '1.1.44');
    return crypto.decrypt((await one<{ p: string }>(`SELECT api_password_encrypted AS p FROM devices WHERE name = 'core'`)).p);
  }

  afterAll(async () => { await db?.pool.end().catch(() => undefined); fs.rmSync(root, { recursive: true, force: true }); });

  it('with no passphrase saved: makes one, keeps it beside the encryption key, and the backup goes back into 1.1', async () => {
    await install11(null);
    const b = (await up.backupBeforeUpgrade(TO))!;
    expect(b).toMatchObject({ from: '1.1.0', to: TO, ok: true, passphrase: 'file' });
    const pass = up.readPassphrase(b.file!)!;
    expect(pass).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){5}$/);
    const [note] = passFiles();
    expect(fs.statSync(path.join(process.env.SECRETS_DIR!, 'upgrade-backups', note)).mode & 0o777).toBe(0o600);
    expect(await goBack(b.file!, pass)).toBe('router-secret');
  });

  it('with a passphrase saved for the schedule: uses that, and writes none down', async () => {
    await install11(null);
    await db.query(`INSERT INTO platform_backup_settings (id, passphrase_encrypted) VALUES (1, $1)`, [crypto.encrypt('my saved passphrase')]);
    const b = (await up.backupBeforeUpgrade(TO))!;
    expect(b).toMatchObject({ ok: true, passphrase: 'saved' });
    expect(passFiles()).toEqual([]);
    expect(await goBack(b.file!, 'my saved passphrase')).toBe('router-secret');
  });

  it("with an ENCRYPTION_KEY of the owner's: uses that, and writes nothing that opens the backup", async () => {
    await install11(OWN_KEY);
    const b = (await up.backupBeforeUpgrade(TO))!;
    expect(b).toMatchObject({ ok: true, passphrase: 'encryption-key' });
    expect(passFiles()).toEqual([]);
    expect(await goBack(b.file!, OWN_KEY)).toBe('router-secret');
  });

  it('makes a new passphrase when the saved one is under a key that is gone, and lists it for an admin', async () => {
    await install11(null);
    await db.query(`INSERT INTO platform_backup_settings (id, passphrase_encrypted) VALUES (1, 'not-readable')`);
    const b = (await up.backupBeforeUpgrade(TO))!;
    expect(b).toMatchObject({ ok: true, passphrase: 'file' });
    await migrate();
    await up.recordUpgradeBackup(TO, b);
    const notice = (await up.upgradeNotice())!;
    expect(notice).toMatchObject({ from: '1.1.0', to: TO, ok: true, file: b.file });
    expect(await one(`SELECT id, trigger, status, app_version FROM platform_backups`)).toEqual({ id: notice.backup_id, trigger: 'upgrade', status: 'success', app_version: '1.1.0' });
    await up.dismissUpgradeNotice();
    expect(await up.upgradeNotice()).toBeNull();
    // Deleting the backup takes its passphrase along.
    await (require('../service') as typeof import('../service')).deleteLocal(notice.backup_id!, b.file!);
    expect([files(), passFiles()]).toEqual([[], []]);
  });

  it('only for a new minor version, once: not a new install, a patch, a release candidate, or the next start', async () => {
    await install11(null);
    const b = await up.backupBeforeUpgrade(TO);
    // The start crashed before the database was changed, and tries again.
    expect((await up.backupBeforeUpgrade(TO))!.file).toBe(b!.file);
    expect(files()).toHaveLength(1);
    await migrate();
    await up.recordUpgradeBackup(TO, b);
    for (const v of ['1.2.0', '1.2.7', '1.1.9']) expect(await up.backupBeforeUpgrade(v)).toBeNull();
    expect(await up.databaseVersion()).toBe('1.2.0');
    // Gone back to 1.1 and updating again: what is there now, not the backup from before.
    await db.query(`DROP TABLE client_macs_seen`);
    await db.query(`UPDATE platform_backup_settings SET installed_version = NULL`);
    await new Promise((r) => { setTimeout(r, 1100); }); // names go by the second
    expect((await up.backupBeforeUpgrade(TO))!.file).not.toBe(b!.file);
    // The next one is exact, since 1.2 recorded itself.
    await db.query(`UPDATE platform_backup_settings SET installed_version = '1.2.7'`);
    expect(await up.backupBeforeUpgrade('1.3.0-beta.1')).toMatchObject({ from: '1.2.7', ok: true });

    await install11(null);
    await db.query(`CREATE TABLE client_macs_seen (x int)`); // a 1.2 beta or release candidate, before versions were recorded
    expect(await up.backupBeforeUpgrade(TO)).toBeNull();
    await db.query('DROP SCHEMA public CASCADE'); await db.query('CREATE SCHEMA public');
    expect(await up.backupBeforeUpgrade(TO)).toBeNull();
  });

  it('never stops the start: says why there is no backup, and leaves nothing half-made', async () => {
    await install11(null);
    expect(await up.backupBeforeUpgrade(TO, -1)).toMatchObject({ ok: false, error: expect.stringMatching(/took longer than/) });
    expect([files(), passFiles()]).toEqual([[], []]);
    // Nowhere to write: a file is where the folder should be.
    fs.rmSync(process.env.BACKUPS_DIR!, { recursive: true, force: true });
    fs.writeFileSync(process.env.BACKUPS_DIR!, '');
    const b = await up.backupBeforeUpgrade(TO);
    expect(b).toMatchObject({ ok: false });
    await migrate();
    await up.recordUpgradeBackup(TO, b);
    expect(await up.upgradeNotice()).toMatchObject({ ok: false, backup_id: null });
    expect(await up.databaseVersion()).toBe(TO);
  });
});
