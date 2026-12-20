import { Router } from 'express';
import { query, queryOne } from '../config/database';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { strictId, devicesDenied } from '../utils/siteAccess';
import { isSiteScoped } from '../middleware/auth';
import { canSeeDeviceSecrets } from '../utils/redactSecrets';
import { parseVariableDefs, storedDefs, type VarDef } from '../utils/commandVariables';
import { rememberedValues } from '../services/templateVariables';
import { DeviceCollector, type DeviceRow } from '../services/mikrotik/DeviceCollector';
import { captureCommands, CAPTURE_SECTIONS, CAPTURE_LABELS, type CaptureSection } from '../utils/templateCapture';

/**
 * Saved command templates (#163).
 *
 * Asked for so the same command set can be run again by tag, device or across
 * the fleet without retyping it, and later reused as post-upgrade commands.
 * A template is only text: running it still goes through Bulk Commands, with
 * waves, halt-on-failure and Change Guard exactly as a typed command does.
 */
const router = Router();
router.use(requireAuth);

const MAX_COMMAND = 10_000;

function validate(body: Record<string, unknown>, partial: boolean): { error?: string; name?: string; description?: string | null; command?: string } {
  const out: { name?: string; description?: string | null; command?: string } = {};
  if (body.name !== undefined || !partial) {
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 100) return { error: 'name is required (up to 100 characters)' };
    out.name = name;
  }
  if (body.command !== undefined || !partial) {
    const command = String(body.command ?? '').replace(/\r\n/g, '\n').trim();
    if (!command) return { error: 'command is required' };
    if (command.length > MAX_COMMAND) return { error: `command is limited to ${MAX_COMMAND} characters` };
    out.command = command;
  }
  if (body.description !== undefined) {
    const d = String(body.description ?? '').trim();
    out.description = d ? d.slice(0, 1000) : null;
  }
  return out;
}

/**
 * The variable definitions to store (#655), for the command being saved: the
 * ones given, or else the ones kept, trimmed to the variables it uses.
 */
function variablesFor(body: Record<string, unknown>, command: string, kept: VarDef[] = []): { defs?: VarDef[]; error?: string } {
  const parsed = parseVariableDefs(body.variables !== undefined ? body.variables : kept, command);
  return 'error' in parsed ? { error: parsed.error } : { defs: parsed.defs };
}

const uniqueError = (e: unknown) => (e as { code?: string }).code === '23505';

router.get('/', async (_req, res) => {
  res.json(await query(
    `SELECT id, name, description, command, variables, created_by, created_at, updated_at
       FROM command_templates ORDER BY lower(name)`
  ));
});

// GET /command-templates/capture/sections — what a template can be captured from.
router.get('/capture/sections', (_req, res) => {
  res.json(CAPTURE_SECTIONS.map((key) => ({ key, label: CAPTURE_LABELS[key] })));
});

