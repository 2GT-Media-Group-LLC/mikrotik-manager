/**
 * Timed changes (#580): a port change the switch puts back by itself.
 *
 * Arming adds a /system script that changes the port back (utils/timedPortRevert)
 * and a one-time /system scheduler entry that runs it at the set time, then
 * removes both. The switch does it alone, so it happens if MikroMan is
 * down; this service only keeps track:
 *
 *   - before the time, every half hour, that the entry is still on the switch
 *     (gone early: 'removed', someone deleted it or the config was reset);
 *   - after the time, that the port is back as it was ('done'), or not
 *     ('failed'), or that the entry never ran ('missed': RouterOS doesn't run
 *     a one-time entry whose time passed while the switch was off).
 *
 * A switch that can't be reached is tried again every five minutes.
 */
import { query, queryOne } from '../config/database';
import { DeviceCollector, type DeviceRow } from './mikrotik/DeviceCollector';
import { alertService } from './AlertService';
import {
  portVlanState, planPortRevert, planIsEmpty, buildPortRevertScript, revertOnEvent, revertMismatches,
  deviceStartFor, describePortState, revertWrites, changedSince, revertLogSummary, type PortVlanState, type RevertPlan,
} from '../utils/timedPortRevert';
import { expandVlanIds } from '../utils/vlan';

/** The earliest a change can be set to go back, so the entry is on the switch in time. */
export const MIN_LEAD_MS = 2 * 60_000;
export const MAX_DAYS = 366;
/** How long after the time to look, so the switch has run it. */
const CHECK_AFTER_MS = 90_000;
/** Still on the switch, never run, this long after the time: missed. */
const MISSED_AFTER_MS = 10 * 60_000;
const RETRY_MS = 5 * 60_000;
const WATCH_MS = 30 * 60_000;
/** A clock this far off is worth a word: it fires on time, unless NTP corrects it first. */
const SKEW_WARN_SEC = 120;

export interface TimedChangeRow {
  id: number;
  device_id: number;
  kind: string;
  port: string;
  summary: string;
  revert_at: string;
  scheduler_name: string | null;
  plan_json: { plan: RevertPlan; before: PortVlanState; after: PortVlanState };
  bridge: string | null;
  status: 'scheduled' | 'done' | 'failed' | 'missed' | 'cancelled' | 'removed';
  message: string | null;
  created_by: string | null;
  created_at: string;
  checked_at: string | null;
}

/** A change-back time from a request: the instant, or why it can't be used. */
export function parseRevertAt(raw: unknown, now = new Date()): { at: Date } | { error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'Give the time to change back.' };
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return { error: 'That change-back time is not a valid date and time.' };
  if (at.getTime() < now.getTime() + MIN_LEAD_MS) return { error: 'Pick a change-back time at least 2 minutes from now.' };
  if (at.getTime() > now.getTime() + MAX_DAYS * 86_400_000) return { error: `Pick a change-back time within ${MAX_DAYS} days.` };
  return { at };
}

export const schedulerNameFor = (id: number) => `mtm-timed-${id}`;
const label = (id: number) => `timed change ${id}`;

/** The port's settings and VLAN memberships, as the revert plan compares them. */
export async function readPortState(c: DeviceCollector, port: string): Promise<PortVlanState> {
  const ports = await c.exec('/interface/bridge/port/print');
  const vlans = await c.exec('/interface/bridge/vlan/print');
  return portVlanState(ports, vlans, port);
}

const skewNote = (skewSec: number) => Math.abs(skewSec) < SKEW_WARN_SEC ? null
  : `The switch's clock is ${Math.round(Math.abs(skewSec) / 60)} minutes ${skewSec > 0 ? 'fast' : 'slow'}. `
    + 'It is set to fire at the right moment by that clock, so if NTP corrects the clock first, it fires that much off.';

async function addEntry(c: DeviceCollector, name: string, port: string, at: Date, source: string): Promise<string | null> {
  const clock = (await c.exec('/system/clock/print'))[0] ?? {};
  const start = deviceStartFor(clock, new Date(), at);
  if (!start) throw new Error("Couldn't read the switch's clock, so the change back wasn't scheduled.");
  await removeEntry(c, name);
  await c.exec('/system/script/add', { name, source, comment: `MikroMan: changes ${port} back` });
  await c.exec('/system/scheduler/add', {
    name, 'start-date': start.startDate, 'start-time': start.startTime, interval: '0s',
    'on-event': revertOnEvent(name), comment: `MikroMan: changes ${port} back, then removes itself`,
  });
  return skewNote(start.skewSec);
}

/** Remove the scheduler entry and the script, where they are. */
async function removeEntry(c: DeviceCollector, name: string): Promise<void> {
  for (const menu of ['/system/scheduler', '/system/script']) {
    const rows = await c.exec(`${menu}/print`, {}, [`?name=${name}`]);
    for (const r of rows) if (r['.id']) await c.exec(`${menu}/remove`, { '.id': r['.id'] });
  }
}

export interface ArmResult { id: number; summary: string; note: string | null }

/**
 * After a port change has been applied and stuck: schedule its change back.
 * Returns null when the change left the port as it was.
 */
