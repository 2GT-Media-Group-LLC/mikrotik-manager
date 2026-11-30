import { Router } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, settingsReadAdminWrite } from '../middleware/auth';
import { rateLimitRedis } from '../middleware/rateLimitRedis';
import { logSafe } from '../utils/logSafe';
import {
  AD_TOKEN_PREFIX,
  generateCollectorToken,
  hashCollectorToken,
  normalizeClientIp,
  parseAdSourceInput,
  parseIngestPayload,
  verifyCollectorToken,
} from '../services/adIdentity/parser';
import { ingestAdEvents, type AdIdentitySourceRow } from '../services/adIdentity/AdIdentityService';

/**
 * Active Directory client-identity sources and push ingest endpoint.
 *
 * A Windows Domain Controller (Security Event Log 4624/4768/4634) or GPO logon
 * script pushes IP -> username + hostname events to `POST /api/ad-identities/ingest`
 * authenticated by a per-source bearer token (`mtm_ad_...`). MikroTik Manager
 * never stores Domain Admin credentials and never initiates outbound LDAP/WinRM
 * connections to the domain controller.
 */
const router = Router();

const ingestRateLimit = rateLimitRedis({
  keyPrefix: 'ad_ingest',
  windowSec: 60,
  max: 120,
});

const PUBLIC_SOURCE_COLUMNS = `
  s.id, s.name, s.site_id, st.name AS site_name, s.domain, s.token_prefix,
  s.session_ttl_minutes, s.enabled, s.last_ingest_at, s.last_error,
  s.events_counted, s.created_at,
  COALESCE(act.active_sessions, 0)::int AS active_sessions
`;

async function siteExists(id: number): Promise<boolean> {
  return !!(await queryOne(`SELECT 1 FROM sites WHERE id = $1`, [id]));
}

/**
 * POST /api/ad-identities/ingest
 * Collector push endpoint authenticated by per-source bearer token (`mtm_ad_...`).
 */
