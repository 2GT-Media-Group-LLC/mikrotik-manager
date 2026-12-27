jest.mock('../../config/database');
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), bucket: 'test' }));
jest.mock('../../services/PollerService', () => ({ PollerService: class {} }));
jest.mock('../../services/mikrotik/DeviceCollector', () => ({ DeviceCollector: class {} }));
jest.mock('../../middleware/auth', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { requireAuth: pass, requireAdmin: pass, requireWrite: pass };
});

import request from 'supertest';
import express from 'express';
import clientsRoutes from '../clients';
import { queryWithTimeout, isQueryTimeout } from '../../config/database';

// The list's four reads go through queryWithTimeout (#697).
const mockedQuery = jest.mocked(queryWithTimeout);

describe('GET /api/clients', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    jest.mocked(isQueryTimeout).mockImplementation((e) => (e as { code?: string })?.code === '57014');
    mockedQuery.mockImplementation(async (sql: string) =>
      (/SELECT COUNT\(\*\) as total/.test(sql) ? [{ total: '42' }] : []) as never);
  });
  const app = express();
  app.use('/api/clients', clientsRoutes);

  // The page of rows and the VLAN choices, by their SQL rather than by how many
  // queries the route makes in all, which other changes to the route can alter.
  const ran = (re: RegExp) => mockedQuery.mock.calls.some(([sql]) => re.test(String(sql)));
  const ROWS = /LIMIT \$\d+ OFFSET \$\d+/;
  const VLANS = /SELECT DISTINCT COALESCE\(deduped\.vlan_id/;

  it('answers limit=0 with the total, without the page or the VLAN choices', async () => {
    const res = await request(app).get('/api/clients?active=true&client_type=wireless&limit=0');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ clients: [], total: 42, vlans: [] });
    expect(ran(ROWS)).toBe(false);
    expect(ran(VLANS)).toBe(false);
  });

  it('still reads the page, the total and the VLAN choices otherwise', async () => {
    const res = await request(app).get('/api/clients?limit=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(42);
    expect(ran(ROWS)).toBe(true);
    expect(ran(VLANS)).toBe(true);
  });

  it('answers 503 with a reason when Postgres stops a read that took too long', async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/LIMIT \$\d+ OFFSET \$\d+/.test(sql)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      return [] as never;
    });
    const res = await request(app).get('/api/clients?limit=50');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('query_timeout');
    expect(res.body.error).toMatch(/took longer than 25 seconds/);
  });

  it('gives every read a time limit under the browser\'s 30 seconds', async () => {
    await request(app).get('/api/clients?limit=1');
    expect(mockedQuery.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const call of mockedQuery.mock.calls) expect(call[2]).toBeLessThan(30_000);
  });
});
