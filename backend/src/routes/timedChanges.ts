/**
 * Timed changes (#580): the list, and moving, cancelling or changing one back
 * now. They're made by the port VLAN route (PUT /api/devices/:id/ports/:name/vlan
 * with revert_at); see services/TimedChangeService.
 */
import { Router, type Request, type Response } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { siteScopeByDevice } from '../utils/siteScope';
import { roleOnDevice, roleAtLeast, strictId } from '../utils/siteAccess';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { tryDeviceLock } from '../services/changeGuard/deviceLock';
import {
  parseRevertAt, reschedule, cancel, changeBackNow, finishChangeBack, plannedChangeBack, CHANGE_BACK_FROM, type TimedChangeRow,
} from '../services/TimedChangeService';

const router = Router();
router.use(requireAuth);

// GET /api/timed-changes?deviceId=&status=open|all
router.get('/', async (req, res) => {
  const where: string[] = [];
  const params: unknown[] = [];
  const scope = siteScopeByDevice(activeSite(req), 'tc.device_id');
  if (scope) where.push(scope);
  if (req.query.deviceId !== undefined) {
    const id = strictId(req.query.deviceId);
    if (id === null) return res.status(400).json({ error: 'deviceId must be a device id' });
    params.push(id);
    where.push(`tc.device_id = $${params.length}`);
  }
  if (req.query.status === 'open') where.push(`tc.status = 'scheduled'`);
  const rows = await query(
    `SELECT tc.id, tc.device_id, d.name AS device_name, d.site_id, s.name AS site_name, tc.kind, tc.port, tc.summary,
            tc.revert_at, tc.status, tc.message, tc.created_by, tc.created_at, tc.checked_at, tc.finished_at
       FROM timed_changes tc
       JOIN devices d ON d.id = tc.device_id
       LEFT JOIN sites s ON s.id = d.site_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY (tc.status = 'scheduled') DESC,
               CASE WHEN tc.status = 'scheduled' THEN tc.revert_at END ASC,
               COALESCE(tc.finished_at, tc.created_at) DESC
      LIMIT 300`, params);
  return res.json(rows);
});

/** The timed change, if the account may change its switch; otherwise answers and returns null. */
async function writable(req: Request, res: Response, statuses: readonly string[] = ['scheduled']): Promise<TimedChangeRow | null> {
  const id = strictId(req.params.id);
  const row = id === null ? null : await queryOne<TimedChangeRow>(`SELECT * FROM timed_changes WHERE id = $1`, [id]);
  const role = row ? await roleOnDevice(req.user!, row.device_id) : null;
  if (!row || !role) { res.status(404).json({ error: 'Timed change not found' }); return null; }
  if (!roleAtLeast(role, 'operator')) { res.status(403).json({ error: 'Write access denied for viewer role' }); return null; }
  if (!statuses.includes(row.status)) { res.status(409).json({ error: 'That timed change has already finished.' }); return null; }
  return row;
}

async function onDevice<T>(row: TimedChangeRow, res: Response, fn: (c: DeviceCollector) => Promise<T>): Promise<T | undefined> {
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [row.device_id]);
  if (!device) { res.status(404).json({ error: 'Device not found' }); return undefined; }
  // Not while a protected change is open on the switch: its undo would put the entry back.
  const unlock = await tryDeviceLock(row.device_id);
  if (!unlock) { res.status(409).json({ error: 'Another change is in progress on this switch. Try again in a few minutes.' }); return undefined; }
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    return await fn(c);
  } catch (err) {
    res.status(502).json({ error: `Couldn't change it on the switch: ${(err as Error).message}` });
    return undefined;
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
    unlock();
  }
}

// PATCH /api/timed-changes/:id { revert_at } — move the change-back time.
router.patch('/:id', async (req, res) => {
  const row = await writable(req, res);
  if (!row) return;
  const parsed = parseRevertAt(req.body?.revert_at);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const note = await onDevice(row, res, (c) => reschedule(c, row, parsed.at));
  if (note === undefined) return;
  return res.json({ message: 'Change-back time moved.', note });
});

