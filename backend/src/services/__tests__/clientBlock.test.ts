jest.mock('../../config/database');
jest.mock('../mikrotik/DeviceCollector');
jest.mock('../changeGuard/ChangeGuard', () => ({
  withSafeApply: jest.fn(async (_d: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ result: await fn(), confirmed: true, autoReverting: false })),
}));
jest.mock('../changeGuard/deviceLock', () => ({ tryDeviceLock: jest.fn(async () => () => {}) }));
jest.mock('../topology/clientPath', () => ({ clientPath: jest.fn(async () => []) }));

import { query, queryOne } from '../../config/database';
import { DeviceCollector } from '../mikrotik/DeviceCollector';
import { withSafeApply } from '../changeGuard/ChangeGuard';
import { blockClient, unblockClient, blockComment } from '../clientBlock';

const MAC = 'aa:bb:cc:00:11:22';

/** Pretend devices: menu → entries, per device id. */
let menus: Record<number, Record<string, Record<string, string>[]>>;
let arp: Record<string, string>[];
let kicked: number[];

const devices: Record<number, Record<string, unknown>> = {
  1: { id: 1, name: 'gw', device_type: 'router', site_id: 5, wifi_package: 'wifi', capsman_flavor: null },
  2: { id: 2, name: 'ap', device_type: 'wireless_ap', site_id: 5, wifi_package: 'wifi', capsman_flavor: null },
  3: { id: 3, name: 'old-ap', device_type: 'wireless_ap', site_id: 5, wifi_package: 'wireless', capsman_flavor: null },
};

beforeEach(() => {
  jest.clearAllMocks();
  kicked = [];
  arp = [];
  menus = {
    1: { '/ip/firewall/raw': [{ '.id': '*1', comment: 'existing' }], '/ipv6/firewall/raw': [] },
    2: { '/interface/wifi/access-list': [] },
    3: { '/interface/wireless/access-list': [{ '.id': '*9', comment: 'keep' }] },
  };
  (queryOne as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => {
    if (/FROM clients c JOIN devices d/.test(sql)) return { device_id: 2, site_id: 5, device_type: 'wireless_ap' };
    if (/device_type = 'router' AND site_id/.test(sql)) return { id: 1 };
    if (/SELECT \* FROM devices WHERE id/.test(sql)) return devices[params[0] as number];
    if (/FROM client_blocks/.test(sql)) return null;
    return null;
  });
  (query as jest.Mock).mockImplementation(async (sql: string) => {
    if (/SELECT id, name, device_type, wifi_role FROM devices/.test(sql)) {
      return [
        { id: 1, name: 'gw', device_type: 'router', wifi_role: 'none' },
        { id: 2, name: 'ap', device_type: 'wireless_ap', wifi_role: 'standalone' },
        { id: 3, name: 'old-ap', device_type: 'wireless_ap', wifi_role: 'standalone' },
      ];
    }
    if (/client_type = 'wireless' AND active/.test(sql)) return [{ device_id: 2 }];
    return [];
  });
  (DeviceCollector as unknown as jest.Mock).mockImplementation((d: { id: number }) => {
    const session = {
      execute: jest.fn(async (cmd: string, params: Record<string, string> = {}) => {
        const menu = cmd.slice(0, cmd.lastIndexOf('/'));
        const verb = cmd.slice(cmd.lastIndexOf('/') + 1);
        if (cmd === '/ip/arp/print') return arp;
        if (cmd === '/ip/route/print') return [{ gateway: '192.0.2.1' }];
        const rows = menus[d.id][menu];
        if (!rows) throw new Error('no such command prefix');
        if (verb === 'print') return rows;
        if (verb === 'add') {
          const at = params['place-before'] ? rows.findIndex((r) => r['.id'] === params['place-before']) : rows.length;
          rows.splice(at, 0, { '.id': `*n${rows.length}`, ...params });
          return [];
        }
        if (verb === 'remove') { menus[d.id][menu] = rows.filter((r) => r['.id'] !== params['.id']); return []; }
        return [];
      }),
    };
    return {
      connect: jest.fn(), disconnect: jest.fn(), session: () => session,
      disconnectWirelessClient: jest.fn(async () => { kicked.push(d.id); return 1; }),
    };
  });
});

it('drops it first on the router (under Change Guard), rejects it on each AP, and kicks it', async () => {
  const out = await blockClient(MAC, { until: null, reason: 'test', username: 'rich', userId: 1 });
  expect(out.results.map((r) => [r.name, r.ok])).toEqual([['gw', true], ['ap', true], ['old-ap', true]]);
  const c = blockComment(MAC);
  expect(menus[1]['/ip/firewall/raw'][0]).toMatchObject({ comment: c, chain: 'prerouting', 'src-mac-address': MAC.toUpperCase(), action: 'drop' });
  expect(menus[1]['/ipv6/firewall/raw'][0]).toMatchObject({ comment: c });
  expect(menus[2]['/interface/wifi/access-list'][0]).toMatchObject({ comment: c, action: 'reject' });
  // Legacy wireless: ahead of the entry that was there.
  expect(menus[3]['/interface/wireless/access-list'][0]).toMatchObject({ comment: c, authentication: 'no' });
  expect(menus[3]['/interface/wireless/access-list'][1].comment).toBe('keep');
  expect(withSafeApply).toHaveBeenCalledTimes(1);
  expect(kicked).toContain(2);
  const insert = (query as jest.Mock).mock.calls.find(([s]: [string]) => /INSERT INTO client_blocks/.test(s));
  expect(insert[1].slice(0, 5)).toEqual([MAC, 5, null, 'test', 'rich']);
});

it('does not add a second entry when blocked again', async () => {
  await blockClient(MAC, { until: null, reason: null, username: 'rich', userId: 1 });
  await blockClient(MAC, { until: null, reason: null, username: 'rich', userId: 1 });
  expect(menus[2]['/interface/wifi/access-list'].filter((r) => r.comment === blockComment(MAC))).toHaveLength(1);
});

it('refuses on the router when the MAC is its default gateway', async () => {
  arp = [{ address: '192.0.2.1', 'mac-address': MAC.toUpperCase() }];
  const out = await blockClient(MAC, { until: null, reason: null, username: 'rich', userId: 1 });
  const gw = out.results.find((r) => r.name === 'gw')!;
  expect(gw.ok).toBe(false);
  expect(gw.error).toMatch(/default gateway/);
  expect(menus[1]['/ip/firewall/raw']).toHaveLength(1);
});

it('unblock removes only its own entries', async () => {
  await blockClient(MAC, { until: null, reason: null, username: 'rich', userId: 1 });
  const out = await unblockClient(MAC, 'rich');
  expect(out.results.every((r) => r.ok)).toBe(true);
  expect(menus[1]['/ip/firewall/raw']).toEqual([{ '.id': '*1', comment: 'existing' }]);
  expect(menus[3]['/interface/wireless/access-list']).toEqual([{ '.id': '*9', comment: 'keep' }]);
  expect(menus[2]['/interface/wifi/access-list']).toEqual([]);
});
