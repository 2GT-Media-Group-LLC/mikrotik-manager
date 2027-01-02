// Warns before the disk MikroMan is on fills up (#771).

import { alertService } from './AlertService';
import { diskSpace, recordingPaused } from './diskSpace';

const GB = 1024 ** 3;

/** Alert when the disk is as full as the rule says, and say so when recording has paused for it. */
export async function checkDiskSpace(): Promise<void> {
  const disk = await diskSpace();
  if (!disk) return;
  const paused = await recordingPaused();
  const limit = (await alertService.getRule('disk_space_low'))?.threshold ?? 90;
  if (!paused && disk.usedPercent < limit) return;
  await alertService.dispatch('disk_space_low',
    `The disk MikroMan is on is ${disk.usedPercent}% full, with ${(disk.free / GB).toFixed(1)} GB free.`
    + (paused ? ' Sessions and traffic destinations are not being recorded until there is more room.' : '')
    + ' See Settings → Data Retention for what takes the space.',
    // Its own cooldown, so the pause is announced even when the first warning was today.
    { cooldownKey: paused ? 'disk_space_low:paused' : 'disk_space_low' });
}
