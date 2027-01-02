import { Router } from 'express';
import { query } from '../config/database';
import { requireAuth, requireAdmin, requireSettingsRead, fleetOnly } from '../middleware/auth';
import { alertService } from '../services/AlertService';
import { maskConfig, mergeConfig, sealConfig, sealedSecretInput, PLAIN_SECRET_ERROR } from '../utils/alertChannelSecrets';
import { queryLimit } from '../utils/queryLimit';
import { parseChannelSiteIds, parseChannelEventTypes } from '../utils/alertChannelSites';

const router = Router();

// All alert routes require authentication
router.use(requireAuth);
// Alert rules, channels and history cover the whole fleet (P1-7).
router.use(fleetOnly);

// ── Default rules seed ─────────────────────────────────────────────────────

const DEFAULT_RULES = [
  { event_type: 'device_offline',    enabled: true,  threshold: null, cooldown_min: 5  },
  { event_type: 'device_online',     enabled: true,  threshold: null, cooldown_min: 5  },
  { event_type: 'log_error',         enabled: false, threshold: null, cooldown_min: 15 },
  { event_type: 'log_warning',       enabled: false, threshold: null, cooldown_min: 30 },
  { event_type: 'high_cpu',          enabled: false, threshold: 90,   cooldown_min: 30 },
  { event_type: 'high_memory',       enabled: false, threshold: 90,   cooldown_min: 30 },
  { event_type: 'cert_expiry',       enabled: false, threshold: 14,   cooldown_min: 1440 },
  { event_type: 'device_discovered',        enabled: false, threshold: null, cooldown_min: 60   },
  // A client new to its site (#549), once each. Off by default; it can be
  // limited to chosen devices.
  { event_type: 'client_new',               enabled: false, threshold: null, cooldown_min: 60   },
  { event_type: 'firmware_update_available', enabled: true,  threshold: null, cooldown_min: 1440 },
  { event_type: 'config_drift',      enabled: false, threshold: null, cooldown_min: 15   },
  // Hardware health (#168). On by default: a failed PSU or fan is exactly what
  // someone wants to hear about, and it only fires on a change.
  { event_type: 'device_degraded',         enabled: true, threshold: null, cooldown_min: 60 },
  { event_type: 'device_health_restored',  enabled: true, threshold: null, cooldown_min: 60 },
  // A changed certificate or host key could be someone posing as the device
  // (outside review P1-4). On by default; it fires once per change.
  { event_type: 'device_identity_changed', enabled: true, threshold: null, cooldown_min: 60 },
  // A serious RouterOS CVE affecting a version the fleet runs (#224). Off by
  // default; checked after the daily CVE feed refresh, once per CVE and version.
  { event_type: 'cve_active', enabled: false, threshold: null, cooldown_min: 1440 },
  // A WireGuard peer whose last handshake is older than the threshold, in
  // minutes (#208). Off by default; one alert per peer, per cooldown.
  { event_type: 'wireguard_stale', enabled: false, threshold: 15, cooldown_min: 60 },
  // Bad frames on a port whose link is still up (#249): the threshold is
  // errors a minute, averaged over 5 minutes. Off by default; per port.
  { event_type: 'interface_errors', enabled: false, threshold: 10, cooldown_min: 60 },
  // A port whose link went down this many times in an hour (#249). Off by
  // default; per port.
  { event_type: 'interface_flapping', enabled: false, threshold: 3, cooldown_min: 60 },
  // Frames dropped for a full receive buffer (rx-overflow): congestion, not a
  // bad link (D85). The threshold is drops a minute over 5 minutes. Off by default; per port.
  { event_type: 'interface_overflow', enabled: false, threshold: 100, cooldown_min: 60 },
  // An optic's light this many dB below its usual level (the past week's
  // median), or the module at 70 °C or more. Off by default; per port.
  { event_type: 'optic_degraded', enabled: false, threshold: 3, cooldown_min: 360 },
  // A port linked below its usual speed, or at half duplex (D85). Off by
  // default; per port. No threshold: any drop from the usual speed counts.
  { event_type: 'link_speed_drop', enabled: false, threshold: null, cooldown_min: 360 },
  // A BGP session or OSPF adjacency that was up has been down for the
  // threshold, in minutes (#279). Off by default; one alert per peer, per cooldown.
  { event_type: 'routing_peer_down', enabled: false, threshold: 2, cooldown_min: 60 },
  // An IPsec peer, EoIP/GRE/IPIP tunnel or PPPoE client that was up has been
  // down for the threshold, in minutes (#310). Off by default; per tunnel.
  { event_type: 'tunnel_down', enabled: false, threshold: 5, cooldown_min: 60 },
  // A router with WAN failover moved to its backup uplink, and back (#654). On
  // by default: it only fires where failover is set up, and only on a switch.
  { event_type: 'wan_failover', enabled: true, threshold: null, cooldown_min: 0 },
  { event_type: 'wan_recovered', enabled: true, threshold: null, cooldown_min: 0 },
  // Ping monitoring (#708): nothing is monitored until someone says so, so on by default.
  { event_type: 'monitor_unreachable', enabled: true, threshold: null, cooldown_min: 5 },
  { event_type: 'monitor_recovered', enabled: true, threshold: null, cooldown_min: 5 },
  // A critical MLAG finding (#376): not connected, split brain, peer link down,
  // miswired bond, heartbeat storm. On by default: it says nothing without MLAG.
  { event_type: 'mlag_degraded', enabled: true, threshold: null, cooldown_min: 60 },
  // A platform backup of MikroMan itself that failed, or didn't reach
  // a destination. On by default: an unnoticed failing backup is the worst kind.
  { event_type: 'platform_backup_failed', enabled: true, threshold: null, cooldown_min: 60 },
  // A scheduled bulk command that failed on a device, halted, or didn't run
  // (#359). On by default; each schedule can turn its alerts off.
  { event_type: 'scheduled_command_failed', enabled: true, threshold: null, cooldown_min: 60 },
  // A timed port change (#580) that didn't change back: missed, failed, or its
  // scheduler entry removed from the switch early. On by default.
  { event_type: 'timed_change_failed', enabled: true, threshold: null, cooldown_min: 60 },
  { event_type: 'device_cert_renewal_failed', enabled: true, threshold: null, cooldown_min: 360 },
  // The disk MikroMan is on is this full, in percent (#771). On by default: a
  // full disk stops the database, and with it everything else.
  { event_type: 'disk_space_low', enabled: true, threshold: 90, cooldown_min: 1440 },
];