// GET /command-templates/capture?deviceId=&sections=dns,ntp — a draft template
// from a configured device (Discussion #85). Nothing is saved: the page opens
// it to check and edit first. For the same people who can save templates:
// fleet admins (GHSA-fv5m-vfmw-8h9v).
router.get('/capture', requireAdmin, async (req, res) => {
  const id = strictId(req.query.deviceId);
  if (!id) return res.status(400).json({ error: 'deviceId is required' });
  const sections = String(req.query.sections ?? '').split(',').filter(Boolean);
  const bad = sections.find((s) => !(CAPTURE_SECTIONS as readonly string[]).includes(s));
  if (bad || sections.length === 0) return res.status(400).json({ error: `sections must be some of ${CAPTURE_SECTIONS.join(', ')}` });
  const device = await queryOne<DeviceRow & { ros_version: string | null }>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const c = new DeviceCollector(device);
  let read: Awaited<ReturnType<DeviceCollector['readForCapture']>>;
  try {
    await c.connect();
    read = await c.readForCapture();
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read ${device.name}: ${(err as Error).message}` });
  } finally {
    c.disconnect();
  }
  const rosMajor = parseInt(String(device.ros_version ?? '7'), 10) || 7;
  const { lines, skipped } = captureCommands({ rosMajor, ...read }, sections as CaptureSection[]);
  return res.json({
    name: `From ${device.name}`,
    description: `Captured from ${device.name}${device.ros_version ? ` (RouterOS ${device.ros_version})` : ''}: `
      + sections.map((s) => CAPTURE_LABELS[s as CaptureSection].replace(/ \(.*\)$/, '')).join(', '),
    command: lines.join('\n'),
    skipped,
  });
});

router.post('/', requireAdmin, async (req, res) => {
  const v = validate(req.body ?? {}, false);
  if (v.error) return res.status(400).json({ error: v.error });
  const vars = variablesFor(req.body ?? {}, v.command!);
  if (vars.error) return res.status(400).json({ error: vars.error });
  try {
    const [row] = await query(
      `INSERT INTO command_templates (name, description, command, variables, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING *`,
      [v.name, v.description ?? null, v.command, JSON.stringify(vars.defs), req.user?.username ?? null]
    );
    return res.status(201).json(row);
  } catch (e) {
    if (uniqueError(e)) return res.status(409).json({ error: 'A template with that name already exists' });
    throw e;
  }
});

router.put('/:id', requireAdmin, async (req, res) => {
  const v = validate(req.body ?? {}, true);
  if (v.error) return res.status(400).json({ error: v.error });
  const sets: string[] = [];
  const params: unknown[] = [req.params.id];
  for (const k of ['name', 'description', 'command'] as const) {
    if (v[k] !== undefined) { params.push(v[k]); sets.push(`${k} = $${params.length}`); }
  }
  // A new command keeps the definitions of the variables it still uses (#655).
  if (v.command !== undefined || req.body?.variables !== undefined) {
    const cur = await queryOne<{ command: string; variables: unknown }>(`SELECT command, variables FROM command_templates WHERE id = $1`, [req.params.id]);
    if (!cur) return res.status(404).json({ error: 'Template not found' });
    const vars = variablesFor(req.body ?? {}, v.command ?? cur.command, storedDefs(cur.variables));
    if (vars.error) return res.status(400).json({ error: vars.error });
    params.push(JSON.stringify(vars.defs)); sets.push(`variables = $${params.length}::jsonb`);
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  try {
    const [row] = await query(
      `UPDATE command_templates SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, params
    );
    if (!row) return res.status(404).json({ error: 'Template not found' });
    return res.json(row);
  } catch (e) {
    if (uniqueError(e)) return res.status(409).json({ error: 'A template with that name already exists' });
    throw e;
  }
});

// GET /command-templates/:id/values?deviceId= — the values the template last
// ran with on that device (#655), to fill its form again. Null when none.
router.get('/:id/values', async (req, res) => {
  const id = strictId(req.params.id);
  const deviceId = strictId(req.query.deviceId);
  if (!id || !deviceId) return res.status(400).json({ error: 'A template and a device are required' });
  // What was typed into a command is an operator's to see, as its output is:
  // a value can be a password. Others, and devices out of reach, answer as none.
  const hidden = isSiteScoped(req.user)
    ? (await devicesDenied(req.user!, [deviceId], 'operator')).length > 0
    : !canSeeDeviceSecrets(req.user);
  if (hidden) return res.json({ values: null, updated_at: null });
  const r = await rememberedValues(id, deviceId);
  return res.json({ values: r?.values ?? null, updated_at: r?.updated_at ?? null });
});

router.delete('/:id', requireAdmin, async (req, res) => {
  const rows = await query(`DELETE FROM command_templates WHERE id = $1 RETURNING id`, [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Template not found' });
  return res.json({ ok: true });
});

export default router;
