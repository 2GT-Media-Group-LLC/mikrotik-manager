jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('../../services/netflow/NetflowCollector', () => ({ netflowCollector: { refreshDevices: jest.fn() } }));
jest.mock('../../config/influxdb', () => ({ bucket: 'metrics', getQueryApi: () => ({}), getWriteApi: () => ({}) }));

import type { Request } from 'express';
import { sessionFilters } from '../sessions';

const req = (query: Record<string, unknown>, siteId: unknown = null) => ({ query, siteId } as unknown as Request);
const ok = (q: Record<string, unknown>, siteId: unknown = null) => {
  const f = sessionFilters(req(q, siteId));
  if ('error' in f) throw new Error(f.error);
  return f;
};

describe('session filters: one address, or two talking to each other (#649)', () => {
  it('matches one address at either end, real or translated, as before', () => {
    const f = ok({ address: '192.0.2.10' });
    expect(f.where[1]).toBe('((s.client_addr = $2 OR s.client_nat_addr = $2) OR (s.server_addr = $2 OR s.server_nat_addr = $2))');
    expect(f.params[1]).toBe('192.0.2.10');
  });

  it('takes the other end alone the same way', () => {
    const f = ok({ peer: '2001:DB8::7' });
    expect(f.where[1]).toContain('s.server_addr = $2');
    expect(f.params[1]).toBe('2001:db8::7');
  });

  it('with both, wants one at each end, whichever opened the connection', () => {
    const f = ok({ address: '192.0.2.10', peer: '198.51.100.20' });
    expect(f.where[1]).toBe(
      '(((s.client_addr = $2 OR s.client_nat_addr = $2) AND (s.server_addr = $3 OR s.server_nat_addr = $3))'
      + ' OR ((s.client_addr = $3 OR s.client_nat_addr = $3) AND (s.server_addr = $2 OR s.server_nat_addr = $2)))');
    expect(f.params.slice(1)).toEqual(['192.0.2.10', '198.51.100.20']);
  });

  it('keeps the time window and the site scope alongside', () => {
    const since = '2026-12-19T10:00:00.000Z', until = '2026-12-19T12:00:00.000Z';
    const f = ok({ address: '192.0.2.10', peer: '198.51.100.20', since, until }, [3]);
    expect(f.where[0]).toBe('s.ended_at >= $1');
    expect(f.where[1]).toBe('s.started_at <= $2');
    expect(f.params.slice(0, 2)).toEqual([since, until]);
    expect(f.where.at(-1)).toContain('site_id = 3');
  });

  it('refuses an other end that is not an address', () => {
    for (const peer of ["1.1.1.1' OR 1=1", 'nas.lan', ['192.0.2.1', '192.0.2.2']]) {
      expect(sessionFilters(req({ peer }))).toHaveProperty('error');
    }
  });

  it('ignores an empty other end', () => {
    expect(ok({ peer: ' ' }).where).toHaveLength(1);
  });
});