/**
 * Insert any default rule that is missing; never changes an existing one.
 * Also run at startup: rules added in an upgrade (device_degraded) otherwise
 * did not exist, and so never fired, until someone opened the Alerting page.
 */
export async function ensureDefaultRules(): Promise<void> {
  for (const rule of DEFAULT_RULES) {
    await query(
      `INSERT INTO alert_rules (event_type, enabled, threshold, cooldown_min)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_type) DO NOTHING`,
      [rule.event_type, rule.enabled, rule.threshold, rule.cooldown_min]
    );
  }
}

// ── Alert Rules ────────────────────────────────────────────────────────────

/** GET /api/alerts/rules — list all rules (seeds defaults on first call) */
router.get('/rules', requireSettingsRead, async (_req, res) => {
  await ensureDefaultRules();
  const rules = await query(
    `SELECT event_type, enabled, threshold, cooldown_min, COALESCE(device_ids, '{}') AS device_ids, updated_at
     FROM alert_rules ORDER BY event_type`
  );
  res.json(rules);
});

/** PUT /api/alerts/rules/:type — update a single rule */
router.put('/rules/:type', requireAdmin, async (req, res) => {
  const { type } = req.params;
  const { enabled, threshold, cooldown_min, device_ids } = req.body;

  // Limiting a rule to devices is offered for New client only (#549).
  if (device_ids !== undefined && device_ids !== null) {
    if (type !== 'client_new') return res.status(400).json({ error: 'Only the New client rule can be limited to devices.' });
    if (!Array.isArray(device_ids) || device_ids.length > 5000
        || !device_ids.every((id: unknown) => Number.isInteger(id) && (id as number) > 0)) {
      return res.status(400).json({ error: 'device_ids must be a list of device IDs.' });
    }
  }

  const row = await alertService.upsertRule(type, {
    enabled:     enabled     !== undefined ? Boolean(enabled)         : undefined,
    threshold:   threshold   !== undefined ? (Number(threshold) || null) : undefined,
    cooldown_min: cooldown_min !== undefined ? Number(cooldown_min)    : undefined,
    device_ids:  device_ids  !== undefined ? ([...new Set(device_ids ?? [])] as number[]) : undefined,
  });
  // Turning CVE alerts on checks straight away instead of at the next daily
  // feed refresh (#224).
  if (type === 'cve_active' && row?.enabled) {
    void import('../services/cveAlerts').then(({ checkCveAlerts }) => checkCveAlerts()).catch(() => {});
  }
  res.json(row);
});

// ── Alert Channels ─────────────────────────────────────────────────────────

/** GET /api/alerts/channels */
router.get('/channels', requireSettingsRead, async (_req, res) => {
  const channels = await query(
    `SELECT id, name, type, enabled, config, site_ids, event_types, created_at, updated_at
     FROM alert_channels ORDER BY id`
  );
  // Mask sensitive fields before returning
  const masked = channels.map((ch: Record<string, unknown>) => ({
    ...ch,
    config: maskConfig(ch.type as string, ch.config as Record<string, unknown>),
  }));
  res.json(masked);
});

/**
 * The sites a channel is limited to (#589), from the request: undefined to keep
 * what's saved, null for every site. Each must be a site that exists.
 */
async function channelSites(v: unknown): Promise<number[] | null | undefined | { error: string }> {
  const ids = parseChannelSiteIds(v);
  if (!ids || 'error' in ids) return ids;
  const found = await query<{ id: number }>(`SELECT id FROM sites WHERE id = ANY($1::int[])`, [ids]);
  if (found.length !== ids.length) return { error: 'One of the chosen sites no longer exists' };
  return ids;
}

