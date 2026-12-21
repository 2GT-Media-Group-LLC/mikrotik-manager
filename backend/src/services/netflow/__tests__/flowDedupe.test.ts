jest.mock('../../../config/database', () => ({ query: jest.fn(async () => []) }));
jest.mock('../../../config/influxdb', () => ({ getWriteApi: () => ({ writePoint: jest.fn(), flush: jest.fn(async () => {}) }) }));

import type { RemoteInfo } from 'dgram';
import { NetflowCollector, clockOffsetMs, shiftFlowTimes, CLOCK_SKEW_MS } from '../NetflowCollector';
import { FlowAggregator, type AggregatedRow } from '../FlowAggregator';
import { FlowOwners, flowKey, flowOwnerTtl, FLOW_OWNER_SLACK_MS } from '../flowOwners';
import { attributionDestinationPort, buildAttributionMaps, type DeviceRow, type ClientRow } from '../attribution';

// #671: a flow two devices export counts once; a flow only one device saw
// always counts.

const MB = 1_000_000;
const MAC_A = 'aa:aa:aa:00:00:01';
const MAC_C = 'aa:aa:aa:00:00:03';

const devices: DeviceRow[] = [
  // The gateway: WAN 198.51.100.2, LAN 10.0.0.1.
  { id: 1, name: 'gw', site_id: 1, ip_address: '10.0.0.1', ip_addresses_jsonb: [{ address: '198.51.100.2/30' }, { address: '10.0.0.1/24' }] },
  { id: 2, name: 'switch-b', site_id: 1, ip_address: '10.0.0.2', ip_addresses_jsonb: null },
  { id: 3, name: 'switch-c', site_id: 1, ip_address: '10.0.0.3', ip_addresses_jsonb: null },
  // Another customer on the same private range.
  { id: 9, name: 'other-gw', site_id: 2, ip_address: '172.16.9.1', ip_addresses_jsonb: null },
];
const clients: ClientRow[] = [
  { site_id: 1, ip_address: '10.0.0.50', mac_address: MAC_A },
  { site_id: 1, ip_address: '10.0.0.70', mac_address: MAC_C },
  { site_id: 2, ip_address: '10.0.0.50', mac_address: 'bb:bb:bb:00:00:01' },
];

// ─── IPFIX packets as RouterOS sends them, with the post-NAT fields ──────────

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const ipv4 = (a: string) => Buffer.from(a.split('.').map(Number));

// src(8) dst(12) srcPort(7) dstPort(11) proto(4) bytes(1) packets(2)
// postNATSrc(225) postNATDst(226) postNAPTSrcPort(227) postNAPTDstPort(228)
const FIELDS: Array<[number, number]> = [[8, 4], [12, 4], [7, 2], [11, 2], [4, 1], [1, 4], [2, 4], [225, 4], [226, 4], [227, 2], [228, 2]];

interface Rec {
  src: string; dst: string; sp: number; dp: number; proto?: number; bytes: number;
  natSrc?: string; natDst?: string; natSp?: number; natDp?: number;
}

function set(id: number, body: Buffer): Buffer {
  const pad = (4 - ((4 + body.length) % 4)) % 4;
  return Buffer.concat([u16(id), u16(4 + body.length + pad), body, Buffer.alloc(pad)]);
}

function packet(recs: Rec[]): Buffer {
  const template = Buffer.concat([u16(256), u16(FIELDS.length), ...FIELDS.flatMap(([id, len]) => [u16(id), u16(len)])]);
  const data = Buffer.concat(recs.map((r) => Buffer.concat([
    ipv4(r.src), ipv4(r.dst), u16(r.sp), u16(r.dp), Buffer.from([r.proto ?? 6]), u32(r.bytes), u32(Math.ceil(r.bytes / 1500)),
    ipv4(r.natSrc ?? '0.0.0.0'), ipv4(r.natDst ?? '0.0.0.0'), u16(r.natSp ?? 0), u16(r.natDp ?? 0),
  ])));
  const body = Buffer.concat([set(2, template), set(256, data)]);
  return Buffer.concat([u16(10), u16(16 + body.length), u32(1700000000), u32(1), u32(0), body]);
}

interface TestCollector {
  maps: ReturnType<typeof buildAttributionMaps>;
  aggregator: FlowAggregator;
  onMessage: (msg: Buffer, rinfo: RemoteInfo) => void;
  getStats: () => { flowsDuplicate: number; flowsAttributed: number };
}

function collector() {
  const c = new NetflowCollector() as unknown as TestCollector;
  c.maps = buildAttributionMaps(devices, clients);
  /** A packet of records from the device at `from`. */
  const send = (from: string, recs: Rec[]) => {
    const msg = packet(recs);
    c.onMessage(msg, { address: from, family: 'IPv4', port: 2055, size: msg.length });
  };
  const rows = () => c.aggregator.drain(50);
  return { c, send, rows };
}

const total = (rows: AggregatedRow[], mac: string, direction: 'upload' | 'download') =>
  rows.filter((r) => r.clientKey === mac && r.direction === direction).reduce((n, r) => n + r.bytes, 0);

