/**
 * Planned downtime (#674, from ddavehauser).
 *
 * Switches that reboot for a scheduled update, or drop because the switch
 * above them is being upgraded, used to count as outages: a fleet that was
 * fine all month showed 97% availability. An outage is planned when, at the
 * moment the device goes offline:
 *
 *   - a maintenance window covers the device;
 *   - MikroMan sent it a reboot (the Reboot button, Install update, a
 *     RouterBOOT upgrade, a bulk or scheduled command that reboots it);
 *   - a firmware rollout is upgrading, rebooting or checking it;
 *   - MikroMan is rebooting or upgrading the device it reaches the manager
 *     through (its way up on the topology), or, when its way up isn't known,
 *     another device in the same site.
 *
 * A planned period has an end (`until`): the window's end, the reboot's
 * 10 minutes, or 10 minutes after the rollout was last seen working on the
 * device. Only the part of an outage up to that end is planned; a device that
 * is still down after it counts against availability from then on, so a
 * device a firmware upgrade broke doesn't hide behind it.
 *
 * Pure: the database side is in services/plannedDowntime.ts.
 */
import { coveringOccurrence, type MaintenanceWindowRow } from './maintenance';

/** How long after the manager sends a reboot the device may be gone. */
export const PLANNED_REBOOT_MIN = 10;

/**
 * A device that answers again within this long after its planned period ended
 * counts as planned throughout: polls notice it's back only at the next poll.
 */
export const PLANNED_CLOSE_GRACE_SEC = 120;

export type PlannedKind = 'window' | 'reboot' | 'rollout' | 'upstream';

export interface PlannedReason {
  kind: PlannedKind;
  /** Why, to follow "during" or "planned:", e.g. `the maintenance window "Sunday updates"`. */
  reason: string;
  /** When the planned period ends, as far as known now. */
  until: Date;
  /** The window that covers the device, when one does. */
  windowId: number | null;
  /** For 'upstream': the device MikroMan was rebooting or upgrading. */
  byDeviceId: number | null;
}

export interface PlannedDevice {
  name: string;
  site_id: number | null;
  upstream_device_id: number | null;
}

export interface PlannedInput {
  deviceIds: number[];
  now: Date;
  timeZone: string;
  windows: MaintenanceWindowRow[];
  /** The devices asked about, plus every device MikroMan is rebooting or upgrading, and those in their ways up. */
  devices: Map<number, PlannedDevice>;
  /** Devices MikroMan sent a reboot, and until when they may be gone. */
  rebootUntil: Map<number, Date>;
  /** Devices in a firmware rollout step that takes them down. */
  inRollout: Set<number>;
}

/** How far up a way up is followed. */
const MAX_DEPTH = 12;

interface Busy { kind: 'reboot' | 'rollout'; until: Date }

/** Devices MikroMan itself is taking down right now, and until when. */
function busyDevices(input: PlannedInput): Map<number, Busy> {
  const busy = new Map<number, Busy>();
  const rolloutUntil = new Date(input.now.getTime() + PLANNED_REBOOT_MIN * 60_000);
  for (const id of input.inRollout) busy.set(id, { kind: 'rollout', until: rolloutUntil });
  for (const [id, until] of input.rebootUntil) {
    if (until.getTime() <= input.now.getTime()) continue;
    const had = busy.get(id);
    busy.set(id, { kind: 'reboot', until: had && had.until > until ? had.until : until });
  }
  return busy;
}

/** The devices above this one on the topology, nearest first; a loop back to it means none. */
function wayUp(devices: Map<number, PlannedDevice>, deviceId: number): number[] {
  const chain: number[] = [];
  const seen = new Set([deviceId]);
  let cur = devices.get(deviceId)?.upstream_device_id ?? null;
  while (cur != null && chain.length < MAX_DEPTH) {
    if (cur === deviceId) return [];
    if (seen.has(cur)) break;
    seen.add(cur);
    chain.push(cur);
    cur = devices.get(cur)?.upstream_device_id ?? null;
  }
  return chain;
}

const busyWord = (b: Busy) => (b.kind === 'reboot' ? 'reboot' : 'upgrade');

