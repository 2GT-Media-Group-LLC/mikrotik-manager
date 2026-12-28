/**
 * A gateway's SNMP walk as a file someone can attach to a GitHub issue, so
 * support for their make and model can be built and tested against what the
 * box really says. Without I/O: services/clientIpSources.ts readWalk reads it.
 *
 * Written like `snmpwalk -On` output. Tables of other people's data are left
 * out (ARP and neighbours, connections, forwarding tables), and so are routes
 * and the gateway's own address tables. In what's left, IP and MAC addresses
 * are replaced by documentation ones (the same address always gets the same
 * stand-in, so tables still line up), and so are the system name, contact and
 * location, interface descriptions, and the community. Addresses written as
 * text in an index (Grandstream's clients, #607) are masked there too, and so
 * is a MAC inside a longer value, as in spanning tree's bridge ids. Names
 * inside vendor tables (VPN users, say) can't all be told apart from data, so
 * the file says to read it before sharing it; the ones known to be names, as
 * an access point's clients' host names, are removed, and so are serial
 * numbers and asset tags.
 */
import { parse6, text6 } from './ipam6';
import { counter64 } from './snmpGateway';

export const WALK_ROOTS = ['1.3.6.1.2.1', '1.3.6.1.4.1'];

/** Subtrees not read at all: other people's addresses, routes, the gateway's own addresses, and tables that run to millions of rows. */
const LEFT_OUT = [
  '1.3.6.1.2.1.3', // at: ARP
  '1.3.6.1.2.1.4.20', '1.3.6.1.2.1.4.21', '1.3.6.1.2.1.4.22', '1.3.6.1.2.1.4.24', // ipAddrTable, ipRouteTable, ipNetToMedia, ipForward
  '1.3.6.1.2.1.4.32', '1.3.6.1.2.1.4.34', '1.3.6.1.2.1.4.35', '1.3.6.1.2.1.4.37', // ipAddressPrefix, ipAddress, ipNetToPhysical, ipDefaultRouter
  '1.3.6.1.2.1.6.13', '1.3.6.1.2.1.6.19', '1.3.6.1.2.1.6.20', // TCP connections and listeners
  '1.3.6.1.2.1.7.5', '1.3.6.1.2.1.7.7', // UDP endpoints
  '1.3.6.1.2.1.14.4', // OSPF link-state database
  '1.3.6.1.2.1.15.6', // BGP paths
  '1.3.6.1.2.1.16.4', '1.3.6.1.2.1.16.5', '1.3.6.1.2.1.16.6', // RMON hosts and matrix
  '1.3.6.1.2.1.17.4.3', '1.3.6.1.2.1.17.7.1.2.2', // bridge forwarding tables
  '1.3.6.1.2.1.55', // IPV6-MIB: addresses, routes, neighbours
  '1.3.6.1.2.1.92', // notification log
  '1.3.6.1.4.1.2011.5.25.42.2.1', // Huawei's own forwarding tables, indexed by clients' MACs
];

/** The left-out subtree `oid` is in, or null. */
export function isLeftOut(oid: string): string | null {
  return LEFT_OUT.find((p) => oid === p || oid.startsWith(p + '.')) ?? null;
}

/**
 * Values replaced whatever they are: names a person gave the box or its ports,
 * and, in makers' tables that have them, the access point's name and its
 * clients' host names (Grandstream GWN, #607).
 */
const REMOVED = [
  /^1\.3\.6\.1\.2\.1\.1\.[456]\.0$/, /^1\.3\.6\.1\.2\.1\.31\.1\.1\.1\.18\./,
  /^1\.3\.6\.1\.2\.1\.47\.1\.1\.1\.1\.(11|14|15)\./, // ENTITY-MIB: serial number, alias, asset tag
  /^1\.3\.6\.1\.4\.1\.42397\.1\.1\.2\.2\.0$/, /^1\.3\.6\.1\.4\.1\.42397\.1\.1\.3\.3\.1\.8\./,
];

/** ENTITY-MIB's serial numbers, which a maker's own tables may repeat. */
const SERIAL = /^1\.3\.6\.1\.2\.1\.47\.1\.1\.1\.1\.11\./;

/** Always a MAC, even one whose bytes all happen to be letters: ifPhysAddress, dot1dBaseBridgeAddress. */
const MAC_VALUE = [/^1\.3\.6\.1\.2\.1\.2\.2\.1\.6\./, /^1\.3\.6\.1\.2\.1\.17\.1\.1\.0$/];

