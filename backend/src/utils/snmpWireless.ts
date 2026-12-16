/**
 * An SNMP access point's radios and SSIDs, without I/O: the client counts,
 * channels and how busy each channel is, read from the maker's own MIB. The
 * shape is the same for every maker; each one we know fills it from its MIB.
 *
 * Ubiquiti UniFi (UBNT-UniFi-MIB, 1.3.6.1.4.1.41112.1.6), checked against a
 * U7-Pro-XG on 8.8.16:
 *   unifiRadioTable  .1.1.1: .2 name (wifi0), .3 radio ("ng" 2.4 GHz, "na" 5 GHz, and 6 GHz too: the MIB
 *                    predates it), .6 channel busy %, .7 busy receiving its own traffic %, .8 sending %,
 *                    .9 other networks on the channel %
 *   unifiVapTable    .1.2.1: one row per SSID on each radio: .4 channel, .6 ESSID, .7 name (wifi1ap4: its
 *                    radio's name, then ap), .8 clients, .9 radio, .21 transmit power dBm, .22 up,
 *                    .23 usage ("user"; "downlink" is the mesh link to another AP, not an SSID)
 *   unifiApSystem    .3: .3 model, .6 firmware version
 * There's no table of the clients themselves: only how many on each SSID.
 *
 * Grandstream GWN (GRANDSTREAM-GWN-MIB, 1.3.6.1.4.1.42397.1.1), checked against a
 * GWN7664E on 1.0.25.34 (#607). sysObjectID is net-snmp's own, and Grandstream's
 * analog gateways (GXW42xx) use the same branch for other things, so it's a GWN
 * access point when gwnDeviceModel (.2.1.0) starts "GWN":
 *   gwnRadioTable   .3.1.1: .2 name (wifi0), .3 status (1 up), .4 channel, .5 transmit power dBm
 *   gwnWlanTable    .3.2.1: one row per SSID on each radio: .2 ESSID, .3 BSSID. No radio column:
 *                   the BSSID is an interface's MAC, ath<n> on wifi0, athi<n> on wifi1, athj<n> on wifi2.
 *   gwnClientTable  .3.3.1, indexed by the MAC as text: .1 MAC, .2 IP, .3 BSSID, .4 ESSID, .5 signal
 *                   dBm, .6 connected (ticks), .8 host name, .9 OS, .10 and .13 transmit and receive
 *                   rate Mbit/s. The clients themselves, so the counts come from here.
 * Firmware puts other things in .2.4 and .2.5 than the 2019 MIB says (an address, not the
 * version), so only the model is taken from the system group.
 */

export const UNIFI_ENTERPRISE = 41112;
export const UNIFI_WIFI = '1.3.6.1.4.1.41112.1.6.1';
export const UNIFI_SYSTEM = '1.3.6.1.4.1.41112.1.6.3';
export const GRANDSTREAM_ENTERPRISE = 42397;
export const GWN = '1.3.6.1.4.1.42397.1.1';
export const GWN_MODEL = `${GWN}.2.1.0`;
const IF_PHYS = '1.3.6.1.2.1.2.2.1.6';
const IF_NAME = '1.3.6.1.2.1.31.1.1.1.1';

export type WifiBand = '2.4 GHz' | '5 GHz' | '6 GHz';

export interface WifiRadio {
  name: string;
  band: WifiBand | null;
  channel: number | null;
  txPowerDbm: number | null;
  clients: number;
  /** How much of the time the channel is busy, and of that, with this radio's own traffic or other networks'. */
  busyPct: number | null;
  ownPct: number | null;
  otherPct: number | null;
}

export interface WifiSsid {
  ssid: string;
  clients: number;
  /** One for each radio it's on. */
  bands: { radio: string; band: WifiBand | null; clients: number; up: boolean }[];
}

/** A client on the access point, where its maker's MIB lists them (Grandstream). */
export interface WifiClient {
  mac: string;
  ip: string | null;
  ssid: string;
  band: WifiBand | null;
  signalDbm: number | null;
  connectedSec: number | null;
  hostname: string | null;
  os: string | null;
  txRateMbps: number | null;
  rxRateMbps: number | null;
}

export interface SnmpWireless {
  clients: number;
  radios: WifiRadio[];
  ssids: WifiSsid[];
  /** The clients themselves, where the MIB has them; UniFi gives only counts. */
  clientList?: WifiClient[];
}

