jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWrite: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import request from 'supertest';
import express from 'express';
import eventsRoutes, { EVENTS_COUNT_CAP } from '../events';
import { query } from '../../config/database';

const mockedQuery = jest.mocked(query);

function makeApp() {
  const app = express();
  app.use('/api/events', eventsRoutes);
  return app;
}

const row = { id: 1, message: 'hello', severity: 'info' };

describe('GET /api/events', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('COUNT(*)')) return [{ count: '7' }] as never;
      return [row] as never;
    });
  });

  it('returns the rows with the totals by default', async () => {
    const res = await request(makeApp()).get('/api/events?limit=5');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ events: [row], total: 7, totalCapped: false, criticalCount: 7 });
    expect(mockedQuery).toHaveBeenCalledTimes(3);
  });

  it('skips both counts with counts=0', async () => {
    const res = await request(makeApp()).get('/api/events?limit=5&counts=0');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ events: [row] });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
    expect(String(mockedQuery.mock.calls[0][0])).not.toContain('COUNT(*)');
  });

  it('still applies the filters to the rows when counts=0', async () => {
    await request(makeApp()).get('/api/events?limit=5&counts=0&severity=error');
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('e.severity IN');
    expect(params).toEqual(expect.arrayContaining(['error', 'critical', 5]));
  });

  it('reads only the columns the page uses, with a stable tie-breaker', async () => {
    await request(makeApp()).get('/api/events?limit=5&counts=0');
    const [sql] = mockedQuery.mock.calls[0] as [string];
    expect(sql).not.toContain('e.*');
    expect(sql).toContain('e.id, e.device_id, e.event_time, e.severity, e.topic, e.message');
    expect(sql).toContain('ORDER BY e.event_time DESC, e.id DESC');
  });

  it('clamps an oversized limit instead of materialising the whole table', async () => {
    await request(makeApp()).get('/api/events?limit=999999&counts=0');
    const [, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(params[params.length - 2]).toBe(1000);
  });

  it('clamps a negative offset to zero', async () => {
    await request(makeApp()).get('/api/events?offset=-50&counts=0');
    const [, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(params[params.length - 1]).toBe(0);
  });

  it('only treats counts=0 as the opt-out', async () => {
    await request(makeApp()).get('/api/events?counts=1');
    expect(mockedQuery).toHaveBeenCalledTimes(3);
  });

  it('stops counting at the cap instead of testing every stored event', async () => {
    await request(makeApp()).get('/api/events?limit=5');
    const countSql = String(mockedQuery.mock.calls.map(([s]) => s).find((s) => String(s).includes('FROM (SELECT 1 FROM events')));
    expect(countSql).toContain(`LIMIT ${EVENTS_COUNT_CAP + 1}`);
  });

  it('reports a capped total when more than the cap match', async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM (SELECT 1 FROM events')) return [{ count: String(EVENTS_COUNT_CAP + 1) }] as never;
      if (sql.includes('COUNT(*)')) return [{ count: '2' }] as never;
      return [row] as never;
    });
    const res = await request(makeApp()).get('/api/events?limit=5');
    expect(res.body.total).toBe(EVENTS_COUNT_CAP);
    expect(res.body.totalCapped).toBe(true);
  });

  it('keeps an exact total at or below the cap', async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM (SELECT 1 FROM events')) return [{ count: String(EVENTS_COUNT_CAP) }] as never;
      if (sql.includes('COUNT(*)')) return [{ count: '2' }] as never;
      return [row] as never;
    });
    const res = await request(makeApp()).get('/api/events?limit=5');
    expect(res.body.total).toBe(EVENTS_COUNT_CAP);
    expect(res.body.totalCapped).toBe(false);
  });
});

describe('GET /api/events/firewall zones (#415)', () => {
  const line = 'zone drop in mtm#u53n input: in:bridge out:(unknown 0), connection-state:new src-mac 00:11:22:33:44:55, proto UDP, 192.168.62.15:39148->192.168.62.1:53, len 60';
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('firewall_zone_configs')) return [{ device_id: 3, interface_zones: { bridge: 'LAN' } }] as never;
      if (sql.includes('COUNT(*)')) return [{ total: '1' }] as never;
      return [{ id: 9, device_id: 3, severity: 'info', topic: 'firewall,info', message: line, event_time: '2026-11-10T22:00:00Z', device_name: 'C & C' }] as never;
    });
  });

  it('adds the from and to zone for a zone-managed device', async () => {
    const res = await request(makeApp()).get('/api/events/firewall');
    expect(res.status).toBe(200);
    expect(res.body.events[0]).toMatchObject({ chain: 'input', inInterface: 'bridge', zoned: true, fromZone: 'LAN', toZone: 'Router' });
    expect(res.body.events[0]).not.toHaveProperty('srcName');
  });
});

