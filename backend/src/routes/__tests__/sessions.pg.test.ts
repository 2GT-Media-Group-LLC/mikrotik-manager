/**
 * Session log (#415 step 2) against a real Postgres: the writer's insert and
 * continuation update, filters, and site scoping of the list and the switch.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    // As the real middleware leaves a site-scoped account with no site chosen:
    // its sites as the scope, its highest role.
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        const roles = Object.values(user.siteRoles);
        user.role = roles.includes('admin') ? 'admin' : roles.includes('operator') ? 'operator' : 'viewer';
        req.siteId = Object.keys(user.siteRoles).map(Number);
      }
      req.user = user;
      next();
    },
  };
});
/** What the kept searches use of Redis (#751), and a way to take it down. */
const mockRedis = { down: false, keys: new Map<string, string>(), lists: new Map<string, string[]>() };
jest.mock('../../config/redis', () => {
  const up = <A extends unknown[], T>(f: (...a: A) => T) => async (...a: A) => { if (mockRedis.down) throw new Error('down'); return f(...a); };
  const list = (k: string) => mockRedis.lists.get(k) ?? [];
  const limiter = {
    get: up((k: string) => mockRedis.keys.get(k) ?? null),
    set: up((k: string, v: string) => { mockRedis.keys.set(k, v); return 'OK'; }),
    expire: up(() => 1),
    del: up((...k: string[]) => k.forEach((x) => mockRedis.keys.delete(x))),
    lrem: up((k: string, _n: number, v: string) => { mockRedis.lists.set(k, list(k).filter((x) => x !== v)); }),
    lpush: up((k: string, v: string) => { mockRedis.lists.set(k, [v, ...list(k)]); }),
    lrange: up((k: string, from: number, to: number) => list(k).slice(from, to === -1 ? undefined : to + 1)),
    ltrim: up((k: string, from: number, to: number) => { mockRedis.lists.set(k, list(k).slice(from, to + 1)); }),
  };
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => limiter, createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';
import type { SessionRecord } from '../../services/netflow/sessions';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

const T0 = Date.now() - 60 * 60_000;

function rec(over: Partial<SessionRecord>): SessionRecord {
  return {
    key: 'k', exporter: null, exporterLabel: null, protocol: 6,
    client: { addr: '192.168.1.10', port: 51000 }, server: { addr: '1.1.1.1', port: 443 },
    app: 'HTTPS', start: T0, end: T0 + 60_000,
    bytesOut: 100, bytesIn: 1_000, packetsOut: 2, packetsIn: 3,
    flagsOut: 0x12, flagsIn: 0x12, reason: 'aged-out', seenOut: true, seenIn: true,
    ...over,
  };
}

suite('session log (#415)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let store: typeof import('../../services/netflow/sessionStore');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-sessions-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const fleetAdmin = () => ({ userId: 2, username: 'admin', role: 'admin' });

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_sessions';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-sessions-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    store = require('../../services/netflow/sessionStore');

    app = express();
    app.use(express.json());
    app.use('/api/sessions', require('../sessions').default);
    app.use('/api/settings', require('../settings').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, 'u', 'x', 'router', $3, 'offline') RETURNING id`, [n, `192.0.2.${site}`, site]);
    id.devA = await device('in-A', id.A);
    id.devB = await device('in-B', id.B);

    const ids = await store.writeSessions([
      { rec: rec({ clientNat: { addr: '203.0.113.5', port: 61000 } }), deviceId: id.devA, clientMac: 'aa:bb:cc:00:00:01' },
      { rec: rec({ server: { addr: '8.8.8.8', port: 53 }, protocol: 17, app: 'DNS', reason: 'no-reply', bytesIn: 0, flagsOut: null, flagsIn: null }), deviceId: id.devB, clientMac: null },
      { rec: rec({ exporterLabel: '172.24.1.15', reason: 'fin' }), deviceId: null, clientMac: null },
      // A device that no longer exists is left out, not a failed batch.
      { rec: rec({}), deviceId: 999_999, clientMac: null },
    ]);
    id.sA = ids[0]!;
    id.sB = ids[1]!;
  });

  afterAll(async () => { await db?.pool?.end?.(); });
  beforeEach(() => { currentUser = fleetAdmin(); });

  it('stores new sessions, and adds a later piece to its row', async () => {
    const rows = await db.query<{ device_id: number | null; exporter: string | null }>(`SELECT device_id, exporter FROM netflow_sessions ORDER BY id`);
    expect(rows).toEqual([
      { device_id: id.devA, exporter: null },
      { device_id: id.devB, exporter: null },
      { device_id: null, exporter: '172.24.1.15' },
    ]);
    await store.writeSessions([{ rec: rec({ rowId: id.sA, start: T0 + 60_000, end: T0 + 120_000, bytesOut: 5, bytesIn: 50, flagsOut: 0x13, reason: 'fin' }), deviceId: id.devA, clientMac: null }]);
    const [row] = await db.query<{ bytes_out: string; bytes_in: string; end_reason: string; flags_out: number; ended_at: Date; started_at: Date }>(
      `SELECT bytes_out, bytes_in, end_reason, flags_out, started_at, ended_at FROM netflow_sessions WHERE id = $1`, [id.sA]);
    expect(row).toMatchObject({ bytes_out: '105', bytes_in: '1050', end_reason: 'fin', flags_out: 0x13 });
    expect(row.started_at.getTime()).toBe(T0);
    expect(row.ended_at.getTime()).toBe(T0 + 120_000);
  });

  it('lists newest first, and filters by address (NAT too), port, protocol and ending', async () => {
    const all = await request(app).get('/api/sessions');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    expect(all.body.sessions[0].bytes_out).toEqual(expect.any(Number));
    const nat = await request(app).get('/api/sessions').query({ address: '203.0.113.5' });
    expect(nat.body.sessions.map((s: { id: number }) => s.id)).toEqual([id.sA]);
    const dns = await request(app).get('/api/sessions').query({ port: '53', protocol: 'udp', reason: 'no-reply' });
    expect(dns.body.sessions.map((s: { id: number }) => s.id)).toEqual([id.sB]);
    for (const bad of [{ address: "1.1.1.1' OR 1=1" }, { port: '70000' }, { reason: 'gone' }, { protocol: 'nope' }, { limit: '9999' }]) {
      expect([(await request(app).get('/api/sessions').query(bad)).status, bad]).toEqual([400, bad]);
    }
  });

  it('filters to the sessions between two addresses, either way round (#649)', async () => {
    const ids = async (q: Record<string, string>) =>
      (await request(app).get('/api/sessions').query(q)).body.sessions.map((s: { id: number }) => s.id);
    expect(await ids({ address: '192.168.1.10', peer: '8.8.8.8' })).toEqual([id.sB]);
    expect(await ids({ address: '8.8.8.8', peer: '192.168.1.10' })).toEqual([id.sB]);
    // The client's address after NAT counts as its end too.
    expect(await ids({ address: '203.0.113.5', peer: '1.1.1.1' })).toEqual([id.sA]);
    expect(await ids({ address: '1.1.1.1', peer: '8.8.8.8' })).toEqual([]);
    expect((await request(app).get('/api/sessions').query({ peer: 'nas.lan' })).status).toBe(400);
  });

  it('filters by subnet, at either end and through NAT (#666)', async () => {
    const ids = async (q: Record<string, string>) =>
      (await request(app).get('/api/sessions').query(q)).body.sessions.map((s: { id: number }) => s.id);
    const all = await ids({});
    expect((await ids({ address: '192.168.1.0/24' })).sort()).toEqual([...all].sort());
    expect(await ids({ address: '203.0.113.99/24' })).toEqual([id.sA]);
    expect(await ids({ address: '192.168.0.0/16', peer: '8.8.8.0/24' })).toEqual([id.sB]);
    expect(await ids({ address: '10.0.0.0/8' })).toEqual([]);
    expect(await ids({ address: '2001:db8::/32' })).toEqual([]);
    expect((await request(app).get('/api/sessions').query({ address: '192.168.1.0/33' })).status).toBe(400);
  });

  it('names a server that is a known client, from its own site only', async () => {
    // The same address in both sites: each session gets its own site's name.
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, last_seen)
       VALUES ($1, 'aa:bb:cc:00:00:0a', 'nas-a', '1.1.1.1', NOW()), ($2, 'aa:bb:cc:00:00:0b', 'nas-b', '1.1.1.1', NOW())`,
      [id.devA, id.devB]);
    const res = await request(app).get('/api/sessions');
    const byId = new Map(res.body.sessions.map((s: { id: number }) => [s.id, s]));
    expect(byId.get(id.sA)).toMatchObject({ server_addr: '1.1.1.1', server_client_name: 'nas-a', server_client_mac: 'aa:bb:cc:00:00:0a' });
    expect(byId.get(id.sB)).toMatchObject({ server_addr: '8.8.8.8', server_client_name: null });
    // No router identified: no site to take a name from.
    const unknown = res.body.sessions.find((s: { device_id: number | null }) => s.device_id === null);
    expect(unknown).toMatchObject({ server_addr: '1.1.1.1', server_client_name: null });
  });

  describe('a search that takes too long (#684)', () => {
    // A lock on the table holds the search up for as long as the test likes.
    const locked = async (run: () => Promise<void>) => {
      const c = await db.pool.connect();
      try {
        await c.query('BEGIN'); await c.query('LOCK TABLE netflow_sessions IN ACCESS EXCLUSIVE MODE');
        await run();
      } finally { await c.query('ROLLBACK'); c.release(); }
    };
    const waiting = async () => (await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`))[0]!.n;
    const until = async (n: number) => { for (let i = 0; i < 100 && await waiting() !== n; i++) await new Promise((r) => { setTimeout(r, 50); }); return waiting(); };
    const setLimit = (v: unknown) => db.query(`UPDATE app_settings SET value = $1 WHERE key = 'sessions_search_timeout_sec'`, [JSON.stringify(v)]);
    afterEach(() => setLimit(25));

    it('is stopped after the time set, and says so', async () => {
      currentUser = fleetAdmin();
      await setLimit(10);
      await locked(async () => {
        const t = Date.now();
        const res = await request(app).get('/api/sessions');
        expect(res.status).toBe(503);
        expect(res.body.error).toMatch(/longer than 10 seconds/);
        expect(Date.now() - t).toBeGreaterThan(9_000);
        expect(Date.now() - t).toBeLessThan(15_000);
      });
      expect((await request(app).get('/api/sessions')).status).toBe(200);
    });

    it('leaves connections for everything else: an account runs three at a time', async () => {
      currentUser = fleetAdmin();
      let running: Promise<{ status: number }>[] = [];
      await locked(async () => {
        running = Array.from({ length: 3 }, () => request(app).get('/api/sessions').then((r) => r));
        expect(await until(3)).toBe(3);
        const res = await request(app).get('/api/sessions');
        expect([res.status, res.body.code]).toEqual([429, 'too_many_searches']);
        expect((await db.query('SELECT 1 AS ok'))).toEqual([{ ok: 1 }]);
      });
      expect((await Promise.all(running)).map((r) => r.status)).toEqual([200, 200, 200]);
      expect((await request(app).get('/api/sessions')).status).toBe(200);
    });

    it('is cancelled when the browser goes away, and leaves the pool usable', async () => {
      currentUser = fleetAdmin();
      const server = app.listen(0);
      try {
        await locked(async () => {
          const stop = new AbortController();
          const port = (server.address() as { port: number }).port;
          const call = fetch(`http://127.0.0.1:${port}/api/sessions`, { signal: stop.signal }).catch(() => 'aborted');
          expect(await until(1)).toBe(1);
          stop.abort();
          expect(await call).toBe('aborted');
          expect(await until(0)).toBe(0);
        });
        expect((await request(app).get('/api/sessions')).status).toBe(200);
        // No connection went back to the pool with the time limit still set.
        const limits = await Promise.all(Array.from({ length: 10 }, () => db.query<{ statement_timeout: string }>('SHOW statement_timeout')));
        expect(new Set(limits.map((r) => r[0]!.statement_timeout))).toEqual(new Set(['0']));
      } finally { server.close(); }
    });
  });

  it("names the client as its own site knows it, not another site's name for the same laptop", async () => {
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, last_seen)
       VALUES ($1, 'aa:bb:cc:00:00:01', 'laptop-a', '10.0.0.5', NOW() - INTERVAL '1 day'), ($2, 'aa:bb:cc:00:00:01', 'laptop-b', '10.1.0.5', NOW())`,
      [id.devA, id.devB]);
    const res = await request(app).get('/api/sessions');
    expect(res.body.sessions.find((x: { id: number }) => x.id === id.sA)).toMatchObject({ client_name: 'laptop-a' });
  });

  it("shows a site-scoped account only its sites' sessions", async () => {
    currentUser = { userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator' } };
    const res = await request(app).get('/api/sessions');
    expect(res.body.sessions.map((s: { device_id: number }) => s.device_id)).toEqual([id.devA]);
    expect(res.body.total).toBe(1);
  });

  it('lets a writer in the device site turn the session log on, nobody else', async () => {
    currentUser = { userId: 1, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator' } };
    expect((await request(app).put(`/api/sessions/devices/${id.devB}`).send({ enabled: true })).status).toBe(404);
    expect((await request(app).put(`/api/sessions/devices/${id.devA}`).send({ enabled: 'yes' })).status).toBe(400);
    expect((await request(app).put(`/api/sessions/devices/${id.devA}`).send({ enabled: true })).status).toBe(200);
    currentUser = { userId: 3, username: 'v', role: 'viewer', siteRoles: { [id.A]: 'viewer' } };
    expect((await request(app).put(`/api/sessions/devices/${id.devA}`).send({ enabled: false })).status).toBe(403);
    const flags = await db.query<{ id: number; netflow_sessions: boolean }>(`SELECT id, netflow_sessions FROM devices ORDER BY id`);
    expect(flags).toEqual([{ id: id.devA, netflow_sessions: true }, { id: id.devB, netflow_sessions: false }]);
  });

  describe('pages of a search, and the CSV export (#751)', () => {
    const row = (site: string, n: number, over = '') => `INSERT INTO netflow_sessions
      (device_id, protocol, client_addr, client_port, server_addr, server_port, started_at, ended_at, end_reason, app)
      SELECT ${id[site]}, 6, '198.51.100.7', 1000 + g, '203.0.113.80', 8443, NOW() - INTERVAL '2 hours', NOW() - g * INTERVAL '1 second', 'fin', ${over || 'NULL'}
        FROM generate_series(1, ${n}) g`;
    const list = (q: Record<string, string>) => request(app).get('/api/sessions').query({ port: '8443', ...q });
    const ports = (r: { body: { sessions: { client_port: number }[] } }) => r.body.sessions.map((s) => s.client_port - 1000);
    /** Searches of the table: what a page mustn't do again. */
    const searches = async (run: () => Promise<unknown>) => {
      const spy = jest.spyOn((require('pg') as typeof import('pg')).Client.prototype, 'query');
      try {
        await run();
        return spy.mock.calls.filter(([t]) => /SELECT s\.id FROM netflow_sessions/.test(String(t))).length;
      } finally { spy.mockRestore(); }
    };

    beforeAll(async () => { await db.query(row('devA', 250)); await db.query(row('devB', 3)); });
    beforeEach(() => { mockRedis.down = false; mockRedis.keys.clear(); mockRedis.lists.clear(); });
    afterAll(() => db.query(`DELETE FROM netflow_sessions WHERE server_port = 8443`));

    it('pages through the matches as they were found, without searching again', async () => {
      const first = await list({ deviceId: String(id.devA), limit: '100' });
      expect([first.body.total, first.body.totalCapped, first.body.search]).toEqual([250, false, expect.stringMatching(/^[0-9a-f]{32}$/)]);
      // A new session, and one of the old ones still going: the pages stay put.
      await db.query(`INSERT INTO netflow_sessions (device_id, protocol, client_addr, client_port, server_addr, server_port, started_at, ended_at, end_reason)
        VALUES ($1, 6, '198.51.100.7', 9999, '203.0.113.80', 8443, NOW(), NOW(), 'fin')`, [id.devA]);
      await db.query(`UPDATE netflow_sessions SET ended_at = NOW(), bytes_in = 77 WHERE server_port = 8443 AND client_port = 1150 AND device_id = $1`, [id.devA]);
      let second = first, third = first;
      const page = { deviceId: String(id.devA), limit: '100', search: first.body.search as string };
      expect(await searches(async () => { second = await list({ ...page, offset: '100' }); third = await list({ ...page, offset: '200' }); })).toBe(0);
      expect(ports(first)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
      expect(ports(second)).toEqual(Array.from({ length: 100 }, (_, i) => i + 101));
      expect(ports(third)).toEqual(Array.from({ length: 50 }, (_, i) => i + 201));
      expect(second.body.sessions[49].bytes_in).toBe(77);
      expect([second.body.total, second.body.search]).toEqual([250, first.body.search]);
      // Running it again finds the new one, under the same name.
      const again = await list({ ...page, rerun: '1' });
      expect([again.body.total, again.body.search, again.body.sessions.some((s: { client_port: number }) => s.client_port === 9999)]).toEqual([251, first.body.search, true]);
      await db.query(`DELETE FROM netflow_sessions WHERE client_port = 9999`);
      await db.query(`UPDATE netflow_sessions SET ended_at = (SELECT ended_at - INTERVAL '1 second' FROM netflow_sessions WHERE server_port = 8443 AND client_port = 1149)
        WHERE server_port = 8443 AND client_port = 1150`);
    });

    it("searches again for other filters, another site, or another account's search", async () => {
      const { search } = (await list({})).body;
      expect(await searches(() => list({ search, offset: '100' }))).toBe(0);
      expect(await searches(async () => {
        const r = await list({ search, reason: 'aged-out' });
        expect(r.body.total).toBe(0);
      })).toBe(1);
      const all = (await list({})).body.search;
      currentUser = { userId: 2, username: 'op', role: 'operator', siteRoles: { [id.B]: 'operator' } };
      const scoped = await list({ search: all });
      expect([scoped.body.total, new Set(scoped.body.sessions.map((s: { device_id: number }) => s.device_id))]).toEqual([3, new Set([id.devB])]);
      const fleet = (await (async () => { currentUser = fleetAdmin(); return list({}); })()).body.search;
      currentUser = { ...fleetAdmin(), userId: 3 };
      expect(await searches(() => list({ search: fleet }))).toBe(1);
      expect((await list({ search: 'x' })).status).toBe(400);
      expect((await list({ search: '../../etc' })).status).toBe(400);
    });

    it("leaves out a device that has moved to another site since the search", async () => {
      currentUser = { userId: 4, username: 'op', role: 'operator', siteRoles: { [id.B]: 'operator' } };
      const { search } = (await list({})).body;
      await db.query(`UPDATE devices SET site_id = $2 WHERE id = $1`, [id.devB, id.A]);
      try { expect((await list({ search })).body.sessions).toEqual([]); }
      finally { await db.query(`UPDATE devices SET site_id = $2 WHERE id = $1`, [id.devB, id.B]); }
    });

    it('works without Redis, one search a page', async () => {
      mockRedis.down = true;
      const first = await list({ deviceId: String(id.devA) });
      expect([first.status, first.body.total, first.body.search]).toEqual([200, 250, null]);
      const second = await list({ deviceId: String(id.devA), offset: '100' });
      expect([second.status, ports(second)[0]]).toEqual([200, 101]);
      expect((await request(app).get('/api/sessions/export').query({ port: '8443' })).status).toBe(200);
    });

    it('keeps the last ten searches of an account', async () => {
      for (let i = 0; i < 12; i++) await list({ limit: '1' });
      expect(mockRedis.keys.size).toBe(10);
    });

    it('counts and keeps 10,000, and still reads pages past them', async () => {
      await db.query(row('devB', 10_050).replaceAll('8443', '9443'));
      try {
        const first = await list({ port: '9443' });
        expect([first.body.total, first.body.totalCapped]).toEqual([10_000, true]);
        const q = { port: '9443', search: first.body.search as string };
        expect(ports(await list({ ...q, offset: '9900' })).at(-1)).toBe(10_000);
        expect(ports(await list({ ...q, offset: '10000' }))).toEqual(Array.from({ length: 50 }, (_, i) => 10_001 + i));
        const csv = await request(app).get('/api/sessions/export').query(q);
        expect(csv.text.trimEnd().split('\r\n')).toHaveLength(10_001);
      } finally { await db.query(`DELETE FROM netflow_sessions WHERE server_port = 9443`); }
    });

    it('exports every match in order, with text that a spreadsheet would run made safe', async () => {
      await db.query(`UPDATE netflow_sessions SET app = '=1+1,"x"' WHERE server_port = 8443 AND client_port = 1001 AND device_id = $1`, [id.devA]);
      const q = { port: '8443', deviceId: String(id.devA) };
      const { search } = (await list(q)).body;
      let res = {} as request.Response;
      expect(await searches(async () => { res = await request(app).get('/api/sessions/export').query({ ...q, search }); })).toBe(0);
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="sessions-[\d-]+\.csv"$/);
      const lines = res.text.trimEnd().split('\r\n');
      expect(lines).toHaveLength(251);
      expect(lines[0]).toContain('"ended_utc","started_utc","duration_seconds","device","client_address","client_port"');
      expect(lines[1]).toContain(`"'=1+1,""x"""`);
      expect(lines.slice(1).map((l) => Number(l.split('","')[5]) - 1000)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1));
      // The same rows as the page: a viewer of one site gets that site's.
      currentUser = { userId: 5, username: 'v', role: 'viewer', siteRoles: { [id.B]: 'viewer' } };
      const own = await request(app).get('/api/sessions/export').query({ port: '8443', search });
      expect(own.text.trimEnd().split('\r\n')).toHaveLength(4);
      expect((await request(app).get('/api/sessions/export').query({ port: 'x' })).status).toBe(400);
    });
  });

  // Last: it empties the table the tests above read (#771).
  describe('storage', () => {
    it('lists the biggest tables, and only offers to empty history', async () => {
      const r = await request(app).get('/api/settings/storage');
      expect(r.status).toBe(200);
      expect(r.body.databaseBytes).toBeGreaterThan(0);
      const clearable = r.body.tables.filter((t: { clear: string | null }) => t.clear).map((t: { table: string }) => t.table).sort();
      expect(clearable).toEqual(['client_destinations', 'netflow_sessions']);
      // The query it shows is one that runs, and gives what's listed.
      const shown = await db.query<{ table: string; bytes: string }>(r.body.sql);
      expect(shown.map((t) => t.table)).toEqual(expect.arrayContaining(r.body.tables.map((t: { table: string }) => t.table)));
    });

    it('shows the server health to whoever reads the settings, nobody else', async () => {
      const r = await request(app).get('/api/settings/health');
      expect([r.status, Array.isArray(r.body.samples)]).toEqual([200, true]);
      currentUser = { ...fleetAdmin(), role: 'operator' };
      expect((await request(app).get('/api/settings/health')).status).toBe(200);
      for (const user of [{ ...fleetAdmin(), role: 'viewer' }, { ...fleetAdmin(), siteRoles: { [id.A]: 'admin' } }]) {
        currentUser = user;
        expect((await request(app).get('/api/settings/health')).status).toBe(403);
      }
    });

    it('refuses other tables, and anyone but a fleet admin', async () => {
      for (const what of ['devices', 'netflow_sessions', 'constructor', undefined, ['sessions']]) {
        expect((await request(app).post('/api/settings/storage/clear').send({ what })).status).toBe(400);
      }
      for (const user of [{ ...fleetAdmin(), role: 'operator' }, { ...fleetAdmin(), role: 'viewer' }, { ...fleetAdmin(), siteRoles: { [id.A]: 'admin' } }]) {
        currentUser = user;
        expect((await request(app).post('/api/settings/storage/clear').send({ what: 'sessions' })).status).toBe(403);
      }
      const [{ n }] = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM netflow_sessions`);
      expect(n).toBeGreaterThan(0);
    });

    it('says the table is busy, and deletes nothing, when it cannot be locked', async () => {
      const other = new Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT 1 FROM netflow_sessions LIMIT 1');
        const r = await request(app).post('/api/settings/storage/clear').send({ what: 'sessions' });
        expect(r.status).toBe(503);
        const [{ n }] = (await other.query(`SELECT COUNT(*)::int AS n FROM netflow_sessions`)).rows;
        expect(n).toBeGreaterThan(0);
      } finally { await other.query('ROLLBACK'); await other.end(); }
    });

    it('empties the session log, gives the space back, and a connection still open gets a new row', async () => {
      await db.query(`INSERT INTO netflow_sessions (protocol, client_addr, client_port, server_addr, server_port, started_at, ended_at, end_reason)
        SELECT 6, '192.0.2.10', 1, '198.51.100.1', 443, NOW(), NOW(), 'fin' FROM generate_series(1, 20000)`);
      const r = await request(app).post('/api/settings/storage/clear').send({ what: 'sessions' });
      expect(r.status).toBe(200);
      expect(r.body.freed).toBeGreaterThan(1_000_000);
      const [{ bytes }] = await db.query<{ bytes: string }>(`SELECT pg_total_relation_size('netflow_sessions') AS bytes`);
      expect(Number(bytes)).toBeLessThan(100_000);

      const piece = { rec: rec({ rowId: id.sA, start: T0 + 120_000, end: T0 + 180_000 }), deviceId: id.devA, clientMac: null };
      const [newId] = await store.writeSessions([piece]);
      expect(newId).toBeGreaterThan(id.sA);
      const rows = await db.query<{ id: string }>(`SELECT id FROM netflow_sessions`);
      expect(rows.map((x) => Number(x.id))).toEqual([newId]);
      expect(await store.writeSessions([{ ...piece, rec: rec({ rowId: newId, end: T0 + 240_000 }) }])).toEqual([newId]);
      expect(await db.query(`SELECT 1 FROM netflow_sessions`)).toHaveLength(1);
    });
  });
});