router.post('/ingest', ingestRateLimit, async (req, res) => {
  const authHeader = String(req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const rawToken = match?.[1]?.trim() || '';
  if (!rawToken || !rawToken.startsWith(AD_TOKEN_PREFIX)) {
    return res.status(401).json({ error: 'Missing or invalid collector bearer token' });
  }

  const tokenHash = hashCollectorToken(rawToken);
  const source = await queryOne<AdIdentitySourceRow>(
    `SELECT * FROM ad_identity_sources WHERE token_hash = $1 LIMIT 1`,
    [tokenHash],
  );
  if (!source || !verifyCollectorToken(rawToken, source.token_hash)) {
    return res.status(401).json({ error: 'Invalid collector bearer token' });
  }
  if (!source.enabled) {
    return res.status(403).json({ error: 'This Active Directory identity source is disabled' });
  }

  const parsed = parseIngestPayload(req.body, source.domain, source.session_ttl_minutes);
  if ('error' in parsed) {
    return res.status(400).json({ error: parsed.error });
  }

  try {
    const result = await ingestAdEvents(source, parsed.accepted);
    return res.json({
      ok: true,
      accepted: parsed.accepted.length,
      applied: result.applied,
      logoffs: result.logoffs,
      ignored: parsed.ignored,
      rejected: parsed.rejected,
      active_sessions: result.active_sessions,
      ...(parsed.errors.length ? { errors: parsed.errors } : {}),
    });
  } catch (err) {
    const msg = (err as Error).message || 'Ingest failed';
    console.warn('[ad-identities] ingest error for source %s: %s', logSafe(source.name), logSafe(msg));
    await query(
      `UPDATE ad_identity_sources SET last_error = $2 WHERE id = $1`,
      [source.id, msg.slice(0, 500)],
    ).catch(() => {});
    return res.status(500).json({ error: 'Failed to store Active Directory identity events' });
  }
});

// ─── Admin / Settings Management (fleet admins write, fleet operators read) ──
router.use(requireAuth, settingsReadAdminWrite);

router.get('/sources', async (_req, res) => {
  const rows = await query(
    `SELECT ${PUBLIC_SOURCE_COLUMNS}
       FROM ad_identity_sources s
       LEFT JOIN sites st ON st.id = s.site_id
       LEFT JOIN (
         SELECT source_id, COUNT(*) AS active_sessions
           FROM ad_client_identities
          WHERE active = TRUE AND expires_at > NOW()
          GROUP BY source_id
       ) act ON act.source_id = s.id
      ORDER BY s.name`,
  );
  res.json(rows);
});

router.post('/sources', async (req, res) => {
  const parsed = parseAdSourceInput((req.body ?? {}) as Record<string, unknown>);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error, field: parsed.field });
  if (!(await siteExists(parsed.value.site_id))) {
    return res.status(400).json({ error: 'That site does not exist.', field: 'site_id' });
  }

  const v = parsed.value;
  const { token, hash, prefix } = generateCollectorToken();
  const row = await queryOne<{ id: number }>(
    `INSERT INTO ad_identity_sources (name, site_id, domain, token_hash, token_prefix, session_ttl_minutes, enabled)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [v.name, v.site_id, v.domain, hash, prefix, v.session_ttl_minutes, v.enabled],
  );
  res.status(201).json({
    id: row!.id,
    token,
    token_prefix: prefix,
  });
});

router.put('/sources/:id', async (req, res) => {
  const id = Number(req.params.id);
  const saved = await queryOne<AdIdentitySourceRow>(
    `SELECT * FROM ad_identity_sources WHERE id = $1`,
    [Number.isSafeInteger(id) ? id : 0],
  );
  if (!saved) return res.status(404).json({ error: 'Source not found' });

  const parsed = parseAdSourceInput((req.body ?? {}) as Record<string, unknown>);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error, field: parsed.field });
  if (!(await siteExists(parsed.value.site_id))) {
    return res.status(400).json({ error: 'That site does not exist.', field: 'site_id' });
  }

  const v = parsed.value;
  // Moving a source to another site clears its old-site identities to avoid stale cross-site matches.
  if (v.site_id !== saved.site_id) {
    await query(`DELETE FROM ad_client_identities WHERE source_id = $1`, [id]);
  }
  await query(
    `UPDATE ad_identity_sources
        SET name = $2, site_id = $3, domain = $4, session_ttl_minutes = $5, enabled = $6,
            last_error = CASE WHEN $3 <> site_id THEN NULL ELSE last_error END
      WHERE id = $1`,
    [id, v.name, v.site_id, v.domain, v.session_ttl_minutes, v.enabled],
  );
  res.json({ ok: true });
});

router.post('/sources/:id/rotate-token', async (req, res) => {
  const id = Number(req.params.id);
  const saved = await queryOne<{ id: number }>(
    `SELECT id FROM ad_identity_sources WHERE id = $1`,
    [Number.isSafeInteger(id) ? id : 0],
  );
  if (!saved) return res.status(404).json({ error: 'Source not found' });

  const { token, hash, prefix } = generateCollectorToken();
  await query(
    `UPDATE ad_identity_sources SET token_hash = $2, token_prefix = $3 WHERE id = $1`,
    [id, hash, prefix],
  );
  res.json({ ok: true, token, token_prefix: prefix });
});

router.delete('/sources/:id', async (req, res) => {
  const rows = await query<{ id: number }>(
    `DELETE FROM ad_identity_sources WHERE id = $1 RETURNING id`,
    [Number(req.params.id) || 0],
  );
  if (!rows.length) return res.status(404).json({ error: 'Source not found' });
  res.json({ ok: true });
});

router.get('/sessions', async (req, res) => {
  const sourceId = req.query.source_id ? Number(req.query.source_id) : null;
  const siteId = req.query.site_id ? Number(req.query.site_id) : null;
  const conditions = ['i.active = TRUE', 'i.expires_at > NOW()'];
  const params: unknown[] = [];

  if (sourceId && Number.isSafeInteger(sourceId)) {
    params.push(sourceId);
    conditions.push(`i.source_id = $${params.length}`);
  }
  if (siteId && Number.isSafeInteger(siteId)) {
    params.push(siteId);
    conditions.push(`i.site_id = $${params.length}`);
  }

  const rows = await query(
    `SELECT i.site_id, st.name AS site_name, i.source_id, s.name AS source_name,
            i.ip_address, i.username, i.domain, i.display_name, i.hostname,
            i.event_type, i.logged_in_at, i.last_seen_at, i.expires_at
       FROM ad_client_identities i
       LEFT JOIN sites st ON st.id = i.site_id
       LEFT JOIN ad_identity_sources s ON s.id = i.source_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY i.last_seen_at DESC
      LIMIT 500`,
    params,
  );
  res.json(rows);
});

router.delete('/sessions/:siteId/:ip', async (req, res) => {
  const siteId = Number(req.params.siteId);
  const ip = normalizeClientIp(req.params.ip);
  if (!Number.isSafeInteger(siteId) || siteId <= 0 || !ip) {
    return res.status(400).json({ error: 'Invalid site or IP address' });
  }
  const rows = await query(
    `DELETE FROM ad_client_identities WHERE site_id = $1 AND ip_address = $2 RETURNING ip_address`,
    [siteId, ip],
  );
  if (!rows.length) return res.status(404).json({ error: 'Session not found' });
  res.json({ ok: true });
});

export default router;
