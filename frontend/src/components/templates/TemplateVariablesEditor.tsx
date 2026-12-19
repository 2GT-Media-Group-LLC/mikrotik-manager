import {
  VAR_TYPES, VAR_TYPE_LABELS, VAR_TYPE_EXAMPLES, MAX_LABEL, checkValue, defsFor, malformedVariable, quotedEverywhere,
  type VarDef, type VarType,
} from '../../utils/commandVariables';

/** Why each default can't be used, by variable; and a reason for a placeholder written wrong. */
export function variableEditorErrors(command: string, defs: readonly VarDef[]): Record<string, string> {
  const malformed = malformedVariable(command);
  if (malformed) return { _: malformed };
  const quoted = quotedEverywhere(command);
  const errors: Record<string, string> = {};
  for (const d of defsFor(command, defs)) {
    if (d.label.length > MAX_LABEL) errors[d.name] = `A label is up to ${MAX_LABEL} characters.`;
    const why = d.default.trim() ? checkValue(d.default.trim(), d.type, quoted.get(d.name) ?? false) : null;
    if (why) errors[d.name] = `Default: ${why}`;
  }
  return errors;
}

/**
 * Each {{var:name}} in a template's commands (#655): the label the form shows,
 * the type its value is checked as, and a default. The rows follow the
 * commands: a variable added to them gets a row, one removed loses it.
 */
export default function TemplateVariablesEditor({ command, defs, onChange }: {
  command: string;
  defs: VarDef[];
  onChange: (defs: VarDef[]) => void;
}) {
  const rows = defsFor(command, defs);
  const errors = variableEditorErrors(command, defs);
  const update = (name: string, patch: Partial<VarDef>) => {
    const current = rows.find((r) => r.name === name)!;
    onChange([...defs.filter((d) => d.name !== name), { ...current, ...patch }]);
  };

  if (errors._) return <p className="text-xs text-red-600 dark:text-red-400">{errors._}</p>;
  if (rows.length === 0) {
    return (
      <p className="text-xs text-gray-500 dark:text-slate-400">
        Put <code className="font-mono">{'{{var:name}}'}</code> in the commands for a value asked for each time the template runs,
        such as a site name or a VLAN ID.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <div>
        <h3 className="text-sm font-medium text-gray-700 dark:text-slate-300">Variables</h3>
        <p className="text-xs text-gray-500 dark:text-slate-400">
          Asked for when the template runs, and checked before anything is sent. Leave a default empty to make the value required.
        </p>
      </div>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.name}>
            <div className="grid grid-cols-1 sm:grid-cols-[minmax(8rem,auto)_1fr_auto_1fr] gap-2 items-center">
              <code className="font-mono text-xs text-gray-700 dark:text-slate-300 truncate" title={`{{var:${r.name}}}`}>{r.name}</code>
              <input className="input text-sm" placeholder="Label (optional)" value={r.label} maxLength={MAX_LABEL}
                     aria-label={`Label for ${r.name}`} onChange={(e) => update(r.name, { label: e.target.value })} />
              <select className="input text-sm w-auto" value={r.type} aria-label={`Type of ${r.name}`}
                      onChange={(e) => update(r.name, { type: e.target.value as VarType })}>
                {VAR_TYPES.map((t) => <option key={t} value={t}>{VAR_TYPE_LABELS[t]}</option>)}
              </select>
              <input className={`input text-sm font-mono ${errors[r.name] ? 'border-red-400 dark:border-red-500' : ''}`}
                     placeholder={VAR_TYPE_EXAMPLES[r.type] ? `Default, e.g. ${VAR_TYPE_EXAMPLES[r.type]}` : 'Default (optional)'}
                     value={r.default} spellCheck={false} aria-label={`Default for ${r.name}`} aria-invalid={!!errors[r.name]}
                     onChange={(e) => update(r.name, { default: e.target.value })} />
            </div>
            {errors[r.name] && <p className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">{errors[r.name]}</p>}
          </div>
        ))}
      </div>
      {rows.some((r) => r.type === 'interface') && (
        <p className="text-[11px] text-gray-400 dark:text-slate-500">
          An interface is picked from the interfaces the devices it runs on have.
        </p>
      )}
    </div>
  );
}
