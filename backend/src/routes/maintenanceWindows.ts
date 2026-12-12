import { Router } from 'express';
import { query } from '../config/database';
import { requireAuth, requireWrite, requireAdmin } from '../middleware/auth';
import { windowCovers } from '../utils/maintenance';
import { activeSite } from '../middleware/site';

const router = Router();
router.use(requireAuth);

export interface MaintenanceWindow {
  id: number;
  name: string;
  device_ids: number[];
  start_at: string;
  end_at: string;
  recurring_cron: string | null;
  active: boolean;
  created_at: string;
  site_id: number | null;
  quick: boolean;
  created_by: string | null;
}

/**
 * Whether a device is in a maintenance window right now. An empty device list
 * means every device, and repeating windows follow their cron in the
 * manager's time zone (utils/maintenance.ts).
 */
export async function isDeviceInMaintenance(deviceId: number): Promise<boolean> {
  const [windows, tz, dev] = await Promise.all([
    query<MaintenanceWindow>(`SELECT * FROM maintenance_windows WHERE active = true`).catch(() => []),
    query<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'app_timezone'`).catch(() => []),
    query<{ site_id: number | null }>(`SELECT site_id FROM devices WHERE id = $1`, [deviceId]).catch(() => []),
  ]);
  const timeZone = typeof tz[0]?.value === 'string' ? tz[0].value : 'UTC';
  const now = new Date();
  return windows.some((w) => windowCovers(w, deviceId, now, timeZone, dev[0]?.site_id ?? null));
}

/** Quick maintenance lengths the top bar offers, in minutes; null = until turned off. */
const QUICK_MINUTES = new Set([30, 60, 120]);

/**
 * The one site a quick maintenance is for: the site in view. "All sites" is
 * every device, for fleet-wide accounts only; a site-scoped account needs
 * operator access to the site.
 */
function quickSite(req: import('express').Request): { ok: true; siteId: number | null } | { ok: false; status: number; error: string } {
  const scope = activeSite(req);
  const site = typeof scope === 'number' ? scope : Array.isArray(scope) && scope.length === 1 ? scope[0] : null;
  const roles = req.user?.siteRoles;
  if (site === null) {
    if (roles) return { ok: false, status: 400, error: 'Choose a site with the site switcher first.' };
    if (Array.isArray(scope)) return { ok: false, status: 400, error: 'Choose one site with the site switcher, or All sites.' };
    return { ok: true, siteId: null };
  }
  if (roles && roles[site] !== 'admin' && roles[site] !== 'operator') {
    return { ok: false, status: 403, error: 'You need operator access to this site.' };
  }
  return { ok: true, siteId: site };
}

const QUICK_ACTIVE = `quick AND active AND NOW() BETWEEN start_at AND end_at`;

// GET /api/maintenance-windows/quick — the quick maintenance on now for the
// site in view (that site's, or the all-sites one), for the top bar and banner.
router.get('/quick', async (req, res) => {
  const scope = activeSite(req);
  const sites = typeof scope === 'number' ? [scope] : Array.isArray(scope) ? scope : null;
  const roles = req.user?.siteRoles;
  // An account limited to some sites sees theirs in the all-sites view.
  const visible = sites ?? (roles ? Object.keys(roles).map(Number) : null);
  const rows = await query<MaintenanceWindow & { site_name: string | null }>(
    `SELECT w.*, s.name AS site_name FROM maintenance_windows w LEFT JOIN sites s ON s.id = w.site_id
      WHERE w.quick AND w.active AND NOW() BETWEEN w.start_at AND w.end_at
        AND (w.site_id IS NULL ${visible ? 'OR w.site_id = ANY($1::int[])' : 'OR TRUE'})
      ORDER BY w.site_id NULLS FIRST`, visible ? [visible] : []);
  res.json(rows);
});

// POST /api/maintenance-windows/quick { minutes: 30 | 60 | 120 | null } —
// pause alerts for the site in view now (D589). Turning it on again changes
// how long the one already on lasts.
router.post('/quick', requireWrite, async (req, res) => {
  const raw = (req.body ?? {}).minutes;
  const minutes = raw == null ? null : Number(raw);
  if (minutes !== null && !QUICK_MINUTES.has(minutes)) {
    res.status(400).json({ error: 'Choose 30 minutes, 1 hour, 2 hours, or until you turn it off.' });
    return;
  }
  const site = quickSite(req);
  if (!site.ok) { res.status(site.status).json({ error: site.error }); return; }
  // "Until turned off" still needs an end; a century is as good as none.
  const end = minutes === null ? `NOW() + INTERVAL '100 years'` : `NOW() + make_interval(mins => ${minutes})`;
  const who = req.user?.username?.slice(0, 150) ?? null;
  // Quick ones over for a week are history; the audit log keeps who and when.
  await query(`DELETE FROM maintenance_windows WHERE quick AND end_at < NOW() - INTERVAL '7 days'`);
  const existing = await query<{ id: number }>(
    `SELECT id FROM maintenance_windows WHERE ${QUICK_ACTIVE} AND site_id IS NOT DISTINCT FROM $1`, [site.siteId]);
  let row: MaintenanceWindow | undefined;
  if (existing[0]) {
    [row] = await query<MaintenanceWindow>(
      `UPDATE maintenance_windows SET end_at = ${end}, created_by = $2 WHERE id = $1 RETURNING *`, [existing[0].id, who]);
  } else {
    const name = site.siteId === null ? 'Quick maintenance: all sites'
      : `Quick maintenance: ${(await query<{ name: string }>(`SELECT name FROM sites WHERE id = $1`, [site.siteId]))[0]?.name ?? 'site'}`;
    [row] = await query<MaintenanceWindow>(
      `INSERT INTO maintenance_windows (name, device_ids, start_at, end_at, site_id, quick, created_by)
       VALUES ($1, '{}', NOW(), ${end}, $2, TRUE, $3) RETURNING *`, [name.slice(0, 100), site.siteId, who]);
  }
  res.status(201).json(row);
});

// DELETE /api/maintenance-windows/quick/:id — turn a quick maintenance off now.
router.delete('/quick/:id', requireWrite, async (req, res) => {
  const [w] = await query<MaintenanceWindow>(`SELECT * FROM maintenance_windows WHERE id = $1 AND quick`, [req.params.id]);
  if (!w) { res.status(404).json({ error: 'Not found' }); return; }
  const roles = req.user?.siteRoles;
  if (roles && (w.site_id === null || (roles[w.site_id] !== 'admin' && roles[w.site_id] !== 'operator'))) {
    res.status(403).json({ error: 'You need operator access to this site.' });
    return;
  }
  await query(`UPDATE maintenance_windows SET active = FALSE, end_at = LEAST(end_at, NOW()) WHERE id = $1`, [w.id]);
  res.json({ ok: true });
});

// GET /api/maintenance-windows
router.get('/', async (_req, res) => {
  const rows = await query<MaintenanceWindow>(
    `SELECT w.*, s.name AS site_name FROM maintenance_windows w LEFT JOIN sites s ON s.id = w.site_id ORDER BY w.start_at DESC`
  );
  res.json(rows);
});

function validateWindow(startAt: string, endAt: string, cron?: string | null): string | null {
  const start = new Date(startAt).getTime();
  const end = new Date(endAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 'start_at and end_at must be valid dates';
  if (end <= start) return 'The window must end after it starts';
  if (cron && cron.trim().split(/\s+/).length !== 5) {
    return 'recurring_cron must have five fields (minute hour day month weekday)';
  }
  return null;
}

// POST /api/maintenance-windows (admin)
router.post('/', requireAdmin, async (req, res) => {
  const { name, device_ids, start_at, end_at, recurring_cron } = req.body as {
    name: string; device_ids: number[]; start_at: string; end_at: string; recurring_cron?: string;
  };
  if (!name?.trim() || !start_at || !end_at) {
    res.status(400).json({ error: 'name, start_at, and end_at are required' });
    return;
  }
  const invalid = validateWindow(start_at, end_at, recurring_cron);
  if (invalid) { res.status(400).json({ error: invalid }); return; }
  const rows = await query<MaintenanceWindow>(
    `INSERT INTO maintenance_windows (name, device_ids, start_at, end_at, recurring_cron)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [name.trim(), device_ids ?? [], start_at, end_at, recurring_cron || null]
  );
  res.status(201).json(rows[0]);
});

