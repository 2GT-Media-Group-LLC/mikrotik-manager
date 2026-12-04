jest.mock('../../config/database');
jest.mock('../../utils/crypto', () => ({ decrypt: () => 'pw' }));
jest.mock('../jumpHosts', () => ({ routeOf: () => null }));

// Redis: sorted sets and SET NX, in memory.
const zsets = new Map<string, Map<string, number>>();
const strings = new Map<string, string>();
jest.mock('../../config/redis', () => ({
  redis: {
    multi: () => {
      const ops: (() => unknown)[] = [];
      const chain = {
        zadd: (k: string, score: number, m: string) => { ops.push(() => { const z = zsets.get(k) ?? new Map(); z.set(m, score); zsets.set(k, z); return 1; }); return chain; },
        zremrangebyscore: (k: string, min: number, max: number) => { ops.push(() => { const z = zsets.get(k); z?.forEach((s, m) => { if (s >= min && s <= max) z.delete(m); }); return 0; }); return chain; },
        zcard: (k: string) => { ops.push(() => zsets.get(k)?.size ?? 0); return chain; },
        pexpire: () => { ops.push(() => 1); return chain; },
        exec: async () => ops.map((f) => [null, f()]),
      };
      return chain;
    },
    set: async (k: string, v: string, _px: string, _ms: number, nx: string) => {
      if (nx === 'NX' && strings.has(k)) return null;
      strings.set(k, v);
      return 'OK';
    },
  },
}));

let lists: Record<string, { address: string; disabled?: string }[]>;
let dropRule = true;
const added: Record<string, string>[] = [];
jest.mock('../mikrotik/RouterOSClient', () => ({
  RouterOSClient: jest.fn().mockImplementation(() => ({
    connect: jest.fn(async () => {}),
    disconnect: jest.fn(),
    execute: jest.fn(async (cmd: string, params: Record<string, string> = {}, queries: string[] = []) => {
      const q = Object.fromEntries(queries.map((x) => x.slice(1).split('=')));
      if (cmd === '/ip/firewall/address-list/print') {
        return (lists[q.list] ?? []).filter((e) => !q.address || e.address === q.address).map((e) => ({ '.id': '*1', ...e }));
      }
      if (cmd === '/ip/firewall/filter/print') return dropRule ? [{ action: 'drop' }] : [{ action: 'accept' }];
      if (cmd === '/ip/firewall/raw/print') return [];
      if (cmd === '/ip/firewall/address-list/add') { added.push(params); (lists[params.list] ??= []).push({ address: params.address }); return []; }
      return [];
    }),
  })),
}));

import { query, queryOne } from '../../config/database';
import { considerLoginFailures } from '../loginBans';

let setting: Record<string, unknown>;
const device = { id: 3, name: 'edge', site_id: 1 };
let nextId = 1;
const fails = (n: number, address = '203.0.113.9', via = 'ssh') => Array.from({ length: n }, () => ({
  id: nextId++, event_time: new Date(), severity: 'error', message: `login failure for user admin from ${address} via ${via}`,
}));

beforeEach(() => {
  zsets.clear(); strings.clear(); added.length = 0;
  lists = { 'mtm-banned': [], 'mtm-bf-exempt': [] };
  dropRule = true;
  setting = { enabled: true, failures: 5, windowMin: 10, ban: '1d', scope: 'device' };
  (queryOne as jest.Mock).mockImplementation(async (sql: string) => {
    if (/FROM app_settings/.test(sql)) return { value: setting };
    if (/FROM devices WHERE id/.test(sql)) return { id: 3, name: 'edge', ip_address: '10.0.0.1', api_port: 8728, api_tls: false, api_username: 'u', api_password_encrypted: 'x', jump_host_id: null };
    return null;
  });
  (query as jest.Mock).mockImplementation(async (sql: string) => (/SELECT id FROM devices/.test(sql) ? [{ id: 3 }, { id: 4 }] : []));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

it('bans after enough failures, once, with RouterOS\'s own timeout', async () => {
  await considerLoginFailures(device, fails(4));
  expect(added).toEqual([]);
  await considerLoginFailures(device, fails(1));
  expect(added).toEqual([{ list: 'mtm-banned', address: '203.0.113.9', timeout: '1d', comment: 'mtm login-ban: 5 failed logins (ssh, user admin)' }]);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO firewall_bans'), [3, '203.0.113.9', '1d', expect.any(String)]);
  // More failures while banned don't ban again.
  await considerLoginFailures(device, fails(5));
  expect(added).toHaveLength(1);
});

it('does nothing when turned off, and ignores other lines', async () => {
  setting = { ...setting, enabled: false };
  await considerLoginFailures(device, fails(10));
  setting = { ...setting, enabled: true };
  await considerLoginFailures(device, [{ id: 99, event_time: new Date(), severity: 'info', message: 'user admin logged in from 203.0.113.9 via ssh' }]);
  expect(added).toEqual([]);
});

it('never bans private addresses unless asked, nor addresses on the never-ban list', async () => {
  await considerLoginFailures(device, fails(6, '192.168.1.50'));
  expect(added).toEqual([]);
  lists['mtm-bf-exempt'] = [{ address: '203.0.113.0/24' }];
  await considerLoginFailures(device, fails(6));
  expect(added).toEqual([]);
});

it('skips a device with no rule dropping the list: the entry would do nothing', async () => {
  dropRule = false;
  await considerLoginFailures(device, fails(6));
  expect(added).toEqual([]);
});

it('site scope: counts across the site and bans on each device in it', async () => {
  setting = { ...setting, scope: 'site', failures: 4 };
  await considerLoginFailures({ ...device, id: 3 }, fails(2));
  await considerLoginFailures({ ...device, id: 4 }, fails(2));
  // One ban, put on both devices in the site.
  expect(added).toHaveLength(2);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('site_id IS NOT DISTINCT FROM'), [1]);
});
