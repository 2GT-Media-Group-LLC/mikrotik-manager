/**
 * Support files (#483): make one on a device and collect it. The browser
 * decodes it; a file someone already has is opened in the browser and never
 * sent here.
 *
 * A support file describes the whole router, so making and collecting one
 * takes the admin role in the device's site (or a fleet admin).
 */
import { Router } from 'express';
import { queryOne } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { roleOnDevice } from '../utils/siteAccess';
import { startSupportFile, supportFileStatus, takeSupportFile } from '../services/supportFile';

const router = Router();
router.use(requireAuth);

async function adminOnDevice(req: Parameters<Parameters<typeof router.get>[1]>[0]): Promise<number | null> {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return (await roleOnDevice(req.user!, id)) === 'admin' ? id : null;
}

// POST /api/support-files/devices/:id — start making one.
router.post('/devices/:id', async (req, res) => {
  const id = await adminOnDevice(req);
  if (id == null) return res.status(404).json({ error: 'Device not found, or making support files needs the admin role in its site.' });
  try {
    res.status(202).json(await startSupportFile(id));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/support-files/devices/:id — how it's going.
router.get('/devices/:id', async (req, res) => {
  const id = await adminOnDevice(req);
  if (id == null) return res.status(404).json({ error: 'Device not found' });
  res.json(supportFileStatus(id));
});

// GET /api/support-files/devices/:id/file — the finished file, once.
router.get('/devices/:id/file', async (req, res) => {
  const id = await adminOnDevice(req);
  if (id == null) return res.status(404).json({ error: 'Device not found' });
  const data = takeSupportFile(id);
  if (!data) return res.status(404).json({ error: 'No finished support file for this device. Make one first.' });
  const d = await queryOne<{ name: string }>(`SELECT name FROM devices WHERE id = $1`, [id]);
  const safe = (d?.name ?? `device-${id}`).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}-supout.rif"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(data);
});

export default router;
