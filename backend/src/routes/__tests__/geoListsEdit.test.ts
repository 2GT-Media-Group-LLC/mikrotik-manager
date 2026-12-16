/**
 * Editing a country or AS list with one site picked at the top (#594): the
 * dialog only sends the routers in view, so the list's routers in other sites
 * must stay, not be marked for removal.
 */
let user: Record<string, unknown> = { userId: 1, username: 'a', role: 'admin' };
let siteId: number | number[] | null = null;
jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown; siteId?: unknown }, _res: unknown, next: () => void) => { req.user = user; req.siteId = siteId; next(); },
  };
});
jest.mock('../../config/database');
jest.mock('../../services/geoLists', () => ({ startListSync: jest.fn() }));

import request from 'supertest';
import express from 'express';
import { query, queryOne } from '../../config/database';

let app: express.Express;
beforeAll(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  app = express();
  app.use(express.json());
  app.use('/api/geo-lists', require('../geoLists').default);
});

// Routers 1 and 2 in site 10, router 3 in site 20; the list is on 1 and 3.
const SITE: Record<number, number> = { 1: 10, 2: 10, 3: 20 };
let onList: Record<number, string> = {};

beforeEach(() => {
  user = { userId: 1, username: 'a', role: 'admin' };
  siteId = null;
  onList = { 1: 'synced', 3: 'synced' };
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockReset();
  jest.mocked(queryOne).mockImplementation((async (sql: string) =>
    (/FROM geo_address_lists WHERE id|UPDATE geo_address_lists SET deleting/.test(sql) ? { id: 5, name: 'geo-allow', deleting: false } : null)) as never);
  jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/SELECT id, site_id FROM devices WHERE id = ANY/.test(sql)) {
      return (params![0] as number[]).map((id) => ({ id, site_id: SITE[id] }));
    }
    if (/FROM geo_address_list_devices g JOIN devices d/.test(sql)) {
      return Object.keys(onList).map(Number).map((id) => ({ device_id: id, site_id: SITE[id] }));
    }
    if (/^\s*INSERT INTO geo_address_list_devices/.test(sql)) {
      const d = params![1] as number;
      onList[d] = onList[d] === 'removing' ? 'pending' : onList[d] ?? 'pending';
    }
    if (/SET state = 'removing'/.test(sql)) {
      const ids = params![1] as number[] | undefined;
      for (const d of Object.keys(onList).map(Number)) {
        const named = !ids || ids.includes(d);
        // PUT marks the routers left out (NOT ANY); DELETE the ones named, or all.
        if (/NOT \(device_id/.test(sql) ? !named : named) onList[d] = 'removing';
      }
    }
    return [];
  }) as never);
});

const edit = (deviceIds: number[]) => request(app).put('/api/geo-lists/5')
  .send({ name: 'geo-allow', kind: 'country', codes: ['NL'], family: 'ipv4', device_ids: deviceIds, notes: '' });

describe('PUT /api/geo-lists/:id', () => {
  it('keeps the routers of other sites when one site is picked', async () => {
    siteId = 10;
    const res = await edit([1, 2]);
    expect(res.status).toBe(200);
    expect(onList).toEqual({ 1: 'synced', 2: 'pending', 3: 'synced' });
  });

  it('still takes a router in view off the list', async () => {
    siteId = 10;
    expect((await edit([])).status).toBe(200);
    expect(onList).toEqual({ 1: 'removing', 3: 'synced' });
  });

  it('with all sites in view, takes off whatever was left out', async () => {
    expect((await edit([1])).status).toBe(200);
    expect(onList).toEqual({ 1: 'synced', 3: 'removing' });
  });
});

describe('DELETE /api/geo-lists/:id (#639)', () => {
  it('with one site picked, takes the list off that site\'s routers only', async () => {
    siteId = 10;
    const res = await request(app).delete('/api/geo-lists/5');
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ partial: true });
    expect(res.body.message).toMatch(/stays on 1 router in other sites/);
    expect(onList).toEqual({ 1: 'removing', 3: 'synced' });
  });

  it('with one site picked that has none of its routers, says to pick All sites', async () => {
    siteId = 10;
    onList = { 3: 'synced' };
    const res = await request(app).delete('/api/geo-lists/5');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Pick All sites/);
  });

  it('with all sites in view, takes it off every router', async () => {
    const res = await request(app).delete('/api/geo-lists/5');
    expect(res.status).toBe(202);
    expect(res.body.partial).toBeUndefined();
    expect(onList).toEqual({ 1: 'removing', 3: 'removing' });
  });
});
