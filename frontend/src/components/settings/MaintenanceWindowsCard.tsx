import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { maintenanceApi, devicesApi, sitesApi, type MaintenanceWindow } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import DevicePicker from '../devices/DevicePicker';
import {
  WEEKDAYS_SHORT, dayName, describeRepeat, emptyWindowForm, formatSpan, weeklyCronFor, windowFormErrors, windowFormFrom, windowPayload,
  type WindowForm, type WindowScope, type WindowTiming,
} from '../../utils/maintenanceWindows';

/**
 * Maintenance windows (P2-26, #674).
 *
 * Planned downtime: while a window is on, the devices it covers don't alert
 * when they go offline, and an outage that starts in it doesn't count against
 * availability. A window covers one site, chosen devices, or every device,
 * and runs once or every week on the days chosen, at a time in the manager's
 * time zone. The form refuses what the server would (utils/maintenanceWindows).
 */

const SCOPES: { v: WindowScope; label: string }[] = [
  { v: 'devices', label: 'Chosen devices' },
  { v: 'site', label: 'A site' },
  { v: 'all', label: 'Every device' },
];
const TIMINGS: { v: WindowTiming; label: string }[] = [
  { v: 'once', label: 'Once' },
  { v: 'weekly', label: 'Every week' },
];

const errorOf = (e: unknown, fallback: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

export default function MaintenanceWindowsCard({ timeZone }: { timeZone: string }) {
  const { formatClockTime, formatDateTime } = useDateTimeFormat();
  const qc = useQueryClient();
  const user = useAuthStore((st) => st.user);
  // Operators plan maintenance too (the server checks each device or site).
  const canWrite = user?.role === 'admin' || user?.role === 'operator';
  const fleetWide = !user?.siteRoles;

  const [form, setForm] = useState<WindowForm>(emptyWindowForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<WindowForm>) => setForm((f) => ({ ...f, ...patch }));

  const { data: windows = [] } = useQuery({
    queryKey: ['maintenance-windows'],
    queryFn: () => maintenanceApi.list().then((r) => r.data),
  });
  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then((r) => r.data),
  });
  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => sitesApi.list().then((r) => r.data),
    staleTime: 300_000,
  });
  const deviceName = (id: number) => devices.find((d) => d.id === id)?.name ?? `#${id}`;

  const closeForm = () => {
    setForm(emptyWindowForm());
    setEditingId(null);
    setFormOpen(false);
    setTouched(false);
    setError('');
  };
  const save = useMutation({
    mutationFn: () => (editingId == null
      ? maintenanceApi.create(windowPayload(form))
      : maintenanceApi.update(editingId, windowPayload(form))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['maintenance-windows'] });
      closeForm();
    },
    onError: (e: unknown) => setError(errorOf(e, 'Could not save the window')),
  });
  const remove = useMutation({
    mutationFn: (id: number) => maintenanceApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['maintenance-windows'] }),
  });
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) => maintenanceApi.update(id, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['maintenance-windows'] }),
  });

  const errors = windowFormErrors(form);
  const shown = touched ? errors : {};
  const startEdit = (mw: MaintenanceWindow) => {
    setForm(windowFormFrom(mw));
    setEditingId(mw.id);
    setFormOpen(true);
    setTouched(false);
    setError('');
  };
  const submit = () => {
    setTouched(true);
    if (Object.keys(errors).length === 0) save.mutate();
  };

  const repeatCron = form.timing === 'weekly' ? weeklyCronFor(form.days, form.time) : null;
  const scopeOptions = fleetWide ? SCOPES : SCOPES.filter((s) => s.v !== 'all');

  return (
    <div className="settings-section">
      <div className="flex items-center justify-between gap-3 mb-1">
        <h3 className="text-sm font-semibold text-ink">Maintenance Windows</h3>
        {canWrite && !formOpen && (
          <button type="button" className="btn-primary text-sm flex items-center gap-2" onClick={() => { closeForm(); setFormOpen(true); }}>
            <Plus className="w-4 h-4" /> Add window
          </button>
        )}
      </div>
      <p className="text-xs text-ink-3 mb-4">
        Planned downtime. While a window is on, the devices it covers don&apos;t alert when they go
        offline, and an outage that starts in it doesn&apos;t count against availability. Reboots and
        upgrades MikroMan runs itself count as planned without a window.
      </p>

      {canWrite && formOpen && (
        <div className="space-y-3 mb-5 rounded-lg border border-line-soft p-3">
          <h4 className="text-sm font-semibold text-ink">{editingId == null ? 'New Maintenance Window' : 'Edit Maintenance Window'}</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="mw-name" className="text-xs text-ink-3">Name</label>
              <input id="mw-name" type="text" placeholder="e.g. Sunday updates" value={form.name} maxLength={100}
                     onChange={(e) => set({ name: e.target.value })} className="input text-sm"
                     aria-invalid={!!shown.name} />
              {shown.name && <p className="text-xs text-red-600">{shown.name}</p>}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="mw-note" className="text-xs text-ink-3">Note (optional)</label>
              <input id="mw-note" type="text" placeholder="What the work is, a ticket number" value={form.note} maxLength={500}
                     onChange={(e) => set({ note: e.target.value })} className="input text-sm" />
            </div>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-xs text-ink-3 mb-1">What it covers</legend>
            <div className="flex flex-wrap gap-3 text-sm" role="radiogroup">
              {scopeOptions.map((s) => (
                <label key={s.v} className="flex items-center gap-1.5">
                  <input type="radio" name="mw-scope" checked={form.scope === s.v} onChange={() => set({ scope: s.v })} />
                  {s.label}
                </label>
              ))}
            </div>
            {form.scope === 'site' && (
              <select className="input text-sm w-auto" value={form.siteId ?? ''} aria-label="Site"
                      onChange={(e) => set({ siteId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Choose a site…</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
            {form.scope === 'site' && (
              <p className="text-xs text-ink-3">Every device in the site, also ones added later.</p>
            )}
            {form.scope === 'devices' && (
              <div className="space-y-1">
                <p className="text-xs text-ink-2">{form.deviceIds.length} selected</p>
                <DevicePicker devices={devices} selected={form.deviceIds} onChange={(ids) => set({ deviceIds: ids })} maxHeight="max-h-56" />
              </div>
            )}
            {shown.scope && <p className="text-xs text-red-600">{shown.scope}</p>}
          </fieldset>

          {form.timing === 'custom' ? (
            <p className="text-xs text-ink-3">
              This window repeats on a schedule set through the API. Saving keeps its schedule.
            </p>
          ) : (
            <fieldset className="space-y-2">
              <legend className="text-xs text-ink-3 mb-1">When</legend>
              <div className="flex flex-wrap gap-3 text-sm" role="radiogroup">
                {TIMINGS.map((t) => (
                  <label key={t.v} className="flex items-center gap-1.5">
                    <input type="radio" name="mw-timing" checked={form.timing === t.v} onChange={() => set({ timing: t.v })} />
                    {t.label}
                  </label>
                ))}
              </div>
              {form.timing === 'once' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mw-start" className="text-xs text-ink-3">Start</label>
                    <input id="mw-start" type="datetime-local" value={form.start}
                           onChange={(e) => set({ start: e.target.value })} className="input text-sm" />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mw-end" className="text-xs text-ink-3">End</label>
                    <input id="mw-end" type="datetime-local" value={form.end}
                           onChange={(e) => set({ end: e.target.value })} className="input text-sm" aria-invalid={!!errors.end && !!form.end} />
                  </div>
                  {/* Said as soon as both are filled in, not only on save. */}
                  {(shown.end || (form.start && form.end && errors.end)) && <p className="text-xs text-red-600 sm:col-span-2">{errors.end}</p>}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days of the week">
                    {WEEKDAYS_SHORT.map((d, i) => (
                      <label key={d} title={dayName(i)}
                             className={clsx('px-2 py-1 rounded border text-xs cursor-pointer select-none',
                               form.days.includes(i) ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' : 'border-gray-300 dark:border-slate-600 text-ink-2')}>
                        <input type="checkbox" className="sr-only" checked={form.days.includes(i)}
                               onChange={(e) => set({ days: e.target.checked ? [...form.days, i] : form.days.filter((x) => x !== i) })} />
                        {d}
                      </label>
                    ))}
                  </div>
                  {shown.days && <p className="text-xs text-red-600">{shown.days}</p>}
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="mw-time" className="text-xs text-ink-3">Starts at ({timeZone})</label>
                      <input id="mw-time" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} className="input text-sm w-auto" />
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-ink-3">Lasts</span>
                      <div className="flex items-center gap-1 text-sm">
                        <input type="number" min={0} max={168} value={form.hours} aria-label="Hours"
                               onChange={(e) => set({ hours: e.target.value })} className="input text-sm w-20" />
                        <span className="text-ink-3">h</span>
                        <input type="number" min={0} max={59} value={form.minutes} aria-label="Minutes"
                               onChange={(e) => set({ minutes: e.target.value })} className="input text-sm w-20" />
                        <span className="text-ink-3">min</span>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="mw-from" className="text-xs text-ink-3">From (optional)</label>
                      <input id="mw-from" type="date" value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} className="input text-sm w-auto" />
                    </div>
                  </div>
                  {(shown.time || errors.duration) && <p className="text-xs text-red-600">{shown.time || errors.duration}</p>}
                  {repeatCron && (
                    <p className="text-xs text-ink-3">
                      {describeRepeat(repeatCron, timeZone, formatClockTime)}
                      {!errors.duration && `, for ${formatSpan(((Number(form.hours) || 0) * 60 + (Number(form.minutes) || 0)) * 60)}`}
                    </p>
                  )}
                </div>
              )}
            </fieldset>
          )}

          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex items-center gap-2">
            <button type="button" onClick={submit} disabled={save.isPending} className="btn-primary text-sm">
              {editingId == null ? 'Create window' : 'Save changes'}
            </button>
            <button type="button" onClick={closeForm} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        {(windows as MaintenanceWindow[]).map((mw) => {
          const now = new Date();
          const start = new Date(mw.start_at);
          const end = new Date(mw.end_at);
          const repeating = !!mw.recurring_cron;
          const isOn = mw.active && (mw.open_until != null || (!repeating && now >= start && now <= end));
          const isPast = !repeating && now > end;
          const editable = canWrite && mw.can_edit !== false;
          return (
            <div key={mw.id} className={clsx('flex items-center justify-between gap-3 p-3 rounded-lg',
              isOn ? 'border border-yellow-400 dark:border-yellow-600' : '')} style={{ background: 'var(--surface-2)' }}>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-ink">{mw.name}</span>
                  {isOn && (
                    <span className="text-xs px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400"
                          title={mw.open_until ? `Until ${formatDateTime(mw.open_until)}` : undefined}>On now</span>
                  )}
                  {isPast && <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 dark:bg-slate-700 dark:text-slate-400">Expired</span>}
                  {mw.quick && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" title={mw.created_by ? `Quick maintenance started by ${mw.created_by}` : 'Quick maintenance'}>Quick</span>}
                  {!mw.active && <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-400 dark:bg-slate-700 dark:text-slate-500">Disabled</span>}
                </div>
                <div className="text-xs text-ink-3 mt-0.5">
                  {repeating
                    ? `${describeRepeat(mw.recurring_cron!, timeZone, formatClockTime)} for ${formatSpan((end.getTime() - start.getTime()) / 1000)}, from ${start.toLocaleDateString()}`
                    : end.getTime() - start.getTime() > 10 * 365 * 86_400_000
                      ? `From ${formatDateTime(start, { month: 'numeric', second: '2-digit' })} until turned off`
                      : `${formatDateTime(start, { month: 'numeric', second: '2-digit' })} – ${formatDateTime(end, { month: 'numeric', second: '2-digit' })}`}
                  {' · '}
                  {mw.site_id != null
                    ? `Every device in ${mw.site_name ?? 'one site'}`
                    : mw.device_ids.length === 0
                    ? 'Every device'
                    : mw.device_ids.length <= 3
                      ? mw.device_ids.map(deviceName).join(', ')
                      : `${mw.device_ids.length} devices`}
                </div>
                {mw.note && <div className="text-xs text-ink-2 mt-0.5 break-words">{mw.note}</div>}
              </div>
              {editable && (
                <div className="flex items-center gap-2 flex-shrink-0">
                  {!mw.quick && (
                    <button type="button" onClick={() => startEdit(mw)} aria-label={`Edit ${mw.name}`}
                            className="p-1 rounded text-gray-400 hover:text-blue-600 transition-colors">
                      <Pencil className="w-4 h-4" />
                    </button>
                  )}
                  <button type="button" onClick={() => toggle.mutate({ id: mw.id, active: !mw.active })}
                          className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-slate-600 text-ink-3 hover:text-gray-700 dark:hover:text-slate-300">
                    {mw.active ? 'Disable' : 'Enable'}
                  </button>
                  <button type="button" onClick={() => { if (confirm(`Delete the maintenance window "${mw.name}"? Outages it already marked as planned stay planned.`)) remove.mutate(mw.id); }}
                          className="p-1 rounded text-gray-400 hover:text-red-500 transition-colors" aria-label={`Delete ${mw.name}`}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {(windows as MaintenanceWindow[]).length === 0 && (
          <p className="text-sm text-ink-3 text-center py-4">No maintenance windows yet</p>
        )}
      </div>
    </div>
  );
}
