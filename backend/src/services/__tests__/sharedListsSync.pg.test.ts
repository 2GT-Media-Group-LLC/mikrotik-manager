/**
 * A shared list sync the router stops part-way, against a real Postgres and a
 * router kept in memory. Runs when PG_E2E_URL names a test database.
 */
const mockRouter = { entries: new Map<string, Record<string, string>>(), seq: 0, refuse: '' };
jest.mock('../mikrotik/RouterOSClient', () => {
  const actual = jest.requireActual('../mikrotik/RouterOSClient');
  return {
    ...actual,
    RouterOSClient: class {
      async connect() { /* up */ }
      disconnect() { /* nothing held */ }
      async execute(cmd: string, params: Record<string, string> = {}) {
        const p = Object.fromEntries(Object.entries(params));
        if (cmd === '/ip/firewall/address-list/print') return [...mockRouter.entries.values()];
        if (cmd === '/ip/firewall/address-list/add') {
          if (p.address === mockRouter.refuse) throw Object.create(actual.RouterOSTrapError.prototype, { message: { value: 'failure: not this one' } });
          const id = `*${++mockRouter.seq}`;
          mockRouter.entries.set(id, { '.id': id, ...p });
        }
        if (cmd === '/ip/firewall/address-list/remove') for (const id of (p['.id'] ?? p.numbers).split(',')) mockRouter.entries.delete(id);
        return [];
      }
    },
  };
});
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready' : () => Promise.resolve(prop === 'set' ? 'OK' : null)) });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../changeGuard/pathModel', () => ({ ...jest.requireActual('../changeGuard/pathModel'), captureSnapshot: jest.fn(async () => ({})) }));
jest.mock('../changeGuard/analyzeChange', () => ({ ...jest.requireActual('../changeGuard/analyzeChange'), analyzeChange: () => ({ severity: 'safe' }) }));
jest.mock('../changeGuard/ChangeGuard', () => ({
  ...jest.requireActual('../changeGuard/ChangeGuard'),
  withSafeApply: async (_d: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ result: await fn(), confirmed: true, autoReverting: false }),
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';

const PG = process.env.PG_E2E_URL;
const suite = PG ? describe : describe.skip;
jest.setTimeout(120_000);

suite('a shared list the router refuses part of', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let db: typeof import('../../config/database');
  let svc: typeof import('../sharedLists');
  let device = 0;
  let list = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-e2e-shared-'));

  beforeAll(async () => {
    const base = new URL(PG!);
    if (!/e2e|test/i.test(base.pathname)) throw new Error('PG_E2E_URL must name a test database');
    const name = 'mtm_e2e_shared';
    const admin = new Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    base.pathname = `/${name}`;
    process.env.DATABASE_URL = base.toString();
    process.env.SECRETS_DIR = dir;
    process.env.ENCRYPTION_KEY = 'e2e-sharedls-key-0123456789abcdef01234567';
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    jest.resetModules();
    require('../../utils/secrets').initSecrets();
    db = require('../../config/database');
    await require('../../db/migrate').runMigrations();
    svc = require('../sharedLists');
    const { encrypt } = require('../../utils/crypto');
    device = (await db.query<{ id: number }>(
      `INSERT INTO devices (name, ip_address, api_username, api_password_encrypted, status) VALUES ('r', '192.0.2.1', 'a', $1, 'online') RETURNING id`, [encrypt('x')]))[0].id;
    list = (await db.query<{ id: number }>(`INSERT INTO shared_address_lists (name, family, replace_others) VALUES ('trusted', 'ipv4', FALSE) RETURNING id`))[0].id;
    await db.query(`INSERT INTO shared_address_list_devices (list_id, device_id) VALUES ($1, $2)`, [list, device]);
  });
  afterAll(async () => { await db?.pool?.end?.(); fs.rmSync(dir, { recursive: true, force: true }); });

  const entries = async (...a: string[]) => {
    await db.query(`DELETE FROM shared_address_list_entries`);
    for (const [i, x] of a.entries()) await db.query(`INSERT INTO shared_address_list_entries (list_id, address, comment, disabled, position) VALUES ($1, $2, '', FALSE, $3)`, [list, x, i]);
  };
  const onRouter = () => [...mockRouter.entries.values()].map((e) => e.address).sort();
  const state = async () => (await db.query<{ state: string }>(`SELECT state FROM shared_address_list_devices`))[0].state;

  it('knows what it had added, so that comes off with the list later, and waits instead of trying every five minutes', async () => {
    mockRouter.entries.set('*own', { '.id': '*own', list: 'trusted', address: '198.51.100.9' }); // the router's own
    mockRouter.refuse = '192.0.2.30';
    await entries('192.0.2.10', '192.0.2.30');
    await svc.syncSharedList(list, device);
    expect(onRouter()).toEqual(['192.0.2.10', '198.51.100.9']);
    expect(await state()).toBe('refused');

    await entries('192.0.2.20');
    await svc.syncSharedList(list, device);
    expect(onRouter()).toEqual(['192.0.2.20', '198.51.100.9']);
    expect(await state()).toBe('done');
  });

  it('takes the list off a router that is marked for it just as a sync starts', async () => {
    mockRouter.refuse = '';
    await entries('192.0.2.10');
    await svc.syncSharedList(list, device);
    expect(onRouter()).toContain('192.0.2.10');
    const real = db.query;
    const spy = jest.spyOn(db, 'query').mockImplementation(async (sql: string, params?: unknown[]) => {
      const out = await real(sql, params as never);
      // The sync has read its row by the time it asks for the entries.
      if (/FROM shared_address_list_entries/.test(sql)) await real(`UPDATE shared_address_list_devices SET state = 'removing'`);
      return out as never;
    });
    try { await svc.syncSharedList(list, device); } finally { spy.mockRestore(); }
    expect(onRouter()).toEqual(['198.51.100.9']);
    expect(await db.query(`SELECT 1 FROM shared_address_list_devices`)).toEqual([]);
  });
});
