import { describe, expect, it } from 'vitest';
import { CHANGE_TIMEOUT_MS, NO_TIMEOUT_GIVEN, READ_TIMEOUT_MS, requestTimeout } from './requestTimeout';

const none = { timeout: NO_TIMEOUT_GIVEN };

describe('requestTimeout', () => {
  it('waits for a change as long as Change Guard can take', () => {
    for (const method of ['post', 'PUT', 'patch', 'delete']) {
      expect(requestTimeout({ ...none, method, url: '/devices/8/firewall/*1' })).toBe(CHANGE_TIMEOUT_MS);
    }
  });
  it('keeps reads and signing in short', () => {
    expect(requestTimeout({ ...none, method: 'get', url: '/devices' })).toBe(READ_TIMEOUT_MS);
    expect(requestTimeout({ ...none, url: '/devices' })).toBe(READ_TIMEOUT_MS);
    expect(requestTimeout({ ...none, method: 'post', url: '/auth/login' })).toBe(READ_TIMEOUT_MS);
  });
  it("leaves a call's own timeout alone, including none at all", () => {
    expect(requestTimeout({ method: 'post', url: '/devices/8/check-api', timeout: 30_000 })).toBe(30_000);
    expect(requestTimeout({ method: 'post', url: '/devices/8/x', timeout: 0 })).toBe(0);
  });
});
