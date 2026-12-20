/**
 * Site-to-site WireGuard (#626): both ends need write access; the first end
 * set up gets its own key and the other end's public key, the other end's
 * private key waits encrypted until it's set up and is then dropped; a
 * locked tunnel changes only its networks and isn't removed.
 */
let user: Record<string, unknown> = { userId: 1, username: 'a', role: 'admin' };
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = user; next(); },
  };
});
jest.mock('../../config/database');
jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'set' ? 'OK' : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../../utils/crypto', () => ({ encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.replace(/^enc:/, '') }));
jest.mock('../../services/changeGuard/wireguardPath', () => ({ readManagementTunnel: jest.fn(async () => null) }));
jest.mock('../../services/changeGuard/guardedRoute', () => ({
  // A change that stands: what it records is written once that's known.
  withGuardedChange: async (
    id: number, _req: unknown, res: { json: (b: unknown) => void }, _meta: unknown, fn: (c: unknown) => Promise<unknown>, _after?: unknown,
    opts?: { commit?: (o: { stands: boolean; reverting: boolean }, r: unknown) => Promise<Record<string, unknown> | void> },
  ) => {
    const result = await fn(collectorFor(id));
    const extra = opts?.commit ? await opts.commit({ stands: true, reverting: false }, result) : {};
    res.json({ ...(result as object), ...(extra ?? {}) });
  },
}));

type Row = Record<string, string>;
const writes: { device: number; command: string; params: Row }[] = [];
const lives: Record<number, { interfaces: Row[]; peers: Row[] }> = {};
function collectorFor(id: number) {
  return {
    connect: async () => undefined, disconnect: () => undefined, collectTunnels: async () => undefined,
    readWireguardSetup: async () => ({
      interfaces: lives[id]?.interfaces ?? [], peers: lives[id]?.peers ?? [], addresses: [], nat: [], routes: [],
      filter: [{ '.id': '*D', chain: 'input', action: 'drop' }], ospfInstances: [], ospfAreas: [], ospfTemplates: [],
    }),
    writeWireguardSetup: async (command: string, params: Row) => { writes.push({ device: id, command, params }); },
  };
}
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation((d: { id: number }) => collectorFor(d.id)),
}));

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';
import { readManagementTunnel } from '../../services/changeGuard/wireguardPath';

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api/wireguard-tunnels', require('../wireguardTunnels').default);
});

const DEVICES: Record<number, { id: number; name: string; site_id: number; ip_address: string }> = {
  1: { id: 1, name: 'Hub', site_id: 10, ip_address: '192.0.2.1' },
  2: { id: 2, name: 'Branch', site_id: 20, ip_address: '192.0.2.2' },
};
let stored: Record<string, unknown> | null = null;

beforeEach(() => {
  user = { userId: 1, username: 'a', role: 'admin' };
  writes.length = 0;
  for (const k of Object.keys(lives)) delete lives[Number(k)];
  stored = null;
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockReset();
  jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM devices WHERE id = ANY/.test(sql)) return (params![0] as number[]).filter((id) => DEVICES[id]).map((id) => ({ id, site_id: DEVICES[id].site_id }));
    if (/^\s*UPDATE wireguard_tunnels SET config/.test(sql) && stored) {
      stored = { ...stored, config: JSON.parse(params![1] as string), public_keys: JSON.parse(params![2] as string), pending_keys: JSON.parse(params![3] as string),
        configured: { ...(stored.configured as object), [params![4] as string]: true } };
    }
    if (/UPDATE wireguard_tunnels SET locked/.test(sql) && stored) stored = { ...stored, locked: params![1] };
    return [];
  }) as never);
  jest.mocked(queryOne).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM devices WHERE id = \$1/.test(sql)) return DEVICES[params![0] as number] ?? null;
    if (/FROM wireguard_tunnels WHERE id = \$1/.test(sql)) return stored;
    if (/INSERT INTO wireguard_tunnels/.test(sql)) {
      stored = { id: 9, name: params![0], a_device_id: params![1], b_device_id: params![2], config: JSON.parse(params![3] as string),
        public_keys: JSON.parse(params![4] as string), pending_keys: JSON.parse(params![5] as string), configured: { [params![6] as string]: true },
        locked: false, managed_via: JSON.parse(params![7] as string) };
      return { id: 9 };
    }
    return null;
  }) as never);
});

