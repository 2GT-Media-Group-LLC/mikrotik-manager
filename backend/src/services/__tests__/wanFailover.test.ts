jest.mock('../../config/database', () => ({ query: jest.fn() }));
jest.mock('../AlertService', () => ({ alertService: { dispatch: jest.fn() } }));
import { checkWanFailover, invalidateWanFailoverCache } from '../wanFailover';
import { query } from '../../config/database';
import { alertService } from '../AlertService';
import { WF_COMMENT } from '../../utils/wanFailover';

const dispatch = jest.mocked(alertService.dispatch);
const db = jest.mocked(query);
const config = { mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1', backupGateway: '', probes: ['1.1.1.1'], backupDistance: 10 };
const device = { id: 7, name: 'branch-2' };

const routes = (on: 'main' | 'backup') => ({
  routes: [
    { 'dst-address': '0.0.0.0/0', gateway: '1.1.1.1', distance: '1', active: on === 'main' ? 'true' : 'false', comment: WF_COMMENT.main },
    { 'dst-address': '0.0.0.0/0', gateway: 'lte1', distance: '10', active: on === 'backup' ? 'true' : 'false', comment: WF_COMMENT.backup },
  ],
  addresses: [],
});

/** The database as the poll sees it: one router with failover, last seen on `uplink`. */
function stored(state: string | null, uplink: string | null) {
  db.mockImplementation(async (sql: string) => (sql.startsWith('SELECT device_id, config') ? [{ device_id: 7, config, state, uplink }] : []) as never);
}

beforeEach(() => { db.mockReset(); dispatch.mockReset(); dispatch.mockResolvedValue(undefined); invalidateWanFailoverCache(); });

describe('uplink check on the poll (#654)', () => {
  it('leaves routers without failover alone, without reading the device', async () => {
    db.mockResolvedValue([] as never);
    const reader = { readDefaultRoutes: jest.fn() };
    expect(await checkWanFailover(reader, { id: 9, name: 'x' })).toBe(false);
    expect(reader.readDefaultRoutes).not.toHaveBeenCalled();
  });

  it('records the switch to backup, with history, an event and the wan_failover alert', async () => {
    stored('main', 'main');
    expect(await checkWanFailover({ readDefaultRoutes: async () => routes('backup') }, device)).toBe(true);
    const sqls = db.mock.calls.map((c) => String(c[0]));
    expect(db.mock.calls.find((c) => String(c[0]).startsWith('UPDATE wan_failover'))?.[1]).toEqual([7, 'backup', 'backup']);
    expect(db.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO wan_failover_events'))?.[1]).toEqual([7, 'backup', 'main', 'lte1']);
    expect(sqls.some((s) => s.startsWith('DELETE FROM wan_failover_events'))).toBe(true);
    expect(sqls.some((s) => s.includes('INSERT INTO events'))).toBe(true);
    expect(dispatch).toHaveBeenCalledWith('wan_failover', 'branch-2 switched to its backup uplink (lte1): the main uplink (ether1) stopped answering its probes.',
      expect.objectContaining({ deviceId: 7, deviceName: 'branch-2' }));
  });

  it('raises wan_recovered on the way back, and nothing while it stays put', async () => {
    stored('backup', 'backup');
    await checkWanFailover({ readDefaultRoutes: async () => routes('main') }, device);
    expect(dispatch).toHaveBeenCalledWith('wan_recovered', 'branch-2 is back on its main uplink (ether1).', expect.anything());
    dispatch.mockClear();
    db.mockClear();
    // The cached row now says main: the next poll on main changes nothing.
    expect(await checkWanFailover({ readDefaultRoutes: async () => routes('main') }, device)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(db.mock.calls.some((c) => String(c[0]).startsWith('INSERT INTO wan_failover_events'))).toBe(false);
  });

  it('keeps the stored state when the device can\'t be read', async () => {
    stored('main', 'main');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await checkWanFailover({ readDefaultRoutes: async () => { throw new Error('timeout'); } }, device)).toBe(false);
    warn.mockRestore();
    expect(db.mock.calls.some((c) => String(c[0]).startsWith('UPDATE'))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
