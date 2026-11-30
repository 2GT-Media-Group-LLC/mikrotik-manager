jest.mock('../../config/redis', () => ({ redis: {}, createRedisConnection: jest.fn() }));
jest.mock('../../config/database');
jest.mock('../../config/influxdb');
jest.mock('../mikrotik/DeviceCollector', () => ({ DeviceCollector: jest.fn() }));
const reverse = jest.fn();
jest.mock('dns/promises', () => ({ reverse: (ip: string) => reverse(ip) }));

import { PollerService } from '../PollerService';
import { query } from '../../config/database';

type TestPoller = { resolveClientHostnames(): Promise<void>; broadcast: jest.Mock; rdnsMisses: Map<string, number> };

/** 60 nameless clients, 10.0.0.1 to 10.0.0.60, in address order. */
const clients = Array.from({ length: 60 }, (_, i) => ({ mac_address: `aa:bb:cc:00:00:${String(i).padStart(2, '0')}`, ip_address: `10.0.0.${i + 1}` }));

describe('reverse DNS for nameless clients (D486)', () => {
  let poller: TestPoller;
  beforeEach(() => {
    jest.mocked(query).mockReset();
    jest.mocked(query).mockImplementation((async (sql: string) => (sql.includes('SELECT DISTINCT ON') ? clients : [])) as never);
    reverse.mockReset();
    poller = Object.assign(Object.create(PollerService.prototype) as TestPoller, { broadcast: jest.fn(), rdnsMisses: new Map() });
  });

  it('moves on to the next addresses when the first ones have no name', async () => {
    reverse.mockRejectedValue(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
    await poller.resolveClientHostnames();
    expect(reverse).toHaveBeenCalledTimes(50);
    expect(reverse.mock.calls[0][0]).toBe('10.0.0.1');
    reverse.mockClear();
    await poller.resolveClientHostnames();
    // Only the ten not yet asked: the first 50 wait six hours.
    expect(reverse.mock.calls.map((c) => c[0])).toEqual(clients.slice(50).map((c) => c.ip_address));
  });

  it('writes a name that was found, and only to that address', async () => {
    reverse.mockImplementation(async (ip: string) => (ip === '10.0.0.2' ? ['nas.lan'] : []));
    await poller.resolveClientHostnames();
    const updates = jest.mocked(query).mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE clients'));
    expect(updates).toHaveLength(1);
    expect(updates[0][1]).toEqual(['nas.lan', 'aa:bb:cc:00:00:01', '10.0.0.2']);
    expect(poller.broadcast).toHaveBeenCalledWith('clients:updated', {});
  });
});
