/**
 * A DHCP server's settings, as the routes take them: a lease script runs on
 * the router, so it's a command (admin role), never part of an operator's
 * settings edit; nor is any setting the form doesn't know.
 */
let user: Record<string, unknown> = { userId: 2, username: 'op', role: 'operator' };
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = user; next(); },
  };
});
jest.mock('../../config/database');
jest.mock('../../config/redis', () => ({ redis: {}, limiterRedis: () => ({}), createRedisConnection: () => ({}) }));
jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));
jest.mock('../../utils/siteAccess', () => ({
  ...jest.requireActual('../../utils/siteAccess'),
  deviceSiteAccess: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/changeGuard/deviceLock', () => ({
  ...jest.requireActual('../../services/changeGuard/deviceLock'),
  deviceWriteLock: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const mockExecute = jest.fn(async (..._args: unknown[]) => [] as Record<string, string>[]);
jest.mock('../../services/mikrotik/DeviceCollector', () => {
  const actual = jest.requireActual('../../services/mikrotik/DeviceCollector');
  class FakeCollector {
    client = { execute: mockExecute };
    connect = jest.fn(async () => undefined);
    disconnect = jest.fn();
    addDhcpServer = (p: Record<string, string>, proto: string) => mockExecute(proto === 'ipv4' ? '/ip/dhcp-server/add' : '/ipv6/dhcp-server/add', p);
    updateDhcpServer = (id: string, p: Record<string, string>) => mockExecute('/ip/dhcp-server/set', { '.id': id, ...p });
    getDhcpServers = async () => [];
    addDhcpPool = (p: Record<string, string>) => mockExecute('/ip/pool/add', p);
    getDhcpPools = async () => [];
    addStaticDhcpLease = (p: Record<string, string>) => mockExecute('/ip/dhcp-server/lease/add', p);
  }
  return { ...actual, DeviceCollector: FakeCollector };
});

import request from 'supertest';
import express from 'express';
import { query } from '../../config/database';

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api/network-services', require('../networkServices').default);
});

beforeEach(() => {
  user = { userId: 2, username: 'op', role: 'operator' };
  mockExecute.mockClear();
  jest.mocked(query).mockReset();
  jest.mocked(query).mockImplementation((async (sql: string) =>
    (/FROM devices WHERE id/.test(sql) ? [{ id: 7, name: 'r1', ip_address: '192.0.2.1' }] : [])) as never);
});

const form = { name: 'dhcp1', interface: 'bridge', 'address-pool': 'pool1', 'lease-time': '00:10:00' };

describe('DHCP server settings', () => {
  it('refuses a lease script from an operator before reaching the router', async () => {
    const res = await request(app).post('/api/network-services/dhcp/server?deviceId=7')
      .send({ protocol: 'ipv4', ...form, 'lease-script': ':log info x' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/lease-script runs a script/);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('refuses it on an edit too, and from an admin (it belongs in a command)', async () => {
    user = { userId: 1, username: 'admin', role: 'admin' };
    const res = await request(app).put('/api/network-services/dhcp/server/*1?deviceId=7')
      .send({ protocol: 'ipv4', ...form, 'lease-script': ':log info x' });
    expect(res.status).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('refuses a setting it doesn\'t know', async () => {
    const res = await request(app).put('/api/network-services/dhcp/server/*1?deviceId=7')
      .send({ protocol: 'ipv6', ...form, 'not-a-setting': 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Unknown setting: not-a-setting');
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('still writes the form\'s own settings', async () => {
    const res = await request(app).post('/api/network-services/dhcp/server?deviceId=7').send({ protocol: 'ipv4', ...form });
    expect(res.status).toBe(200);
    expect(mockExecute).toHaveBeenCalledWith('/ip/dhcp-server/add', form);
    const put = await request(app).put('/api/network-services/dhcp/server/*1?deviceId=7').send({ protocol: 'ipv4', ...form });
    expect(put.status).toBe(200);
    expect(mockExecute).toHaveBeenCalledWith('/ip/dhcp-server/set', { '.id': '*1', ...form });
  });

  it('keeps script fields out of pools and static leases as well', async () => {
    let res = await request(app).post('/api/network-services/dhcp/pool?deviceId=7')
      .send({ protocol: 'ipv4', name: 'p', ranges: '192.0.2.10-192.0.2.20', 'on-event': 'x' });
    expect(res.status).toBe(403);
    res = await request(app).post('/api/network-services/dhcp/static-lease?deviceId=7')
      .send({ protocol: 'ipv4', address: '192.0.2.5', 'mac-address': '02:00:00:00:00:01', '.id': '*9' });
    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
    res = await request(app).post('/api/network-services/dhcp/static-lease?deviceId=7')
      .send({ protocol: 'ipv4', address: '192.0.2.5', 'mac-address': '02:00:00:00:00:01' });
    expect(res.status).toBe(200);
  });

  it('a viewer still can\'t write at all', async () => {
    user = { userId: 3, username: 'v', role: 'viewer' };
    const res = await request(app).post('/api/network-services/dhcp/server?deviceId=7').send({ protocol: 'ipv4', ...form });
    expect(res.status).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });
});