// PUT /api/maintenance-windows/:id (admin)
router.put('/:id', requireAdmin, async (req, res) => {
  const { name, device_ids, start_at, end_at, recurring_cron, active } = req.body as Partial<MaintenanceWindow>;
  const rows = await query<MaintenanceWindow>(
    `UPDATE maintenance_windows SET
       name           = COALESCE($1, name),
       device_ids     = COALESCE($2, device_ids),
       start_at       = COALESCE($3, start_at),
       end_at         = COALESCE($4, end_at),
       recurring_cron = COALESCE($5, recurring_cron),
       active         = COALESCE($6, active)
     WHERE id = $7 RETURNING *`,
    [name, device_ids, start_at, end_at, recurring_cron, active, req.params.id]
  );
  if (!rows[0]) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(rows[0]);
});

// DELETE /api/maintenance-windows/:id (admin)
router.delete('/:id', requireAdmin, async (req, res) => {
  await query(`DELETE FROM maintenance_windows WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
});

// GET /api/maintenance-windows/active — currently active windows (used by AlertService)
router.get('/active', requireWrite, async (_req, res) => {
  const rows = await query<MaintenanceWindow>(
    `SELECT * FROM maintenance_windows WHERE active = true AND NOW() BETWEEN start_at AND end_at`
  );
  res.json(rows);
});

export default router;
