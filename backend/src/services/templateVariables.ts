/**
 * Filling in a template's variables (#655) for a preview or a run: the
 * template's definitions, the interfaces of the devices it runs on, and the
 * values remembered per device.
 */
import { query, queryOne } from '../config/database';
import { fillVariables, hasVariables, storedDefs, variableNames, type VarDef } from '../utils/commandVariables';

/** A template's variable definitions; none when it's gone or has none. */
export async function templateDefs(templateId: unknown): Promise<VarDef[]> {
  const id = Number(templateId);
  if (!Number.isSafeInteger(id) || id <= 0) return [];
  const row = await queryOne<{ variables: unknown }>(`SELECT variables FROM command_templates WHERE id = $1`, [id]);
  return storedDefs(row?.variables);
}

/**
 * For interface variables: the devices that don't have that interface. A
 * device whose interfaces haven't been read yet isn't held against the value.
 */
async function interfaceErrors(defs: VarDef[], values: Record<string, string>, deviceIds: number[]): Promise<Record<string, string>> {
  const names = defs.filter((d) => d.type === 'interface' && values[d.name] !== undefined).map((d) => d.name);
  if (names.length === 0 || deviceIds.length === 0) return {};
  const rows = await query<{ device_id: number; device_name: string; name: string }>(
    `SELECT i.device_id, d.name AS device_name, i.name
       FROM interfaces i JOIN devices d ON d.id = i.device_id
      WHERE i.device_id = ANY($1::int[])`, [deviceIds]);
  const byDevice = new Map<number, { device: string; names: Set<string> }>();
  for (const r of rows) {
    const e = byDevice.get(r.device_id) ?? { device: r.device_name.trim(), names: new Set<string>() };
    e.names.add(r.name);
    byDevice.set(r.device_id, e);
  }
  const errors: Record<string, string> = {};
  for (const name of names) {
    const lacking = [...byDevice.values()].filter((e) => !e.names.has(values[name])).map((e) => e.device);
    if (lacking.length) {
      errors[name] = `${lacking.slice(0, 3).join(', ')}${lacking.length > 3 ? ` and ${lacking.length - 3} more` : ''} `
        + `${lacking.length === 1 ? 'has' : 'have'} no interface called ${values[name]}.`;
    }
  }
  return errors;
}

export type ResolvedCommand =
  | { ok: true; command: string; values: Record<string, string>; defs: VarDef[] }
  | { ok: false; error: string; errors: Record<string, string> };

/**
 * The command a preview shows and a run sends: its variables filled in from
 * `values`, or the template's defaults. Secrets stay as placeholders; they're
 * filled in only when the command goes to the device.
 */
export async function resolveCommand(command: string, templateId: unknown, values: unknown, deviceIds: number[]): Promise<ResolvedCommand> {
  if (!hasVariables(command)) return { ok: true, command, values: {}, defs: [] };
  const defs = await templateDefs(templateId);
  const filled = fillVariables(command, defs, values);
  const errors = 'errors' in filled ? filled.errors : await interfaceErrors(defs, filled.values, deviceIds);
  if (Object.keys(errors).length || 'errors' in filled) {
    const labels = new Map(defs.map((d) => [d.name, d.label || d.name]));
    const [first, why] = Object.entries(errors)[0];
    return { ok: false, errors, error: first === '_' ? why : `Check the variables. ${labels.get(first) ?? first}: ${why}` };
  }
  return { ok: true, command: filled.text, values: filled.values, defs };
}

/** Keep the values used on one device, to fill the form next time. */
export async function rememberValues(templateId: unknown, deviceId: number, command: string, values: Record<string, string>, user: string | null): Promise<void> {
  const id = Number(templateId);
  if (!Number.isSafeInteger(id) || id <= 0 || variableNames(command).length === 0) return;
  await query(
    `INSERT INTO command_template_values (template_id, device_id, var_values, updated_by)
     SELECT $1, $2, $3::jsonb, $4 WHERE EXISTS (SELECT 1 FROM command_templates WHERE id = $1)
     ON CONFLICT (template_id, device_id) DO UPDATE SET var_values = EXCLUDED.var_values, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [id, deviceId, JSON.stringify(values), user]);
}

export async function rememberedValues(templateId: number, deviceId: number): Promise<{ values: Record<string, string>; updated_at: string } | null> {
  const row = await queryOne<{ var_values: Record<string, string>; updated_at: string }>(
    `SELECT var_values, updated_at FROM command_template_values WHERE template_id = $1 AND device_id = $2`, [templateId, deviceId]);
  return row ? { values: row.var_values, updated_at: row.updated_at } : null;
}
