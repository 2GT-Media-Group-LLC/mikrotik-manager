/**
 * How long a remote site may wait for its first handshake (#567, S10):
 * remote_site_enroll_minutes is 0 (never expire) or 5 to 1440 minutes, and
 * anything else is refused with a reason, saving nothing.
 */
let currentUser: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = JSON.parse(JSON.stringify(currentUser));
      next();
    },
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

import request from 'supertest';
import express from 'express';
import { query } from '../../config/database';

const admin = { userId: 1, username: 'a', role: 'admin' };
const operator = { userId: 2, username: 'o', role: 'operator' };

let app: express.Express;
beforeAll(() => {
  app = express();
  app.use(express.json());
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  app.use('/api/settings', require('../settings').default);
});

beforeEach(() => {
  jest.mocked(query).mockReset();
  jest.mocked(query).mockResolvedValue([] as never);
});

const saved = () => jest.mocked(query).mock.calls.filter(([sql]) => /INSERT INTO app_settings/.test(String(sql)));
const put = (body: Record<string, unknown>, user = admin) => { currentUser = user; return request(app).put('/api/settings').send(body); };

describe('PUT /api/settings remote_site_enroll_minutes', () => {
  it('saves 0 (never) and whole minutes from 5 to 1440', async () => {
    for (const v of [0, 5, 30, 1440]) {
      jest.mocked(query).mockClear();
      const res = await put({ remote_site_enroll_minutes: v });
      expect([res.status, res.body]).toEqual([200, { message: 'Settings updated' }]);
      expect(saved().map(([, params]) => params)).toEqual([['remote_site_enroll_minutes', JSON.stringify(v)]]);
    }
  });

  it('refuses anything else with a reason, saving nothing, not even the other settings sent with it', async () => {
    for (const v of [1, 4, 1441, -5, 2.5, '30', null, true]) {
      jest.mocked(query).mockClear();
      const res = await put({ remote_site_enroll_minutes: v, maps_enabled: true });
      expect([res.status, res.body]).toEqual([400, {
        error: 'remote_site_enroll_minutes must be 0 (never expire) or a whole number of minutes from 5 to 1440.',
      }]);
      expect(saved()).toEqual([]);
    }
  });

  it('is changed by admins only', async () => {
    const res = await put({ remote_site_enroll_minutes: 60 }, operator);
    expect(res.status).toBe(403);
    expect(saved()).toEqual([]);
  });
});

describe('remote_site_shared (#707)', () => {
  it('is true or false, set by an admin, and read by every account', async () => {
    expect((await put({ remote_site_shared: true })).status).toBe(200);
    expect((await put({ remote_site_shared: 'yes' })).body).toEqual({ error: 'remote_site_shared must be true or false.' });
    expect((await put({ remote_site_shared: true }, operator)).status).toBe(403);
    jest.mocked(query).mockResolvedValue([{ key: 'remote_site_shared', value: true }, { key: 'remote_site_enroll_minutes', value: 30 }] as never);
    currentUser = { userId: 3, username: 'v', role: 'viewer' };
    expect((await request(app).get('/api/settings')).body).toEqual({ remote_site_shared: true });
  });
});