type Row = { oid: string; value: unknown };

const text = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v ?? '')).replace(/\0+$/, '').trim();
const num = (v: unknown): number | null => {
  if (v == null) return null;
  const n = Buffer.isBuffer(v) ? Number(text(v)) : Number(v);
  return Number.isFinite(n) ? n : null;
};
const pct = (v: number | null): number | null => (v == null || v < 0 ? null : Math.min(100, Math.round(v)));

/**
 * The band from the radio type and channel. A 6 GHz channel is 1 more than a
 * multiple of 4 (1 to 233); a 5 GHz one is a multiple of 4 (36 to 144) or 149
 * to 177, which a 6 GHz channel can also be: null, for the other radios to settle.
 */
export function bandOf(radio: string, channel: number | null): WifiBand | null {
  if (radio === 'ng' || (channel !== null && channel >= 1 && channel <= 14 && radio !== 'na')) return '2.4 GHz';
  if (channel === null) return null;
  if (channel >= 36 && channel <= 144 && channel % 4 === 0) return '5 GHz';
  if (channel >= 149 && channel <= 177) return null;
  if (channel >= 1 && channel <= 233 && channel % 4 === 1) return '6 GHz';
  return '5 GHz';
}

/** A channel that's 5 GHz or 6 GHz: the other band, when another of its radios is one of them. */
function settleBands(radios: { band: WifiBand | null; channel: number | null }[]): void {
  for (const r of radios) {
    if (r.band !== null || r.channel === null) continue;
    const others = radios.filter((o) => o !== r && (o.band === '5 GHz' || o.band === '6 GHz')).map((o) => o.band);
    r.band = others.includes('6 GHz') && !others.includes('5 GHz') ? '5 GHz'
      : others.includes('5 GHz') && !others.includes('6 GHz') ? '6 GHz' : '5 GHz';
  }
}

const BAND_ORDER: (WifiBand | null)[] = ['2.4 GHz', '5 GHz', '6 GHz', null];

/** A MAC from text ("ec:74:d7:..") or six raw bytes, lower case with colons. */
function macOf(v: unknown): string | null {
  if (Buffer.isBuffer(v) && v.length === 6) return [...v].map((b) => b.toString(16).padStart(2, '0')).join(':');
  const t = text(v).toLowerCase().replace(/-/g, ':');
  return /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(t) ? t : null;
}

/** An IPv4 address from text or an IpAddress's four bytes. */
function ipOf(v: unknown): string | null {
  if (Buffer.isBuffer(v) && v.length === 4 && !/^[\x20-\x7e]{4}$/.test(v.toString('latin1'))) return [...v].join('.');
  const t = text(v);
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(t) && t !== '0.0.0.0' ? t : null;
}

/** Each column of a table, by row index. */
function table(rows: Row[], base: string): Map<string, Map<number, unknown>> {
  const out = new Map<string, Map<number, unknown>>();
  for (const r of rows) {
    if (!r.oid.startsWith(base + '.')) continue;
    const [col, ...rest] = r.oid.slice(base.length + 1).split('.');
    const idx = rest.join('.');
    if (!idx) continue;
    let m = out.get(idx);
    if (!m) { m = new Map(); out.set(idx, m); }
    m.set(Number(col), r.value);
  }
  return out;
}

