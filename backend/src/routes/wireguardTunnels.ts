/**
 * Site-to-site WireGuard tunnels (#626). Like the IPsec ones (#469): the form
 * asks for a plan of both ends, then applies one end at a time, each under
 * Change Guard and previewable (Review changes). The table keeps which
 * devices a tunnel joins, the form's settings and the public keys; a private
 * key only until its end is set up, encrypted.
 *
 * Locked (Ron): a tunnel MikroMan reaches one of its routers through
 * is locked by itself, and any tunnel can be locked by hand. A locked tunnel
 * can change only its networks (what its peers allow), and can't be removed.
 */
import { Router, type Request, type Response } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite } from '../middleware/auth';
import { deviceSiteAccess, deviceIdQuery, devicesDenied, strictId } from '../utils/siteAccess';
import { siteList } from '../utils/siteScope';
import { activeSite } from '../middleware/site';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { applySteps } from '../services/changeGuard/partialApply';
import { readManagementTunnel } from '../services/changeGuard/wireguardPath';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { previewContext } from '../utils/previewContext';
import { encrypt, decrypt } from '../utils/crypto';
import { contains, ipToInt, parseCidr } from '../utils/ipv4Renumber';
import {
  WG_ENDS, livePublicKey, lockedChange, parseWgTunnel, planWgEnd, wgInterface, wgKeyPair, wgTunnelWarnings,
  type WgEndKey, type WgEndPlan, type WgLive, type WgTunnelInput,
} from '../utils/wireguardSetup';

const router = Router();
router.use(requireAuth);
router.use(deviceSiteAccess(deviceIdQuery));
router.use(deviceWriteLock(deviceIdFromQuery));

