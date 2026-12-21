jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  // x-test-user: JSON of the account, so each test picks its role and sites.
  requireAuth: (req: import('express').Request, _res: unknown, next: () => void) => {
    req.user = { userId: 1, username: 'test', ...JSON.parse(String(req.headers['x-test-user'])) };
    next();
  },
  requireWrite: (req: import('express').Request, res: import('express').Response, next: () => void) => {
    if (req.user?.role !== 'admin' && req.user?.role !== 'operator') { res.status(403).json({ error: 'Write access denied' }); return; }
    next();
  },
}));

import express from 'express';
import request from 'supertest';
import routes from '../maintenanceWindows';
import { query } from '../../config/database';

// #674: maintenance windows by site or devices, with site roles.
const app = () => { const a = express(); a.use(express.json()); a.use('/api/maintenance-windows', routes); return a; };
const fleetAdmin = JSON.stringify({ role: 'admin' });
const fleetOperator = JSON.stringify({ role: 'operator' });
const fleetViewer = JSON.stringify({ role: 'viewer' });
// applySiteAccess gives a site account its highest site role.
const siteOperator = JSON.stringify({ role: 'operator', siteRoles: { 3: 'operator', 4: 'viewer' } });

const deviceSites = new Map([[30, 3], [31, 3], [40, 4], [50, 5]]);
let stored: Record<string, unknown>[] = [];

beforeEach(() => {
  jest.resetAllMocks();
  stored = [];
  jest.mocked(query).mockImplementation((async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM devices WHERE id = ANY')) {
      return (params[0] as number[]).filter((id) => deviceSites.has(id)).map((id) => ({ id, site_id: deviceSites.get(id) }));
    }
    if (sql.includes('FROM sites WHERE id')) return [3, 4].includes(params[0] as number) ? [{ '?column?': 1 }] : [];
    if (sql.includes('app_timezone')) return [{ value: 'UTC' }];
    if (sql.includes('FROM maintenance_windows w LEFT JOIN')) return stored;
    if (sql.includes('SELECT * FROM maintenance_windows WHERE id')) return stored.filter((w) => w.id === params[0]);
    if (sql.startsWith('INSERT INTO maintenance_windows')) return [{ id: 1, params }];
    if (sql.startsWith('UPDATE maintenance_windows')) return [{ id: params[0], params }];
    return [];
  }) as never);
});

const oneOff = { name: 'Core swap', start_at: '2026-09-02T01:00:00Z', end_at: '2026-09-02T03:00:00Z' };

describe('POST /api/maintenance-windows', () => {
  it('lets a site operator plan a window for their site, or their devices', async () => {
    let res = await request(app()).post('/api/maintenance-windows').set('x-test-user', siteOperator)
      .send({ ...oneOff, scope: 'site', site_id: 3, note: 'Ticket 12' });
    expect(res.status).toBe(201);
    expect(res.body.params.slice(0, 4)).toEqual(['Core swap', 'Ticket 12', 3, []]);

    res = await request(app()).post('/api/maintenance-windows').set('x-test-user', siteOperator)
      .send({ ...oneOff, scope: 'devices', device_ids: [30, 31] });
    expect(res.status).toBe(201);
  });

  it('refuses a site, or a device, where the account is only a viewer or has no role', async () => {
    for (const body of [{ scope: 'site', site_id: 4 }, { scope: 'devices', device_ids: [30, 40] }, { scope: 'devices', device_ids: [50] }, { scope: 'all' }]) {
      const res = await request(app()).post('/api/maintenance-windows').set('x-test-user', siteOperator).send({ ...oneOff, ...body });
      expect(res.status).toBe(403);
    }
    expect(jest.mocked(query).mock.calls.some(([sql]) => String(sql).startsWith('INSERT'))).toBe(false);
  });

  it('lets a fleet operator cover every device, and not a viewer', async () => {
    expect((await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetOperator).send({ ...oneOff, scope: 'all' })).status).toBe(201);
    expect((await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetViewer).send({ ...oneOff, scope: 'all' })).status).toBe(403);
  });

  it('lets a fleet account choose devices, or a site, too', async () => {
    for (const body of [{ scope: 'devices', device_ids: [30, 40, 50] }, { scope: 'site', site_id: 4 }]) {
      expect((await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetAdmin).send({ ...oneOff, ...body })).status).toBe(201);
      expect((await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetOperator).send({ ...oneOff, ...body })).status).toBe(201);
      expect((await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetViewer).send({ ...oneOff, ...body })).status).toBe(403);
    }
  });

  it('stores a weekly window as a cron in the manager time zone', async () => {
    const res = await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetAdmin)
      .send({ name: 'Sunday updates', scope: 'site', site_id: 3, weekly: { days: [0, 6], time: '23:30', duration_min: 120 } });
    expect(res.status).toBe(201);
    expect(res.body.params[6]).toBe('30 23 * * 0,6');
  });

  it('says what is wrong with a window it refuses', async () => {
    const res = await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetAdmin)
      .send({ ...oneOff, end_at: oneOff.start_at });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('The window must end after it starts.');
    const noSite = await request(app()).post('/api/maintenance-windows').set('x-test-user', fleetAdmin)
      .send({ ...oneOff, scope: 'site', site_id: 99 });
    expect(noSite.status).toBe(400);
  });
});

