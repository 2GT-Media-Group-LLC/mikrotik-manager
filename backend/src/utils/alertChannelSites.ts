/**
 * Alert channels per site (Discussion #589).
 *
 * A channel with no sites gets every alert, as channels always have. A channel
 * limited to some sites gets the alerts of those sites only: from their devices,
 * and the site-wide ones (a site going quiet, coming back, a new neighbour).
 * An alert that belongs to no site (platform backup, a scheduled command, the
 * CVE summary, a jump host's key) goes only to the channels with no sites, so a
 * branch's team doesn't hear about the whole manager.
 */
export function channelTakesAlert(channelSiteIds: number[] | null | undefined, alertSiteId: number | null): boolean {
  if (!channelSiteIds || channelSiteIds.length === 0) return true;
  return alertSiteId != null && channelSiteIds.includes(alertSiteId);
}

/**
 * The site list from a request: undefined when it wasn't sent (keep what's
 * saved), null for every site, else unique positive ids. Anything else is an
 * error message.
 */
export function parseChannelSiteIds(v: unknown): number[] | null | undefined | { error: string } {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!Array.isArray(v)) return { error: 'site_ids must be a list of site ids' };
  const ids: number[] = [];
  for (const x of v) {
    if (typeof x !== 'number' || !Number.isSafeInteger(x) || x <= 0) return { error: 'site_ids must be a list of site ids' };
    if (!ids.includes(x)) ids.push(x);
  }
  return ids.length ? ids : null;
}

/**
 * Alert channels per alert type (Discussion #589): a customer's chat can get
 * a device going offline but not a configuration change. A channel with no
 * types gets every alert, as before.
 */
export function channelTakesType(channelTypes: string[] | null | undefined, eventType: string): boolean {
  if (!channelTypes || channelTypes.length === 0) return true;
  return channelTypes.includes(eventType);
}

const EVENT_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The type list from a request: undefined when it wasn't sent (keep what's
 * saved), null for every type, else unique alert types. Anything else is an
 * error message.
 */
export function parseChannelEventTypes(v: unknown): string[] | null | undefined | { error: string } {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!Array.isArray(v)) return { error: 'event_types must be a list of alert types' };
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string' || !EVENT_TYPE.test(x)) return { error: 'event_types must be a list of alert types' };
    if (!out.includes(x)) out.push(x);
  }
  return out.length ? out : null;
}
