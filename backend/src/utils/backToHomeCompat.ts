/**
 * Whether a device can run MikroTik's own Back To Home VPN at all — checked
 * before the panel ever asks the router to turn it on, since what RouterOS
 * itself does when asked on unsupported hardware isn't something we've been
 * able to confirm (refuse cleanly, or silently accept and do nothing — both
 * are reported for other RouterOS features on old boards).
 */
import { compareRosVersions } from './rosVersion';

const BACK_TO_HOME_ARCHITECTURES = new Set(['arm', 'arm64', 'tile']);
export const BACK_TO_HOME_MIN_ROS = '7.12';

/**
 * Why this device can't run Back To Home, or null when nothing rules it out.
 * Deliberately distinct wording for the two reasons: a wrong architecture is
 * a hardware limit no update on this device can fix; an old RouterOS version
 * is one firmware update away from working.
 */
export function backToHomeIncompatibility(
  model: string | null | undefined, architecture: string | null | undefined, rosVersion: string | null | undefined,
): string | null {
  const arch = (architecture || '').trim().toLowerCase();
  if (arch && !BACK_TO_HOME_ARCHITECTURES.has(arch)) {
    const board = model ? `This ${model}` : 'This device';
    return `${board} has a ${architecture} processor. Back To Home only runs on ARM, ARM64 or TILE boards — no firmware update adds it here; it would need different hardware.`;
  }
  if (rosVersion && compareRosVersions(rosVersion, BACK_TO_HOME_MIN_ROS) < 0) {
    return `This device is on RouterOS ${rosVersion}. Back To Home needs ${BACK_TO_HOME_MIN_ROS} or later — upgrading RouterOS on this device would fix it.`;
  }
  return null;
}
