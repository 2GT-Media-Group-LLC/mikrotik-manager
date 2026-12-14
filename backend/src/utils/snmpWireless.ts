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
 */

export const UNIFI_ENTERPRISE = 41112;
export const UNIFI_WIFI = '1.3.6.1.4.1.41112.1.6.1';
export const UNIFI_SYSTEM = '1.3.6.1.4.1.41112.1.6.3';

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

export interface SnmpWireless {
  clients: number;
  radios: WifiRadio[];
  ssids: WifiSsid[];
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
  // A channel that's 5 GHz or 6 GHz: the other band, when another of its radios is one of them.
  for (const r of out) {
    if (r.band !== null || r.channel === null) continue;
    const others = out.filter((o) => o !== r && (o.band === '5 GHz' || o.band === '6 GHz')).map((o) => o.band);
    r.band = others.includes('6 GHz') && !others.includes('5 GHz') ? '5 GHz'
      : others.includes('5 GHz') && !others.includes('6 GHz') ? '6 GHz' : '5 GHz';
  }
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
  const order: (WifiBand | null)[] = ['2.4 GHz', '5 GHz', '6 GHz', null];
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