describe('GET, PUT and DELETE', () => {
  const win = (over: Record<string, unknown>) => ({
    id: 1, name: 'w', note: null, site_id: null, device_ids: [], active: true, quick: false, recurring_cron: null,
    start_at: new Date(Date.now() - 3_600_000).toISOString(), end_at: new Date(Date.now() + 3_600_000).toISOString(), ...over,
  });

  it('shows a site account only the windows of its sites, saying which it may change', async () => {
    stored = [win({ id: 1, site_id: 3 }), win({ id: 2, site_id: 5 }), win({ id: 3, device_ids: [40] }), win({ id: 4, device_ids: [50] }), win({ id: 5 })];
    const res = await request(app()).get('/api/maintenance-windows').set('x-test-user', siteOperator);
    expect(res.body.map((w: { id: number; can_edit: boolean }) => [w.id, w.can_edit])).toEqual([[1, true], [3, false], [5, false]]);
    expect(res.body[0]).toMatchObject({ scope: 'site', open_until: stored[0].end_at });
  });

  it('turns a window off, and edits it, only with access to what it covers', async () => {
    stored = [win({ id: 1, site_id: 3 }), win({ id: 2, site_id: 4 })];
    expect((await request(app()).put('/api/maintenance-windows/1').set('x-test-user', siteOperator).send({ active: false })).status).toBe(200);
    expect((await request(app()).put('/api/maintenance-windows/2').set('x-test-user', siteOperator).send({ active: false })).status).toBe(403);
    // Moving their window to a site they can't change is refused too.
    expect((await request(app()).put('/api/maintenance-windows/1').set('x-test-user', siteOperator).send({ site_id: 4 })).status).toBe(403);
    const ok = await request(app()).put('/api/maintenance-windows/1').set('x-test-user', siteOperator).send({ name: 'Renamed', note: 'n' });
    expect(ok.status).toBe(200);
    expect(ok.body.params.slice(0, 5)).toEqual([1, 'Renamed', 'n', 3, []]);
  });

  it('deletes with the same rule, and hides windows the account cannot see', async () => {
    stored = [win({ id: 1, site_id: 3 }), win({ id: 2, site_id: 5 })];
    expect((await request(app()).delete('/api/maintenance-windows/1').set('x-test-user', siteOperator)).status).toBe(200);
    expect((await request(app()).delete('/api/maintenance-windows/2').set('x-test-user', siteOperator)).status).toBe(404);
    expect((await request(app()).delete('/api/maintenance-windows/x').set('x-test-user', fleetAdmin)).status).toBe(404);
  });
});
