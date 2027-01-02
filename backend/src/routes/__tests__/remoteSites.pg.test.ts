/**
 * Connect remote site (#567) against a real Postgres: the hub's peer for a
 * site goes on through Change Guard with only the site's public key, the
 * tunnel address is never given twice, the site router is added through the
 * hub's jump host, and removing a site takes its peer off the hub, never a
 * peer someone changed. The routers are fakes; everything in the manager is
 * real except Change Guard, which here applies the change straight away.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise. Works in a database of its own, made next to that one.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    // The account the test names, with its highest role, as the real
    // middleware gives a request that names no site.
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      const user = JSON.parse(JSON.stringify(currentUser)) as { role: string; siteRoles?: Record<string, string> };
      if (user.siteRoles) {
        const roles = Object.values(user.siteRoles);
        user.role = roles.includes('admin') ? 'admin' : roles.includes('operator') ? 'operator' : 'viewer';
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

type Row = Record<string, string>;
interface FakeRouter { interfaces: Row[]; peers: Row[]; addresses: Row[]; ssh: Row; routes?: Row[]; down?: boolean; refuseAdd?: boolean; refuseRoute?: boolean; addThenTimeout?: boolean }
const mockRouters = new Map<number, FakeRouter>();
const mockWrites: { device: number; command: string; params: Row }[] = [];
/** How many times each router's peers were read. */
const mockPeerReads = new Map<number, number>();
/** Logins to the routers, any of them. */
let mockConnects = 0;
/** Runs as a router's peers are read, before it answers. */
let mockOnPeerRead: (() => Promise<void>) | null = null;
let mockPeerSeq = 100;
/** A router: reads what it has; a write is applied, or recorded for Review changes as the real client does. */
function mockCollector(d: { id: number; ip_address: string }) {
  const r = () => {
    const x = mockRouters.get(d.id);
    if (!x || x.down) throw new Error('connection timed out');
    return x;
  };
  const write = (command: string, params: Row, apply: () => void) => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const preview = require('../../utils/previewContext').previewContext();
    if (preview) { preview.steps.push(require('../../utils/changePreview').describeWrite(d.ip_address, command, params, null)); return; }
    mockWrites.push({ device: d.id, command, params });
    apply();
  };
  return {
    connect: async () => { mockConnects++; r(); },
    disconnect: () => undefined,
    getWireGuardInterfaces: async () => r().interfaces.map((x) => ({ ...x })),
    getWireGuardPeers: async () => {
      mockPeerReads.set(d.id, (mockPeerReads.get(d.id) ?? 0) + 1);
      if (mockOnPeerRead) await mockOnPeerRead();
      return r().peers.map((x) => ({ ...x }));
    },
    commandRunner: () => ({ execute: async (cmd: string) => (cmd === '/ip/address/print' ? r().addresses.map((x) => ({ ...x })) : []) }),
    getSshSettings: async () => ({ ...r().ssh }),
    setSshForwarding: async (v: string) => write('/ip/ssh/set', { 'forwarding-enabled': v }, () => { r().ssh['forwarding-enabled'] = v; }),
    addWireGuardPeer: async (p: Row) => {
      if (r().refuseAdd) throw new Error('failure: invalid value for argument public-key');
      write('/interface/wireguard/peers/add', p, () => { r().peers.push({ '.id': `*${mockPeerSeq++}`, ...p }); });
      // The hub took the peer, but its answer never came.
      if (r().addThenTimeout) throw new Error('Read timeout waiting for API response');
    },
    updateWireGuardPeer: async (id: string, p: Row) => write('/interface/wireguard/peers/set', { '.id': id, ...p }, () => {
      r().peers = r().peers.map((x) => (x['.id'] === id ? { ...x, ...p } : x));
    }),
    findRoutes: async (by: string, value: string) => (r().routes ?? []).filter((x) => x[by] === value).map((x) => ({ ...x })),
    setRouteComment: async (id: string, comment: string) => write('/ip/route/set', { '.id': id, comment }, () => {
      r().routes = (r().routes ?? []).map((x) => (x['.id'] === id ? { ...x, comment } : x));
    }),
    addRemoteSiteRoute: async (p: { dst: string; iface: string; prefSrc: string; comment: string }) => {
      if (r().refuseRoute) throw new Error('failure: route refused');
      const params = { 'dst-address': p.dst, gateway: p.iface, 'pref-src': p.prefSrc, comment: p.comment };
      write('/ip/route/add', params, () => { r().routes = [...(r().routes ?? []), { '.id': `*r${mockPeerSeq++}`, ...params }]; });
    },
    removeRoute: async (id: string) => write('/ip/route/remove', { numbers: id }, () => { r().routes = (r().routes ?? []).filter((x) => x['.id'] !== id); }),
    removeWireGuardPeer: async (id: string) => write('/interface/wireguard/peers/remove', { '.id': id }, () => {
      const x = r();
      x.peers = x.peers.filter((p) => p['.id'] !== id);
    }),
  };
}
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation((d: { id: number; ip_address: string }) => mockCollector(d)),
}));
jest.mock('../../services/changeGuard/wireguardPath', () => ({
  ...jest.requireActual('../../services/changeGuard/wireguardPath'),
  readManagementTunnel: jest.fn(async () => null),
}));
/**
 * Change Guard applies the change and confirms it; set to refuse, it predicts a
 * lockout and changes nothing; set to revert, the change is applied and then
 * put back (the hub didn't answer afterwards), as withGuardedChange reports it:
 * afterApplied runs only once a change stands, afterReverting when it is put
 * back, neither in a preview; a GuardedRefusal is answered with its status.
 * For the sweep only: `unconfirmed`, the change ran but wasn't confirmed (Change
 * Guard off, or it couldn't arm); `uncertain`, confirmed, but its revert may
 * still fire.
 */
let mockGuard: 'apply' | 'refuse' | 'revert' | 'unconfirmed' | 'uncertain' = 'apply';
/** `uncertain`: how long from now its revert may still fire. */
let mockRevertMayFireInMs = 60_000;
/** What another request does once Change Guard has started, before the route's own step runs. */
let mockGuardMeanwhile: (() => Promise<void>) | null = null;
jest.mock('../../services/changeGuard/guardedRoute', () => {
  const actual = jest.requireActual('../../services/changeGuard/guardedRoute');
  type Extra = Record<string, unknown>;
  return {
    ...actual,
    withGuardedChange: async (id: number, _req: unknown, res: { status: (n: number) => { json: (b: unknown) => void }; json: (b: unknown) => void },
      _meta: unknown, fn: (c: unknown) => Promise<Extra>, _afterConfirmed?: unknown,
      opts: { afterApplied?: (c: unknown) => Promise<Extra>; afterReverting?: (i: { mayHaveFired: boolean }) => Promise<Extra>;
        commit?: (o: { stands: boolean; reverting: boolean }, result: unknown) => Promise<Extra | void> } = {}) => {
      if (mockGuard === 'refuse') { res.status(409).json({ lockout: true, reason: 'Predicted lockout' }); return; }
      const { queryOne } = require('../../config/database');
      const preview = require('../../utils/previewContext').previewContext();
      const d = await queryOne('SELECT * FROM devices WHERE id = $1', [id]);
      try {
        if (mockGuardMeanwhile) await mockGuardMeanwhile();
        const result = await fn(mockCollector(d));
        if (preview) { res.json(result); return; }
        if (mockGuard === 'revert') {
          const extra = opts.afterReverting ? await opts.afterReverting({ mayHaveFired: false }) : {};
          Object.assign(extra, (await opts.commit?.({ stands: false, reverting: true }, result)) ?? {});
          res.json({ ...result, ...extra, guard: { protected: true, confirmed: false, auto_reverting: true } });
          return;
        }
        const extra = opts.afterApplied ? await opts.afterApplied(mockCollector(d)) : {};
        Object.assign(extra, (await opts.commit?.({ stands: mockGuard !== 'uncertain', reverting: false }, result)) ?? {});
        res.json({ ...result, ...extra, guard: { protected: true, confirmed: true } });
      } catch (err) {
        if (actual.GuardedRefusal && err instanceof actual.GuardedRefusal) {
          const refusal = err as unknown as { status: number; body: Extra };
          res.status(refusal.status).json(refusal.body);
          return;
        }
        res.status(500).json({ error: (err as Error).message });
      }
    },
  };
});
/**
 * Change Guard outside a request (the expiry sweep, S10): withSafeApply, as
 * scheduled work calls it, in the same modes. Refusing, it throws before
 * anything runs (it couldn't arm, or another change holds the hub).
 */
