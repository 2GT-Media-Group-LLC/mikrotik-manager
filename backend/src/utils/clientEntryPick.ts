/**
 * Choosing between several entries a device has for one client MAC (#646).
 *
 * A client that moves between subnets leaves its old DHCP lease bound until it
 * expires, so the DHCP server lists the MAC twice, once per subnet. A switch
 * lists the MAC once per VLAN in its host table, and keeps the old VLAN's
 * entry on the old port until it ages out, which some switches take hours to
 * do. RouterOS 7 gives no age for host table entries, and the collector kept
 * whichever came last in the list, so the client could show at its old
 * address, or on the old port, after it had moved.
 */
import { rosDurationSeconds } from './rosDuration';

export interface LeasePick {
  address: string;
  hostname: string;
}

/**
 * Each MAC's current lease: the one whose address the device has live in ARP,
 * then a bound lease before any other, then the one seen most recently.
 */
export function pickLeases(
  leases: Record<string, string | undefined>[],
  liveArpAddress: (mac: string) => string | undefined,
): Map<string, LeasePick> {
  const best = new Map<string, { lease: Record<string, string | undefined>; score: number[] }>();
  // Seconds since the lease was last seen; unknown or "never" sorts last.
  const seenAgo = (l: Record<string, string | undefined>) => rosDurationSeconds(l['last-seen']) ?? Number.MAX_SAFE_INTEGER;
  for (const lease of leases) {
    const mac = (lease['mac-address'] || '').toLowerCase();
    if (!mac) continue;
    const address = lease['active-address'] || lease['address'] || '';
    const live = liveArpAddress(mac);
    // Lower is better, compared in order.
    const score = [
      live && address === live ? 0 : 1,
      lease['status'] === 'bound' ? 0 : 1,
      seenAgo(lease),
    ];
    const cur = best.get(mac);
    if (!cur || compare(score, cur.score) < 0) best.set(mac, { lease, score });
  }
  // A hostname from any of the MAC's leases when the chosen one has none.
  const anyName = new Map<string, string>();
  for (const lease of leases) {
    const mac = (lease['mac-address'] || '').toLowerCase();
    const name = lease['host-name'] || lease['comment'] || '';
    if (mac && name && !anyName.has(mac)) anyName.set(mac, name);
  }
  const out = new Map<string, LeasePick>();
  for (const [mac, { lease }] of best) {
    out.set(mac, {
      address: lease['active-address'] || lease['address'] || '',
      hostname: lease['host-name'] || lease['comment'] || anyName.get(mac) || '',
    });
  }
  return out;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export interface HostEntry {
  port: string;
  vid: number | null;
}

export const hostEntryKey = (e: HostEntry) => `${e.port}|${e.vid ?? ''}`;

/**
 * One host table entry for a MAC the device lists more than once. The VLAN
 * the client is live in, when known, settles it: the device's own live ARP
 * entry on a VLAN interface, or another device's in the site. Within that,
 * an entry that wasn't there at the previous poll is where the client has
 * just been heard, so it wins; otherwise the entry chosen before stays while
 * it's still listed, so the choice doesn't flip between polls; otherwise the
 * last one.
 *
 * `previous` is the set of entry keys the device listed for this MAC at its
 * previous poll (unknown after a restart), `stored` the entry chosen then,
 * `liveVid` the VLAN the client is live in.
 */
export function pickHostEntry(
  all: HostEntry[],
  previous: Set<string> | undefined,
  stored: HostEntry | undefined,
  liveVid?: number | null,
): HostEntry {
  if (all.length === 1) return all[0];
  const inLive = liveVid == null ? [] : all.filter((e) => e.vid === liveVid);
  const entries = inLive.length ? inLive : all;
  if (entries.length === 1) return entries[0];
  if (previous) {
    const fresh = entries.filter((e) => !previous.has(hostEntryKey(e)));
    if (fresh.length) return fresh[fresh.length - 1];
  }
  if (stored) {
    const same = entries.find((e) => e.port === stored.port && (e.vid ?? null) === (stored.vid ?? null));
    if (same) return same;
  }
  return entries[entries.length - 1];
}

export interface ArpPick {
  address: string;
  interface: string;
}

/** An IPv4 address as a number, or null. */
function ipv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((n) => n > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/** Whether `address` is in `cidr` ("192.0.2.1/24"); null when either isn't IPv4. */
export function inSubnet(address: string, cidr: string): boolean | null {
  const [net, bits] = cidr.split('/');
  const a = ipv4(address);
  const n = ipv4(net ?? '');
  const len = bits === undefined ? 32 : Number(bits);
  if (a === null || n === null || !Number.isInteger(len) || len < 0 || len > 32) return null;
  if (len === 0) return true;
  const mask = (0xffffffff << (32 - len)) >>> 0;
  return ((a & mask) >>> 0) === ((n & mask) >>> 0);
}

/**
 * Each MAC's address when the device's ARP table lists it more than once
 * (#646). A client that moved subnet leaves a permanent entry the DHCP server
 * added for its old lease, and a PC running containers answers ARP for their
 * bridge's address (172.17.0.1) on every VLAN it's in. The last entry listed
 * won, which could be either. A confirmed entry (reachable, or no status on
 * RouterOS 6) beats a permanent one, which beats a stale one; then one whose
 * address is in a subnet of the interface it was heard on; then the one whose
 * DHCP lease was seen most recently, since a DHCP server set to add ARP
 * entries keeps both permanent while both leases are bound; then the first.
 *
 * `entries` are the ones that count as a sighting (not failed or incomplete);
 * `subnets` the device's own addresses ("192.0.2.1/24" on "vlan10"); `leases`
 * the device's DHCP leases, if it serves any.
 */
export function pickArp(
  entries: Record<string, string | undefined>[],
  subnets: { address: string; interface: string }[],
  leases: Record<string, string | undefined>[] = [],
): Map<string, ArpPick> {
  const leaseAgo = new Map<string, number>();
  for (const l of leases) {
    const mac = (l['mac-address'] || '').toLowerCase();
    const address = l['active-address'] || l['address'] || '';
    const ago = rosDurationSeconds(l['last-seen']);
    if (!mac || !address || ago == null) continue;
    const k = `${mac}|${address}`;
    leaseAgo.set(k, Math.min(ago, leaseAgo.get(k) ?? Infinity));
  }
  const statusRank = (s: string) => {
    const v = s.trim().toLowerCase();
    if (v === '' || v === 'reachable' || v === 'delay' || v === 'probe') return 0;
    if (v === 'stale') return 2;
    return 1;
  };
  const outside = (address: string, iface: string) => {
    const own = subnets.filter((s) => s.interface === iface);
    if (!own.length) return 0;
    const fits = own.map((s) => inSubnet(address, s.address));
    if (fits.every((f) => f === null)) return 0;
    return fits.some((f) => f === true) ? 0 : 1;
  };
  const best = new Map<string, { pick: ArpPick; score: number[] }>();
  entries.forEach((e, i) => {
    const mac = (e['mac-address'] || '').toLowerCase();
    if (!mac) return;
    const pick = { address: e['address'] || '', interface: e['interface'] || '' };
    const score = [
      statusRank(e['status'] || ''), outside(pick.address, pick.interface),
      leaseAgo.get(`${mac}|${pick.address}`) ?? Number.MAX_SAFE_INTEGER, i,
    ];
    const cur = best.get(mac);
    if (!cur || compare(score, cur.score) < 0) best.set(mac, { pick, score });
  });
  return new Map([...best].map(([mac, { pick }]) => [mac, pick]));
}
