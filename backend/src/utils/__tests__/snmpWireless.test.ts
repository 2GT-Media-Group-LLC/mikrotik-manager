import { bandOf, unifiWireless, unifiSystem, grandstreamWireless, grandstreamModel, UNIFI_WIFI, UNIFI_SYSTEM, GWN_MODEL } from '../snmpWireless';
import { gatewayStatus, SYSTEM } from '../snmpGateway';

const RADIO = `${UNIFI_WIFI}.1.1`;
const VAP = `${UNIFI_WIFI}.2.1`;
const s = (v: string) => Buffer.from(v);

/** Shaped like a U7-Pro-XG's walk (8.8.16): three radios, SSIDs on each, a mesh link, the hidden adoption SSID. */
function u7Rows(): { oid: string; value: unknown }[] {
  const rows: { oid: string; value: unknown }[] = [];
  const radios: [string, string, number, number, number, number][] = [
    ['wifi0', 'ng', 51, 0, 18, 17], ['wifi1', 'na', 5, 0, 4, 0], ['wifi2', 'na', 5, 0, 4, 0],
  ];
  radios.forEach(([name, type, total, rx, tx, other], i) => {
    const idx = i + 1;
    rows.push({ oid: `${RADIO}.2.${idx}`, value: s(name) }, { oid: `${RADIO}.3.${idx}`, value: s(type) },
      { oid: `${RADIO}.6.${idx}`, value: total }, { oid: `${RADIO}.7.${idx}`, value: rx },
      { oid: `${RADIO}.8.${idx}`, value: tx }, { oid: `${RADIO}.9.${idx}`, value: other });
  });
  // [channel, essid, name, clients, radio, power, usage]
  const vaps: [number, string, string, number, string, number, string][] = [
    [6, 'Home', 'wifi0ap0', 7, 'ng', 23, 'user'],
    [6, 'IoT', 'wifi0ap1', 19, 'ng', 23, 'user'],
    [6, 'Work', 'wifi0ap2', 0, 'ng', 23, 'user'],
    [6, 'element-018c92d2c8c89f9a', 'wifi0ap3', 0, 'ng', 23, 'user'],
    [161, 'Home', 'wifi1ap4', 7, 'na', 26, 'user'],
    [161, 'Work', 'wifi1ap5', 0, 'na', 26, 'user'],
    [161, 'vwire-b4f898a11b2091a2', 'vwireap7', 2, 'na', 26, 'downlink'],
    [161, 'IoT', 'wifi1ap12', 6, 'na', 26, 'user'],
    [101, 'Home', 'wifi2ap8', 2, 'na', 24, 'user'],
    [101, 'Work', 'wifi2ap9', 1, 'na', 24, 'user'],
  ];
  vaps.forEach(([ch, essid, name, clients, radio, power, usage], i) => {
    const idx = i + 1;
    rows.push({ oid: `${VAP}.4.${idx}`, value: ch }, { oid: `${VAP}.6.${idx}`, value: s(essid) },
      { oid: `${VAP}.7.${idx}`, value: s(name) }, { oid: `${VAP}.8.${idx}`, value: clients },
      { oid: `${VAP}.9.${idx}`, value: s(radio) }, { oid: `${VAP}.21.${idx}`, value: power },
      { oid: `${VAP}.22.${idx}`, value: 1 }, { oid: `${VAP}.23.${idx}`, value: s(usage) });
  });
  rows.push({ oid: `${UNIFI_SYSTEM}.3.0`, value: s('U7-Pro-XG') }, { oid: `${UNIFI_SYSTEM}.6.0`, value: s('8.8.16.20189') });
  return rows;
}

describe('bandOf', () => {
  it('tells the band from the radio type and channel', () => {
    expect(bandOf('ng', 6)).toBe('2.4 GHz');
    expect(bandOf('na', 36)).toBe('5 GHz');
    expect(bandOf('na', 100)).toBe('5 GHz');
    expect(bandOf('na', 101)).toBe('6 GHz');
    expect(bandOf('na', 37)).toBe('6 GHz');
    expect(bandOf('na', 213)).toBe('6 GHz');
    // 149 to 177 is a channel in both 5 and 6 GHz.
    expect(bandOf('na', 161)).toBeNull();
    expect(bandOf('na', null)).toBeNull();
  });
});

