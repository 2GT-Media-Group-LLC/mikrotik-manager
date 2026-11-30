import { query, queryOne } from '../../config/database';
import { logSafe } from '../../utils/logSafe';
import type { NormalizedAdEvent } from './parser';

export interface AdIdentitySourceRow {
  id: number;
  name: string;
  site_id: number;
  domain: string;
  token_hash: string;
  token_prefix: string;
  session_ttl_minutes: number;
  enabled: boolean;
  last_ingest_at: Date | string | null;
  last_error: string | null;
  events_counted: string | number;
  created_at: Date | string;
}

export interface IngestResult {
  applied: number;
  logoffs: number;
  active_sessions: number;
}

/**
 * Persist a validated batch of Active Directory identity events for a source.
 *
 * - `logon` / `kerberos` / `heartbeat` upserts `(site_id, ip_address)`:
 *   - If the same user is already active on that IP, keeps the original
 *     `logged_in_at` and retains previously learned `display_name` / `hostname`
 *     when a follow-up Kerberos ticket renewal omits them.
 *   - If a different user signs in on that IP (or the previous session was
 *     logged off/expired), starts a fresh session with the new user's fields.
 * - `logoff` marks the mapping inactive only if the username matches (or if the
 *   logoff event omitted username), preventing a delayed logoff from clearing a
 *   newer user who already took over the IP.
 */
export async function ingestAdEvents(
  source: Pick<AdIdentitySourceRow, 'id' | 'site_id'>,
  events: NormalizedAdEvent[],
): Promise<IngestResult> {
  let applied = 0;
  let logoffs = 0;

  for (const ev of events) {
    if (ev.action === 'logoff') {
      if (ev.username) {
        await query(
          `UPDATE ad_client_identities
              SET active = FALSE,
                  event_type = 'logoff',
                  last_seen_at = GREATEST(last_seen_at, $3),
                  expires_at = LEAST(expires_at, $3)
            WHERE site_id = $1
              AND ip_address = $2
              AND LOWER(username) = LOWER($4)`,
          [source.site_id, ev.ip_address, ev.occurred_at.toISOString(), ev.username],
        );
      } else {
        await query(
          `UPDATE ad_client_identities
              SET active = FALSE,
                  event_type = 'logoff',
                  last_seen_at = GREATEST(last_seen_at, $3),
                  expires_at = LEAST(expires_at, $3)
            WHERE site_id = $1
              AND ip_address = $2`,
          [source.site_id, ev.ip_address, ev.occurred_at.toISOString()],
        );
      }
      logoffs++;
      continue;
    }

    await query(
      `INSERT INTO ad_client_identities (
         site_id, ip_address, source_id, username, domain,
         display_name, hostname, event_type, active,
         logged_in_at, last_seen_at, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $9, $10)
       ON CONFLICT (site_id, ip_address) DO UPDATE SET
         source_id = EXCLUDED.source_id,
         username = EXCLUDED.username,
         domain = CASE
           WHEN EXCLUDED.domain <> '' THEN EXCLUDED.domain
           WHEN LOWER(ad_client_identities.username) = LOWER(EXCLUDED.username) AND ad_client_identities.active THEN ad_client_identities.domain
           ELSE ''
         END,
         display_name = CASE
           WHEN EXCLUDED.display_name IS NOT NULL THEN EXCLUDED.display_name
           WHEN LOWER(ad_client_identities.username) = LOWER(EXCLUDED.username) AND ad_client_identities.active THEN ad_client_identities.display_name
           ELSE NULL
         END,
         hostname = CASE
           WHEN EXCLUDED.hostname IS NOT NULL THEN EXCLUDED.hostname
           WHEN LOWER(ad_client_identities.username) = LOWER(EXCLUDED.username) AND ad_client_identities.active THEN ad_client_identities.hostname
           ELSE NULL
         END,
         event_type = EXCLUDED.event_type,
         active = TRUE,
         logged_in_at = CASE
           WHEN LOWER(ad_client_identities.username) = LOWER(EXCLUDED.username)
             AND ad_client_identities.active
             AND ad_client_identities.expires_at > NOW()
             THEN LEAST(ad_client_identities.logged_in_at, EXCLUDED.logged_in_at)
           ELSE EXCLUDED.logged_in_at
         END,
         last_seen_at = GREATEST(ad_client_identities.last_seen_at, EXCLUDED.last_seen_at),
         expires_at = GREATEST(
           CASE
             WHEN LOWER(ad_client_identities.username) = LOWER(EXCLUDED.username) AND ad_client_identities.active
               THEN ad_client_identities.expires_at
             ELSE EXCLUDED.expires_at
           END,
           EXCLUDED.expires_at
         )`,
      [
        source.site_id,
        ev.ip_address,
        source.id,
        ev.username,
        ev.domain,
        ev.display_name,
        ev.hostname,
        ev.action,
        ev.occurred_at.toISOString(),
        ev.expires_at.toISOString(),
      ],
    );
    applied++;
  }

  const totalHandled = applied + logoffs;
  await query(
    `UPDATE ad_identity_sources
        SET last_ingest_at = NOW(),
            last_error = NULL,
            events_counted = events_counted + $2
      WHERE id = $1`,
    [source.id, totalHandled],
  );

  const countRow = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM ad_client_identities
      WHERE source_id = $1 AND active = TRUE AND expires_at > NOW()`,
    [source.id],
  );

  return {
    applied,
    logoffs,
    active_sessions: countRow?.n ?? 0,
  };
}

/** Remove stale expired/logged-off AD identity rows older than 24 hours. */
export async function pruneExpiredAdIdentities(): Promise<number> {
  const rows = await query<{ site_id: number }>(
    `DELETE FROM ad_client_identities
      WHERE expires_at < NOW() - INTERVAL '24 hours'
         OR (active = FALSE AND last_seen_at < NOW() - INTERVAL '24 hours')
     RETURNING site_id`,
  );
  return rows.length;
}

const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // hourly

class AdIdentityCleanupService {
  private timer: NodeJS.Timeout | null = null;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void pruneExpiredAdIdentities().catch((err) => {
        console.warn('[ad-identities] cleanup failed: %s', logSafe((err as Error).message));
      });
    }, PRUNE_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const adIdentityService = new AdIdentityCleanupService();
