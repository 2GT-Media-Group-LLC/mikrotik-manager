import express from 'express';
import request from 'supertest';

/** Who may see and change a shared address list (#709), by site. */
jest.mock('../../config/database', () => ({ query: jest.fn(), queryOne: jest.fn(), pool: { connect: jest.fn() } }));
jest.mock('../../services/sharedLists', () => ({ entriesOf: jest.fn(async () => [{ address: '192.0.2.1', comment: '', disabled: false }]), planForDevice: jest.fn(), startSharedSync: jest.fn() }));
let user: Record<string, unknown> = {};
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: { user?: unknown }, _r: unknown, next: () => void) => { req.user = user; next(); },
  requireWrite: (_q: unknown, _r: unknown, next: () => void) => next(),
}));
let sites: number[] | null = null;
jest.mock('../../middleware/site', () => ({ activeSite: () => sites, writableScope: () => sites }));

import { query, queryOne, pool } from '../../config/database';
import { startSharedSync } from '../../services/sharedLists';

const app = express();
app.use(express.json());
// eslint-disable-next-line @typescript-eslint/no-require-imports
app.use('/l', require('../sharedLists').default);

// Devices 1 (site 1) and 2 (site 2) are on list 5; 3 (site 1) isn't.
const siteOf: Record<number, number> = { 1: 1, 2: 2, 3: 1 };
const db = { query: jest.fn(async () => ({ rows: [{ id: 5 }] })), release: jest.fn() };
beforeEach(() => {
  jest.clearAllMocks();
  user = { siteRoles: { 1: 'operator' } }; sites = [1];
  jest.mocked(pool.connect).mockResolvedValue(db as never);
  jest.mocked(queryOne).mockImplementation((async (sql: string) => (/FROM shared_address_lists WHERE id/.test(sql) ? { id: 5, name: 'Trusted', family: 'ipv4', replace_others: false, notes: null } : null)) as never);
  jest.mocked(query).mockImplementation((async (sql: string, args: unknown[] = []) => {
    if (/SELECT id, site_id FROM devices/.test(sql)) return (args[0] as number[]).map((id) => ({ id, site_id: siteOf[id] }));
    if (/SELECT s\.device_id, d\.site_id/.test(sql)) return [{ device_id: 1, site_id: 1 }, { device_id: 2, site_id: 2 }];
    if (/FROM shared_address_lists ORDER/.test(sql)) return [{ id: 5, name: 'Trusted' }, { id: 6, name: 'Elsewhere' }];
    if (/FROM shared_address_list_entries ORDER/.test(sql)) return [{ list_id: 5, address: '192.0.2.1' }, { list_id: 6, address: '192.0.2.99' }];
    if (/s\.added/.test(sql)) return [{ list_id: 5, device_id: 1 }];
    return [];
  }) as never);
});
const put = (over: Record<string, unknown>) => request(app).put('/l/5').send({ name: 'Trusted', family: 'ipv4', entries: [{ address: '192.0.2.1' }], device_ids: [1], ...over });
const wrote = (re: RegExp) => jest.mocked(query).mock.calls.filter(([sql]) => re.test(String(sql)));

it('shows a site-scoped account only the lists on its own routers', async () => {
  const res = await request(app).get('/l');
  expect(res.body.lists.map((l: { id: number }) => l.id)).toEqual([5]);
  expect(JSON.stringify(res.body)).not.toContain('192.0.2.99');
});

it('refuses changing the entries of a list that is on another site\'s routers', async () => {
  const res = await put({ entries: [{ address: '192.0.2.2' }] });
  expect(res.status).toBe(403);
  expect(startSharedSync).not.toHaveBeenCalled();
  expect(db.query).not.toHaveBeenCalled();
});

it('lets a site add its own router, and leaves the other site\'s alone', async () => {
  expect((await put({ device_ids: [1, 3] })).status).toBe(200);
  expect(startSharedSync).toHaveBeenCalledWith(5, [3]);
  expect(wrote(/DELETE|'removing' WHERE/)).toHaveLength(0);
});

it('refuses a router of another site', async () => {
  expect((await request(app).post('/l').send({ name: 'x', entries: [], device_ids: [2] })).status).toBe(403);
});

it('leaves the entries on a router taken off, unless asked', async () => {
  await put({ device_ids: [] });
  expect(wrote(/DELETE FROM shared_address_list_devices/)).toHaveLength(1);
  jest.clearAllMocks();
  await put({ device_ids: [], remove_entries: true });
  expect(wrote(/state = 'removing' WHERE/)).toHaveLength(1);
});

it('keeps the name and family', async () => {
  expect((await put({ name: 'Other' })).status).toBe(400);
});
