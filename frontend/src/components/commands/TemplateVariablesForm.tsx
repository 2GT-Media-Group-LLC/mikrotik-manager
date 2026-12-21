import { Variable } from 'lucide-react';
import { VAR_TYPE_EXAMPLES, type VarDef } from '../../utils/commandVariables';

/**
 * The form for a command's {{var:name}} values (#655), on Bulk Commands.
 *
 * One field per variable, with the template's label, default and type.
 * Values are checked here as they're typed, and again on the server; the
 * commands with the values filled in are what the preview shows and what runs.
 */
export default function TemplateVariablesForm({
  defs, values, errors, onChange, interfaces, deviceCount, remembered, finalCommand, serverError,
}: {
  defs: VarDef[];
  values: Record<string, string>;
  /** Why a value can't be used, by variable. */
  errors: Record<string, string>;
  onChange: (name: string, value: string) => void;
  /** The interfaces every selected device has; null when not known. */
  interfaces: string[] | null;
  deviceCount: number;
  /** When the values were filled from the last run on this device. */
  remembered: string | null;
  /** The commands with the values filled in, from the preview. */
  finalCommand: string | null;
  serverError: string | null;
}) {
  return (
    <div className="rounded-lg border border-gray-200 dark:border-slate-700 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200 flex items-center gap-1.5">
          <Variable className="w-4 h-4 text-blue-500" /> Variables
        </h2>
        <span className="text-[11px] text-gray-500 dark:text-slate-400">
          {deviceCount > 1
            ? `The same values are used on all ${deviceCount} devices.`
            : remembered ? `Filled in from the last run on this device, ${remembered}.` : 'Filled in where the command says {{var:…}}.'}
        </span>
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        {defs.map((d) => {
          const err = errors[d.name];
          const value = values[d.name] ?? '';
          const placeholder = d.default ? `Default: ${d.default}` : VAR_TYPE_EXAMPLES[d.type];
          const inputClass = `input mt-1 w-full text-sm ${err ? 'border-red-400 dark:border-red-500' : ''}`;
          const describedBy = err ? `var-err-${d.name}` : undefined;
          return (
            <label key={d.name} className="block text-xs">
              <span className="text-gray-700 dark:text-slate-300">{d.label || d.name}</span>
              {d.label && <span className="ml-1.5 font-mono text-[11px] text-gray-400">{d.name}</span>}
              {d.type === 'interface' && interfaces && interfaces.length > 0 ? (
                <select className={inputClass} value={value} aria-invalid={!!err} aria-describedby={describedBy}
                        onChange={(e) => onChange(d.name, e.target.value)}>
                  <option value="">{d.default ? `Default: ${d.default}` : 'Choose an interface…'}</option>
                  {value && !interfaces.includes(value) && <option value={value}>{value}</option>}
                  {interfaces.map((i) => <option key={i} value={i}>{i}</option>)}
                </select>
              ) : (
                <input className={`${inputClass} ${d.type === 'text' ? '' : 'font-mono'}`} value={value} placeholder={placeholder}
                       spellCheck={false} aria-invalid={!!err} aria-describedby={describedBy}
                       inputMode={d.type === 'vlan' || d.type === 'integer' ? 'numeric' : undefined}
                       onChange={(e) => onChange(d.name, e.target.value)} />
              )}
              {err && <span id={describedBy} className="block text-[11px] text-red-600 dark:text-red-400 mt-0.5">{err}</span>}
              {!err && d.type === 'interface' && deviceCount > 0 && !interfaces?.length && (
                <span className="block text-[11px] text-gray-400 mt-0.5">
                  {interfaces
                    ? 'The selected devices have no interface in common.'
                    : 'Type the name. It’s checked against each device’s interfaces before it runs.'}
                </span>
              )}
            </label>
          );
        })}
      </div>
      {serverError && <p className="text-xs text-red-600 dark:text-red-400">{serverError}</p>}
      <div>
        <span className="text-xs text-gray-500 dark:text-slate-400">Commands with these values</span>
        {finalCommand != null ? (
          <pre className="mt-1 text-xs font-mono bg-gray-50 dark:bg-slate-900/60 rounded p-2.5 overflow-x-auto whitespace-pre text-gray-700 dark:text-slate-300 max-h-60">
            {finalCommand}
          </pre>
        ) : (
          <p className="mt-1 text-xs text-gray-400 dark:text-slate-500">
            {Object.keys(errors).length ? 'Fill in every variable to see them.' : deviceCount === 0 ? 'Choose devices to see them.' : 'Loading…'}
          </p>
        )}
      </div>
    </div>
  );
}