export async function armPortRevert(
  c: DeviceCollector,
  o: { deviceId: number; port: string; before: PortVlanState; at: Date; user: { userId?: number; username?: string } },
): Promise<ArmResult | null> {
  const after = await readPortState(c, o.port);
  const plan = planPortRevert(o.port, o.before, after);
  if (planIsEmpty(plan) || !o.before.bridge) return null;
  const summary = `${o.port}: ${describePortState(after)}, then back to ${describePortState(o.before)}`;
  const row = await queryOne<{ id: number }>(
    `INSERT INTO timed_changes (device_id, port, summary, revert_at, plan_json, bridge, created_by, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [o.deviceId, o.port, summary, o.at, JSON.stringify({ plan, before: o.before, after }), o.before.bridge,
      o.user.username ?? null, o.user.userId ?? null]);
  const id = row!.id;
  const name = schedulerNameFor(id);
  try {
    const note = await addEntry(c, name, o.port, o.at, buildPortRevertScript(plan, o.before.bridge, label(id)));
    await query(`UPDATE timed_changes SET scheduler_name = $2, message = $3 WHERE id = $1`, [id, name, note]);
    return { id, summary, note };
  } catch (err) {
    await removeEntry(c, name).catch(() => {});
    await query(`DELETE FROM timed_changes WHERE id = $1`, [id]);
    throw err;
  }
}

/** The change back as Change Guard sees it, for Change back now. */
export function plannedChangeBack(row: TimedChangeRow) {
  const { before } = row.plan_json;
  const ids = (role: 'tagged' | 'untagged') => [...new Set(Object.values(before.rows)
    .filter((r) => r.role === role).flatMap((r) => expandVlanIds(r.vlanIds)))].sort((a, b) => a - b);
  const ft = before.frameTypes;
  const mode = ft === 'admit-only-untagged-and-priority-tagged' ? 'access' as const
    : ft === 'admit-all' || ft === 'admit-only-vlan-tagged' ? 'trunk' as const : undefined;
  return {
    kind: 'port.vlan' as const, port: row.port, pvid: Number(before.pvid ?? 1) || 1,
    tagged: ids('tagged'), untagged: ids('untagged'), mode, replaceTagged: mode === 'trunk',
    taggedOnly: ft === 'admit-only-vlan-tagged',
  };
}

/** Statuses Change back now still applies to: the port wasn't put back. */
export const CHANGE_BACK_FROM = ['scheduled', 'missed', 'removed'] as const;

async function finish(
  row: TimedChangeRow, status: TimedChangeRow['status'], message: string | null, from: readonly string[] = ['scheduled'],
): Promise<void> {
  await query(
    `UPDATE timed_changes SET status = $2, message = $3, checked_at = NOW(), finished_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = ANY($4::text[])`, [row.id, status, message, [...from]]);
}

/**
 * Change back now, on a connected switch: the entry goes first, so it can't
 * fire as well, then the same steps as its script, as API writes. Recorded
 * separately (finishChangeBack), once Change Guard knows it stands: a switch
 * that restores itself has the entry back too, and it was no longer watched.
 */
export async function changeBackNow(c: DeviceCollector, row: TimedChangeRow, by: string): Promise<{ ok: boolean; message: string }> {
  await removeEntry(c, row.scheduler_name ?? schedulerNameFor(row.id));
  const bridge = row.bridge ?? row.plan_json.before.bridge ?? '';
  const writes = revertWrites(row.plan_json.plan, await c.exec('/interface/bridge/port/print'), await c.exec('/interface/bridge/vlan/print'), bridge);
  for (const w of writes) await c.exec(w.path, w.params);
  const left = revertMismatches(row.plan_json.plan, await readPortState(c, row.port));
  const message = left.length
    ? `Changed back now by ${by}, but not all of it: ${left.join('; ')}.`
    : `Changed back now by ${by}.`;
  return { ok: !left.length, message };
}

export const finishChangeBack = (row: TimedChangeRow, r: { ok: boolean; message: string }) =>
  finish(row, r.ok ? 'done' : 'failed', r.message, CHANGE_BACK_FROM);

export async function reschedule(c: DeviceCollector, row: TimedChangeRow, at: Date): Promise<string | null> {
  const name = row.scheduler_name ?? schedulerNameFor(row.id);
  const [entry] = await c.exec('/system/scheduler/print', {}, [`?name=${name}`]);
  if (!entry) throw new Error('The scheduler entry is no longer on the switch, so there is nothing to move.');
  const clock = (await c.exec('/system/clock/print'))[0] ?? {};
  const start = deviceStartFor(clock, new Date(), at);
  if (!start) throw new Error("Couldn't read the switch's clock.");
  await c.exec('/system/scheduler/set', { '.id': entry['.id'], 'start-date': start.startDate, 'start-time': start.startTime });
  const note = skewNote(start.skewSec);
  await query(`UPDATE timed_changes SET revert_at = $2, message = $3, checked_at = NULL, updated_at = NOW() WHERE id = $1`, [row.id, at, note]);
  return note;
}

export async function cancel(c: DeviceCollector, row: TimedChangeRow, by: string): Promise<void> {
  await removeEntry(c, row.scheduler_name ?? schedulerNameFor(row.id));
  await query(
    `UPDATE timed_changes SET status = 'cancelled', message = $2, finished_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [row.id, `Cancelled by ${by}; the port keeps its current settings.`]);
}

