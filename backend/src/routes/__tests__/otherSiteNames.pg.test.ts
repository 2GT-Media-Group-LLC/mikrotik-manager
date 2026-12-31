/**
 * Pages that work out who a neighbor is keep to the sites the account can see,
 * against a real Postgres (GHSA-xgq8-379q-5c6m): a MAC, a CAPsMAN radio or a
 * spanning-tree root can belong to a device in another site, whose name isn't
 * this account's to read.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        user.role = actual.highestRole(Object.values(user.siteRoles));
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
// Influx answers every query with no rows.
jest.mock('../../config/influxdb', () => ({
  getQueryApi: () => ({
    queryRows: (_flux: string, h: { complete: () => void }) => h.complete(),
    collectRows: async () => [],
  }),
  getWriteApi: jest.fn(),
  bucket: 'test',
}));
// Config health reads the device: one bridge with spanning tree on.
jest.mock('../../services/changeGuard/pathModel', () => ({
  ...jest.requireActual('../../services/changeGuard/pathModel'),
  captureSnapshot: async () => ({
    addresses: [], interfaces: [], vlanInterfaces: [], bridges: [{ name: 'bridge', 'protocol-mode': 'rstp' }], bridgePorts: [],
    bridgeVlans: [], bonds: [], routes: [], arp: [], bridgeHosts: [], services: [], firewallFilter: [], mgmtConnections: [],
  }),
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('names from other sites stay there (GHSA-xgq8-379q-5c6m)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-xgq8-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const inA = () => { currentUser = { userId: 1, username: 'a', role: 'viewer', siteRoles: { [id.A]: 'viewer' } }; };
  const fleet = () => { currentUser = { userId: 2, username: 'f', role: 'viewer' }; };
  /** The same page for an account limited to A, which must not hold B's name, and for the whole fleet. */
  const both = async (url: string) => {
    inA();
    const a = await request(app).get(url);
    fleet();
    const all = await request(app).get(url);
    expect([a.status, all.status]).toEqual([200, 200]);
    expect(JSON.stringify(a.body)).not.toContain('secret-in-B');
    return { a: a.body, all: all.body };
  };
  const MAC_B = '02:00:00:00:00:0B';

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_xgq8';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-xgq8-key-0123456789abcdef0123456789ab';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();

    app = express();
    app.use(express.json());
    app.use('/api/mlag', require('../mlag').default);
    app.use('/api/wireless', require('../wireless').default);
    app.use('/api/operations', require('../operations').default);

    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const device = (n: string, site: number, ip: string, type = 'switch', role = 'none') => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, wifi_role, site_id, status, ros_version)
       VALUES ($1, $2, 'u', 'x', $4, $5, $3, 'online', '7.25.3') RETURNING id`, [n, ip, site, type, role]);
    id.devA = await device('in-A', id.A, '192.0.2.1');
    id.apA = await device('ap-in-A', id.A, '192.0.2.2', 'wireless_ap', 'cap');
    id.ctlA = await device('controller-in-A', id.A, '192.0.2.3', 'router', 'controller');
    id.devB = await device('secret-in-B', id.B, '198.51.100.1');
    id.apB = await device('ap-secret-in-B', id.B, '198.51.100.2', 'wireless_ap', 'cap');
    id.ctlB = await device('controller-secret-in-B', id.B, '198.51.100.3', 'router', 'controller');
    await db.query(`INSERT INTO interfaces (device_id, name, mac_address) VALUES ($1, 'ether1', $2)`, [id.devB, MAC_B]);
  });

  afterAll(async () => { await db?.pool?.end?.(); });


  it("an MLAG bond's LACP partner", async () => {
    await db.query(`INSERT INTO device_bridges (device_id, bridge_name, mlag_peer_port) VALUES ($1, 'mlag', 'bond-peer')`, [id.devA]);
    await db.query(`INSERT INTO mlag_bonds (device_id, bond, bridge, mlag_id, running, partner_sys_id) VALUES ($1, 'bond1', 'mlag', 10, TRUE, $2)`, [id.devA, MAC_B]);
    const { a, all } = await both('/api/mlag');
    expect(JSON.stringify(a)).toContain(MAC_B);
    expect(JSON.stringify(all)).toContain('secret-in-B');
  });


  it("the CAPsMAN controller that runs an access point here", async () => {
    await db.query(`INSERT INTO wireless_interfaces (device_id, name, ssid, radio_mac) VALUES ($1, 'wifi1', 'Home', '02:00:00:00:00:A2')`, [id.apA]);
    await db.query(
      `INSERT INTO capsman_radios (controller_device_id, radio_mac, interface_name, local, matched_device_id, current_channel)
       VALUES ($1, '02:00:00:00:00:A2', 'cap-wifi9', FALSE, $2, '2437/ax')`, [id.ctlB, id.apA]);
    const { a, all } = await both('/api/wireless/rf/channels');
    expect(a.radios).toEqual([expect.objectContaining({ device_name: 'ap-in-A', controller_device_id: null, controller_name: null, location_key: 'x:1', frequency: 2437 })]);
    expect(a.locations).toEqual([expect.objectContaining({ key: 'x:1', name: 'Controller in another site', controller_device_id: null, radios: 1 })]);
    expect(JSON.stringify(a)).not.toContain(`c:${id.ctlB}`);
    expect(all.radios.find((r: { device_id: number }) => r.device_id === id.apA)).toMatchObject({ controller_device_id: id.ctlB, controller_name: 'controller-secret-in-B', location_key: `c:${id.ctlB}` });
  });

  describe('a spanning-tree root', () => {
    const ROOT = '0x8000.02:00:00:00:0F:00';
    beforeAll(async () => {
      await db.query(
        `INSERT INTO device_bridges (device_id, bridge_name, bridge_id, root_bridge, root_bridge_id) VALUES
           ($1, 'bridge', '0x8000.02:00:00:00:0A:01', FALSE, $4), ($2, 'bridge', '0x8000.02:00:00:00:0A:02', FALSE, $4), ($3, 'bridge', '0x8000.02:00:00:00:0B:01', FALSE, $4)`,
        [id.devA, id.ctlA, id.devB, ROOT]);
      await db.query(
        `INSERT INTO topology_links (from_device_id, from_interface, neighbor_mac, neighbor_identity) VALUES ($1, 'ether1', '02:00:00:00:0F:01', 'core-secret-in-B')`, [id.devB]);
    });

    it("that only another site's devices have heard", async () => {
      const { a, all } = await both('/api/operations/insights');
      expect(JSON.stringify(a)).toContain(`Spanning-tree root ${ROOT} is not a managed device`);
      expect(JSON.stringify(all)).toContain('(probably core-secret-in-B)');
    });

    it("and the rest of its tree, in a config finding", async () => {
      const { runConfigHealth } = require('../../services/changeGuard/configHealth') as typeof import('../../services/changeGuard/configHealth');
      const [device] = await db.query<{ id: number; name: string }>(`SELECT * FROM devices WHERE id = $1`, [id.devA]);
      await runConfigHealth(device as never);
      const [f] = await db.query<{ title: string; detail: string }>(
        `SELECT title, detail FROM device_config_findings WHERE device_id = $1 AND rule = 'stp-root-by-mac'`, [id.devA]);
      expect(`${f.title} ${f.detail}`).not.toContain('secret-in-B');
      expect(f.title).toContain(ROOT);
      expect(f.detail).toContain('(with controller-in-A, 1 device in other sites)');
    });
  });
});