/** UniFi access point radios and SSIDs; null when the rows have none. */
export function unifiWireless(rows: Row[]): SnmpWireless | null {
  const radios = [...table(rows, `${UNIFI_WIFI}.1.1`).values()].map((c) => ({
    name: text(c.get(2)), type: text(c.get(3)),
    busyPct: pct(num(c.get(6))),
    ownPct: (() => { const rx = num(c.get(7)); const tx = num(c.get(8)); return rx == null && tx == null ? null : pct((rx ?? 0) + (tx ?? 0)); })(),
    otherPct: pct(num(c.get(9))),
  })).filter((r) => r.name);
  const vaps = [...table(rows, `${UNIFI_WIFI}.2.1`).values()].map((c) => ({
    channel: num(c.get(4)), ssid: text(c.get(6)), name: text(c.get(7)), clients: Math.max(0, num(c.get(8)) ?? 0),
    type: text(c.get(9)), txPower: num(c.get(21)), up: num(c.get(22)) !== 0, usage: text(c.get(23)) || 'user',
  })).filter((v) => v.ssid && v.usage === 'user');
  if (!radios.length && !vaps.length) return null;

  // A VAP is named after its radio (wifi1ap4 on wifi1); failing that, the radio of its type on its channel.
  const radioOf = (v: (typeof vaps)[number]) =>
    radios.find((r) => v.name.startsWith(r.name + 'ap'))?.name
    ?? radios.find((r) => r.type === v.type && vaps.some((o) => o.channel === v.channel && o.name.startsWith(r.name + 'ap')))?.name
    ?? v.name;
  const onRadio = new Map<string, typeof vaps>();
  for (const v of vaps) {
    const k = radioOf(v);
    onRadio.set(k, [...(onRadio.get(k) ?? []), v]);
  }

  const out: WifiRadio[] = radios.map((r) => {
    const mine = onRadio.get(r.name) ?? [];
    const channel = mine.find((v) => v.channel && v.channel > 0)?.channel ?? null;
    const powers = mine.map((v) => v.txPower).filter((p): p is number => p !== null && p > 0);
    return {
      name: r.name, band: bandOf(r.type, channel), channel,
      txPowerDbm: powers.length ? Math.max(...powers) : null,
      clients: mine.reduce((a, v) => a + v.clients, 0),
      busyPct: r.busyPct, ownPct: r.ownPct, otherPct: r.otherPct,
    };
  });
  settleBands(out);
  const bandBy = new Map(out.map((r) => [r.name, r.band]));

  const ssids = new Map<string, WifiSsid>();
  for (const v of vaps) {
    // UniFi's hidden adoption network (element-<id>): not one of the site's SSIDs.
    if (/^element-[0-9a-f]{8,}$/i.test(v.ssid) && v.clients === 0) continue;
    let s = ssids.get(v.ssid);
    if (!s) { s = { ssid: v.ssid, clients: 0, bands: [] }; ssids.set(v.ssid, s); }
    const radio = radioOf(v);
    s.clients += v.clients;
    s.bands.push({ radio, band: bandBy.get(radio) ?? bandOf(v.type, v.channel), clients: v.clients, up: v.up });
  }
  const order = BAND_ORDER;
  for (const s of ssids.values()) s.bands.sort((a, b) => order.indexOf(a.band) - order.indexOf(b.band));

  return {
    clients: out.reduce((a, r) => a + r.clients, 0) || vaps.reduce((a, v) => a + v.clients, 0),
    radios: out.sort((a, b) => order.indexOf(a.band) - order.indexOf(b.band) || a.name.localeCompare(b.name)),
    ssids: [...ssids.values()].sort((a, b) => b.clients - a.clients || a.ssid.localeCompare(b.ssid)),
  };
}

/** The model and firmware a UniFi device gives in its own MIB, for when ENTITY-MIB has none. */
export function unifiSystem(rows: Row[]): { model: string | null; firmware: string | null } {
  const get = (col: number) => text(rows.find((r) => r.oid === `${UNIFI_SYSTEM}.${col}.0`)?.value) || null;
  return { model: get(3), firmware: get(6) };
}

/** The GWN model, when the rows are a Grandstream access point's; null for anything else. */
export function grandstreamModel(rows: Row[]): string | null {
  const m = text(rows.find((r) => r.oid === GWN_MODEL)?.value);
  return /^GWN/i.test(m) ? m.slice(0, 60) : null;
}

