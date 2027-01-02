/**
 * The session log by day (#771) against a real Postgres: a table from 1.2
 * changed over with its rows in place, a change-over that was cut off,
 * connections across midnight, retention giving disk space back, and a 1.2
 * backup restored.
 *
 * Runs when PG_E2E_URL names a test database; skipped otherwise.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import type { SessionRecord } from '../sessions';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 86_400_000;
const PASS = 'correct horse battery staple';
const today = Math.floor(Date.now() / DAY) * DAY;

/** netflow_sessions as 1.2 made it: migrate.ts still creates that first. */
const ddl = /CREATE TABLE IF NOT EXISTS netflow_sessions \([\s\S]*?idx_netflow_sessions_server[^;]*;/
  .exec(fs.readFileSync(path.join(__dirname, '../../../db/migrate.ts'), 'utf8'))![0];

function rec(over: Partial<SessionRecord>): SessionRecord {
  return {
    key: 'k', exporter: null, exporterLabel: '192.0.2.1', protocol: 6,
    client: { addr: '192.0.2.10', port: 51000 }, server: { addr: '198.51.100.1', port: 443 },
    app: 'HTTPS', start: Date.now() - 60_000, end: Date.now(), bytesOut: 100, bytesIn: 1_000, packetsOut: 2, packetsIn: 3,
    flagsOut: 0x12, flagsIn: 0x12, reason: 'aged-out', seenOut: true, seenIn: true, ...over,
  };
}
const item = (over: Partial<SessionRecord>) => ({ rec: rec(over), deviceId: null, clientMac: null });

suite('session log by day (#771)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../../config/database');
  let parts: typeof import('../sessionPartitions');
  let store: typeof import('../sessionStore');
  let storage: typeof import('../../storage');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-parts-'));

  const migrate = () => require('../../../db/migrate').runMigrations() as Promise<void>;
  const count = async (where = 'TRUE') => (await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM netflow_sessions WHERE ${where}`))[0]!.n;
  const names = async () => (await parts.sessionPartitions()).map((p) => p.name);
  const dayName = (ms: number) => `netflow_sessions_${new Date(ms).toISOString().slice(0, 10).replace(/-/g, '')}`;
  const partOf = async (id: number) => (await db.query<{ t: string }>(`SELECT tableoid::regclass::text AS t FROM netflow_sessions WHERE id = $1`, [id]))[0]?.t;
  const fill = (from: number, to: number, rows: number) => db.query(
    `INSERT INTO netflow_sessions (protocol, client_addr, client_port, server_addr, server_port, started_at, ended_at, end_reason)
     SELECT 6, '192.0.2.' || g % 250, g % 60000, '198.51.100.' || g % 250, 443, t, t, 'fin'
       FROM generate_series(1, $3::int) g, LATERAL (SELECT $1::timestamptz + ($2::timestamptz - $1::timestamptz) * g / ($3::int + 1)) x(t)`,
    [new Date(from).toISOString(), new Date(to).toISOString(), rows]);
  const retention = (days: number) => db.query(`UPDATE app_settings SET value = $1 WHERE key = 'retention_sessions_days'`, [String(days)]);
  /** Back to a 1.2 install: the one plain table. */
  const plain = async () => { await db.query('DROP TABLE netflow_sessions CASCADE'); await db.query(ddl); };

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_parts';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    // Days are UTC days, whatever the server's own time zone.
    await admin.query(`ALTER DATABASE ${name} SET timezone = 'Pacific/Auckland'`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-parts-key-0123456789abcdef0123456789';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../../utils/secrets').initSecrets();
    db = require('../../../config/database');
    parts = require('../sessionPartitions');
    store = require('../sessionStore');
    storage = require('../../storage');
    await migrate();
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(async () => { await retention(3); });

  it('a new install has it by day, and a second start changes nothing', async () => {
    const first = await names();
    expect(first).toEqual(expect.arrayContaining([dayName(today - DAY), dayName(today), dayName(today + 7 * DAY), parts.STRAY]));
    expect(first).not.toContain(parts.OLD);
    await migrate();
    expect(await names()).toEqual(first);
  });

  it('changes a 1.2 table over with its rows in place, in use, and drops it once its days are past', async () => {
    await plain();
    const device = (await db.query<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('r', '192.0.2.1', 'a', 'x') RETURNING id`))[0]!.id;
    await fill(today - 3 * DAY, Date.now() - 1000, 50_000);
    // Written by a router whose clock was years ahead.
    await db.query(`INSERT INTO netflow_sessions (protocol, client_addr, client_port, server_addr, server_port, started_at, ended_at, end_reason) VALUES (6, '192.0.2.9', 1, '198.51.100.1', 443, '2037-01-01', '2037-01-01', 'fin')`);
    await db.query(`UPDATE netflow_sessions SET device_id = $1 WHERE id % 2 = 0`, [device]);
    const [id] = await store.writeSessions([item({})]);
    const file = (await db.query<{ f: string }>(`SELECT pg_relation_filenode('netflow_sessions') AS f`))[0]!.f;

    // A start leaves a table with rows alone; upkeep changes it over.
    await migrate();
    expect(await names()).toEqual([]);
    expect(await parts.sessionTablesToPrune()).toEqual(['netflow_sessions']);
    await parts.maintainSessions();

    expect(await names()).toEqual(expect.arrayContaining([parts.OLD, parts.STRAY, dayName(today + 2 * DAY)]));
    expect(await count()).toBe(50_002);
    expect(await count(`ended_at > NOW() + INTERVAL '1 day'`)).toBe(0);
    // The same files: nothing was copied, no index built.
    expect((await db.query<{ f: string }>(`SELECT pg_relation_filenode('${parts.OLD}') AS f`))[0]!.f).toBe(file);
    const idx = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM pg_index WHERE indrelid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = 'netflow_sessions'::regclass) AND indisvalid GROUP BY indrelid`);
    expect(new Set(idx.map((r) => r.n))).toEqual(new Set([5]));
    // Ids carry on, and a connection recorded before still gets its next piece.
    const [next] = await store.writeSessions([item({})]);
    expect(next).toBeGreaterThan(id!);
    expect(await store.writeSessions([item({ rowId: id, rowEnd: Date.now() - DAY })])).toEqual([id]);
    await migrate();
    expect(await count()).toBe(50_003);

    // Deleting a device still deletes its sessions.
    await db.query(`DELETE FROM devices WHERE id = $1`, [device]);
    expect(await count('device_id IS NOT NULL')).toBe(0);
    expect(await count()).toBeGreaterThan(20_000);

    // The old table goes when the last day it can hold is past the retention.
    const s = await storage.storageInfo();
    expect(s.sessions).toEqual({ byDay: true, waiting: null, oldUntil: new Date(today + 5 * DAY).toISOString() });
    const clock = jest.spyOn(Date, 'now').mockReturnValue(today + 5 * DAY - 1);
    try {
      await parts.maintainSessions();
      expect(await names()).toContain(parts.OLD);
      clock.mockReturnValue(today + 5 * DAY + 1);
      await parts.maintainSessions();
      expect(await names()).not.toContain(parts.OLD);
      expect(await count()).toBe(0);
    } finally { clock.mockRestore(); }
  });

  it('starts over after a change-over that was cut off, and refuses no session meanwhile', async () => {
    await plain();
    await fill(today - DAY, today, 10);
    const check = () => db.query(`SELECT 1 FROM pg_constraint WHERE conname = 'netflow_sessions_old_check'`);
    const add = (before: string) => db.query(`ALTER TABLE netflow_sessions ADD CONSTRAINT netflow_sessions_old_check CHECK (ended_at < '${before}') NOT VALID`);
    // Days later, its date is past: the next start takes it off.
    await add('2020-01-01');
    await expect(store.writeSessions([item({})])).rejects.toThrow(/netflow_sessions_old_check/);
    await migrate();
    expect(await check()).toEqual([]);
    expect(await store.writeSessions([item({})])).toEqual([expect.any(Number)]);
    // Or upkeep does, with a new date.
    await add('2020-01-01');
    await parts.maintainSessions();
    expect(await names()).toContain(parts.OLD);
    expect(await check()).toEqual([]);
    expect(await count()).toBe(11);
  });

  it('is changed over by one process when two are up at once, with no check left on it', async () => {
    await plain();
    await fill(today - DAY, Date.now() - 1000, 20_000);
    // A second server process, as in a rolling update: its own modules and connections.
    let other!: typeof import('../sessionPartitions');
    let otherDb!: typeof import('../../../config/database');
    jest.isolateModules(() => { other = require('../sessionPartitions'); otherDb = require('../../../config/database'); });
    try {
      await Promise.all([parts.maintainSessions(), other.maintainSessions()]);
      await parts.maintainSessions();
      expect(await names()).toEqual(expect.arrayContaining([parts.OLD, parts.STRAY]));
      expect(await count()).toBe(20_000);
      const checks = await db.query(`SELECT 1 FROM pg_constraint WHERE contype = 'c' AND conrelid::regclass::text LIKE 'netflow_sessions%'`);
      expect(checks).toEqual([]);
    } finally { await otherDb.pool.end(); }
  });

  it('changes a plain table over when it is cleared, or changes nothing while it is busy', async () => {
    await plain();
    await fill(today - DAY, Date.now(), 1000);
    // As a busy table, a search or a backup would: nothing can be changed while it's held.
    const other = new Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    await other.query('BEGIN');
    await other.query('SELECT 1 FROM netflow_sessions LIMIT 1');
    await expect(storage.clearTable('sessions')).rejects.toMatchObject({ code: '55P03' });
    expect(await count()).toBe(1000);
    await other.query('ROLLBACK');
    await other.end();
    expect(await storage.clearTable('sessions')).toBeGreaterThan(100_000);
    expect(await names()).toContain(dayName(today));
    expect(await names()).not.toContain(parts.OLD);
    expect(await store.writeSessions([item({})])).toEqual([expect.any(Number)]);
  });

  it('keeps one row for a connection that goes past midnight, and looks only at the days it can be in', async () => {
    const [id] = await store.writeSessions([item({ start: today - 60_000, end: today - 1 })]);
    expect(await partOf(id!)).toBe(dayName(today - DAY));
    expect(await store.writeSessions([item({ rowId: id, rowEnd: today - 1, start: today, end: today + 1, bytesOut: 5 })])).toEqual([id]);
    expect(await partOf(id!)).toBe(dayName(today));
    expect(await db.query(`SELECT bytes_out FROM netflow_sessions WHERE id = $1`, [id])).toEqual([{ bytes_out: '105' }]);
    const plan = (await db.query<Record<string, string>>(
      `EXPLAIN SELECT * FROM netflow_sessions s WHERE s.ended_at >= $1 ORDER BY s.ended_at DESC, s.id DESC LIMIT 100`, [new Date(today).toISOString()])).map((r) => r['QUERY PLAN']).join('\n');
    expect(plan).toContain(dayName(today));
    expect(plan).not.toContain(dayName(today - DAY));
  });

  it('loses nothing when a day has no partition, and sorts it out at the next upkeep', async () => {
    await db.query(`DROP TABLE ${dayName(today)}`);
    const ids = await store.writeSessions([item({ start: today, end: today + 5 }), item({ start: 0, end: 1000 })]);
    expect(await Promise.all(ids.map((i) => partOf(i!)))).toEqual([parts.STRAY, parts.STRAY]);
    await parts.maintainSessions();
    expect(await Promise.all(ids.map((i) => partOf(i!)))).toEqual([dayName(today), parts.STRAY]);
    // What no day is for is deleted by row.
    expect(await parts.sessionTablesToPrune()).toEqual([parts.STRAY]);
  });

  it('gives disk space back when fewer days are kept, and the Storage card counts every day', async () => {
    await storage.clearTable('sessions');
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      await parts.lockSessions(c);
      await parts.renewEmptySessions(c, today - 3 * DAY);
      await c.query('COMMIT');
    } finally { c.release(); }
    for (let d = 0; d < 4; d++) await fill(today - d * DAY, today - d * DAY + DAY / 4, 20_000);
    const info = async () => (await storage.storageInfo()).tables.filter((t) => t.table.startsWith('netflow_sessions'));
    const before = await info();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ table: 'netflow_sessions', name: 'Session log', clear: 'sessions' });
    await parts.maintainSessions();
    expect(await count()).toBe(80_000);
    await retention(1);
    await parts.maintainSessions();
    // Yesterday ended less than a day ago.
    expect(await count()).toBe(40_000);
    const after = await info();
    expect(after[0].bytes).toBeLessThan(before[0].bytes * 0.6);
  });

  it("restores a 1.2 backup and its own into days, and doesn't list the partitions as tables", async () => {
    const engine = require('../../platformBackup/engine') as typeof import('../../platformBackup/engine');
    const format = require('../../platformBackup/format') as typeof import('../../platformBackup/format');
    const compare = require('../../platformBackup/compare') as typeof import('../../platformBackup/compare');
    const save = async (name: string) => {
      const file = path.join(dir, name);
      await format.writeBackup(file, PASS, { appVersion: '1.2.1', contents: 'config+database' }, engine.exportRecords('config+database', '1.2.1'));
      return file;
    };
    const perDay = () => db.query<{ t: string; n: number }>(`SELECT tableoid::regclass::text AS t, COUNT(*)::int AS n FROM netflow_sessions GROUP BY 1 ORDER BY 1`);

    await plain();
    for (let d = 0; d < 3; d++) await fill(today - d * DAY, today - d * DAY + 1000, 100);
    // Past its retention: kept by the restore, deleted at the next prune.
    await fill(today - 40 * DAY, today - 40 * DAY + 1000, 5);
    const old = await save('old.mtmbackup');

    const expected = [0, 1, 2].map((d) => ({ t: dayName(today - d * DAY), n: 100 })).reverse().concat({ t: parts.STRAY, n: 5 });
    // Into the same plain table, and then into one kept by day already.
    for (let i = 0; i < 2; i++) {
      const r = await engine.restoreFromFile(old, PASS, 'full', '1.3.0-beta.1');
      expect(r.skippedTables).toEqual([]);
      expect(await perDay()).toEqual(expected);
      expect((await compare.compareWithFile(old, PASS)).history).toEqual([]);
    }
    const [next] = await store.writeSessions([item({})]);
    expect(next).toBeGreaterThan(305);

    const own = await save('own.mtmbackup');
    await storage.clearTable('sessions');
    const r = await engine.restoreFromFile(own, PASS, 'full', '1.3.0-beta.1');
    expect(r.skippedTables).toEqual([]);
    expect(await count()).toBe(306);
  });
});
