/**
 * Platform backup, end to end, against a real Postgres (2026-10-18).
 *
 * Runs only when PG_E2E_URL points at a test database (CI starts one; see
 * .github/workflows/ci.yml); its schema is reset each run, so the database's
 * name must contain "e2e" or "test". Skipped otherwise, so the local preflight
 * needs no database.
 *
 * Proves what the unit tests can't: that a backup taken from a migrated
 * database restores into it exactly (configuration only, and everything), that
 * the comparison reports precisely what a restore would change and nothing
 * else, and that a backup restores under a different encryption key, the
 * "new server" case, with every credential still readable.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(180_000);

const KEY_A = 'e2e-key-a-0123456789abcdef0123456789';
const KEY_B = 'e2e-key-b-fedcba9876543210fedcba9876';
const PASS = 'correct horse battery staple';
const VERSION = '0.0.0-e2e';

suite('platform backup round trip against Postgres', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-'));
  const file = path.join(dir, 'full.mtmbackup');
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let crypto: typeof import('../../../utils/crypto');
  let secrets: typeof import('../../../utils/secrets');
  let engine: typeof import('../engine');
  let format: typeof import('../format');
  let compare: typeof import('../compare');

  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0];
  const count = async (table: string) => Number((await one<{ n: string }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n);
  const snapshot: Record<string, number> = {};

  beforeAll(async () => {
    process.env.DATABASE_URL = PG;
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = KEY_A;
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    secrets = require('../../../utils/secrets');
    secrets.initSecrets();
    db = require('../../../config/database');
    crypto = require('../../../utils/crypto');
    engine = require('../engine');
    format = require('../format');
    compare = require('../compare');
    // Start from an empty schema every run. This wipes the database, so it
    // refuses anything whose name doesn't say it's for tests.
    const dbName = new URL(PG!).pathname.slice(1);
    if (!/e2e|test/i.test(dbName)) throw new Error(`PG_E2E_URL must name a test database (containing "e2e" or "test"); got "${dbName}"`);
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    await require('../../../db/migrate').runMigrations();

    // A small fleet: a site, two users, two devices with encrypted logins (one
    // behind a jump host, with its own), settings, an alert rule, a tag, and
    // some history.
    const site = await one<{ id: number }>(`INSERT INTO sites (name) VALUES ('HQ') RETURNING id`);
    await db.query(`INSERT INTO users (username, password_hash, role) VALUES ('alice', 'x', 'operator'), ('bob', 'y', 'viewer')`);
    for (const [name, ip, pw] of [['core-sw', '10.0.0.1', 'pass-one'], ['edge-r', '10.0.0.2', 'pass-two']]) {
      await db.query(
        `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, site_id, status)
         VALUES ($1, $2, 8729, 'admin', $3, $4, 'online')`, [name, ip, crypto.encrypt(pw), site!.id]);
    }
    const jump = await one<{ id: number }>(
      `INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('branch-gw', '203.0.113.10', 'jump', $1) RETURNING id`,
      [crypto.encrypt('jump-secret')]);
    await db.query(`UPDATE devices SET jump_host_id = $1 WHERE name = 'edge-r'`, [jump!.id]);
    await db.query(`UPDATE sites SET default_jump_host_id = $1 WHERE id = $2`, [jump!.id, site!.id]);
    await db.query(`INSERT INTO app_settings (key, value) VALUES ('e2e_setting', '"before"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    await db.query(`INSERT INTO tags (name, color) VALUES ('prod', '#ff0000')`);
    const dev = await one<{ id: number }>(`SELECT id FROM devices WHERE name = 'core-sw'`);
    for (let i = 0; i < 50; i++) {
      await db.query(`INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'info', 'system', $2)`, [dev!.id, `event ${i}`]);
    }
    // 1.2's configuration: one of each, with its secrets, and a
    // schedule whose last run is history a configuration restore doesn't bring.
    const ids = { site: site!.id, dev: dev!.id };
    await db.query(`INSERT INTO wan_failover (device_id, config, disabled_routes) VALUES ($1, '{"mainInterface":"ether1"}', '[{"id":"*1"}]')`, [ids.dev]);
    const geo = await one<{ id: number }>(`INSERT INTO geo_address_lists (name, kind, codes) VALUES ('geo-allow', 'country', '{NL,DE}') RETURNING id`);
    await db.query(`INSERT INTO geo_address_list_devices (list_id, device_id) VALUES ($1, $2)`, [geo!.id, ids.dev]);
    const shared = await one<{ id: number }>(`INSERT INTO shared_address_lists (name) VALUES ('Trusted') RETURNING id`);
    await db.query(`INSERT INTO shared_address_list_entries (list_id, address, comment) VALUES ($1, '192.0.2.10', 'admin')`, [shared!.id]);
    await db.query(`INSERT INTO shared_address_list_devices (list_id, device_id, owned) VALUES ($1, $2, '{192.0.2.10}')`, [shared!.id, ids.dev]);
    const tag = await one<{ id: number }>(`INSERT INTO port_tags (name, color) VALUES ('uplink', '#00aaff') RETURNING id`);
    await db.query(`INSERT INTO port_tag_assignments (tag_id, device_id, interface) VALUES ($1, $2, 'ether1')`, [tag!.id, ids.dev]);
    await db.query(`INSERT INTO client_ip_sources (site_id, name, address, version, community_encrypted) VALUES ($1, 'efg', '192.0.2.1', 'v2c', $2)`,
      [ids.site, crypto.encrypt('snmp-community-secret')]);
    await db.query(`INSERT INTO unifi_consoles (site_id, url, unifi_site_id, key_encrypted) VALUES ($1, 'https://192.0.2.5', 'default', $2)`,
      [ids.site, crypto.encrypt('unifi-key-secret')]);
    await db.query(`INSERT INTO site_wifi_networks (site_id, ssid, passphrase_encrypted) VALUES ($1, 'Office', $2)`, [ids.site, crypto.encrypt('wifi-pass-secret')]);
    await db.query(`INSERT INTO site_wifi_settings (site_id, primary_2ghz_id) SELECT site_id, id FROM site_wifi_networks WHERE site_id = $1`, [ids.site]);
    await db.query(`INSERT INTO site_wifi_aps (device_id, keep_primary) VALUES ($1, true)`, [ids.dev]);
    await db.query(`INSERT INTO site_wifi_originals (device_id, radio, settings_encrypted) VALUES ($1, 'wifi1', $2)`, [ids.dev, crypto.encrypt('radio-original-secret')]);
    const { seal } = require('../../../utils/sealed') as typeof import('../../../utils/sealed');
    await db.query(`INSERT INTO dns_sources (name, site_id, url, username, password) VALUES ('adguard', $1, 'http://192.0.2.53', 'a', $2)`, [ids.site, seal('dns-secret')]);
    await db.query(`INSERT INTO ipam_subnets (site_id, cidr, name) VALUES ($1, '198.51.100.0/24', 'servers')`, [ids.site]);
    const lastRun = await one<{ id: number }>(`INSERT INTO command_runs (name, command, status) VALUES ('nightly', '/system identity print', 'completed') RETURNING id`);
    await db.query(`INSERT INTO command_schedules (name, command, kind, last_run_id) VALUES ('nightly', '/system identity print', 'once', $1)`, [lastRun!.id]);
    for (const t of ['devices', 'users', 'sites', 'tags', 'app_settings', 'events', 'jump_hosts']) snapshot[t] = await count(t);

    await format.writeBackup(file, PASS, { appVersion: VERSION, contents: 'config+database' }, engine.exportRecords('config+database', VERSION));
  });

  afterAll(async () => {
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('leaves no connection in its read-only transaction when it stops half-way', async () => {
    for (let i = 0; i < 3; i++) {
      const records = engine.exportRecords('config', VERSION);
      await records.next(); await records.next(); await records.next();
      await records.return(undefined);
    }
    const inside = await Promise.all(Array.from({ length: 10 }, () => db.query<{ transaction_read_only: string }>('SHOW transaction_read_only')));
    expect(new Set(inside.map((r) => r[0].transaction_read_only))).toEqual(new Set(['off']));
  });

  it('compares identical straight after the backup', async () => {
    const r = await compare.compareWithFile(file, PASS);
    expect(r.identical).toBe(true);
    expect(r.history).toEqual([]);
  });

  it('reports exactly what a restore would change, and never a secret', async () => {
    // Changes made after the backup.
    const edge = await one<{ id: number }>(`SELECT id FROM devices WHERE name = 'edge-r'`);
    await db.query(`INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, status) VALUES ('new-ap', '10.0.0.9', 8729, 'admin', $1, 'online')`, [crypto.encrypt('pass-new')]);
    await db.query(`DELETE FROM users WHERE username = 'bob'`);
    await db.query(`UPDATE app_settings SET value = '"after"' WHERE key = 'e2e_setting'`);
    await db.query(`UPDATE devices SET api_password_encrypted = $1 WHERE id = $2`, [crypto.encrypt('changed-pass'), edge!.id]);
    // Devices moved onto a jump host the backup doesn't have, and the one
    // it does have deleted (taking the site's default with it): the restore
    // removes and re-creates rows that the devices and the site refer to.
    const later = await one<{ id: number }>(
      `INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('later-gw', '198.51.100.7', 'jump', $1) RETURNING id`,
      [crypto.encrypt('later-secret')]);
    await db.query(`UPDATE devices SET jump_host_id = $1 WHERE name IN ('core-sw', 'edge-r')`, [later!.id]);
    await db.query(`DELETE FROM jump_hosts WHERE name = 'branch-gw'`);
    // Polling noise, which must not count.
    await db.query(`UPDATE devices SET status = 'offline', last_seen = NOW(), ros_version = '7.99'`);
    for (let i = 0; i < 5; i++) {
      await db.query(`INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'info', 'system', 'later')`, [edge!.id]);
    }

    const r = await compare.compareWithFile(file, PASS);
    const t = (name: string) => r.tables.find((x) => x.table === name);
    expect(t('devices')).toMatchObject({ added: 0, removed: 1, changed: 2 });
    expect(t('devices')!.samples.removed).toEqual(['new-ap (10.0.0.9)']);
    expect(t('devices')!.samples.changed).toContainEqual({ row: 'edge-r (10.0.0.2)', fields: ['api_password (secret)', 'jump_host_id'] });
    expect(t('devices')!.samples.changed).toContainEqual({ row: 'core-sw (10.0.0.1)', fields: ['jump_host_id'] });
    expect(t('jump_hosts')).toMatchObject({ added: 1, removed: 1, changed: 0 });
    expect(t('sites')).toMatchObject({ changed: 1 });
    expect(t('users')).toMatchObject({ added: 1, removed: 0, changed: 0, samples: { added: ['bob'] } });
    expect(t('app_settings')!.samples.changed.map((c) => c.row)).toContain('e2e_setting');
    expect(r.history).toContainEqual({ table: 'events', current: snapshot.events + 5, backup: snapshot.events });
    const text = JSON.stringify(r);
    for (const secret of ['pass-one', 'pass-two', 'pass-new', 'changed-pass', 'jump-secret', 'later-secret', '"after"', '"before"']) expect(text).not.toContain(secret);
  });

  it('restores the configuration, keeping history, and then compares identical', async () => {
    const res = await engine.restoreFromFile(file, PASS, 'config', VERSION);
    expect(res.unreadable).toBe(0);
    expect(await count('devices')).toBe(snapshot.devices);
    expect(await count('users')).toBe(snapshot.users);
    // History for devices in the backup stays; the device that wasn't took its own.
    expect(await count('events')).toBe(snapshot.events + 5);
    const edge = await one<{ api_password_encrypted: string }>(`SELECT api_password_encrypted FROM devices WHERE name = 'edge-r'`);
    expect(crypto.decrypt(edge!.api_password_encrypted)).toBe('pass-two');
    // Back to the backup's routes: the later jump host gone, branch-gw back as
    // edge-r's route and the site's default, and core-sw direct again.
    const branch = await one<{ id: number }>(`SELECT id FROM jump_hosts WHERE name = 'branch-gw'`);
    expect(await count('jump_hosts')).toBe(snapshot.jump_hosts);
    expect((await one<{ jump_host_id: number | null }>(`SELECT jump_host_id FROM devices WHERE name = 'edge-r'`))!.jump_host_id).toBe(branch!.id);
    expect((await one<{ jump_host_id: number | null }>(`SELECT jump_host_id FROM devices WHERE name = 'core-sw'`))!.jump_host_id).toBeNull();
    expect((await one<{ n: string }>(`SELECT COUNT(*) AS n FROM sites WHERE default_jump_host_id = $1`, [branch!.id]))!.n).toBe('1');
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });

  it('restores everything exactly', async () => {
    await engine.restoreFromFile(file, PASS, 'full', VERSION);
    for (const [table, n] of Object.entries(snapshot)) expect(await count(table)).toBe(n);
    const r = await compare.compareWithFile(file, PASS);
    expect(r.identical).toBe(true);
    expect(r.history).toEqual([]);
    // Sequences carry on past the restored rows.
    const added = await one<{ id: number }>(`INSERT INTO tags (name, color) VALUES ('after-restore', '#00ff00') RETURNING id`);
    expect(added!.id).toBeGreaterThan(0);
    await db.query(`DELETE FROM tags WHERE name = 'after-restore'`);
  });

  it('restores on a "new server" with a different encryption key, every credential readable', async () => {
    process.env.ENCRYPTION_KEY = KEY_B;
    secrets._resetSecretsForTest();
    secrets.initSecrets();
    // Key A is gone: this server can't read what's stored now.
    const before = await one<{ api_password_encrypted: string }>(`SELECT api_password_encrypted FROM devices WHERE name = 'core-sw'`);
    expect(() => crypto.decrypt(before!.api_password_encrypted)).toThrow();

    const res = await engine.restoreFromFile(file, PASS, 'full', VERSION);
    expect(res.unreadable).toBe(0);
    expect(res.reencrypted).toBeGreaterThanOrEqual(2);
    for (const [name, pw] of [['core-sw', 'pass-one'], ['edge-r', 'pass-two']]) {
      const row = await one<{ api_password_encrypted: string }>(`SELECT api_password_encrypted FROM devices WHERE name = $1`, [name]);
      expect(crypto.decrypt(row!.api_password_encrypted)).toBe(pw);
      expect(crypto.ciphertextKeyState(row!.api_password_encrypted)).toBe('current');
    }
    const { unseal } = require('../../../utils/sealed') as typeof import('../../../utils/sealed');
    expect(unseal((await one<{ password: string }>(`SELECT password FROM dns_sources`))!.password)).toBe('dns-secret');
    // The jump host's login too, and the device still reached through it.
    const jump = await one<{ id: number; password_encrypted: string }>(`SELECT id, password_encrypted FROM jump_hosts WHERE name = 'branch-gw'`);
    expect(crypto.decrypt(jump!.password_encrypted)).toBe('jump-secret');
    expect(crypto.ciphertextKeyState(jump!.password_encrypted)).toBe('current');
    expect((await one<{ jump_host_id: number }>(`SELECT jump_host_id FROM devices WHERE name = 'edge-r'`))!.jump_host_id).toBe(jump!.id);
    expect((await compare.compareWithFile(file, PASS)).identical).toBe(true);
  });

  it('restores 1.2\'s configuration into an empty install, credentials usable', async () => {
    // A fresh install (still under key B), and the full backup restored as configuration only.
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    await require('../../../db/migrate').runMigrations();
    const res = await engine.restoreFromFile(file, PASS, 'config', VERSION);
    expect(res.unreadable).toBe(0);
    for (const t of ['wan_failover', 'geo_address_lists', 'geo_address_list_devices', 'shared_address_lists', 'shared_address_list_entries', 'shared_address_list_devices', 'port_tags', 'port_tag_assignments',
      'client_ip_sources', 'unifi_consoles', 'site_wifi_networks', 'site_wifi_settings', 'site_wifi_aps', 'site_wifi_originals', 'ipam_subnets', 'command_schedules']) {
      expect([t, await count(t)]).toEqual([t, 1]);
    }
    // History stays out: the schedule comes back without its last run.
    expect(await count('command_runs')).toBe(0);
    expect(await count('events')).toBe(0);
    expect((await one<{ last_run_id: number | null }>(`SELECT last_run_id FROM command_schedules`))!.last_run_id).toBeNull();
    expect((await one<{ disabled_routes: unknown }>(`SELECT disabled_routes FROM wan_failover`))!.disabled_routes).toEqual([{ id: '*1' }]);
    for (const [sql, secret] of [
      ['SELECT community_encrypted AS v FROM client_ip_sources', 'snmp-community-secret'],
      ['SELECT key_encrypted AS v FROM unifi_consoles', 'unifi-key-secret'],
      ['SELECT passphrase_encrypted AS v FROM site_wifi_networks', 'wifi-pass-secret'],
      ['SELECT settings_encrypted AS v FROM site_wifi_originals', 'radio-original-secret'],
    ]) {
      const v = (await one<{ v: string }>(sql))!.v;
      expect(crypto.decrypt(v)).toBe(secret);
      expect(crypto.ciphertextKeyState(v)).toBe('current');
    }
  });

  it('restores a large fleet, where a device can be behind one that comes in later', async () => {
    const big = path.join(dir, 'big.mtmbackup');
    await db.query(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) SELECT 'd' || g, '10.9.' || g / 250 || '.' || g % 250, 'a', 'x' FROM generate_series(1, 1100) g`);
    await db.query(`UPDATE devices SET upstream_device_id = (SELECT MAX(id) FROM devices) WHERE name = 'd1'`);
    await format.writeBackup(big, PASS, { appVersion: VERSION, contents: 'config' }, engine.exportRecords('config', VERSION));
    await db.query(`DELETE FROM devices WHERE name LIKE 'd%'`);
    await engine.restoreFromFile(big, PASS, 'config', VERSION);
    expect((await one<{ name: string }>(`SELECT u.name FROM devices d JOIN devices u ON u.id = d.upstream_device_id WHERE d.name = 'd1'`))!.name).toBe('d1100');
  });

  it('says what is in the way when remote sites connect through a router the backup lacks', async () => {
    const hub = await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('new-hub', '10.8.0.1', 'a', 'x') RETURNING id`);
    // A backup from before there were remote sites doesn't mention them.
    const old = path.join(dir, 'old.mtmbackup');
    const records = engine.exportRecords('config', VERSION);
    await db.query(`DELETE FROM devices WHERE id = $1`, [hub!.id]);
    let skipping = false;
    await format.writeBackup(old, PASS, { appVersion: VERSION, contents: 'config' }, (async function* () {
      for await (const r of records as AsyncIterable<{ type: string; name?: string }>) {
        if (r.type !== 'row') skipping = r.type === 'table' && r.name === 'remote_sites';
        if (!skipping) yield r;
      }
    })() as ReturnType<typeof engine.exportRecords>);
    await db.query(`INSERT INTO devices (id, name, ip_address, api_username, api_password_encrypted) VALUES ($1, 'new-hub', '10.8.0.1', 'a', 'x')`, [hub!.id]);
    await db.query(`INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, hub_endpoint, public_key)
                    VALUES ('branch', $1, 'wg', '10.255.0.2/32', '10.255.0.1/24', '203.0.113.1:13231', 'k')`, [hub!.id]);
    await expect(engine.restoreFromFile(old, PASS, 'config', VERSION)).rejects.toThrow(/Remove those remote sites first/);
    expect(await count('remote_sites')).toBe(1);
  });
});