interface TunnelRow {
  id: number;
  name: string;
  a_device_id: number | null;
  b_device_id: number | null;
  config: WgTunnelInput;
  public_keys: Partial<Record<WgEndKey, string>>;
  pending_keys: Partial<Record<WgEndKey, string>>;
  configured: Partial<Record<WgEndKey, boolean>>;
  locked: boolean;
  managed_via: Partial<Record<WgEndKey, boolean>>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const other = (e: WgEndKey): WgEndKey => (e === 'a' ? 'b' : 'a');
const errText = (err: unknown) => (err as Error)?.message ?? String(err);
/** Shown in a plan where a key is made only when the end is set up. */
const KEY_LATER = '(made when it is set up)';

const device = (id: number) => queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
const tunnel = (id: number) => queryOne<TunnelRow>(`SELECT * FROM wireguard_tunnels WHERE id = $1`, [id]);
const managedIds = (t: { a_device_id: number | null; b_device_id: number | null }) => [t.a_device_id, t.b_device_id].filter((x): x is number => x !== null);
/** Why a tunnel is locked by itself: MikroMan reaches a router through it. Null when it isn't. */
function autoReason(t: TunnelRow): string | null {
  const via = WG_ENDS.filter((e) => t.managed_via?.[e]);
  return via.length ? `MikroMan reaches ${via.map((e) => t.config[e].name).join(' and ')} through it.` : null;
}
/** Why a tunnel is locked, or null. */
const lockReason = (t: TunnelRow): string | null => autoReason(t) ?? (t.locked ? 'Locked by hand.' : null);
/** What to do about a lock: unlock one locked by hand; one MikroMan goes through stays. */
const lockAdvice = (t: TunnelRow): string => autoReason(t) ? `${autoReason(t)!.replace(/\.$/, '')}, so it stays locked.` : 'Unlock it first.'

/** The input from the request, the stored tunnel's name kept when editing. */
async function parseRequest(req: Request, res: Response): Promise<{ input: WgTunnelInput; existing: TunnelRow | null } | null> {
  const id = req.body?.id === undefined || req.body?.id === null ? null : strictId(req.body.id);
  if (req.body?.id !== undefined && req.body?.id !== null && id === null) { res.status(400).json({ error: 'Malformed tunnel id' }); return null; }
  const existing = id === null ? null : await tunnel(id);
  if (id !== null && !existing) { res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' }); return null; }
  const parsed = parseWgTunnel(req.body, existing);
  if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return null; }
  const { input } = parsed;
  if (existing) {
    const keeps = WG_ENDS.every((e) => existing[`${e}_device_id`] === null || existing[`${e}_device_id`] === input[e].deviceId);
    if (!keeps) { res.status(400).json({ error: 'A tunnel keeps its two ends. Remove it and set up a new one to join other devices.' }); return null; }
    if (lockReason(existing)) {
      const refused = lockedChange(existing.config, input);
      if (refused) { res.status(409).json({ error: `${refused} ${lockAdvice(existing)}` }); return null; }
    }
  } else {
    const taken = await queryOne<{ id: number }>(`SELECT id FROM wireguard_tunnels WHERE name = $1`, [input.name]);
    if (taken) { res.status(409).json({ error: `A tunnel named ${input.name} already exists. Choose another name, or edit that one.` }); return null; }
  }
  const denied = await devicesDenied(req.user!, WG_ENDS.map((e) => input[e].deviceId), 'operator');
  if (denied.length) { res.status(404).json({ error: 'Device not found' }); return null; }
  for (const e of WG_ENDS) {
    const d = await device(input[e].deviceId);
    if (!d) { res.status(404).json({ error: 'Device not found' }); return null; }
    input[e].name = d.name;
  }
  return { input, existing };
}

async function readEnd(d: DeviceRow, name: string, farSubnets: string[]): Promise<WgLive> {
  const c = new DeviceCollector(d);
  try {
    await c.connect();
    return await c.readWireguardSetup(name, farSubnets);
  } finally {
    c.disconnect();
  }
}

/** Whether MikroMan reaches the device through this tunnel's interface; null when it can't tell. */
async function carriesManager(d: DeviceRow, name: string): Promise<boolean | null> {
  const t = await readManagementTunnel(d).catch(() => null);
  return t ? t.interface === wgInterface(name) : null;
}

// GET /api/wireguard-tunnels — the tunnels MTM set up that the account can
// see, with each end's state from the slow poll's WireGuard peers. With a site
// chosen, only the tunnels with an end in it.
router.get('/', async (req, res) => {
  const rows = await query<TunnelRow & { a_name: string | null; b_name: string | null; a_site: number | null; b_site: number | null; a_site_name: string | null; b_site_name: string | null }>(
    `SELECT t.*, da.name AS a_name, db.name AS b_name, da.site_id AS a_site, db.site_id AS b_site,
            sa.name AS a_site_name, sb.name AS b_site_name
       FROM wireguard_tunnels t
       LEFT JOIN devices da ON da.id = t.a_device_id
       LEFT JOIN devices db ON db.id = t.b_device_id
       LEFT JOIN sites sa ON sa.id = da.site_id
       LEFT JOIN sites sb ON sb.id = db.site_id
      ORDER BY t.name`);
  const sites = siteList(activeSite(req));
  const visible: typeof rows = [];
  for (const r of rows) {
    const ids = managedIds(r);
    if (sites && ids.length > 0 && ![r.a_site, r.b_site].some((s) => s !== null && sites.includes(Number(s)))) continue;
    if (ids.length === 0 || (await devicesDenied(req.user!, ids, 'viewer')).length < ids.length) visible.push(r);
  }
  const peers = visible.length ? await query<{ device_id: number; interface: string; last_handshake_sec: number | null; age: number; endpoint: string | null }>(
    `SELECT device_id, interface, last_handshake_sec, EXTRACT(EPOCH FROM NOW() - updated_at)::int AS age, endpoint FROM wireguard_peers
      WHERE interface = ANY($1::text[])`, [visible.map((r) => wgInterface(r.name))]) : [];
  return res.json(visible.map((r) => ({
    id: r.id, name: r.name, config: r.config, configured: r.configured, locked: r.locked, lock_reason: lockReason(r),
    auto_locked: WG_ENDS.some((e) => r.managed_via?.[e]),
    created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at,
    ends: WG_ENDS.map((e) => {
      const deviceId = r[`${e}_device_id`];
      const p = peers.find((x) => x.device_id === deviceId && x.interface === wgInterface(r.name));
      const handshake = p && p.last_handshake_sec !== null ? Number(p.last_handshake_sec) + Number(p.age) : null;
      return {
        end: e, device_id: deviceId, name: r[`${e}_name`] ?? `${r.config[e].name} (deleted)`, deleted: deviceId === null,
        // Its site's name, for the tunnel diagram (#660).
        site: r[`${e}_site_name`] ?? null,
        state: !p ? null : handshake !== null && handshake < 180 ? 'up' : 'down', last_handshake_sec: handshake,
      };
    }),
  })));
});

// POST /api/wireguard-tunnels/plan — what each end would get, in the order
// they are applied. Reads only.
router.post('/plan', requireWrite, async (req, res) => {
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input, existing } = parsed;
  const ends: Partial<Record<WgEndKey, WgEndPlan & { device_id: number; name: string }>> = {};
  const lives: Partial<Record<WgEndKey, WgLive>> = {};
  const read: Partial<Record<WgEndKey, string>> = {};
  await Promise.all(WG_ENDS.map(async (e) => {
    const d = (await device(input[e].deviceId))!;
    try { lives[e] = await readEnd(d, input.name, input[other(e)].subnets); } catch (err) { read[e] = `Couldn't read ${d.name}: ${errText(err)}`; }
  }));
  for (const e of WG_ENDS) {
    const id = input[e].deviceId;
    if (read[e] || !lives[e]) { ends[e] = { device_id: id, name: input[e].name, steps: [], warnings: [], problems: [read[e]!] }; continue; }
    // Keys as they'd be: the device's own where its interface is there, else made when it's set up.
    const farLive = lives[other(e)];
    const farPublic = (farLive && livePublicKey(input.name, farLive)) || existing?.public_keys?.[other(e)] || KEY_LATER;
    const own = livePublicKey(input.name, lives[e]!) ? null : KEY_LATER;
    ends[e] = { device_id: id, name: input[e].name, ...planWgEnd(input.name, input, e, lives[e]!, { own, farPublic }, !!existing?.configured?.[e]) };
  }
  // A router MikroMan reaches at an address in its own tunnel networks
  // goes first: once the other end routes them into the tunnel, MTM at that
  // site reaches it only through the tunnel, which needs this end's half.
  const warnings = wgTunnelWarnings(input);
  let first: WgEndKey | null = null;
  for (const e of WG_ENDS) {
    const ip = (await device(input[e].deviceId))?.ip_address ?? '';
    const n = ipToInt(ip);
    const net = n === null ? undefined : input[e].subnets.find((s) => contains(parseCidr(s)!, n));
    if (!net) continue;
    warnings.push(`MikroMan reaches ${input[e].name} at ${ip}, in ${net}, which the tunnel carries. If MikroMan is at the other site, it reaches ${input[e].name} through the tunnel once it is up, so ${input[e].name} is set up first.`);
    first = first ?? e;
  }
  const order: WgEndKey[] = first ? [first, other(first)] : ['a', 'b'];
  return res.json({ name: input.name, order, warnings, ends });
});