/** ASN.1 tags net-snmp gives as the varbind type. */
const T = { Boolean: 1, Integer: 2, OctetString: 4, Null: 5, OID: 6, IpAddress: 64, Counter: 65, Gauge: 66, TimeTicks: 67, Opaque: 68, Counter64: 70 } as const;

export interface WalkRow { oid: string; type: number; value: unknown }

const V4_POOLS = ['192.0.2.', '198.51.100.', '203.0.113.'];
const hex2 = (n: number) => n.toString(16).padStart(2, '0');

/** Stand-ins for addresses, the same one each time an address comes up. */
export class Masker {
  private readonly v4 = new Map<string, string>();
  private readonly v6 = new Map<bigint, string>();
  private readonly macs = new Map<string, string>();
  constructor(private readonly words: { find: string; put: string }[] = []) {}

  /** Not worth hiding, and the file reads wrong without them: masks, any, broadcast, loopback, multicast. */
  private static keep4(p: number[]): boolean {
    const n = ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
    const inv = ~n >>> 0;
    return (inv & (inv + 1)) === 0 || n === 0xffffffff || p[0] === 127 || (p[0] >= 224 && p[0] <= 239);
  }

  ip4(addr: string): string {
    const p = addr.split('.').map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return addr;
    if (Masker.keep4(p)) return addr;
    const key = p.join('.');
    let out = this.v4.get(key);
    if (!out) {
      const k = this.v4.size;
      out = k < V4_POOLS.length * 254 ? `${V4_POOLS[Math.floor(k / 254)]}${(k % 254) + 1}` : `10.255.${(k >> 8) & 255}.${k & 255}`;
      this.v4.set(key, out);
    }
    return out;
  }

  ip6(addr: string | bigint): string {
    const n = typeof addr === 'bigint' ? addr : parse6(addr);
    if (n === null) return String(addr);
    if (n <= 1n || n >> 120n === 0xffn) return text6(n); // ::, ::1, multicast
    let out = this.v6.get(n);
    if (!out) { out = `2001:db8::${(this.v6.size + 1).toString(16)}`; this.v6.set(n, out); }
    return out;
  }

  mac(m: string): string {
    const key = m.toLowerCase().replace(/-/g, ':');
    if (key === '00:00:00:00:00:00' || key === 'ff:ff:ff:ff:ff:ff') return key;
    let out = this.macs.get(key);
    if (!out) { const k = this.macs.size + 1; out = `02:00:00:${hex2((k >> 16) & 255)}:${hex2((k >> 8) & 255)}:${hex2(k & 255)}`; this.macs.set(key, out); }
    return out;
  }

  /** Another word to replace in text. */
  word(find: string, put: string): void { this.words.push({ find, put }); }

  /**
   * Bytes that aren't an address by their length: the MAC in a bridge id (a
   * priority and a MAC), and any MAC already seen, as in an engine id.
   */
  bytes(b: Buffer): Buffer {
    const out = Buffer.from(b);
    const put = (at: number) => {
      const fake = this.mac(hexOf(b.subarray(at, at + 6)).replace(/ /g, ':'));
      Buffer.from(fake.replace(/:/g, ''), 'hex').copy(out, at);
    };
    if (b.length === 8 && !isDate(b)) { put(2); return out; }
    for (let i = 0; i + 6 <= b.length; i++) {
      if (!this.macs.has(hexOf(b.subarray(i, i + 6)).replace(/ /g, ':').toLowerCase())) continue;
      put(i); i += 5;
    }
    return out;
  }

