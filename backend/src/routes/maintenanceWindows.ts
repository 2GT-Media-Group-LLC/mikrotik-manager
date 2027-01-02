import { Router, type Request } from 'express';
import { query } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { coveringOccurrence, parseWindowInput, windowCovers, windowScope } from '../utils/maintenance';
import { activeSite } from '../middleware/site';
import { roleAtLeast, strictId } from '../utils/siteAccess';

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
  /** Why the window is there, for whoever reads it later (#674). */
  note: string | null;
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
  return windows.some((w) => windowCovers(w, { id: deviceId, site_id: dev[0]?.site_id ?? null }, now, timeZone));
}

/** Whether a window covers everything in a site right now: what isn't a managed device (#708) has only its site. */
export async function isSiteInMaintenance(siteId: number | null): Promise<boolean> {
  const [windows, tz] = await Promise.all([
    query<MaintenanceWindow>(`SELECT * FROM maintenance_windows WHERE active = true`).catch(() => []),
    query<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'app_timezone'`).catch(() => []),
  ]);
  const timeZone = typeof tz[0]?.value === 'string' ? tz[0].value : 'UTC';
  // Id 0 is no device, so a window for chosen devices doesn't match.
  return windows.some((w) => windowCovers(w, { id: 0, site_id: siteId }, new Date(), timeZone));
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

/**
 * Who may see and change a window (#674). A fleet-wide account sees every
 * window, and an operator or admin changes any. A site-scoped account sees
 * the windows of its sites, of devices in them, and those for every device;
 * it changes a site's window, or one for chosen devices, where it is an
 * operator or admin on each; one for every device needs a fleet-wide account.
 */
interface Access { fleet: boolean; role: string; siteRoles: Record<number, string> | null; siteOf: Map<number, number | null> }

async function accessFor(req: Request, deviceIds: number[]): Promise<Access> {
  const user = req.user!;
  const siteRoles = user.siteRoles ?? null;
  const rows = siteRoles && deviceIds.length
    ? await query<{ id: number; site_id: number | null }>(`SELECT id, site_id FROM devices WHERE id = ANY($1::int[])`, [deviceIds])
    : [];
  return { fleet: !siteRoles, role: user.role, siteRoles, siteOf: new Map(rows.map((r) => [Number(r.id), r.site_id])) };
}

function roleFor(a: Access, siteId: number | null): string | null {
  if (a.fleet) return a.role;
  return siteId === null ? null : new Map(Object.entries(a.siteRoles ?? {})).get(String(siteId)) ?? null;
}

function canSee(a: Access, w: Pick<MaintenanceWindow, 'site_id' | 'device_ids'>): boolean {
  if (a.fleet) return true;
  const scope = windowScope(w);
  if (scope === 'site') return roleFor(a, w.site_id) !== null;
  if (scope === 'devices') return w.device_ids.every((id) => a.siteOf.has(id) && roleFor(a, a.siteOf.get(id) ?? null) !== null);
  return true;
}

function canEdit(a: Access, w: Pick<MaintenanceWindow, 'site_id' | 'device_ids'>): boolean {
  // A fleet-wide account's role covers every site and device; device sites
  // are only read for site-scoped accounts.
  if (a.fleet) return roleAtLeast(a.role, 'operator');
  const scope = windowScope(w);
  if (scope === 'site') return roleAtLeast(roleFor(a, w.site_id), 'operator');
  if (scope === 'devices') return w.device_ids.every((id) => a.siteOf.has(id) && roleAtLeast(roleFor(a, a.siteOf.get(id) ?? null), 'operator'));
  return false;
}

const CANT_EDIT = 'You need operator access to every device the window covers.';

async function appTimeZone(): Promise<string> {
  const [tz] = await query<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'app_timezone'`).catch(() => []);
  return typeof tz?.value === 'string' ? tz.value : 'UTC';
}

/** The window's occurrence that is on now, whichever device: when it ends, or null. */
function openUntil(w: MaintenanceWindow, now: Date, timeZone: string): string | null {
  const occ = coveringOccurrence({ ...w, site_id: null, device_ids: [] }, { id: 0, site_id: null }, now, timeZone);
  return occ ? occ.end.toISOString() : null;
}

// GET /api/maintenance-windows — the windows this account can see, each with
// its scope, whether it is on now, and whether this account may change it.
router.get('/', async (req, res) => {
  const rows = await query<MaintenanceWindow & { site_name: string | null }>(
    `SELECT w.*, s.name AS site_name FROM maintenance_windows w LEFT JOIN sites s ON s.id = w.site_id ORDER BY w.start_at DESC`
  );
  const access = await accessFor(req, [...new Set(rows.flatMap((w) => w.device_ids ?? []))]);
  const now = new Date();
  const timeZone = await appTimeZone();
  res.json(rows.filter((w) => canSee(access, w)).map((w) => ({
    ...w,
    scope: windowScope(w),
    open_until: openUntil(w, now, timeZone),
    can_edit: canEdit(access, w),
  })));
});

/** Refuse a window whose site doesn't exist; null when it's fine. */
async function missingSite(siteId: number | null): Promise<string | null> {
  if (siteId === null) return null;
  return (await query(`SELECT 1 FROM sites WHERE id = $1`, [siteId])).length ? null : 'That site doesn\'t exist.';
}

// POST /api/maintenance-windows { name, note?, scope, site_id | device_ids,
//   start_at, end_at | weekly: { days, time, duration_min, starts_on? } | recurring_cron }
router.post('/', requireWrite, async (req, res) => {
  const input = parseWindowInput((req.body ?? {}) as Record<string, unknown>);
  if ('error' in input) { res.status(400).json({ error: input.error }); return; }
  const access = await accessFor(req, input.device_ids);
  if (!canEdit(access, input)) { res.status(403).json({ error: CANT_EDIT }); return; }
  const noSite = await missingSite(input.site_id);
  if (noSite) { res.status(400).json({ error: noSite }); return; }
  const [row] = await query<MaintenanceWindow>(
    `INSERT INTO maintenance_windows (name, note, site_id, device_ids, start_at, end_at, recurring_cron, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [input.name, input.note, input.site_id, input.device_ids, input.start_at, input.end_at, input.recurring_cron,
      req.user?.username?.slice(0, 150) ?? null]
  );
  res.status(201).json(row);
});

// PUT /api/maintenance-windows/:id — the fields given change; `{ active }`
// alone turns a window on or off.
router.put('/:id', requireWrite, async (req, res) => {
  const id = strictId(req.params.id);
  const [w] = id ? await query<MaintenanceWindow>(`SELECT * FROM maintenance_windows WHERE id = $1`, [id]) : [];
  const body = (req.body ?? {}) as Record<string, unknown>;
  const before = w ? await accessFor(req, w.device_ids ?? []) : null;
  if (!w || !before || !canSee(before, w)) { res.status(404).json({ error: 'Not found' }); return; }
  if (!canEdit(before, w)) { res.status(403).json({ error: CANT_EDIT }); return; }
  if ('active' in body && typeof body.active !== 'boolean') { res.status(400).json({ error: 'active must be true or false.' }); return; }

  const onlyActive = Object.keys(body).every((k) => k === 'active');
  if (onlyActive) {
    const [row] = await query<MaintenanceWindow>(
      `UPDATE maintenance_windows SET active = COALESCE($2, active) WHERE id = $1 RETURNING *`, [w.id, body.active ?? null]);
    res.json(row);
    return;
  }
  const input = parseWindowInput(body, { ...w, start_at: new Date(w.start_at), end_at: new Date(w.end_at) });
  if ('error' in input) { res.status(400).json({ error: input.error }); return; }
  const after = await accessFor(req, input.device_ids);
  if (!canEdit(after, input)) { res.status(403).json({ error: CANT_EDIT }); return; }
  const noSite = await missingSite(input.site_id);
  if (noSite) { res.status(400).json({ error: noSite }); return; }
  const [row] = await query<MaintenanceWindow>(
    `UPDATE maintenance_windows SET name = $2, note = $3, site_id = $4, device_ids = $5, start_at = $6, end_at = $7,
            recurring_cron = $8, active = COALESCE($9, active)
      WHERE id = $1 RETURNING *`,
    [w.id, input.name, input.note, input.site_id, input.device_ids, input.start_at, input.end_at, input.recurring_cron,
      typeof body.active === 'boolean' ? body.active : null]
  );
  res.json(row);
});

// DELETE /api/maintenance-windows/:id — outages it made planned stay planned.
router.delete('/:id', requireWrite, async (req, res) => {
  const id = strictId(req.params.id);
  const [w] = id ? await query<MaintenanceWindow>(`SELECT * FROM maintenance_windows WHERE id = $1`, [id]) : [];
  const access = w ? await accessFor(req, w.device_ids ?? []) : null;
  if (!w || !access || !canSee(access, w)) { res.status(404).json({ error: 'Not found' }); return; }
  if (!canEdit(access, w)) { res.status(403).json({ error: CANT_EDIT }); return; }
  await query(`DELETE FROM maintenance_windows WHERE id = $1`, [w.id]);
  res.json({ ok: true });
});

export default router;
