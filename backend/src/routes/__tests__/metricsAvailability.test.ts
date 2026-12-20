jest.mock('../../config/database');
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), bucket: 'test' }));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import request from 'supertest';
import express from 'express';
import metricsRoutes from '../metrics';
import { query } from '../../config/database';

// #674: planned downtime is left out of a device's availability, and shown beside it.
describe('GET /api/metrics/device/:id/availability', () => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const outages = [
    // A 20-minute Sunday update, planned throughout.
    { id: 1, went_offline_at: ago(3000), came_back_online_at: ago(2980), duration_seconds: 1200,
      planned_until: ago(2980), planned_kind: 'window', planned_reason: 'the maintenance window "Sunday updates"', maintenance_window_id: 7 },
    // A real 30-minute outage.
    { id: 2, went_offline_at: ago(1000), came_back_online_at: ago(970), duration_seconds: 1800,
      planned_until: null, planned_kind: null, planned_reason: null, maintenance_window_id: null },
    // A firmware upgrade that took 10 minutes longer than its planned period.
    { id: 3, went_offline_at: ago(500), came_back_online_at: ago(480), duration_seconds: 1200,
      planned_until: ago(490), planned_kind: 'rollout', planned_reason: 'a firmware upgrade', maintenance_window_id: null },
  ];

  beforeEach(() => {
    jest.mocked(query).mockReset();
    jest.mocked(query).mockImplementation((async (sql: string) => (sql.includes('FROM device_availability') ? outages : [])) as never);
  });

  it('counts only the unplanned time and outages', async () => {
    const app = express();
    app.use('/api/metrics', metricsRoutes);
    const res = await request(app).get('/api/metrics/device/5/availability?range=30d');
    expect(res.status).toBe(200);
    expect(res.body.totalOutageSec).toBe(30 * 60 + 10 * 60);
    expect(res.body.plannedOutageSec).toBe(20 * 60 + 10 * 60);
    expect(res.body.totalOutages).toBe(2);
    expect(res.body.plannedOutages).toBe(1);
    expect(res.body.longestOutageSec).toBe(30 * 60);
    expect(res.body.uptimePct).toBeCloseTo(100 * (1 - 2400 / (30 * 86400)), 2);
    expect(res.body.outages[0]).toMatchObject({ planned_kind: 'window', planned_reason: 'the maintenance window "Sunday updates"' });
    expect(res.body.plannedNow).toBeNull();
  });
});
