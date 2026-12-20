/**
 * The traffic pages' pseudo-clients: buckets the collector counts in a
 * client's place. 'unknown' is a local address no client matched, 'other' the
 * clients past the top ones, 'multicast' streams to multicast groups from
 * outside the site, such as IPTV (#664).
 */
const PSEUDO: Record<string, string> = {
  unknown: 'Unattributed (local)',
  other: 'Other clients',
  multicast: 'Multicast',
};

/** A real client, with a page of its own. */
export const isRealClient = (mac: string) => !(mac in PSEUDO);

/** What to call a client or bucket in a list. */
export function trafficClientLabel(c: { mac: string; custom_name?: string | null; hostname?: string | null; vendor?: string | null }): string {
  return PSEUDO[c.mac] ?? (c.custom_name || c.hostname || c.vendor || c.mac);
}