describe('GET /api/events/firewall?prefix= (rule filter)', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('COUNT(*)')) return [{ total: '0' }] as never;
      return [] as never;
    });
  });

  it('matches the whole trimmed prefix, not a substring', async () => {
    const res = await request(makeApp()).get('/api/events/firewall?deviceId=4&prefix=%20PERMIT-ZT%20mtm%231dos%20');
    expect(res.status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/btrim\(COALESCE\([\s\S]*\)\) = \$\d+/);
    expect(params).toContain('PERMIT-ZT mtm#1dos');
    expect(sql).not.toContain('ILIKE');
  });

  it('rejects an over-long prefix', async () => {
    const res = await request(makeApp()).get(`/api/events/firewall?prefix=${'x'.repeat(129)}`);
    expect(res.status).toBe(400);
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

describe('GET /api/events/firewall?hide= (hide rules)', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('COUNT(*)')) return [{ total: '0' }] as never;
      return [] as never;
    });
  });

  it('leaves out each hidden rule on its own device', async () => {
    const res = await request(makeApp()).get(
      '/api/events/firewall?hide=4%7CMTM-FW-DROP%20mtm%233ls6&hide=1%7C%20MTM-FW-DROP%20mtm%23b425%20'
    );
    expect(res.status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM unnest\(\$\d+::int\[\], \$\d+::text\[\]\)/);
    expect(params).toContainEqual([4, 1]);
    expect(params).toContainEqual(['MTM-FW-DROP mtm#3ls6', 'MTM-FW-DROP mtm#b425']);
  });

  it('works in the grouped view too', async () => {
    // The grouped query counts too: no rows, not a count row standing in for a group.
    mockedQuery.mockImplementation(async () => [] as never);
    const res = await request(makeApp()).get('/api/events/firewall?view=grouped&hide=4%7CPERMIT-ZT');
    expect(res.status).toBe(200);
    const sqls = mockedQuery.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((s) => s.includes('NOT EXISTS'))).toBe(true);
  });

  it.each([
    ['no device', 'hide=%7CPERMIT-ZT'],
    ['no prefix', 'hide=4%7C'],
    ['no separator', 'hide=PERMIT-ZT'],
    ['a bad device id', 'hide=x%7CPERMIT-ZT'],
    ['an over-long prefix', `hide=4%7C${'x'.repeat(129)}`],
    ['too many rules', Array.from({ length: 21 }, (_, i) => `hide=${i + 1}%7CR`).join('&')],
  ])('rejects %s', async (_what, qs) => {
    const res = await request(makeApp()).get(`/api/events/firewall?${qs}`);
    expect(res.status).toBe(400);
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

describe('GET /api/events/firewall/rules', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async () => [
      { device_id: 4, device_name: 'RTR01', prefix: 'MTM-FW-DROP mtm#3ls6', n: '2194', last_seen: '2026-11-13T12:00:00.000Z' },
      { device_id: 4, device_name: 'RTR01', prefix: 'PERMIT-OOBM-ADMIN', n: '4', last_seen: '2026-11-13T11:00:00.000Z' },
    ] as never);
  });

  it('lists the prefixes that logged, per device, with counts and tags', async () => {
    const res = await request(makeApp()).get('/api/events/firewall/rules?deviceId=4');
    expect(res.status).toBe(200);
    expect(res.body.rules).toEqual([
      { deviceId: 4, deviceName: 'RTR01', prefix: 'MTM-FW-DROP mtm#3ls6', tag: '3ls6', count: 2194, lastSeen: '2026-11-13T12:00:00.000Z' },
      { deviceId: 4, deviceName: 'RTR01', prefix: 'PERMIT-OOBM-ADMIN', tag: null, count: 4, lastSeen: '2026-11-13T11:00:00.000Z' },
    ]);
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('GROUP BY e.device_id, d.name, 3');
    expect(sql).toContain('e.device_id = $2');
    expect(params).toEqual([expect.any(String), 4]);
  });

  it('rejects a bad since', async () => {
    const res = await request(makeApp()).get('/api/events/firewall/rules?since=yesterday');
    expect(res.status).toBe(400);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('ends a custom window at until (#489)', async () => {
    const res = await request(makeApp()).get('/api/events/firewall/rules?since=2026-11-01T00:00:00Z&until=2026-11-02T00:00:00Z');
    expect(res.status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('e.event_time < $2');
    expect(params).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z']);
  });
});

describe('GET /api/events/firewall?until= (custom window, #489)', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('COUNT(*)')) return [{ total: '0' }] as never;
      return [] as never;
    });
  });

  it('keeps lines from since up to, not including, until', async () => {
    const res = await request(makeApp()).get('/api/events/firewall?since=2026-11-01T08:00:00Z&until=2026-11-01T09:30:00Z');
    expect(res.status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/e\.event_time >= \$1[\s\S]*e\.event_time < \$2/);
    expect(params.slice(0, 2)).toEqual(['2026-11-01T08:00:00.000Z', '2026-11-01T09:30:00.000Z']);
  });

  it('applies to the grouped view too', async () => {
    mockedQuery.mockImplementation(async () => [] as never);
    const res = await request(makeApp()).get('/api/events/firewall?view=grouped&since=2026-11-01T08:00:00Z&until=2026-11-01T09:30:00Z');
    expect(res.status).toBe(200);
    expect(mockedQuery.mock.calls.some((c) => String(c[0]).includes('e.event_time < $2'))).toBe(true);
  });

  it.each([
    ['not a date', 'until=soon'],
    ['before since', 'since=2026-11-02T00:00:00Z&until=2026-11-01T00:00:00Z'],
    ['equal to since', 'since=2026-11-02T00:00:00Z&until=2026-11-02T00:00:00Z'],
  ])('rejects an until that is %s', async (_what, qs) => {
    const res = await request(makeApp()).get(`/api/events/firewall?${qs}`);
    expect(res.status).toBe(400);
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});