describe('flow-level dedupe across exporters (#671)', () => {
  it('counts a flow two devices export once', () => {
    const { c, send, rows } = collector();
    const download: Rec = { src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51000, bytes: 5 * MB };
    send('10.0.0.2', [download]);
    send('10.0.0.3', [download]);
    expect(total(rows(), MAC_A, 'download')).toBe(5 * MB);
    expect(c.getStats().flowsDuplicate).toBe(1);
  });

  it('keeps flows only one device saw: 150 MB through switch B and 20 MB local to switch C', () => {
    const { c, send, rows } = collector();
    // Switch B: a download from the internet. Switch C: a file copy from
    // another client on the LAN that never crosses switch B.
    send('10.0.0.2', [{ src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51000, bytes: 150 * MB }]);
    send('10.0.0.3', [{ src: '10.0.0.70', dst: '10.0.0.50', sp: 445, dp: 52000, bytes: 20 * MB }]);
    const out = rows();
    // Before 1.2.0-beta.69 only switch B was kept for this client: 150 MB.
    expect(total(out, MAC_A, 'download')).toBe(170 * MB);
    expect(total(out, MAC_C, 'upload')).toBe(20 * MB);
    expect(c.getStats().flowsDuplicate).toBe(0);
  });

  it("counts a download once from the gateway's NAT'd record and the inside switch's", () => {
    const { c, send, rows } = collector();
    // The gateway records the download where it comes in on the WAN, before
    // NAT is reversed: to its own address and the port it mapped. The client
    // and its port are only in the post-NAT fields.
    send('10.0.0.1', [{ src: '203.0.113.10', dst: '198.51.100.2', sp: 443, dp: 40001, bytes: 8 * MB, natDst: '10.0.0.50', natDp: 51000 }]);
    send('10.0.0.2', [{ src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51000, bytes: 8 * MB }]);
    // And one where the gateway kept the client's port.
    send('10.0.0.2', [{ src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51001, bytes: 1 * MB }]);
    send('10.0.0.1', [{ src: '203.0.113.10', dst: '198.51.100.2', sp: 443, dp: 51001, bytes: 1 * MB, natDst: '10.0.0.50' }]);
    expect(total(rows(), MAC_A, 'download')).toBe(9 * MB);
    expect(c.getStats().flowsDuplicate).toBe(2);
  });

  it('counts an upload once: both devices see the pre-NAT source', () => {
    const { c, send, rows } = collector();
    send('10.0.0.1', [{ src: '10.0.0.50', dst: '203.0.113.10', sp: 51000, dp: 443, bytes: 2 * MB, natSrc: '198.51.100.2', natSp: 40001 }]);
    send('10.0.0.2', [{ src: '10.0.0.50', dst: '203.0.113.10', sp: 51000, dp: 443, bytes: 2 * MB }]);
    expect(total(rows(), MAC_A, 'upload')).toBe(2 * MB);
    expect(c.getStats().flowsDuplicate).toBe(1);
  });

  it("keeps counting the owner's later records of a long flow", () => {
    const { send, rows } = collector();
    const chunk: Rec = { src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51000, bytes: 3 * MB };
    send('10.0.0.2', [chunk]);
    send('10.0.0.3', [chunk]);
    send('10.0.0.2', [chunk]);
    send('10.0.0.3', [chunk]);
    expect(total(rows(), MAC_A, 'download')).toBe(6 * MB);
  });

  it('keeps two sites on the same private range apart', () => {
    const { send, rows } = collector();
    const download: Rec = { src: '203.0.113.10', dst: '10.0.0.50', sp: 443, dp: 51000, bytes: 4 * MB };
    send('10.0.0.2', [download]);
    send('172.16.9.1', [download]);
    const out = rows();
    expect(total(out, MAC_A, 'download')).toBe(4 * MB);
    expect(total(out, 'bb:bb:bb:00:00:01', 'download')).toBe(4 * MB);
  });

  it("doesn't let a record the device drops claim the flow", () => {
    const { send, rows } = collector();
    // The gateway's WAN-side copy of an upload (neither end local) is dropped,
    // and its key differs anyway; the switch's record still counts.
    send('10.0.0.1', [{ src: '198.51.100.2', dst: '203.0.113.10', sp: 40001, dp: 443, bytes: 2 * MB }]);
    send('10.0.0.2', [{ src: '10.0.0.50', dst: '203.0.113.10', sp: 51000, dp: 443, bytes: 2 * MB }]);
    expect(total(rows(), MAC_A, 'upload')).toBe(2 * MB);
  });
});

