import { useId } from 'react';
import { intervalChoices, monitorFormError, offlineAfter, type MonitorForm } from '../../utils/pingMonitor';

/** "Monitor with ping" and its two settings (#708), for a node and a client alike. */
export default function MonitorFields({ form, onChange, disabled }: { form: MonitorForm; onChange: (f: MonitorForm) => void; disabled?: boolean }) {
  const id = useId();
  const error = monitorFormError(form);
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm font-medium text-ink cursor-pointer">
        <input type="checkbox" checked={form.enabled} disabled={disabled} onChange={(e) => onChange({ ...form, enabled: e.target.checked })} />
        Monitor with ping
      </label>
      {form.enabled && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor={`${id}-i`}>Ping every</label>
              <select id={`${id}-i`} className="input" value={form.intervalSec} disabled={disabled} onChange={(e) => onChange({ ...form, intervalSec: Number(e.target.value) })}>
                {intervalChoices(form.intervalSec).map((i) => <option key={i.sec} value={i.sec}>{i.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor={`${id}-f`}>Offline after missed pings</label>
              <input id={`${id}-f`} className="input" type="number" inputMode="numeric" min={1} max={10} value={form.failThreshold} disabled={disabled}
                aria-invalid={!!error} onChange={(e) => onChange({ ...form, failThreshold: e.target.value })} />
            </div>
          </div>
          {error ? <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>
            : (
              <p className="text-xs text-ink-3">
                Offline means it hasn&apos;t answered ping for about {offlineAfter(form)}. Some computers and firewalls never answer ping.
              </p>
            )}
        </>
      )}
    </div>
  );
}
