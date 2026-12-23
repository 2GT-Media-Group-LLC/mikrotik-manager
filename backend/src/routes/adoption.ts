import { Router } from 'express';
import { roleAtLeast, roleOnDevice, strictId } from '../utils/siteAccess';
import { requireAuth, requireWrite, fleetOnly } from '../middleware/auth';
import { activeSite, targetSite } from '../middleware/site';
import { DeviceAdoptionService } from '../services/DeviceAdoptionService';
import { newPasswordProblem, vlanNameProblem, type AddressPlan } from '../utils/adoption';
import { neighbourPort } from '../utils/adoptionPort';
import type { PollerService } from '../services/PollerService';
import { query } from '../config/database';

/**
 * Adoption of factory-default devices (see utils/adoption.ts for the why).
 */
const router = Router();
router.use(requireAuth);

let service = new DeviceAdoptionService(null);

/** Injected at startup so a newly adopted device begins polling immediately. */
export function setPollerService(p: PollerService): void {
  service = new DeviceAdoptionService(p);
}

/**
 * GET /api/adoption/candidates — MikroTik devices we can see but do not manage.
 *
 * Each candidate carries the managed devices that can see it, since one of them
 * has to be borrowed to reach it. Their names are resolved here so the UI can
 * offer a jump host without a second round trip.
 */
router.get('/candidates', async (req, res) => {
  let candidates = await service.listCandidates();
  // A site-scoped account sees only what its own devices can see (P1-7).
  if (req.user?.siteRoles) {
    const own = new Set((await query<{ id: number }>(
      `SELECT id FROM devices WHERE site_id = ANY($1::int[])`, [Object.keys(req.user.siteRoles).map(Number)])).map((r) => r.id));
    candidates = candidates
      .map((c) => ({ ...c, seenBy: c.seenBy.filter((id) => own.has(id)) }))
      .filter((c) => c.seenBy.length > 0);
  }

  const ids = [...new Set(candidates.flatMap((c) => c.seenBy))];
  const names = ids.length
    ? await query<{ id: number; name: string; ip_address: string }>(
        `SELECT id, name, ip_address FROM devices WHERE id = ANY($1::int[])`, [ids]
      )
    : [];
  const byId = new Map(names.map((n) => [n.id, n]));

  res.json({
    candidates: candidates.map((c) => ({
      ...c,
      seenBy: c.seenBy.map((id) => ({
        ...(byId.get(id) ?? { id, name: `device ${id}`, ip_address: '' }), port: neighbourPort(c.ports[id]),
      })),
      ports: undefined,
    })),
  });
});

/**
 * GET /api/adoption/helper?jumpHostId=&mac= — the port a managed device sees
 * the new one on, whether a factory device can be reached through it, what
 * preparing it would change, and how the device names its VLAN interfaces
 * (#702). Reads only.
 */
router.get('/helper', requireWrite, async (req, res) => {
  const jumpHostId = strictId(req.query.jumpHostId);
  const mac = req.query.mac;
  if (!jumpHostId || typeof mac !== 'string' || !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(mac)) {
    return res.status(400).json({ error: 'jumpHostId and mac are required' });
  }
  if (!roleAtLeast(await roleOnDevice(req.user!, jumpHostId), 'operator')) {
    return res.status(404).json({ error: 'Jump host device not found' });
  }
  return res.json(await service.inspectHelper(jumpHostId, mac));
});

/**
 * POST /api/adoption/adopt
 *
 * Write-scoped: this changes configuration on two devices — the one being
 * adopted, and briefly the managed neighbour used to reach it.
 */
