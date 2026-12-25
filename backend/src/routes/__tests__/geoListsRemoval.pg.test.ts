/**
 * Taking a router off a country or AS list while it can't be reached (found
 * while closing #715), against a real Postgres and a router kept in memory.
 *
 * Runs when PG_E2E_URL names a test database (CI and the preflight start one);
 * skipped otherwise.
 */
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { userId: 1, username: 'a', role: 'admin' };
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

/** The router: reachable or not, its address-list entries, and a hook run at its first write. */
const mockRouter = { up: true, entries: new Map<string, Record<string, string>>(), seq: 0, onWrite: null as null | (() => Promise<void>) };
jest.mock('../../services/mikrotik/RouterOSClient', () => ({
  RouterOSClient: class {
    async connect() { if (!mockRouter.up) throw new Error('connect ETIMEDOUT'); }
    disconnect() { /* nothing held */ }
    async execute(cmd: string, params: Record<string, string> = {}) {
      if (cmd === '/ip/firewall/address-list/print') return [...mockRouter.entries.values()];
      if (cmd === '/system/resource/print') return [{ 'free-memory': '500000000', 'free-hdd-space': '500000000', 'total-hdd-space': '900000000' }];
      if (cmd.endsWith('/add') || cmd.endsWith('/remove')) {
        const hook = mockRouter.onWrite;
        mockRouter.onWrite = null;
        if (hook) await hook();
      }
      if (cmd === '/ip/firewall/address-list/add') {
        const id = `*${++mockRouter.seq}`;
        mockRouter.entries.set(id, { '.id': id, address: params.address, comment: params.comment });
      }
      if (cmd === '/ip/firewall/address-list/remove') for (const id of params['.id'].split(',')) mockRouter.entries.delete(id);
      return [];
    }
  },
}));
const mockTable = { builtAt: new Date(0) };
jest.mock('../../utils/asnDatabase', () => ({ ...jest.requireActual('../../utils/asnDatabase'), currentAsnTable: () => mockTable }));
const mockRanges: Record<string, string[]> = { NL: ['192.0.2.0/24', '198.51.100.0/24'], DE: ['203.0.113.0/24'] };
jest.mock('../../utils/geoLists', () => ({
  ...jest.requireActual('../../utils/geoLists'),
  desiredEntries: (_t: unknown, _k: string, codes: string[]) => ({ v4: codes.flatMap((c) => mockRanges[c] ?? []), v6: [] }),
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

suite('taking a router off a country list (#715)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let geo: typeof import('../../services/geoLists');
  let app: express.Express;
  let device = 0;
  let list = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-geolists-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_geolists';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-geolists-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    geo = require('../../services/geoLists');
    app = express();
    app.use(express.json());
    app.use('/api/geo-lists', require('../geoLists').default);
    const { encrypt } = require('../../utils/crypto');
    device = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_port, api_username, api_password_encrypted, device_type, status)
       VALUES ('r1', '192.0.2.1', 8728, 'admin', $1, 'router', 'online') RETURNING id`, [encrypt('x')]))[0].id;
  });

  afterAll(async () => {
    await db?.pool?.end?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const state = async () => (await db.query<{ state: string; error: string | null }>(
    `SELECT state, error FROM geo_address_list_devices WHERE list_id = $1`, [list]))[0];
  const lists = async () => (await db.query(`SELECT id FROM geo_address_lists`)).length;
  const online = (up: boolean) => {
    mockRouter.up = up;
    return db.query(`UPDATE devices SET status = $1`, [up ? 'online' : 'offline']);
  };
  /** Wait for the background work a request started. */
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error(`Never settled: ${JSON.stringify(await state())}`);
  };
  const edit = (ids: number[], codes = ['NL']) => request(app).put(`/api/geo-lists/${list}`)
    .send({ name: 'geo-allow', kind: 'country', codes, family: 'ipv4', device_ids: ids, notes: '' }).expect(200);
  const addresses = () => [...mockRouter.entries.values()].map((e) => e.address).sort();

  beforeEach(async () => {
    await db.query(`DELETE FROM geo_address_lists`);
    mockRouter.entries.clear();
    mockRouter.onWrite = null;
    await online(true);
    const r = await request(app).post('/api/geo-lists')
      .send({ name: 'geo-allow', kind: 'country', codes: ['NL'], family: 'ipv4', device_ids: [device], notes: '' });
    list = r.body.id;
    await until(async () => (await state())?.state === 'done');
    expect(addresses()).toEqual(mockRanges.NL);
  });

  it('remembers the removal while the router is offline, and does it once it is back', async () => {
    await online(false);
    await edit([]);
    await until(async () => !!(await state())?.error);
    expect(await state()).toEqual({ state: 'removing', error: expect.stringContaining('ETIMEDOUT') });
    await online(true);
    // The periodic sync must not write the list back.
    await geo.resyncStaleLists();
    expect((await state()).state).toBe('removing');
    await geo.sweepRemovals();
    expect(await state()).toBeUndefined();
    expect(addresses()).toEqual([]);
    expect(await lists()).toBe(1);
  });

  it('takes the entries off, not back on, with Try again', async () => {
    await online(false);
    await edit([]);
    await until(async () => !!(await state())?.error);
    await online(true);
    await request(app).post(`/api/geo-lists/${list}/sync`).send({ device_id: device }).expect(202);
    await until(async () => !(await state()));
    expect(addresses()).toEqual([]);
  });

  it('finishes deleting a list once its offline router is back', async () => {
    await online(false);
    await request(app).delete(`/api/geo-lists/${list}`).expect(202);
    await until(async () => !!(await state())?.error);
    expect(await lists()).toBe(1);
    await online(true);
    await geo.sweepRemovals();
    expect(await lists()).toBe(0);
    expect(addresses()).toEqual([]);
  });

  it('finishes a delete an earlier version left as failed', async () => {
    await db.query(`UPDATE geo_address_lists SET deleting = TRUE`);
    await db.query(`UPDATE geo_address_list_devices SET state = 'failed', error = 'connect ETIMEDOUT'`);
    await geo.sweepRemovals();
    expect(await lists()).toBe(0);
    expect(addresses()).toEqual([]);
  });

  it('writes the list again when the router is put back before the removal', async () => {
    await online(false);
    await edit([]);
    await until(async () => !!(await state())?.error);
    await online(true);
    await edit([device]);
    await until(async () => (await state())?.state === 'done');
    await geo.sweepRemovals();
    expect(addresses()).toEqual(mockRanges.NL);
  });

  it('takes a router off that was unticked while the list was being written', async () => {
    mockRouter.onWrite = async () => { await edit([], ['NL', 'DE']); };
    await edit([device], ['NL', 'DE']);
    await until(async () => !(await state()));
    expect(addresses()).toEqual([]);
  });

  it('writes what the list was changed to while it was being written', async () => {
    mockRouter.onWrite = async () => { await edit([device], ['DE']); };
    await edit([device], ['NL', 'DE']);
    await until(async () => (await state())?.state === 'done');
    expect(addresses()).toEqual(mockRanges.DE);
  });

  it('tries a failed write again, however recent the last good one', async () => {
    await online(false);
    await edit([device], ['DE']);
    await until(async () => (await state())?.state === 'failed');
    await online(true);
    await geo.resyncStaleLists();
    expect((await state()).state).toBe('done');
    expect(addresses()).toEqual(mockRanges.DE);
  });
});
