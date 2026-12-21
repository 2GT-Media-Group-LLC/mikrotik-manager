jest.mock('../../config/database', () => ({ query: jest.fn() }));

import { pickLocalNames, localNames } from '../localNames';
import { query } from '../../config/database';

// #649: a LAN destination is named after the managed device or client that
// holds the address, in the site the traffic was seen in only.
const devices = [
  { id: 2, name: 'core-b', site_id: 2, ip_address: '10.0.0.1', ip_addresses_jsonb: null },
  { id: 1, name: 'core-a', site_id: 1, ip_address: '192.0.2.1', ip_addresses_jsonb: [{ address: '10.0.0.1/24' }] },
];
const clients = [
  { site_id: 1, ip_address: '10.0.0.20', mac: 'aa:bb:cc:00:00:01', custom_name: 'Office NAS', hostname: 'nas', vendor: 'Synology' },
  { site_id: 2, ip_address: '10.0.0.20', mac: 'aa:bb:cc:00:00:02', custom_name: null, hostname: null, vendor: 'Brother' },
  { site_id: 1, ip_address: '10.0.0.30', mac: 'aa:bb:cc:00:00:03', custom_name: null, hostname: null, vendor: null },
  // A client row holding the router's address: the device's name wins.
  { site_id: 1, ip_address: '10.0.0.1', mac: 'aa:bb:cc:00:00:04', custom_name: null, hostname: 'router', vendor: null },
];

describe('pickLocalNames', () => {
  it("names a device's address after the device, from the address list too", () => {
    const names = pickLocalNames([{ remote: '10.0.0.1', sites: [1] }], devices, clients);
    expect(names.get('10.0.0.1')).toEqual({ name: 'core-a', kind: 'device', device_id: 1 });
  });

  it('names a client by custom name, hostname, vendor, then MAC', () => {
    const names = pickLocalNames([{ remote: '10.0.0.20', sites: [1] }, { remote: '10.0.0.30', sites: [1] }], devices, clients);
    expect(names.get('10.0.0.20')).toEqual({ name: 'Office NAS', kind: 'client', mac: 'aa:bb:cc:00:00:01' });
    expect(names.get('10.0.0.30')).toEqual({ name: 'aa:bb:cc:00:00:03', kind: 'client', mac: 'aa:bb:cc:00:00:03' });
  });

  it("takes the name from the traffic's own site, never another's", () => {
    expect(pickLocalNames([{ remote: '10.0.0.20', sites: [2] }], devices, clients).get('10.0.0.20'))
      .toEqual({ name: 'Brother', kind: 'client', mac: 'aa:bb:cc:00:00:02' });
    expect(pickLocalNames([{ remote: '10.0.0.1', sites: [2] }], devices, clients).get('10.0.0.1')?.name).toBe('core-b');
    expect(pickLocalNames([{ remote: '10.0.0.20', sites: [3] }], devices, clients).has('10.0.0.20')).toBe(false);
  });

  it('leaves an address nobody holds without a name', () => {
    expect(pickLocalNames([{ remote: '10.0.0.99', sites: [1] }], devices, clients).size).toBe(0);
  });
});

describe('localNames', () => {
  it('asks the database only for the sites given', async () => {
    jest.mocked(query).mockResolvedValue([] as never);
    await localNames([{ remote: '10.0.0.20', sites: [1] }, { remote: '10.0.0.30', sites: [1, 2] }]);
    const calls = jest.mocked(query).mock.calls as unknown as [string, unknown[]][];
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toEqual([[1, 2]]);
    expect(calls[1][1]).toEqual([['10.0.0.20', '10.0.0.30'], [1, 2]]);
  });

  it("doesn't touch the database for nothing", async () => {
    jest.mocked(query).mockClear();
    expect((await localNames([{ remote: '10.0.0.20', sites: [] }])).size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