/** The tunnel's row after one end has been applied. */
async function saveEnd(input: WgTunnelInput, existing: TunnelRow | null, end: WgEndKey,
  keys: { public: Partial<Record<WgEndKey, string>>; pending: Partial<Record<WgEndKey, string>> }, via: boolean | null, user: string | undefined): Promise<number | null> {
  if (previewContext()) return existing?.id ?? null;
  const viaPatch = via === null ? {} : { [end]: via };
  if (existing) {
    await query(
      `UPDATE wireguard_tunnels SET config = $2::jsonb, public_keys = $3::jsonb, pending_keys = $4::jsonb,
              configured = configured || jsonb_build_object($5::text, true), managed_via = managed_via || $6::jsonb, updated_at = NOW()
        WHERE id = $1`,
      [existing.id, JSON.stringify(input), JSON.stringify(keys.public), JSON.stringify(keys.pending), end, JSON.stringify(viaPatch)]);
    return existing.id;
  }
  const row = await queryOne<{ id: number }>(
    `INSERT INTO wireguard_tunnels (name, a_device_id, b_device_id, config, public_keys, pending_keys, configured, managed_via, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, jsonb_build_object($7::text, true), $8::jsonb, $9)
     RETURNING id`,
    [input.name, input.a.deviceId, input.b.deviceId, JSON.stringify(input), JSON.stringify(keys.public), JSON.stringify(keys.pending),
      end, JSON.stringify(viaPatch), user ?? null]);
  return row!.id;
}

