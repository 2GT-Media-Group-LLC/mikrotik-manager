import { Router } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { presetCaller, canManagePresetSite, canSeePreset, type PresetCaller } from '../utils/presetAccess';
import { encrypt } from '../utils/crypto';
import { sshKeyFromBody } from '../utils/sshKeyInput';
import { rateLimitRedis } from '../middleware/rateLimitRedis';

const router = Router();
router.use(requireAuth);

const presetMutationLimiter = rateLimitRedis({
  windowSec: 60,
  max: 30,
  keyPrefix: 'credential-preset',
});

export interface CredentialPresetRow {
  id: number;
  name: string;
  api_username: string;
  api_password_encrypted: string;
  api_port: number | null;
  ssh_username: string | null;
  ssh_password_encrypted: string | null;
  ssh_port: number | null;
  ssh_private_key_encrypted?: string | null;
  ssh_key_passphrase_encrypted?: string | null;
  ssh_key_fingerprint?: string | null;
  notes: string | null;
  /** When false, only admins may use this preset when adding/updating devices. */
  allow_operator_use: boolean;
  /** The site it belongs to; null = fleet-wide (#228). */
  site_id: number | null;
  site_name?: string | null;
  created_at: string;
  updated_at: string;
}

// Public (listable) shape — never returns the encrypted secrets themselves,
// just booleans telling the UI which slots are populated.
interface CredentialPresetPublic {
  id: number;
  name: string;
  api_username: string;
  api_port: number | null;
  ssh_username: string | null;
  ssh_port: number | null;
  notes: string | null;
  allow_operator_use: boolean;
  has_api_password: boolean;
  has_ssh_password: boolean;
  /** An SSH key for its devices (#562): which one, never the key. */
  ssh_key_fingerprint: string | null;
  site_id: number | null;
  site_name: string | null;
  /** Whether the requesting account may edit or delete it. */
  can_manage: boolean;
  created_at: string;
  updated_at: string;
}

