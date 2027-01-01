/**
 * A device on the newest release of an older line gets that line's release
 * notes read, against a real Postgres (PR #769).
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 *
 * The reporter's router ran 7.24.8. The notes of 7.25 to 7.25.3 were stored
 * from before, its own line's weren't, and with nothing newer known for it
 * they never would be: every CVE 7.24.6 to 7.24.8 fixed showed as open.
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

/** What MikroTik's notes name, per release. */
const NOTES: Record<string, string[]> = {
  '7.24.6': ['CVE-2026-98432'],
  '7.24.7': ['CVE-2026-63887', 'CVE-2026-64320'],
  '7.24.8': ['CVE-2026-99362', 'CVE-2026-139281'],
  '7.25': ['CVE-2026-67280'],
  '7.25.1': ['CVE-2026-98432'],
  '7.25.2': ['CVE-2026-63887', 'CVE-2026-64320'],
  '7.25.3': ['CVE-2026-99362', 'CVE-2026-139281'],
};

suite("release notes of a device's own line (PR #769)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let feed: typeof import('../cveFeed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-ownline-'));
  const realFetch = global.fetch;
  const asked: string[] = [];
  const open = async (version: string) =>
    (await feed.fleetCveReport(null)).versions.find((v) => v.version === version)!.cves.map((c) => c.id).sort();
  const addDevice = (name: string, ip: string, ros: string) => db.query(
    `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, ros_version, latest_ros_version)
     VALUES ($1, $2, 'u', 'x', $3, $3)`, [name, ip, ros]);

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_ownline';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-ownline-key-0123456789abcdef012345678';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    feed = require('../cveFeed');

    await addDevice('gw', '192.0.2.1', '7.24.8');
    for (const v of ['7.25', '7.25.1', '7.25.2', '7.25.3']) {
      await db.query(`INSERT INTO ros_release_notes (version, found, cves) VALUES ($1, TRUE, $2)`,
        [v, JSON.stringify(NOTES[v].map((id) => ({ id, line: `system - improve stability (includes ${id})` })))]);
    }
    global.fetch = (async (url: string | URL) => {
      const version = /routeros\/([^/]+)\/CHANGELOG$/.exec(String(url))?.[1] ?? String(url);
      asked.push(version);
      return new Response(`What's new in ${version}:\n\n*) system - improve stability (includes ${(NOTES[version] ?? []).join(', ')});\n`);
    }) as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await db?.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('asks nothing while the vulnerability list is turned off', async () => {
    await db.query(`INSERT INTO app_settings (key, value) VALUES ('cve_feed_enabled', 'false')
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    expect(await feed.readMissingReleaseNotes()).toBe(false);
    expect(asked).toEqual([]);
    await db.query(`UPDATE app_settings SET value = 'true' WHERE key = 'cve_feed_enabled'`);
  });

  it('reads them with no newer release known, and the fixed CVEs go', async () => {
    expect(await open('7.24.8')).toHaveLength(6);
    expect(await feed.readMissingReleaseNotes()).toBe(true);
    expect(asked).toEqual(['7.24', '7.24.1', '7.24.2', '7.24.3', '7.24.4', '7.24.5', '7.24.6', '7.24.7', '7.24.8']);
    // 7.25's own fix is named in no 7.24 release, so it still counts.
    expect(await open('7.24.8')).toEqual(['CVE-2026-67280']);
  });

  it('asks for nothing once they are stored', async () => {
    asked.length = 0;
    expect(await feed.readMissingReleaseNotes()).toBe(false);
    expect(asked).toEqual([]);
  });

  it('reads what a device needs when it moves to another release', async () => {
    await db.query(`UPDATE devices SET ros_version = '7.23.1', latest_ros_version = '7.23.1' WHERE name = 'gw'`);
    expect(await feed.readMissingReleaseNotes()).toBe(true);
    expect(asked).toEqual(['7.23', '7.23.1']);
  });
});
