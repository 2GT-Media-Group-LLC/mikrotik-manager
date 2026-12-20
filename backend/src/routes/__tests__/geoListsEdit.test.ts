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
import { startListSync } from '../../services/geoLists';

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
let listRow: Record<string, unknown> = {};

beforeEach(() => {
  user = { userId: 1, username: 'a', role: 'admin' };
  siteId = null;
  onList = { 1: 'synced', 3: 'synced' };
  listRow = { id: 5, name: 'geo-allow', deleting: false, kind: 'country', codes: ['DE'], family: 'ipv4', notes: null };
  jest.mocked(startListSync).mockReset();
  jest.mocked(query).mockReset();
  jest.mocked(queryOne).mockReset();
  jest.mocked(queryOne).mockImplementation((async (sql: string) =>
    (/FROM geo_address_lists WHERE id|UPDATE geo_address_lists SET deleting/.test(sql) ? listRow : null)) as never);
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

const edit = (deviceIds: number[], codes = ['NL']) => request(app).put('/api/geo-lists/5')
  .send({ name: 'geo-allow', kind: 'country', codes, family: 'ipv4', device_ids: deviceIds, notes: '' });
const listUpdates = () => jest.mocked(query).mock.calls.filter(([sql]) => /UPDATE geo_address_lists SET kind/.test(String(sql)));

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

/**
 * What's in a list goes to every router it's on: changing its countries needs
 * write access to all of them, not just to the routers added or taken off.
 */
describe('PUT /api/geo-lists/:id across sites', () => {
  // A site-scoped operator in site 10 only; the list is also on router 3 in site 20.
  const siteOperator = () => {
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'operator' } };
    siteId = [10];
  };

  it('refuses a site operator changing the countries of a list on another site\'s router', async () => {
    siteOperator();
    const res = await edit([1], ['NL']);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/routers you can't change/);
    expect(listUpdates()).toHaveLength(0);
    expect(startListSync).not.toHaveBeenCalled();
    expect(onList).toEqual({ 1: 'synced', 3: 'synced' });
  });

  it('refuses it when the other site is one the account only views', async () => {
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'operator', 20: 'viewer' } };
    siteId = [10, 20];
    const res = await edit([1, 3], ['NL']);
    expect(res.status).toBe(403);
    expect(listUpdates()).toHaveLength(0);
  });

  it('allows it when the account is an operator in every site the list is on', async () => {
    user = { userId: 2, username: 'op', role: 'operator', siteRoles: { 10: 'operator', 20: 'admin' } };
    siteId = [10, 20];
    expect((await edit([1, 3], ['NL'])).status).toBe(200);
    expect(listUpdates()).toHaveLength(1);
    expect(startListSync).toHaveBeenCalledWith(5);
  });

  it('still lets a site operator add or take off its own routers', async () => {
    siteOperator();
    const res = await edit([1, 2], ['DE']);
    expect(res.status).toBe(200);
    expect(onList).toEqual({ 1: 'synced', 2: 'pending', 3: 'synced' });
    expect(startListSync).toHaveBeenCalledWith(5, [2]);
  });

  it('counts the same countries in another order as no change', async () => {
    siteOperator();
    listRow = { ...listRow, codes: ['DE', 'NL'] };
    expect((await edit([1], ['nl', 'DE'])).status).toBe(200);
  });

  it('lets a fleet operator with one site picked change it everywhere', async () => {
    user = { userId: 3, username: 'fleet', role: 'operator' };
    siteId = 10;
    expect((await edit([1], ['NL'])).status).toBe(200);
    expect(startListSync).toHaveBeenCalledWith(5);
  });
});
