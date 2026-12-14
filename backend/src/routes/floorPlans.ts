import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { roleAtLeast, roleInSite, strictId } from '../utils/siteAccess';
import { imageInfo } from '../utils/imageInfo';
import { SATELLITE_SETTING_KEY, satelliteTiles } from '../utils/satelliteImagery';

/**
 * Floor plans (Sites → a site → Floor Plans): a site's floors, each an
 * uploaded plan or a satellite view, and the devices, gateways, topology nodes,
 * neighbours and labels placed on them. Anyone who sees the site sees them;
 * operators and admins of the site change them.
 */
const router = Router();
router.use(requireAuth);

/** Largest plan accepted. */
export const MAX_FLOOR_IMAGE_BYTES = 20 * 1024 * 1024;
const PIN_KINDS = ['device', 'gateway', 'node', 'external', 'label'] as const;
type PinKind = typeof PIN_KINDS[number];
const EXTERNAL_REF = /^ext-[a-z0-9]{1,150}$/i;

interface FloorRow {
  id: number; site_id: number; name: string; position: number; kind: 'image' | 'satellite';
  image_type: string | null; image_width: number | null; image_height: number | null; has_image: boolean;
  center_lat: string | null; center_lng: string | null; zoom: string | null; version: string;
}

const roleHere = (req: Request, siteId: number) => (req.user ? roleInSite(req.user, siteId) : null);
const canWriteSite = (req: Request, siteId: number) => roleAtLeast(roleHere(req, siteId), 'operator');

/** The site in ?site_id= or the body, if it exists and the account sees it. */
async function siteOf(req: Request): Promise<number | null> {
  const id = strictId(req.query.site_id ?? (req.body as { site_id?: unknown } | undefined)?.site_id);
  if (!id || !roleHere(req, id)) return null;
  return (await queryOne(`SELECT 1 FROM sites WHERE id = $1`, [id])) ? id : null;
}

const FLOOR_COLUMNS = `id, site_id, name, position, kind, image_type, image_width, image_height, (image IS NOT NULL) AS has_image,
  center_lat, center_lng, zoom, (extract(epoch FROM updated_at) * 1000)::bigint::text AS version`;

/** A floor the account sees, by :id. */
async function floorOf(req: Request, raw: unknown): Promise<FloorRow | null> {
  const id = strictId(raw);
  if (!id) return null;
  const f = await queryOne<FloorRow>(`SELECT ${FLOOR_COLUMNS} FROM floor_plans WHERE id = $1`, [id]);
  return f && roleHere(req, f.site_id) ? f : null;
}

