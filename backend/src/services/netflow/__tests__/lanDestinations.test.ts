jest.mock('../../../config/database', () => ({ query: jest.fn(async () => []) }));
jest.mock('../../../config/influxdb', () => ({ getWriteApi: () => ({ writePoints: jest.fn(), flush: jest.fn() }) }));

import { NetflowCollector } from '../NetflowCollector';
import { buildAttributionMaps, type DeviceRow, type ClientRow } from '../attribution';
import type { DestinationSample } from '../DestinationAggregator';

// #649: where a client's traffic goes now includes the other end on the local
// network, other VLANs included, kept under the application "LAN" as App
// Traffic counts it. Internet destinations are kept as before.
const devices: DeviceRow[] = [
  { id: 1, name: 'core', site_id: 1, ip_address: '10.0.0.1', ip_addresses_jsonb: [{ address: '10.0.10.1/24' }, { address: '10.0.20.1/24' }] },
];
const clients: ClientRow[] = [
  { site_id: 1, ip_address: '10.0.10.5', mac_address: 'aa:aa:aa:00:00:01' }, // a laptop on VLAN 10
  { site_id: 1, ip_address: '10.0.20.7', mac_address: 'aa:aa:aa:00:00:02' }, // a NAS on VLAN 20
];
const core = { deviceId: 1, deviceName: 'core', siteId: 1 };

function run(flows: Array<[string, string, number?, number?]>) {
  const c = new NetflowCollector() as unknown as {
    maps: ReturnType<typeof buildAttributionMaps>;
    aggregator: { add: (r: unknown) => void };
    destinations: { add: (s: DestinationSample) => void };
    attribute: (id: number, exp: typeof core | null, src: string, dst: string, sp: number, dp: number, proto: number, bytes: number, packets: number) => void;
  };
  c.maps = buildAttributionMaps(devices, clients);
  const kept: Array<[string, string, string, string]> = [];
  c.aggregator.add = () => {};
  c.destinations.add = (s) => { kept.push([s.clientKey, s.app, s.remote, s.direction]); };
  for (const [src, dst, sp = 50000, dp = 443] of flows) c.attribute(1, core, src, dst, sp, dp, 6, 1500, 1);
  return kept;
}

describe('LAN destinations (#649)', () => {
  it('keeps both clients of an inter-VLAN flow, each with the other as its destination', () => {
    expect(run([['10.0.10.5', '10.0.20.7', 50000, 445]])).toEqual([
      ['aa:aa:aa:00:00:01', 'LAN', '10.0.20.7', 'upload'],
      ['aa:aa:aa:00:00:02', 'LAN', '10.0.10.5', 'download'],
    ]);
  });

  it('keeps a client talking to a local host that is not a client', () => {
    expect(run([['10.0.10.5', '10.0.30.9'], ['10.0.30.9', '10.0.10.5']])).toEqual([
      ['aa:aa:aa:00:00:01', 'LAN', '10.0.30.9', 'upload'],
      ['aa:aa:aa:00:00:01', 'LAN', '10.0.30.9', 'download'],
    ]);
  });

  it("keeps a client's traffic with the router itself", () => {
    expect(run([['10.0.10.5', '10.0.10.1', 50000, 53]])).toEqual([['aa:aa:aa:00:00:01', 'LAN', '10.0.10.1', 'upload']]);
  });

  it('keeps two unknown local hosts under "unknown", as App Traffic counts them', () => {
    expect(run([['10.0.30.9', '10.0.30.10']])).toEqual([['unknown', 'LAN', '10.0.30.9', 'download']]);
  });

  it('keeps internet destinations under their application, as before', () => {
    expect(run([['10.0.10.5', '198.51.100.20'], ['198.51.100.20', '10.0.10.5']])).toEqual([
      ['aa:aa:aa:00:00:01', 'HTTPS', '198.51.100.20', 'upload'],
      ['aa:aa:aa:00:00:01', 'HTTPS', '198.51.100.20', 'download'],
    ]);
  });

  it("still leaves out the router's own internet traffic", () => {
    expect(run([['10.0.0.1', '203.0.113.9']])).toEqual([]);
  });
});
