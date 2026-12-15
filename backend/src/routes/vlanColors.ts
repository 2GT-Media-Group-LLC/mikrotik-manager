import { Router } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { query, queryOne } from '../config/database';
import { tagColor, vlanId } from '../utils/portTags';

/**
 * VLAN colors (#590): a color picked for a VLAN ID, shown for it on every
 * device's faceplate. A VLAN without one keeps the color worked out from its
 * ID. Kept in the manager only; nothing reaches a router.
 */
const router = Router();
router.use(requireAuth);

/** GET /api/vlan-colors — { colors: { "20": "#38bdf8", ... } } */
router.get('/', async (_req, res) => {
  const rows = await query<{ vlan_id: number; color: string }>(`SELECT vlan_id, color FROM vlan_colors ORDER BY vlan_id`);
  res.json({ colors: Object.fromEntries(rows.map((r) => [String(r.vlan_id), r.color])) });
});

/** PUT /api/vlan-colors/:vlan { color } */
router.put('/:vlan', requireWrite, async (req, res) => {
  const id = vlanId(req.params.vlan);
  if (typeof id !== 'number') return res.status(400).json(id);
  const c = tagColor(req.body?.color);
  if (typeof c !== 'string') return res.status(400).json({ error: 'A VLAN color is #rrggbb.' });
  const row = await queryOne<{ vlan_id: number; color: string }>(
    `INSERT INTO vlan_colors (vlan_id, color) VALUES ($1, $2)
     ON CONFLICT (vlan_id) DO UPDATE SET color = EXCLUDED.color RETURNING vlan_id, color`, [id, c]);
  return res.json(row);
});

/** DELETE /api/vlan-colors/:vlan — back to the color worked out from the ID. */
router.delete('/:vlan', requireWrite, async (req, res) => {
  const id = vlanId(req.params.vlan);
  if (typeof id !== 'number') return res.status(400).json(id);
  await query(`DELETE FROM vlan_colors WHERE vlan_id = $1`, [id]);
  return res.status(204).end();
});

export default router;
