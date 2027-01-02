/** What a device's change of RouterOS version was, and when it was last upgraded (#755). */
import { compareRosVersions } from './rosVersion';

/** A device as it was stored, and as it has just been read. */
export interface RosReading { version: string | null | undefined; serial: string | null | undefined }

/**
 * Whether the version went up or down since the last reading; null when
 * there's nothing to record: the first reading of a device, the same version,
 * one that can't be read, or another router at the same address (its serial
 * number changed), which wasn't upgraded at all.
 */
export function rosChange(was: RosReading, now: RosReading): 'upgrade' | 'downgrade' | null {
  if (was.serial && now.serial && was.serial !== now.serial) return null;
  const order = compareRosVersions(now.version, was.version);
  return order > 0 ? 'upgrade' : order < 0 ? 'downgrade' : null;
}

/** The last change as the Firmware page shows it. */
export interface LastRosChange {
  change: 'upgrade' | 'downgrade';
  from_version: string | null;
  to_version: string | null;
  at: string;
  /** 'rollout', 'device' (its own page), or 'outside': not by MikroMan, and `at` is when a poll saw it. */
  source: 'rollout' | 'device' | 'outside';
  /** Who started it; null when it wasn't MikroMan, or the account isn't there any more. */
  by: string | null;
  rollout_id: number | null;
}

/**
 * The later of what a poll saw and the device's last finished rollout. A poll
 * often sees a rollout's upgrade before the rollout has verified it, so the
 * two can be the same one; then the rollout's, finished after, is used.
 */
export function laterChange(seen: LastRosChange | undefined, rollout: LastRosChange | undefined): LastRosChange | null {
  if (!seen || !rollout) return seen ?? rollout ?? null;
  return new Date(seen.at).getTime() > new Date(rollout.at).getTime() ? seen : rollout;
}
