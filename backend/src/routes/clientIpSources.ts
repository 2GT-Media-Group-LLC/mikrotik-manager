/**
 * SNMP devices (#607), stored as client IP sources: per site, devices read
 * over SNMP. A gateway's or switch's ARP table fills in client IP addresses
 * no MikroTik reports (services/clientIpSources); every role is monitored.
 *
 * A site's admin (or a fleet admin) adds and changes them; secrets go in and
 * never come back out.
 */
import { Router, Request } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import {
  viewOf, configOf, secretColumns, readArp, readIdentity, wouldFill, runSource, suggestedAddresses, missingIpCounts,
  readsArp, SNMP_ROLES, type SourceRow, type SourceConfig, type AuthProtocol, type PrivProtocol, type SnmpRole,
} from '../services/clientIpSources';

const router = Router();
router.use(requireAuth);

const AUTH_PROTOCOLS: AuthProtocol[] = ['md5', 'sha', 'sha256', 'sha512'];
const PRIV_PROTOCOLS: PrivProtocol[] = ['des', 'aes', 'aes256b', 'aes256r'];
/** A host name or an IPv4/IPv6 address; nothing that looks like a URL. */
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;

function isAdminOf(req: Request, siteId: number): boolean {
  const u = req.user;
  if (!u) return false;
  if (!u.siteRoles) return u.role === 'admin';
  return u.siteRoles[siteId] === 'admin';
}

function visibleSites(req: Request): number[] | null {
  const roles = req.user?.siteRoles;
  const site = activeSite(req);
  if (roles) return Object.keys(roles).map(Number).filter((id) => typeof site !== 'number' || id === site);
  return typeof site === 'number' ? [site] : Array.isArray(site) ? site : null;
}

type Parsed = { site_id: number; name: string | null; role: SnmpRole; enabled: boolean; config: SourceConfig };

/**
 * The form, checked. A secret left out keeps the stored one (`stored`);
 * an empty string removes it.
 */
function parse(body: Record<string, unknown>, stored?: SourceRow): Parsed | { error: string } {
  const site_id = Number(body.site_id ?? stored?.site_id);
  if (!Number.isSafeInteger(site_id) || site_id <= 0) return { error: 'Pick a site.' };
  const address = String(body.address ?? stored?.address ?? '').trim();
  if (!HOST.test(address)) return { error: 'Address must be an IP address or host name.' };
  const port = body.port == null || body.port === '' ? (stored?.port ?? 161) : Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Port must be 1 to 65535.' };
  const version = (body.version ?? stored?.version ?? 'v2c') as string;
  if (version !== 'v2c' && version !== 'v3') return { error: 'Version must be v2c or v3.' };
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) || null : (stored?.name ?? null);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : (stored?.enabled ?? true);
  const role = (body.role ?? stored?.role ?? 'gateway') as SnmpRole;
  if (!SNMP_ROLES.includes(role)) return { error: 'Role must be gateway, switch, ap or other.' };
  const keep = stored ? configOf(stored) : null;
  const secret = (key: 'community' | 'v3_auth_key' | 'v3_priv_key'): string | null => {
    const v = body[key];
    if (v === undefined) return keep?.[key] ?? null;
    return typeof v === 'string' && v !== '' ? v : null;
  };
  const config: SourceConfig = { address, port, version };
  if (version === 'v2c') {
    config.community = secret('community');
    if (!config.community) return { error: 'Enter the SNMP community.' };
    if (config.community.length > 128) return { error: 'The community is too long.' };
  } else {
    config.v3_user = typeof body.v3_user === 'string' ? body.v3_user.trim() : (stored?.v3_user ?? '');
    if (!config.v3_user || config.v3_user.length > 64) return { error: 'Enter the SNMPv3 user name.' };
    config.v3_auth_protocol = (body.v3_auth_protocol ?? stored?.v3_auth_protocol ?? 'sha') as AuthProtocol;
    config.v3_priv_protocol = (body.v3_priv_protocol ?? stored?.v3_priv_protocol ?? 'aes') as PrivProtocol;
    if (!AUTH_PROTOCOLS.includes(config.v3_auth_protocol)) return { error: 'Unknown authentication protocol.' };
    if (!PRIV_PROTOCOLS.includes(config.v3_priv_protocol)) return { error: 'Unknown privacy protocol.' };
    config.v3_auth_key = secret('v3_auth_key');
    config.v3_priv_key = secret('v3_priv_key');
    if (config.v3_priv_key && !config.v3_auth_key) return { error: 'Privacy needs an authentication key too.' };
    for (const k of [config.v3_auth_key, config.v3_priv_key]) {
      if (k && (k.length < 8 || k.length > 128)) return { error: 'SNMPv3 keys are 8 to 128 characters.' };
    }
  }
  return { site_id, name, role, enabled, config };
}

/**
 * One device is one thing in every site it's a source in: a role set on one
 * of its sources is its role in all of them.
 */
async function sameRole(r: SourceRow): Promise<void> {
  await query(`UPDATE client_ip_sources SET role = $2 WHERE lower(address) = lower($1) AND id <> $3 AND role <> $2`, [r.address, r.role, r.id]);
}

// GET /api/client-ip-sources — the sources in the sites the account sees.
router.get('/', async (req, res) => {
  const ids = visibleSites(req);
  const rows = await query<SourceRow>(
    `SELECT * FROM client_ip_sources ${ids ? 'WHERE site_id = ANY($1::int[])' : ''} ORDER BY site_id, id`, ids ? [ids] : []);
  res.json(rows.map(viewOf));
});

// GET /api/client-ip-sources/missing — clients without an IP, per site (the Clients page hint).
router.get('/missing', async (req, res) => {
  res.json(await missingIpCounts(visibleSites(req)));
});