function toPublic(row: CredentialPresetRow, caller: PresetCaller): CredentialPresetPublic {
  return {
    id: row.id,
    name: row.name,
    api_username: row.api_username,
    api_port: row.api_port,
    ssh_username: row.ssh_username,
    ssh_port: row.ssh_port,
    notes: row.notes,
    allow_operator_use: row.allow_operator_use !== false,
    has_api_password: !!row.api_password_encrypted,
    has_ssh_password: !!row.ssh_password_encrypted,
    ssh_key_fingerprint: row.ssh_private_key_encrypted ? (row.ssh_key_fingerprint ?? 'set') : null,
    site_id: row.site_id ?? null,
    site_name: row.site_name ?? null,
    can_manage: canManagePresetSite(caller, row.site_id ?? null),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /api/credential-presets — any authenticated user can list (the Add
// Device modal needs this for its picker), but secrets are never exposed.
router.get('/', async (req, res) => {
  const caller = presetCaller(req.user);
  const rows = await query<CredentialPresetRow>(
    `SELECT p.*, s.name AS site_name FROM credential_presets p
       LEFT JOIN sites s ON s.id = p.site_id
      ORDER BY p.site_id NULLS FIRST, p.name ASC`
  );
  // Each account sees what it may use or manage (#228); admin-only fleet
  // presets stay fleet objects that a site admin sees as an operator would (P1-7).
  res.json(rows.filter((r) => canSeePreset(caller, r)).map((r) => toPublic(r, caller)));
});

/** The site a request names: null for fleet-wide, undefined when not given, 'bad' when invalid. */
async function requestedSite(v: unknown): Promise<number | null | undefined | 'bad'> {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const id = Number(v);
  if (!Number.isInteger(id) || id <= 0) return 'bad';
  const site = await queryOne<{ id: number }>(`SELECT id FROM sites WHERE id = $1`, [id]);
  return site ? id : 'bad';
}

const MANAGE_REFUSED = 'You can only manage credential presets for sites you administer.';

// POST /api/credential-presets — fleet admins anywhere, site admins for their sites (#228)
router.post('/', presetMutationLimiter, async (req, res) => {
  const caller = presetCaller(req.user);
  const {
    name,
    api_username,
    api_password,
    api_port,
    ssh_username,
    ssh_password,
    ssh_port,
    notes,
    allow_operator_use,
  } = req.body as {
    name?: string;
    api_username?: string;
    api_password?: string;
    api_port?: number | null;
    ssh_username?: string | null;
    ssh_password?: string | null;
    ssh_port?: number | null;
    notes?: string | null;
    allow_operator_use?: boolean;
  };

  if (!name || !api_username || !api_password) {
    return res
      .status(400)
      .json({ error: 'name, api_username, and api_password are required' });
  }
  const site = await requestedSite((req.body as { site_id?: unknown }).site_id);
  if (site === 'bad') return res.status(400).json({ error: 'Unknown site' });
  // No site given: fleet-wide for a fleet admin, the only site a site admin
  // runs. An explicit null (fleet-wide) is checked like any other site, never
  // quietly swapped for one.
  const siteId = site !== undefined
    ? site
    : (caller.fleetAdmin ? null : (caller.adminSites.length === 1 ? caller.adminSites[0] : null));
  if (!canManagePresetSite(caller, siteId)) return res.status(403).json({ error: MANAGE_REFUSED });

  const existing = await queryOne<{ id: number }>(
    `SELECT id FROM credential_presets WHERE name = $1 AND COALESCE(site_id, 0) = COALESCE($2::integer, 0)`,
    [name, siteId]
  );
  if (existing) {
    return res.status(409).json({ error: 'A preset with this name already exists' });
  }

  const key = sshKeyFromBody(req.body);
  if (key && 'error' in key) return res.status(400).json({ error: key.error });
  const encApi = encrypt(api_password);
  const encSsh = ssh_password ? encrypt(ssh_password) : null;

  // Admin-only unless the admin chooses to share it (#516): a preset lets an
  // operator add a device with its passwords. Existing presets keep theirs.
  const allowOp = allow_operator_use === true;

  const rows = await query<CredentialPresetRow>(
    `INSERT INTO credential_presets
       (name, api_username, api_password_encrypted, api_port,
        ssh_username, ssh_password_encrypted, ssh_port, notes, allow_operator_use, site_id,
        ssh_private_key_encrypted, ssh_key_passphrase_encrypted, ssh_key_fingerprint)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      name,
      api_username,
      encApi,
      api_port ?? null,
      ssh_username || null,
      encSsh,
      ssh_port ?? null,
      notes || null,
      allowOp,
      siteId,
      key && 'set' in key ? key.set.privateKey : null,
      key && 'set' in key ? key.set.passphrase : null,
      key && 'set' in key ? key.set.fingerprint : null,
    ]
  );
  return res.status(201).json(toPublic(rows[0], caller));
});

// PUT /api/credential-presets/:id — whoever may manage its site, and the site it moves to
router.put('/:id', presetMutationLimiter, async (req, res) => {
  const caller = presetCaller(req.user);
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid id' });

  const existing = await queryOne<CredentialPresetRow>(
    `SELECT * FROM credential_presets WHERE id = $1`,
    [id]
  );
  if (!existing) return res.status(404).json({ error: 'Preset not found' });
  if (!canSeePreset(caller, existing)) return res.status(404).json({ error: 'Preset not found' });
  if (!canManagePresetSite(caller, existing.site_id ?? null)) return res.status(403).json({ error: MANAGE_REFUSED });
  const movedTo = await requestedSite((req.body as { site_id?: unknown }).site_id);
  if (movedTo === 'bad') return res.status(400).json({ error: 'Unknown site' });
  if (movedTo !== undefined && !canManagePresetSite(caller, movedTo)) return res.status(403).json({ error: MANAGE_REFUSED });
  const targetSite = movedTo === undefined ? existing.site_id ?? null : movedTo;

  const {
    name,
    api_username,
    api_password,
    api_port,
    ssh_username,
    ssh_password,
    ssh_port,
    notes,
    clear_ssh_password,
    allow_operator_use,
  } = req.body as {
    name?: string;
    api_username?: string;
    api_password?: string;
    api_port?: number | null;
    ssh_username?: string | null;
    ssh_password?: string | null;
    ssh_port?: number | null;
    notes?: string | null;
    // Explicit flag to remove a previously-saved SSH password
    clear_ssh_password?: boolean;
    allow_operator_use?: boolean;
  };

  if ((typeof name === 'string' && name && name !== existing.name) || movedTo !== undefined) {
    const clash = await queryOne<{ id: number }>(
      `SELECT id FROM credential_presets WHERE name = $1 AND id <> $2 AND COALESCE(site_id, 0) = COALESCE($3::integer, 0)`,
      [name || existing.name, id, targetSite]
    );
    if (clash) return res.status(409).json({ error: 'A preset with this name already exists' });
  }

  // Only what the request sends is written; everything else is left to the
  // database. Writing back values read at the start of the request let a
  // notes-only edit overwrite a password another admin had just changed
  // (outside review S10).
  const key = sshKeyFromBody(req.body);
  if (key && 'error' in key) return res.status(400).json({ error: key.error });
  const sent = (v: unknown): boolean => v !== undefined;
  const newApiPass = api_password ? encrypt(api_password) : null;
  const newSshPass = ssh_password ? encrypt(ssh_password) : null;

  await query(
    `UPDATE credential_presets SET
       name                   = COALESCE($1, name),
       api_username           = COALESCE($2, api_username),
       api_password_encrypted = COALESCE($3, api_password_encrypted),
       api_port               = CASE WHEN $4::boolean THEN $5::integer ELSE api_port END,
       ssh_username           = CASE WHEN $6::boolean THEN $7::text ELSE ssh_username END,
       ssh_password_encrypted = CASE WHEN $8::text IS NOT NULL THEN $8::text
                                     WHEN $9::boolean THEN NULL
                                     ELSE ssh_password_encrypted END,
       ssh_port               = CASE WHEN $10::boolean THEN $11::integer ELSE ssh_port END,
       notes                  = CASE WHEN $12::boolean THEN $13::text ELSE notes END,
       allow_operator_use     = COALESCE($14, allow_operator_use),
       site_id                = CASE WHEN $16::boolean THEN $17::integer ELSE site_id END,
       updated_at             = NOW()
     WHERE id = $15`,
    [
      name || null,
      api_username || null,
      newApiPass,
      sent(api_port), api_port ?? null,
      sent(ssh_username), ssh_username || null,
      newSshPass,
      clear_ssh_password === true,
      sent(ssh_port), ssh_port ?? null,
      sent(notes), notes || null,
      allow_operator_use === undefined ? null : allow_operator_use,
      id,
      movedTo !== undefined, movedTo === undefined ? null : movedTo,
    ]
  );

  if (key) {
    const k = 'set' in key ? key.set : { privateKey: null, passphrase: null, fingerprint: null };
    await query(
      `UPDATE credential_presets SET ssh_private_key_encrypted = $2, ssh_key_passphrase_encrypted = $3, ssh_key_fingerprint = $4 WHERE id = $1`,
      [id, k.privateKey, k.passphrase, k.fingerprint]);
  }

  const updated = await queryOne<CredentialPresetRow>(
    `SELECT p.*, s.name AS site_name FROM credential_presets p LEFT JOIN sites s ON s.id = p.site_id WHERE p.id = $1`,
    [id]
  );
  return res.json(toPublic(updated!, caller));
});

// DELETE /api/credential-presets/:id — whoever may manage its site
router.delete('/:id', presetMutationLimiter, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid id' });
  const caller = presetCaller(req.user);
  const row = await queryOne<CredentialPresetRow>(`SELECT * FROM credential_presets WHERE id = $1`, [id]);
  if (!row || !canSeePreset(caller, row)) return res.status(404).json({ error: 'Preset not found' });
  if (!canManagePresetSite(caller, row.site_id ?? null)) return res.status(403).json({ error: MANAGE_REFUSED });
  // A jump host logs in with it on every connection, unlike a device, which
  // copied the login when the preset was applied.
  const jumpHosts = await query<{ name: string }>(`SELECT name FROM jump_hosts WHERE credential_preset_id = $1 ORDER BY name`, [id]);
  if (jumpHosts.length) {
    return res.status(409).json({
      error: `Jump host${jumpHosts.length === 1 ? '' : 's'} ${jumpHosts.map((j) => `"${j.name}"`).join(', ')} log${jumpHosts.length === 1 ? 's' : ''} in with this preset. Give ${jumpHosts.length === 1 ? 'it' : 'them'} another login first.`,
      code: 'preset_in_use',
    });
  }
  const result = await query(
    `DELETE FROM credential_presets WHERE id = $1 RETURNING id`,
    [id]
  );
  if (!result.length) return res.status(404).json({ error: 'Preset not found' });
  return res.json({ message: 'Preset deleted' });
});

export default router;
