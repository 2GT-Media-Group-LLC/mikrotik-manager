jest.mock('../../../config/database', () => ({ query: jest.fn(async () => []) }));
jest.mock('../../../config/influxdb', () => ({ getWriteApi: () => ({ writePoints: jest.fn(), flush: jest.fn() }) }));

import { NetflowCollector } from '../NetflowCollector';
import { buildAttributionMaps, isDeviceAddress, type DeviceRow, type ClientRow } from '../attribution';

// Discussion #486: a router behind an ISP modem, its WAN address private
// (192.168.1.2), running a VPN server for users out on the internet.
const devices: DeviceRow[] = [
  { id: 1, name: 'gw', site_id: 1, ip_address: '10.0.0.1', ip_addresses_jsonb: [{ address: '192.168.1.2/24' }, { address: '10.0.0.1/24' }] },
  { id: 2, name: 'sw', site_id: 1, ip_address: '10.0.0.2', ip_addresses_jsonb: null },
  { id: 9, name: 'other-gw', site_id: 2, ip_address: '172.16.9.1', ip_addresses_jsonb: null },
];
const clients: ClientRow[] = [{ site_id: 1, ip_address: '10.0.0.50', mac_address: 'aa:aa:aa:00:00:01' }];
const gw = { deviceId: 1, deviceName: 'gw', siteId: 1 };

function collector() {
  const c = new NetflowCollector() as unknown as {
    maps: ReturnType<typeof buildAttributionMaps>;
    aggregator: { add: (r: { clientKey: string; direction: string; app: string }) => void };
    attribute: (id: number, exp: typeof gw | null, src: string, dst: string, sp: number, dp: number, proto: number, bytes: number, packets: number) => void;
  };
  c.maps = buildAttributionMaps(devices, clients);
  const added: Array<{ clientKey: string; direction: string; app: string }> = [];
  c.aggregator.add = (r) => { added.push(r); };
  return { c, added };
}

describe('isDeviceAddress', () => {
  const maps = buildAttributionMaps(devices, clients);
  it("knows the exporter's site's device addresses, prefix or not", () => {
    expect(isDeviceAddress(maps, gw, '192.168.1.2')).toBe(true);
    expect(isDeviceAddress(maps, gw, '10.0.0.2')).toBe(true);
    expect(isDeviceAddress(maps, gw, '10.0.0.50')).toBe(false);
  });
  it("doesn't count another site's device", () => {
    expect(isDeviceAddress(maps, gw, '172.16.9.1')).toBe(false);
    expect(isDeviceAddress(maps, null, '172.16.9.1')).toBe(true);
  });
});

describe("a router's own traffic with the internet (Discussion #486)", () => {
  it('leaves out VPN packets to and from a private WAN address', () => {
    const { c, added } = collector();
    c.attribute(1, gw, '203.0.113.7', '192.168.1.2', 51820, 1194, 17, 1500, 1); // in from a VPN user
    c.attribute(1, gw, '192.168.1.2', '203.0.113.7', 1194, 51820, 17, 1500, 1); // out to them
    expect(added).toEqual([]);
  });

  it("leaves out a switch's own internet traffic too", () => {
    const { c, added } = collector();
    c.attribute(1, gw, '10.0.0.2', '162.159.200.1', 123, 123, 17, 90, 1);
    expect(added).toEqual([]);
  });

  it('still counts a client talking to the router, and an unknown local host on the internet', () => {
    const { c, added } = collector();
    c.attribute(1, gw, '10.0.0.50', '10.0.0.1', 50000, 443, 6, 500, 1);
    c.attribute(1, gw, '10.8.0.5', '8.8.8.8', 50000, 443, 6, 500, 1); // a VPN pool address
    expect(added.map((a) => [a.clientKey, a.direction])).toEqual([['aa:aa:aa:00:00:01', 'upload'], ['unknown', 'upload']]);
  });

  it("still counts a client's internet traffic", () => {
    const { c, added } = collector();
    c.attribute(1, gw, '1.1.1.1', '10.0.0.50', 443, 50000, 6, 500, 1);
    expect(added.map((a) => [a.clientKey, a.direction])).toEqual([['aa:aa:aa:00:00:01', 'download']]);
  });
});
