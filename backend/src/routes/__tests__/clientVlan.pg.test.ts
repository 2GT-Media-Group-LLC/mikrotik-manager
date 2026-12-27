/**
 * A client's VLAN where the sighting that places it has none (#729), against a
 * real Postgres. Runs when PG_E2E_URL names a test database; skipped otherwise.
 *
 * The switch keeps VLANs in its switch chip, so its host table gives none. The
 * router above knows them. Another site has the same MAC in another VLAN.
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

const mac = (n: number) => `02:00:00:00:01:0${n}`;
const [CAMERA, TRUNKED, SPLIT, OWN, GONE, MOVED] = [1, 2, 3, 4, 5, 6].map(mac);

suite('a client’s VLAN from the site’s other sightings (#729)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-clientvlan-'));
  const id: Record<string, number> = {};
  type C = { mac_address: string; vlan_id: number | null; interface_name: string };
  const list = async (q = '') => (await request(app).get(`/api/clients?limit=50${q}`)).body as { clients: C[]; total: number; vlans: number[] };
  const vlanOf = async (m: string, q = '') => (await list(q)).clients.find((c) => c.mac_address === m)?.vlan_id;

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_clientvlan';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.BACKUPS_DIR = path.join(dir, 'backups');
    process.env.ENCRYPTION_KEY = 'e2e-clientvlan-key-0123456789abcdef012345';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api/clients', require('../clients').default);
    app.use('/api/topology', require('../topology').default);

    for (const s of ['A', 'B']) id[s] = (await db.query<{ id: number }>(`INSERT INTO sites (name) VALUES ($1) RETURNING id`, [s]))[0].id;
    for (const [n, ip, type, site] of [['router', '192.0.2.1', 'router', 'A'], ['hex', '192.0.2.2', 'switch', 'A'], ['sw2', '192.0.2.3', 'switch', 'A'], ['far', '198.51.100.1', 'router', 'B']]) {
      id[n] = (await db.query<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, status, site_id)
         VALUES ($1, $2, 'u', 'x', $3, 'online', $4) RETURNING id`, [n, ip, type, id[site]]))[0].id;
    }
    // The router's port to the switch, so the switch's own port places the client.
    await db.query(`INSERT INTO topology_links (from_device_id, from_interface, to_device_id, to_interface, link_type) VALUES ($1, 'ether2', $2, 'ether1', 'lldp')`, [id.router, id.hex]);
    const sight = (dev: string, m: string, iface: string, vlan: number | null, active = true) => db.query(
      `INSERT INTO clients (device_id, mac_address, interface_name, vlan_id, client_type, active, last_seen) VALUES ($1, $2, $3, $4, 'wired', $5, NOW())`,
      [id[dev], m, iface, vlan, active]);
    await sight('hex', CAMERA, 'ether4', null); await sight('router', CAMERA, 'ether2', 30); await sight('far', CAMERA, 'ether9', 99, false);
    await sight('hex', TRUNKED, 'ether3', null); await sight('router', TRUNKED, 'ether2', 110);
    await sight('hex', SPLIT, 'ether3', null); await sight('router', SPLIT, 'ether2', 90); await sight('sw2', SPLIT, 'ether8', 120);
    await sight('hex', OWN, 'ether2', 80); await sight('router', OWN, 'ether2', 81);
    await sight('hex', GONE, 'ether5', null, false); await sight('router', GONE, 'ether2', 40, false);
    // Moved: the router's old entry is no longer live.
    await sight('hex', MOVED, 'ether5', null); await sight('router', MOVED, 'ether2', 50, false); await sight('sw2', MOVED, 'ether1', 60);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('fills it, and keeps the client on its own port', async () => {
    const camera = (await list(`&deviceId=${id.hex}`)).clients.find((c) => c.mac_address === CAMERA)!;
    expect(camera).toMatchObject({ vlan_id: 30, interface_name: 'ether4' });
    expect(camera).not.toHaveProperty('mac_vlan_id');
    expect(await vlanOf(TRUNKED)).toBe(110);
  });

  it('leaves it blank where two live sightings disagree, and never replaces the sighting’s own', async () => {
    expect(await vlanOf(SPLIT, `&deviceId=${id.hex}`)).toBeNull();
    expect(await vlanOf(OWN, `&deviceId=${id.hex}`)).toBe(80);
  });

  it('ignores an entry that’s no longer live, unless none is', async () => {
    expect(await vlanOf(MOVED, `&deviceId=${id.hex}`)).toBe(60);
    expect(await vlanOf(GONE, `&deviceId=${id.hex}`)).toBe(40);
  });

  it('filters, counts, sorts and offers the VLANs it shows', async () => {
    const q = `&deviceId=${id.hex}`;
    const only = await list(`${q}&vlan_id=30`);
    expect(only.clients.map((c) => c.mac_address)).toEqual([CAMERA]);
    expect(only.total).toBe(1);
    const all = await list(`${q}&sort=vlan_id&dir=asc`);
    expect(all.vlans).toEqual([30, 40, 60, 80, 110]);
    expect(all.clients.map((c) => c.vlan_id)).toEqual([30, 40, 60, 80, 110, null]);
  });

  it('shows it on the client’s page and on the map', async () => {
    await db.query(`INSERT INTO vlans (device_id, vlan_id, name) VALUES ($1, 30, 'Cameras')`, [id.hex]);
    const page = (await request(app).get(`/api/clients/${CAMERA}`)).body;
    expect(page).toMatchObject({ vlan_id: 30, vlan_name: 'Cameras', interface_name: 'ether4' });
    const map = (await request(app).get('/api/topology?clients=1')).body;
    expect(map.clients.find((c: { mac: string }) => c.mac.toLowerCase() === CAMERA)).toMatchObject({ interface: 'ether4', vlan: 'VLAN 30 · Cameras' });
  });
});