  /** Free text: the given words, then MACs, IPv6 and IPv4 addresses in it. */
  text(s: string): string {
    let t = s;
    for (const w of this.words) if (w.find.length >= 4) t = t.split(w.find).join(w.put);
    // 0011-2233-4455 (Huawei) and 0011.2233.4455 (Cisco), then a MAC with nothing between, where it's one already seen.
    t = t.replace(/(?<![\w.-])([0-9a-f]{4})([-.])([0-9a-f]{4})\2([0-9a-f]{4})(?![\w-]|\.\w)/gi, (_m, x: string, sep: string, y: string, z: string) =>
      this.mac(`${x}${y}${z}`.match(/../g)!.join(':')).replace(/:/g, '').match(/.{4}/g)!.join(sep));
    t = t.replace(/(?<!\w)[0-9a-f]{12}(?!\w)/gi, (m) => (this.macs.has(m.toLowerCase().match(/../g)!.join(':')) ? this.mac(m.match(/../g)!.join(':')).replace(/:/g, '') : m));
    t = t.replace(/(?<![\w:-])[0-9a-f]{2}([:-])[0-9a-f]{2}\1[0-9a-f]{2}\1[0-9a-f]{2}\1[0-9a-f]{2}\1[0-9a-f]{2}(?![\w:-])/gi, (m) => this.mac(m));
    t = t.replace(/(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:.])/gi, (m) => {
      // Times (12:30:45) and the like aren't addresses: an IPv6 address has eight groups or a "::".
      if (!m.includes('::') && m.split(':').length !== 8) return m;
      return parse6(m) === null ? m : this.ip6(m);
    });
    t = t.replace(/(?<![\w.])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?!\w|\.\d)/g, (m) => this.ip4(m));
    return t;
  }

  /** Addresses already seen, where they turn up in an OID's index. */
  oid(oid: string): string {
    const c = oid.split('.');
    // Past the table column: 1.3.6.1.2.1.x or 1.3.6.1.4.1.<enterprise> is never an index.
    for (let i = 7; i < c.length; i++) {
      const bytes = (n: number) => (i + n <= c.length ? c.slice(i, i + n).map(Number) : null);
      const ok = (b: number[] | null): b is number[] => !!b && b.every((x) => Number.isInteger(x) && x >= 0 && x <= 255);
      // A string index: its length, then its characters. Grandstream indexes
      // its clients by the MAC written as text, "17.48.50.58..." (#607).
      const len = Number(c[i]);
      const chars = len >= 7 && len <= 64 ? bytes(len + 1)?.slice(1) : null;
      if (chars && chars.every((x) => x >= 0x20 && x <= 0x7e)) {
        const was = String.fromCharCode(...chars);
        const now = this.text(was);
        if (now !== was) {
          c.splice(i, len + 1, String(now.length), ...[...now].map((ch) => String(ch.charCodeAt(0))));
          i += now.length;
          continue;
        }
      }
      const b16 = bytes(16);
      if (ok(b16)) {
        const n = b16.reduce((a, x) => (a << 8n) | BigInt(x), 0n);
        const fake = this.v6.get(n);
        if (fake) { const f = parse6(fake)!; c.splice(i, 16, ...Array.from({ length: 16 }, (_, j) => String(Number((f >> BigInt((15 - j) * 8)) & 0xffn)))); i += 15; continue; }
      }
      const b6 = bytes(6);
      if (ok(b6)) {
        const fake = this.macs.get(b6.map(hex2).join(':'));
        if (fake) { c.splice(i, 6, ...fake.split(':').map((h) => String(parseInt(h, 16)))); i += 5; continue; }
      }
      const b4 = bytes(4);
      if (ok(b4)) {
        const fake = this.v4.get(b4.join('.'));
        if (fake) { c.splice(i, 4, ...fake.split('.')); i += 3; continue; }
      }
    }
    return c.join('.');
  }
}

/** SNMP's DateAndTime: year, month, day, hour, minute, second, tenths. */
const isDate = (b: Buffer) => {
  const y = b.readUInt16BE(0);
  return y >= 1970 && y <= 2100 && b[2] >= 1 && b[2] <= 12 && b[3] >= 1 && b[3] <= 31 && b[4] < 24 && b[5] < 60 && b[6] <= 60 && b[7] < 10;
};

const printable = (b: Buffer) => /^[\x20-\x7e\t\r\n]*\0*$/.test(b.toString('latin1'));
const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
const hexOf = (b: Buffer) => [...b].map((x) => hex2(x).toUpperCase()).join(' ');

