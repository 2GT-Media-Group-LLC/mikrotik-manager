import { Router } from 'express';
import { requireAuth, requireWrite, fleetOnly } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteScopeDevices } from '../utils/siteScope';
import { deviceSiteAccess, deviceIdQuery, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import type { PlannedChange } from '../services/changeGuard/analyzeChange';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { settleWithConcurrency, FLEET_ACTION_CONCURRENCY } from '../utils/concurrency';
import { parseHorizon, isolationPlan, vlanAccessPorts } from '../utils/clientIsolation';
import { vlanId } from '../utils/portTags';
import { deviceWaysUp } from '../services/topology/wayUp';

/**
 * Client isolation (#590): every port with a tag, or every access port whose
 * untagged VLAN is a given one, gets the same bridge horizon, so clients on
 * those ports reach the uplink but not each other. The setting lives on the
 * tag or the VLAN; it's written one device at a time, under Change Guard
 * (utils/clientIsolation.ts).
 *
 * A tag's or VLAN's setting is shared by every site, so only fleet accounts
 * change it; writing it to a device is checked per device.
 */
const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface TagRow { id: number; name: string; color: string; isolation_horizon: string | null; isolation_on: boolean }
interface VlanRow { vlan_id: number; isolation_horizon: string | null; isolation_on: boolean }

/** What's isolated: a tag's ports, or a VLAN's access ports. */
type Subject = { label: string; horizon: number | null; on: boolean } & ({ tag: TagRow } | { vlan: VlanRow });
const fromTag = (tag: TagRow): Subject => ({ tag, label: tag.name, horizon: tag.isolation_horizon ? Number(tag.isolation_horizon) : null, on: tag.isolation_on });
const fromVlan = (vlan: VlanRow): Subject => ({ vlan, label: `VLAN ${vlan.vlan_id}`, horizon: vlan.isolation_horizon ? Number(vlan.isolation_horizon) : null, on: vlan.isolation_on });

const vlanOf = (raw: unknown) => {
  const id = vlanId(raw);
  return typeof id === 'number'
    ? queryOne<VlanRow>(`SELECT vlan_id, isolation_horizon::text, isolation_on FROM vlan_isolation WHERE vlan_id = $1`, [id])
    : Promise.resolve(null);
};

/** The tag or VLAN a request names (?tag= or ?vlan=, or the same in the body). */
async function subjectOf(req: import('express').Request): Promise<Subject | null> {
  const tag = req.query.tag ?? req.body?.tag;
  if (tag !== undefined) { const t = await tagOf(tag); return t ? fromTag(t) : null; }
  const v = await vlanOf(req.query.vlan ?? req.body?.vlan);
  return v ? fromVlan(v) : null;
}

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

/**
 * The devices in view with access ports in a VLAN, from the last poll: which
 * to read. What's on them now is read from each device.
 */
async function vlanDevices(req: import('express').Request, vlans: number[]) {
  const f = siteScopeDevices(activeSite(req), 'd');
  return query<{ vlan_id: number; device_id: number; name: string; status: string; ports: number }>(
    `SELECT e.pvid AS vlan_id, d.id AS device_id, d.name, d.status, count(*)::int AS ports
       FROM bridge_vlan_entries e JOIN devices d ON d.id = e.device_id
      WHERE e.pvid = ANY($1::int[]) AND NOT e.tagged ${f ? `AND ${f}` : ''}
      GROUP BY e.pvid, d.id ORDER BY lower(d.name)`, [vlans]);
}

/** GET /api/client-isolation — every tag and isolated VLAN, its setting, and how many devices and ports it covers here. */
router.get('/', async (req, res) => {
  const [tags, rows, vlans] = await Promise.all([
    query<TagRow>(`SELECT id, name, color, isolation_horizon::text, isolation_on FROM port_tags ORDER BY lower(name)`),
    taggedPorts(req, null),
    query<VlanRow>(`SELECT vlan_id, isolation_horizon::text, isolation_on FROM vlan_isolation ORDER BY vlan_id`),
  ]);
  const vrows = vlans.length ? await vlanDevices(req, vlans.map((v) => v.vlan_id)) : [];
  res.json({
    tags: tags.map((t) => {
      const mine = rows.filter((r) => r.tag_id === t.id);
      return { ...t, devices: mine.length, ports: mine.reduce((n, r) => n + r.ports.length, 0) };
    }),
    vlans: vlans.map((v) => {
      const mine = vrows.filter((r) => r.vlan_id === v.vlan_id);
      return { ...v, devices: mine.length, ports: mine.reduce((n, r) => n + r.ports, 0) };
    }),
  });
});

/** The horizon and on/off a PUT asks for, against the current horizon. */
function settingOf(body: Record<string, unknown> | undefined, current: string | null, what: string):
  { on: boolean; horizon: number | null } | { error: string } {
  const on = body?.on === true;
  const h = parseHorizon(body?.horizon);
  if (!h.ok) return { error: h.error };
  if (on && h.value === null) return { error: `Give the horizon number the ${what} share, such as 1.` };
  // Turned off without a number: keep the old one, so its ports can be cleared.
  return { on, horizon: h.value ?? (current ? Number(current) : null) };
}

/** PUT /api/client-isolation/tags/:id { on, horizon } — the tag's setting; nothing is written to devices yet. */
router.put('/tags/:id', requireWrite, fleetOnly, async (req, res) => {
  const tag = await tagOf(req.params.id);
  if (!tag) return res.status(404).json({ error: 'Tag not found' });
  const set = settingOf(req.body, tag.isolation_horizon, 'tagged ports');
  if ('error' in set) return res.status(400).json(set);
  const row = await queryOne<TagRow>(
    `UPDATE port_tags SET isolation_on = $2, isolation_horizon = $3 WHERE id = $1
     RETURNING id, name, color, isolation_horizon::text, isolation_on`, [tag.id, set.on, set.horizon]);
  res.json(row);
});

/** PUT /api/client-isolation/vlans/:vlan { on, horizon } — adds the VLAN or changes its setting; nothing is written to devices yet. */
router.put('/vlans/:vlan', requireWrite, fleetOnly, async (req, res) => {
  const id = vlanId(req.params.vlan);
  if (typeof id !== 'number') return res.status(400).json(id);
  const current = await vlanOf(id);
  const set = settingOf(req.body, current?.isolation_horizon ?? null, 'VLAN\'s access ports');
  if ('error' in set) return res.status(400).json(set);
  const row = await queryOne<VlanRow>(
    `INSERT INTO vlan_isolation (vlan_id, isolation_on, isolation_horizon) VALUES ($1, $2, $3)
     ON CONFLICT (vlan_id) DO UPDATE SET isolation_on = EXCLUDED.isolation_on, isolation_horizon = EXCLUDED.isolation_horizon
     RETURNING vlan_id, isolation_horizon::text, isolation_on`, [id, set.on, set.horizon]);
  res.json(row);
});

/** DELETE /api/client-isolation/vlans/:vlan — takes a VLAN off the list once its isolation is off. */
router.delete('/vlans/:vlan', requireWrite, fleetOnly, async (req, res) => {
  const v = await vlanOf(req.params.vlan);
  if (!v) return res.status(404).json({ error: 'That VLAN is not on the list.' });
  if (v.isolation_on) return res.status(409).json({ error: `Turn isolation off for VLAN ${v.vlan_id} and apply it before removing it.` });
  await query(`DELETE FROM vlan_isolation WHERE vlan_id = $1`, [v.vlan_id]);
  return res.status(204).end();
});

/** Each device's way up (the port towards its upstream device), by device id. */
async function wayUpPorts(deviceIds: number[]): Promise<Map<number, string[]>> {
  const ids = deviceIds.filter((n) => Number.isInteger(n));
  if (!ids.length) return new Map();
  const ways = (await deviceWaysUp(`d.id IN (${ids.join(',')})`)).filter((w) => w.viaLinkId != null);
  if (!ways.length) return new Map();
  const links = await query<{ id: number; from_interface: string | null }>(
    `SELECT id, from_interface FROM topology_links WHERE id = ANY($1::int[])`, [ways.map((w) => w.viaLinkId)]);
  const out = new Map<number, string[]>();
  for (const w of ways) {
    const iface = links.find((l) => l.id === w.viaLinkId)?.from_interface;
    if (iface) out.set(w.deviceId, iface.split(',').map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

/**
 * One device read now, against the subject: a tag's ports as given, or the
 * VLAN's access ports as the device has them, leaving its way up alone (on a
 * simple switch the uplink can be an access port of the same VLAN, and with
 * the horizon on it the clients would lose the gateway).
 */
async function readPlan(device: DeviceRow, subject: Subject, tagged: string[], wayUp: string[] = []) {
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    const detail = await c.getBridgesDetail();
    if ('tag' in subject) return isolationPlan(tagged, detail.ports, subject.horizon, subject.on);
    const ports = vlanAccessPorts(detail.bridges, detail.ports, detail.vlans, subject.vlan.vlan_id);
    const skips = new Map(wayUp.filter((p) => ports.includes(p)).map((p) => [p, 'the way up, left alone'] as [string, string]));
    return isolationPlan(ports, detail.ports, subject.horizon, subject.on, skips);
  } finally {
    c.disconnect();
  }
}

/** GET /api/client-isolation/plan?tag= or ?vlan= — each device it covers, read now: its ports and what changes. */
router.get('/plan', async (req, res) => {
  const subject = await subjectOf(req);
  if (!subject) return res.status(404).json({ error: req.query.tag !== undefined ? 'Tag not found' : 'That VLAN is not on the list.' });
  const rows: { device_id: number; name: string; status: string; ports: string[] }[] = 'tag' in subject
    ? await taggedPorts(req, subject.tag.id)
    : (await vlanDevices(req, [subject.vlan.vlan_id])).map((r) => ({ ...r, ports: [] }));
  const ways = 'vlan' in subject ? await wayUpPorts(rows.map((r) => r.device_id)) : new Map<number, string[]>();
  const devices = rows.length
    ? await query<DeviceRow>(`SELECT * FROM devices WHERE id = ANY($1::int[])`, [rows.map((r) => r.device_id)])
    : [];
  const settled = await settleWithConcurrency(rows, FLEET_ACTION_CONCURRENCY, async (r) => {
    const base = { id: r.device_id, name: r.name, status: r.status };
    const dev = devices.find((d) => d.id === r.device_id);
    if (!dev || r.status !== 'online') return { ...base, error: 'Offline.', ports: r.ports.map((name) => ({ name })) };
    try {
      return { ...base, ports: await readPlan(dev, subject, r.ports, ways.get(r.device_id)) };
    } catch (err) {
      return { ...base, error: (err as Error).message, ports: r.ports.map((name) => ({ name })) };
    }
  });
  res.json({ devices: settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])) });
});

