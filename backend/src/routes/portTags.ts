import { Router } from 'express';
import { requireAuth, requireWrite, fleetOnly } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { siteScopeDevices } from '../utils/siteScope';
import { query, queryOne } from '../config/database';
import { tagName, tagColor, nextTagColor, TAG_PALETTE } from '../utils/portTags';

/**
 * Port tags (#590): the fleet's list of tags, each a name and a color. They
 * live in the manager only; which ports carry them is set per device
 * (PUT /api/devices/:id/port-tags).
 *
 * Any operator may add a tag, but renaming, recoloring or deleting one changes
 * it on every site's ports, so only fleet accounts may.
 */
const router = Router();
router.use(requireAuth);

const isUnique = (err: unknown) => (err as { code?: string })?.code === '23505';

/** GET /api/port-tags — every tag, with how many ports in view carry it, and the palette. */
router.get('/', async (req, res) => {
  const f = siteScopeDevices(activeSite(req), 'd');
  const tags = await query<{ id: number; name: string; color: string; ports: number }>(
    `SELECT t.id, t.name, t.color, COUNT(d.id)::int AS ports
       FROM port_tags t
       LEFT JOIN port_tag_assignments a ON a.tag_id = t.id
       LEFT JOIN devices d ON d.id = a.device_id${f ? ` AND ${f}` : ''}
      GROUP BY t.id ORDER BY lower(t.name)`
  );
  res.json({ tags, palette: TAG_PALETTE });
});

/** POST /api/port-tags { name, color? } */
router.post('/', requireWrite, async (req, res) => {
  const name = tagName(req.body?.name);
  if (typeof name !== 'string') return res.status(400).json(name);
  let color: string;
  if (req.body?.color === undefined || req.body?.color === '') {
    const used = await query<{ color: string }>(`SELECT color FROM port_tags`);
    color = nextTagColor(used.map((u) => u.color));
  } else {
    const c = tagColor(req.body.color);
    if (typeof c !== 'string') return res.status(400).json(c);
    color = c;
  }
  try {
    const row = await queryOne(`INSERT INTO port_tags (name, color) VALUES ($1, $2) RETURNING id, name, color`, [name, color]);
    return res.status(201).json({ ...row, ports: 0 });
  } catch (err) {
    if (isUnique(err)) return res.status(409).json({ error: `There's already a tag called ${name}.` });
    throw err;
  }
});

/** PUT /api/port-tags/:id { name?, color? } */
router.put('/:id', requireWrite, fleetOnly, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Not a tag id' });
  const sets: string[] = [];
  const vals: unknown[] = [];
  let newName = '';
  if (req.body?.name !== undefined) {
    const n = tagName(req.body.name);
    if (typeof n !== 'string') return res.status(400).json(n);
    newName = n;
    vals.push(n); sets.push(`name = $${vals.length}`);
  }
  if (req.body?.color !== undefined) {
    const c = tagColor(req.body.color);
    if (typeof c !== 'string') return res.status(400).json(c);
    vals.push(c); sets.push(`color = $${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  vals.push(id);
  try {
    const row = await queryOne(`UPDATE port_tags SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id, name, color`, vals);
    if (!row) return res.status(404).json({ error: 'Tag not found' });
    return res.json(row);
  } catch (err) {
    if (isUnique(err)) return res.status(409).json({ error: `There's already a tag called ${newName}.` });
    throw err;
  }
});

/** DELETE /api/port-tags/:id — the tag and every port's use of it. */
router.delete('/:id', requireWrite, fleetOnly, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Not a tag id' });
  const rows = await query(`DELETE FROM port_tags WHERE id = $1 RETURNING id`, [id]);
  if (!rows.length) return res.status(404).json({ error: 'Tag not found' });
  return res.status(204).end();
});

export default router;