describe('unifiWireless', () => {
  it('reads the radios, with their band, channel, clients and how busy they are', () => {
    const w = unifiWireless(u7Rows())!;
    expect(w.radios).toEqual([
      { name: 'wifi0', band: '2.4 GHz', channel: 6, txPowerDbm: 23, clients: 26, busyPct: 51, ownPct: 18, otherPct: 17 },
      // 161 could be either; the AP's other 5 GHz-type radio is on a 6 GHz channel, so this one is 5 GHz.
      { name: 'wifi1', band: '5 GHz', channel: 161, txPowerDbm: 26, clients: 13, busyPct: 5, ownPct: 4, otherPct: 0 },
      { name: 'wifi2', band: '6 GHz', channel: 101, txPowerDbm: 24, clients: 3, busyPct: 5, ownPct: 4, otherPct: 0 },
    ]);
    // The mesh link's 2 stations are other APs, not clients.
    expect(w.clients).toBe(42);
  });

  it('lists each SSID once with its clients on each band, leaving out the mesh link and the empty adoption SSID', () => {
    const w = unifiWireless(u7Rows())!;
    expect(w.ssids.map((x) => [x.ssid, x.clients])).toEqual([['IoT', 25], ['Home', 16], ['Work', 1]]);
    expect(w.ssids[1].bands).toEqual([
      { radio: 'wifi0', band: '2.4 GHz', clients: 7, up: true },
      { radio: 'wifi1', band: '5 GHz', clients: 7, up: true },
      { radio: 'wifi2', band: '6 GHz', clients: 2, up: true },
    ]);
  });

  it('is null for a device without the UniFi tables', () => {
    expect(unifiWireless([{ oid: `${SYSTEM}.1.0`, value: s('Linux') }])).toBeNull();
  });

  it('gives the model and firmware, and the status carries them and the radios', () => {
    expect(unifiSystem(u7Rows())).toEqual({ model: 'U7-Pro-XG', firmware: '8.8.16.20189' });
    const st = gatewayStatus([
      { oid: `${SYSTEM}.1.0`, value: s('U7-Pro-XG 8.8.16.20189') },
      { oid: `${SYSTEM}.2.0`, value: '1.3.6.1.4.1.41112' },
      ...u7Rows(),
    ], null);
    expect(st.identity).toMatchObject({ vendor: 'Ubiquiti', model: 'U7-Pro-XG', firmware: '8.8.16.20189' });
    expect(st.wireless?.clients).toBe(42);
  });
});

describe('Grandstream GWN (#607)', () => {
  /** A walk file read back into rows, as net-snmp hands them over: strings as bytes, numbers as numbers. */
  function walkRows(file: string): { oid: string; value: unknown }[] {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const text: string = require('fs').readFileSync(require('path').join(__dirname, 'fixtures', file), 'utf8');
    return text.split('\n').flatMap((line) => {
      const m = /^\.([\d.]+) = ([\w-]+): (.*)$/.exec(line);
      if (!m) return [];
      const [, oid, type, raw] = m;
      const value = type === 'STRING' ? Buffer.from(JSON.parse(raw) as string)
        : type === 'Hex-STRING' ? Buffer.from(raw.trim().split(/\s+/).map((h) => parseInt(h, 16)))
        : type === 'OID' ? raw.replace(/^\./, '')
        : Number(/\((\d+)\)/.exec(raw)?.[1] ?? raw);
      return [{ oid, value }];
    });
  }
  // Aziz's GWN7664E on 1.0.25.34, with his stand-ins for MACs, SSIDs and names.
  const rows = walkRows('gwn7664e-walk.txt');

  it('reads the radios, the SSIDs on each band, and the clients', () => {
    const w = grandstreamWireless(rows)!;
    expect(grandstreamModel(rows)).toBe('GWN7664E');
    expect(w.clients).toBe(8);
    expect(w.radios).toEqual([
      expect.objectContaining({ name: 'wifi0', band: '2.4 GHz', channel: 11, txPowerDbm: 18, clients: 0, busyPct: null }),
      expect.objectContaining({ name: 'wifi1', band: '5 GHz', channel: 44, txPowerDbm: 20, clients: 8 }),
    ]);
    // Every client is on SSID-1's 5 GHz BSSID (athi0); SSID-2 and SSID-3 have none.
    expect(w.ssids.map((s) => [s.ssid, s.clients, s.bands.map((b) => `${b.band}:${b.clients}`).join(' ')])).toEqual([
      ['SSID-1', 8, '2.4 GHz:0 5 GHz:8'],
      ['SSID-2', 0, '2.4 GHz:0 5 GHz:0'],
      ['SSID-3', 0, '2.4 GHz:0 5 GHz:0'],
    ]);
    expect(w.clientList).toHaveLength(8);
    expect(w.clientList![0]).toEqual({
      mac: '02:00:00:00:00:11', ip: '192.0.2.5', ssid: 'SSID-1', band: '5 GHz', signalDbm: -40, connectedSec: 2952,
      hostname: 'client-3', os: null, txRateMbps: 286, rxRateMbps: 6,
    });
    expect(w.clientList!.find((c) => c.mac === '02:00:00:00:00:0f')).toMatchObject({ os: 'Android', connectedSec: 328508 });
  });

  it('leaves out a client row with a MAC and nothing else, so the totals add up', () => {
    const half = '1.3.6.1.4.1.42397.1.1.3.3.1.1.17.48.50.58.48.48.58.48.48.58.48.48.58.48.48.58.57.57';
    const w = grandstreamWireless([...rows, { oid: half, value: Buffer.from('02:00:00:00:00:99') }])!;
    expect(w.clients).toBe(8);
    expect(w.clientList!.some((c) => c.mac === '02:00:00:00:00:99')).toBe(false);
  });

  it('is a GWN access point only by its model: not a GXW gateway on the same branch, nor anything else', () => {
    const gxw = rows.map((r) => (r.oid === GWN_MODEL ? { ...r, value: Buffer.from('GXW4216') } : r));
    expect(grandstreamWireless(gxw)).toBeNull();
    expect(grandstreamWireless(u7Rows())).toBeNull();
  });

  it('names the maker and model on the device', () => {
    const status = gatewayStatus(rows as { oid: string; value: Buffer }[], null, Date.now());
    expect(status.identity).toMatchObject({ vendor: 'Grandstream', model: 'GWN7664E' });
    expect(status.wireless?.clients).toBe(8);
  });
});