/**
 * The alert types a channel is limited to (#589), from the request: undefined
 * to keep what's saved, null for every type. Each must be a known alert type.
 */
async function channelTypes(v: unknown): Promise<string[] | null | undefined | { error: string }> {
  const types = parseChannelEventTypes(v);
  if (!types || 'error' in types) return types;
  const known = await query<{ event_type: string }>(`SELECT event_type FROM alert_rules WHERE event_type = ANY($1::text[])`, [types]);
  if (known.length !== types.length) return { error: 'One of the chosen alert types isn\'t known' };
  return types;
}

/** POST /api/alerts/channels */
router.post('/channels', requireAdmin, async (req, res) => {
  const { name, type, enabled = true, config = {} } = req.body;
  if (!name || !type) {
    return res.status(400).json({ error: 'name and type are required' });
  }
  const validTypes = ['email', 'slack', 'discord', 'telegram', 'ntfy', 'gotify'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({ error: `type must be one of: ${validTypes.join(', ')}` });
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return res.status(400).json({ error: 'config must be an object' });
  // A secret that arrives already encrypted would be decrypted and sent (GHSA-qm4w-hmcg-7rq9).
  if (sealedSecretInput(type, config)) return res.status(400).json({ error: PLAIN_SECRET_ERROR });
  const siteIds = await channelSites(req.body.site_ids);
  if (siteIds && 'error' in siteIds) return res.status(400).json({ error: siteIds.error });
  const eventTypes = await channelTypes(req.body.event_types);
  if (eventTypes && 'error' in eventTypes) return res.status(400).json({ error: eventTypes.error });

  const rows = await query(
    `INSERT INTO alert_channels (name, type, enabled, config, site_ids, event_types)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    // Secrets are stored encrypted (outside review S7).
    [name, type, Boolean(enabled), JSON.stringify(sealConfig(type, config)), siteIds ?? null, eventTypes ?? null]
  );
  const ch = rows[0] as Record<string, unknown>;
  res.status(201).json({
    ...ch,
    config: maskConfig(type, config),
  });
});

/** PUT /api/alerts/channels/:id */
router.put('/channels/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { name, enabled, config } = req.body;

  // Fetch existing so we can merge config (preserve masked/unchanged fields)
  const existing = await query<{ config: Record<string, unknown>; type: string }>(
    `SELECT config, type FROM alert_channels WHERE id = $1`,
    [id]
  );
  if (!existing[0]) return res.status(404).json({ error: 'Channel not found' });

  const existingConfig = existing[0].config as Record<string, unknown>;
  const type           = existing[0].type;

  if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
    return res.status(400).json({ error: 'config must be an object' });
  }
  // Merge new config over existing, preserving existing passwords when placeholders sent
  const merge = mergeConfig(type, existingConfig, config ?? {});
  if ('error' in merge) return res.status(400).json({ error: merge.error });
  const mergedConfig = merge.merged;
  const siteIds = await channelSites(req.body.site_ids);
  if (siteIds && 'error' in siteIds) return res.status(400).json({ error: siteIds.error });
  const eventTypes = await channelTypes(req.body.event_types);
  if (eventTypes && 'error' in eventTypes) return res.status(400).json({ error: eventTypes.error });

  const rows = await query(
    `UPDATE alert_channels
     SET name = COALESCE($2, name),
         enabled = COALESCE($3, enabled),
         config = $4,
         site_ids = CASE WHEN $5 THEN $6::int[] ELSE site_ids END,
         event_types = CASE WHEN $7 THEN $8::text[] ELSE event_types END,
         updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [id, name ?? null, enabled !== undefined ? Boolean(enabled) : null, JSON.stringify(sealConfig(type, mergedConfig)),
      siteIds !== undefined, siteIds ?? null, eventTypes !== undefined, eventTypes ?? null]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Channel not found' });

  const ch = rows[0] as Record<string, unknown>;
  res.json({ ...ch, config: maskConfig(type, mergedConfig) });
});

/** DELETE /api/alerts/channels/:id */
router.delete('/channels/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await query(`DELETE FROM alert_channels WHERE id = $1`, [id]);
  res.status(204).end();
});

/** POST /api/alerts/channels/:id/test */
router.post('/channels/:id/test', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    await alertService.testChannel(id);
    res.json({ message: 'Test alert sent successfully' });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// ── Alert History ──────────────────────────────────────────────────────────

/** GET /api/alerts/history?limit=50 */
router.get('/history', async (req, res) => {
  const limit = queryLimit(req.query.limit, 50, 200);
  const rows = await query(
    `SELECT h.id, h.event_type, h.device_id, h.device_name, h.message,
            h.channels_notified, h.sent_at
     FROM alert_history h
     ORDER BY h.sent_at DESC LIMIT $1`,
    [limit]
  );
  res.json(rows);
});

export default router;
