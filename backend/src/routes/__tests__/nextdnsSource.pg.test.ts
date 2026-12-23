/**
 * A NextDNS source (#710) through its routes against a real Postgres: saved,
 * read from a stand-in for api.nextdns.io built from its documentation, and
 * shown on the traffic pages, with the lookups no client could be tied to.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 1, username: 'admin', role: 'admin' }; next(); },
  settingsReadAdminWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../../utils/reverseNames', () => ({ reverseNames: async () => new Map() }));
jest.mock('../../services/netflow/NetflowCollector', () => ({ netflowCollector: { getStats: () => ({}) } }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import http from 'http';
import https from 'https';
import type { AddressInfo } from 'net';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('NextDNS source (#710)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  let stub: http.Server;
  let siteId: number;
  let log: Record<string, unknown>[] = [];
  const LAPTOP = 'aa:bb:cc:00:00:01';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-nextdns-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_nextdns';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-nextdns-key-0123456789abcdef0123456789';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/dns-sources', require('../dnsSources').default);
    app.use('/api/traffic', require('../trafficAnalytics').default);

    siteId = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ('Home') RETURNING id`))[0].id;
    const router = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, ip_addresses_jsonb, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ('gw', '192.168.88.1', '[{"address":"192.168.88.1/24"},{"address":"203.0.113.5/24"}]', 'u', 'x', 'router', $1, 'offline') RETURNING id`, [siteId]))[0].id;
    await db.query(`INSERT INTO clients (device_id, mac_address, hostname, ip_address, active, last_seen) VALUES ($1, $2, 'laptop', '192.168.88.20', TRUE, NOW())`, [router, LAPTOP]);

    stub = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
      if (req.headers['x-api-key'] !== 'the-key') return send(403, { errors: [{ code: 'authRequired' }] });
      if (u.pathname === '/profiles/abc123/settings/logs') return send(200, { data: { enabled: true, drop: { ip: false, domain: false }, retention: 86400, location: 'eu' } });
      if (u.pathname !== '/profiles/abc123/logs') return send(404, { errors: [{ code: 'notFound' }] });
      const from = Date.parse(u.searchParams.get('from')!);
      const to = Date.parse(u.searchParams.get('to')!);
      const rows = log.filter((e) => { const t = Date.parse(String(e.timestamp)); return t >= from && t < to; });
      const start = Number(u.searchParams.get('cursor') ?? 0);
      const next = start + 2;   // two to a page, so the pages are followed
      send(200, { data: rows.slice(start, next), meta: { pagination: { cursor: next < rows.length ? String(next) : null } } });
    });
    await new Promise<void>((r) => { stub.listen(0, '127.0.0.1', () => r()); });
    jest.spyOn(https, 'request').mockImplementation(((u: URL, opts: https.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      expect(u.host).toBe('api.nextdns.io');
      return http.request({ host: '127.0.0.1', port: (stub.address() as AddressInfo).port, path: u.pathname + u.search, headers: opts.headers }, cb);
    }) as never);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (stub) await new Promise((r) => { stub.close(r); });
    await db?.pool?.end?.();
  });

  const at = (secondsAgo: number, over: Record<string, unknown>) => ({
    timestamp: new Date(Date.now() - secondsAgo * 1000).toISOString(), domain: 'www.example.com', status: 'default', clientIp: '203.0.113.5', type: 'A', ...over,
  });

  it('is saved, tested, read and shown', async () => {
    const laptop = { id: 'A1', name: 'Laptop', localIp: '192.168.88.20' };
    log = [
      at(200, { device: laptop }),
      at(190, { device: laptop, domain: 'ads.example.com', status: 'blocked' }),
      at(180, {}),                                                 // the router's own forwarding
      at(170, { device: laptop, clientIp: '198.51.100.9' }),       // the laptop, elsewhere
      at(160, { domain: 'ads.example.com', status: 'blocked' }),
    ];
    const body = { name: 'NextDNS', kind: 'nextdns', site_id: siteId, username: 'abc123', password: 'the-key' };
    expect((await request(app).post('/api/dns-sources/test').send({ ...body, password: 'wrong' })).body.error).toBe('NextDNS refused the API key');
    expect((await request(app).post('/api/dns-sources/test').send(body)).body).toEqual({ ok: true, entries: 2, notes: [] });

    const { id } = (await request(app).post('/api/dns-sources').send(body)).body as { id: number };
    expect((await request(app).post(`/api/dns-sources/${id}/poll`)).body).toEqual({ ok: true, counted: 5 });
    // Read again: nothing twice.
    expect((await request(app).post(`/api/dns-sources/${id}/poll`)).body).toEqual({ ok: true, counted: 0 });

    const list = await request(app).get('/api/dns-sources');
    expect(list.body[0]).toMatchObject({ kind: 'nextdns', url: 'https://api.nextdns.io', username: 'abc123', has_password: true, tls_verify: true,
      queries_counted: '5', queries_unmatched: '3', last_error: null, last_note: null });
    expect(list.text).not.toContain('the-key');
    const saved = await db.query<{ password: string }>(`SELECT password FROM dns_sources`);
    expect(saved[0].password).toMatch(/^enc:/);

    const names = (await request(app).get('/api/traffic/dns?range=24h')).body;
    expect(names).toMatchObject({ configured: true, allowed: 3, blocked: 2, unmatched: 3 });
    expect(names.names).toEqual([
      { name: 'www.example.com', allowed: 3, blocked: 0, clients: 1 }, { name: 'ads.example.com', allowed: 0, blocked: 2, clients: 1 }]);
    const one = (await request(app).get(`/api/traffic/dns?range=24h&mac=${LAPTOP}`)).body;
    expect(one).toMatchObject({ allowed: 1, blocked: 1, unmatched: 3 });
    const clients = (await request(app).get('/api/traffic/dns/clients?range=24h')).body;
    expect(clients.unmatched).toBe(3);
    expect(clients.clients).toHaveLength(1);
    expect(clients.clients[0]).toMatchObject({ mac: LAPTOP, allowed: 1, blocked: 1 });

    // Another profile starts its log afresh; the key stays.
    expect((await request(app).put(`/api/dns-sources/${id}`).send({ ...body, password: undefined, username: 'other1' })).status).toBe(200);
    const failed = await request(app).post(`/api/dns-sources/${id}/poll`);
    expect(failed.status).toBe(400);
    const after = (await request(app).get('/api/dns-sources')).body[0];
    expect(after).toMatchObject({ cursor_at: null, last_error: 'NextDNS has no such profile for this API key' });
  });
});