describe('attributionDestinationPort', () => {
  it('takes the post-NAT port only with the post-NAT address', () => {
    expect(attributionDestinationPort({ dstAddr: '198.51.100.2', dstPort: 40001, natDstAddr: '10.0.0.50', natDstPort: 51000 })).toBe(51000);
    expect(attributionDestinationPort({ dstAddr: '198.51.100.2', dstPort: 40001, natDstAddr: '10.0.0.50' })).toBe(40001);
    // A public post-NAT destination isn't used, so neither is its port.
    expect(attributionDestinationPort({ dstAddr: '10.0.0.50', dstPort: 51000, natDstAddr: '203.0.113.10', natDstPort: 443 })).toBe(51000);
    expect(attributionDestinationPort({ dstAddr: '10.0.0.50', dstPort: 51000 })).toBe(51000);
  });
});

describe('FlowOwners', () => {
  const key = flowKey(6, 1, '203.0.113.10', 443, '10.0.0.50', 51000);

  it('gives a flow to the first exporter and refuses the others while it reports', () => {
    const o = new FlowOwners(60_000);
    expect(o.claim(key, 2, 0)).toBe(true);
    expect(o.claim(key, 3, 1_000)).toBe(false);
    expect(o.claim(key, 2, 50_000)).toBe(true); // refreshes
    expect(o.claim(key, 3, 100_000)).toBe(false); // 50 s after the refresh
  });

  it('hands the flow over once the owner has been quiet for the TTL', () => {
    const o = new FlowOwners(60_000);
    o.claim(key, 2, 0);
    expect(o.claim(key, 3, 60_000)).toBe(false);
    expect(o.claim(key, 3, 60_001)).toBe(true);
    expect(o.claim(key, 2, 60_002)).toBe(false); // switch C owns it now
  });

  it("doesn't let another exporter's copies keep a quiet owner's claim alive", () => {
    const o = new FlowOwners(60_000);
    o.claim(key, 2, 0);
    o.claim(key, 3, 30_000);
    expect(o.claim(key, 3, 61_000)).toBe(true);
  });

  it('sweeps expired claims, oldest first', () => {
    const o = new FlowOwners(60_000);
    o.claim('a', 1, 0);
    o.claim('b', 1, 10_000);
    o.claim('c', 1, 50_000);
    o.claim('a', 1, 55_000); // refreshed: now the newest
    expect(o.sweep(75_000)).toBe(1); // b
    expect(o.size).toBe(2);
    expect(o.sweep(116_000)).toBe(2);
    expect(o.size).toBe(0);
  });

  it('stays within the cap, evicting the claim refreshed longest ago', () => {
    const o = new FlowOwners(60_000, 3);
    o.claim('a', 1, 0);
    o.claim('b', 1, 1);
    o.claim('c', 1, 2);
    o.claim('a', 1, 3); // a refreshed; b is now the stalest
    o.claim('d', 1, 4);
    expect(o.size).toBe(3);
    expect(o.evicted).toBe(1);
    expect(o.claim('b', 2, 5)).toBe(true); // b was forgotten, so exporter 2 takes it; c goes
    expect(o.evicted).toBe(2);
    expect(o.claim('d', 2, 6)).toBe(false); // d is still exporter 1's
    expect(o.claim('a', 2, 7)).toBe(false); // and so is a
    expect(o.size).toBe(3);
  });

  it('leaves ICMP ids out of the key, and keeps sites and directions apart', () => {
    expect(flowKey(1, 1, '10.0.0.50', 7, '203.0.113.10', 9)).toBe(flowKey(1, 1, '10.0.0.50', 8, '203.0.113.10', 0));
    expect(flowKey(6, 1, '10.0.0.50', 1, '203.0.113.10', 2)).not.toBe(flowKey(6, 2, '10.0.0.50', 1, '203.0.113.10', 2));
    expect(flowKey(6, 1, '10.0.0.50', 1, '203.0.113.10', 2)).not.toBe(flowKey(6, 1, '203.0.113.10', 2, '10.0.0.50', 1));
  });

  it("outlasts RouterOS's default active timeout, or a longer one set in MikroMan", () => {
    expect(flowOwnerTtl(60_000)).toBe(30 * 60_000 + FLOW_OWNER_SLACK_MS);
    expect(flowOwnerTtl(45 * 60_000)).toBe(45 * 60_000 + FLOW_OWNER_SLACK_MS);
    expect(flowOwnerTtl(NaN)).toBe(30 * 60_000 + FLOW_OWNER_SLACK_MS);
  });
});

describe('an exporter whose clock is off (#671)', () => {
  it('leaves a little drift alone, and measures a real offset', () => {
    const now = Date.parse('2026-12-20T22:00:00Z');
    expect(clockOffsetMs(now - 30_000, now)).toBe(0);
    expect(clockOffsetMs(undefined, now)).toBe(0);
    expect(clockOffsetMs(Date.parse('1970-01-02T00:00:00Z'), now)).toBeLessThan(-CLOCK_SKEW_MS);
    expect(clockOffsetMs(now + 3_600_000, now)).toBe(3_600_000);
  });
  it('moves flow times onto MikroMan\'s clock', () => {
    const flows = [{ startMs: 1000, endMs: 5000 }, {}];
    shiftFlowTimes(flows, 60_000);
    expect(flows).toEqual([{ startMs: 61_000, endMs: 65_000 }, {}]);
  });
});
