/**
 * End-to-end HTTP integration tests for Active Directory client-identity
 * sources, bearer-token push ingestion, token rotation, logoff protection,
 * site isolation, and enrichment of `/api/clients` and `/api/search`.
 */
let currentUser: Record<string, unknown> = { userId: 1, username: 'admin', role: 'admin' };

jest.mock('../../middleware/auth', () => {
  const actual = jest.requireActual('../../middleware/auth');
  return {
    ...actual,
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = JSON.parse(JSON.stringify(currentUser));
      next();
    },
  };
});

jest.mock('../../config/redis', () => {
  const stub = (): unknown => new Proxy({}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === 'status' ? 'ready'
      : () => Promise.resolve(prop === 'eval' ? [1, 60000] : null)),
  });
  return { redis: stub(), limiterRedis: () => stub(), createRedisConnection: () => stub() };
});

jest.mock('../../config/influxdb', () => ({ getQueryApi: jest.fn(), bucket: 'test' }));
jest.mock('../../services/PollerService', () => ({ PollerService: class {} }));
jest.mock('../../services/mikrotik/DeviceCollector', () => ({ DeviceCollector: class {} }));
jest.mock('../../config/database');

import request from 'supertest';
import express from 'express';
import adIdentitiesRoutes from '../adIdentities';
import clientsRoutes from '../clients';
import searchRoutes from '../search';
import { query, queryOne } from '../../config/database';

interface SourceRec {
  id: number;
  name: string;
  site_id: number;
  domain: string;
  token_hash: string;
  token_prefix: string;
  session_ttl_minutes: number;
  enabled: boolean;
  last_ingest_at: string | null;
  last_error: string | null;
  events_counted: number;
  created_at: string;
}

interface IdentityRec {
  site_id: number;
  ip_address: string;
  source_id: number;
  username: string;
  domain: string;
  display_name: string | null;
  hostname: string | null;
  event_type: string;
  active: boolean;
  logged_in_at: string;
  last_seen_at: string;
  expires_at: string;
}

interface ClientRec {
  id: number;
  device_id: number;
  site_id: number;
  device_name: string;
  mac_address: string;
  hostname: string | null;
  custom_name: string | null;
  vendor: string | null;
  ip_address: string;
  client_type: 'wired' | 'wireless';
  active: boolean;
  last_seen: string;
}

