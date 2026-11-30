import {
  AD_TOKEN_PREFIX,
  DEFAULT_TTL_MINUTES,
  MAX_INGEST_BATCH,
  generateCollectorToken,
  hashCollectorToken,
  isIgnoredAccount,
  normalizeClientIp,
  normalizeHostname,
  parseAdSourceInput,
  parseIdentityPrincipal,
  parseIngestPayload,
  verifyCollectorToken,
} from '../parser';

describe('adIdentity parser', () => {
  describe('collector token helpers', () => {
    it('generates prefixed tokens verified in constant time', () => {
      const { token, hash, prefix } = generateCollectorToken();
      expect(token.startsWith(AD_TOKEN_PREFIX)).toBe(true);
      expect(hash).toHaveLength(64);
      expect(prefix).toBe(token.slice(0, 14));
      expect(hashCollectorToken(token)).toBe(hash);
      expect(verifyCollectorToken(token, hash)).toBe(true);
      expect(verifyCollectorToken(`${token}x`, hash)).toBe(false);
      expect(verifyCollectorToken('not_prefixed', hash)).toBe(false);
      expect(verifyCollectorToken(token, 'badhash')).toBe(false);
    });
  });

  describe('normalizeClientIp', () => {
    it('accepts valid IPv4, IPv6, and IPv4-mapped IPv6 client addresses', () => {
      expect(normalizeClientIp('10.20.30.40')).toBe('10.20.30.40');
      expect(normalizeClientIp('  ::ffff:192.168.10.25  ')).toBe('192.168.10.25');
      expect(normalizeClientIp('[2001:db8::42]')).toBe('2001:db8::42');
    });

    it('rejects loopback, link-local, multicast, unspecified, and invalid strings', () => {
      for (const bad of ['127.0.0.1', '::1', '0.0.0.0', '::', '169.254.1.5', 'fe80::1%eth0', '224.0.0.1', 'ff02::1', '-', '', 'not-an-ip']) {
        expect(normalizeClientIp(bad)).toBeNull();
      }
    });
  });

  describe('parseIdentityPrincipal and isIgnoredAccount', () => {
    it('parses DOMAIN\\user, user@domain, and bare usernames with fallback domain', () => {
      expect(parseIdentityPrincipal('CORP\\jdoe', '', '')).toEqual({ username: 'jdoe', domain: 'CORP' });
      expect(parseIdentityPrincipal('jdoe@corp.example.local', '', '')).toEqual({ username: 'jdoe', domain: 'corp.example.local' });
      expect(parseIdentityPrincipal('jdoe', '', 'CORP')).toEqual({ username: 'jdoe', domain: 'CORP' });
      expect(parseIdentityPrincipal('jdoe', 'BRANCH', 'CORP')).toEqual({ username: 'jdoe', domain: 'BRANCH' });
      expect(parseIdentityPrincipal('', '', 'CORP')).toBeNull();
    });

    it('filters machine accounts and built-in Windows service accounts', () => {
      for (const ignored of ['WS-01$', 'DC01$', 'SYSTEM', 'LOCAL SERVICE', 'NETWORK SERVICE', 'ANONYMOUS LOGON', 'DWM-1', 'UMFD-0', 'krbtgt', '-']) {
        expect(isIgnoredAccount(ignored)).toBe(true);
      }
      for (const realUser of ['jdoe', 'alice.smith', 'admin_net', 'svc-backup']) {
        expect(isIgnoredAccount(realUser)).toBe(false);
      }
    });
  });

  describe('normalizeHostname', () => {
    it('strips backslashes and trailing dots and rejects placeholders or raw IPs', () => {
      expect(normalizeHostname('\\\\WS-FINANCE-04.')).toBe('WS-FINANCE-04');
      expect(normalizeHostname('laptop-01.corp.local.')).toBe('laptop-01.corp.local');
      expect(normalizeHostname('-')).toBeNull();
      expect(normalizeHostname('localhost')).toBeNull();
      expect(normalizeHostname('10.0.0.5')).toBeNull();
      expect(normalizeHostname('bad host name!')).toBeNull();
    });
  });

  describe('parseIngestPayload', () => {
    const fixedNow = new Date('2026-01-15T10:00:00.000Z');

    it('normalizes mixed batches of valid, ignored, and malformed events', () => {
      const res = parseIngestPayload(
        {
          events: [
            {
              ip: '::ffff:10.0.10.42',
              username: 'CORP\\jdoe',
              display_name: 'Jane Doe',
              hostname: '\\\\WS-FINANCE-04',
              action: 'logon',
              timestamp: '2026-01-15T09:55:00Z',
            },
            { ip: '10.0.10.42', username: 'WS-FINANCE-04$', action: 'logon' }, // ignored machine account
            { ip: '127.0.0.1', username: 'jdoe', action: 'logon' }, // ignored loopback
            { ip: '10.0.10.42', username: 'SYSTEM', action: 'logon' }, // ignored system account
            { ip: 'not-an-ip', username: 'jdoe', action: 'logon' }, // rejected invalid IP
            { ip: '10.0.10.43', action: 'logon' }, // rejected missing username
            { ip: '10.0.10.44', action: 'logoff' }, // accepted IP-only logoff
          ],
        },
        'FALLBACK',
        DEFAULT_TTL_MINUTES,
        fixedNow,
      );

      expect('error' in res).toBe(false);
      if ('error' in res) return;
      expect(res.accepted).toHaveLength(2);
      expect(res.ignored).toBe(3);
      expect(res.rejected).toBe(2);
      expect(res.errors).toHaveLength(2);

      expect(res.accepted[0]).toMatchObject({
        ip_address: '10.0.10.42',
        username: 'jdoe',
        domain: 'CORP',
        display_name: 'Jane Doe',
        hostname: 'WS-FINANCE-04',
        action: 'logon',
      });
      expect(res.accepted[0].expires_at.toISOString()).toBe('2026-01-15T18:00:00.000Z');
      expect(res.accepted[1]).toMatchObject({
        ip_address: '10.0.10.44',
        username: '',
        action: 'logoff',
      });
    });

    it('accepts a single-event JSON object without an events wrapper', () => {
      const res = parseIngestPayload(
        { ip: '10.0.10.99', username: 'asmith', hostname: 'LAPTOP-09' },
        'CORP',
        60,
        fixedNow,
      );
      expect('error' in res).toBe(false);
      if ('error' in res) return;
      expect(res.accepted).toHaveLength(1);
      expect(res.accepted[0].domain).toBe('CORP');
      expect(res.accepted[0].expires_at.toISOString()).toBe('2026-01-15T11:00:00.000Z');
    });

    it('rejects batches exceeding MAX_INGEST_BATCH', () => {
      const events = Array.from({ length: MAX_INGEST_BATCH + 1 }, () => ({ ip: '10.0.0.1', username: 'u' }));
      const res = parseIngestPayload({ events }, '', 480, fixedNow);
      expect('error' in res).toBe(true);
    });
  });

  describe('parseAdSourceInput', () => {
    it('validates fields and defaults cleanly', () => {
      const ok = parseAdSourceInput({ name: 'HQ DC01', site_id: 2, domain: 'corp.example.local' });
      expect(ok).toEqual({
        value: {
          name: 'HQ DC01',
          site_id: 2,
          domain: 'corp.example.local',
          session_ttl_minutes: DEFAULT_TTL_MINUTES,
          enabled: true,
        },
      });

      expect(parseAdSourceInput({ name: '', site_id: 1 })).toHaveProperty('field', 'name');
      expect(parseAdSourceInput({ name: 'DC', site_id: 0 })).toHaveProperty('field', 'site_id');
      expect(parseAdSourceInput({ name: 'DC', site_id: 1, domain: 'bad domain!' })).toHaveProperty('field', 'domain');
      expect(parseAdSourceInput({ name: 'DC', site_id: 1, session_ttl_minutes: 2 })).toHaveProperty('field', 'session_ttl_minutes');
    });
  });
});
