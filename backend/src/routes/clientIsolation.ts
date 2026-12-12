import { Router } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteScopeDevices } from '../utils/siteScope';
import { deviceSiteAccess, deviceIdQuery, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import type { PlannedChange } from '../services/changeGuard/analyzeChange';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { settleWithConcurrency, FLEET_ACTION_CONCURRENCY } from '../utils/concurrency';
import { parseHorizon, isolationPlan } from '../utils/clientIsolation';

/**
 * Client isolation by port tag (#590): every port with a tag gets the same
 * bridge horizon, so clients on those ports reach the uplink but not each
 * other. The setting lives on the tag; it's written one device at a time,
 * under Change Guard (utils/clientIsolation.ts).
 */
const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface TagRow { id: number; name: string; color: string; isolation_horizon: string | null; isolation_on: boolean }

const tagOf = (id: unknown) => {
  const n = strictId(id);
  return n ? queryOne<TagRow>(`SELECT id, name, color, isolation_horizon::text, isolation_on FROM port_tags WHERE id = $1`, [n]) : Promise.resolve(null);
};

/** The tagged ports of each device in view, for one tag or all. */
async function taggedPorts(req: import('express').Request, tagId: number | null) {
  const f = siteScopeDevices(activeSite(req), 'd');
  return query<{ tag_id: number; device_id: number; name: string; status: string; site_id: number | null; ports: string[] }>(
    `SELECT a.tag_id, d.id AS device_id, d.name, d.status, d.site_id, array_agg(a.interface ORDER BY a.interface) AS ports
       FROM port_tag_assignments a JOIN devices d ON d.id = a.device_id
      WHERE ${tagId ? 'a.tag_id = $1' : 'TRUE'} ${f ? `AND ${f}` : ''}
      GROUP BY a.tag_id, d.id ORDER BY lower(d.name)`, tagId ? [tagId] : []);
}

/** GET /api/client-isolation — every tag, its isolation setting, and how many devices and ports carry it here. */
router.get('/', async (req, res) => {
  const [tags, rows] = await Promise.all([
    query<TagRow>(`SELECT id, name, color, isolation_horizon::text, isolation_on FROM port_tags ORDER BY lower(name)`),
    taggedPorts(req, null),
  ]);
  res.json({
    tags: tags.map((t) => {
      const mine = rows.filter((r) => r.tag_id === t.id);
      return { ...t, devices: mine.length, ports: mine.reduce((n, r) => n + r.ports.length, 0) };
    }),
  });
});

/** PUT /api/client-isolation/tags/:id { on, horizon } — the tag's setting; nothing is written to devices yet. */
router.put('/tags/:id', requireWrite, async (req, res) => {
  const tag = await tagOf(req.params.id);
  if (!tag) return res.status(404).json({ error: 'Tag not found' });
  const on = req.body?.on === true;
  const h = parseHorizon(req.body?.horizon);
  if (!h.ok) return res.status(400).json({ error: h.error });
  if (on && h.value === null) return res.status(400).json({ error: 'Give the horizon number the tagged ports share, such as 1.' });
  // Turned off without a number: keep the old one, so its ports can be cleared.
  const horizon = h.value ?? (tag.isolation_horizon ? Number(tag.isolation_horizon) : null);
  const row = await queryOne<TagRow>(
    `UPDATE port_tags SET isolation_on = $2, isolation_horizon = $3 WHERE id = $1
     RETURNING id, name, color, isolation_horizon::text, isolation_on`, [tag.id, on, horizon]);
  res.json(row);
});

async function readPlan(device: DeviceRow, ports: string[], tag: TagRow) {
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    const detail = await c.getBridgesDetail();
    return isolationPlan(ports, detail.ports, tag.isolation_horizon ? Number(tag.isolation_horizon) : null, tag.isolation_on);
  } finally {
    c.disconnect();
  }
}

/** GET /api/client-isolation/plan?tag= — each device carrying the tag, read now: its tagged ports and what changes. */
router.get('/plan', async (req, res) => {
  const tag = await tagOf(req.query.tag);
  if (!tag) return res.status(404).json({ error: 'Tag not found' });
  const rows = await taggedPorts(req, tag.id);
  const devices = rows.length
    ? await query<DeviceRow>(`SELECT * FROM devices WHERE id = ANY($1::int[])`, [rows.map((r) => r.device_id)])
    : [];
  const settled = await settleWithConcurrency(rows, FLEET_ACTION_CONCURRENCY, async (r) => {
    const base = { id: r.device_id, name: r.name, status: r.status };
    const dev = devices.find((d) => d.id === r.device_id);
    if (!dev || r.status !== 'online') return { ...base, error: 'Offline.', ports: r.ports.map((name) => ({ name })) };
    try {
      return { ...base, ports: await readPlan(dev, r.ports, tag) };
    } catch (err) {
      return { ...base, error: (err as Error).message, ports: r.ports.map((name) => ({ name })) };
    }
  });
  res.json({ tag, devices: settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])) });
});

/** POST /api/client-isolation/apply?deviceId=&tag= — bring one device's tagged ports in line. Under Change Guard, and previewable. */
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const tag = await tagOf(req.query.tag ?? req.body?.tag);
  if (!tag) return res.status(404).json({ error: 'Tag not found' });
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const tagged = (await query<{ interface: string }>(
    `SELECT interface FROM port_tag_assignments WHERE tag_id = $1 AND device_id = $2`, [tag.id, deviceId])).map((r) => r.interface);
  if (!tagged.length) return res.status(400).json({ error: `No port on ${device.name} has the ${tag.name} tag.` });
  let plan;
  try {
    plan = await readPlan(device, tagged, tag);
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${device.name}'s bridge ports: ${(err as Error).message}` });
  }
  const todo = plan.filter((p) => p.change);
  if (!todo.length) return res.json({ message: `${device.name} already matches.`, ports: [] });
  // Grouped by the horizon each gets: one value on, none when clearing.
  const groups = new Map<string, string[]>();
  for (const p of todo) groups.set(p.wanted ?? 'none', [...(groups.get(p.wanted ?? 'none') ?? []), p.name]);
  const changes: PlannedChange[] = todo.map((p) => ({
    kind: 'path-object.change', name: p.name,
    what: p.wanted ? `Setting the port's horizon to ${p.wanted}` : 'Removing the port\'s horizon',
  }));
  const what = [...groups].map(([h, names]) => `${names.join(', ')}: horizon ${h}`).join('; ');
  await withGuardedChange(deviceId, req, res,
    {
      kind: 'bridge-port.set', summary: `Client isolation (${tag.name}) on ${device.name}: ${what}`,
      change: changes.length === 1 ? changes[0] : { kind: 'batch', changes },
    },
    async (c) => {
      const done: string[] = [];
      for (const [h, names] of groups) done.push(...(await c.setBridgePortsHorizon(names, h)).set);
      return { message: `${device.name}: ${tag.isolation_on ? 'isolated' : 'isolation removed from'} ${done.join(', ')}.`, ports: done };
    },
    async (c) => { await c.collectInterfaces(); });
});

export default router;
