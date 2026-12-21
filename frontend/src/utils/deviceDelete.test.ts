import { describe, it, expect } from 'vitest';
import { deviceDeleteError } from './deviceDelete';

/** What the Devices page says when a delete is refused. */
describe('deviceDeleteError', () => {
  const refused = (data: unknown) => ({ response: { status: 409, data } });

  it("gives a remote site's refusal in the server's words, pointing to the site's removal (#567)", () => {
    const error = 'This device is the remote site Shop. Remove the site instead (Devices → Remote sites), which also removes its peer on core.';
    expect(deviceDeleteError(refused({ error, code: 'remote_site_device', remote_site_id: 7 }))).toBe(error);
    const hub = '2 remote sites connect through this device. Remove them first (Devices → Remote sites), so their peers come off it.';
    expect(deviceDeleteError(refused({ error: hub, code: 'remote_site_hub' }))).toBe(hub);
  });

  it('falls back to the network error, then to a plain message', () => {
    expect(deviceDeleteError(new Error('Network Error'))).toBe('Network Error');
    expect(deviceDeleteError({ response: { status: 500, data: {} } })).toBe('Couldn’t delete the device');
  });
});