// POST /api/timed-changes/:id/cancel — the port keeps its current settings.
router.post('/:id/cancel', async (req, res) => {
  const row = await writable(req, res);
  if (!row) return;
  const done = await onDevice(row, res, async (c) => { await cancel(c, row, req.user!.username); return true; });
  if (!done) return;
  return res.json({ message: 'Cancelled. The port keeps its current settings.' });
});

// POST /api/timed-changes/:id/change-back — now, under Change Guard.
router.post('/:id/change-back', async (req, res) => {
  const row = await writable(req, res, CHANGE_BACK_FROM);
  if (!row) return;
  await withGuardedChange(row.device_id, req, res,
    { kind: 'port.vlan', summary: `Change ${row.port} back now (timed change ${row.id})`, change: plannedChangeBack(row) },
    (c) => c.asOneChange(() => changeBackNow(c, row, req.user!.username)),
    async (c) => { await c.collectVlans(); },
    {
      commit: async ({ stands }, result) => {
        if (stands && result) { await finishChangeBack(row, result); return undefined; }
        return { ok: false, message: `${row.port} may not have changed back: the switch is, or may be, restoring itself. The timed change stays as it was. Look at the port in a few minutes.` };
      },
    });
});

/**
 * Finished timed changes, whose history can be deleted (#700). The switch has
 * nothing left for any of them: the entry removes itself and its script when
 * it runs, and cancel, missed and removed take both away. So deleting only
 * drops MikroMan's record; the switch isn't contacted.
 */
export const FINISHED = ['done', 'failed', 'missed', 'cancelled', 'removed'] as const;

// DELETE /api/timed-changes/:id — drop a finished one from the history.
router.delete('/:id', async (req, res) => {
  const row = await writable(req, res, [...FINISHED, 'scheduled']);
  if (!row) return;
  if (row.status === 'scheduled') {
    return res.status(409).json({ error: 'It is still set to change back. Cancel it first, or wait until it has run.' });
  }
  await query(`DELETE FROM timed_changes WHERE id = $1 AND status = ANY($2::text[])`, [row.id, [...FINISHED]]);
  return res.json({ message: 'Removed from the history. Nothing was changed on the switch.' });
});

// POST /api/timed-changes/clear-finished { deviceId? } — every finished one the account may change.
router.post('/clear-finished', async (req, res) => {
  const params: unknown[] = [[...FINISHED]];
  const where = ['tc.status = ANY($1::text[])'];
  const scope = siteScopeByDevice(activeSite(req), 'tc.device_id');
  if (scope) where.push(scope);
  if (req.body?.deviceId !== undefined) {
    const id = strictId(req.body.deviceId);
    if (id === null) return res.status(400).json({ error: 'deviceId must be a device id' });
    params.push(id);
    where.push(`tc.device_id = $${params.length}`);
  }
  const rows = await query<{ id: number; device_id: number }>(
    `SELECT tc.id, tc.device_id FROM timed_changes tc WHERE ${where.join(' AND ')}`, params);
  // Per device, as for every other timed-change write: a viewer's rows stay.
  const allowed = new Map<number, boolean>();
  for (const d of new Set(rows.map((r) => r.device_id))) {
    const role = await roleOnDevice(req.user!, d);
    allowed.set(d, !!role && roleAtLeast(role, 'operator'));
  }
  const ids = rows.filter((r) => allowed.get(r.device_id)).map((r) => r.id);
  if (ids.length) {
    await query(`DELETE FROM timed_changes WHERE id = ANY($1::int[]) AND status = ANY($2::text[])`, [ids, [...FINISHED]]);
  }
  const skipped = rows.length - ids.length;
  return res.json({
    removed: ids.length,
    skipped,
    message: `${ids.length} finished timed change${ids.length === 1 ? '' : 's'} removed from the history.`
      + (skipped ? ` ${skipped} on switches you can only view were left.` : ''),
  });
});

export default router;