describe('Active Directory Client Identity flow (end-to-end HTTP)', () => {
  const sites = new Map<number, string>([[1, 'HQ'], [2, 'Branch']]);
  const sources = new Map<number, SourceRec>();
  const identities = new Map<string, IdentityRec>();
  let nextSourceId = 1;

  const discoveredClients: ClientRec[] = [
    {
      id: 101,
      device_id: 10,
      site_id: 1,
      device_name: 'HQ-SW01',
      mac_address: 'aa:bb:cc:11:22:33',
      hostname: null,
      custom_name: null,
      vendor: 'Dell Inc.',
      ip_address: '10.10.0.42',
      client_type: 'wired',
      active: true,
      last_seen: new Date().toISOString(),
    },
    {
      id: 102,
      device_id: 20,
      site_id: 2,
      device_name: 'BR-SW01',
      mac_address: 'aa:bb:cc:99:88:77',
      hostname: 'BR-PC01',
      custom_name: null,
      vendor: 'Lenovo',
      ip_address: '10.10.0.42', // Same private IP in a different site!
      client_type: 'wired',
      active: true,
      last_seen: new Date().toISOString(),
    },
  ];

  const app = express();
  app.use(express.json());
  app.use('/api/ad-identities', adIdentitiesRoutes);
  app.use('/api/clients', clientsRoutes);
  app.use('/api/search', searchRoutes);

  const keyFor = (siteId: number, ip: string) => `${siteId}:${ip}`;

  function activeIdentity(siteId: number, ip: string): IdentityRec | undefined {
    const rec = identities.get(keyFor(siteId, ip));
    if (!rec || !rec.active) return undefined;
    if (Date.parse(rec.expires_at) <= Date.now()) return undefined;
    return rec;
  }

  function installStatefulMockDb(): void {
    const handleSql = async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
      const s = sql.replace(/\s+/g, ' ').trim();

      // sites existence check
      if (/^SELECT 1 FROM sites WHERE id = \$1$/i.test(s)) {
        return sites.has(Number(params[0])) ? [{ '?column?': 1 }] : [];
      }

      // INSERT ad_identity_sources
      if (/^INSERT INTO ad_identity_sources/i.test(s)) {
        const id = nextSourceId++;
        sources.set(id, {
          id,
          name: String(params[0]),
          site_id: Number(params[1]),
          domain: String(params[2]),
          token_hash: String(params[3]),
          token_prefix: String(params[4]),
          session_ttl_minutes: Number(params[5]),
          enabled: Boolean(params[6]),
          last_ingest_at: null,
          last_error: null,
          events_counted: 0,
          created_at: new Date().toISOString(),
        });
        return [{ id }];
      }

      // SELECT source by token_hash
      if (/^SELECT \* FROM ad_identity_sources WHERE token_hash = \$1/i.test(s)) {
        const hash = String(params[0]);
        const found = [...sources.values()].find((src) => src.token_hash === hash);
        return found ? [found] : [];
      }

      // SELECT source by id
      if (/^SELECT (\*|id) FROM ad_identity_sources WHERE id = \$1$/i.test(s)) {
        const found = sources.get(Number(params[0]));
        return found ? [found] : [];
      }

      // List sources with active session counts
      if (/FROM ad_identity_sources s LEFT JOIN sites st/i.test(s)) {
        return [...sources.values()].map((src) => {
          const activeCount = [...identities.values()].filter(
            (i) => i.source_id === src.id && i.active && Date.parse(i.expires_at) > Date.now(),
          ).length;
          return {
            id: src.id,
            name: src.name,
            site_id: src.site_id,
            site_name: sites.get(src.site_id) ?? null,
            domain: src.domain,
            token_prefix: src.token_prefix,
            session_ttl_minutes: src.session_ttl_minutes,
            enabled: src.enabled,
            last_ingest_at: src.last_ingest_at,
            last_error: src.last_error,
            events_counted: String(src.events_counted),
            created_at: src.created_at,
            active_sessions: activeCount,
          };
        });
      }

      // UPDATE source token rotation
      if (/^UPDATE ad_identity_sources SET token_hash = \$2, token_prefix = \$3 WHERE id = \$1$/i.test(s)) {
        const src = sources.get(Number(params[0]));
        if (src) {
          src.token_hash = String(params[1]);
          src.token_prefix = String(params[2]);
        }
        return [];
      }

      // UPDATE source fields
      if (/^UPDATE ad_identity_sources SET name = \$2/i.test(s)) {
        const src = sources.get(Number(params[0]));
        if (src) {
          src.name = String(params[1]);
          src.site_id = Number(params[2]);
          src.domain = String(params[3]);
          src.session_ttl_minutes = Number(params[4]);
          src.enabled = Boolean(params[5]);
        }
        return [];
      }

      // UPDATE source ingest stats
      if (/^UPDATE ad_identity_sources SET last_ingest_at = NOW\(\)/i.test(s)) {
        const src = sources.get(Number(params[0]));
        if (src) {
          src.last_ingest_at = new Date().toISOString();
          src.last_error = null;
          src.events_counted += Number(params[1]);
        }
        return [];
      }

      // DELETE source
      if (/^DELETE FROM ad_identity_sources WHERE id = \$1/i.test(s)) {
        const id = Number(params[0]);
        if (!sources.has(id)) return [];
        sources.delete(id);
        for (const [k, v] of identities) {
          if (v.source_id === id) identities.delete(k);
        }
        return [{ id }];
      }

      // INSERT / UPSERT ad_client_identities
      if (/^INSERT INTO ad_client_identities/i.test(s)) {
        const [siteId, ip, sourceId, username, domain, displayName, hostname, eventType, occurredAt, expiresAt] = params;
        const k = keyFor(Number(siteId), String(ip));
        const prev = identities.get(k);
        const sameActiveUser = Boolean(
          prev && prev.active && prev.username.toLowerCase() === String(username).toLowerCase() && Date.parse(prev.expires_at) > Date.now(),
        );
        identities.set(k, {
          site_id: Number(siteId),
          ip_address: String(ip),
          source_id: Number(sourceId),
          username: String(username),
          domain: String(domain) || (sameActiveUser ? prev!.domain : ''),
          display_name: (displayName as string | null) ?? (sameActiveUser ? prev!.display_name : null),
          hostname: (hostname as string | null) ?? (sameActiveUser ? prev!.hostname : null),
          event_type: String(eventType),
          active: true,
          logged_in_at: sameActiveUser ? prev!.logged_in_at : String(occurredAt),
          last_seen_at: String(occurredAt),
          expires_at: String(expiresAt),
        });
        return [];
      }

      // UPDATE ad_client_identities (logoff)
      if (/^UPDATE ad_client_identities SET active = FALSE/i.test(s)) {
        const k = keyFor(Number(params[0]), String(params[1]));
        const rec = identities.get(k);
        const targetUser = params[3] ? String(params[3]).toLowerCase() : null;
        if (rec && (!targetUser || rec.username.toLowerCase() === targetUser)) {
          rec.active = false;
          rec.event_type = 'logoff';
          rec.last_seen_at = String(params[2]);
          rec.expires_at = String(params[2]);
        }
        return [];
      }

      // COUNT active sessions for source
      if (/SELECT COUNT\(\*\)::int AS n FROM ad_client_identities/i.test(s)) {
        const sourceId = Number(params[0]);
        const n = [...identities.values()].filter(
          (i) => i.source_id === sourceId && i.active && Date.parse(i.expires_at) > Date.now(),
        ).length;
        return [{ n }];
      }

      // GET /api/ad-identities/sessions
      if (/FROM ad_client_identities i LEFT JOIN sites st/i.test(s)) {
        return [...identities.values()]
          .filter((i) => i.active && Date.parse(i.expires_at) > Date.now())
          .map((i) => ({
            ...i,
            site_name: sites.get(i.site_id) ?? null,
            source_name: sources.get(i.source_id)?.name ?? null,
          }));
      }

      // DELETE session
      if (/^DELETE FROM ad_client_identities WHERE site_id = \$1 AND ip_address = \$2/i.test(s)) {
        const k = keyFor(Number(params[0]), String(params[1]));
        if (!identities.has(k)) return [];
        identities.delete(k);
        return [{ ip_address: String(params[1]) }];
      }

      // GET /api/clients list + count + detail
      if (/LEFT JOIN ad_client_identities ad/i.test(s) && /FROM \( SELECT DISTINCT ON \(c\.mac_address\)/i.test(s)) {
        const searchTerm = typeof params[0] === 'string' && params[0].startsWith('%')
          ? params[0].slice(1, -1).toLowerCase()
          : null;
        return discoveredClients
          .map((c) => {
            const ad = activeIdentity(c.site_id, c.ip_address);
            return {
              ...c,
              device_site_id: c.site_id,
              mac_active: c.active,
              mac_last_seen: c.last_seen,
              traffic_today_bytes: 0,
              ad_username: ad?.username ?? null,
              ad_domain: ad?.domain || null,
              ad_display_name: ad?.display_name ?? null,
              ad_hostname: ad?.hostname ?? null,
              ad_logged_in_at: ad?.logged_in_at ?? null,
              ad_last_seen_at: ad?.last_seen_at ?? null,
            };
          })
          .filter((row) => {
            if (!searchTerm) return true;
            const hay = [
              row.mac_address, row.hostname, row.ip_address, row.vendor,
              row.ad_username, row.ad_display_name, row.ad_hostname,
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(searchTerm);
          });
      }

      if (/SELECT COUNT\(\*\) as total/i.test(s)) {
        return [{ total: String(discoveredClients.length) }];
      }

      // GET /api/search clients query
      if (/ad\.username AS ad_username/i.test(s) && /FROM \( SELECT DISTINCT ON \(LOWER\(c\.mac_address\)\)/i.test(s)) {
        const term = String(params[0] || '').replace(/%/g, '').toLowerCase();
        return discoveredClients
          .map((c) => {
            const ad = activeIdentity(c.site_id, c.ip_address);
            return {
              mac_address: c.mac_address,
              hostname: c.custom_name || c.hostname || ad?.hostname || null,
              ip_address: c.ip_address,
              device_id: c.device_id,
              active: c.active,
              device_name: c.device_name,
              ad_username: ad?.username ?? null,
              ad_domain: ad?.domain || null,
              ad_display_name: ad?.display_name ?? null,
              ad_hostname: ad?.hostname ?? null,
            };
          })
          .filter((row) => {
            const hay = [
              row.mac_address, row.hostname, row.ip_address,
              row.ad_username, row.ad_display_name, row.ad_hostname,
            ].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(term);
          });
      }

      return [];
    };

    jest.mocked(query).mockImplementation(handleSql as never);
    jest.mocked(queryOne).mockImplementation((async (sql: string, params?: unknown[]) => {
      const rows = await handleSql(sql, params);
      return rows[0] ?? null;
    }) as never);
  }

  beforeEach(() => {
    sources.clear();
    identities.clear();
    nextSourceId = 1;
    currentUser = { userId: 1, username: 'admin', role: 'admin' };
    installStatefulMockDb();
  });

  it('proves the complete AD lifecycle: source creation -> DC ingest -> client & search enrichment -> user handoff -> logoff -> token rotation', async () => {
    // 1. Admin creates an AD identity source for Site 1 (HQ)
    const created = await request(app)
      .post('/api/ad-identities/sources')
      .send({ name: 'HQ-DC01', site_id: 1, domain: 'CORP', session_ttl_minutes: 480, enabled: true });
    expect(created.status).toBe(201);
    expect(created.body.token).toMatch(/^mtm_ad_[0-9a-f]{48}$/);
    const sourceId = created.body.id as number;
    const token1 = created.body.token as string;

    // Listing sources never exposes token_hash or plaintext token
    const listBefore = await request(app).get('/api/ad-identities/sources');
    expect(listBefore.status).toBe(200);
    expect(listBefore.body).toHaveLength(1);
    expect(listBefore.body[0].token_hash).toBeUndefined();
    expect(listBefore.body[0].token).toBeUndefined();
    expect(listBefore.body[0].token_prefix).toBe(token1.slice(0, 14));

    // 2. Unauthenticated or invalid collector tokens are rejected with 401
    expect((await request(app).post('/api/ad-identities/ingest').send({ ip: '10.10.0.42', username: 'jdoe' })).status).toBe(401);
    expect((await request(app).post('/api/ad-identities/ingest')
      .set('Authorization', 'Bearer mtm_ad_000000000000000000000000000000000000000000000000')
      .send({ ip: '10.10.0.42', username: 'jdoe' })).status).toBe(401);

    // 3. Domain Controller pushes realistic Security Event Log batch (4624 + noise)
    const ingest1 = await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        events: [
          {
            ip: '::ffff:10.10.0.42',
            username: 'CORP\\jdoe',
            display_name: 'Jane Doe',
            hostname: '\\\\WS-FINANCE-04',
            action: 'logon',
          },
          { ip: '10.10.0.42', username: 'WS-FINANCE-04$', action: 'logon' },
          { ip: '127.0.0.1', username: 'SYSTEM', action: 'logon' },
        ],
      });
    expect(ingest1.status).toBe(200);
    expect(ingest1.body).toMatchObject({
      ok: true,
      accepted: 1,
      applied: 1,
      logoffs: 0,
      ignored: 2,
      rejected: 0,
      active_sessions: 1,
    });

    // 4. Follow-up Kerberos TGT event (4768) without display_name/hostname preserves them!
    const ingest2 = await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'jdoe', action: 'kerberos' });
    expect(ingest2.status).toBe(200);

    // 5. GET /api/clients enriches Site 1's 10.10.0.42 ONLY — Site 2's identical 10.10.0.42 stays isolated!
    const clientsRes = await request(app).get('/api/clients?limit=50');
    expect(clientsRes.status).toBe(200);
    const hqClient = clientsRes.body.clients.find((c: Record<string, unknown>) => c.mac_address === 'aa:bb:cc:11:22:33');
    const brClient = clientsRes.body.clients.find((c: Record<string, unknown>) => c.mac_address === 'aa:bb:cc:99:88:77');
    expect(hqClient).toMatchObject({
      ip_address: '10.10.0.42',
      ad_username: 'jdoe',
      ad_domain: 'CORP',
      ad_display_name: 'Jane Doe',
      ad_hostname: 'WS-FINANCE-04',
    });
    expect(hqClient.device_site_id).toBeUndefined();
    expect(brClient.ad_username).toBeNull();
    expect(brClient.ad_hostname).toBeNull();

    // 6. Searching Clients and Global Search by AD display name or username finds the workstation
    const searchClients = await request(app).get('/api/clients?search=Jane+Doe');
    expect(searchClients.status).toBe(200);
    expect(searchClients.body.clients).toHaveLength(1);
    expect(searchClients.body.clients[0].mac_address).toBe('aa:bb:cc:11:22:33');

    const globalSearch = await request(app).get('/api/search?q=jdoe');
    expect(globalSearch.status).toBe(200);
    expect(globalSearch.body.clients).toHaveLength(1);
    expect(globalSearch.body.clients[0]).toMatchObject({
      mac_address: 'aa:bb:cc:11:22:33',
      hostname: 'WS-FINANCE-04',
      ad_username: 'jdoe',
      ad_display_name: 'Jane Doe',
    });

    // 7. Another user signs into 10.10.0.42; a delayed logoff from jdoe must NOT clear asmith!
    await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'CORP\\asmith', display_name: 'Alex Smith', hostname: 'WS-FINANCE-04', action: 'logon' });
    await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'jdoe', action: 'logoff' });

    const sessionsAfterStaleLogoff = await request(app).get('/api/ad-identities/sessions');
    expect(sessionsAfterStaleLogoff.body).toHaveLength(1);
    expect(sessionsAfterStaleLogoff.body[0].username).toBe('asmith');

    // 8. Matching logoff from asmith clears the active session
    await request(app)
      .post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'asmith', action: 'logoff' });
    const sessionsAfterLogoff = await request(app).get('/api/ad-identities/sessions');
    expect(sessionsAfterLogoff.body).toHaveLength(0);

    // 9. Disabling the source causes ingest to return 403
    await request(app)
      .put(`/api/ad-identities/sources/${sourceId}`)
      .send({ name: 'HQ-DC01', site_id: 1, domain: 'CORP', session_ttl_minutes: 480, enabled: false });
    expect((await request(app).post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'jdoe' })).status).toBe(403);

    // Re-enable and rotate token: old token immediately fails (401), new token succeeds (200)
    await request(app)
      .put(`/api/ad-identities/sources/${sourceId}`)
      .send({ name: 'HQ-DC01', site_id: 1, domain: 'CORP', session_ttl_minutes: 480, enabled: true });
    const rotated = await request(app).post(`/api/ad-identities/sources/${sourceId}/rotate-token`);
    expect(rotated.status).toBe(200);
    const token2 = rotated.body.token as string;
    expect(token2).not.toBe(token1);

    expect((await request(app).post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token1}`)
      .send({ ip: '10.10.0.42', username: 'jdoe' })).status).toBe(401);
    expect((await request(app).post('/api/ad-identities/ingest')
      .set('Authorization', `Bearer ${token2}`)
      .send({ ip: '10.10.0.42', username: 'jdoe' })).status).toBe(200);
  });
});
