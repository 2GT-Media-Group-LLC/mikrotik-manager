/**
 * The New client rule can be limited to chosen devices (#549); no other rule
 * takes a device list, and the list must be device IDs.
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

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api/alerts', require('../alerts').default);
});

beforeEach(() => {
  jest.mocked(query).mockReset();
  jest.mocked(query).mockResolvedValue([{ event_type: 'client_new' }] as never);
});

const upsertParams = () => jest.mocked(query).mock.calls.find(([sql]) => /INSERT INTO alert_rules/.test(String(sql)))?.[1];

describe('PUT /api/alerts/rules/:type device_ids', () => {
  it('stores the New client rule\'s devices, once each', async () => {
    const res = await request(app).put('/api/alerts/rules/client_new')
      .send({ enabled: true, threshold: null, cooldown_min: 60, device_ids: [3, 1, 3] });
    expect(res.status).toBe(200);
    expect(upsertParams()).toEqual(['client_new', true, null, 60, true, [3, 1]]);
  });

  it('keeps the list when it is left out, and clears it with []', async () => {
    await request(app).put('/api/alerts/rules/client_new').send({ enabled: true, cooldown_min: 60 });
    expect(upsertParams()?.slice(4)).toEqual([false, null]);
    jest.mocked(query).mockClear();
    await request(app).put('/api/alerts/rules/client_new').send({ enabled: true, cooldown_min: 60, device_ids: [] });
    expect(upsertParams()?.slice(4)).toEqual([true, null]);
  });

  it('refuses a device list on another rule, or one that is not device IDs', async () => {
    for (const [type, ids] of [['device_offline', [1]], ['client_new', [0]], ['client_new', ['1']], ['client_new', 'all']] as const) {
      const res = await request(app).put(`/api/alerts/rules/${type}`).send({ enabled: true, cooldown_min: 60, device_ids: ids });
      expect(res.status).toBe(400);
    }
    expect(upsertParams()).toBeUndefined();
  });
});