async function alert(row: TimedChangeRow, deviceName: string, message: string): Promise<void> {
  await alertService.dispatch('timed_change_failed', `${deviceName}: ${message}`, {
    deviceId: row.device_id, deviceName, details: `${row.summary}. Under Timed changes.`,
    cooldownKey: `timed_change_failed:${row.id}`,
  }).catch((e) => console.error('[TimedChange] alert failed:', e));
}

/**
 * Why the port isn't back, as far as the switch can say (#700). The entry is
 * gone by then, which it is both after running and after being removed by
 * hand, so the switch's log says which, and the port is compared with what the
 * change left, which shows it was changed again in between.
 */
async function notBackMessage(
  c: DeviceCollector, row: TimedChangeRow, now: PortVlanState, left: string[], name: string,
): Promise<string> {
  const logLines = await c.exec('/log/print').catch(() => null);
  const log = logLines ? revertLogSummary(logLines.map((l) => String(l['message'] ?? '')), name, label(row.id)) : null;
  const again = row.plan_json.after ? changedSince(row.plan_json.plan, row.plan_json.after, now) : [];
  const parts: string[] = [];
  if (log?.ran && log.failed.length) parts.push(`It ran, but the switch logged: ${log.failed.join('; ')}.`);
  else if (log?.ran) parts.push('It ran.');
  else if (log) parts.push("The scheduler entry is gone, but the switch's log has no sign of it running: it may have been removed by hand, or the log has moved on.");
  else parts.push("The scheduler entry is gone; the switch's log couldn't be read to say whether it ran.");
  if (again.length) parts.push(`${row.port} was also changed after this was set: ${again.join('; ')}.`);
  parts.push(`The port isn't back as it was: ${left.join('; ')}.`);
  return parts.join(' ');
}

/** Check one timed change on its switch; see the file comment for the outcomes. */
export async function check(row: TimedChangeRow, now = new Date()): Promise<void> {
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [row.device_id]);
  if (!device) return;
  const due = new Date(row.revert_at).getTime() + CHECK_AFTER_MS <= now.getTime();
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    const name = row.scheduler_name ?? schedulerNameFor(row.id);
    const [entry] = await c.exec('/system/scheduler/print', {}, [`?name=${name}`]);
    if (!due) {
      if (entry) { await query(`UPDATE timed_changes SET checked_at = NOW() WHERE id = $1`, [row.id]); return; }
      await removeEntry(c, name).catch(() => {});
      const msg = 'The scheduler entry is gone from the switch (removed by hand, or the configuration was reset), so it will not change back.';
      await finish(row, 'removed', msg);
      await alert(row, device.name, msg);
      return;
    }
    if (entry && Number(entry['run-count'] ?? 0) === 0) {
      if (now.getTime() - new Date(row.revert_at).getTime() < MISSED_AFTER_MS) {
        await query(`UPDATE timed_changes SET checked_at = NOW() WHERE id = $1`, [row.id]);
        return;
      }
      // Gone, so it can't fire later if the switch's clock is set back.
      await removeEntry(c, name).catch(() => {});
      const msg = "The switch didn't run it: it was probably off or restarting at that time. Use Change back now.";
      await finish(row, 'missed', msg);
      await alert(row, device.name, msg);
      return;
    }
    const now2 = await readPortState(c, row.port);
    const left = revertMismatches(row.plan_json.plan, now2);
    if (!left.length) { await finish(row, 'done', null); return; }
    const msg = await notBackMessage(c, row, now2, left, name);
    await finish(row, 'failed', msg);
    await alert(row, device.name, msg);
  } catch (err) {
    await query(`UPDATE timed_changes SET checked_at = NOW(), message = $2 WHERE id = $1 AND status = 'scheduled'`,
      [row.id, `Couldn't check the switch: ${(err as Error).message}. Trying again in a few minutes.`]);
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
  }
}

class TimedChangeService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, 60_000);
    void this.tick();
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = await query<TimedChangeRow>(
        `SELECT * FROM timed_changes WHERE status = 'scheduled' AND (
           (revert_at <= $1::timestamptz - $2 * INTERVAL '1 millisecond'
             AND (checked_at IS NULL OR checked_at <= $1::timestamptz - $3 * INTERVAL '1 millisecond'))
           OR (revert_at > $1::timestamptz
             AND (checked_at IS NULL OR checked_at <= $1::timestamptz - $4 * INTERVAL '1 millisecond')))
         ORDER BY revert_at LIMIT 20`, [now, CHECK_AFTER_MS, RETRY_MS, WATCH_MS]);
      for (const r of rows) await check(r, now).catch((e) => console.error(`[TimedChange] #${r.id}:`, e));
    } catch (e) {
      console.error('[TimedChange] tick failed:', e);
    } finally {
      this.ticking = false;
    }
  }
}

export const timedChangeService = new TimedChangeService();
