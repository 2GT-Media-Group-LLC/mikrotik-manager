/**
 * Displays (#581): a TV or wall screen signed in without typing a password.
 *
 * The screen asks for a pairing code and shows it. An admin enters the code in
 * Settings → Users & Roles and picks the viewer account the screen signs in as. The
 * screen, which has been asking every few seconds with a secret only it holds,
 * then gets a display session: read-only whatever the account's role, good for
 * DISPLAY_SESSION_DAYS and renewed by the screen while it's on. Ending the
 * account's sessions signs the screen out.
 *
 * Nothing is stored in the database: a code lives in Redis for ten minutes.
 * The code only names the pairing; the screen collects its session with the
 * secret, so someone who reads the code off the screen can't take it.
 */
import { Router } from 'express';
import { createHash, randomBytes, randomInt } from 'crypto';
import { redis } from '../config/redis';
import { queryOne } from '../config/database';
import { requireAuth, requireAdmin, signDisplayToken } from '../middleware/auth';
import { rateLimitRedis } from '../middleware/rateLimitRedis';
import { currentSessionVersion } from '../utils/sessionState';
import { loadSiteRoles } from '../utils/siteRoles';

const router = Router();

/** How long a code waits for an admin. */
export const PAIR_TTL_SEC = 10 * 60;
/** No 0/O or 1/I: the code is read off a screen across a room. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A new code, shown as ABCD-EFGH. */
export function newPairingCode(): string {
  let c = '';
  for (let i = 0; i < 8; i++) c += ALPHABET[randomInt(ALPHABET.length)];
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

/** A code as typed (any case, with or without the dash or spaces), or null if it can't be one. */
export function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(c)) return null;
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const codeKey = (code: string) => `display:pair:${code}`;
const pollKey = (secretHash: string) => `display:poll:${secretHash}`;

interface Pairing { code: string; ip: string; at: string; approved?: { userId: number; by: string } }

// POST /api/auth/display/start — the screen asks for a code. No session.
router.post('/start', rateLimitRedis({ windowSec: 10 * 60, max: 10, keyPrefix: 'display-start', allMethods: true }), async (req, res) => {
  const secret = randomBytes(32).toString('base64url');
  const secretHash = sha256(secret);
  const pairing: Pairing = { code: '', ip: req.ip || '', at: new Date().toISOString() };
  // A clash with a live code is all but impossible; try again rather than share one.
  for (let i = 0; i < 5 && !pairing.code; i++) {
    const code = newPairingCode();
    if (await redis.set(codeKey(code), secretHash, 'EX', PAIR_TTL_SEC, 'NX')) pairing.code = code;
  }
  if (!pairing.code) return res.status(503).json({ error: 'Could not make a pairing code. Try again.' });
  await redis.set(pollKey(secretHash), JSON.stringify(pairing), 'EX', PAIR_TTL_SEC);
  return res.json({ code: pairing.code, secret, expiresIn: PAIR_TTL_SEC });
});

// POST /api/auth/display/poll { secret } — the screen asks whether it was approved.
router.post('/poll', rateLimitRedis({ windowSec: 60, max: 40, keyPrefix: 'display-poll', allMethods: true }), async (req, res) => {
  const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
  if (!secret) return res.status(400).json({ error: 'secret is required' });
  const key = pollKey(sha256(secret));
  const raw = await redis.get(key);
  if (!raw) return res.status(410).json({ status: 'expired' });
  const pairing = JSON.parse(raw) as Pairing;
  if (!pairing.approved) return res.json({ status: 'pending' });
  // Collect once: of two polls racing, only one gets the session.
  if (!(await redis.getdel(key))) return res.status(410).json({ status: 'expired' });
  await redis.del(codeKey(pairing.code));

  const user = await queryOne<{ id: number; username: string; role: string; must_change_password: boolean; topology_only: boolean }>(
    `SELECT id, username, role, must_change_password, topology_only FROM users WHERE id = $1`, [pairing.approved.userId]);
  if (!user || user.role !== 'viewer' || user.must_change_password) return res.status(410).json({ status: 'expired' });
  const token = signDisplayToken({ userId: user.id, username: user.username, sv: await currentSessionVersion(user.id) });
  const siteRoles = await loadSiteRoles(user.id).catch(() => null);
  return res.json({
    status: 'approved',
    token,
    user: {
      id: user.id, username: user.username, role: 'viewer', must_change_password: false, display: true,
      ...(siteRoles ? { siteRoles: Object.fromEntries(Object.keys(siteRoles).map((id) => [id, 'viewer'])) } : {}),
      ...(user.topology_only ? { topologyOnly: true } : {}),
    },
  });
});

// POST /api/auth/display/approve { code, userId } — an admin lets a screen in.
router.post('/approve', requireAuth, requireAdmin,
  rateLimitRedis({ windowSec: 15 * 60, max: 20, keyPrefix: 'display-approve' }), async (req, res) => {
    const code = normalizePairingCode(req.body?.code);
    if (!code) return res.status(400).json({ error: 'Enter the 8-character code shown on the display.' });
    const userId = Number(req.body?.userId);
    if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ error: 'Pick the account the display signs in as.' });
    const user = await queryOne<{ username: string; role: string; must_change_password: boolean }>(
      `SELECT username, role, must_change_password FROM users WHERE id = $1`, [userId]);
    if (!user) return res.status(404).json({ error: 'That account no longer exists.' });
    if (user.role !== 'viewer') return res.status(400).json({ error: 'A display signs in as a viewer account. Pick one, or add one under Add User.' });
    if (user.must_change_password) return res.status(400).json({ error: 'That account must change its password first.' });

    const secretHash = await redis.get(codeKey(code));
    const raw = secretHash ? await redis.get(pollKey(secretHash)) : null;
    if (!secretHash || !raw) return res.status(404).json({ error: 'No display is waiting with that code. Codes last 10 minutes: check the screen for a new one.' });
    const pairing = JSON.parse(raw) as Pairing;
    if (pairing.approved) return res.status(409).json({ error: 'That display has already been approved.' });
    pairing.approved = { userId, by: req.user!.username };
    await redis.set(pollKey(secretHash), JSON.stringify(pairing), 'KEEPTTL');
    return res.json({ message: `The display signs in as ${user.username} in a few seconds.`, from: pairing.ip });
  });

// POST /api/auth/display/renew — a display session swaps itself for a fresh one.
// The old token isn't revoked: requests the screen still has in flight carry
// it, and a 401 on one would sign the screen out. Ending the account's
// sessions (the session version) ends both.
router.post('/renew', requireAuth, async (req, res) => {
  const me = req.user!;
  if (!me.display) return res.status(400).json({ error: 'Only a display session renews this way.' });
  const token = signDisplayToken({ userId: me.userId, username: me.username, sv: await currentSessionVersion(me.userId) });
  return res.json({ token });
});

export default router;
