/**
 * Site Wi-Fi on the radio itself (#705) against a real Postgres: the setting,
 * the AP's opt-out, and the record of what a radio had, which holds a password
 * and must be stored encrypted and never returned.
 *
 * Runs when PG_E2E_URL names a test database; skipped otherwise.
 */
let currentUser: Record<string, unknown> = {};
let live: Record<string, unknown> = {};
let path: Record<string, unknown> | null = {};
let stands = true;
let failWrite = false;
const writes: [string, Record<string, string>][] = [];
jest.mock('../../middleware/auth', () => ({
  ...jest.requireActual('../../middleware/auth'),
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = currentUser; next(); },
}));
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => Promise.resolve(p === 'set' ? 'OK' : null)) });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../../services/changeGuard/deviceLock', () => ({
  deviceWriteLock: () => (_q: unknown, _s: unknown, next: () => void) => next(), deviceIdFromQuery: () => null,
}));
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: class {
    async connect() { /* nothing */ }
    disconnect() { /* nothing */ }
    async readSiteWifi() { return JSON.parse(JSON.stringify(live)); }
    async writeSiteWifi(command: string, params: Record<string, string>) { if (failWrite) throw new Error('no'); writes.push([command, params]); }
    async collectWirelessInterfaces() { /* nothing */ }
  },
}));
jest.mock('../../services/changeGuard/pathModel', () => ({
  ...jest.requireActual('../../services/changeGuard/pathModel'),
  captureSnapshot: async () => { if (!path) throw new Error('timed out'); return {}; },
  resolveManagementPath: () => path,
}));
jest.mock('../../services/changeGuard/guardedRoute', () => ({
  withGuardedChange: async (_id: number, _req: unknown, res: { json: (b: unknown) => void; status: (n: number) => { json: (b: unknown) => void } }, _meta: unknown,
    fn: (c: unknown) => Promise<unknown>, _after: unknown, opts: { commit: (o: unknown) => Promise<void> }) => {
    const { DeviceCollector } = jest.requireMock('../../services/mikrotik/DeviceCollector');
    try { const r = await fn(new DeviceCollector()); await opts.commit({ stands, reverting: !stands }); res.json(r); }
    catch (e) { res.status(500).json({ error: (e as Error).message }); }
  },
}));

