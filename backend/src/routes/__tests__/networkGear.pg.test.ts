/**
 * SNMP and UniFi switches, access points and gateways aren't clients (#729),
 * against a real Postgres. Runs when PG_E2E_URL names a test database;
 * skipped otherwise.
 *
 * A switch running SwOS is heard over MNDP but doesn't say it's a switch.
 */
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return { ...actual, requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 1, username: 'admin', role: 'admin' }; next(); } };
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

const mac = (n: number) => `02:00:00:00:${String(n).padStart(2, '0')}:01`;
const [SWOS, FIREWALL, NAS, LAPTOP, HELD, UAP, PC, OLD] = [1, 2, 3, 4, 5, 6, 7, 8].map(mac);
/** What a switch's own port sends from: its MAC plus the port's number, or one it reports. */
const [SWOS_PORT, SWOS_PAST, REPORTED] = ['02:00:00:00:01:06', '02:00:00:00:01:08', '02:00:00:00:aa:01'].map((m) => m.toUpperCase());

suite('network gear that isn’t a client (#729)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-gear-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const macs = async (q = '') => ((await request(app).get(`/api/clients?limit=50${q}`)).body.clients as { mac_address: string }[]).map((c) => c.mac_address).sort();

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_gear';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-gear-key-0123456789abcdef012345';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api/clients', require('../clients').default);
    app.use('/api/topology', require('../topology').default);
    app.use('/api/ipam', require('../ipam').default);

    id.site = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.other = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, ip: string, type: string, site: number) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, status, site_id)
       VALUES ($1, $2, 'u', 'x', $3, 'online', $4) RETURNING id`, [n, ip, type, site]);
    id.router = await device('router', '192.0.2.1', 'router', id.site);
    id.sw = await device('sw', '192.0.2.2', 'switch', id.site);
    id.far = await device('far', '198.51.100.1', 'router', id.other);
    const client = (dev: number, m: string, ip: string, seen: string) => db.query(
      `INSERT INTO clients (device_id, mac_address, ip_address, ip_seen_at, interface_name, client_type, active, last_seen)
       VALUES ($1, $2, $3, NOW() - $4::interval, 'ether2', 'wired', TRUE, NOW())`, [dev, m, ip, seen]);
    const bare = (dev: number, m: string) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, client_type, active, last_seen) VALUES ($1, $2, 'ether1', 'wired', TRUE, NOW())`, [dev, m]);
    const snmp = (address: string, role: string, enabled = true) => one(
      `INSERT INTO client_ip_sources (site_id, name, address, version, role, enabled) VALUES ($1, $2, $3, 'v2c', $4, $5) RETURNING id`,
      [id.site, `${role} ${address}`, address, role, enabled]);

    // A SwOS switch: heard over MNDP, which says nothing of what it is. Its client row has lost its address.
    await snmp('192.0.2.10', 'switch');
    await db.query(`INSERT INTO topology_links (from_device_id, from_interface, neighbor_identity, neighbor_address, neighbor_mac, link_type)
                    VALUES ($1, 'ether2', 'swos', '192.0.2.10', $2, 'mndp')`, [id.router, SWOS]);
    await client(id.router, SWOS, '192.0.2.10', '1 minute');
    // Its SFP port, number 5 above its own MAC, heard sending spanning tree; and one past its six ports.
    const swos = await one(`SELECT id FROM client_ip_sources WHERE address = '192.0.2.10'`);
    const ports = Array.from({ length: 6 }, (_, i) => ({ name: `Port${i + 1}`, ...(i === 0 ? { mac: REPORTED } : {}) }));
    await db.query(`INSERT INTO gateway_status (source_id, status) VALUES ($1, $2)`, [swos, JSON.stringify({ interfaces: ports })]);
    await bare(id.sw, SWOS_PORT); await bare(id.sw, REPORTED); await bare(id.sw, SWOS_PAST);
    // A firewall no one hears, listed at another of its own addresses.
    id.fw = await snmp('192.0.2.20', 'gateway');
    await db.query(`INSERT INTO gateway_networks (source_id, cidr, gateway) VALUES ($1, '203.0.113.0/24', '203.0.113.1')`, [id.fw]);
    await client(id.router, FIREWALL, '203.0.113.1', '1 minute');
    await client(id.sw, FIREWALL, '192.0.2.20', '5 days');
    // A NAS read over SNMP is still a client.
    await snmp('192.0.2.30', 'other');
    await client(id.router, NAS, '192.0.2.30', '1 minute');
    // The laptop had the access point's address last week, and a switch still says so.
    await snmp('192.0.2.40', 'ap');
    await client(id.sw, LAPTOP, '192.0.2.40', '7 days');
    await client(id.router, LAPTOP, '192.0.2.41', '1 minute');
    // Another site's client at the same address as this site's switch.
    await client(id.far, HELD, '192.0.2.10', '1 minute');
    // A UniFi access point.
    const con = await one(`INSERT INTO unifi_consoles (site_id, name, url, unifi_site_id, key_encrypted) VALUES ($1, 'c', 'https://192.0.2.9', 's', 'x') RETURNING id`, [id.site]);
    await db.query(`INSERT INTO unifi_devices (console_id, unifi_id, name, role, state, online, ip, mac) VALUES ($1, 'u1', 'UAP', 'ap', 'ONLINE', TRUE, '192.0.2.50', $2)`, [con, UAP.toLowerCase()]);
    await client(id.router, UAP, '192.0.2.50', '1 minute');
    await client(id.router, PC, '192.0.2.60', '1 minute');
    // A switch whose SNMP entry is turned off: nothing says what it is.
    await snmp('192.0.2.70', 'switch', false);
    await client(id.router, OLD, '192.0.2.70', '1 minute');
    await db.query(`UPDATE devices SET ip_addresses_jsonb = '[{"address":"192.0.2.1/24","interface":"bridge"}]' WHERE id = $1`, [id.router]);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('is left out of the Clients list, and counted as hidden', async () => {
    expect(await macs()).toEqual([SWOS_PAST, NAS, LAPTOP, HELD, PC, OLD].sort());
    expect(await macs('&infra=show')).toEqual([SWOS, SWOS_PORT, SWOS_PAST, REPORTED, FIREWALL, NAS, LAPTOP, HELD, UAP, PC, OLD].sort());
  });

  it('is left out of the map’s clients', async () => {
    const map = (await request(app).get('/api/topology?clients=1')).body;
    expect((map.clients as { mac: string }[]).map((c) => c.mac.toUpperCase()).sort()).toEqual([SWOS_PAST, NAS, LAPTOP, HELD, PC, OLD].sort());
  });

  it('keeps a client whose MAC is just above a switch’s but has had an address', async () => {
    await db.query(`UPDATE clients SET ip_address = '192.0.2.61' WHERE mac_address = $1`, [SWOS_PORT]);
    expect(await macs()).toContain(SWOS_PORT);
    await db.query(`UPDATE clients SET ip_address = NULL WHERE mac_address = $1`, [SWOS_PORT]);
    expect(await macs()).not.toContain(SWOS_PORT);
  });

  it('is found by its client row alone when nothing hears it', async () => {
    await db.query(`DELETE FROM topology_links`);
    expect(await macs()).not.toContain(SWOS);
  });

  it('keeps its address in use in IPAM, as a device', async () => {
    const { subnets, problems } = (await request(app).get('/api/ipam/subnets')).body;
    const net = subnets.find((s: { cidr: string }) => s.cidr === '192.0.2.0/24');
    // The router and the switch, the SwOS switch and the UniFi access point; the NAS, the laptop, the PC and the old switch.
    expect(net.counts).toMatchObject({ devices: 4, clients: 4, used: 8 });
    expect(problems).toEqual([]);
    const page = (await request(app).get(`/api/ipam/subnet?cidr=192.0.2.0/24&site=${id.site}`)).body;
    const at = (ip: string) => page.addresses.find((a: { ip: string }) => a.ip === ip);
    expect(at('192.0.2.10')).toMatchObject({ kind: ['device'], macs: [SWOS] });
    expect(at('192.0.2.30')).toMatchObject({ kind: ['client'] });
  });

  it('still says when a client takes its address', async () => {
    await db.query(`UPDATE clients SET ip_address = '192.0.2.50' WHERE mac_address = $1`, [PC]);
    const { problems } = (await request(app).get('/api/ipam/subnets')).body;
    expect(problems.map((p: { text: string }) => p.text)).toEqual(['192.0.2.50 is in use by 2 devices right now']);
  });
});
