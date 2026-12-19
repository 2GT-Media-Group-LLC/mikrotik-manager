/**
 * WAN failover routes (#654): a refused plan writes nothing and says why;
 * set up writes the plan and remembers the routes it switched off; Review
 * changes runs the same request without touching the database; remove puts
 * them back.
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
const guardMeta: Record<string, unknown>[] = [];
jest.mock('../../services/changeGuard/guardedRoute', () => ({
  withGuardedChange: async (_id: number, _req: unknown, res: { json: (b: unknown) => void }, meta: Record<string, unknown>, fn: (c: unknown) => Promise<unknown>) => {
    guardMeta.push(meta);
    res.json(await fn(collector));
  },
}));

type Row = Record<string, string>;
const writes: { command: string; params: Row }[] = [];
let live: Record<string, unknown> = {};
const collector = {
  connect: async () => undefined, disconnect: () => undefined,
  readWanFailover: async () => live,
  writeWanFailover: async (command: string, params: Row) => { writes.push({ command, params }); },
};
jest.mock('../../services/mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn().mockImplementation(() => collector) }));

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';
import { changePreview } from '../../middleware/changePreview';
import { WF_COMMENT } from '../../utils/wanFailover';

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api', changePreview);
  app.use('/api/wan-failover', require('../wanFailover').default);
});

const baseLive = () => ({
  rosMajor: 7,
  interfaces: [{ name: 'ether1', type: 'ether' }, { name: 'lte1', type: 'lte' }],
  addresses: [{ address: '192.0.2.2/24', interface: 'ether1' }],
  routes: [{ '.id': '*1', 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1', 'immediate-gw': '192.0.2.1%ether1', distance: '1', active: 'true' }],
  dhcpClients: [], pppoeClients: [], nat: [], lists: [{ '.id': '*w', name: 'WAN' }],
  members: [{ '.id': '*m', list: 'WAN', interface: 'ether1' }, { '.id': '*n', list: 'WAN', interface: 'lte1' }],
  bridgePorts: [], dnsServers: [],
});
let stored: Record<string, unknown> | null = null;
const body = { mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1', backupGateway: '', probes: ['1.1.1.1'] };

beforeEach(() => {
  user = { userId: 1, username: 'a', role: 'admin' };
  writes.length = 0;
  guardMeta.length = 0;
  live = baseLive();
  stored = null;
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockReset();
  jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/INSERT INTO wan_failover/.test(sql)) stored = { device_id: params![0], config: JSON.parse(params![1] as string), disabled_routes: JSON.parse(params![2] as string) };
    if (/DELETE FROM wan_failover/.test(sql)) stored = null;
    return [];
  }) as never);
  jest.mocked(queryOne).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM devices WHERE id = \$1/.test(sql)) return params![0] === 3 ? { id: 3, name: 'branch', site_id: 1 } : null;
    if (/FROM wan_failover WHERE device_id/.test(sql)) return stored;
    return null;
  }) as never);
});

describe('/api/wan-failover (#654)', () => {
  it('refuses a malformed form, a viewer and a device it can\'t find', async () => {
    const bad = await request(app).post('/api/wan-failover/apply?deviceId=3').send({ ...body, backupInterface: 'ether1' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'The main and backup uplinks must be different interfaces.', field: 'backupInterface' });
    expect((await request(app).post('/api/wan-failover/apply?deviceId=4').send(body)).status).toBe(404);
    user = { userId: 3, username: 'v', role: 'viewer' };
    expect((await request(app).post('/api/wan-failover/apply?deviceId=3').send(body)).status).toBe(403);
    expect(writes).toEqual([]);
  });

  it('refuses a plan with problems, with every reason, and writes nothing', async () => {
    live = { ...baseLive(), dhcpClients: [{ interface: 'ether1', disabled: 'false' }] };
    const r = await request(app).post('/api/wan-failover/apply?deviceId=3').send(body);
    expect(r.status).toBe(400);
    expect(r.body.problems[0]).toMatch(/gets its address and gateway by DHCP/);
    expect(writes).toEqual([]);
    // The inline check answers the same, as data.
    const plan = await request(app).post('/api/wan-failover/plan?deviceId=3').send(body);
    expect(plan.status).toBe(200);
    expect(plan.body.problems[0]).toMatch(/by DHCP/);
  });

  it('sets it up under Change Guard, protection required, and remembers the route it switched off', async () => {
    const r = await request(app).post('/api/wan-failover/apply?deviceId=3').send(body);
    expect(r.status).toBe(200);
    expect(guardMeta[0]).toEqual(expect.objectContaining({ kind: 'wan-failover.apply', requireProtection: true }));
    expect(writes.map((w) => w.command)).toEqual(['/ip/firewall/nat/add', '/ip/route/add', '/ip/route/add', '/ip/route/add', '/ip/route/set']);
    expect(stored).toEqual({ device_id: 3, config: { ...body, backupDistance: 10 }, disabled_routes: [{ id: '*1', gateway: '192.0.2.1', distance: '1' }] });
  });

  it('previews without saving anything', async () => {
    const r = await request(app).post('/api/wan-failover/apply?deviceId=3').set('X-Preview-Changes', '1').send(body);
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty('preview');
    expect(stored).toBeNull();
    expect(jest.mocked(query).mock.calls.some((c) => /INSERT INTO wan_failover/.test(String(c[0])))).toBe(false);
  });

  it('removes it, switching the old default route back on, and forgets it', async () => {
    stored = { device_id: 3, config: { ...body, backupDistance: 10 }, disabled_routes: [{ id: '*1', gateway: '192.0.2.1', distance: '1' }] };
    live = {
      ...baseLive(),
      routes: [
        { '.id': '*1', 'dst-address': '0.0.0.0/0', gateway: '192.0.2.1', distance: '1', disabled: 'true' },
        { '.id': '*5', 'dst-address': '0.0.0.0/0', gateway: 'lte1', distance: '10', comment: WF_COMMENT.backup },
      ],
    };
    const r = await request(app).post('/api/wan-failover/remove?deviceId=3').send({});
    expect(r.status).toBe(200);
    expect(writes).toEqual([
      { command: '/ip/route/set', params: { '.id': '*1', disabled: 'no' } },
      { command: '/ip/route/remove', params: { '.id': '*5' } },
    ]);
    expect(stored).toBeNull();
  });

  it('says so when there is nothing to remove', async () => {
    expect((await request(app).post('/api/wan-failover/remove?deviceId=3').send({})).status).toBe(404);
  });
});
