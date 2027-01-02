/**
 * Firewall Logs against a real Postgres: sorting the grouped view by each
 * column, and searching by the names the page shows (Discussion #85).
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

import fc from 'fast-check';
import { addressSql, naturalSql, GROUP_SORTS } from '../../utils/firewallGroupSort';
import { fuzz } from '../../test/fuzz';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('Firewall Logs search and sort', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-fwsearch-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;

  // Each line by name: its device, how many of it, how long ago (minutes), and the line.
  const lines: Record<string, [string, number, number, string]> = {
    web: ['edge2', 3, 1, 'MTM-FW-DROP mtm#b2b2 forward: in:ether10 out:ether1, proto TCP (SYN), 192.0.2.100:40000->198.51.100.9:443, len 60'],
    dns: ['edge2', 1, 2, 'allow mtm#a1a1 input: in:ether2 out:(unknown 0), proto UDP, 192.0.2.20:5000->192.0.2.1:53, len 60'],
    dnsReply: ['edge2', 1, 3, 'allow output: in:(unknown 0) out:ether2, proto UDP, 192.0.2.1:53->192.0.2.20:50999, len 60'],
    ping6: ['edge10', 2, 4, 'forward: in:ether2 out:ether1, proto ICMPv6 (type 128, code 0), 2001:db8::9->2001:db8::20, len 60'],
    ping6b: ['edge10', 1, 5, 'forward: in:ether2 out:ether1, proto ICMPv6 (type 128, code 0), 2001:db8::10->2001:db8::20, len 60'],
    web6: ['edge10', 1, 6, 'reject it forward: in:ether2 out:ether1, proto TCP (SYN), [2001:db8::10]:40000->[2001:db8::21]:8291, len 60'],
    cams: ['edge10', 1, 7, 'forward: in:ether2 out:ether1, proto TCP (SYN), 192.0.2.9:40000->198.51.100.9:5050, len 60'],
    other: ['branch', 5, 8, 'fwd forward: in:ether1 out:ether2, proto TCP (SYN), 192.0.2.20:40000->198.51.100.10:80, len 60'],
  };
  const nameOf = new Map(Object.entries(lines).map(([k, l]) => [l[3], k]));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_fwsearch';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-fwsearch-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use('/api/events', require('../events').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    for (const [n, site] of [['edge2', id.A], ['edge10', id.A], ['branch', id.B]] as const) {
      id[n] = await one(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
        VALUES ($1, '192.0.2.250', 'u', 'x', 'router', $2, 'online') RETURNING id`, [n, site]);
    }
    await db.query(`INSERT INTO firewall_zone_configs (device_id, config, desired, enabled, interface_zones) VALUES ($1, '{}', '{}', TRUE, $2)`,
      [id.edge2, JSON.stringify({ ether10: 'Office', ether1: 'WAN' })]);
    for (const [device, n, ago, message] of Object.values(lines)) {
      await db.query(`INSERT INTO events (device_id, event_time, severity, topic, message)
        SELECT $1, NOW() - $3 * INTERVAL '1 minute' - g * INTERVAL '1 second', 'info', 'firewall,info', $4 FROM generate_series(0, $2::int - 1) g`, [id[device], n, ago, message]);
    }
    const client = (device: string, mac: string, ip: string, host: string, ago = 0) => db.query(
      `INSERT INTO clients (device_id, mac_address, hostname, ip_address, last_seen) VALUES ($1, $2, $3, $4, NOW() - $5 * INTERVAL '1 day')`, [id[device], mac, host, ip, ago]);
    await client('edge2', '02:00:00:00:00:01', '192.0.2.100', 'NVR-Cellar');
    // The same address at another site is something else, and so is whoever had it before.
    await client('branch', '02:00:00:00:00:02', '192.0.2.20', 'nvr-branch');
    await client('edge2', '02:00:00:00:00:03', '192.0.2.20', 'old_nvr', 9);
    await client('edge2', '02:00:00:00:00:04', '192.0.2.20', 'laptop');
    await client('edge10', '02:00:00:00:00:05', '2001:db8::10', 'six');
    const answer = (site: number, ip: string, name: string, count = 1) => db.query(
      `INSERT INTO dns_answers (site_id, client_ip, ip, name, first_seen, last_seen, count) VALUES ($1, '192.0.2.5', $2, $3, NOW(), NOW(), $4)`, [site, ip, name, count]);
    await answer(id.A, '198.51.100.9', 'media.example.com', 9);
    await answer(id.A, '198.51.100.9', 'cdn.example.net');
    await answer(id.A, '192.0.2.100', 'media-store.example.com');
    await db.query(`UPDATE app_settings SET value = $1 WHERE key = 'firewall_log_services'`, [JSON.stringify([{ port: 5000, to: 5100, protocol: 'tcp', name: 'Cameras' }])]);
    await db.query(`INSERT INTO app_settings (key, value) VALUES ('firewall_log_services', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify([{ port: 5000, to: 5100, protocol: 'tcp', name: 'Cameras' }])]);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => { currentUser = { userId: 2, username: 'admin', role: 'admin' }; });

  const get = async (q: Record<string, string>) => {
    const res = await request(app).get('/api/events/firewall').query(q);
    expect([res.status, q]).toEqual([200, q]);
    return ((res.body.groups ?? res.body.events) as { rawMessage: string }[]).map((e) => nameOf.get(e.rawMessage)!);
  };

  describe('sort', () => {
    const sort = (by: string, dir = 'asc') => get({ view: 'grouped', sort: by, dir });
    it('is newest first until a column is picked', async () => {
      expect(await get({ view: 'grouped' })).toEqual(['web', 'dns', 'dnsReply', 'ping6', 'ping6b', 'web6', 'cams', 'other']);
    });
    it('sorts addresses in number order, IPv4 before IPv6, with or without a port', async () => {
      expect(await sort('source')).toEqual(['dnsReply', 'cams', 'dns', 'other', 'web', 'ping6', 'ping6b', 'web6']);
      expect(await sort('source', 'desc')).toEqual(['ping6b', 'web6', 'ping6', 'web', 'dns', 'other', 'cams', 'dnsReply']);
      // The port next: 443 before 5050 on the same address.
      expect(await sort('destination')).toEqual(['dns', 'dnsReply', 'web', 'cams', 'other', 'ping6', 'ping6b', 'web6']);
    });
    it('sorts by count, action, device and protocol', async () => {
      expect((await sort('count', 'desc')).slice(0, 3)).toEqual(['other', 'web', 'ping6']);
      expect(await sort('action')).toEqual(['dns', 'dnsReply', 'web', 'web6', 'ping6', 'ping6b', 'cams', 'other']);
      // edge2 before edge10.
      expect(await sort('device')).toEqual(['other', 'web', 'dns', 'dnsReply', 'ping6', 'ping6b', 'web6', 'cams']);
      expect((await sort('protocol')).slice(0, 2)).toEqual(['ping6', 'ping6b']);
    });
    it('sorts by application and zone as shown, with none last either way', async () => {
      // Cameras, DNS, HTTP, HTTPS, WINBOX; a ping and a reply's client port have none.
      expect(await sort('application')).toEqual(['cams', 'dns', 'other', 'web', 'web6', 'dnsReply', 'ping6', 'ping6b']);
      expect(await sort('application', 'desc')).toEqual(['web6', 'web', 'other', 'dns', 'cams', 'dnsReply', 'ping6', 'ping6b']);
      // ether1, ether2 (edge2's is in no zone), Office, Router.
      expect(await sort('from')).toEqual(['other', 'dns', 'ping6', 'ping6b', 'web6', 'cams', 'web', 'dnsReply']);
      expect((await sort('to', 'desc')).slice(0, 2)).toEqual(['web', 'dns']);
    });
    it('sorts by the rule cell: the chain, or the tag alone where zones stand in for the chain', async () => {
      const r = await sort('rule');
      expect(r.slice(-3)).toEqual(['dnsReply', 'dns', 'web']);
    });
    it('sorts over every match, not the page', async () => {
      expect(await get({ view: 'grouped', sort: 'first', dir: 'asc', limit: '2' })).toEqual(['other', 'cams']);
      expect(await get({ view: 'grouped', sort: 'first', dir: 'asc', limit: '2', offset: '2' })).toEqual(['web6', 'ping6b']);
    });
    it('takes every column both ways, and refuses anything else', async () => {
      for (const by of GROUP_SORTS) for (const dir of ['asc', 'desc']) expect((await sort(by, dir)).length).toBe(8);
      for (const q of [{ view: 'grouped', sort: 'message' }, { view: 'grouped', sort: 'n; DROP TABLE events' }, { view: 'grouped', sort: 'count', dir: 'up' }, { view: 'grouped', dir: 'asc' }, { sort: 'count' }]) {
        expect([(await request(app).get('/api/events/firewall').query(q)).status, q]).toEqual([400, q]);
      }
    });
    it('reads any address Postgres would, and never fails on one it would not', async () => {
      const group = fc.integer({ min: 0, max: 0xffff }).map((n) => n.toString(16));
      const v6 = fc.tuple(fc.array(group, { maxLength: 7 }), fc.array(group, { maxLength: 7 })).filter(([a, b]) => a.length + b.length < 8).map(([a, b]) => `${a.join(':')}::${b.join(':')}`);
      const good = fc.oneof(v6, fc.ipV4(), fc.array(group, { minLength: 8, maxLength: 8 }).map((g) => g.join(':')));
      const junk = fc.stringMatching(/^[0-9a-f:.[\]]{0,40}$/);
      await fc.assert(fc.asyncProperty(fc.array(good, { minLength: 1, maxLength: 20 }), fc.array(junk, { maxLength: 20 }), async (a, b) => {
        const rows = await db.query<{ ok: boolean }>(`SELECT ${addressSql('x')} = x::inet AS ok FROM unnest($1::text[]) x`, [a]);
        expect(rows.every((r) => r.ok)).toBe(true);
        await db.query(`SELECT ${addressSql('x')} FROM unnest($1::text[]) x`, [b]);
      }), fuzz({ numRuns: 60 }));
    });
    it('puts ether2 before ether10', async () => {
      const r = await db.query<{ x: string }>(`SELECT x FROM unnest(ARRAY['ether10', 'Ether2', 'ether1', NULL, 'bridge', 'ether2-a']) x ORDER BY ${naturalSql('x')} NULLS LAST`);
      expect(r.map((x) => x.x)).toEqual(['bridge', 'ether1', 'Ether2', 'ether2-a', 'ether10', null]);
    });
  });

  it('groups IPv6 lines without ports by their addresses', async () => {
    const res = await request(app).get('/api/events/firewall').query({ view: 'grouped', protocol: 'icmpv6' });
    expect(res.body.groups.map((g: { srcIp: string; count: number }) => [g.srcIp, g.count])).toEqual([['2001:db8::9', 2], ['2001:db8::10', 1]]);
  });

  describe('search', () => {
    const grouped = (search: string, more = {}) => get({ view: 'grouped', search, ...more });
    const raw = async (search: string, more = {}) => [...new Set(await get({ search, ...more }))];

    it('finds applications, built in and saved', async () => {
      expect(await grouped('winbox')).toEqual(['web6']);
      expect(await grouped('camera')).toEqual(['cams']);
      expect(await grouped('dns')).toEqual(['dns']);
      // Raw names a reply by its source port; grouped doesn't keep that.
      expect(await raw('dns')).toEqual(['dns', 'dnsReply']);
    });
    it('finds zones on a device that has them', async () => {
      expect(await grouped('office')).toEqual(['web']);
      expect(await grouped('router')).toEqual(['dns', 'dnsReply']);
      expect(await grouped('router', { deviceId: String(id.edge10) })).toEqual([]);
    });
    it("finds a client by the name shown, at its own site, only with names on", async () => {
      expect(await grouped('nvr')).toEqual([]);
      expect(await grouped('nvr', { names: '1' })).toEqual(['web', 'other']);
      expect(await raw('nvr', { names: '1' })).toEqual(['web', 'other']);
      expect(await grouped('laptop', { names: '1' })).toEqual(['dns', 'dnsReply']);
      expect(await grouped('six', { names: '1' })).toEqual(['ping6b', 'web6']);
      currentUser = { userId: 3, username: 'v', role: 'viewer', siteRoles: { [id.A]: 'viewer' } };
      expect(await grouped('nvr', { names: '1' })).toEqual(['web']);
    });
    it('finds a name a lookup answered with, when that is the one shown', async () => {
      expect(await grouped('media', { names: '1' })).toEqual(['web', 'cams']);
      expect(await grouped('cdn.example', { names: '1' })).toEqual([]);
      // Its hostname shows, not what DNS calls it.
      expect(await grouped('media-store', { names: '1' })).toEqual([]);
    });
    it('still finds what is in the line, and takes % and quotes in a name as they are', async () => {
      expect(await grouped('192.0.2.100')).toEqual(['web']);
      expect(await grouped("o'nvr", { names: '1' })).toEqual([]);
      expect(await grouped('ld_nvr', { names: '1' })).toEqual([]);
    });
  });
});
