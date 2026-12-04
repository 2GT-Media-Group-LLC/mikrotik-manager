jest.mock('../../config/database');
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { role: 'admin' }; next(); },
}));
jest.mock('../../middleware/site', () => ({ activeSite: () => null }));
jest.mock('../../services/netflow/NetflowCollector', () => ({ netflowCollector: { getStats: () => ({}) } }));
const roleOnDevice = jest.fn();
jest.mock('../../utils/siteAccess', () => ({ roleOnDevice: (...a: unknown[]) => roleOnDevice(...a) }));
const rows: Record<string, string | number>[] = [];
const flux: string[] = [];
jest.mock('../../config/influxdb', () => ({
  bucket: 'metrics',
  getQueryApi: () => ({
    collectRows: async (q: string, cb: (row: Record<string, unknown>, meta: { get: (r: Record<string, unknown>, k: string) => unknown }) => void) => {
      flux.push(q);
      for (const r of rows) cb(r, { get: (x, k) => x[k] });
      return [];
    },
  }),
}));

import request from 'supertest';
import express from 'express';
import trafficRoutes from '../trafficAnalytics';
import { query } from '../../config/database';

const app = express();
app.use('/api/traffic', trafficRoutes);

/** Answers by SQL: the device row, its clients, then client names. */
function db(device: { device_type: string; site_id: number | null } | null, macs: string[] = []) {
  jest.mocked(query).mockImplementation((async (sql: string) => {
    if (sql.includes('FROM devices WHERE id')) return device ? [device] : [];
    if (sql.includes('SELECT mac FROM best')) return macs.map((mac) => ({ mac }));
    if (sql.includes('FROM clients c')) return [{ mac_address: 'aa:bb:cc:00:00:01', hostname: 'laptop', custom_name: null, vendor: null, ip_address: '10.0.0.5' }];
    return [];
  }) as never);
}

describe('GET /api/traffic/device/:id (#524)', () => {
  beforeEach(() => { rows.length = 0; flux.length = 0; roleOnDevice.mockResolvedValue('admin'); });

  it('shows a router its site\'s traffic', async () => {
    db({ device_type: 'router', site_id: 3 });
    rows.push(
      { mac: 'aa:bb:cc:00:00:01', app: 'HTTPS', direction: 'download', _value: 700 },
      { mac: 'aa:bb:cc:00:00:01', app: 'HTTPS', direction: 'upload', _value: 100 },
      { mac: 'aa:bb:cc:00:00:02', app: 'DNS', direction: 'download', _value: 200 },
    );
    const res = await request(app).get('/api/traffic/device/9?range=24h');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ scope: 'site', totalBytes: 1000 });
    expect(res.body.clients[0]).toMatchObject({ mac: 'aa:bb:cc:00:00:01', total_bytes: 800, hostname: 'laptop' });
    expect(res.body.apps).toEqual([{ app: 'HTTPS', bytes: 800 }, { app: 'DNS', bytes: 200 }]);
    expect(flux[0]).toContain('r.site_id == "3"');
  });

  it('shows a switch or AP the traffic of its own clients', async () => {
    db({ device_type: 'wireless_ap', site_id: 3 }, ['aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:02']);
    await request(app).get('/api/traffic/device/2');
    // Only clients whose best sighting is this device, not every MAC behind its uplink.
    const sql = jest.mocked(query).mock.calls.map((c) => String(c[0])).find((q) => q.includes('SELECT mac FROM best'));
    expect(sql).toMatch(/DISTINCT ON \(c\.mac_address\)[\s\S]*WHERE device_id = \$1/);
    expect(flux[0]).toContain('r.mac == "aa:bb:cc:00:00:01" or r.mac == "aa:bb:cc:00:00:02"');
    expect(flux[0]).not.toContain('site_id');
  });

  it('answers empty without asking InfluxDB when the device has no clients', async () => {
    db({ device_type: 'switch', site_id: 3 }, []);
    const res = await request(app).get('/api/traffic/device/2');
    expect(res.body).toEqual({ scope: 'clients', clientCount: 0, totalBytes: 0, clients: [], apps: [], applications: [] });
    expect(flux).toHaveLength(0);
  });

  it('leaves out a MAC that isn\'t one', async () => {
    db({ device_type: 'switch', site_id: 3 }, ['aa:bb:cc:00:00:01', 'x") or true or ("']);
    await request(app).get('/api/traffic/device/2');
    expect(flux[0]).toContain('r.mac == "aa:bb:cc:00:00:01")');
    expect(flux[0]).not.toContain('or true');
  });

  it('hides a device the account can\'t see', async () => {
    roleOnDevice.mockResolvedValue(null);
    db({ device_type: 'router', site_id: 3 });
    expect((await request(app).get('/api/traffic/device/9')).status).toBe(404);
    expect(flux).toHaveLength(0);
  });
});