const body = {
  name: 'branch-2', link: '172.31.254.0/30', routing: 'static',
  a: { deviceId: 1, subnets: ['10.71.1.0/24'], address: '203.0.113.1', port: 13231 },
  b: { deviceId: 2, subnets: ['10.72.1.0/24'], address: '', port: 13231 },
};

describe('/api/wireguard-tunnels', () => {
  it('refuses a malformed tunnel, and needs write access to both ends', async () => {
    expect((await request(app).post('/api/wireguard-tunnels/plan').send({ ...body, link: 'x' })).status).toBe(400);
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'operator' } };
    expect((await request(app).post('/api/wireguard-tunnels/plan').send(body)).status).toBe(404);
    user = { userId: 3, username: 'v', role: 'viewer' };
    expect((await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send(body)).status).toBe(403);
  });

  it('hands the second end the private key made for it, then forgets it', async () => {
    const first = await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send(body);
    expect(first.status).toBe(200);
    const hubIface = writes.find((w) => w.device === 1 && w.command === '/interface/wireguard/add')!;
    const hubPeer = writes.find((w) => w.device === 1 && w.command === '/interface/wireguard/peers/add')!;
    const keys = stored!.public_keys as Record<string, string>;
    const pending = stored!.pending_keys as Record<string, string>;
    expect(hubIface.params['private-key']).toHaveLength(44);
    expect(hubPeer.params['public-key']).toBe(keys.b);
    expect(Object.keys(pending)).toEqual(['b']);
    const branchPrivate = pending.b.replace(/^enc:/, '');

    // The hub's interface is there now, with the public key it was given.
    lives[1] = { interfaces: [{ '.id': '*1', name: 'wg-branch-2', 'public-key': keys.a, 'listen-port': '13231', comment: 'mtm wireguard branch-2' }], peers: [] };
    writes.length = 0;
    const second = await request(app).post('/api/wireguard-tunnels/apply?deviceId=2').send({ ...body, id: 9 });
    expect(second.status).toBe(200);
    expect(writes.find((w) => w.command === '/interface/wireguard/add')!.params['private-key']).toBe(branchPrivate);
    expect(writes.find((w) => w.command === '/interface/wireguard/peers/add')!.params).toMatchObject({ 'public-key': keys.a, 'endpoint-address': '203.0.113.1' });
    expect(stored!.pending_keys).toEqual({});
  });

  it('locks a tunnel MikroMan reaches a router through: only its networks change, and it stays', async () => {
    await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send(body);
    stored = { ...stored!, managed_via: { a: true } };
    const moved = await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send({ ...body, id: 9, link: '172.31.253.0/30' });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe("This tunnel is locked: only its networks (what its peers allow) can change. MikroMan reaches Hub through it, so it stays locked.");
    expect((await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send({ ...body, id: 9, b: { ...body.b, subnets: ['10.72.0.0/16'] } })).status).toBe(200);
    expect((await request(app).post('/api/wireguard-tunnels/9/remove?deviceId=1').send({})).status).toBe(409);
    expect((await request(app).put('/api/wireguard-tunnels/9/lock').send({ locked: false })).status).toBe(409);
  });

  it('refuses to remove a tunnel locked by hand until it is unlocked, and finds one carrying MikroMan', async () => {
    await request(app).post('/api/wireguard-tunnels/apply?deviceId=1').send(body);
    expect((await request(app).put('/api/wireguard-tunnels/9/lock').send({ locked: true })).status).toBe(200);
    const res = await request(app).post('/api/wireguard-tunnels/9/remove?deviceId=1').send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Unlock it first/);
    expect((await request(app).put('/api/wireguard-tunnels/9/lock').send({ locked: false })).status).toBe(200);
    jest.mocked(readManagementTunnel).mockResolvedValueOnce({ interface: 'wg-branch-2' } as never);
    const carried = await request(app).post('/api/wireguard-tunnels/9/remove?deviceId=1').send({});
    expect(carried.status).toBe(409);
    expect(carried.body.error).toMatch(/reaches Hub through it/);
  });
});