// GET /api/client-ip-sources/suggest?site_id= — gateways worth offering.
router.get('/suggest', async (req, res) => {
  const siteId = Number(req.query.site_id);
  if (!Number.isSafeInteger(siteId) || siteId <= 0) return res.status(400).json({ error: 'site_id is required' });
  if (!isAdminOf(req, siteId)) return res.json([]);
  res.json(await suggestedAddresses(siteId));
});

// POST /api/client-ip-sources/test — read the ARP table once; changes nothing.
router.post('/test', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const stored = body.id != null ? await queryOne<SourceRow>(`SELECT * FROM client_ip_sources WHERE id = $1`, [Number(body.id)]) : undefined;
  if (body.id != null && !stored) return res.status(404).json({ error: 'Source not found' });
  const p = parse(body, stored ?? undefined);
  if ('error' in p) return res.status(400).json({ error: p.error });
  if (!isAdminOf(req, p.site_id) || (stored && !isAdminOf(req, stored.site_id))) {
    return res.status(403).json({ error: 'Client IP sources need the admin role on the site.' });
  }
  if (!readsArp(p.role)) {
    // Nothing of its ARP table is used: say what answered.
    try {
      res.json({ identity: await readIdentity(p.config) });
    } catch (err) {
      res.status(502).json({ error: `It didn't answer over SNMP: ${(err as Error).message}` });
    }
    return;
  }
  try {
    const map = await readArp(p.config);
    res.json({ found: map.size, would_fill: await wouldFill(p.site_id, map) });
  } catch (err) {
    res.status(502).json({ error: `Couldn't read the ARP table: ${(err as Error).message}` });
  }
});

// POST /api/client-ip-sources
router.post('/', async (req, res) => {
  const p = parse((req.body ?? {}) as Record<string, unknown>);
  if ('error' in p) return res.status(400).json({ error: p.error });
  if (!isAdminOf(req, p.site_id)) return res.status(403).json({ error: 'Client IP sources need the admin role on the site.' });
  if (!(await queryOne(`SELECT 1 FROM sites WHERE id = $1`, [p.site_id]))) return res.status(404).json({ error: 'Site not found' });
  const s = secretColumns(p.config);
  const row = await queryOne<SourceRow>(
    `INSERT INTO client_ip_sources (site_id, name, address, port, version, community_encrypted, v3_user, v3_auth_protocol,
                                    v3_auth_key_encrypted, v3_priv_protocol, v3_priv_key_encrypted, enabled, role)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [p.site_id, p.name, p.config.address, p.config.port, p.config.version, s.community_encrypted,
      p.config.version === 'v3' ? p.config.v3_user : null, p.config.version === 'v3' ? p.config.v3_auth_protocol : null,
      s.v3_auth_key_encrypted, p.config.version === 'v3' ? p.config.v3_priv_protocol : null, s.v3_priv_key_encrypted, p.enabled, p.role]);
  await sameRole(row!);
  // A first read straight away, so the card shows what it found.
  if (row && row.enabled) await runSource(row);
  const fresh = await queryOne<SourceRow>(`SELECT * FROM client_ip_sources WHERE id = $1`, [row!.id]);
  res.status(201).json(viewOf(fresh!));
});

// PUT /api/client-ip-sources/:id
router.put('/:id', async (req, res) => {
  const stored = await queryOne<SourceRow>(`SELECT * FROM client_ip_sources WHERE id = $1`, [Number(req.params.id)]);
  if (!stored || !isAdminOf(req, stored.site_id)) return res.status(404).json({ error: 'Source not found' });
  const p = parse({ ...(req.body ?? {}), site_id: stored.site_id }, stored);
  if ('error' in p) return res.status(400).json({ error: p.error });
  const s = secretColumns(p.config);
  const row = await queryOne<SourceRow>(
    `UPDATE client_ip_sources SET name = $2, address = $3, port = $4, version = $5, community_encrypted = $6, v3_user = $7,
            v3_auth_protocol = $8, v3_auth_key_encrypted = $9, v3_priv_protocol = $10, v3_priv_key_encrypted = $11, enabled = $12,
            role = $13
      WHERE id = $1 RETURNING *`,
    [stored.id, p.name, p.config.address, p.config.port, p.config.version, s.community_encrypted,
      p.config.version === 'v3' ? p.config.v3_user : null, p.config.version === 'v3' ? p.config.v3_auth_protocol : null,
      s.v3_auth_key_encrypted, p.config.version === 'v3' ? p.config.v3_priv_protocol : null, s.v3_priv_key_encrypted, p.enabled, p.role]);
  await sameRole(row!);
  if (stored.role !== p.role && !readsArp(p.role)) await query(`DELETE FROM gateway_networks WHERE source_id = $1`, [stored.id]);
  res.json(viewOf(row!));
});

// DELETE /api/client-ip-sources/:id — addresses already filled stay until a MikroTik reports others.
router.delete('/:id', async (req, res) => {
  const stored = await queryOne<SourceRow>(`SELECT * FROM client_ip_sources WHERE id = $1`, [Number(req.params.id)]);
  if (!stored || !isAdminOf(req, stored.site_id)) return res.status(404).json({ error: 'Source not found' });
  await query(`DELETE FROM client_ip_sources WHERE id = $1`, [stored.id]);
  res.json({ message: 'Removed' });
});

// POST /api/client-ip-sources/:id/run — read it now.
router.post('/:id/run', async (req, res) => {
  const stored = await queryOne<SourceRow>(`SELECT * FROM client_ip_sources WHERE id = $1`, [Number(req.params.id)]);
  if (!stored || !isAdminOf(req, stored.site_id)) return res.status(404).json({ error: 'Source not found' });
  const out = await runSource(stored);
  res.status(out.error ? 502 : 200).json(out);
});

export default router;
