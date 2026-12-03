/** Checks on a new device password before anything is sent (changing the manager's device login). */

/** Longest password accepted; RouterOS has no documented limit, this is plenty. */
export const MAX_DEVICE_PASSWORD = 128;

/** Why `next` can't be used, or null. */
export function devicePasswordProblem(next: string, current?: string): string | null {
  if (!next) return 'Type the new password.';
  if (next.length > MAX_DEVICE_PASSWORD) return `The new password is longer than ${MAX_DEVICE_PASSWORD} characters.`;
  // Control characters can't be typed back in Winbox or the console.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(next)) return 'The new password has a control character in it.';
  if (/^\s|\s$/.test(next)) return 'The new password starts or ends with a space.';
  if (current !== undefined && next === current) return 'The new password is the same as the current one.';
  return null;
}