async function mapsEnabled(): Promise<boolean> {
  const r = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = 'maps_enabled'`);
  return r?.value !== false;
}

/** Satellite tiles for this install, or null: none set up, or maps off (Local-Only Mode). */
async function satellite() {
  if (!(await mapsEnabled())) return null;
  const r = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [SATELLITE_SETTING_KEY]);
  return satelliteTiles(r?.value);
}

const floorView = (f: FloorRow) => ({
  id: f.id, name: f.name, position: f.position, kind: f.kind,
  image: f.kind === 'image' && f.has_image ? { width: f.image_width, height: f.image_height, version: f.version } : null,
  center: f.center_lat != null && f.center_lng != null ? { lat: Number(f.center_lat), lng: Number(f.center_lng) } : null,
  zoom: f.zoom != null ? Number(f.zoom) : null,
});

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** x and y for a floor, or why not: a fraction of the plan, or longitude and latitude. */
function coordsFor(floor: Pick<FloorRow, 'kind'>, x: unknown, y: unknown): { x: number; y: number } | string {
  const nx = num(x), ny = num(y);
  if (nx === null || ny === null) return 'x and y must be numbers.';
  if (floor.kind === 'image') {
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return 'The position must be on the plan.';
  } else if (nx < -180 || nx > 180 || ny < -85 || ny > 85) {
    return 'The position must be a longitude and latitude.';
  }
  return { x: nx, y: ny };
}

const cleanName = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  return s ? s.slice(0, max) : null;
};

// GET /api/floor-plans?site_id= — the site's floors, what's on each with its
// live status, and for those who can edit, what there is to place.
router.get('/', async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  const write = canWriteSite(req, siteId);
  const site = await queryOne<{ id: number; name: string; location_lat: string | null; location_lng: string | null; map_zoom: number | null }>(
    `SELECT id, name, location_lat, location_lng, map_zoom FROM sites WHERE id = $1`, [siteId]);
  const floors = await query<FloorRow>(`SELECT ${FLOOR_COLUMNS} FROM floor_plans WHERE site_id = $1 ORDER BY position, id`, [siteId]);
  const pins = await query<{
    id: number; floor_id: number; kind: PinKind; device_id: number | null; gateway_address: string | null; node_id: number | null;
    external_ref: string | null; name: string | null; x: number; y: number;
    d_name: string | null; d_status: string | null; d_model: string | null; d_ip: string | null; d_site: number | null;
    n_name: string | null; n_kind: string | null;
  }>(
    `SELECT p.*, d.name AS d_name, d.status AS d_status, d.model AS d_model, d.ip_address AS d_ip, d.site_id AS d_site,
            n.name AS n_name, n.kind AS n_kind
       FROM floor_plan_pins p
       LEFT JOIN devices d ON d.id = p.device_id
       LEFT JOIN topology_nodes n ON n.id = p.node_id
      WHERE p.site_id = $1 ORDER BY p.id`, [siteId]);
  // Every SNMP device of the site, whatever its role (#607): an access point is what most want on a floor.
  const gateways = await query<{ address: string; name: string | null; enabled: boolean; failing: boolean; role: string }>(
    `SELECT min(address) AS address, min(name) AS name, bool_or(enabled) AS enabled, min(role) AS role,
            bool_and(last_error IS NOT NULL) AS failing
       FROM client_ip_sources WHERE site_id = $1 GROUP BY lower(address) ORDER BY 1`, [siteId]);
  const gwByAddress = new Map(gateways.map((g) => [g.address.toLowerCase(), g]));

  // A device moved to another site leaves this site's floors.
  const moved = pins.filter((p) => p.kind === 'device' && p.d_site !== siteId).map((p) => p.id);
  if (moved.length) query(`DELETE FROM floor_plan_pins WHERE id = ANY($1::int[])`, [moved]).catch(() => {});

  const pinViews = pins.filter((p) => !moved.includes(p.id)).map((p) => {
    const base = { id: p.id, floor_id: p.floor_id, kind: p.kind, x: p.x, y: p.y };
    switch (p.kind) {
      case 'device':
        return { ...base, ref: p.device_id, name: p.d_name ?? 'Device', status: p.d_status ?? 'unknown', detail: [p.d_model, p.d_ip].filter(Boolean).join(' · ') || null };
      case 'gateway': {
        const g = gwByAddress.get((p.gateway_address ?? '').toLowerCase());
        const status = !g || !g.enabled ? 'unknown' : g.failing ? 'offline' : 'online';
        return { ...base, ref: p.gateway_address, name: g?.name || p.name || p.gateway_address, status, detail: p.gateway_address, role: g?.role ?? 'gateway' };
      }
      case 'node':
        return { ...base, ref: p.node_id, name: p.n_name ?? p.name ?? 'Node', status: null, detail: p.n_kind };
      case 'external':
        return { ...base, ref: p.external_ref, name: p.name ?? p.external_ref, status: null, detail: null };
      default:
        return { ...base, ref: null, name: p.name ?? '', status: null, detail: null };
    }
  });

  let available: unknown = undefined;
  if (write) {
    const placed = (kind: PinKind, key: (p: typeof pins[number]) => string | number | null) =>
      new Map(pins.filter((p) => p.kind === kind && !moved.includes(p.id)).map((p) => [String(key(p)).toLowerCase(), p.floor_id]));
    const devPlaced = placed('device', (p) => p.device_id);
    const gwPlaced = placed('gateway', (p) => p.gateway_address);
    const nodePlaced = placed('node', (p) => p.node_id);
    const extPlaced = placed('external', (p) => p.external_ref);
    const devices = await query<{ id: number; name: string; model: string | null; ip_address: string; status: string }>(
      `SELECT id, name, model, ip_address, status FROM devices WHERE site_id = $1 ORDER BY lower(name), id`, [siteId]);
    const nodes = await query<{ id: number; name: string; kind: string }>(
      `SELECT id, name, kind FROM topology_nodes WHERE site_id = $1 ORDER BY lower(name), id`, [siteId]);
    available = {
      devices: devices.map((d) => ({ id: d.id, name: d.name, detail: [d.model, d.ip_address].filter(Boolean).join(' · '), status: d.status, floor_id: devPlaced.get(String(d.id)) ?? null })),
      gateways: gateways.map((g) => ({ address: g.address, name: g.name || g.address, role: g.role, floor_id: gwPlaced.get(g.address.toLowerCase()) ?? null })),
      nodes: nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, floor_id: nodePlaced.get(String(n.id)) ?? null })),
      // Neighbours come from the topology map; these are the ones already placed.
      externals_placed: Object.fromEntries(extPlaced),
    };
  }

  res.json({
    site: site ? {
      id: site.id, name: site.name,
      location: site.location_lat != null && site.location_lng != null ? { lat: Number(site.location_lat), lng: Number(site.location_lng) } : null,
      map_zoom: site.map_zoom,
    } : null,
    can_write: write,
    satellite: await satellite(),
    maps_enabled: await mapsEnabled(),
    floors: floors.map(floorView),
    pins: pinViews,
    ...(available ? { available } : {}),
  });
});

// POST /api/floor-plans { site_id, name, kind } — a new floor, last in the site.
router.post('/', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  const body = req.body as { name?: unknown; kind?: unknown };
  const name = cleanName(body.name, 100);
  if (!name) return res.status(400).json({ error: 'Give the floor a name.' });
  const kind = body.kind === 'satellite' ? 'satellite' : body.kind === 'image' ? 'image' : null;
  if (!kind) return res.status(400).json({ error: 'A floor is an uploaded plan (image) or a satellite view (satellite).' });
  if (kind === 'satellite' && !(await satellite())) {
    return res.status(400).json({ error: 'Satellite imagery isn’t set up. An admin can add a provider key under Settings → General.' });
  }
  // A satellite floor starts at the site's pin, when it has one.
  const site = await queryOne<{ location_lat: string | null; location_lng: string | null }>(`SELECT location_lat, location_lng FROM sites WHERE id = $1`, [siteId]);
  const start = kind === 'satellite' && site?.location_lat != null && site.location_lng != null
    ? [site.location_lat, site.location_lng, 18] : [null, null, null];
  const row = await queryOne<{ id: number }>(
    `INSERT INTO floor_plans (site_id, name, kind, position, center_lat, center_lng, zoom, created_by)
     VALUES ($1, $2, $3, COALESCE((SELECT max(position) + 1 FROM floor_plans WHERE site_id = $1), 0), $4, $5, $6, $7) RETURNING id`,
    [siteId, name, kind, ...start, req.user?.userId ?? null]);
  res.status(201).json({ id: row!.id });
});

// PUT /api/floor-plans/order { site_id, ids } — the floors in this order.
router.put('/order', requireWrite, async (req, res) => {
  const siteId = await siteOf(req);
  if (!siteId) return res.status(404).json({ error: 'Site not found' });
  if (!canWriteSite(req, siteId)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  const ids = (req.body as { ids?: unknown }).ids;
  const have = (await query<{ id: number }>(`SELECT id FROM floor_plans WHERE site_id = $1`, [siteId])).map((r) => r.id);
  if (!Array.isArray(ids) || ids.length !== have.length || !have.every((id) => ids.includes(id))) {
    return res.status(400).json({ error: 'ids must list every floor of the site once.' });
  }
  await query(
    `UPDATE floor_plans f SET position = o.pos FROM unnest($1::int[]) WITH ORDINALITY AS o(id, pos)
      WHERE f.id = o.id AND f.site_id = $2`, [ids, siteId]);
  res.json({ ok: true });
});

// PATCH /api/floor-plans/:id { name?, center?: { lat, lng }, zoom? }
router.patch('/:id', requireWrite, async (req, res) => {
  const floor = await floorOf(req, req.params.id);
  if (!floor) return res.status(404).json({ error: 'Floor not found' });
  if (!canWriteSite(req, floor.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  const body = req.body as { name?: unknown; center?: { lat?: unknown; lng?: unknown } | null; zoom?: unknown };
  const sets: string[] = []; const vals: unknown[] = [];
  if (body.name !== undefined) {
    const name = cleanName(body.name, 100);
    if (!name) return res.status(400).json({ error: 'Give the floor a name.' });
    vals.push(name); sets.push(`name = $${vals.length}`);
  }
  if (body.center !== undefined || body.zoom !== undefined) {
    if (floor.kind !== 'satellite') return res.status(400).json({ error: 'Only a satellite floor has a map view.' });
    const lat = num(body.center?.lat), lng = num(body.center?.lng), zoom = num(body.zoom);
    if (lat === null || lng === null || lat < -85 || lat > 85 || lng < -180 || lng > 180) return res.status(400).json({ error: 'center must be a latitude and longitude.' });
    if (zoom === null || zoom < 1 || zoom > 22) return res.status(400).json({ error: 'zoom must be from 1 to 22.' });
    vals.push(lat, lng, Math.round(zoom * 100) / 100);
    sets.push(`center_lat = $${vals.length - 2}`, `center_lng = $${vals.length - 1}`, `zoom = $${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  vals.push(floor.id);
  await query(`UPDATE floor_plans SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`, vals);
  res.json({ ok: true });
});