const mockSafeApplies: { device: number; kind: string; userId: unknown }[] = [];
jest.mock('../../services/changeGuard/ChangeGuard', () => {
  const actual = jest.requireActual('../../services/changeGuard/ChangeGuard');
  return {
    ...actual,
    withSafeApply: async (device: { id: number }, meta: { kind: string; userId?: unknown }, fn: () => Promise<unknown>) => {
      if (mockGuard === 'refuse') throw new Error('Another protected change is already in progress on this device. Please wait for it to finish.');
      mockSafeApplies.push({ device: device.id, kind: meta.kind, userId: meta.userId ?? null });
      if (mockGuardMeanwhile) await mockGuardMeanwhile();
      const result = await fn();
      if (mockGuard === 'unconfirmed') return { result, confirmed: false, autoReverting: false, unprotectedReason: 'Change Guard is disabled in settings' };
      if (mockGuard === 'uncertain') return { result, confirmed: true, autoReverting: false, revertMayFireAt: new Date(Date.now() + mockRevertMayFireInMs).toISOString() };
      return mockGuard === 'revert'
        ? { result, confirmed: false, autoReverting: true }
        : { result, confirmed: true, autoReverting: false };
    },
  };
});
// Adding the site router: its API answers through the jump host.
const mockLogins: { host: string; port: number; jumpHostId: number | null }[] = [];
/** Runs while the site router's login is being checked, before it answers. */
let mockOnLogin: (() => Promise<void>) | null = null;
jest.mock('../../services/mikrotik/RouterOSClient', () => ({
  RouterOSClient: jest.fn().mockImplementation((host: string, port: number, _u: string, _p: string,
    _c?: number, _r?: number, _tls?: boolean, jumpHostId: number | null = null) => ({
    connect: jest.fn(async () => { mockLogins.push({ host, port, jumpHostId }); if (mockOnLogin) await mockOnLogin(); }),
    execute: jest.fn(async (cmd: string) => (cmd === '/system/routerboard/print' ? [{ 'serial-number': 'SITE0001' }]
      : cmd === '/system/identity/print' ? [{ name: 'branch-rtr' }] : [])),
    disconnect: jest.fn(),
  })),
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import request from 'supertest';
import express from 'express';
import { wgKeyPair } from '../../utils/wireguardSetup';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

const HUB_KEY = wgKeyPair().publicKey;
const HUB_PRIVATE = wgKeyPair().privateKey;
const LAPTOP_KEY = wgKeyPair().publicKey;
const key = () => wgKeyPair().publicKey;

suite('remote sites against Postgres (#567)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let crypto: typeof import('../../utils/crypto');
  let wgPath: { readManagementTunnel: jest.Mock };
  let app: express.Express;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-remote-sites-'));
  const id: Record<string, number> = {};
  const admin = () => ({ userId: 1, username: 'admin', role: 'admin' });
  const operator = () => ({ userId: 2, username: 'op', role: 'operator' });
  const viewer = () => ({ userId: 3, username: 'view', role: 'viewer' });

  /** Whether accounts other than fleet admins see the remote sites (#707). */
  const share = (on: boolean) => db.query(
    `INSERT INTO app_settings (key, value) VALUES ('remote_site_shared', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(on)]);
  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params))[0];
  const sites = () => db.query<{ id: number; name: string; tunnel_address: string; device_id: number | null }>(`SELECT * FROM remote_sites ORDER BY id`);
  const hubRouter = (): FakeRouter => ({
    interfaces: [{ '.id': '*1', name: 'wg-sites', 'listen-port': '13231', 'public-key': HUB_KEY, 'private-key': HUB_PRIVATE, running: 'true', disabled: 'false' }],
    peers: [{ '.id': '*A', interface: 'wg-sites', 'public-key': LAPTOP_KEY, 'allowed-address': '10.255.0.2/32', comment: 'laptop' }],
    addresses: [
      { '.id': '*1', address: '10.255.0.1/24', interface: 'wg-sites', disabled: 'false' },
      { '.id': '*2', address: '203.0.113.10/24', interface: 'ether1', disabled: 'false' },
    ],
    ssh: { 'forwarding-enabled': 'no', 'strong-crypto': 'yes' },
  });
  const create = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    request(app).post('/api/remote-sites').set(headers).send({ hub_device_id: id.hub, wg_interface: 'wg-sites', name: 'branch', ...body });

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_remote_sites';
    const pgAdmin = new Client({ connectionString: PG });
    await pgAdmin.connect();
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await pgAdmin.query(`CREATE DATABASE ${name}`);
    await pgAdmin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-remote-sites-key-0123456789abcdef0123';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    crypto = require('../../utils/crypto');
    wgPath = require('../../services/changeGuard/wireguardPath');
    await require('../../db/migrate').runMigrations();
    app = express();
    app.use(express.json());
    app.use('/api', require('../../middleware/site').siteContext);
    app.use('/api', require('../../middleware/changePreview').changePreview);
    app.use('/api/remote-sites', require('../remoteSites').default);
    app.use('/api/devices', require('../devices').default);
    id.A = (await one<{ id: number }>(`INSERT INTO sites (name) VALUES ('A') RETURNING id`))!.id;
    id.B = (await one<{ id: number }>(`INSERT INTO sites (name) VALUES ('B') RETURNING id`))!.id;
  });

  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  beforeEach(async () => {
    currentUser = admin();
    mockGuard = 'apply';
    mockRevertMayFireInMs = 60_000;
    mockGuardMeanwhile = null;
    mockWrites.length = 0;
    mockSafeApplies.length = 0;
    mockLogins.length = 0;
    mockOnLogin = null;
    mockOnPeerRead = null;
    wgPath.readManagementTunnel.mockReset();
    wgPath.readManagementTunnel.mockImplementation(async () => null);
    await db.query(`DELETE FROM remote_sites`);
    await share(true);
    await db.query(`DELETE FROM device_identity_pins`);
    await db.query(`DELETE FROM devices`);
    await db.query(`DELETE FROM jump_hosts`);
    id.hub = (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, device_type, site_id, status)
       VALUES ('hub-chr', '203.0.113.10', 8729, 'mtm', $1, 'router', $2, 'online') RETURNING id`,
      [crypto.encrypt('HUB-API-SECRET'), id.A]))!.id;
    mockRouters.clear();
    mockRouters.set(id.hub, hubRouter());
  });

  const peerAdds = () => mockWrites.filter((w) => w.command === '/interface/wireguard/peers/add');
  /** Said when the caller may not make a jump host at the hub's address name the hub (the jump host API's rule). */
  const askAdmin = (jump: string, who: string) => `The jump host ${jump}, at hub-chr's address, doesn't name hub-chr as its managed router yet, `
    + `and only ${who} can set that. Ask one to set its Managed router to hub-chr under Security & Access → Credentials → Jump Hosts, `
    + 'so devices reached through it go up to hub-chr for alerts.';

  describe('the table', () => {
    it('keeps no private key, and gives a key or an address on one hub interface once', async () => {
      const cols = (await db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'remote_sites'`)).map((c) => c.column_name);
      expect(cols.sort()).toEqual(['adding_since', 'created_at', 'created_by', 'device_id', 'expired_after_min', 'expired_at', 'expiry_attempts',
        'expiry_next_at', 'expiry_refused', 'first_connected_at', 'hub_device_id', 'hub_endpoint', 'hub_tunnel_address', 'id', 'jump_host_id', 'lan_subnets', 'name', 'netflow_via_hub', 'public_key', 'site_id',
        'tunnel_address', 'wg_interface']);
      const k = key();
      const insert = (pub: string, addr: string) => db.query(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key)
         VALUES ('s', $1, 'wg-sites', $2, '10.255.0.1/24', $3)`, [id.hub, addr, pub]);
      await insert(k, '10.255.0.5/24');
      await expect(insert(k, '10.255.0.6/24')).rejects.toMatchObject({ code: '23505' });
      await expect(insert(key(), '10.255.0.5/24')).rejects.toMatchObject({ code: '23505' });
    });

    it('treats a site from before first connections were recorded whose router was added as connected; the others wait (S10)', async () => {
      const dev = (await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('rtr', '10.255.0.5', 'a', 'x') RETURNING id`))!.id;
      const insert = (name: string, addr: string, deviceId: number | null = null) => db.query(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key, created_at, device_id)
         VALUES ($1, $2, 'wg-sites', $3, '10.255.0.1/24', $4, '2026-12-01T10:00:00Z', $5)`, [name, id.hub, addr, key(), deviceId]);
      const firsts = async () => (await db.query<{ name: string; first_connected_at: Date | null }>(
        `SELECT name, first_connected_at FROM remote_sites ORDER BY id`)).map((r) => [r.name, r.first_connected_at?.toISOString() ?? null]);
      // As an install from before the column was there.
      await db.query(`ALTER TABLE remote_sites DROP COLUMN first_connected_at`);
      await insert('added', '10.255.0.5/24', dev);
      await insert('waiting', '10.255.0.7/24');
      await require('../../db/migrate').runMigrations();
      expect(await firsts()).toEqual([['added', '2026-12-01T10:00:00.000Z'], ['waiting', null]]);

      // Once: a site made since keeps waiting for its handshake through another run.
      await insert('new', '10.255.0.6/24');
      await require('../../db/migrate').runMigrations();
      expect(await firsts()).toEqual([['added', '2026-12-01T10:00:00.000Z'], ['waiting', null], ['new', null]]);
    });

    it('seeds how long a site may wait for its first handshake (S10)', async () => {
      expect(await one(`SELECT value FROM app_settings WHERE key = 'remote_site_enroll_minutes'`)).toEqual({ value: 30 });
    });

    it('carries the setting over from its beta name, and drops the old one when both are there (R4)', async () => {
      const OLD = 'remote_site_enrol_minutes';
      const NEW = 'remote_site_enroll_minutes';
      const settings = () => db.query<{ key: string; value: unknown }>(`SELECT key, value FROM app_settings WHERE key IN ($1, $2) ORDER BY key`, [OLD, NEW]);
      try {
        // A beta install that saved 90 under the old name.
        await db.query(`DELETE FROM app_settings WHERE key = $1`, [NEW]);
        await db.query(`INSERT INTO app_settings (key, value) VALUES ($1, '90')`, [OLD]);
        await require('../../db/migrate').runMigrations();
        expect(await settings()).toEqual([{ key: NEW, value: 90 }]);

        // Both there (the new one saved since): the new one stays, the old one goes.
        await db.query(`INSERT INTO app_settings (key, value) VALUES ($1, '15')`, [OLD]);
        await require('../../db/migrate').runMigrations();
        expect(await settings()).toEqual([{ key: NEW, value: 90 }]);
      } finally {
        await db.query(`DELETE FROM app_settings WHERE key = $1`, [OLD]);
        await db.query(`INSERT INTO app_settings (key, value) VALUES ($1, '30') ON CONFLICT (key) DO UPDATE SET value = '30'`, [NEW]);
      }
    });

    it("won't lose a hub with sites, and forgets a deleted site router", async () => {
      const dev = (await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('rtr', '10.255.0.5', 'a', 'x') RETURNING id`))!.id;
      await db.query(
        `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key, device_id)
         VALUES ('s', $1, 'wg-sites', '10.255.0.5/24', '10.255.0.1/24', $2, $3)`, [id.hub, key(), dev]);
      // devices.ts tells this refusal from any other by its constraint's name.
      await expect(db.query(`DELETE FROM devices WHERE id = $1`, [id.hub])).rejects.toMatchObject({ code: '23503', constraint: 'remote_sites_hub_device_id_fkey' });
      await db.query(`DELETE FROM devices WHERE id = $1`, [dev]);
      expect((await sites())[0].device_id).toBeNull();
    });
  });

  describe('GET /hubs', () => {
    it("lists a hub's WireGuard interfaces and addresses, never a private key", async () => {
      currentUser = viewer();
      const res = await request(app).get('/api/remote-sites/hubs');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([expect.objectContaining({
        device_id: id.hub, name: 'hub-chr', ip_address: '203.0.113.10', ssh_forwarding: 'no', forwarding_on: false, jump_host: null, problem: null,
        interfaces: [{ name: 'wg-sites', listen_port: 13231, public_key: HUB_KEY, running: true, disabled: false, addresses: ['10.255.0.1/24'], peers: 1 }],
      })]);
      expect(JSON.stringify(res.body)).not.toContain(HUB_PRIVATE);
      const cached = await one<{ data: unknown }>(`SELECT data FROM device_live_cache WHERE device_id = $1`, [id.hub]);
      expect(JSON.stringify(cached)).not.toContain(HUB_PRIVATE);
    });

    it('reads routers only, and any device already a hub of a site (R6)', async () => {
      const device = async (name: string, ip: string, type: string) => {
        const did = (await one<{ id: number }>(
          `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, device_type, site_id, status)
           VALUES ($1, $2, 'mtm', 'x', $3, $4, 'online') RETURNING id`, [name, ip, type, id.A]))!.id;
        mockRouters.set(did, hubRouter());
        return did;
      };
      const sw = await device('core-switch', '192.0.2.21', 'switch');
      const ap = await device('lobby-ap', '192.0.2.22', 'wireless_ap');
      // The wireless AP is already a site's hub, so it is still read and listed; the switch is not read.
      await db.query(`INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key)
         VALUES ('s', $1, 'wg-sites', '10.255.0.5/24', '10.255.0.1/24', $2)`, [ap, key()]);
      const before = new Map(mockPeerReads);
      mockConnects = 0;
      const res = await request(app).get('/api/remote-sites/hubs?refresh=1');
      expect(res.status).toBe(200);
      expect(res.body.map((h: { device_id: number }) => h.device_id).sort()).toEqual([id.hub, ap].sort());
      expect(mockConnects).toBe(2);
      expect(mockPeerReads.get(sw) ?? 0).toBe(before.get(sw) ?? 0);
    });
  });

  describe('POST /', () => {
    it("adds the site's peer with its public key only, at the next free address, and gives what the script needs", async () => {
      const siteKey = key();
      const res = await create({ public_key: siteKey, endpoint: 'hub.example.net' });
      expect(res.status).toBe(200);
      const row = (await sites())[0];
      expect(peerAdds()).toEqual([{ device: id.hub, command: '/interface/wireguard/peers/add', params: {
        interface: 'wg-sites', 'public-key': siteKey, 'allowed-address': '10.255.0.3/32', comment: `mtm-remote-site:${row.id}`,
      } }]);
      expect(res.body).toMatchObject({
        remote_site: { id: row.id, name: 'branch', hub_device_id: id.hub, wg_interface: 'wg-sites', tunnel_address: '10.255.0.3/24',
          hub_tunnel_address: '10.255.0.1/24', hub_endpoint: 'hub.example.net', public_key: siteKey, device_id: null, created_by: 'admin' },
        script: { tunnelAddress: '10.255.0.3/24', hubPublicKey: HUB_KEY, hubEndpoint: 'hub.example.net', hubPort: 13231, hubTunnelAddress: '10.255.0.1', subnets: [] },
        warnings: [],
        guard: { confirmed: true },
      });
      expect(JSON.stringify(res.body)).not.toContain(HUB_PRIVATE);
    });

    it("dials the hub's own address when no endpoint is given, and warns when that's private", async () => {
      const res = await create({ public_key: key() });
      expect(res.body.script.hubEndpoint).toBe('203.0.113.10');
      expect(res.body.warnings).toEqual([]);
      await db.query(`UPDATE devices SET ip_address = '192.168.88.1' WHERE id = $1`, [id.hub]);
      const priv = await create({ public_key: key(), name: 'second' });
      expect(priv.body.warnings).toEqual(["MikroMan reaches hub-chr at 192.168.88.1, a private address that sites on the internet can't dial. Give the hub's public address or host name as the endpoint."]);
    });

    it('never gives two sites added at once the same address', async () => {
      const results = await Promise.all([1, 2, 3, 4].map((n) => create({ public_key: key(), name: `site-${n}` })));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const addrs = (await sites()).map((s) => s.tunnel_address).sort();
      expect(addrs).toEqual(['10.255.0.3/24', '10.255.0.4/24', '10.255.0.5/24', '10.255.0.6/24']);
      expect(new Set(peerAdds().map((w) => w.params['allowed-address'])).size).toBe(4);
    });

    it('reserves addresses under a lock, so concurrent reservations never collide', async () => {
      const svc: typeof import('../../services/remoteSites') = require('../../services/remoteSites');
      const picks = await Promise.all(Array.from({ length: 8 }, (_, n) => svc.reserveRemoteSite({
        name: `r${n}`, hubDeviceId: id.hub, wgInterface: 'wg-sites', hubCidr: '10.255.0.1/29', taken: [],
        publicKey: key(), siteId: null, hubEndpoint: null, createdBy: null, subnets: [],
      })));
      const ok = picks.filter((p) => p.ok).map((p) => (p as { pick: { address: string } }).pick.address).sort();
      expect(ok).toEqual(['10.255.0.2', '10.255.0.3', '10.255.0.4', '10.255.0.5', '10.255.0.6']);
      expect(picks.filter((p) => !p.ok)).toEqual(Array(3).fill({ ok: false, status: 409,
        error: 'Every address in 10.255.0.0/29 is taken (by the hub, its peers or other remote sites). Give the hub a larger tunnel subnet, or remove a site you no longer need.' }));
    });

    it('refuses a full subnet and an IPv6 one before writing anything', async () => {
      mockRouters.get(id.hub)!.addresses[0].address = '10.255.0.1/30';
      const full = await create({ public_key: key() });
      expect(full.status).toBe(409);
      expect(full.body.error).toBe('Every address in 10.255.0.0/30 is taken (by the hub, its peers or other remote sites). Give the hub a larger tunnel subnet, or remove a site you no longer need.');
      mockRouters.get(id.hub)!.addresses[0].address = 'fd00:255::1/64';
      const v6 = await create({ public_key: key() });
      expect(v6.status).toBe(400);
      expect(v6.body.error).toBe("IPv6 tunnel addresses aren't supported yet. Give the hub's WireGuard interface an IPv4 address, such as 10.255.0.1/24.");
      expect(mockWrites).toEqual([]);
      expect(await sites()).toEqual([]);
    });

    it('refuses bad input with a reason', async () => {
      const cases: [Record<string, unknown>, number, string][] = [
        [{ public_key: 'nope' }, 400, "public_key must be the site's WireGuard public key: 44 characters of base64, ending in =."],
        [{ public_key: key(), name: '' }, 400, 'Name the site with 1 to 100 characters.'],
        [{ public_key: key(), wg_interface: 'wg-nope' }, 400, 'hub-chr has no WireGuard interface called wg-nope.'],
        [{ public_key: key(), endpoint: 'hub.example.net:13231' }, 400, 'endpoint must be the host name or IP address sites dial the hub at, without a port.'],
        [{ public_key: LAPTOP_KEY }, 409, 'hub-chr already has a peer with this key (on wg-sites). Make a new key for each site.'],
        [{ public_key: HUB_KEY }, 409, "That is hub-chr's own key. Make a new key for the site."],
        [{ public_key: key(), hub_device_id: 999999 }, 404, 'Device not found'],
      ];
      for (const [body, status, error] of cases) {
        const res = await create(body);
        expect([res.status, res.body.error]).toEqual([status, error]);
      }
      expect(mockWrites).toEqual([]);
      expect(await sites()).toEqual([]);
    });

    it('refuses an interface name longer than the record keeps, before reading the hub', async () => {
      mockRouters.get(id.hub)!.down = true;
      const res = await create({ public_key: key(), wg_interface: 'w'.repeat(65) });
      expect([res.status, res.body.error]).toEqual([400, "wg_interface must name one of the hub's WireGuard interfaces."]);
      expect(await sites()).toEqual([]);
    });

    it('refuses a key still held by a site whose peer was removed by hand with 409', async () => {
      const siteKey = key();
      expect((await create({ public_key: siteKey })).status).toBe(200);
      const hub = mockRouters.get(id.hub)!;
      hub.peers = hub.peers.filter((p) => p['public-key'] !== siteKey);
      mockWrites.length = 0;
      let guarded = false;
      mockGuardMeanwhile = async () => { guarded = true; };
      const res = await create({ public_key: siteKey, name: 'again' });
      expect([res.status, res.body.error]).toEqual([409, 'This key is already used by the remote site branch. Make a new key for each site.']);
      expect(guarded).toBe(false);
      expect(peerAdds()).toEqual([]);
      expect((await sites()).map((s) => s.name)).toEqual(['branch']);
    });

    it("counts other sites' addresses as taken before Change Guard starts, even when their peers are gone", async () => {
      mockRouters.get(id.hub)!.addresses[0].address = '10.255.0.1/29';
      for (const n of [3, 4, 5, 6]) {
        await db.query(
          `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key)
           VALUES ($1, $2, 'wg-sites', $3, '10.255.0.1/29', $4)`, [`s${n}`, id.hub, `10.255.0.${n}/29`, key()]);
      }
      let guarded = false;
      mockGuardMeanwhile = async () => { guarded = true; };
      const res = await create({ public_key: key() });
      expect([res.status, res.body.error]).toEqual([409, 'Every address in 10.255.0.0/29 is taken (by the hub, its peers or other remote sites). Give the hub a larger tunnel subnet, or remove a site you no longer need.']);
      expect(guarded).toBe(false);
      expect(peerAdds()).toEqual([]);
    });

    it('answers a key taken while Change Guard was starting with 409, adding no peer', async () => {
      const siteKey = key();
      mockGuardMeanwhile = async () => {
        await db.query(
          `INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key)
           VALUES ('racer', $1, 'wg-sites', '10.255.0.9/24', '10.255.0.1/24', $2)`, [id.hub, siteKey]);
      };
      const res = await create({ public_key: siteKey });
      expect([res.status, res.body.error]).toEqual([409, 'This key is already used by the remote site racer. Make a new key for each site.']);
      expect(peerAdds()).toEqual([]);
      expect((await sites()).map((s) => s.name)).toEqual(['racer']);
    });

    it('keeps the site when the hub took its peer but the answer was lost', async () => {
      mockRouters.get(id.hub)!.addThenTimeout = true;
      const siteKey = key();
      const res = await create({ public_key: siteKey });
      expect(res.status).toBe(200);
      expect(res.body.remote_site).toMatchObject({ public_key: siteKey, tunnel_address: '10.255.0.3/24' });
      expect((await sites()).map((s) => s.tunnel_address)).toEqual(['10.255.0.3/24']);
    });

    it('gives the address back when Change Guard puts the hub back', async () => {
      mockGuard = 'revert';
      const res = await create({ public_key: key() });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        remote_site: null, script: null, guard: { auto_reverting: true },
        message: "Change Guard is putting hub-chr back as it was, so branch wasn't added. Try again once hub-chr answers.",
      });
      expect(await sites()).toEqual([]);
    });

    it("refuses the interface the manager reaches the hub through (#205)", async () => {
      wgPath.readManagementTunnel.mockImplementation(async () => ({
        interface: 'wg-sites', interfaceId: '*1', via: 'address', peerIds: ['*A'], peerCertain: true, interfacePeerIds: ['*A'], managerIp: '10.255.0.2',
        reason: 'The manager reaches this device through WireGuard: the address the manager connects to (10.255.0.1) is on wg-sites.',
      }));
      const res = await create({ public_key: key() });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ lockout: true, management_tunnel: true });
      expect(res.body.reason).toMatch(/^wg-sites is protected/);
      expect(mockWrites).toEqual([]);
      expect(await sites()).toEqual([]);
    });

    it('gives the address back when Change Guard refuses the change', async () => {
      mockGuard = 'refuse';
      expect((await create({ public_key: key() })).status).toBe(409);
      expect(await sites()).toEqual([]);
    });

    it('gives the address back when the hub refuses the peer', async () => {
      mockRouters.get(id.hub)!.refuseAdd = true;
      const res = await create({ public_key: key() });
      expect([res.status, res.body.error]).toEqual([500, 'failure: invalid value for argument public-key']);
      expect(await sites()).toEqual([]);
    });

    it('previews the peer it would add, keeping nothing', async () => {
      const siteKey = key();
      const res = await create({ public_key: siteKey }, { 'X-Preview-Changes': '1' });
      expect(res.status).toBe(200);
      expect(res.body.preview.steps).toEqual([expect.objectContaining({
        action: 'add', path: '/interface/wireguard/peers',
        params: expect.objectContaining({ interface: 'wg-sites', 'public-key': siteKey, 'allowed-address': '10.255.0.3/32' }),
      })]);
      expect(mockWrites).toEqual([]);
      expect(await sites()).toEqual([]);
    });

    it('takes write access to the hub', async () => {
      currentUser = viewer();
      expect((await create({ public_key: key() })).status).toBe(403);
      // Viewer in the hub's site.
      currentUser = { userId: 4, username: 'sv', siteRoles: { [id.A]: 'viewer' } };
      expect((await create({ public_key: key() })).status).toBe(403);
      // Operator elsewhere doesn't see the hub.
      currentUser = { userId: 5, username: 'sb', siteRoles: { [id.B]: 'operator' } };
      expect((await create({ public_key: key(), site_id: id.B })).status).toBe(404);
      expect(mockWrites).toEqual([]);
      currentUser = operator();
      expect((await create({ public_key: key() })).status).toBe(200);
      currentUser = { userId: 6, username: 'sa', siteRoles: { [id.A]: 'operator' } };
      expect((await create({ public_key: key(), name: 'two', site_id: id.A })).status).toBe(200);
      // But only into a site it may add devices to.
      expect((await create({ public_key: key(), name: 'three', site_id: id.B })).status).toBe(400);
    });
  });

  describe('POST /hubs/:deviceId/forwarding', () => {
    it("turns on forwarding and makes the hub's jump host from its own login, without showing it", async () => {
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.status).toBe(200);
      expect(mockWrites).toEqual([{ device: id.hub, command: '/ip/ssh/set', params: { 'forwarding-enabled': 'local' } }]);
      const jump = await one<{ id: number; name: string; host: string; port: number; username: string; password_encrypted: string; device_id: number; site_id: number | null }>(
        `SELECT * FROM jump_hosts`);
      expect(jump).toMatchObject({ name: 'hub-chr (hub)', host: '203.0.113.10', port: 22, username: 'mtm', device_id: id.hub, site_id: null });
      expect(crypto.decrypt(jump!.password_encrypted)).toBe('HUB-API-SECRET');
      expect(res.body).toMatchObject({ forwarding: 'local', changed: true, jump_host: { id: jump!.id, name: 'hub-chr (hub)', created: true } });
      expect(JSON.stringify(res.body)).not.toMatch(/HUB-API-SECRET|password|enc/);

      // Again: nothing to change, the same jump host.
      mockWrites.length = 0;
      const again = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(again.body).toMatchObject({ forwarding: 'local', changed: false, jump_host: { id: jump!.id, created: false } });
      expect(mockWrites).toEqual([]);
      expect((await db.query(`SELECT id FROM jump_hosts`)).length).toBe(1);
    });

    it('keeps remote forwarding on, and uses a jump host already at the hub address', async () => {
      mockRouters.get(id.hub)!.ssh['forwarding-enabled'] = 'remote';
      const existing = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('edge', '203.0.113.10', 'j', 'x') RETURNING id`))!.id;
      currentUser = operator();
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(mockWrites).toEqual([{ device: id.hub, command: '/ip/ssh/set', params: { 'forwarding-enabled': 'both' } }]);
      expect(res.body.jump_host).toEqual({ id: existing, name: 'edge', created: false });
      // An operator can't set a fleet-wide jump host's router through the jump host API, so not here either.
      expect(res.body.warnings).toEqual([askAdmin('edge', 'a fleet admin')]);
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [existing])).toEqual({ device_id: null });

      currentUser = admin();
      const again = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(again.body).toMatchObject({ changed: false, jump_host: { id: existing, created: false }, warnings: [] });
      // It now names the hub as its router, so sites behind it go up to the hub for alerts.
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [existing])).toEqual({ device_id: id.hub });
    });

    it("names the hub on its site's jump host only for an admin of that site (the jump host API's rule)", async () => {
      const existing = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, site_id, host, username, password_encrypted) VALUES ('a-edge', $1, '203.0.113.10', 'j', 'x') RETURNING id`, [id.A]))!.id;
      currentUser = { userId: 8, username: 'a-op', siteRoles: { [id.A]: 'operator', [id.B]: 'admin' } };
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ jump_host: { id: existing, created: false }, warnings: [askAdmin('a-edge', 'an admin of site A')] });
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [existing])).toEqual({ device_id: null });

      currentUser = { userId: 9, username: 'a-admin', siteRoles: { [id.A]: 'admin' } };
      const again = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(again.body).toMatchObject({ jump_host: { id: existing, created: false }, warnings: [] });
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [existing])).toEqual({ device_id: id.hub });
    });

    it("makes a fleet-wide jump host for a hub outside the default site, not taking the default site's", async () => {
      const def = (await one<{ id: number }>(`SELECT id FROM sites WHERE is_default`))!.id;
      expect(def).not.toBe(id.A);
      const other = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, site_id, host, username, password_encrypted) VALUES ('default-edge', $1, '203.0.113.10', 'j', 'x') RETURNING id`, [def]))!.id;
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.status).toBe(200);
      expect(res.body.jump_host).toMatchObject({ name: 'hub-chr (hub)', created: true });
      const made = res.body.jump_host.id as number;
      expect(made).not.toBe(other);
      expect(await one(`SELECT site_id, device_id FROM jump_hosts WHERE id = $1`, [made])).toEqual({ site_id: null, device_id: id.hub });
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [other])).toEqual({ device_id: null });
      // Asked again, the hub's site keeps the one it can use.
      const again = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(again.body.jump_host).toEqual({ id: made, name: 'hub-chr (hub)', created: false });
      const svc: typeof import('../../services/remoteSites') = require('../../services/remoteSites');
      const hub = (await svc.getHub(id.hub))!;
      expect(await svc.createHubJumpHost(hub, null)).toMatchObject({ id: made, created: false });
    });

    it('finds every hub its jump host in one query, as it finds one hub its own', async () => {
      const def = (await one<{ id: number }>(`SELECT id FROM sites WHERE is_default`))!.id;
      const hub = async (name: string, ip: string, site: number | null) => (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ($1, $2, 'a', 'x', $3) RETURNING id`, [name, ip, site]))!.id;
      const jump = async (name: string, host: string, site: number | null, device: number | null = null) => (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, site_id, host, username, password_encrypted, device_id) VALUES ($1, $2, $3, 'j', 'x', $4) RETURNING id`,
        [name, site, host, device]))!.id;
      const [h2, h3, h4, h5] = [await hub('h2', '198.51.100.2', id.B), await hub('h3', '198.51.100.3', null), await hub('h4', '198.51.100.4', id.A), await hub('h5', '198.51.100.5', id.B)];
      await jump('by-address', '203.0.113.10', null);
      const named = await jump('names-h2', '192.0.2.200', id.B, h2);
      await jump('h2-address', '198.51.100.2', null);
      const def3 = await jump('h3-default', '198.51.100.3', def);
      await jump('h4-in-b', '198.51.100.4', id.B);
      const h5Fleet = await jump('h5-fleet', '198.51.100.5', null);
      const svc: typeof import('../../services/remoteSites') = require('../../services/remoteSites');
      const hubs = await db.query<{ id: number; ip_address: string; site_id: number | null }>(`SELECT id, ip_address, site_id FROM devices ORDER BY id`);
      const each = new Map<number, unknown>();
      for (const h of hubs) {
        const j = await svc.findHubJumpHost(h, h.site_id);
        if (j) each.set(h.id, j);
      }
      const spy = jest.spyOn(db, 'query');
      try {
        const all = await svc.hubJumpHosts(hubs);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(all).toEqual(each);
      } finally {
        spy.mockRestore();
      }
      expect([...each.entries()].map(([k, v]) => [k, (v as { id: number }).id])).toEqual([
        [id.hub, expect.any(Number)], [h2, named], [h3, def3], [h5, h5Fleet],
      ]);
      expect(each.has(h4)).toBe(false);
      expect(await svc.hubJumpHosts([])).toEqual(new Map());
    });

    it("leaves a jump host at the hub's address that names another router, and says so", async () => {
      const elsewhere = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('old-edge', '192.0.2.50', 'a', 'x') RETURNING id`))!.id;
      const existing = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id) VALUES ('edge', '203.0.113.10', 'j', 'x', $1) RETURNING id`, [elsewhere]))!.id;
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.body.jump_host).toEqual({ id: existing, name: 'edge', created: false });
      expect(res.body.warnings).toEqual(["The jump host edge, at hub-chr's address, names another router as the one it is, so it was left as it is. "
        + 'Change its managed router under Security & Access → Credentials → Jump Hosts if hub-chr is that router.']);
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [existing])).toEqual({ device_id: elsewhere });
    });

    it("doesn't take another site's jump host at the hub's address", async () => {
      const other = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, site_id, host, username, password_encrypted) VALUES ('b-edge', $1, '203.0.113.10', 'j', 'x') RETURNING id`, [id.B]))!.id;
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.body.jump_host).toMatchObject({ name: 'hub-chr (hub)', created: true });
      expect(res.body.jump_host.id).not.toBe(other);
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [other])).toEqual({ device_id: null });
      currentUser = viewer();
      const hubs = await request(app).get('/api/remote-sites/hubs');
      expect(hubs.body[0].jump_host).toEqual({ id: res.body.jump_host.id, name: 'hub-chr (hub)' });
    });

    it('pins the hub device pin even while a mismatch is pending (S3)', async () => { await db.query(`INSERT INTO device_identity_pins (device_id, kind, fingerprint, seen_fingerprint) VALUES ($1, 'ssh-host', $2, $3)`, [id.hub, 'a'.repeat(64), 'b'.repeat(64)]); await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({}); expect((await one<{ host_key_fingerprint: string | null }>(`SELECT host_key_fingerprint FROM jump_hosts`))?.host_key_fingerprint).toBe('a'.repeat(64)); });

    it("says the hub's jump host will trust the first key it's shown when the hub's key isn't pinned", async () => {
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.body.warnings).toEqual(["hub-chr's SSH host key isn't pinned yet, so its jump host hub-chr (hub) will trust the first key it is shown. "
        + 'Check that key under Security & Access → Credentials → Jump Hosts.']);
      expect((await one<{ host_key_fingerprint: string | null }>(`SELECT host_key_fingerprint FROM jump_hosts`))?.host_key_fingerprint).toBeNull();

      await db.query(`DELETE FROM jump_hosts`);
      await db.query(`INSERT INTO device_identity_pins (device_id, kind, fingerprint) VALUES ($1, 'ssh-host', $2)`, [id.hub, 'c'.repeat(64)]);
      const pinned = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(pinned.body).toMatchObject({ changed: false, jump_host: { created: true }, warnings: [] });
      expect((await one<{ host_key_fingerprint: string | null }>(`SELECT host_key_fingerprint FROM jump_hosts`))?.host_key_fingerprint).toBe('c'.repeat(64));
    });

    it('says it made the jump host only when this request made it', async () => {
      const svc: typeof import('../../services/remoteSites') = require('../../services/remoteSites');
      const hub = (await svc.getHub(id.hub))!;
      const made = await Promise.all([1, 2, 3].map(() => svc.createHubJumpHost(hub, null)));
      expect(made.filter((m) => m.created)).toHaveLength(1);
      expect(new Set(made.map((m) => m.id)).size).toBe(1);
    });

    it('makes no jump host when Change Guard puts the hub back', async () => {
      mockGuard = 'revert';
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.body).toMatchObject({
        jump_host: null, guard: { auto_reverting: true },
        message: "Change Guard is putting hub-chr's SSH settings back as they were, so no jump host was made for it.",
      });
      expect(await db.query(`SELECT id FROM jump_hosts`)).toEqual([]);
    });

    it('leaves making a jump host to an admin, before changing anything', async () => {
      currentUser = operator();
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      expect(res.status).toBe(403);
      expect(mockWrites).toEqual([]);
      expect(await db.query(`SELECT id FROM jump_hosts`)).toEqual([]);
      currentUser = viewer();
      expect((await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({})).status).toBe(403);
    });

    it('previews the change, making no jump host', async () => {
      const res = await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).set('X-Preview-Changes', '1').send({});
      expect(res.status).toBe(200);
      expect(res.body.preview.steps).toEqual([expect.objectContaining({ action: 'set', path: '/ip/ssh', params: { 'forwarding-enabled': 'local' } })]);
      expect(mockWrites).toEqual([]);
      expect(await db.query(`SELECT id FROM jump_hosts`)).toEqual([]);
    });
  });

  describe('a site, from connecting to removal', () => {
    const siteKey = key();
    let siteId = 0;
    const peer = () => mockRouters.get(id.hub)!.peers.find((p) => p['public-key'] === siteKey)!;
    beforeEach(async () => {
      siteId = (await create({ public_key: siteKey })).body.remote_site.id;
      mockWrites.length = 0;
    });
    const status = async () => (await request(app).get(`/api/remote-sites/${siteId}/status`)).body;

    it('waits for the first handshake, then is ready to add', async () => {
      currentUser = viewer();
      expect(await status()).toEqual({ id: siteId, state: 'waiting', reason: null, last_handshake_sec: null, rx_bytes: null, tx_bytes: null,
        endpoint: null, suggested_subnets: null, device_id: null, has_device: false, ready_to_add: false, expiry_failing: false, expiry_failing_reason: null });
      Object.assign(peer(), { 'last-handshake': '12s', 'current-endpoint-address': '198.51.100.7', 'current-endpoint-port': '41820', rx: '1200', tx: '3400' });
      expect(await status()).toEqual({ id: siteId, state: 'connected', reason: null, last_handshake_sec: 12, rx_bytes: 1200, tx_bytes: 3400,
        endpoint: '198.51.100.7:41820', suggested_subnets: null, device_id: null, has_device: false, ready_to_add: true, expiry_failing: false, expiry_failing_reason: null });
      peer()['allowed-address'] = '10.255.0.0/24';
      expect(await status()).toMatchObject({ state: 'changed',
        reason: "The peer's allowed addresses are now 10.255.0.0/24, not 10.255.0.3/32. Fix or remove the peer on the hub first (Network Services → WireGuard)." });
      mockRouters.get(id.hub)!.peers = [];
      expect(await status()).toMatchObject({ state: 'missing', reason: "The hub has no peer with this site's key any more." });
    });

    it('adds the site router through the hub as its jump host, once connected', async () => {
      const add = () => request(app).post(`/api/remote-sites/${siteId}/add`).send({ api_username: 'admin', api_password: 'site-pass', api_port: 8728 });
      const early = await add();
      expect([early.status, early.body.code]).toEqual([409, 'not_connected']);
      peer()['last-handshake'] = '5s';
      const noJump = await add();
      expect([noJump.status, noJump.body.code]).toEqual([409, 'hub_not_jump_host']);
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const jumpId = (await one<{ id: number }>(`SELECT id FROM jump_hosts`))!.id;
      currentUser = viewer();
      expect((await add()).status).toBe(403);
      currentUser = operator();
      const res = await add();
      expect(res.status).toBe(201);
      expect(mockLogins).toEqual([{ host: '10.255.0.3', port: 8728, jumpHostId: jumpId }]);
      const dev = await one<{ id: number; name: string; ip_address: string; jump_host_id: number }>(`SELECT * FROM devices WHERE id = $1`, [res.body.id]);
      expect(dev).toMatchObject({ name: 'branch', ip_address: '10.255.0.3', jump_host_id: jumpId });
      expect(res.body.remote_site).toMatchObject({ id: siteId, device_id: dev!.id, jump_host_id: jumpId });
      expect((await sites())[0].device_id).toBe(dev!.id);
      expect([(await add()).status]).toEqual([409]);
    });

    const addBody = { api_username: 'admin', api_password: 'site-pass', api_port: 8728 };
    const addSite = () => request(app).post(`/api/remote-sites/${siteId}/add`).send(addBody);
    const tunnelDevices = () => db.query(`SELECT id FROM devices WHERE ip_address = '10.255.0.3'`);
    const addMark = async () => (await one<{ adding_since: string | null }>(`SELECT adding_since FROM remote_sites WHERE id = $1`, [siteId]))!.adding_since;
    /** Wait until an add given up on (504) has ended: it clears the site's add mark last. */
    const lateAddSettled = async () => {
      for (let i = 0; i < 200 && await addMark() !== null; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await addMark()).toBeNull();
    };

    it("won't add a site whose peer someone changed, and says what to do", async () => {
      Object.assign(peer(), { 'last-handshake': '5s', comment: 'now the office' });
      const res = await addSite();
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'peer_changed', state: 'changed', error: `hub-chr's peer for branch has changed since it was added. `
        + `The peer's comment is now "now the office", not "mtm-remote-site:${siteId}". Fix or remove the peer on the hub first (Network Services → WireGuard).` });
      expect(await tunnelDevices()).toEqual([]);
    });

    it('adds the site router once when two adds race', async () => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const results = await Promise.all([addSite(), addSite()]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(['already_adding', 'already_added']).toContain(results.find((r) => r.status === 409)!.body.code);
      expect(await tunnelDevices()).toHaveLength(1);
      expect((await sites())[0].device_id).toBe(results.find((r) => r.status === 201)!.body.id);
    });

    it('links a site to one device only, and drops a device it made but could not link', async () => {
      const svc: typeof import('../../services/remoteSites') = require('../../services/remoteSites');
      const jump = (await one<{ id: number }>(`INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('j', '192.0.2.1', 'j', 'x') RETURNING id`))!.id;
      const dev = async (n: string) => (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ($1, '192.0.2.77', 'a', 'x') RETURNING id`, [n]))!.id;
      const [a, b] = [await dev('a'), await dev('b')];
      expect(await svc.linkDevice(siteId, a, jump)).toBe(true);
      expect(await svc.linkDevice(siteId, b, jump)).toBe(false);
      expect((await sites())[0].device_id).toBe(a);

      await db.query(`DELETE FROM devices WHERE id = ANY($1::int[])`, [[a, b]]);
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const link = jest.spyOn(svc, 'linkDevice').mockResolvedValueOnce(false);
      const removal: typeof import('../../services/deviceRemoval') = require('../../services/deviceRemoval');
      const remove = jest.spyOn(removal, 'removeDevice');
      try {
        const res = await addSite();
        expect([res.status, res.body.code]).toEqual([409, 'already_added']);
        // Taken back the way Delete on the device's page removes one.
        expect(remove).toHaveBeenCalledTimes(1);
        expect(link.mock.calls[0][1]).toBe(remove.mock.calls[0][0]);
      } finally {
        link.mockRestore();
        remove.mockRestore();
      }
      expect(await tunnelDevices()).toEqual([]);
      expect((await one<{ adding_since: string | null }>(`SELECT adding_since FROM remote_sites WHERE id = $1`, [siteId]))!.adding_since).toBeNull();

      // The site removed while its router's login was checked: the device made
      // is taken back and the answer says the site is gone, not already added.
      const gone = jest.spyOn(svc, 'linkDevice').mockImplementationOnce(async (sid) => {
        await db.query(`DELETE FROM remote_sites WHERE id = $1`, [sid]);
        return false;
      });
      try {
        const res = await addSite();
        expect(res.status).toBe(404);
        expect(res.body.code).toBeUndefined();
      } finally {
        gone.mockRestore();
      }
      expect(await tunnelDevices()).toEqual([]);
    });

    it("holds no lock or connection while the site router's login is checked", async () => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const seen: { checkedOut: number; locked: unknown }[] = [];
      mockOnLogin = async () => {
        const checkedOut = db.pool.totalCount - db.pool.idleCount;
        const locked = await db.query(`SELECT id FROM remote_sites WHERE id = $1 FOR UPDATE NOWAIT`, [siteId])
          .then(() => false, (err: { code?: string }) => err.code ?? err);
        seen.push({ checkedOut, locked });
      };
      const res = await addSite();
      expect(res.status).toBe(201);
      expect(seen).toEqual([{ checkedOut: 0, locked: false }]);
      expect((await one<{ adding_since: string | null }>(`SELECT adding_since FROM remote_sites WHERE id = $1`, [siteId]))!.adding_since).toBeNull();
    });

    it("stops waiting for the site router's login after a while, says to check its firewall, and leaves nothing behind (lab, L32)", async () => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const limit = (require('../remoteSites') as typeof import('../remoteSites')).addLoginTimeout;
      const was = limit.ms;
      limit.ms = 150;
      // The firewall drops the hub: the login doesn't answer in time, but does later.
      let answered: () => void = () => undefined;
      const late = new Promise<void>((r) => { answered = r; });
      mockOnLogin = () => late;
      const removal: typeof import('../../services/deviceRemoval') = require('../../services/deviceRemoval');
      const remove = jest.spyOn(removal, 'removeDevice');
      try {
        const res = await addSite();
        expect([res.status, res.body]).toEqual([504, {
          code: 'site_unreachable',
          error: "Couldn't log in to branch through hub-chr within 1 s. Check that the site router's firewall accepts API and SSH "
            + 'from 10.255.0.1 above its drop rules (the script places that rule), then try Add again.',
        }]);
        // Still marked as being added while that login runs: a retry is told to wait, and logs in to nothing (R1-001).
        expect(await addMark()).not.toBeNull();
        const busy = await addSite();
        expect([busy.status, busy.body]).toEqual([409, {
          error: 'branch is still being checked from the last try; wait a minute and Add again.', code: 'already_adding' }]);
        expect(mockLogins).toHaveLength(1);
        // The login answers after all: the device it made then is taken back, not left unlinked, and the mark is cleared.
        answered();
        await lateAddSettled();
        expect(remove).toHaveBeenCalledTimes(1);
        expect(await tunnelDevices()).toEqual([]);
        expect((await sites())[0].device_id).toBeNull();

        mockOnLogin = null;
        const again = await addSite();
        expect(again.status).toBe(201);
        expect((await sites())[0].device_id).toBe(again.body.id);
      } finally {
        limit.ms = was;
        remove.mockRestore();
      }
    });

    /** Add, given up on (504), whose device check then ends with `result`: what it leaves behind (R3-002). */
    const lateAdd = async (result: () => Promise<Record<string, unknown>>) => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const limit = (require('../remoteSites') as typeof import('../remoteSites')).addLoginTimeout;
      const was = limit.ms;
      limit.ms = 150;
      let answer: () => void = () => undefined;
      const answered = new Promise<void>((r) => { answer = r; });
      const creation: typeof import('../../services/deviceCreation') = require('../../services/deviceCreation');
      const create = jest.spyOn(creation, 'createDeviceFromBody').mockImplementationOnce(async () => {
        await answered;
        return await result() as never;
      });
      const removal: typeof import('../../services/deviceRemoval') = require('../../services/deviceRemoval');
      const remove = jest.spyOn(removal, 'removeDevice');
      try {
        expect((await addSite()).status).toBe(504);
        answer();
        await lateAddSettled();
        return remove.mock.calls.length;
      } finally {
        limit.ms = was;
        create.mockRestore();
        remove.mockRestore();
      }
    };
    const otherDevice = async () => (await one<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('found', '192.0.2.88', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;

    it('leaves a device a late add was merged into as it was found (R3-002)', async () => {
      const dev = await otherDevice();
      expect(await lateAdd(async () => ({ ok: true, status: 200, body: { id: dev, name: 'found' } }))).toBe(0);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toEqual([{ id: dev }]);
      expect((await sites())[0].device_id).toBeNull();
    });

    it('leaves a device a late add made when a site has since been linked to it (R3-002)', async () => {
      const dev = await otherDevice();
      await db.query(`INSERT INTO remote_sites (name, hub_device_id, wg_interface, tunnel_address, hub_tunnel_address, public_key, device_id)
         VALUES ('other', $1, 'wg-sites', '10.255.0.9/24', '10.255.0.1/24', $2, $3)`, [id.hub, key(), dev]);
      expect(await lateAdd(async () => ({ ok: true, status: 201, body: { id: dev, name: 'found' } }))).toBe(0);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toEqual([{ id: dev }]);
    });

    it("refuses an API port the site's firewall rule doesn't open, typed or from the preset, as the form does (R3-003)", async () => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      const reason = 'The API login uses port 8728 (API) or 8729 (API-SSL); the tunnel also opens 22, but only for SSH.';
      for (const port of [22, '8080']) {
        const res = await request(app).post(`/api/remote-sites/${siteId}/add`).send({ ...addBody, api_port: port });
        expect([res.status, res.body]).toEqual([400, { error: `API port ${port} can't be used for the site router. ${reason} Use 8728 or 8729, or leave it blank.` }]);
      }
      const preset = async (port: number) => (await one<{ id: number }>(
        `INSERT INTO credential_presets (name, api_username, api_password_encrypted, api_port) VALUES ($1, 'admin', $2, $3) RETURNING id`,
        [`site-${port}`, crypto.encrypt('site-pass'), port]))!.id;
      try {
        const far = await preset(2000);
        const res = await request(app).post(`/api/remote-sites/${siteId}/add`).send({ credential_preset_id: far });
        expect([res.status, res.body]).toEqual([400, { error: `The preset's API port, 2000, can't be used for the site router. ${reason} `
          + 'Enter the login here instead, with 8728, 8729 or a blank port.' }]);
        expect(mockLogins).toEqual([]);
        expect(await tunnelDevices()).toEqual([]);
        expect(await addMark()).toBeNull();
        // A preset on a port the tunnel opens still adds the router.
        const near = await preset(8729);
        const ok = await request(app).post(`/api/remote-sites/${siteId}/add`).send({ credential_preset_id: near });
        expect(ok.status).toBe(201);
        expect(mockLogins).toEqual([expect.objectContaining({ host: '10.255.0.3', port: 8729 })]);
      } finally {
        await db.query(`DELETE FROM credential_presets WHERE name LIKE 'site-%'`);
      }
    });

    it('refuses a second add while one is running, and takes over one left for five minutes', async () => {
      peer()['last-handshake'] = '5s';
      await request(app).post(`/api/remote-sites/hubs/${id.hub}/forwarding`).send({});
      await db.query(`UPDATE remote_sites SET adding_since = now() WHERE id = $1`, [siteId]);
      const busy = await addSite();
      expect([busy.status, busy.body]).toEqual([409, { error: 'branch is already being added as a device. Wait for that to finish.', code: 'already_adding' }]);
      expect(mockLogins).toEqual([]);
      await db.query(`UPDATE remote_sites SET adding_since = now() - interval '6 minutes' WHERE id = $1`, [siteId]);
      expect((await addSite()).status).toBe(201);
      expect((await one<{ adding_since: string | null }>(`SELECT adding_since FROM remote_sites WHERE id = $1`, [siteId]))!.adding_since).toBeNull();
    });

    it("adds the router but leaves a fleet-wide jump host's router alone for a site operator, and says whom to ask", async () => {
      peer()['last-handshake'] = '5s';
      await db.query(`UPDATE remote_sites SET site_id = $2 WHERE id = $1`, [siteId, id.A]);
      const jump = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('edge', '203.0.113.10', 'j', 'x') RETURNING id`))!.id;
      currentUser = { userId: 8, username: 'a-op', siteRoles: { [id.A]: 'operator' } };
      const res = await addSite();
      expect(res.status).toBe(201);
      expect(res.body.remote_site).toMatchObject({ jump_host_id: jump });
      expect(res.body.warnings).toEqual([askAdmin('edge', 'a fleet admin')]);
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [jump])).toEqual({ device_id: null });
    });

    it("won't reach the site router through another site's jump host at the hub's address", async () => {
      peer()['last-handshake'] = '5s';
      await db.query(`INSERT INTO jump_hosts (name, site_id, host, username, password_encrypted, device_id) VALUES ('b-hub', $1, '203.0.113.10', 'j', 'x', $2)`, [id.B, id.hub]);
      const res = await addSite();
      expect([res.status, res.body.code]).toEqual([409, 'hub_not_jump_host']);
      expect(res.body.error).toBe("hub-chr isn't a jump host for devices in this site yet. Turn on its SSH forwarding first, which also sets it up as one.");
      expect(await tunnelDevices()).toEqual([]);
    });

    it("makes a jump host at the hub's address name the hub when the site router is added through it", async () => {
      peer()['last-handshake'] = '5s';
      const jump = (await one<{ id: number }>(
        `INSERT INTO jump_hosts (name, host, username, password_encrypted) VALUES ('edge', '203.0.113.10', 'j', 'x') RETURNING id`))!.id;
      const res = await addSite();
      expect(res.status).toBe(201);
      expect(res.body.warnings).toEqual([]);
      expect(await one(`SELECT device_id FROM jump_hosts WHERE id = $1`, [jump])).toEqual({ device_id: id.hub });
    });

    it("keeps the site's router and the hub from being deleted as plain devices", async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      const asDevice = await request(app).delete(`/api/devices/${dev}`);
      expect(asDevice.status).toBe(409);
      expect(asDevice.body).toEqual({ error: 'This device is the remote site branch. Remove the site instead (Devices → Remote sites), which also removes its peer on hub-chr.',
        code: 'remote_site_device', remote_site_id: siteId });
      const asHub = await request(app).delete(`/api/devices/${id.hub}`);
      expect(asHub.status).toBe(409);
      expect(asHub.body).toEqual({ error: '1 remote site connects through this device. Remove them first (Devices → Remote sites), so their peers come off it.', code: 'remote_site_hub' });
      expect((await db.query(`SELECT id FROM devices`)).length).toBe(2);
      const other = (await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('x', '192.0.2.9', 'a', 'x') RETURNING id`))!.id;
      expect((await request(app).delete(`/api/devices/${other}`)).status).toBe(200);
    });

    it('removes the peer from the hub, then the device and the record', async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      const peerId = peer()['.id'];
      currentUser = viewer();
      expect((await request(app).delete(`/api/remote-sites/${siteId}`)).status).toBe(403);

      currentUser = operator();
      const preview = await request(app).delete(`/api/remote-sites/${siteId}`).set('X-Preview-Changes', '1');
      expect(preview.body.preview.steps).toEqual([expect.objectContaining({ action: 'remove', path: '/interface/wireguard/peers', params: { '.id': peerId } })]);
      expect((await sites()).length).toBe(1);

      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ peer: 'removed', device_removed: true });
      expect(mockWrites).toEqual([{ device: id.hub, command: '/interface/wireguard/peers/remove', params: { '.id': peerId } }]);
      expect(await sites()).toEqual([]);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toEqual([]);
      expect(mockRouters.get(id.hub)!.peers.map((p) => p['public-key'])).toEqual([LAPTOP_KEY]);
    });

    it('keeps the site and its device when Change Guard puts the peer back', async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      mockGuard = 'revert';
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ peer: 'kept', device_removed: false, guard: { auto_reverting: true },
        message: "Change Guard is putting hub-chr back as it was, so branch's peer stays and the site is kept." });
      expect((await sites()).map((s) => s.device_id)).toEqual([dev]);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toHaveLength(1);
    });

    it("keeps the site when Change Guard can't say its undo is off: the peer may come back", async () => {
      mockGuard = 'uncertain';
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.body).toMatchObject({ peer: 'unknown', device_removed: false, message: expect.stringMatching(/may come back.*remove it again/) });
      expect((await sites()).length).toBe(1);
    });

    it("isn't removed while its router is being added, nor from under a device it was given meanwhile", async () => {
      await db.query(`UPDATE remote_sites SET adding_since = now() WHERE id = $1`, [siteId]);
      const busy = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect([busy.status, busy.body.code]).toEqual([409, 'being_added']);
      expect(mockWrites).toEqual([]);

      // The add ends while the peer is coming off.
      await db.query(`UPDATE remote_sites SET adding_since = NULL WHERE id = $1`, [siteId]);
      let dev = 0;
      mockGuardMeanwhile = async () => {
        dev = (await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('rtr', '10.255.0.3', 'a', 'x') RETURNING id`))!.id;
        await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      };
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.body).toMatchObject({ device_removed: false, follow_up_failed: true, message: expect.stringMatching(/added as a device meanwhile/) });
      expect((await sites()).map((s) => s.device_id)).toEqual([dev]);
      mockGuardMeanwhile = null;
      expect((await request(app).delete(`/api/remote-sites/${siteId}`)).body).toMatchObject({ device_removed: true });
      expect(await sites()).toEqual([]);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toEqual([]);
    });

    it('refuses when the peer changed while Change Guard was starting', async () => {
      mockGuardMeanwhile = async () => { peer().comment = 'now the office'; };
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'peer_changed', error: `hub-chr's peer for branch has changed since it was added, so it is left alone. `
        + `The peer's comment is now "now the office", not "mtm-remote-site:${siteId}". Remove or fix it on the hub (Network Services → WireGuard), then remove the site again.` });
      expect(mockWrites).toEqual([]);
      expect((await sites()).length).toBe(1);
    });

    it('previews removing a site whose peer is gone, keeping it and its device', async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      mockRouters.get(id.hub)!.peers = mockRouters.get(id.hub)!.peers.filter((p) => p['public-key'] !== siteKey);
      const res = await request(app).delete(`/api/remote-sites/${siteId}`).set('X-Preview-Changes', '1');
      expect(res.status).toBe(200);
      expect(mockWrites).toEqual([]);
      expect((await sites()).map((s) => s.device_id)).toEqual([dev]);
      expect(await db.query(`SELECT id FROM devices WHERE id = $1`, [dev])).toHaveLength(1);
    });

    it('reports a refusal from another table as itself, not as a remote site', async () => {
      const other = (await one<{ id: number }>(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted) VALUES ('x', '192.0.2.9', 'a', 'x') RETURNING id`))!.id;
      await db.query(`CREATE TABLE fk_probe (device_id INTEGER REFERENCES devices(id))`);
      try {
        await db.query(`INSERT INTO fk_probe VALUES ($1)`, [other]);
        const res = await request(app).delete(`/api/devices/${other}`);
        expect(res.status).toBe(500);
        expect(res.body.code).toBeUndefined();
      } finally {
        await db.query(`DROP TABLE fk_probe`);
      }
    });

    it("leaves a peer someone changed, and the site with it", async () => {
      peer().comment = 'now the office';
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'peer_changed', error: `hub-chr's peer for branch has changed since it was added, so it is left alone. `
        + `The peer's comment is now "now the office", not "mtm-remote-site:${siteId}". Remove or fix it on the hub (Network Services → WireGuard), then remove the site again.` });
      expect(mockWrites).toEqual([]);
      expect((await sites()).length).toBe(1);
    });

    it('just forgets a site whose peer is already gone', async () => {
      mockRouters.get(id.hub)!.peers = mockRouters.get(id.hub)!.peers.filter((p) => p['public-key'] !== siteKey);
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.body).toMatchObject({ peer: 'missing', device_removed: false });
      expect(mockWrites).toEqual([]);
      expect(await sites()).toEqual([]);
    });

    it("says so when the hub can't be read, and keeps the site", async () => {
      mockRouters.get(id.hub)!.down = true;
      const res = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect(res.status).toBe(502);
      expect(res.body.error).toBe("Couldn't read hub-chr to remove the site's peer: connection timed out");
      expect((await sites()).length).toBe(1);
    });

    it('lists the site to those who can see its hub', async () => {
      currentUser = viewer();
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({ id: siteId, name: 'branch', hub_name: 'hub-chr', device_name: null, has_device: false })]);
      currentUser = { userId: 5, username: 'sb', siteRoles: { [id.B]: 'operator' } };
      expect((await request(app).get('/api/remote-sites')).body).toEqual([]);
      // The same answer for a site it can't see as for one that doesn't exist.
      for (const missing of [siteId, 999999]) {
        const res = await request(app).get(`/api/remote-sites/${missing}/status`);
        expect([res.status, res.body]).toEqual([404, { error: 'Remote site not found' }]);
      }
    });

    it("hides a device name from a site the caller can't see", async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('secret-rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.B]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      currentUser = { userId: 7, username: 'sa', siteRoles: { [id.A]: 'viewer' } };
      const hidden = await request(app).get('/api/remote-sites');
      expect(hidden.body).toEqual([expect.objectContaining({ id: siteId, device_id: null, device_name: null, has_device: true })]);
      expect(JSON.stringify(hidden.body)).not.toContain('secret-rtr');
      currentUser = viewer();
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({ id: siteId, device_id: dev, device_name: 'secret-rtr', has_device: true })]);
    });

    it("hides the site router's id in a site's status from an account that can't see its site, as the list does", async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('secret-rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.B]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      peer()['last-handshake'] = '5s';
      currentUser = { userId: 7, username: 'sa', siteRoles: { [id.A]: 'viewer' } };
      const hidden = await request(app).get(`/api/remote-sites/${siteId}/status`);
      expect(hidden.status).toBe(200);
      expect(hidden.body).toMatchObject({ id: siteId, state: 'connected', device_id: null, has_device: true, ready_to_add: false });
      currentUser = viewer();
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body)
        .toMatchObject({ id: siteId, device_id: dev, has_device: true, ready_to_add: false });
    });
  });

  describe('who sees the remote sites (#707)', () => {
    it('is fleet admins only, for every route, unless the setting shares them', async () => {
      const n = (await create({ public_key: key() })).body.remote_site.id;
      const routerId = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('branch-rtr', '10.255.0.3', 'u', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [n, routerId]);
      const all = () => [
        request(app).get('/api/remote-sites'), request(app).get('/api/remote-sites/status'), request(app).get('/api/remote-sites/hubs'),
        request(app).get(`/api/remote-sites/${n}/status`), request(app).put(`/api/remote-sites/${n}/subnets`).send({ subnets: [] }),
        request(app).put(`/api/remote-sites/${n}`).send({ name: 'other' }),
        request(app).delete(`/api/remote-sites/${n}`), create({ public_key: key() }),
      ];
      const siteAdmin = { userId: 4, username: 'sub', role: 'admin', siteRoles: { [id.A]: 'admin' } };
      for (const off of ['off', 'missing']) {
        if (off === 'off') await share(false); else await db.query(`DELETE FROM app_settings WHERE key = 'remote_site_shared'`);
        for (const who of [siteAdmin, operator(), viewer()]) {
          currentUser = who;
          for (const r of await Promise.all(all())) expect([r.status, r.body.code]).toEqual([403, 'remote_sites_admin_only']);
        }
      }
      // Deleting its router or hub doesn't name them either.
      currentUser = siteAdmin;
      for (const d of [routerId, id.hub]) {
        const res = await request(app).delete(`/api/devices/${d}`);
        expect(res.status).toBe(409);
        expect(JSON.stringify(res.body)).not.toMatch(/hub-chr|branch|remote_site_id/);
      }
      currentUser = admin();
      expect((await request(app).get('/api/remote-sites')).body).toHaveLength(1);
      await share(true);
      currentUser = siteAdmin;
      expect((await request(app).get('/api/remote-sites')).body).toHaveLength(1);
    });
  });

  describe('renaming a site (#756)', () => {
    it('changes only the name, by the rules for a new site, and writes nothing to the hub', async () => {
      const made = (await create({ public_key: key() })).body.remote_site;
      const url = `/api/remote-sites/${made.id}`;
      const before = await one(`SELECT * FROM remote_sites WHERE id = $1`, [made.id]);
      const connects = mockConnects;
      mockWrites.length = 0;
      currentUser = operator();
      const res = await request(app).put(url).send({ name: '  Lyon shop  ', hub_endpoint: 'other.example.net' });
      expect([res.status, res.body.remote_site.name]).toEqual([200, 'Lyon shop']);
      expect(await one(`SELECT * FROM remote_sites WHERE id = $1`, [made.id])).toEqual({ ...(before as object), name: 'Lyon shop' });
      // The hub knows the site by its id, so its peer is still the site's.
      expect([mockWrites, mockConnects]).toEqual([[], connects]);
      expect((await request(app).get(`${url}/status`)).body.state).toBe('waiting');
      for (const name of ['', '   ', 'x'.repeat(101), 'a\nb', 7, undefined]) expect((await request(app).put(url).send({ name })).status).toBe(400);
      currentUser = viewer();
      expect((await request(app).put(url).send({ name: 'no' })).status).toBe(403);
      currentUser = { userId: 5, username: 'b', role: 'admin', siteRoles: { [id.B]: 'admin' } };
      expect((await request(app).put(url).send({ name: 'no' })).status).toBe(404);
      currentUser = admin();
      expect((await request(app).put('/api/remote-sites/999999').send({ name: 'no' })).status).toBe(404);
      expect((await sites())[0].name).toBe('Lyon shop');
    });
  });

  describe('the networks behind a site (#711)', () => {
    const LAN = '192.168.62.0/24';
    const siteKey = key();
    const hub = () => mockRouters.get(id.hub)!;
    const peerOf = (k = siteKey) => hub().peers.find((p) => p['public-key'] === k);
    const routes = () => (hub().routes ?? []).map((r) => [r['dst-address'], r.gateway, r['pref-src'], r.comment]);
    const stored = async (n: number) => (await one<{ lan_subnets: string[] }>(`SELECT lan_subnets FROM remote_sites WHERE id = $1`, [n]))!.lan_subnets;
    const put = (n: number, subnets: unknown) => request(app).put(`/api/remote-sites/${n}/subnets`).send({ subnets });

    it('makes a site with its subnets: allowed on the peer, routed, and in the script', async () => {
      const res = await create({ public_key: siteKey, subnets: [LAN, '172.20.0.0/16'] });
      expect(res.status).toBe(200);
      const n = res.body.remote_site.id;
      expect(res.body).toMatchObject({ remote_site: { subnets: [LAN, '172.20.0.0/16'] }, script: { subnets: [LAN, '172.20.0.0/16'] } });
      expect(peerOf()!['allowed-address']).toBe(`10.255.0.3/32,${LAN},172.20.0.0/16`);
      expect(routes()).toEqual([[LAN, 'wg-sites', '10.255.0.1', `mtm-remote-site:${n}`], ['172.20.0.0/16', 'wg-sites', '10.255.0.1', `mtm-remote-site:${n}`]]);
      expect((await request(app).get(`/api/remote-sites/${n}/status`)).body.state).toBe('waiting');
    });

    it('refuses networks the hub cannot send to one site, before anything is written', async () => {
      await create({ public_key: siteKey, subnets: [LAN] });
      hub().addresses.push({ '.id': '*3', address: '192.168.0.1/24', interface: 'bridge', disabled: 'false' });
      hub().routes!.push({ '.id': '*x', 'dst-address': '10.50.0.0/16', gateway: '192.168.0.9', comment: '' });
      mockWrites.length = 0;
      const cases: [unknown, number, string][] = [
        [['192.168.62.1/24'], 400, 'Did you mean'], [['8.8.8.0/24'], 400, 'private'],
        [['10.255.0.0/24'], 409, 'tunnel subnet'], [['192.168.0.0/24'], 409, 'a network hub-chr is on itself'],
        [['192.168.62.0/25'], 409, 'already behind the remote site branch'], [['10.50.0.0/16'], 409, 'already has a route to 10.50.0.0/16, by 192.168.0.9'],
      ];
      for (const [subnets, status, error] of cases) {
        const res = await create({ public_key: key(), name: 'two', subnets });
        expect([res.status, res.body.error]).toEqual([status, expect.stringContaining(error)]);
      }
      expect(mockWrites).toEqual([]);
      expect(await sites()).toHaveLength(1);
    });

    it('keeps no half site when a route is refused', async () => {
      hub().refuseRoute = true;
      const res = await create({ public_key: siteKey, subnets: [LAN] });
      expect(res.status).toBe(500);
      expect(peerOf()).toBeUndefined();
      expect(await sites()).toEqual([]);
    });

    it('changes the subnets of a site, says when nothing changes, and takes the routes off with it', async () => {
      const n = (await create({ public_key: siteKey })).body.remote_site.id;
      expect((await put(n, [LAN])).body).toMatchObject({ changed: true, message: `hub-chr now sends ${LAN} to branch.`, remote_site: { subnets: [LAN] } });
      expect(peerOf()!['allowed-address']).toBe(`10.255.0.3/32,${LAN}`);
      mockWrites.length = 0;
      expect((await put(n, [LAN])).body).toMatchObject({ changed: false });
      expect(mockWrites).toEqual([]);
      // A route taken off by hand is put back by saving again.
      hub().routes = [];
      expect((await put(n, [LAN])).body.changed).toBe(true);
      expect(routes()).toHaveLength(1);
      expect((await put(n, ['172.20.0.0/16'])).status).toBe(200);
      expect(routes().map((r) => r[0])).toEqual(['172.20.0.0/16']);
      expect(await stored(n)).toEqual(['172.20.0.0/16']);
      expect((await request(app).delete(`/api/remote-sites/${n}`)).body).toMatchObject({ peer: 'removed' });
      expect([routes(), peerOf(), await sites()]).toEqual([[], undefined, []]);
    });

    it('takes in a network someone added to the peer by hand, with their route, and nothing it is not told of', async () => {
      const n = (await create({ public_key: siteKey })).body.remote_site.id;
      peerOf()!['allowed-address'] = `10.255.0.3/32,${LAN}`;
      hub().routes = [{ '.id': '*h', 'dst-address': LAN, gateway: 'wg-sites' }];
      expect((await request(app).get(`/api/remote-sites/${n}/status`)).body).toMatchObject({ state: 'changed', suggested_subnets: [LAN] });
      const left = await put(n, ['172.20.0.0/16']);
      expect([left.status, left.body.code]).toEqual([409, 'peer_changed']);
      expect((await put(n, [LAN])).status).toBe(200);
      expect(hub().routes).toEqual([{ '.id': '*h', 'dst-address': LAN, gateway: 'wg-sites', comment: `mtm-remote-site:${n}` }]);
      expect((await request(app).get(`/api/remote-sites/${n}/status`)).body.state).toBe('waiting');
      // Any other change is still left alone.
      peerOf()!.comment = 'mine now';
      expect((await put(n, [])).body.code).toBe('peer_changed');
    });

    it('puts the record back when Change Guard or the hub does, and writes nothing in a preview', async () => {
      const n = (await create({ public_key: siteKey })).body.remote_site.id;
      mockWrites.length = 0;
      const preview = await request(app).put(`/api/remote-sites/${n}/subnets`).set('X-Preview-Changes', '1').send({ subnets: [LAN] });
      expect(preview.body.preview.steps).toEqual([
        expect.objectContaining({ path: '/interface/wireguard/peers', params: expect.objectContaining({ 'allowed-address': `10.255.0.3/32,${LAN}` }) }),
        expect.objectContaining({ action: 'add', path: '/ip/route', params: expect.objectContaining({ 'dst-address': LAN, gateway: 'wg-sites' }) }),
      ]);
      expect([mockWrites, await stored(n)]).toEqual([[], []]);
      mockGuard = 'revert';
      expect((await put(n, [LAN])).body).toMatchObject({ changed: false, remote_site: { subnets: [] } });
      expect(await stored(n)).toEqual([]);
      mockGuard = 'apply';
      peerOf()!['allowed-address'] = '10.255.0.3/32';
      hub().routes = [];
      hub().refuseRoute = true;
      expect((await put(n, [LAN])).status).toBe(500);
      expect([peerOf()!['allowed-address'], routes(), await stored(n)]).toEqual(['10.255.0.3/32', [], []]);
    });

    it('is for operators on the hub, not viewers', async () => {
      const n = (await create({ public_key: siteKey })).body.remote_site.id;
      currentUser = viewer();
      expect((await put(n, [LAN])).status).toBe(403);
    });

    it('counts the devices behind it, and says when a change cuts them off', async () => {
      const n = (await create({ public_key: siteKey, subnets: [LAN] })).body.remote_site.id;
      const jump = (await one<{ id: number }>(`INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id) VALUES ('h', '203.0.113.10', 'u', 'x', $1) RETURNING id`, [id.hub]))!.id;
      await db.query(`INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, jump_host_id) VALUES ('sw', '192.168.62.5', 'u', 'x', $1)`, [jump]);
      expect((await request(app).get('/api/remote-sites')).body[0]).toMatchObject({ devices_behind: 1, subnets: [LAN] });
      expect((await put(n, [])).body.warnings).toEqual([`1 device is reached at an address in ${LAN}, and won't be any more.`]);
    });

    it('takes a router added at its own address as the site\'s, by its tunnel address', async () => {
      const n = (await create({ public_key: siteKey, subnets: [LAN] })).body.remote_site;
      const jump = (await one<{ id: number }>(`INSERT INTO jump_hosts (name, host, username, password_encrypted, device_id) VALUES ('h', '203.0.113.10', 'u', 'x', $1) RETURNING id`, [id.hub]))!.id;
      const add = async (name: string, address: string, via: number | null, tunnel: string | null) => (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, jump_host_id, ip_addresses_jsonb) VALUES ($1, $2, 'u', 'x', $3, $4::jsonb) RETURNING id`,
        [name, address, via, tunnel && JSON.stringify([{ address: tunnel, interface: 'mtm-hub' }])]))!.id;
      await add('switch', '192.168.62.5', jump, null);
      await add('elsewhere', '192.168.62.9', null, n.tunnel_address); // not through the hub
      const router = await add('gw', '192.168.62.1', jump, n.tunnel_address);
      mockRouters.set(router, { ...hubRouter(), interfaces: [{ '.id': '*1', name: 'mtm-hub', 'public-key': siteKey }] });
      // Somebody's switch that put the address on itself, and has a key of its own.
      const impostor = await add('impostor', '192.168.62.7', jump, n.tunnel_address);
      mockRouters.set(impostor, { ...hubRouter(), interfaces: [{ '.id': '*1', name: 'mtm-hub', 'public-key': key() }] });
      const listed = async () => (await request(app).get('/api/remote-sites')).body[0];
      expect(await listed()).toMatchObject({ has_device: false, devices_behind: 3 }); // it hasn't connected yet
      await db.query(`UPDATE remote_sites SET first_connected_at = now() WHERE id = $1`, [n.id]);
      expect(await listed()).toMatchObject({ device_id: router, device_name: 'gw', has_device: true, jump_host_id: jump, devices_behind: 2 });
    });

    it('keeps whether NetFlow goes through the tunnel, and names the collector', async () => {
      const n = (await create({ public_key: siteKey })).body.remote_site.id;
      const url = `/api/remote-sites/${n}/netflow`;
      await db.query(`UPDATE app_settings SET value = '"203.0.113.40"' WHERE key = 'netflow_collector_address'`);
      expect((await request(app).get(url)).body).toEqual({ enabled: false, collector: { address: '203.0.113.40', port: 2055 } });
      expect((await request(app).put(url).send({ enabled: 'yes' })).status).toBe(400);
      expect((await request(app).put(url).send({ enabled: true })).body.enabled).toBe(true);
      expect((await request(app).get(url)).body.enabled).toBe(true);
      await db.query(`UPDATE app_settings SET value = '""' WHERE key = 'netflow_collector_address'`);
      expect((await request(app).get(url)).body.collector).toBeNull();
      currentUser = viewer();
      expect((await request(app).put(url).send({ enabled: false })).status).toBe(403);
    });

    it('takes the routes off with an expired site, even when its peer is already gone', async () => {
      const { sweepRemoteSites } = require('../../services/remoteSiteExpiry') as typeof import('../../services/remoteSiteExpiry');
      for (const byHand of [false, true]) {
        const n = (await create({ public_key: byHand ? key() : siteKey, name: `x${byHand}`, subnets: [LAN] })).body.remote_site.id;
        if (byHand) hub().peers = hub().peers.filter((p) => p.comment !== `mtm-remote-site:${n}`);
        await db.query(`UPDATE remote_sites SET created_at = now() - interval '2 days' WHERE id = $1`, [n]);
        expect((await sweepRemoteSites()).expired).toEqual([n]);
        expect(routes()).toEqual([]);
      }
    });
  });

  describe('GET /status (every listed site at once)', () => {
    const siteKey = key();
    const shopKey = key();
    let siteId = 0;
    let shopId = 0;
    const statusOf = (body: { id: number }[], sid: number) => body.find((e) => e.id === sid);
    beforeEach(async () => {
      siteId = (await create({ public_key: siteKey })).body.remote_site.id;
      shopId = (await create({ public_key: shopKey, name: 'shop' })).body.remote_site.id;
      // The writes drop the hub's cached reads once answered; wait until that has landed.
      for (let i = 0; i < 100; i++) {
        if (!(await one(`SELECT 1 FROM device_live_cache WHERE device_id = $1`, [id.hub]))) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      mockPeerReads.clear();
      mockWrites.length = 0;
    });

    it('only GET answers on the status path; other methods find no site there', async () => {
      expect((await request(app).delete('/api/remote-sites/status')).status).toBe(404);
      expect((await request(app).post('/api/remote-sites/status/add').send({})).status).toBe(404);
    });

    it("reads each hub's peers once for all its sites, and answers again from what it read", async () => {
      currentUser = viewer();
      Object.assign(mockRouters.get(id.hub)!.peers.find((p) => p['public-key'] === siteKey)!, { 'last-handshake': '12s' });
      const res = await request(app).get('/api/remote-sites/status');
      expect(res.status).toBe(200);
      expect(mockPeerReads.get(id.hub)).toBe(1);
      expect(res.body).toHaveLength(2);
      expect(statusOf(res.body, siteId)).toEqual({
        id: siteId, hub_device_id: id.hub, fetched_at: expect.any(String), refreshing: false, error: null,
        status: { id: siteId, state: 'connected', reason: null, last_handshake_sec: 12, rx_bytes: null, tx_bytes: null, endpoint: null, suggested_subnets: null,
          device_id: null, has_device: false, ready_to_add: true, expiry_failing: false, expiry_failing_reason: null },
      });
      expect(statusOf(res.body, shopId)).toMatchObject({ status: { id: shopId, state: 'waiting', has_device: false, ready_to_add: false } });
      await request(app).get('/api/remote-sites/status');
      expect(mockPeerReads.get(id.hub)).toBe(1);
    });

    it('keeps no preshared or private key in what it keeps', async () => {
      Object.assign(mockRouters.get(id.hub)!.peers[0], { 'preshared-key': 'PSK-SECRET', 'private-key': 'PEER-PRIVATE' });
      const res = await request(app).get('/api/remote-sites/status');
      expect(res.status).toBe(200);
      const cached = await db.query(`SELECT data FROM device_live_cache WHERE device_id = $1`, [id.hub]);
      expect(JSON.stringify([res.body, cached])).not.toMatch(/PSK-SECRET|PEER-PRIVATE/);
    });

    it('narrows to one hub, and refuses a hub that is not an id', async () => {
      expect((await request(app).get(`/api/remote-sites/status?hub=${id.hub}`)).body.map((e: { id: number }) => e.id).sort())
        .toEqual([siteId, shopId].sort());
      expect((await request(app).get('/api/remote-sites/status?hub=999999')).body).toEqual([]);
      const bad = await request(app).get('/api/remote-sites/status?hub=abc');
      expect([bad.status, bad.body]).toEqual([400, { error: 'hub must be the id of a hub router.' }]);
    });

    it("lists only the sites the account can see, hiding a router whose site it can't see", async () => {
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('secret-rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.B]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2 WHERE id = $1`, [siteId, dev]);
      currentUser = { userId: 7, username: 'sa', siteRoles: { [id.A]: 'viewer' } };
      const hidden = await request(app).get('/api/remote-sites/status');
      expect(statusOf(hidden.body, siteId)).toMatchObject({ status: { device_id: null, has_device: true, ready_to_add: false } });
      expect(JSON.stringify(hidden.body)).not.toContain(`"device_id":${dev}`);
      currentUser = viewer();
      expect(statusOf((await request(app).get('/api/remote-sites/status')).body, siteId)).toMatchObject({ status: { device_id: dev, has_device: true } });
      currentUser = { userId: 5, username: 'sb', siteRoles: { [id.B]: 'operator' } };
      expect((await request(app).get('/api/remote-sites/status')).body).toEqual([]);
      expect(mockWrites).toEqual([]);
    });

    it("says why when the hub can't be read, with no status", async () => {
      mockRouters.get(id.hub)!.down = true;
      const res = await request(app).get('/api/remote-sites/status');
      expect(res.status).toBe(200);
      expect(statusOf(res.body, siteId)).toEqual({ id: siteId, hub_device_id: id.hub, status: null, fetched_at: null, refreshing: false, error: 'connection timed out' });
    });
  });

  describe('a site that never connects expires (S10); its first connection is an event (S11)', () => {
    const siteKey = key();
    let siteId = 0;
    const peer = () => mockRouters.get(id.hub)!.peers.find((p) => p['public-key'] === siteKey);
    const sweep = () => (require('../../services/remoteSiteExpiry') as typeof import('../../services/remoteSiteExpiry')).sweepRemoteSites();
    const setMinutes = (v: unknown) => db.query(
      `INSERT INTO app_settings (key, value) VALUES ('remote_site_enroll_minutes', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(v)]);
    /** Make the site `minutes` old: the sweep goes by created_at. */
    const age = (minutes: number, sid = siteId) =>
      db.query(`UPDATE remote_sites SET created_at = now() - make_interval(mins => $2) WHERE id = $1`, [sid, minutes]);
    const row = (sid = siteId) => one<{ expired_at: Date | null; first_connected_at: Date | null; expiry_refused: string | null; expired_after_min: number | null }>(
      `SELECT * FROM remote_sites WHERE id = $1`, [sid]);
    const events = () => db.query<{ device_id: number; severity: string; topic: string; message: string }>(
      `SELECT device_id, severity, topic, message FROM events WHERE topic = 'manager,remote-site' ORDER BY id`);
    const removes = () => mockWrites.filter((w) => w.command === '/interface/wireguard/peers/remove');
    const reason = (n: number) => `The script wasn't run within ${n} minutes, so its peer was removed from the hub. Remove the site and start over.`;
    const expiredStatus = (n: number) => ({ id: siteId, state: 'expired', reason: reason(n), last_handshake_sec: null, rx_bytes: null, tx_bytes: null,
      endpoint: null, suggested_subnets: null, device_id: null, has_device: false, ready_to_add: false, expiry_failing: false, expiry_failing_reason: null });
    const connectedEvent = (message: string) => ({ device_id: id.hub, severity: 'info', topic: 'manager,remote-site', message });
    /** Its next try is now: as if the wait after a failed one were over. */
    const due = (sid = siteId) => db.query(`UPDATE remote_sites SET expiry_next_at = now() - interval '1 second' WHERE id = $1`, [sid]);
    /** Its tries so far, and the minutes until the next one (rounded). */
    const tries = async (sid = siteId) => one<{ attempts: number; next_in: number | null }>(
      `SELECT expiry_attempts AS attempts, round(EXTRACT(EPOCH FROM expiry_next_at - now()) / 60)::int AS next_in FROM remote_sites WHERE id = $1`, [sid]);
    /** Anything that reached a hub: logins, peer reads, management tunnel reads. */
    const hubTouches = () => mockConnects + [...mockPeerReads.values()].reduce((a, b) => a + b, 0) + wgPath.readManagementTunnel.mock.calls.length;
    const resetTouches = () => { mockConnects = 0; mockPeerReads.clear(); wgPath.readManagementTunnel.mockClear(); };
    const failing = (n: number) => `It didn't connect in time, but its peer couldn't be removed from the hub yet (${n} tries), so an old script could still connect. Trying again.`;

    beforeEach(async () => {
      await setMinutes(30);
      await db.query(`DELETE FROM events`);
      siteId = (await create({ public_key: siteKey })).body.remote_site.id;
      mockWrites.length = 0;
      mockSafeApplies.length = 0;
      resetTouches();
    });

    it("takes the peer of a site that never connected off the hub through Change Guard once its time is up, keeping the site as expired", async () => {
      await age(29);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(peer()).toBeDefined();
      expect((await row())!.expired_at).toBeNull();

      await age(31);
      await sweep();
      expect(mockSafeApplies).toEqual([{ device: id.hub, kind: 'remote-site.expire', userId: null }]);
      expect(removes()).toEqual([{ device: id.hub, command: '/interface/wireguard/peers/remove', params: { '.id': expect.any(String) } }]);
      expect(mockRouters.get(id.hub)!.peers.map((p) => p['public-key'])).toEqual([LAPTOP_KEY]);
      expect(await row()).toMatchObject({ expired_at: expect.any(Date), expired_after_min: 30, first_connected_at: null, expiry_refused: null });
      expect(await events()).toEqual([{ device_id: id.hub, severity: 'warning', topic: 'manager,remote-site',
        message: "Remote site branch expired: the script wasn't run within 30 minutes, so its peer was removed from hub-chr." }]);

      // Shown as expired everywhere, without reading the hub.
      mockRouters.get(id.hub)!.down = true;
      currentUser = viewer();
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body).toEqual(expiredStatus(30));
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({
        id: siteId, state: 'expired', expired_at: expect.any(String), first_connected_at: null, expiry_refused: null })]);
      expect((await request(app).get('/api/remote-sites/status')).body).toEqual([
        { id: siteId, hub_device_id: id.hub, status: expiredStatus(30), fetched_at: null, refreshing: false, error: null }]);

      // Once: a later sweep leaves it alone.
      mockRouters.get(id.hub)!.down = false;
      await sweep();
      expect(mockSafeApplies).toHaveLength(1);
      expect(await events()).toHaveLength(1);
    });

    it('waits as long as the setting says, says so in the reason, and never expires a site with 0', async () => {
      await setMinutes(0);
      await age(60 * 24 * 30);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect((await row())!.expired_at).toBeNull();
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({ id: siteId, state: null })]);

      await setMinutes(5);
      await age(4);
      await sweep();
      expect(removes()).toEqual([]);
      await age(6);
      await sweep();
      expect(removes()).toHaveLength(1);
      // The reason keeps the time it expired under, whatever the setting says now.
      await setMinutes(60);
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body).toEqual(expiredStatus(5));
    });

    it('never expires a site that has connected, or whose router was added, and records the first connection once', async () => {
      Object.assign(peer()!, { 'last-handshake': '40s', 'current-endpoint-address': '198.51.100.7', 'current-endpoint-port': '41820' });
      await age(31);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, first_connected_at: expect.any(Date) });
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr from 198.51.100.7:41820.')]);

      // Offline since (no handshake now): still never expired, and no second event.
      delete peer()!['last-handshake'];
      await age(600);
      await sweep();
      await request(app).get(`/api/remote-sites/${siteId}/status`);
      expect(mockSafeApplies).toEqual([]);
      expect(peer()).toBeDefined();
      expect(await events()).toHaveLength(1);

      // A site whose router was added connected, whatever was recorded.
      const dev = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, site_id) VALUES ('rtr', '10.255.0.3', 'a', 'x', $1) RETURNING id`, [id.A]))!.id;
      await db.query(`UPDATE remote_sites SET device_id = $2, first_connected_at = NULL WHERE id = $1`, [siteId, dev]);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null });
    });

    it('records the first connection when its status is read, once', async () => {
      await request(app).get(`/api/remote-sites/${siteId}/status`);
      expect(await events()).toEqual([]);
      Object.assign(peer()!, { 'last-handshake': '12s', 'current-endpoint-address': '198.51.100.7', 'current-endpoint-port': '41820' });
      currentUser = viewer();
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body.state).toBe('connected');
      await request(app).get(`/api/remote-sites/${siteId}/status`);
      await request(app).get('/api/remote-sites/status');
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr from 198.51.100.7:41820.')]);
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({ id: siteId, first_connected_at: expect.any(String) })]);
    });

    it('records the first connection the list of statuses sees, even an old handshake', async () => {
      peer()!['last-handshake'] = '3m';
      currentUser = viewer();
      const res = await request(app).get('/api/remote-sites/status');
      expect(res.body[0].status.state).toBe('waiting');
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr.')]);
    });

    it("tries a hub it can't reach again on the next sweep, without holding up sites on other hubs", async () => {
      const hub2 = (await one<{ id: number }>(
        `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, device_type, site_id, status)
         VALUES ('hub-two', '203.0.113.20', 8729, 'mtm', $1, 'router', $2, 'online') RETURNING id`, [crypto.encrypt('x'), id.A]))!.id;
      mockRouters.set(hub2, hubRouter());
      const twoId = (await create({ hub_device_id: hub2, public_key: key(), name: 'two' })).body.remote_site.id;
      await age(31);
      await age(31, twoId);
      mockRouters.get(id.hub)!.down = true;
      mockSafeApplies.length = 0;
      await sweep();
      expect(mockSafeApplies).toEqual([{ device: hub2, kind: 'remote-site.expire', userId: null }]);
      expect(await row(twoId)).toMatchObject({ expired_at: expect.any(Date) });
      expect((await row())!.expired_at).toBeNull();

      mockRouters.get(id.hub)!.down = false;
      await due();
      await sweep();
      expect(await row()).toMatchObject({ expired_at: expect.any(Date) });
      expect(peer()).toBeUndefined();
    });

    it('expires a site only once Change Guard confirms its peer is gone for good', async () => {
      await age(31);
      // Run, but not confirmed (Change Guard off, or it couldn't arm): tried again later.
      const before = { ...peer()! };
      mockGuard = 'unconfirmed';
      await sweep();
      expect(mockSafeApplies).toHaveLength(1);
      expect(await row()).toMatchObject({ expired_at: null });
      expect(await tries()).toEqual({ attempts: 1, next_in: 2 });
      expect(await events()).toEqual([]);

      // Confirmed, but its revert may still fire and bring the peer back.
      mockRouters.get(id.hub)!.peers.push(before);
      await due();
      mockGuard = 'uncertain';
      await sweep();
      expect(mockSafeApplies).toHaveLength(2);
      expect(await row()).toMatchObject({ expired_at: null });
      expect(await tries()).toEqual({ attempts: 2, next_in: 4 });

      // Its peer is gone when it is next tried: now it expires.
      await due();
      mockGuard = 'apply';
      await sweep();
      expect(await row()).toMatchObject({ expired_at: expect.any(Date) });
      expect(await tries()).toEqual({ attempts: 0, next_in: null });
    });

    it("waits longer after each failed try, says so once it keeps failing, and doesn't touch the hub meanwhile", async () => {
      await age(31);
      const before = { ...peer()! };
      const listed = async () => (await request(app).get('/api/remote-sites')).body[0];
      // The hub can't be read.
      mockRouters.get(id.hub)!.down = true;
      await sweep();
      expect(await tries()).toEqual({ attempts: 1, next_in: 2 });
      // Not again until then.
      mockRouters.get(id.hub)!.down = false;
      resetTouches();
      await sweep();
      expect(hubTouches()).toBe(0);
      expect(await tries()).toEqual({ attempts: 1, next_in: 2 });

      // Change Guard refuses.
      await due();
      mockGuard = 'refuse';
      await sweep();
      expect(await tries()).toEqual({ attempts: 2, next_in: 4 });
      expect(await listed()).toMatchObject({ expiry_failing: false, expiry_failing_reason: null });
      expect(await events()).toEqual([]);

      // Change Guard puts the hub back: a third failed try is said, once.
      await due();
      mockGuard = 'revert';
      await sweep();
      mockRouters.get(id.hub)!.peers.push({ ...before });
      expect(await tries()).toEqual({ attempts: 3, next_in: 8 });
      const warned = { device_id: id.hub, severity: 'warning', topic: 'manager,remote-site',
        message: "Remote site branch didn't connect in time, but its peer couldn't be removed from hub-chr after 3 tries "
          + '(Change Guard is putting hub-chr back as it was). Trying again; until then an old script can still connect.' };
      expect(await events()).toEqual([warned]);
      currentUser = viewer();
      expect(await listed()).toMatchObject({ expiry_failing: true, expiry_failing_reason: failing(3), state: null });
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body).toMatchObject({
        state: 'waiting', expiry_failing: true, expiry_failing_reason: failing(3) });
      expect((await request(app).get('/api/remote-sites/status')).body[0].status).toMatchObject({ expiry_failing: true, expiry_failing_reason: failing(3) });

      // Run but not confirmed: one more try, no second event.
      await due();
      mockGuard = 'unconfirmed';
      await sweep();
      mockRouters.get(id.hub)!.peers.push({ ...before });
      expect(await tries()).toEqual({ attempts: 4, next_in: 16 });
      expect(await events()).toEqual([warned]);

      // An hour at most between tries.
      await db.query(`UPDATE remote_sites SET expiry_attempts = 9 WHERE id = $1`, [siteId]);
      await due();
      mockGuard = 'refuse';
      await sweep();
      expect(await tries()).toEqual({ attempts: 10, next_in: 60 });

      await due();
      mockGuard = 'apply';
      await sweep();
      expect(await row()).toMatchObject({ expired_at: expect.any(Date) });
      expect(await listed()).toMatchObject({ state: 'expired', expiry_failing: false, expiry_failing_reason: null });
    });

    it('reaches no hub when no site is due or waiting: none to expire, tried too recently, refused or connected', async () => {
      const touched = async () => { resetTouches(); await sweep(); return hubTouches(); };
      await setMinutes(0);
      await age(60 * 24 * 30);
      expect(await touched()).toBe(0);

      // Its time not up: the hub's peers are looked at once, then not again within 5 minutes.
      await setMinutes(30);
      await age(29);
      expect(await touched()).toBeGreaterThan(0);
      expect(await touched()).toBe(0);

      await age(31);
      await db.query(`UPDATE remote_sites SET expiry_next_at = now() + interval '1 minute' WHERE id = $1`, [siteId]);
      expect(await touched()).toBe(0);

      await db.query(`UPDATE remote_sites SET expiry_next_at = now() + interval '59 minutes', expiry_refused = 'management_tunnel' WHERE id = $1`, [siteId]);
      expect(await touched()).toBe(0);

      await db.query(`UPDATE remote_sites SET expiry_refused = NULL, expiry_next_at = NULL, first_connected_at = now() WHERE id = $1`, [siteId]);
      expect(await touched()).toBe(0);
      expect(mockSafeApplies).toEqual([]);
      expect((await row())!.expired_at).toBeNull();

      // Due once more: then the hub is read.
      await db.query(`UPDATE remote_sites SET first_connected_at = NULL WHERE id = $1`, [siteId]);
      expect(await touched()).toBeGreaterThan(0);
      expect(await row()).toMatchObject({ expired_at: expect.any(Date) });
    });

    it('reaches a few hubs at a time', async () => {
      const { FLEET_ACTION_CONCURRENCY } = require('../../utils/concurrency') as typeof import('../../utils/concurrency');
      const ids: number[] = [];
      for (let i = 0; i < FLEET_ACTION_CONCURRENCY + 3; i++) {
        const hub = (await one<{ id: number }>(
          `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, device_type, site_id, status)
           VALUES ($1, $2, 8729, 'mtm', $3, 'router', $4, 'online') RETURNING id`, [`hub-${i}`, `203.0.113.${50 + i}`, crypto.encrypt('x'), id.A]))!.id;
        mockRouters.set(hub, hubRouter());
        ids.push((await create({ hub_device_id: hub, public_key: key(), name: `s${i}` })).body.remote_site.id);
      }
      await db.query(`UPDATE remote_sites SET created_at = now() - interval '31 minutes'`);
      // Every peer read waits at a gate until FLEET_ACTION_CONCURRENCY are in flight.
      let now = 0;
      let most = 0;
      let started = 0;
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let full!: () => void;
      const filled = new Promise<void>((r) => { full = r; });
      mockOnPeerRead = async () => {
        started++;
        most = Math.max(most, ++now);
        if (now === FLEET_ACTION_CONCURRENCY) full();
        await gate;
        now--;
      };
      const swept = sweep();
      await filled;
      // Let anything else that would start, start.
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      expect([started, most]).toEqual([FLEET_ACTION_CONCURRENCY, FLEET_ACTION_CONCURRENCY]);
      release();
      await swept;
      expect(most).toBe(FLEET_ACTION_CONCURRENCY);
      expect(started).toBeGreaterThan(FLEET_ACTION_CONCURRENCY);
      for (const sid of [siteId, ...ids]) expect(await row(sid)).toMatchObject({ expired_at: expect.any(Date) });
    });

    it('leaves a peer someone changed, and marks the site so', async () => {
      peer()!.comment = 'now the office';
      await age(31);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(mockWrites).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });
      expect((await request(app).get('/api/remote-sites')).body).toEqual([expect.objectContaining({ id: siteId, state: null, expiry_refused: 'peer_changed' })]);
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body.state).toBe('changed');

      // Not tried again, without a look at the hub.
      peer()!.comment = `mtm-remote-site:${siteId}`;
      resetTouches();
      await sweep();
      expect(hubTouches()).toBe(0);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });
      // Its status, read once it is put right on the hub, clears the mark: then it expires as usual.
      expect((await request(app).get(`/api/remote-sites/${siteId}/status`)).body.state).toBe('waiting');
      expect(await row()).toMatchObject({ expiry_refused: null });
      await sweep();
      expect(await row()).toMatchObject({ expired_at: expect.any(Date), expiry_refused: null });
    });

    it('leaves the peer when it changed, or the site connected, while Change Guard was starting', async () => {
      await age(31);
      mockGuardMeanwhile = async () => { peer()!.comment = 'now the office'; };
      await sweep();
      expect(removes()).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });

      peer()!.comment = `mtm-remote-site:${siteId}`;
      await request(app).get('/api/remote-sites/status');
      mockGuardMeanwhile = async () => { peer()!['last-handshake'] = '2s'; };
      await sweep();
      expect(removes()).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, first_connected_at: expect.any(Date) });
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr.')]);
    });

    it('expires a site whose peer is already gone from the hub, writing nothing', async () => {
      mockRouters.get(id.hub)!.peers = mockRouters.get(id.hub)!.peers.filter((p) => p['public-key'] !== siteKey);
      await age(31);
      await sweep();
      expect(mockWrites).toEqual([]);
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: expect.any(Date) });
    });

    it('leaves a peer on the tunnel the manager reaches the hub through (#205)', async () => {
      wgPath.readManagementTunnel.mockImplementation(async () => ({
        interface: 'wg-sites', interfaceId: '*1', via: 'address', peerIds: ['*A'], peerCertain: true,
        interfacePeerIds: ['*A', peer()!['.id']], managerIp: '10.255.0.2', reason: 'The manager reaches this device through WireGuard.',
      }));
      await age(31);
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(mockWrites).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'management_tunnel' });
      expect(await tries()).toEqual({ attempts: 0, next_in: 60 });

      // Looked at again an hour later: still on that tunnel, so left again, for another hour.
      await due();
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'management_tunnel' });
      expect(await tries()).toEqual({ attempts: 0, next_in: 60 });
    });

    it('looks at a site whose peer it left alone again an hour later: expires it once its peer is back as added (R1-002)', async () => {
      peer()!.comment = 'now the office';
      await age(31);
      await sweep();
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });
      expect(await tries()).toEqual({ attempts: 0, next_in: 60 });

      peer()!.comment = `mtm-remote-site:${siteId}`;
      await due();
      await sweep();
      expect(removes()).toHaveLength(1);
      expect(peer()).toBeUndefined();
      expect(await row()).toMatchObject({ expired_at: expect.any(Date), expiry_refused: null });
    });

    it('expires a site it left alone once its peer was removed by hand, writing nothing (R1-002)', async () => {
      peer()!.comment = 'now the office';
      await age(31);
      await sweep();
      mockRouters.get(id.hub)!.peers = mockRouters.get(id.hub)!.peers.filter((p) => p['public-key'] !== siteKey);
      await due();
      await sweep();
      expect(mockWrites).toEqual([]);
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: expect.any(Date), expiry_refused: null });
    });

    it('leaves a peer still changed an hour later, for another hour, without counting it as a failed try (R1-002, R3-004)', async () => {
      // Failing before the peer was changed: three tries the hub couldn't be read.
      await age(31);
      await db.query(`UPDATE remote_sites SET expiry_attempts = 3 WHERE id = $1`, [siteId]);
      expect((await request(app).get('/api/remote-sites')).body[0]).toMatchObject({ expiry_failing: true });
      peer()!.comment = 'now the office';
      await due();
      await sweep();
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });
      expect(await tries()).toEqual({ attempts: 0, next_in: 60 });
      // Left alone isn't "trying again".
      expect((await request(app).get('/api/remote-sites')).body[0]).toMatchObject({ expiry_failing: false, expiry_failing_reason: null });

      await due();
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(mockWrites).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, expiry_refused: 'peer_changed' });
      expect(await tries()).toEqual({ attempts: 0, next_in: 60 });
      expect(await events()).toEqual([]);
    });

    it('shows a site left alone as not failing, even with failed tries counted (R3-004)', async () => {
      await age(31);
      await db.query(`UPDATE remote_sites SET expiry_attempts = 5, expiry_refused = 'peer_changed' WHERE id = $1`, [siteId]);
      expect((await request(app).get('/api/remote-sites')).body[0]).toMatchObject({ expiry_failing: false, expiry_failing_reason: null });
    });

    it('waits an hour at most between tries, however many failed (R3-001)', async () => {
      await age(31);
      await db.query(`UPDATE remote_sites SET expiry_attempts = 2000 WHERE id = $1`, [siteId]);
      mockGuard = 'refuse';
      await sweep();
      expect(await tries()).toEqual({ attempts: 2001, next_in: 60 });
    });

    it("doesn't try again before Change Guard's revert may have fired (R1-003)", async () => {
      await age(31);
      const before = { ...peer()! };
      mockGuard = 'uncertain';
      mockRevertMayFireInMs = 10 * 60_000;
      await sweep();
      mockRouters.get(id.hub)!.peers.push(before);
      // Its revert may fire in 10 minutes: the next try a minute after that, not in 2.
      expect(await tries()).toEqual({ attempts: 1, next_in: 11 });
    });

    it('never expires a site the hub has ever had a handshake from, however long ago (R3-002)', async () => {
      await age(31);
      // RouterOS 6 prints a long time as weeks and days, then a clock.
      peer()!['last-handshake'] = '1w2d03:04:05';
      await sweep();
      expect(mockSafeApplies).toEqual([]);
      expect(await row()).toMatchObject({ expired_at: null, first_connected_at: expect.any(Date) });
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr.')]);
    });

    it("records a waiting site's first connection with nobody watching, from the hubs' shared peer cache every 5 minutes at most (R3-002, S11)", async () => {
      const touched = async () => { resetTouches(); await sweep(); return hubTouches(); };
      await age(5);
      expect(await touched()).toBeGreaterThan(0);
      expect(await events()).toEqual([]);

      Object.assign(peer()!, { 'last-handshake': '20s', 'current-endpoint-address': '198.51.100.7', 'current-endpoint-port': '41820' });
      // Looked at within 5 minutes: not again yet.
      expect(await touched()).toBe(0);
      expect(await events()).toEqual([]);

      await db.query(`UPDATE device_live_cache SET fetched_at = fetched_at - interval '5 minutes' WHERE device_id = $1`, [id.hub]);
      expect(await touched()).toBeGreaterThan(0);
      expect(await row()).toMatchObject({ expired_at: null, first_connected_at: expect.any(Date) });
      expect(await events()).toEqual([connectedEvent('Remote site branch connected to hub-chr from 198.51.100.7:41820.')]);
      expect(mockSafeApplies).toEqual([]);

      // Connected now, so none is waiting: the hub isn't reached any more.
      await db.query(`UPDATE device_live_cache SET fetched_at = fetched_at - interval '5 minutes' WHERE device_id = $1`, [id.hub]);
      expect(await touched()).toBe(0);
    });

    it("won't add an expired site's router, and just forgets the site when it is removed", async () => {
      await age(31);
      await sweep();
      mockWrites.length = 0;
      // Neither reads the hub: its peer is already gone.
      mockRouters.get(id.hub)!.down = true;
      const add = await request(app).post(`/api/remote-sites/${siteId}/add`).send({ api_username: 'admin', api_password: 'site-pass' });
      expect([add.status, add.body]).toEqual([409, { error: reason(30), code: 'expired', state: 'expired' }]);
      expect(mockLogins).toEqual([]);

      const preview = await request(app).delete(`/api/remote-sites/${siteId}`).set('X-Preview-Changes', '1');
      expect(preview.status).toBe(200);
      expect((await sites()).length).toBe(1);
      const del = await request(app).delete(`/api/remote-sites/${siteId}`);
      expect([del.status, del.body]).toEqual([200, { message: 'branch is removed. Its peer was already taken off hub-chr when it expired.', peer: 'expired', device_removed: false }]);
      expect(await sites()).toEqual([]);
      expect(mockWrites).toEqual([]);
    });
  });
});
