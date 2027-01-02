/** Sorting the IPAM tables (Discussion #85, Stanley). */
import type { IpamAddress, IpamSubnet } from '../services/api';
import type { SortDir } from '../components/common/SortableHeader';

export const SUBNET_COLUMNS = ['subnet', 'site', 'vlan', 'gateway', 'found', 'dhcp', 'usage'] as const;
export type SubnetColumn = (typeof SUBNET_COLUMNS)[number];
export const ADDRESS_COLUMNS = ['address', 'what', 'name', 'mac', 'seen', 'reservation'] as const;
export type AddressColumn = (typeof ADDRESS_COLUMNS)[number];
export interface Sort<C extends string> { by: C; dir: SortDir }

/** An address, or a subnet's, as a string that sorts in address order: 10.0.0.9 before 10.0.0.10, IPv4 before IPv6. */
export function addressKey(cidr: string | null | undefined): string | null {
  if (!cidr) return null;
  const [ip, len = ''] = cidr.trim().toLowerCase().split('/');
  const tail = `/${len.padStart(3, '0')}`;
  const hex = (n: number, width: number) => n.toString(16).padStart(width, '0');
  const v4 = (s: string): number[] | null => {
    const p = s.split('.').map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : 256));
    return p.length === 4 && p.every((n) => n < 256) ? p : null;
  };
  const four = v4(ip);
  if (four) return `4${four.map((n) => hex(n, 2)).join('')}${tail}`;
  if (!ip.includes(':')) return null;
  const halves = ip.replace(/%.*$/, '').split('::');
  const words = (s: string | undefined): number[] => (s ? s.split(':') : []).flatMap((w) => {
    const last = v4(w); // ::ffff:192.0.2.1
    return last ? [last[0] * 256 + last[1], last[2] * 256 + last[3]] : [parseInt(w, 16)];
  });
  const [head, rest] = [words(halves[0]), words(halves[1])];
  const zeros = 8 - head.length - rest.length;
  if (halves.length > 2 || zeros < 0 || (halves.length === 1 && zeros !== 0)) return null;
  const all = [...head, ...Array<number>(zeros).fill(0), ...rest];
  return all.some((n) => !(n >= 0 && n <= 0xffff)) ? null : `6${all.map((n) => hex(n, 4)).join('')}${tail}`;
}

const text = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** `exact`: an address key, compared as it is and not as a reader would ("numeric" order splits hex up). */
export type Value = string | number | { exact: string } | null | undefined;
const exact = (cidr: string | null | undefined): Value => { const k = addressKey(cidr); return k && { exact: k }; };
const plain = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function compare(a: Value, b: Value): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'object' && typeof b === 'object') return plain(a?.exact ?? '', b?.exact ?? '');
  return text.compare(String(a), String(b));
}

/** Rows by a column: blanks last whichever way it's sorted, ties in address order. */
export function sortRows<T>(rows: T[], value: (row: T) => Value, address: (row: T) => string, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((row) => ({ row, v: value(row), a: addressKey(address(row)) ?? '' }))
    .sort((x, y) => {
      const [bx, by] = [x.v == null || x.v === '', y.v == null || y.v === ''];
      if (bx !== by) return bx ? 1 : -1;
      return (bx ? 0 : compare(x.v, y.v) * sign) || plain(x.a, y.a);
    })
    .map((r) => r.row);
}

/** How full a subnet is, 0 to 1. IPv6 ones are never close to full: by what's in use, below any other. */
const fullness = (s: IpamSubnet): number =>
  s.family === 6 ? s.counts.used / 1e12 : s.counts.usable ? s.counts.used / s.counts.usable : 0;
const leased = (s: IpamSubnet): number | null => {
  const sized = s.pools.filter((p) => p.size);
  return sized.length ? sized.reduce((n, p) => n + (p.used ?? 0), 0) / sized.reduce((n, p) => n + p.size!, 0) : s.pools.length ? 0 : null;
};

const SUBNET_VALUE: Record<SubnetColumn, (s: IpamSubnet) => Value> = {
  subnet: (s) => exact(s.cidr), site: (s) => s.site_name, vlan: (s) => s.vlan_id, gateway: (s) => exact(s.gateway),
  found: (s) => [...new Set(s.sources.map((x) => x.source))].sort().join(' '), dhcp: leased, usage: fullness,
};
export const sortSubnets = (rows: IpamSubnet[], { by, dir }: Sort<SubnetColumn>): IpamSubnet[] =>
  sortRows(rows, SUBNET_VALUE[by], (s) => s.cidr, dir);

/** The table's own order of kinds: the gateway, devices, clients, then only reserved. */
const KIND_ORDER = ['gateway', 'device', 'client', 'reserved'];
const reservedText = (a: IpamAddress): string | null => {
  const r = a.reservation;
  return r && (r.source === 'dhcp' ? `Static lease on ${r.device_name ?? ''} ${r.dhcp_server ?? ''}` : 'In MikroMan');
};
const ADDRESS_VALUE: Record<AddressColumn, (a: IpamAddress) => Value> = {
  address: (a) => exact(a.ip),
  what: (a) => (a.kind.length ? Math.min(...a.kind.map((k) => KIND_ORDER.indexOf(k))) : null),
  name: (a) => a.name, mac: (a) => a.macs[0] ?? a.reservation?.mac,
  // Ascending is the most recent first, as "2 minutes ago" is less than "3 days ago".
  seen: (a) => (a.last_seen ? -Date.parse(a.last_seen) : null),
  reservation: reservedText,
};
export const sortAddresses = (rows: IpamAddress[], { by, dir }: Sort<AddressColumn>): IpamAddress[] =>
  sortRows(rows, ADDRESS_VALUE[by], (a) => a.ip, dir);

/** Clicking a header: that column, or the other way round when it was already sorted by it. Usage starts with the fullest, and `descFirst` columns with the most or latest. */
export const nextSort = <C extends string>(now: Sort<C> | null, by: C, descFirst: readonly C[] = []): Sort<C> =>
  (now?.by === by ? { by, dir: now.dir === 'asc' ? 'desc' : 'asc' } : { by, dir: by === 'usage' || by === 'dhcp' || descFirst.includes(by) ? 'desc' : 'asc' });
