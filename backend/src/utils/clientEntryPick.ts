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