/** Read both ends' WireGuard peers again a little later, so the page shows the tunnel up without waiting for the slow poll. */
function refreshSoon(deviceIds: (number | null)[]): void {
  if (previewContext()) return;
  setTimeout(() => {
    for (const id of deviceIds) {
      if (id === null) continue;
      void (async () => {
        const d = await device(id);
        if (!d) return;
        const c = new DeviceCollector(d);
        try { await c.connect(); await c.collectTunnels(); } catch { /* the next slow poll catches up */ } finally { c.disconnect(); }
      })().catch(() => undefined);
    }
  }, 15_000).unref();
}

// POST /api/wireguard-tunnels/apply?deviceId= { ...tunnel, id? } — set up the
// end on that device. Under Change Guard, and previewable.
router.post('/apply', requireWrite, async (req, res) => {
  const deviceId = strictId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ error: 'deviceId query param is required' });
  const parsed = await parseRequest(req, res); if (!parsed) return;
  const { input, existing } = parsed;
  const end = WG_ENDS.find((e) => input[e].deviceId === deviceId);
  if (!end) return res.status(400).json({ error: 'That device isn\'t an end of this tunnel.' });
  const far = other(end);
  const d = (await device(deviceId))!;
  let live: WgLive;
  try { live = await readEnd(d, input.name, input[far].subnets); } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }

  // Keys: this end's interface keeps its own; a new one gets the private key kept
  // for it when the other end was set up, or a new pair. The other end's public
  // key is the one stored, or a pair made now whose private key waits for it.
  const pub = { ...(existing?.public_keys ?? {}) };
  const pending = { ...(existing?.pending_keys ?? {}) };
  const warnings: string[] = [];
  let own: string | null = null;
  const there = livePublicKey(input.name, live);
  if (there) {
    if (pub[end] && pub[end] !== there && existing?.configured?.[far]) {
      warnings.push(`${d.name}'s key has changed since ${input[far].name} was set up: set up ${input[far].name} again so its peer has the new one.`);
    }
    pub[end] = there;
  } else if (pending[end]) {
    own = decrypt(pending[end]!);
  } else {
    const k = wgKeyPair();
    own = k.privateKey;
    if (pub[end] && existing?.configured?.[far]) warnings.push(`${d.name} gets a new key: set up ${input[far].name} again so its peer has it.`);
    pub[end] = k.publicKey;
  }
  delete pending[end];
  if (!pub[far]) {
    const k = wgKeyPair();
    pub[far] = k.publicKey;
    pending[far] = encrypt(k.privateKey);
  }

  const plan = planWgEnd(input.name, input, end, live, { own, farPublic: pub[far]! }, !!existing?.configured?.[end]);
  if (plan.problems.length) return res.status(400).json({ error: plan.problems.join(' '), problems: plan.problems });
  const via = await carriesManager(d, input.name);
  const keys = { public: pub, pending };
  if (!plan.steps.length) {
    const id = await saveEnd(input, existing, end, keys, via, req.user?.username);
    return res.json({ id, message: `${d.name} is already set up for ${input.name}.`, warnings: [...plan.warnings, ...warnings] });
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'wireguard.tunnel', summary: `WireGuard tunnel ${input.name}: ${input.a.name} to ${input.b.name}` },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeWireguardSetup(s.command, s.params));
      refreshSoon([input.a.deviceId, input.b.deviceId]);
      return { id: existing?.id ?? null, message: `${d.name} is set up for ${input.name}.`, warnings: [...plan.warnings, ...warnings], steps: plan.steps.map((s) => s.description) };
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      // Recorded once the outcome is known: not while the device is
      // putting its old setup back, but when it's uncertain, as the keys it
      // was given must be known if it stands.
      commit: async ({ reverting }) => (reverting ? undefined : { id: await saveEnd(input, existing, end, keys, via, req.user?.username) }),
    });
});

// PUT /api/wireguard-tunnels/:id/lock { locked } — lock or unlock by hand. One
// MikroMan reaches a router through stays locked.
router.put('/:id/lock', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  if ((await devicesDenied(req.user!, managedIds(t), 'operator')).length) return res.status(404).json({ error: 'Device not found' });
  if (typeof req.body?.locked !== 'boolean') return res.status(400).json({ error: 'locked (true or false) is required' });
  if (!req.body.locked && WG_ENDS.some((e) => t.managed_via?.[e])) {
    return res.status(409).json({ error: `${t.name} stays locked: ${autoReason(t)}` });
  }
  await query(`UPDATE wireguard_tunnels SET locked = $2, updated_at = NOW() WHERE id = $1`, [t.id, req.body.locked]);
  return res.json({ locked: req.body.locked });
});