/** One value, as snmpwalk writes it, with addresses masked. */
export function formatValue(row: WalkRow, m: Masker): string {
  const v = row.value;
  if (REMOVED.some((re) => re.test(row.oid))) return 'STRING: "(removed)"';
  switch (row.type) {
    case T.Integer: case T.Boolean: return `INTEGER: ${Number(v)}`;
    case T.Counter: return `Counter32: ${Number(v)}`;
    case T.Gauge: return `Gauge32: ${Number(v)}`;
    case T.TimeTicks: return `Timeticks: (${Number(v)})`;
    case T.Counter64: return `Counter64: ${counter64(v)?.toString() ?? String(v)}`;
    case T.Null: return 'NULL';
    case T.OID: return `OID: .${m.oid(String(v).replace(/^\./, ''))}`;
    case T.IpAddress: return `IpAddress: ${m.ip4(Buffer.isBuffer(v) && v.length === 4 ? [...v].join('.') : String(v))}`;
    case T.Opaque: return `Opaque: ${Buffer.isBuffer(v) ? hexOf(v) : String(v)}`;
    case T.OctetString: {
      const b = Buffer.isBuffer(v) ? v : Buffer.from(String(v ?? ''), 'utf8');
      if (printable(b) && !(b.length === 6 && MAC_VALUE.some((re) => re.test(row.oid)))) return `STRING: ${quote(m.text(b.toString('latin1').replace(/\0+$/, '')))}`;
      // Binary addresses: a MAC (ifPhysAddress and the like), an IPv4 or IPv6 InetAddress.
      if (b.length === 6) return `Hex-STRING: ${m.mac(hexOf(b).replace(/ /g, ':')).toUpperCase().replace(/:/g, ' ')}`;
      if (b.length === 4) return `Hex-STRING: ${hexOf(Buffer.from(m.ip4([...b].join('.')).split('.').map(Number)))}`;
      if (b.length === 16) {
        const f = parse6(m.ip6([...b].reduce((a, x) => (a << 8n) | BigInt(x), 0n)))!;
        return `Hex-STRING: ${hexOf(Buffer.from(Array.from({ length: 16 }, (_, j) => Number((f >> BigInt((15 - j) * 8)) & 0xffn))))}`;
      }
      return `Hex-STRING: ${hexOf(m.bytes(b))}`;
    }
    default: return `${Buffer.isBuffer(v) ? `Hex-STRING: ${hexOf(v)}` : `STRING: ${quote(m.text(String(v)))}`}`;
  }
}

export interface WalkFileMeta {
  at: Date;
  /** "Ubiquiti UniFi EFG", or null when it isn't recognised. */
  agent: string | null;
  objectId: string | null;
  complete: boolean;
  /** Addresses to mask wherever they turn up, even only in an OID (the gateway's own). */
  addresses: string[];
  /** Words to replace in text: the community, the system name. */
  words: { find: string; put: string }[];
}

export function walkFile(rows: WalkRow[], meta: WalkFileMeta): string {
  const m = new Masker(meta.words);
  for (const a of meta.addresses) { if (a.includes(':')) m.ip6(a); else m.ip4(a); }
  // The device's own MACs and serial numbers first, so they're known wherever else they turn up.
  for (const r of rows) {
    if (!Buffer.isBuffer(r.value)) continue;
    if (r.value.length === 6 && MAC_VALUE.some((re) => re.test(r.oid))) m.mac(hexOf(r.value).replace(/ /g, ':'));
    if (SERIAL.test(r.oid)) { const sn = r.value.toString('latin1').replace(/\0+$/, '').trim(); if (sn) m.word(sn, '(serial)'); }
  }
  // Values next, so every address is known before the OIDs are looked at.
  const values = rows.map((r) => formatValue(r, m));
  const lines = rows.map((r, i) => `.${m.oid(r.oid)} = ${values[i]}`);
  return [
    `# SNMP walk saved by MikroMan, ${meta.at.toISOString()}`,
    `# Agent: ${meta.agent ?? 'not recognised'}; sysObjectID ${meta.objectId ? `.${meta.objectId}` : 'not given'}`,
    `# ${rows.length} values${meta.complete ? '' : '. Stopped early at the time or size limit, so some tables are missing'}.`,
    '# Left out: ARP and neighbour tables, routes, connections, the gateway\'s own address tables, bridge forwarding tables.',
    '# Masked: IP and MAC addresses (each replaced by a documentation address, the same one every time),',
    '#   also where written as text in an index; the system name, contact and location, interface',
    '#   descriptions, serial numbers, the community, and access points\' names and clients\' host names where known.',
    '# Not masked: port names, and what else a maker\'s own tables hold, such as VPN user names or lists',
    '#   of clients indexed by their MACs. Read the file before you share it.',
    ...lines,
    '',
  ].join('\n');
}
