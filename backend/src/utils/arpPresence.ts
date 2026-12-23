import { rosDurationSeconds } from './rosDuration';

/**
 * What one ARP entry says about whether a client is here now (#363).
 *
 * RouterOS 7 reports each entry's Linux neighbour state in `status`. `stale`
 * and `failed` entries keep their MAC (stale ones even keep the complete flag)
 * until garbage collection removes them, which on a quiet VLAN takes days. So
 * counting every entry kept phones "online" all weekend after they'd left:
 * aziz measured 131 of 138 on one site.
 *
 * - `live`: reachable, delay or probe (the router is talking to it now), or
 *   permanent (a static entry). Also any entry without a status, as RouterOS 6
 *   gives, and states this doesn't know, so nothing new goes missing.
 * - `stale`: may still be here. It keeps an already-online client online for a
 *   short grace period (see ARP_STALE_GRACE_MINUTES) but never brings one online.
 * - `none`: failed or incomplete, or no MAC. Not a sighting. Also an entry the
 *   DHCP server made for a lease whose client has stopped renewing it.
 */
export type ArpSighting = 'live' | 'stale' | 'none';

/**
 * How long a stale ARP entry alone keeps a client online after its last live
 * sighting. An entry goes stale about 30 seconds after the router last
 * confirmed it, so a printer or a phone on standby that's still here spends
 * most of its time stale; clients are read every fast poll, which only now and
 * then catches it live. Fifteen minutes covers those gaps without flicker, and
 * a phone that has left still goes offline within that time.
 */
export const ARP_STALE_GRACE_MINUTES = 15;

/**
 * The leases whose client has stopped renewing, as "mac address" keys.
 *
 * A DHCP server set to add ARP entries for its leases (add-arp) marks them
 * permanent and keeps them until the lease runs out, so a laptop's unplugged
 * USB adapter stayed online for the rest of a one-day lease (#703). A client
 * that's here renews halfway through; one not heard from for more than 60% of
 * the lease has gone. The lease's length is the time since it was last heard
 * from plus what's left. A lease without both times says nothing.
 */
export function overdueLeases(leases: Record<string, string | undefined>[]): Set<string> {
  const out = new Set<string>();
  for (const l of leases) {
    const mac = (l['active-mac-address'] || l['mac-address'] || '').toLowerCase();
    const address = l['active-address'] || l['address'];
    const seen = rosDurationSeconds(l['last-seen']);
    const left = rosDurationSeconds(l['expires-after']);
    if (!mac || !address || seen == null || left == null || seen + left <= 0) continue;
    if (seen > (seen + left) * 0.6) out.add(`${mac} ${address}`);
  }
  return out;
}

export function arpSighting(entry: Record<string, string | undefined>, overdue?: Set<string>): ArpSighting {
  if (!entry['mac-address']) return 'none';
  if (entry['incomplete'] === 'true') return 'none';
  const status = (entry['status'] || '').trim().toLowerCase();
  if (status === 'failed' || status === 'incomplete') return 'none';
  if (status === 'stale') return 'stale';
  // Only the server's own entries, and only without word that it's reachable now.
  if (entry['dhcp'] === 'true' && (status === 'permanent' || status === '')
    && overdue?.has(`${entry['mac-address'].toLowerCase()} ${entry['address']}`)) return 'none';
  return 'live';
}