// POST /api/wireguard-tunnels/:id/remove?deviceId= — take the tunnel off that
// device: everything it made there. The row goes once neither end has it.
router.post('/:id/remove', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  const deviceId = strictId(req.query.deviceId);
  const end = WG_ENDS.find((e) => deviceId !== null && t[`${e}_device_id`] === deviceId);
  if (!deviceId || !end) return res.status(400).json({ error: 'That device isn\'t an end of this tunnel.' });
  const d = (await device(deviceId))!;
  // Checked again now: the way MikroMan reaches a router can change.
  const via = await carriesManager(d, t.name);
  if (via && !previewContext()) await query(`UPDATE wireguard_tunnels SET managed_via = managed_via || jsonb_build_object($2::text, true) WHERE id = $1`, [t.id, end]);
  if (via) return res.status(409).json({ error: `${t.name} can't be removed: MikroMan reaches ${d.name} through it.` });
  if (lockReason(t)) return res.status(409).json({ error: `${t.name} is locked and can't be removed. ${lockAdvice(t)}` });
  let plan: WgEndPlan;
  try { plan = planWgEnd(t.name, null, end, await readEnd(d, t.name, []), undefined, !!t.configured[end]); } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${d.name}: ${errText(err)}` });
  }
  const finish = async () => {
    if (previewContext()) return false;
    await query(`UPDATE wireguard_tunnels SET configured = configured || jsonb_build_object($2::text, false), updated_at = NOW() WHERE id = $1`, [t.id, end]);
    const left = await queryOne<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM wireguard_tunnels t, jsonb_each(t.configured) c
        WHERE t.id = $1 AND c.value = 'true'::jsonb
          AND ((c.key = 'a' AND t.a_device_id IS NOT NULL) OR (c.key = 'b' AND t.b_device_id IS NOT NULL))`, [t.id]);
    if (!left?.n) await query(`DELETE FROM wireguard_tunnels WHERE id = $1`, [t.id]);
    return !left?.n;
  };
  if (!plan.steps.length) {
    const gone = await finish();
    return res.json({ message: `${d.name} has nothing of ${t.name} left.`, removed: gone });
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'wireguard.tunnel', summary: `Remove WireGuard tunnel ${t.name} from ${d.name}` },
    async (c) => {
      await applySteps(plan.steps, (s) => c.writeWireguardSetup(s.command, s.params));
      refreshSoon([t.a_device_id, t.b_device_id]);
      return { message: `${t.name} is removed from ${d.name}.`, removed: false, steps: plan.steps.map((s) => s.description) };
    },
    async (c) => { await c.collectTunnels().catch(() => undefined); },
    {
      // Marked removed only once the removal stands; its keys and settings
      // stay while the device may still put the tunnel back.
      commit: async ({ stands }) => (stands
        ? { removed: await finish() }
        : { warnings: [`MikroMan keeps ${t.name} as set up on ${d.name} until the removal is confirmed: remove it again once ${d.name} has settled.`] }),
    });
});

// DELETE /api/wireguard-tunnels/:id — forget a tunnel whose ends are gone
// from MTM or already cleared; the devices aren't touched.
router.delete('/:id', requireWrite, async (req, res) => {
  const t = await tunnel(strictId(req.params.id) ?? 0);
  if (!t) return res.status(404).json({ error: 'That tunnel is no longer in MikroMan.' });
  const ids = managedIds(t);
  if (ids.length && (await devicesDenied(req.user!, ids, 'operator')).length) return res.status(404).json({ error: 'Device not found' });
  const still = WG_ENDS.filter((e) => t[`${e}_device_id`] !== null && t.configured[e]);
  if (still.length) {
    return res.status(409).json({ error: `Remove the tunnel from ${still.map((e) => t.config[e].name).join(' and ')} first, or it stays on ${still.length === 1 ? 'that device' : 'those devices'}.` });
  }
  await query(`DELETE FROM wireguard_tunnels WHERE id = $1`, [t.id]);
  return res.json({ message: `${t.name} is forgotten.` });
});

export default router;