/** Why each of these devices would be down on purpose right now; absent when it wouldn't. */
export function classifyPlanned(input: PlannedInput): Map<number, PlannedReason> {
  const out = new Map<number, PlannedReason>();
  const busy = busyDevices(input);
  for (const id of input.deviceIds) {
    const dev = input.devices.get(id);
    const candidates: PlannedReason[] = [];

    // A window the user set up says the most, so it names the reason.
    let win: { w: MaintenanceWindowRow; end: Date } | null = null;
    for (const w of input.windows) {
      const occ = coveringOccurrence(w, { id, site_id: dev?.site_id ?? null }, input.now, input.timeZone);
      if (occ && (!win || occ.end > win.end)) win = { w, end: occ.end };
    }
    if (win) {
      candidates.push({
        kind: 'window', until: win.end, windowId: win.w.id ?? null, byDeviceId: null,
        reason: win.w.name ? `the maintenance window "${win.w.name}"` : 'a maintenance window',
      });
    }

    const own = busy.get(id);
    if (own) {
      candidates.push({
        kind: own.kind, until: own.until, windowId: null, byDeviceId: null,
        reason: own.kind === 'reboot' ? 'a reboot sent by MikroMan' : 'a firmware upgrade',
      });
    }

    // Something MikroMan is taking down that this device depends on: its way
    // up when known, otherwise another device in its site.
    const chain = wayUp(input.devices, id);
    const above = chain.length > 0
      ? chain.find((u) => busy.has(u))
      : dev?.site_id != null
        ? [...busy.keys()].find((b) => b !== id && input.devices.get(b)?.site_id === dev.site_id)
        : undefined;
    if (above !== undefined) {
      const b = busy.get(above)!;
      const up = input.devices.get(above);
      const name = up?.name ?? `device #${above}`;
      // A remote site's router is behind its hub, in another site. The reason is
      // kept with the outage and shown to anyone who may see this device, so
      // it doesn't name a device they may not.
      const elsewhere = (up?.site_id ?? null) !== (dev?.site_id ?? null);
      candidates.push({
        kind: 'upstream', until: b.until, windowId: null, byDeviceId: elsewhere ? null : above,
        reason: elsewhere ? `MikroMan's ${busyWord(b)} of the router it connects through`
          : chain.length > 0
          ? `MikroMan's ${busyWord(b)} of ${name}, which it is behind`
          : `MikroMan's ${busyWord(b)} of ${name}, in the same site`,
      });
    }

    if (candidates.length === 0) continue;
    const until = new Date(Math.max(...candidates.map((c) => c.until.getTime())));
    out.set(id, { ...candidates[0], until, windowId: win ? win.w.id ?? null : null });
  }
  return out;
}

/** Whether a command sent to a device reboots it (#674): a reboot, or an update install. */
export function commandReboots(command: string): boolean {
  // RouterOS takes `/system reboot`, `/system/reboot`, `system reboot` and
  // the same for `package update install`; comments don't run.
  const code = command.split('\n').map((l) => l.replace(/^\s*#.*$/, '')).join('\n').toLowerCase();
  return /(^|[\s/;{])system\s*\/?\s*reboot\b/.test(code)
    || /(^|[\s/;{])system\s*\/?\s*package\s*\/?\s*update\s*\/?\s*install\b/.test(code);
}

/** "about 25 more minutes" until `until`; empty for an open-ended window. */
export function timeLeftPhrase(until: Date, now: Date = new Date()): string {
  const min = Math.max(1, Math.round((until.getTime() - now.getTime()) / 60_000));
  if (min > 30 * 24 * 60) return '';
  if (min < 90) return `about ${min} more minute${min === 1 ? '' : 's'}`;
  if (min < 48 * 60) return `about ${Math.round(min / 60)} more hours`;
  return `about ${Math.round(min / 1440)} more days`;
}

/**
 * The dashboard's item for a device that is offline on purpose (#674): info,
 * not an error, saying why and that it isn't counted.
 */
export function plannedOfflineItem(d: { id: number; name: string }, p: PlannedReason, now: Date = new Date()) {
  const left = timeLeftPhrase(p.until, now);
  return {
    sev: 'info' as const,
    category: 'availability',
    title: p.kind === 'window' ? `${d.name} is in a maintenance window` : `${d.name} is down for planned work`,
    body: `Offline during ${p.reason}${left ? `, for ${left}` : ''}. Planned downtime isn't alerted or counted `
      + 'against availability; it alerts if the device is still down after that.',
    action: 'View device',
    path: `/devices/${d.id}`,
  };
}
