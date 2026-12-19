import type { JumpHost } from '../services/api';

/*
 * The managed router a jump host is (#567). Devices reached through it, as
 * their own jump host or their site's default, go up to it for alerts, so a
 * hub that's down is one alert rather than one per site.
 */

interface RouterDevice { id: number; name: string; site_id?: number | null; ip_address?: string | null }

export interface RouterChoiceGroup {
  label: string;
  options: Array<{ id: number; label: string }>;
}

/** The devices to pick from, by site; one at the jump host's own address is marked. */
export function routerChoices(devices: RouterDevice[], siteName: Map<number, string>, host: string): RouterChoiceGroup[] {
  const address = host.trim().toLowerCase();
  const bySite = new Map<string, RouterDevice[]>();
  for (const d of devices) {
    const label = d.site_id == null ? 'No site' : siteName.get(d.site_id) ?? `Site ${d.site_id}`;
    bySite.set(label, [...(bySite.get(label) ?? []), d]);
  }
  return [...bySite.entries()]
    .sort(([a], [b]) => (a === 'No site' ? 1 : b === 'No site' ? -1 : a.localeCompare(b)))
    .map(([label, list]) => ({
      label,
      options: [...list].sort((a, b) => a.name.localeCompare(b.name)).map((d) => ({
        id: d.id,
        label: address && (d.ip_address ?? '').toLowerCase() === address ? `${d.name} (this address)` : d.name,
      })),
    }));
}

/**
 * What a save sends for the router: the one chosen for a new jump host; on
 * edit only a change, so one in a site this account can't see is kept.
 */
export function routerChange(chosen: string, editing: Pick<JumpHost, 'device_id'> | null): { device_id?: number | null } {
  const id = chosen ? Number(chosen) : null;
  if (editing && id === editing.device_id) return {};
  return { device_id: id };
}
