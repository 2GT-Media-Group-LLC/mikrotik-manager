/**
 * Ping monitoring (#708) against a real Postgres: its API and who may use it,
 * and whole rounds of the monitor with made-up pings: outage and recovery,
 * upstream trouble, maintenance, a client's changing address, and history.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one).
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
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
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('ping monitoring', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  let monitor: import('../../services/PingMonitor').PingMonitor;
  let dispatched: { type: string; message: string; ctx: { siteId?: number | null; deviceName?: string } }[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-monitors-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const MAC = '02:00:00:00:00:01';

  /** Addresses that answer; everything else is silent. */
  const answers = new Set<string>();
  let pinged: string[] = [];
  // Starts two hours back, so that every round is in the past.
  let clock = Date.now() - 2 * 3_600_000;
  /** Rounds a minute apart, with the site's devices polled in between unless told not to. */
  const rounds = async (n: number, polled = true) => {
    for (let i = 0; i < n; i++) {
      clock += 60_000;
      if (polled) await db.query(`UPDATE devices SET last_seen = $1 WHERE status = 'online'`, [new Date(clock)]);
      await monitor.round(new Date(clock));
    }
  };
  const stateOf = async (where: string) => (await db.query<{ state: string; reason: string | null; address: string | null; alert_state: string | null }>(
    `SELECT s.* FROM monitor_state s JOIN monitor_targets t ON t.id = s.target_id WHERE ${where}`))[0];

  const admin = () => ({ userId: 1, username: 'admin', role: 'admin' });
  const operatorInA = () => ({ userId: 2, username: 'op', role: 'operator', siteRoles: { [id.A]: 'operator' } });
  const viewerInA = () => ({ userId: 3, username: 'view', role: 'viewer', siteRoles: { [id.A]: 'viewer' } });

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_monitors';
    const pg = new Client({ connectionString: PG });
    await pg.connect();
    await pg.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await pg.query(`CREATE DATABASE ${name}`);
    await pg.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-monitors-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    // Twice, as every restart does.
    await require('../../db/migrate').runMigrations();
    await require('../../db/migrate').runMigrations();

    const { alertService } = require('../../services/AlertService');
    jest.spyOn(alertService, 'dispatch').mockImplementation(async (type: unknown, message: unknown, ctx: unknown) => {
      dispatched.push({ type: type as string, message: message as string, ctx: ctx as never });
    });
    const { PingMonitor } = require('../../services/PingMonitor');
    monitor = new PingMonitor({
      ping: async (a: string) => { pinged.push(a); return answers.has(a) ? { result: 'ok', latencyMs: 5 } : { result: 'fail' }; },
      pingFromRouter: async (_id: number, list: string[]) => new Map(list.map((a) => [a, answers.has(`router ${a}`) ? { result: 'ok', latencyMs: 2 } : { result: 'fail' }])),
      lookup: async () => ['192.0.2.60'],
      poke: () => {},
      skipGrace: true,
    });

    app = express();
    app.use(express.json());
    app.use('/api/monitors', require('../monitors').default);
    app.use('/api/topology', require('../topology').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number, ip: string, type: string) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status, last_seen, ip_addresses_jsonb)
       VALUES ($1, $2, 'u', 'x', $4, $3, 'online', NOW(), $5::jsonb) RETURNING id`, [n, ip, site, type, JSON.stringify([{ address: `${ip}/24`, interface: 'bridge' }])]);
    id.router = await device('router-A', id.A, '192.168.10.1', 'router');
    id.sw = await device('switch-A', id.A, '192.168.10.2', 'switch');
    id.devB = await device('router-B', id.B, '192.168.20.1', 'router');
    await db.query(`UPDATE devices SET upstream_device_id = $1 WHERE id = $2`, [id.router, id.sw]);
    const node = (n: string, site: number, address: string | null) => one(
      `INSERT INTO topology_nodes (site_id, name, kind, address) VALUES ($1, $2, 'nas', $3) RETURNING id`, [site, n, address]);
    id.nas = await node('NAS', id.A, '192.168.10.50');
    id.camera = await node('Camera', id.A, '192.168.20.50');
    id.nodeB = await node('Server in B', id.B, '192.168.20.60');
    await db.query(`INSERT INTO topology_hand_links (site_id, a_device_id, b_node_id) VALUES ($1, $2, $3)`, [id.A, id.sw, id.nas]);
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, client_type, active, last_seen, ip_seen_at)
       VALUES ($1, $2, 'laptop', '192.168.10.70', 'ether3', 'wired', TRUE, NOW(), NOW())`, [id.sw, MAC]);
  });

  afterAll(async () => {
    await db?.pool?.end?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { currentUser = admin(); dispatched = []; pinged = []; });

  it('is off until someone turns it on', async () => {
    const res = await request(app).get(`/api/monitors/node/${id.nas}`);
    expect(res.status).toBe(200);
    expect(res.body.monitor).toBeNull();
    await rounds(1);
    expect(pinged).toEqual([]);
  });

  it('lets an operator of the site change it, a viewer only look, and nobody else either', async () => {
    const put = (body: object, node = id.nas) => request(app).put(`/api/monitors/node/${node}`).send(body);
    currentUser = viewerInA();
    expect((await put({ enabled: true })).status).toBe(403);
    expect((await request(app).get(`/api/monitors/node/${id.nas}`)).status).toBe(200);
    expect((await request(app).get(`/api/monitors/node/${id.nodeB}`)).status).toBe(404);
    currentUser = operatorInA();
    expect((await put({ enabled: true }, id.nodeB)).status).toBe(404);
    expect((await put({ enabled: true, interval_sec: 5 })).status).toBe(400);
    const ok = await put({ enabled: true, interval_sec: 60, fail_threshold: 2 });
    expect(ok.status).toBe(200);
    expect(ok.body.monitor).toMatchObject({ enabled: true, interval_sec: 60, fail_threshold: 2, state: 'unknown', reason: null, last_checked_at: null, site_id: id.A });
  });

  it('a site-scoped account can\'t have another site\'s addresses pinged, now or by an edit later', async () => {
    currentUser = operatorInA();
    const res = await request(app).put(`/api/monitors/node/${id.camera}`).send({ enabled: true, address: '192.168.10.9' });
    expect(res.status).toBe(400);
    const edit = await request(app).put(`/api/topology/nodes/${id.nas}`).send({ address: '192.168.20.1' });
    expect(edit.status).toBe(400);
    expect((await request(app).put(`/api/topology/nodes/${id.nas}`).send({ address: '192.168.10.51' })).status).toBe(200);
    expect((await request(app).put(`/api/topology/nodes/${id.nas}`).send({ address: '192.168.10.50' })).status).toBe(200);
    currentUser = admin();
    expect((await request(app).put(`/api/monitors/node/${id.camera}`).send({ enabled: true })).status).toBe(200);
    expect((await request(app).put(`/api/monitors/node/${id.camera}`).send({ enabled: false })).status).toBe(200);
  });

  it('shows online, on the map too', async () => {
    answers.add('192.168.10.50');
    await rounds(2);
    const res = await request(app).get(`/api/monitors/node/${id.nas}`);
    expect(res.body.monitor).toMatchObject({ state: 'online', latency_ms: 5, address: '192.168.10.50', uptime: { day: 100 } });
    expect(res.body.history.periods).toHaveLength(1);
    expect(res.body.history.samples.at(-1)).toMatchObject({ avg_ms: 5 });
    const map = await request(app).get('/api/topology');
    expect(map.body.nodes.find((n: { id: number }) => n.id === id.nas).monitor).toMatchObject({ state: 'online', latency_ms: 5 });
    expect(map.body.nodes.find((n: { id: number }) => n.id === id.camera).monitor).toBeNull();
  });

  it('alerts when it stops answering and when it\'s back, once each', async () => {
    answers.delete('192.168.10.50');
    await rounds(1);
    expect(await stateOf(`t.node_id = ${id.nas}`)).toMatchObject({ state: 'online' });
    await rounds(3);
    expect(await stateOf(`t.node_id = ${id.nas}`)).toMatchObject({ state: 'offline', alert_state: 'sent' });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ type: 'monitor_unreachable', ctx: { siteId: id.A, deviceName: 'NAS' } });
    expect(dispatched[0].message).toBe('NAS (192.168.10.50) is unreachable by ICMP: it hasn\'t answered ping for 1 min.');
    answers.add('192.168.10.50');
    await rounds(2);
    expect(dispatched.map((d) => d.type)).toEqual(['monitor_unreachable', 'monitor_recovered']);
    expect(dispatched[1].message).toContain('answers ping again, after 4 min');
  });

  it('says nothing while the switch it\'s linked to is down', async () => {
    await db.query(`UPDATE devices SET status = 'offline' WHERE id = $1`, [id.sw]);
    answers.delete('192.168.10.50');
    await rounds(4);
    expect(await stateOf(`t.node_id = ${id.nas}`)).toMatchObject({ state: 'unknown', reason: 'behind' });
    const res = await request(app).get(`/api/monitors/node/${id.nas}`);
    expect(res.body.monitor.behind).toEqual({ id: id.sw, name: 'switch-A' });
    expect(dispatched).toEqual([]);
    // The switch is back; the NAS isn't. Two misses of its own, then the alert.
    await db.query(`UPDATE devices SET status = 'online' WHERE id = $1`, [id.sw]);
    await rounds(1);
    expect(dispatched).toEqual([]);
    await rounds(1);
    expect(dispatched.map((d) => d.type)).toEqual(['monitor_unreachable']);
    answers.add('192.168.10.50');
    await rounds(1);
  });

  it('says nothing when nothing answers MikroMan at all', async () => {
    await db.query(`UPDATE devices SET poll_failures = 1, last_poll_failure_at = NOW()`);
    answers.delete('192.168.10.50');
    await rounds(4, false);
    expect(await stateOf(`t.node_id = ${id.nas}`)).toMatchObject({ state: 'unknown', reason: 'own_network' });
    expect(dispatched).toEqual([]);
    await db.query(`UPDATE devices SET poll_failures = 0`);
    answers.add('192.168.10.50');
    await rounds(1);
    expect(dispatched).toEqual([]);
  });

  it('waits for the switch to be polled before blaming the node, but not for ever', async () => {
    answers.delete('192.168.10.50');
    await db.query(`UPDATE devices SET last_seen = $1 WHERE id = $2`, [new Date(clock + 600_000), id.devB]);
    await rounds(3, false);
    expect(dispatched).toEqual([]);
    await rounds(4, false);
    expect(dispatched.map((d) => d.type)).toEqual(['monitor_unreachable']);
    answers.add('192.168.10.50');
    await rounds(1);
  });

  it('keeps quiet in the site\'s maintenance window, and alerts after it', async () => {
    const w = await one(`INSERT INTO maintenance_windows (name, site_id, start_at, end_at, active) VALUES ('work', $1, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 hour', TRUE) RETURNING id`, [id.A]);
    answers.delete('192.168.10.50');
    await rounds(3);
    expect(await stateOf(`t.node_id = ${id.nas}`)).toMatchObject({ state: 'offline', alert_state: 'deferred' });
    expect(dispatched).toEqual([]);
    await db.query(`DELETE FROM maintenance_windows WHERE id = $1`, [w]);
    await rounds(1);
    expect(dispatched.map((d) => d.type)).toEqual(['monitor_unreachable']);
    answers.add('192.168.10.50');
    await rounds(1);
  });

  it('follows a client to its new address, and never pings one someone else has', async () => {
    const mac = MAC.toUpperCase();
    currentUser = operatorInA();
    expect((await request(app).put('/api/monitors/client/02:00:00:00:00:99').send({ enabled: true })).status).toBe(404);
    const on = await request(app).put(`/api/monitors/client/${mac}`).send({ enabled: true, fail_threshold: 1 });
    expect(on.body.monitor).toMatchObject({ client_mac: MAC, name: 'laptop', site_id: id.A });
    answers.add('192.168.10.70');
    await rounds(1);
    expect(await stateOf(`t.client_mac = '${MAC}'`)).toMatchObject({ state: 'online', address: '192.168.10.70' });
    // A new lease.
    answers.add('192.168.10.71');
    await db.query(`UPDATE clients SET ip_address = '192.168.10.71' WHERE mac_address = $1`, [MAC]);
    pinged = [];
    await rounds(1);
    expect(pinged).toContain('192.168.10.71');
    expect(pinged).not.toContain('192.168.10.70');
    // It leaves, and another client gets the address.
    await db.query(`UPDATE clients SET active = FALSE, ip_seen_at = NOW() - INTERVAL '2 hours' WHERE mac_address = $1`, [MAC]);
    await db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, client_type, active, last_seen, ip_seen_at)
       VALUES ($1, '02:00:00:00:00:02', 'phone', '192.168.10.71', 'wired', TRUE, NOW(), NOW())`, [id.router]);
    pinged = [];
    await rounds(1);
    expect(pinged).not.toContain('192.168.10.71');
    expect(await stateOf(`t.client_mac = '${MAC}'`)).toMatchObject({ state: 'unknown', reason: 'address_moved' });
    const res = await request(app).get(`/api/monitors/client/${mac}`);
    expect(res.body.monitor.address).toBeNull();
    expect(dispatched).toEqual([]);
  });

  it('a client behind a switch that is down isn\'t blamed', async () => {
    await db.query(`DELETE FROM clients WHERE mac_address = '02:00:00:00:00:02'`);
    await db.query(`UPDATE clients SET active = TRUE, ip_seen_at = NOW() WHERE mac_address = $1`, [MAC]);
    await rounds(1);
    await db.query(`UPDATE devices SET status = 'offline' WHERE id = $1`, [id.router]);
    answers.delete('192.168.10.71');
    await rounds(2);
    expect(await stateOf(`t.client_mac = '${MAC}'`)).toMatchObject({ state: 'unknown', reason: 'behind' });
    expect(dispatched).toEqual([]);
    await db.query(`UPDATE devices SET status = 'online' WHERE id = $1`, [id.router]);
    answers.add('192.168.10.71');
    await rounds(1);
  });

  it('keeps a monitored client the client list would otherwise drop', async () => {
    const { MONITORED_CLIENT } = require('../../utils/monitorTargets');
    const gone = await db.query<{ mac_address: string }>(`SELECT mac_address FROM clients WHERE NOT EXISTS (${MONITORED_CLIENT})`);
    expect(gone.map((g) => g.mac_address)).not.toContain(MAC);
  });

  it('asks the router when MikroMan can\'t hear it', async () => {
    await request(app).put(`/api/monitors/node/${id.nodeB}`).send({ enabled: true });
    answers.add('router 192.168.20.60');
    await rounds(1);
    const s = await db.query(`SELECT s.via, s.via_device_id, s.state FROM monitor_state s JOIN monitor_targets t ON t.id = s.target_id WHERE t.node_id = $1`, [id.nodeB]);
    expect(s[0]).toEqual({ via: 'router', via_device_id: id.devB, state: 'online' });
  });

  it('lists what is in view, and names nothing of other sites', async () => {
    const all = await request(app).get('/api/monitors');
    expect(all.body.monitors.map((m: { name: string }) => m.name).sort()).toEqual(['NAS', 'Server in B', 'laptop']);
    expect(all.body.limits.max_targets).toBe(200);
    currentUser = viewerInA();
    const mine = await request(app).get('/api/monitors');
    expect(mine.body.monitors.map((m: { name: string }) => m.name).sort()).toEqual(['NAS', 'laptop']);
    expect(JSON.stringify(mine.body)).not.toContain('in B');
  });

  it('works out uptime from the periods, leaving Unknown out', async () => {
    const t = await one(`SELECT id FROM monitor_targets WHERE node_id = $1`, [id.nodeB]);
    await db.query(`DELETE FROM monitor_periods WHERE target_id = $1`, [t]);
    const p = (state: string, from: string, to: string | null) => db.query(
      `INSERT INTO monitor_periods (target_id, state, started_at, ended_at) VALUES ($1, $2, NOW() - $3::interval, NOW() - $4::interval)`, [t, state, from, to]);
    await p('online', '10 days', '5 days');
    await p('offline', '5 days', '4 days');
    await p('unknown', '4 days', '3 days');
    await p('online', '3 days', null);
    const res = await request(app).get(`/api/monitors/node/${id.nodeB}?range=7d`);
    expect(res.body.monitor.uptime.day).toBe(100);
    // 2 + 3 of 6 known days; 5 + 3 of 9.
    expect(res.body.monitor.uptime.week).toBeCloseTo(83.33, 1);
    expect(res.body.monitor.uptime.month).toBeCloseTo(88.89, 1);
    expect(res.body.history.periods).toHaveLength(4);
  });

  it('holds the limit, and turning one off keeps its settings and history', async () => {
    const fill = 200 - 3;
    await db.query(
      `INSERT INTO monitor_targets (client_mac, site_id) SELECT '02:00:00:00:01:' || lpad(to_hex(n), 2, '0'), $1 FROM generate_series(1, $2::int) n`, [id.A, fill]);
    expect((await request(app).put(`/api/monitors/node/${id.camera}`).send({ enabled: true })).status).toBe(409);
    await db.query(`DELETE FROM monitor_targets WHERE client_mac LIKE '02:00:00:00:01:%'`);
    await request(app).put(`/api/monitors/node/${id.nas}`).send({ enabled: false });
    const off = await request(app).get(`/api/monitors/node/${id.nas}`);
    expect(off.body.monitor).toMatchObject({ enabled: false, fail_threshold: 2, state: 'unknown' });
    expect(off.body.history.periods.length).toBeGreaterThan(5);
    expect(off.body.history.periods.every((x: { ended_at: string | null }) => x.ended_at)).toBe(true);
    pinged = [];
    await rounds(1);
    expect(pinged).not.toContain('192.168.10.50');
  });

  it('keeps one row per quarter of an hour, not per ping', async () => {
    const [n] = await db.query<{ rows: number; sent: number }>(`SELECT COUNT(*)::int AS rows, SUM(sent)::int AS sent FROM monitor_samples`);
    expect(n.sent).toBeGreaterThan(n.rows * 3);
  });

  it('goes with its node', async () => {
    await request(app).delete(`/api/topology/nodes/${id.nas}`);
    expect(await db.query(`SELECT 1 FROM monitor_targets WHERE node_id = $1`, [id.nas])).toEqual([]);
  });
});
