/**
 * "Where it goes" on the local network too (#649): the LAN / Internet / All
 * filter, and the link from a destination to the Sessions between the client
 * and it, over the same hours.
 */

/** Which destinations to show: all, those on the local network, or the rest. */
export type DestinationReach = 'all' | 'lan' | 'internet';

export const REACHES: readonly DestinationReach[] = ['all', 'lan', 'internet'];

export const REACH_LABEL: Record<DestinationReach, string> = { all: 'All', lan: 'LAN', internet: 'Internet' };

/** The API parameter: nothing for all. */
export function reachParam(reach: DestinationReach): 'lan' | 'internet' | undefined {
  return reach === 'all' ? undefined : reach;
}

/** What to say when a filtered list is empty. */
export function emptyText(reach: DestinationReach): string {
  if (reach === 'lan') return 'No LAN destinations recorded in this range.';
  if (reach === 'internet') return 'No internet destinations recorded in this range.';
  return 'No destinations recorded in this range.';
}

const isV6 = (ip: string) => ip.includes(':');

/**
 * The Sessions page, filtered to one destination: the sessions between the
 * client and it when the client has an address of the same family, else all
 * of the destination's sessions. `since`/`until` are the hours the list covers.
 */
export function sessionsLink(o: { remote: string; clientAddresses?: string[] | null; since?: string | null; until?: string | null }): string {
  const q = new URLSearchParams();
  const own = (o.clientAddresses ?? []).find((a) => a && isV6(a) === isV6(o.remote));
  if (own) {
    q.set('address', own);
    q.set('peer', o.remote);
  } else {
    q.set('address', o.remote);
  }
  if (o.since) q.set('since', o.since);
  if (o.until) q.set('until', o.until);
  return `/sessions?${q.toString()}`;
}

/** An ISO time from a URL, or null when it isn't one. */
function isoTime(raw: string | null): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export interface SessionsUrlFilters {
  address: string;
  peer: string;
  device: string;
  port: string;
  /** A window from a link, shown as its own choice of time range. */
  window: { since: string; until: string | null } | null;
}

/** The Sessions page's filters from its URL; anything malformed is left out. */
export function sessionsUrlFilters(params: URLSearchParams): SessionsUrlFilters {
  const since = isoTime(params.get('since'));
  const until = isoTime(params.get('until'));
  const device = params.get('device') ?? '';
  return {
    address: params.get('address') ?? '',
    peer: params.get('peer') ?? '',
    device: /^\d+$/.test(device) ? device : '',
    port: params.get('port') ?? '',
    window: since && (!until || until > since) ? { since, until } : null,
  };
}
