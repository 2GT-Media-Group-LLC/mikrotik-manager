import { Router } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { query, queryOne } from '../config/database';
import { bridgeName, tagColor } from '../utils/portTags';

/**
 * Bridge colors (#642): a color picked for a bridge name, shown for it on
 * every device's faceplate in Bridges mode. A bridge without one keeps the
 * color worked out from its name. Kept in the manager only; nothing reaches a
 * router. The name travels in the body or the query string, not the path, as
 * a bridge name may hold a slash.
 */
const router = Router();
router.use(requireAuth);

/** GET /api/bridge-colors: { colors: { "bridge": "#38bdf8", ... } } */
router.get('/', async (_req, res) => {
  const rows = await query<{ name: string; color: string }>(`SELECT name, color FROM bridge_colors ORDER BY name`);
  res.json({ colors: Object.fromEntries(rows.map((r) => [r.name, r.color])) });
});

/** PUT /api/bridge-colors { name, color } */
router.put('/', requireWrite, async (req, res) => {
  const name = bridgeName(req.body?.name);
  if (typeof name !== 'string') return res.status(400).json(name);
  const c = tagColor(req.body?.color);
  if (typeof c !== 'string') return res.status(400).json({ error: 'A bridge color is #rrggbb.' });
  const row = await queryOne<{ name: string; color: string }>(
    `INSERT INTO bridge_colors (name, color) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET color = EXCLUDED.color RETURNING name, color`, [name, c]);
  return res.json(row);
});

/** DELETE /api/bridge-colors?name=bridge: back to the color worked out from the name. */
router.delete('/', requireWrite, async (req, res) => {
  const name = bridgeName(req.query.name);
  if (typeof name !== 'string') return res.status(400).json(name);
  await query(`DELETE FROM bridge_colors WHERE name = $1`, [name]);
  return res.status(204).end();
});

export default router;