/** POST /api/client-isolation/apply?deviceId=&tag= (or &vlan=) — bring one device's ports in line. Under Change Guard, and previewable. */
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const subject = await subjectOf(req);
  if (!subject) return res.status(404).json({ error: (req.query.tag ?? req.body?.tag) !== undefined ? 'Tag not found' : 'That VLAN is not on the list.' });
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  let tagged: string[] = [];
  if ('tag' in subject) {
    tagged = (await query<{ interface: string }>(
      `SELECT interface FROM port_tag_assignments WHERE tag_id = $1 AND device_id = $2`, [subject.tag.id, deviceId])).map((r) => r.interface);
    if (!tagged.length) return res.status(400).json({ error: `No port on ${device.name} has the ${subject.label} tag.` });
  }
  const wayUp = 'vlan' in subject ? (await wayUpPorts([deviceId])).get(deviceId) : undefined;
  let plan;
  try {
    plan = await readPlan(device, subject, tagged, wayUp);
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
      kind: 'bridge-port.set', summary: `Client isolation (${subject.label}) on ${device.name}: ${what}`,
      change: changes.length === 1 ? changes[0] : { kind: 'batch', changes },
    },
    async (c) => {
      const done: string[] = [];
      for (const [h, names] of groups) done.push(...(await c.setBridgePortsHorizon(names, h)).set);
      return { message: `${device.name}: ${subject.on ? 'isolated' : 'isolation removed from'} ${done.join(', ')}.`, ports: done };
    },
    async (c) => { await c.collectInterfaces(); });
});

export default router;