/** Grandstream GWN access point radios, SSIDs and clients; null when the rows aren't one's. */
export function grandstreamWireless(rows: Row[]): SnmpWireless | null {
  if (!grandstreamModel(rows)) return null;
  const radioRows = [...table(rows, `${GWN}.3.1.1`).entries()]
    .map(([idx, c]) => ({ idx: Number(idx), name: text(c.get(2)), up: num(c.get(3)) !== 0, channel: num(c.get(4)), power: num(c.get(5)) }))
    .filter((r) => r.name)
    .sort((a, b) => a.idx - b.idx);
  const wlans = [...table(rows, `${GWN}.3.2.1`).values()]
    .map((c) => ({ ssid: text(c.get(2)), bssid: macOf(c.get(3)) }))
    .filter((w) => w.ssid);
  // The clients connected. A row with a MAC and nothing else, no SSID or
  // BSSID, is one joining or just gone: counted, it made the total one more
  // than the radios' and the SSIDs' (#607, Aziz).
  const clients = [...table(rows, `${GWN}.3.3.1`).values()].map((c) => {
    const ticks = num(c.get(6));
    const rate = (v: unknown) => { const n = num(v); return n !== null && n > 0 ? n : null; };
    const signal = num(c.get(5));
    return {
      mac: macOf(c.get(1)), ip: ipOf(c.get(2)), bssid: macOf(c.get(3)), ssid: text(c.get(4)),
      signalDbm: signal !== null && signal < 0 ? signal : null,
      connectedSec: ticks !== null && ticks >= 0 ? Math.floor(ticks / 100) : null,
      hostname: text(c.get(8)) || null, os: text(c.get(9)) || null,
      txRateMbps: rate(c.get(10)), rxRateMbps: rate(c.get(13)),
    };
  }).filter((c): c is typeof c & { mac: string } => !!c.mac && !!(c.ssid || c.bssid));
  if (!radioRows.length && !wlans.length && !clients.length) return null;

  // Which radio each BSSID is on, from the interface with that MAC: ath<n> on the
  // first radio, athi<n> on the second, athj<n> on the third.
  const ifNames = new Map<string, string>();
  for (const r of rows) if (r.oid.startsWith(IF_NAME + '.')) ifNames.set(r.oid.slice(IF_NAME.length + 1), text(r.value));
  const radioOfBssid = new Map<string, string>();
  for (const r of rows) {
    if (!r.oid.startsWith(IF_PHYS + '.')) continue;
    const mac = macOf(r.value);
    const m = /^ath([ij]?)\d+$/.exec(ifNames.get(r.oid.slice(IF_PHYS.length + 1)) ?? '');
    if (!mac || !m) continue;
    const radio = radioRows[m[1] === '' ? 0 : m[1] === 'i' ? 1 : 2];
    if (radio && !radioOfBssid.has(mac)) radioOfBssid.set(mac, radio.name);
  }

  const radios: WifiRadio[] = radioRows.map((r) => ({
    name: r.name, band: bandOf('', r.channel), channel: r.channel && r.channel > 0 ? r.channel : null,
    txPowerDbm: r.power !== null && r.power > 0 ? r.power : null,
    clients: clients.filter((c) => c.bssid && radioOfBssid.get(c.bssid) === r.name).length,
    busyPct: null, ownPct: null, otherPct: null,
  }));
  settleBands(radios);
  const bandBy = new Map(radios.map((r) => [r.name, r.band]));
  const upBy = new Map(radioRows.map((r) => [r.name, r.up]));

  const ssids = new Map<string, WifiSsid>();
  for (const w of wlans) {
    let s = ssids.get(w.ssid);
    if (!s) { s = { ssid: w.ssid, clients: 0, bands: [] }; ssids.set(w.ssid, s); }
    const radio = (w.bssid && radioOfBssid.get(w.bssid)) || w.bssid || w.ssid;
    const n = clients.filter((c) => c.bssid === w.bssid).length;
    s.clients += n;
    s.bands.push({ radio, band: bandBy.get(radio) ?? null, clients: n, up: upBy.get(radio) ?? true });
  }
  // Clients on an SSID the WLAN table didn't list.
  for (const c of clients) {
    if (!c.ssid || ssids.has(c.ssid)) continue;
    ssids.set(c.ssid, { ssid: c.ssid, clients: clients.filter((x) => x.ssid === c.ssid).length, bands: [] });
  }
  for (const s of ssids.values()) s.bands.sort((a, b) => BAND_ORDER.indexOf(a.band) - BAND_ORDER.indexOf(b.band));

  return {
    clients: clients.length,
    radios: radios.sort((a, b) => BAND_ORDER.indexOf(a.band) - BAND_ORDER.indexOf(b.band) || a.name.localeCompare(b.name)),
    ssids: [...ssids.values()].sort((a, b) => b.clients - a.clients || a.ssid.localeCompare(b.ssid)),
    clientList: clients
      .map(({ bssid, ...c }) => ({ ...c, band: bssid ? bandBy.get(radioOfBssid.get(bssid) ?? '') ?? null : null }))
      .sort((a, b) => a.ssid.localeCompare(b.ssid) || (b.signalDbm ?? -200) - (a.signalDbm ?? -200)),
  };
}
