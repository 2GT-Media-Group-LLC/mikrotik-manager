/**
 * Whether a scheduled config snapshot needs to export (#461).
 *
 * The export logs in over SSH, which shows up hourly in the device's log even
 * with the API sessions kept open. RouterOS logs every configuration change
 * ("... changed by admin", "... added by api:..."), and MikroTik Manager
 * already reads the log, so an export is only needed after such a line, or
 * when the log can't tell: never exported yet, the log not read since the last
 * export, or a day gone by (changes a reboot or a full log buffer hid).
 */

/** At least one export a day, whatever the log says. */
export const SNAPSHOT_MAX_AGE_MS = 24 * 3_600_000;

/**
 * A stored log line that is a configuration change, as SQL on the events
 * table. RouterOS 6 and 7 both write "<what> added|changed|removed|moved by
 * <who>" under the system topic.
 */
export const CONFIG_CHANGE_LINE_SQL =
  `topic ILIKE '%system%' AND message ~ ' (added|changed|removed|moved) by '`;

const CONFIG_CHANGE_LINE = / (added|changed|removed|moved) by /;

/** The same test in code, for one line. */
export function isConfigChangeLine(topic: string | null | undefined, message: string | null | undefined): boolean {
  return /system/i.test(topic ?? '') && CONFIG_CHANGE_LINE.test(message ?? '');
}

export interface SnapshotGateInput {
  /** The setting: only after a logged change. Off exports every interval. */
  onChange: boolean;
  /** When the last export ran (a new snapshot or an unchanged check). */
  lastExportAt: Date | null;
  /** When the device's log was last read. */
  logsReadAt: Date | null;
  /** The newest stored log line when the last export began; null before the first. */
  logMark: number | null;
  /** A configuration change line stored after that mark. */
  changeLogged: boolean;
  now: Date;
}

export type SnapshotReason = 'setting-off' | 'first' | 'daily' | 'log-unread' | 'change-logged' | 'no-change';

export function snapshotDue(i: SnapshotGateInput): { due: boolean; reason: SnapshotReason } {
  if (!i.onChange) return { due: true, reason: 'setting-off' };
  if (!i.lastExportAt || i.logMark === null) return { due: true, reason: 'first' };
  if (i.now.getTime() - i.lastExportAt.getTime() >= SNAPSHOT_MAX_AGE_MS) return { due: true, reason: 'daily' };
  if (!i.logsReadAt || i.logsReadAt.getTime() <= i.lastExportAt.getTime()) return { due: true, reason: 'log-unread' };
  if (i.changeLogged) return { due: true, reason: 'change-logged' };
  return { due: false, reason: 'no-change' };
}