router.post('/adopt', requireWrite, async (req, res) => {
  const { mac, jumpHostId, plan, password, newPassword, username, identity, name,
          removeFactoryAddress, force, preparePort } = req.body as Record<string, unknown>;

  if (typeof mac !== 'string' || !mac.trim()) return res.status(400).json({ error: 'mac is required' });
  if (typeof jumpHostId !== 'number') return res.status(400).json({ error: 'jumpHostId is required' });
  // The addressing is a structured choice — DHCP or static, optionally on a
  // management VLAN — because inferring a prefix, a gateway and an untagged
  // bridge is three guesses about somebody else's network.
  if (!plan || typeof plan !== 'object') {
    return res.status(400).json({ error: 'plan is required (mode: "dhcp" | "static")' });
  }
  const mode = (plan as { mode?: unknown }).mode;
  if (mode !== 'dhcp' && mode !== 'static') {
    return res.status(400).json({ error: 'plan.mode must be "dhcp" or "static"' });
  }
  const vlanName = (plan as { vlanName?: unknown }).vlanName;
  if (vlanName !== undefined && vlanName !== '') {
    const problem = vlanNameProblem(vlanName);
    if (problem) return res.status(400).json({ error: problem });
  }
  // No default. Every modern unit ships with its own password printed on it, so
  // there is nothing sensible to fall back to and guessing wastes a round trip
  // against a device that will simply answer 401. Older units, and ones reset
  // without a printed password, have none (#648): an empty password is taken
  // only with a new one, which adoption sets before anything else.
  if (typeof password !== 'string') {
    return res.status(400).json({ error: 'password is required — it is printed on the device' });
  }
  if (!password || (newPassword !== undefined && newPassword !== '')) {
    const problem = newPasswordProblem(newPassword);
    if (problem) return res.status(400).json({ error: problem });
  }

  // The new device joins one of the caller's sites, and the jump host it is
  // adopted through must be a device the caller operates (P1-7).
  const target = targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });
  if (!roleAtLeast(await roleOnDevice(req.user!, Number(jumpHostId)), 'operator')) {
    return res.status(404).json({ error: 'Jump host device not found' });
  }

  const result = await service.adopt({
    mac, jumpHostId, plan: plan as AddressPlan, password,
    newPassword: typeof newPassword === 'string' && newPassword ? newPassword : undefined,
    username: typeof username === 'string' ? username : undefined,
    identity: typeof identity === 'string' ? identity : undefined,
    name: typeof name === 'string' ? name : undefined,
    removeFactoryAddress: removeFactoryAddress !== false,
    // Opt-in only. Defaulting this to true would defeat the guard that stops
    // adoption rewriting a switch that is already in service.
    force: force === true,
    siteId: target.siteId,
    // Opening the borrowed device's port is only ever done on the operator's say-so.
    preparePort: preparePort === true,
    userId: req.user?.userId ?? null,
  });

  return res.status(result.ok ? 201 : 400).json(result);
});

/**
 * POST /api/adoption/check-address — is this address free?
 *
 * Exposed separately so the form can say so before anything is written, rather
 * than the operator discovering a clash only when adoption refuses.
 */
router.post('/check-address', requireWrite, async (req, res) => {
  const { address, jumpHostId } = req.body as { address?: unknown; jumpHostId?: unknown };
  if (typeof address !== 'string' || typeof jumpHostId !== 'number') {
    return res.status(400).json({ error: 'address and jumpHostId are required' });
  }
  if (!roleAtLeast(await roleOnDevice(req.user!, jumpHostId), 'operator')) {
    return res.status(404).json({ error: 'Jump host device not found' });
  }
  return res.json(await service.checkAddress(jumpHostId, address));
});

/**
 * POST /api/adoption/cleanup — drop temporary addresses a failed run left behind.
 * Refused while an adoption is running: its own temporary address would go too.
 */
router.post('/cleanup', requireWrite, fleetOnly, async (_req, res) => {
  if (service.adopting) {
    return res.status(409).json({ error: 'An adoption is running. Clean up once it has finished: it removes its own temporary address when it ends.' });
  }
  const removed = await service.cleanupOrphans();
  res.json({ removed });
});

export default router;
