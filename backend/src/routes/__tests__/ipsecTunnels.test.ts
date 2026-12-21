/**
 * Site-to-site IPsec (#469): a tunnel touches two devices, so an account must
 * be able to change both; a malformed request is refused before any device is
 * read; the list shows only tunnels with an end the account can see.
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
jest.mock('../../services/mikrotik/DeviceCollector', () => ({
  DeviceCollector: jest.fn().mockImplementation(() => { throw new Error('no device should be read'); }),
}));

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  // The chosen site, as middleware/site sets it from X-Site-Id.
  app.use((req, _res, next) => { const h = req.headers['x-site-id']; if (h) (req as unknown as { siteId: number }).siteId = Number(h); next(); });
  app.use('/api/ipsec-tunnels', require('../ipsecTunnels').default);
});

const DEVICES: Record<number, { id: number; name: string; site_id: number; ip_address: string }> = {
  1: { id: 1, name: 'R1', site_id: 10, ip_address: '192.0.2.1' },
  2: { id: 2, name: 'R2', site_id: 20, ip_address: '192.0.2.2' },
};

beforeEach(() => {
  user = { userId: 1, username: 'a', role: 'admin' };
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockReset();
  jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM devices WHERE id = ANY/.test(sql)) return (params![0] as number[]).filter((id) => DEVICES[id]).map((id) => ({ id, site_id: DEVICES[id].site_id }));
    if (/FROM devices WHERE id = \$1/.test(sql)) return DEVICES[params![0] as number] ? [DEVICES[params![0] as number]] : [];
    if (/FROM ipsec_tunnels t/.test(sql)) {
      return [{ id: 5, name: 'office', mode: 'policy', a_device_id: 1, b_device_id: 2, a_name: 'R1', b_name: 'R2', a_site: 10, b_site: 20, configured: { a: true, b: true },
        config: { a: { deviceId: 1, name: 'R1', subnets: ['10.1.0.0/24'] }, b: { deviceId: 2, name: 'R2', subnets: ['10.2.0.0/24'] }, links: [{}] } }];
    }
    return [];
  }) as never);
  jest.mocked(queryOne).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM devices WHERE id = \$1/.test(sql)) return DEVICES[params![0] as number] ?? null;
    return null;
  }) as never);
});

const body = {
  name: 'office', mode: 'policy', initiator: 'a', dh: 'ecp256', cipher: 'aes-256-gcm', psk: 'abcdefghijklmnop0123',
  a: { deviceId: 1, subnets: ['10.1.0.0/24'] }, b: { deviceId: 2, subnets: ['10.2.0.0/24'] },
  links: [{ aAddress: '203.0.113.1', bAddress: '203.0.113.2' }],
};

describe('/api/ipsec-tunnels', () => {
  it('refuses a malformed tunnel before reading any device', async () => {
    const res = await request(app).post('/api/ipsec-tunnels/plan').send({ ...body, psk: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/16 characters/);
  });

  it('needs write access to both ends', async () => {
    // Operator in R1's site only: R2 is someone else's.
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'operator' } };
    const res = await request(app).post('/api/ipsec-tunnels/plan').send(body);
    expect(res.status).toBe(404);
    // A viewer can't plan or apply at all.
    user = { userId: 3, username: 'v', role: 'viewer' };
    expect((await request(app).post('/api/ipsec-tunnels/plan').send(body)).status).toBe(403);
    expect((await request(app).post('/api/ipsec-tunnels/apply?deviceId=1').send(body)).status).toBe(403);
  });

  it('lists a tunnel to an account that can see one of its ends, and not to one that sees neither', async () => {
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'viewer' } };
    expect((await request(app).get('/api/ipsec-tunnels')).body.map((t: { name: string }) => t.name)).toEqual(['office']);
    user = { userId: 4, username: 'x', role: 'operator', siteRoles: { 30: 'admin' } };
    expect((await request(app).get('/api/ipsec-tunnels')).body).toEqual([]);
  });

  it('lists a tunnel only in the sites its ends are in (#605)', async () => {
    expect((await request(app).get('/api/ipsec-tunnels').set('X-Site-Id', '10')).body).toHaveLength(1);
    expect((await request(app).get('/api/ipsec-tunnels').set('X-Site-Id', '20')).body).toHaveLength(1);
    expect((await request(app).get('/api/ipsec-tunnels').set('X-Site-Id', '30')).body).toHaveLength(0);
    expect((await request(app).get('/api/ipsec-tunnels')).body).toHaveLength(1);
  });

  it('applies only to a device that is an end of the tunnel', async () => {
    const res = await request(app).post('/api/ipsec-tunnels/apply?deviceId=7').send(body);
    expect([400, 404]).toContain(res.status);
  });

  describe('forgetting an end that can\'t be reached (#652)', () => {
    const row = { id: 5, name: 'office', mode: 'policy', a_device_id: 1, b_device_id: 2, configured: { a: true, b: false },
      config: { a: { deviceId: 1, name: 'R1', subnets: ['10.1.0.0/24'] }, b: { deviceId: 2, name: 'R2', subnets: ['10.2.0.0/24'] }, links: [{}] } };
    beforeEach(() => {
      const base = jest.mocked(queryOne).getMockImplementation()!;
      jest.mocked(queryOne).mockImplementation((async (sql: string, params?: unknown[]) => {
        if (/FROM ipsec_tunnels WHERE id = \$1/.test(sql)) return params![0] === 5 ? row : null;
        if (/COUNT\(\*\)::int AS n FROM ipsec_tunnels/.test(sql)) return { n: 0 };
        return base(sql, params);
      }) as never);
    });

    it('marks the end gone and forgets the tunnel, without reading or writing the device', async () => {
      const res = await request(app).post('/api/ipsec-tunnels/5/forget-end?deviceId=1');
      expect(res.status).toBe(200);
      expect(res.body.removed).toBe(true);
      expect(res.body.message).toMatch(/stay on R1/);
      const sqls = jest.mocked(query).mock.calls.map((c) => String(c[0]));
      expect(sqls.some((q) => /UPDATE ipsec_tunnels SET configured/.test(q))).toBe(true);
      expect(sqls.some((q) => /DELETE FROM ipsec_tunnels/.test(q))).toBe(true);
    });

    it('refuses a device that isn\'t an end, and an account without write access to it', async () => {
      expect((await request(app).post('/api/ipsec-tunnels/5/forget-end?deviceId=7')).status).not.toBe(200);
      user = { userId: 3, username: 'ro', role: 'viewer', siteRoles: { 10: 'viewer' } };
      expect((await request(app).post('/api/ipsec-tunnels/5/forget-end?deviceId=1')).status).toBe(403);
    });
  });
});
