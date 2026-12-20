import { apiErrorMessage } from './apiError';

/**
 * What the Devices page says when deleting a device fails: the server's own
 * reason, such as a remote site's router or hub (#567) being refused with a
 * pointer to removing the site instead.
 */
export function deviceDeleteError(err: unknown): string {
  return apiErrorMessage(err, 'Couldn’t delete the device');
}
