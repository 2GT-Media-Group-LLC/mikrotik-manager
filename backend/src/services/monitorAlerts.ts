/**
 * Ping monitoring's alerts (#708). In a file of its own: AlertService imports
 * routes, and a route importing it back makes a cycle.
 *
 * A node or client is no managed device, so the alert names it and its site:
 * channels limited to a site take it, and maintenance is the site's.
 */
import { isSiteInMaintenance } from '../routes/maintenanceWindows';
import { alertService } from './AlertService';

export interface AlertedTarget { id: number; name: string; address: string | null; siteId: number | null }

export function span(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (min < 120) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

const label = (t: AlertedTarget) => `${t.name}${t.address && t.address !== t.name ? ` (${t.address})` : ''}`;

export function unreachableMessage(t: AlertedTarget, downMs: number): string {
  return `${label(t)} is unreachable by ICMP: it hasn't answered ping for ${span(downMs)}.`;
}

export function recoveredMessage(t: AlertedTarget, downMs: number | null): string {
  return `${label(t)} answers ping again${downMs === null ? '' : `, after ${span(downMs)}`}.`;
}

export const alertUnreachable = (t: AlertedTarget, downMs: number): Promise<void> =>
  alertService.dispatch('monitor_unreachable', unreachableMessage(t, downMs),
    { deviceName: t.name, siteId: t.siteId, cooldownKey: `monitor_unreachable:${t.id}` });

/** Quiet during maintenance, as a device's own recovery is. */
export async function alertRecovered(t: AlertedTarget, downMs: number | null): Promise<void> {
  if (await isSiteInMaintenance(t.siteId)) return;
  await alertService.dispatch('monitor_recovered', recoveredMessage(t, downMs),
    { deviceName: t.name, siteId: t.siteId, cooldownKey: `monitor_recovered:${t.id}` });
}
