jest.mock('../../../config/database', () => ({ query: jest.fn(async () => []) }));
jest.mock('../../../config/influxdb', () => ({ getWriteApi: () => ({ writePoints: jest.fn(), flush: jest.fn() }) }));

import { NetflowCollector } from '../NetflowCollector';
import { FlowAggregator, CLIENT_MULTICAST } from '../FlowAggregator';
import { buildAttributionMaps, isMulticastAddress, type DeviceRow, type ClientRow } from '../attribution';

// #664: IPTV from the ISP, a public source sending to a multicast group.
const devices: DeviceRow[] = [
  { id: 1, name: 'gw', site_id: 1, ip_address: '10.0.0.1', ip_addresses_jsonb: [{ address: '198.51.100.2/30' }, { address: '10.0.0.1/24' }] },
  { id: 2, name: 'core', site_id: 1, ip_address: '10.0.0.2', ip_addresses_jsonb: null },
];
const clients: ClientRow[] = [{ site_id: 1, ip_address: '10.0.0.50', mac_address: 'aa:aa:aa:00:00:01' }];
const gw = { deviceId: 1, deviceName: 'gw', siteId: 1 };

type Added = { clientKey: string; direction: string; app: string; siteId: number | null; bytes: number };
function collector() {
  const c = new NetflowCollector() as unknown as {
    maps: ReturnType<typeof buildAttributionMaps>;
    aggregator: { add: (r: Added) => void };
    destinations: { add: (r: { clientKey: string; remote: string }) => void };
    attribute: (id: number, exp: typeof gw | null, src: string, dst: string, sp: number, dp: number, proto: number, bytes: number, packets: number) => void;
  };
  c.maps = buildAttributionMaps(devices, clients);
  const added: Added[] = [];
  const remotes: string[] = [];
  c.aggregator.add = (r) => { added.push(r); };
  c.destinations.add = (r) => { remotes.push(`${r.clientKey} ${r.remote}`); };
  return { c, added, remotes };
}

describe('multicast from outside the site (#664)', () => {
  it('knows a multicast group', () => {
    expect(isMulticastAddress('239.1.1.1')).toBe(true);
    expect(isMulticastAddress('224.0.0.251')).toBe(true);
    expect(isMulticastAddress('ff38::1')).toBe(true);
    expect(isMulticastAddress('::ffff:233.252.0.1')).toBe(true);
    expect(isMulticastAddress('240.0.0.1')).toBe(false);
    expect(isMulticastAddress('203.0.113.9')).toBe(false);
    expect(isMulticastAddress('fe80::1')).toBe(false);
  });

  it('counts an IPTV stream as the site\'s multicast download, with the group as its destination', () => {
    const { c, added, remotes } = collector();
    c.attribute(1, gw, '203.0.113.9', '239.1.1.1', 5000, 1234, 17, 1316, 1);
    c.attribute(1, gw, '2001:db8:99::9', 'ff38::8000:1', 5000, 1234, 17, 1316, 1);
    expect(added.map((a) => [a.clientKey, a.siteId, a.direction, a.app])).toEqual([
      [CLIENT_MULTICAST, 1, 'download', 'Multicast'], [CLIENT_MULTICAST, 1, 'download', 'Multicast'],
    ]);
    expect(remotes).toEqual(['multicast 239.1.1.1', 'multicast ff38::8000:1']);
  });

  it('leaves a local sender as before, and still drops the router\'s own multicast and real transit', () => {
    const { c, added } = collector();
    c.attribute(1, gw, '10.0.0.50', '239.255.255.250', 50000, 1900, 17, 300, 1); // SSDP from a client
    c.attribute(1, gw, '198.51.100.2', '224.0.0.5', 0, 0, 89, 80, 1); // the router's own OSPF hello
    c.attribute(1, gw, '203.0.113.9', '198.51.100.77', 5000, 443, 6, 900, 1); // transit
    expect(added.map((a) => [a.clientKey, a.direction])).toEqual([['aa:aa:aa:00:00:01', 'upload']]);
  });

  it('counts a stream two routers export once: it is one flow (#671)', () => {
    const { c, added } = collector();
    const core = { deviceId: 2, deviceName: 'core', siteId: 1 };
    c.attribute(1, gw, '203.0.113.9', '239.1.1.1', 5000, 1234, 17, 9000, 6);
    c.attribute(2, core, '203.0.113.9', '239.1.1.1', 5000, 1234, 17, 8000, 5);
    c.attribute(1, gw, '203.0.113.9', '239.1.1.1', 5000, 1234, 17, 9000, 6); // the owner's next record
    expect(added.map((a) => [a.clientKey, a.siteId, a.bytes])).toEqual([[CLIENT_MULTICAST, 1, 9000], [CLIENT_MULTICAST, 1, 9000]]);
  });

  it('never folds the multicast bucket into "other"', () => {
    const agg = new FlowAggregator();
    agg.add({ siteId: 1, clientKey: CLIENT_MULTICAST, direction: 'download', app: 'Multicast', bytes: 9000, packets: 6 });
    for (let i = 0; i < 5; i++) agg.add({ siteId: 1, clientKey: `aa:aa:aa:00:00:0${i}`, direction: 'download', app: 'HTTPS', bytes: 10000, packets: 1 });
    // Top 2: the multicast bucket is never folded into "other".
    const rows = agg.drain(2);
    expect(rows.filter((r) => r.clientKey === CLIENT_MULTICAST)).toEqual([expect.objectContaining({ bytes: 9000, siteId: 1 })]);
    expect(rows.some((r) => r.clientKey === 'other')).toBe(true);
  });

  it('uses the only site when the exporter is unknown', () => {
    const { c, added } = collector();
    c.attribute(1, null, '203.0.113.9', '239.1.1.1', 5000, 1234, 17, 1316, 1);
    expect(added[0]).toEqual(expect.objectContaining({ clientKey: CLIENT_MULTICAST, siteId: 1 }));
  });
});