// DELETE /api/floor-plans/:id — the floor and what's placed on it.
router.delete('/:id', requireWrite, async (req, res) => {
  const floor = await floorOf(req, req.params.id);
  if (!floor) return res.status(404).json({ error: 'Floor not found' });
  if (!canWriteSite(req, floor.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  await query(`DELETE FROM floor_plans WHERE id = $1`, [floor.id]);
  res.json({ ok: true });
});

/** The raw upload, with a plain answer when it's too big. */
const rawImage = express.raw({ type: () => true, limit: MAX_FLOOR_IMAGE_BYTES });
function readImage(req: Request, res: Response, next: NextFunction) {
  rawImage(req, res, (err?: unknown) => {
    if (err) {
      const tooBig = (err as { type?: string }).type === 'entity.too.large';
      return res.status(tooBig ? 413 : 400).json({ error: tooBig ? 'The plan is too big: 20 MB at most.' : 'The upload could not be read.' });
    }
    next();
  });
}

// PUT /api/floor-plans/:id/image — the plan, as the request body (PNG or JPEG).
// Things already placed keep their place on it: positions are fractions of the plan.
router.put('/:id/image', requireWrite, readImage, async (req, res) => {
  const floor = await floorOf(req, req.params.id);
  if (!floor) return res.status(404).json({ error: 'Floor not found' });
  if (!canWriteSite(req, floor.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  if (floor.kind !== 'image') return res.status(400).json({ error: 'A satellite floor has no uploaded plan.' });
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf?.length) return res.status(400).json({ error: 'Send the plan as the request body.' });
  const info = imageInfo(buf);
  if (!info) return res.status(400).json({ error: 'The plan must be a PNG or JPEG, up to 16384 pixels on a side.' });
  await query(
    `UPDATE floor_plans SET image = $1, image_type = $2, image_width = $3, image_height = $4, updated_at = NOW() WHERE id = $5`,
    [buf, info.type, info.width, info.height, floor.id]);
  res.json({ width: info.width, height: info.height });
});

// GET /api/floor-plans/:id/image — the plan. The page asks with ?v=<version>,
// so a browser may keep it until it changes.
router.get('/:id/image', async (req, res) => {
  const floor = await floorOf(req, req.params.id);
  if (!floor) return res.status(404).json({ error: 'Floor not found' });
  const row = await queryOne<{ image: Buffer | null; image_type: string | null }>(`SELECT image, image_type FROM floor_plans WHERE id = $1`, [floor.id]);
  if (!row?.image || !row.image_type) return res.status(404).json({ error: 'This floor has no plan yet.' });
  res.setHeader('Content-Type', row.image_type);
  res.setHeader('Cache-Control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, no-cache');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.send(row.image);
});

/** One thing to place, checked against the floor's site: what it is and how it's stored. */
async function resolvePin(siteId: number, body: Record<string, unknown>):
  Promise<{ kind: PinKind; device_id?: number; gateway_address?: string; node_id?: number; external_ref?: string; name: string | null } | string> {
  const kind = body.kind as PinKind;
  if (!PIN_KINDS.includes(kind)) return 'kind must be device, gateway, node, external or label.';
  if (kind === 'device') {
    const id = strictId(body.ref);
    const d = id ? await queryOne<{ id: number }>(`SELECT id FROM devices WHERE id = $1 AND site_id = $2`, [id, siteId]) : null;
    return d ? { kind, device_id: d.id, name: null } : 'That device isn’t in this site.';
  }
  if (kind === 'gateway') {
    const address = typeof body.ref === 'string' ? body.ref.trim() : '';
    const g = address ? await queryOne<{ address: string; name: string | null }>(
      `SELECT address, name FROM client_ip_sources WHERE site_id = $1 AND lower(address) = lower($2) ORDER BY id LIMIT 1`, [siteId, address]) : null;
    return g ? { kind, gateway_address: g.address, name: g.name } : 'That gateway isn’t in this site.';
  }
  if (kind === 'node') {
    const id = strictId(body.ref);
    const n = id ? await queryOne<{ id: number; name: string }>(`SELECT id, name FROM topology_nodes WHERE id = $1 AND site_id = $2`, [id, siteId]) : null;
    return n ? { kind, node_id: n.id, name: n.name } : 'That node isn’t in this site.';
  }
  if (kind === 'external') {
    const ref = typeof body.ref === 'string' ? body.ref : '';
    if (!EXTERNAL_REF.test(ref)) return 'Not a neighbour on the topology map.';
    return { kind, external_ref: ref, name: cleanName(body.name, 255) ?? ref };
  }
  const name = cleanName(body.name, 100);
  return name ? { kind, name } : 'Give the label some text.';
}

// POST /api/floor-plans/:id/pins { kind, ref?, name?, x, y } — place something.
// Something already placed elsewhere in the site moves here.
router.post('/:id/pins', requireWrite, async (req, res) => {
  const floor = await floorOf(req, req.params.id);
  if (!floor) return res.status(404).json({ error: 'Floor not found' });
  if (!canWriteSite(req, floor.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const at = coordsFor(floor, body.x, body.y);
  if (typeof at === 'string') return res.status(400).json({ error: at });
  const p = await resolvePin(floor.site_id, body);
  if (typeof p === 'string') return res.status(400).json({ error: p });
  const conflict = p.kind === 'device' ? 'ON CONFLICT (device_id) WHERE device_id IS NOT NULL'
    : p.kind === 'gateway' ? 'ON CONFLICT (site_id, lower(gateway_address)) WHERE gateway_address IS NOT NULL'
    : p.kind === 'node' ? 'ON CONFLICT (node_id) WHERE node_id IS NOT NULL'
    : p.kind === 'external' ? 'ON CONFLICT (site_id, external_ref) WHERE external_ref IS NOT NULL' : '';
  const row = await queryOne<{ id: number }>(
    `INSERT INTO floor_plan_pins (floor_id, site_id, kind, device_id, gateway_address, node_id, external_ref, name, x, y)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ${conflict}${conflict ? ' DO UPDATE SET floor_id = EXCLUDED.floor_id, name = EXCLUDED.name, x = EXCLUDED.x, y = EXCLUDED.y, updated_at = NOW()' : ''}
     RETURNING id`,
    [floor.id, floor.site_id, p.kind, p.device_id ?? null, p.gateway_address ?? null, p.node_id ?? null, p.external_ref ?? null, p.name, at.x, at.y]);
  res.status(201).json({ id: row!.id });
});

interface PinRow { id: number; floor_id: number; site_id: number; kind: PinKind }

async function pinOf(req: Request, raw: unknown): Promise<PinRow | null> {
  const id = strictId(raw);
  if (!id) return null;
  const p = await queryOne<PinRow>(`SELECT id, floor_id, site_id, kind FROM floor_plan_pins WHERE id = $1`, [id]);
  return p && roleHere(req, p.site_id) ? p : null;
}

// PATCH /api/floor-plans/pins/:pinId { x, y, floor_id?, name? } — move it, to
// another floor of the site too, or rename a label.
router.patch('/pins/:pinId', requireWrite, async (req, res) => {
  const pin = await pinOf(req, req.params.pinId);
  if (!pin) return res.status(404).json({ error: 'Not found on any floor' });
  if (!canWriteSite(req, pin.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  const body = (req.body ?? {}) as { x?: unknown; y?: unknown; floor_id?: unknown; name?: unknown };
  const sets: string[] = []; const vals: unknown[] = [];
  if (body.x !== undefined || body.y !== undefined || body.floor_id !== undefined) {
    const target = body.floor_id !== undefined ? await floorOf(req, body.floor_id) : await queryOne<FloorRow>(`SELECT ${FLOOR_COLUMNS} FROM floor_plans WHERE id = $1`, [pin.floor_id]);
    if (!target || target.site_id !== pin.site_id) return res.status(400).json({ error: 'That floor isn’t in this site.' });
    const at = coordsFor(target, body.x, body.y);
    if (typeof at === 'string') return res.status(400).json({ error: at });
    vals.push(target.id, at.x, at.y);
    sets.push(`floor_id = $${vals.length - 2}`, `x = $${vals.length - 1}`, `y = $${vals.length}`);
  }
  if (body.name !== undefined) {
    if (pin.kind !== 'label') return res.status(400).json({ error: 'Only a label can be renamed here.' });
    const name = cleanName(body.name, 100);
    if (!name) return res.status(400).json({ error: 'Give the label some text.' });
    vals.push(name); sets.push(`name = $${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change.' });
  vals.push(pin.id);
  await query(`UPDATE floor_plan_pins SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`, vals);
  res.json({ ok: true });
});

// DELETE /api/floor-plans/pins/:pinId — take it off the floor.
router.delete('/pins/:pinId', requireWrite, async (req, res) => {
  const pin = await pinOf(req, req.params.pinId);
  if (!pin) return res.status(404).json({ error: 'Not found on any floor' });
  if (!canWriteSite(req, pin.site_id)) return res.status(403).json({ error: 'Floor plans need the operator role on the site.' });
  await query(`DELETE FROM floor_plan_pins WHERE id = $1`, [pin.id]);
  res.json({ ok: true });
});

export default router;