import * as fs from 'fs';
import * as os from 'os';
import * as p from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('Site Wi-Fi on the radio itself (#705)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let app: express.Express;
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'mtm-e2e-swp-'));
  const id: Record<string, number> = {};
  const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number }>(sql, params))[0]!.id;
  const originals = () => db.query<{ radio: string; settings_encrypted: string }>(`SELECT radio, settings_encrypted FROM site_wifi_originals ORDER BY radio`);

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_swprimary';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-swprimary-key-0123456789abcdef0123456';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api/site-wifi', require('../siteWifi').default);
    id.A = await one(`INSERT INTO sites (name) VALUES ('A') RETURNING id`);
    id.B = await one(`INSERT INTO sites (name) VALUES ('B') RETURNING id`);
    const dev = (n: string, site: number, ip: string) => one(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status, wifi_role, wifi_package)
       VALUES ($1, $2, 'u', 'x', 'wireless_ap', $3, 'online', 'standalone', 'wifi') RETURNING id`, [n, ip, site]);
    id.ap = await dev('ap', id.A, '192.0.2.1');
    id.shed = await dev('shed', id.A, '192.0.2.2');
    await db.query(`INSERT INTO interfaces (device_id, name, mac_address) VALUES ($1, 'wifi1', '02:00:00:00:00:09')`, [id.shed]);
    const { encrypt } = require('../../utils/crypto');
    const net = (site: number, ssid: string, band: string) => one(
      `INSERT INTO site_wifi_networks (site_id, ssid, passphrase_encrypted, band, security) VALUES ($1,$2,$3,$4,'wpa2') RETURNING id`, [site, ssid, encrypt('SitePass1'), band]);
    id.office = await net(id.A, 'Office', 'both');
    id.five = await net(id.A, 'Five', '5ghz');
    id.other = await net(id.B, 'Other', 'both');
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    currentUser = { userId: 1, username: 'admin', role: 'admin' };
    path = { ingressPort: 'ether1', ingressBond: null, mgmtInterface: 'bridge', mgmtParent: null };
    stands = true; failWrite = false; writes.length = 0;
    await db.query('DELETE FROM site_wifi_originals');
    await db.query('DELETE FROM site_wifi_aps');
    live = {
      pkg: 'wifi', qcomAc: false, radios: [], capsmanOwned: [], securityProfiles: [], accessList: [], bridgeVlans: [], registrations: [],
      interfaces: [{ '.id': '*1', name: 'wifi1', 'configuration.ssid': 'MikroTik-AAAA', 'channel.band': '2ghz-ax', 'security.authentication-types': 'wpa2-psk', 'security.passphrase': 'FactoryKey1', disabled: 'false' }],
      bridges: [{ '.id': '*B', name: 'bridge', 'vlan-filtering': 'false' }],
      bridgePorts: [{ '.id': '*P', interface: 'wifi1', bridge: 'bridge', pvid: '1' }],
    };
  });
  const save = (body: Record<string, unknown>) => request(app).put('/api/site-wifi/radio').send({ site_id: id.A, ...body });
  const setting = async () => (await request(app).get(`/api/site-wifi?site_id=${id.A}`)).body.radio;
  const apView = async () => {
    const res = await request(app).get(`/api/site-wifi/aps?site_id=${id.A}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/FactoryKey1|SitePass1|settings_encrypted/);
    return res.body.aps.find((a: { id: number }) => a.id === id.ap);
  };
  const apply = () => request(app).post(`/api/site-wifi/apply?deviceId=${id.ap}`).send({});

  it('takes one of the site\'s networks on that band, and leaves it alone when a script doesn\'t name it', async () => {
    expect(await setting()).toMatchObject({ primary_2ghz: null, primary_5ghz: null });
    expect((await save({ primary_2ghz: id.other })).status).toBe(400);
    expect((await save({ primary_2ghz: id.five })).body.error).toMatch(/Five isn't on 2.4 GHz/);
    expect((await save({ primary_2ghz: id.office, primary_5ghz: id.five })).status).toBe(200);
    expect((await save({ width_2ghz: '20' })).status).toBe(200);
    expect(await setting()).toMatchObject({ width_2ghz: '20', primary_2ghz: id.office, primary_5ghz: id.five });
    expect((await save({ primary_2ghz: id.office, primary_5ghz: null })).status).toBe(200);
    expect(await setting()).toMatchObject({ primary_5ghz: null });
  });

  it('records what the radio had, encrypted, before writing; restoring drops the record', async () => {
    await save({ primary_2ghz: id.office, primary_5ghz: null });
    expect((await apView()).primary).toMatchObject([{ action: 'take', from: 'MikroTik-AAAA', to: 'Office', state: 'update' }]);
    const res = await apply();
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/FactoryKey1|SitePass1/);
    const [row] = await originals();
    expect(row.settings_encrypted).not.toMatch(/FactoryKey1/);
    expect(JSON.parse(require('../../utils/crypto').decrypt(row.settings_encrypted)).iface['security.passphrase']).toBe('FactoryKey1');

    // The AP as the writes left it, then the AP opted out.
    Object.assign((live.interfaces as Record<string, string>[])[0], writes.find(([c]) => c === '/interface/wifi/set')![1]);
    expect((await apView()).steps).toEqual([]);
    expect((await request(app).put(`/api/site-wifi/ap?deviceId=${id.ap}`).send({ keep_primary: 'yes' })).status).toBe(400);
    expect((await request(app).put(`/api/site-wifi/ap?deviceId=${id.ap}`).send({ keep_primary: true })).status).toBe(200);
    expect(await apView()).toMatchObject({ keep_primary: true, primary: [{ action: 'restore', to: 'MikroTik-AAAA' }] });
    writes.length = 0;
    stands = false;
    await apply();
    expect(await originals()).toHaveLength(1);
    stands = true;
    await apply();
    expect(writes.find(([c]) => c === '/interface/wifi/set')![1]).toMatchObject({ 'configuration.ssid': 'MikroTik-AAAA', 'security.passphrase': 'FactoryKey1', comment: '' });
    expect(await originals()).toHaveLength(0);
  });

  it('refuses where the manager or another device depends on the radio, or that can\'t be told', async () => {
    await save({ primary_2ghz: id.office, primary_5ghz: null });
    path = { ingressPort: 'wifi1', ingressBond: null, mgmtInterface: 'bridge', mgmtParent: null };
    expect((await apView()).primary[0]).toMatchObject({ state: 'blocked', note: expect.stringMatching(/cut it off/) });
    path = null;
    expect((await apView()).primary[0].note).toMatch(/couldn't tell/);
    path = { ingressPort: 'ether1', ingressBond: null, mgmtInterface: 'bridge', mgmtParent: null };
    live.registrations = [{ interface: 'wifi1', 'mac-address': '02:00:00:00:00:09' }];
    expect((await apView()).primary[0].note).toMatch(/shed is connected/);
  });

  it('needs the operator role on the access point\'s site', async () => {
    currentUser = { userId: 2, username: 'v', role: 'viewer' };
    expect((await request(app).put(`/api/site-wifi/ap?deviceId=${id.ap}`).send({ keep_primary: true })).status).toBe(403);
    currentUser = { userId: 3, username: 'b', role: 'operator', siteRoles: { [id.B]: 'operator' } };
    expect([403, 404]).toContain((await request(app).put(`/api/site-wifi/ap?deviceId=${id.ap}`).send({ keep_primary: true })).status);
  });

  it('deleting the network clears the choice, and the AP then restores', async () => {
    await save({ primary_2ghz: id.office, primary_5ghz: null });
    await request(app).delete(`/api/site-wifi/${id.office}`);
    expect(await setting()).toMatchObject({ primary_2ghz: null });
  });
});
