/** The API client's default, for requests that don't name a timeout. 0 already means "wait for ever". */
export const NO_TIMEOUT_GIVEN = -1;
export const READ_TIMEOUT_MS = 30_000;
/**
 * Any change may run under Change Guard, which backs up, arms, applies, checks
 * and disarms before it answers. On a slow device that takes more than 30
 * seconds, and giving up then showed an error for a change that went through
 * (#85). Below the 300 seconds nginx allows.
 */
export const CHANGE_TIMEOUT_MS = 240_000;

/** How long to wait for a request: what the call asks for, or by whether it changes something. */
export function requestTimeout(config: { method?: string; url?: string; timeout?: number }): number {
  if (config.timeout !== undefined && config.timeout !== NO_TIMEOUT_GIVEN) return config.timeout;
  const read = (config.method ?? 'get').toLowerCase() === 'get';
  // Signing in never waits for a device.
  return read || config.url?.startsWith('/auth/') ? READ_TIMEOUT_MS : CHANGE_TIMEOUT_MS;
}
