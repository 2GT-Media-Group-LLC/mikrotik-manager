import { parseLoginFailure, bannable, entryCovers, loginBanSettings, loginBanProblem, banComment, firewallPathFor, LOGIN_BAN_DEFAULTS } from '../loginBans';

describe('parseLoginFailure (#405)', () => {
  it('reads RouterOS failed-login lines', () => {
    expect(parseLoginFailure('login failure for user admin from 203.0.113.9 via ssh'))
      .toEqual({ user: 'admin', address: '203.0.113.9', via: 'ssh' });
    expect(parseLoginFailure('login failure for user support desk from 198.51.100.4 via winbox'))
      .toEqual({ user: 'support desk', address: '198.51.100.4', via: 'winbox' });
    expect(parseLoginFailure('login failure for user x from 198.51.100.4 via WebFig')?.via).toBe('webfig');
  });
  it('reads IPv6 too, in one spelling', () => {
    expect(parseLoginFailure('login failure for user admin from 2001:DB8::1 via ssh'))
      .toEqual({ user: 'admin', address: '2001:db8::1', via: 'ssh' });
    expect(firewallPathFor('2001:db8::1')).toBe('/ipv6/firewall');
    expect(firewallPathFor('203.0.113.9')).toBe('/ip/firewall');
  });
  it('ignores other lines and addresses that are not', () => {
    expect(parseLoginFailure('user admin logged in from 203.0.113.9 via ssh')).toBeNull();
    expect(parseLoginFailure('login failure for user admin from 999.1.1.1 via ssh')).toBeNull();
    expect(parseLoginFailure('login failure for user admin from 2001:db8::zz via ssh')).toBeNull();
  });
});

describe('bannable', () => {
  const s = loginBanSettings({ enabled: true });
  it('public addresses, not the manager, not private unless asked', () => {
    expect(bannable('203.0.113.9', s, new Set())).toBe(true);
    expect(bannable('203.0.113.9', s, new Set(['203.0.113.9']))).toBe(false);
    expect(bannable('192.168.1.20', s, new Set())).toBe(false);
    expect(bannable('100.64.1.1', s, new Set())).toBe(false);
    expect(bannable('192.168.1.20', { ...s, includePrivate: true }, new Set())).toBe(true);
    expect(bannable('127.0.0.1', { ...s, includePrivate: true }, new Set())).toBe(false);
  });
  it('IPv6: global yes; ULA and link-local only when asked; loopback never', () => {
    expect(bannable('2001:db8:1::9', s, new Set())).toBe(true);
    expect(bannable('2001:db8:1::9', s, new Set(['2001:db8:1::9']))).toBe(false);
    expect(bannable('fd00:1::5', s, new Set())).toBe(false);
    expect(bannable('fe80::1', s, new Set())).toBe(false);
    expect(bannable('fd00:1::5', { ...s, includePrivate: true }, new Set())).toBe(true);
    expect(bannable('::1', { ...s, includePrivate: true }, new Set())).toBe(false);
    expect(bannable('::', { ...s, includePrivate: true }, new Set())).toBe(false);
  });
});

describe('entryCovers', () => {
  it('address, CIDR and range entries', () => {
    expect(entryCovers('203.0.113.9', '203.0.113.9')).toBe(true);
    expect(entryCovers('203.0.113.0/24', '203.0.113.9')).toBe(true);
    expect(entryCovers('203.0.112.0/24', '203.0.113.9')).toBe(false);
    expect(entryCovers('0.0.0.0/0', '203.0.113.9')).toBe(true);
    expect(entryCovers('203.0.113.1-203.0.113.10', '203.0.113.9')).toBe(true);
    expect(entryCovers('203.0.113.10-203.0.113.20', '203.0.113.9')).toBe(false);
    expect(entryCovers('example.com', '203.0.113.9')).toBe(false);
  });
  it('IPv6 address, prefix and range entries', () => {
    expect(entryCovers('2001:db8::9', '2001:db8::9')).toBe(true);
    expect(entryCovers('2001:db8::9/128', '2001:db8::9')).toBe(true);
    expect(entryCovers('2001:db8::/32', '2001:db8:ffff::1')).toBe(true);
    expect(entryCovers('2001:db9::/32', '2001:db8::1')).toBe(false);
    expect(entryCovers('::/0', '2001:db8::1')).toBe(true);
    expect(entryCovers('2001:db8::1-2001:db8::10', '2001:db8::9')).toBe(true);
    // An IPv4 entry never covers an IPv6 address, and the other way round.
    expect(entryCovers('0.0.0.0/0', '2001:db8::1')).toBe(false);
    expect(entryCovers('::/0', '203.0.113.9')).toBe(false);
  });
});

describe('settings', () => {
  it('defaults: off, 5 within 10 minutes, a day, on the device, public only', () => {
    expect(loginBanSettings(undefined)).toEqual(LOGIN_BAN_DEFAULTS);
    expect(LOGIN_BAN_DEFAULTS).toMatchObject({ enabled: false, failures: 5, windowMin: 10, ban: '1d', scope: 'device', includePrivate: false });
  });
  it('keeps what is valid, replaces what is not', () => {
    expect(loginBanSettings({ enabled: true, failures: 3, windowMin: 30, ban: '1w', scope: 'site' }))
      .toMatchObject({ enabled: true, failures: 3, windowMin: 30, ban: '1w', scope: 'site' });
    expect(loginBanSettings({ failures: 1, windowMin: 0, ban: 'forever', scope: 'planet' }))
      .toMatchObject({ failures: 5, windowMin: 10, ban: '1d', scope: 'device' });
  });
  it('refuses bad input with a reason', () => {
    expect(loginBanProblem({ enabled: true, failures: 5 })).toBeNull();
    expect(loginBanProblem('x')).toMatch(/object/);
    expect(loginBanProblem({ failures: 1 })).toMatch(/2 to 100/);
    expect(loginBanProblem({ ban: 'forever' })).toMatch(/1h, 1d, 1w/);
    expect(loginBanProblem({ scope: 'planet' })).toMatch(/device, site or fleet/);
    expect(loginBanProblem({ enabled: 'yes' })).toMatch(/true or false/);
  });
  it('the comment names the count, service and user', () => {
    expect(banComment(6, { user: 'admin', address: '203.0.113.9', via: 'ssh' })).toBe('mtm login-ban: 6 failed logins (ssh, user admin)');
  });
});
