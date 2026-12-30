/**
 * Which managed device an address belongs to, seen from another device (#640).
 *
 * Sites reuse the same private addresses, so an address alone doesn't say:
 * a device in the same site comes first, then one reached the same way (the
 * same jump host, or both directly), where it can only be the same device.
 */
export interface Placed {
  site_id?: number | null;
  jump_host_id?: number | null;
}

export function nearestDevice<T extends Placed>(sameAddress: T[], from: Placed): T | null {
  const site = from.site_id ?? null;
  return sameAddress.find((d) => site !== null && d.site_id === site)
    ?? sameAddress.find((d) => (d.jump_host_id ?? null) === (from.jump_host_id ?? null))
    ?? null;
}

/** What a device is called for an account that can't see the site it's in. */
export const UNSEEN_DEVICE = 'another managed device';
