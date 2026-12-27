/**
 * An SNMP switch between managed devices (#729): the map draws the cables
 * spanning tree proves, and a client's path names it as what it is, against a
 * real Postgres. Runs when PG_E2E_URL names a test database.
 */
const currentUser: Record<string, unknown> = { userId: 1, username: 'admin', role: 'admin' };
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

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

const ROOT = '0x4000.02:58:B4:92:73:FC';
const SW_MAC = '02:25:3C:1C:3D:CD';

suite('an SNMP switch between managed devices', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-snmpsw-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  type Link = { id: number; from_device_id: number; from_interface: string; external_id?: string; link_type: string; neighbor_identity: string; root_end?: string };
  const map = async () => (await request(app).get('/api/topology')).body;
  const toSwitch = (m: { links: Link[] }) => m.links.filter((l) => l.external_id === `ext-snmp${id.sw}`);

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_snmp_switch';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-snmp-switch-key-0123456789abcdef01234';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api/topology', require('../topology').default);
    app.use('/api/clients', require('../clients').default);

    id.site = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    const device = async (n: string, ip: string, type = 'router') => { id[n] = await one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ($1, $2, 'u', 'x', $4, $3, 'online') RETURNING id`, [n, ip, id.site, type]); };
    await device('router', '192.0.2.1');
    await device('hex', '192.0.2.2', 'switch');
    await device('cap', '192.0.2.3', 'wireless_ap');
    const bridge = (dev: string, o: { id: string; root?: boolean; port: string; cost: number; des?: string; desCost?: number }) => db.query(
      `INSERT INTO device_bridges (device_id, bridge_name, bridge_id, root_bridge, root_bridge_id, root_port, root_path_cost, protocol_mode, designated_bridge_id, designated_cost)
       VALUES ($1, 'bridge', $2, $3, $4, $5, $6, 'rstp', $7, $8)`,
      [id[dev], o.id, !!o.root, ROOT, o.port, o.cost, o.des ?? null, o.desCost ?? null]);
    await bridge('router', { id: ROOT, root: true, port: 'none', cost: 0 });
    for (const [d, n] of [['hex', 2], ['cap', 3]] as const) {
      await bridge(d, { id: `0x8000.02:00:00:00:00:0${n}`, port: 'ether1', cost: 40000, des: `0x5000.${SW_MAC}`, desCost: 20000 });
    }
    await db.query(`INSERT INTO interfaces (device_id, name, type, link_rate) VALUES ($1, 'ether2', 'ether', '1Gbps')`, [id.router]);
    // The router hears the switch and both devices behind it on one port; neither of those hears it.
    const heard = (identity: string, address: string, mac: string, to: number | null) => db.query(
      `INSERT INTO topology_links (from_device_id, from_interface, neighbor_identity, neighbor_address, neighbor_mac, neighbor_platform, link_type, to_device_id)
       VALUES ($1, 'ether2', $2, $3, $4, 'MikroTik', 'mndp', $5)`, [id.router, identity, address, mac, to]);
    await heard('poe-sw', '192.0.2.115', SW_MAC, null);
    await heard('hex', '192.0.2.2', '02:00:00:00:00:02', id.hex);
    await heard('cap', '192.0.2.3', '02:00:00:00:00:03', id.cap);
    id.sw = await one(
      `INSERT INTO client_ip_sources (site_id, name, address, version, role) VALUES ($1, 'PoE switch', '192.0.2.115', 'v2c', 'switch') RETURNING id`, [id.site]);
    await db.query(`INSERT INTO clients (device_id, mac_address, hostname, interface_name, client_type, active, last_seen)
                    VALUES ($1, '02:00:00:00:01:01', 'camera', 'ether4', 'wired', TRUE, NOW())`, [id.hex]);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('the map joins it to the devices on both sides', async () => {
    const m = await map();
    expect(toSwitch(m).map((l: Link) => [l.from_device_id, l.from_interface, l.root_end, l.link_type]).sort())
      .toEqual([[id.router, 'ether2', 'to', 'stp'], [id.hex, 'ether1', 'from', 'stp'], [id.cap, 'ether1', 'from', 'stp']].sort());
    const up = m.upstreams.find((u: { deviceId: number }) => u.deviceId === id.hex);
    expect(up).toMatchObject({ upstreamName: 'PoE switch', viaLinkId: toSwitch(m).find((l: Link) => l.from_device_id === id.hex)!.id });
  });

  it('joins a second SNMP switch behind it, unless that link is drawn by hand', async () => {
    const MAC2 = '02:98:3E:20:E0:17';
    const second = await one(
      `INSERT INTO client_ip_sources (site_id, name, address, version, role) VALUES ($1, 'Kitchen', '192.0.2.116', 'v2c', 'switch') RETURNING id`, [id.site]);
    await db.query(`INSERT INTO topology_links (from_device_id, from_interface, neighbor_identity, neighbor_address, neighbor_mac, neighbor_platform, link_type)
                    VALUES ($1, 'ether2', 'kitchen', '192.0.2.116', $2, 'MikroTik', 'mndp')`, [id.router, MAC2]);
    await db.query(`UPDATE device_bridges SET designated_bridge_id = $2, designated_cost = 40000, root_path_cost = 60000 WHERE device_id = $1`, [id.cap, `0x6000.${MAC2}`]);
    try {
      expect((await map()).switchTrunks).toEqual([{ source: `ext-snmp${id.sw}`, target: `ext-snmp${second}` }]);
      await db.query(`INSERT INTO topology_hand_links (site_id, a_external, b_external) VALUES ($1, $2, $3)`, [id.site, `ext-snmp${second}`, `ext-snmp${id.sw}`]);
      expect((await map()).switchTrunks).toEqual([]);
    } finally {
      await db.query(`DELETE FROM topology_hand_links`);
      await db.query(`DELETE FROM topology_links WHERE neighbor_mac = $1`, [MAC2]);
      await db.query(`DELETE FROM client_ip_sources WHERE id = $1`, [second]);
      await db.query(`UPDATE device_bridges SET designated_bridge_id = $2, designated_cost = 20000, root_path_cost = 40000 WHERE device_id = $1`, [id.cap, `0x5000.${SW_MAC}`]);
    }
  });

  it('gives every link an id of its own, beside OSPF and tunnel links', async () => {
    await db.query(`INSERT INTO routing_peers (device_id, protocol, peer_key, remote_address, remote_id, local_interface, state, up)
                    VALUES ($1, 'ospf', 'p1', '192.0.2.3', '192.0.2.3', 'vlan1', 'Full', TRUE), ($1, 'ospf', 'p2', '192.0.2.77', '192.0.2.77', 'vlan2', 'Full', TRUE)`, [id.hex]);
    await db.query(`INSERT INTO device_tunnels (device_id, kind, tunnel_key, name, remote_address, status, state) VALUES ($1, 'gre', 'gre1', 'gre1', '192.0.2.3', 'up', 'up')`, [id.router]);
    try {
      const links = (await map()).links as Link[];
      expect(new Set(links.map((l) => l.link_type))).toEqual(new Set(['stp', 'ospf', 'tunnel']));
      expect(new Set(links.map((l) => l.id)).size).toBe(links.length);
    } finally {
      await db.query(`DELETE FROM routing_peers`);
      await db.query(`DELETE FROM device_tunnels`);
    }
  });

  it('doesn’t double a cable drawn by hand', async () => {
    await db.query(`INSERT INTO topology_hand_links (site_id, a_external, b_device_id) VALUES ($1, $2, $3)`,
      [id.site, `ext-snmp${id.sw}`, id.hex]);
    try {
      expect(toSwitch(await map()).map((l: Link) => l.from_device_id).sort()).toEqual([id.router, id.cap].sort());
    } finally {
      await db.query(`DELETE FROM topology_hand_links`);
    }
  });

  it('a client’s path names it, though the device below never heard it', async () => {
    const res = await request(app).get('/api/clients/02:00:00:00:01:01');
    expect(res.status).toBe(200);
    expect(res.body.path).toHaveLength(1);
    expect(res.body.path[0]).toMatchObject({
      kind: 'snmp', name: 'PoE switch', ip: '192.0.2.115', role: 'switch', ref: id.sw, ok: true, from_port: 'ether1', how: 'stp', device_id: null,
    });
  });

  it('a failed last read shows on that step', async () => {
    await db.query(`UPDATE client_ip_sources SET last_error = 'timeout' WHERE id = $1`, [id.sw]);
    const res = await request(app).get('/api/clients/02:00:00:00:01:01');
    expect(res.body.path[0]).toMatchObject({ kind: 'snmp', ok: false });
  });

  it('a switch that isn’t read over SNMP stays unmanaged, with the name another device heard', async () => {
    await db.query(`DELETE FROM client_ip_sources WHERE id = $1`, [id.sw]);
    const hop = (await request(app).get('/api/clients/02:00:00:00:01:01')).body.path[0];
    expect(hop).toMatchObject({ name: 'poe-sw', ip: '192.0.2.115', managed: false });
    expect(hop.kind).toBeUndefined();
  });

  it('a UniFi switch is named from its console', async () => {
    const con = await one(`INSERT INTO unifi_consoles (site_id, name, url, unifi_site_id, key_encrypted) VALUES ($1, 'c', 'https://192.0.2.9', 's', 'x') RETURNING id`, [id.site]);
    const dev = await one(`INSERT INTO unifi_devices (console_id, unifi_id, name, role, state, online, ip) VALUES ($1, 'u1', 'USW', 'switch', 'ONLINE', TRUE, '192.0.2.115') RETURNING id`, [con]);
    const hop = (await request(app).get('/api/clients/02:00:00:00:01:01')).body.path[0];
    expect(hop).toMatchObject({ kind: 'unifi', name: 'USW', role: 'switch', ref: dev, ok: true });
  });
});
