import { rosDurationSeconds } from './rosDuration';

/** A row as RouterOS prints it. */
type Row = Record<string, string | undefined>;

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
 *
 * An entry the DHCP server made says nothing about the client between
 * renewals. Where the router's own bridge would hear the client and doesn't,
 * it's `stale` like any other quiet client's (#703).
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
export function overdueLeases(leases: Row[]): Set<string> {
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

/** An entry the DHCP server made for a lease (add-arp), without word that it's reachable now. */
export function isLeaseEntry(entry: Row): boolean {
  const status = (entry['status'] || '').trim().toLowerCase();
  return entry['dhcp'] === 'true' && (status === 'permanent' || status === '');
}

/**
 * The lease entries whose client this router's bridge no longer hears, as "mac
 * interface" keys. Everything a client sends the router passes through the
 * bridge under the entry's interface, so a client missing from its host table
 * has been silent for the table's ageing time (five minutes by default).
 *
 * Only for an interface on a bridge that does list hosts: a routed port has no
 * host table, and a bridge that learns nothing can't say who has gone.
 */
export function unheardLeaseEntries(arp: Row[], hosts: Row[], vlans: Row[]): Set<string> {
  const heard = new Set<string>();
  const bridges = new Set<string>();
  for (const h of hosts) {
    if (h['local'] === 'true' || !h['mac-address']) continue;
    heard.add(h['mac-address'].toLowerCase());
    if (h['bridge']) bridges.add(h['bridge']);
  }
  const parent = new Map(vlans.filter((v) => v['name'] && v['interface']).map((v) => [v['name']!, v['interface']!]));
  const onBridge = (name: string | undefined) => {
    let at = name;
    for (let i = 0; at && i < 5; i++) {
      if (bridges.has(at)) return true;
      at = parent.get(at);
    }
    return false;
  };
  const out = new Set<string>();
  for (const a of arp) {
    const mac = (a['mac-address'] || '').toLowerCase();
    if (mac && isLeaseEntry(a) && !heard.has(mac) && onBridge(a['interface'])) out.add(`${mac} ${a['interface']}`);
  }
  return out;
}

export function arpSighting(entry: Row, overdue?: Set<string>, unheard?: Set<string>): ArpSighting {
  if (!entry['mac-address']) return 'none';
  if (entry['incomplete'] === 'true') return 'none';
  const status = (entry['status'] || '').trim().toLowerCase();
  if (status === 'failed' || status === 'incomplete') return 'none';
  if (status === 'stale') return 'stale';
  // Only the server's own entries, and only without word that it's reachable now.
  if (isLeaseEntry(entry)) {
    const mac = entry['mac-address'].toLowerCase();
    if (overdue?.has(`${mac} ${entry['address']}`)) return 'none';
    if (unheard?.has(`${mac} ${entry['interface']}`)) return 'stale';
  }
  return 'live';
}
