import { useIsAdminIn } from '../hooks/useCanWrite';
import { useMemo, useState } from 'react';
import type { Device } from '../types';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import { Terminal, AlertTriangle, Play, ShieldCheck, ChevronDown, ChevronRight, Ban, Download, CalendarClock } from 'lucide-react';
import { commandsApi, commandTemplatesApi, devicesApi, type CommandRunDetail, type CommandSchedule, type CommandTemplate, sitesApi, tagsApi} from '../services/api';
import ScheduleForm from '../components/commands/ScheduleForm';
import SchedulesCard from '../components/commands/SchedulesCard';
import CommandTemplateBar from '../components/commands/CommandTemplateBar';
import TemplateVariablesForm from '../components/commands/TemplateVariablesForm';
import { defsFor, effectiveValue, formErrors, malformedVariable, commonInterfaces } from '../utils/commandVariables';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import DevicePicker from '../components/devices/DevicePicker';
import SelectVisibleDevicesButton from '../components/devices/SelectVisibleDevicesButton';
import { checklistShown } from '../utils/deviceChecklist';

/**
 * Bulk command execution.
 *
 * The controls here are the feature. A shell loop already runs a command on many
 * hosts; what it cannot do is stop after the first wave once it becomes clear the
 * command was wrong. Wave size and halt-on-failure are therefore prominent, and
 * the guards default on — with a single deliberate switch to turn them off,
 * because a tool that refuses to cut is not a sharp tool (#118).
 */

/**
 * Pull the CSV through the authenticated client and hand it to the browser.
 *
 * A plain download link cannot carry the Bearer header, so it would 401.
 */
async function downloadCsv(runId: number): Promise<void> {
  const res = await commandsApi.exportCsv(runId);
  const url = URL.createObjectURL(res.data as Blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `command-run-${runId}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function CommandsPage() {
  const queryClient = useQueryClient();
  const [command, setCommand] = useState('');
  // The template loaded, for its variables' labels, types and defaults (#655).
  const [template, setTemplate] = useState<CommandTemplate | null>(null);
  // Values typed into the variables form, for the template they were typed for.
  const [typed, setTyped] = useState<{ templateId: number | null; values: Record<string, string> }>({ templateId: null, values: {} });
  const { formatDateTime } = useDateTimeFormat();
  // Run from the Templates page arrives as /commands?template=ID.
  const [searchParams] = useSearchParams();
  const initialTemplateId = Number(searchParams.get('template')) || null;
  const [selected, setSelected] = useState<number[]>([]);
  // The picker's search, so All and the tag buttons select only what it shows.
  const [pickerSearch, setPickerSearch] = useState('');

  const { data: tags = [] } = useQuery({
    queryKey: ['tags'],
    queryFn: () => tagsApi.list().then(r => r.data),
  });
  const [waveSize, setWaveSize] = useState(1);
  const [haltOnFailure, setHaltOnFailure] = useState(true);
  const [useGuard, setUseGuard] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  // Running and scheduling commands is for admins (#411).
  const canWrite = useIsAdminIn(null);
  const [openRun, setOpenRun] = useState<number | null>(null);
  // Scheduling (#359): the form is open for a new schedule ('new') or one being edited.
  const [scheduling, setScheduling] = useState<'new' | CommandSchedule | null>(null);
  const { data: scheduleData } = useQuery({
    queryKey: ['command-schedules'],
    queryFn: () => commandsApi.listSchedules().then(r => r.data),
    refetchInterval: 30_000,
  });
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
  });
  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => sitesApi.list().then(r => r.data),
    staleTime: 300_000,
  });
  const siteNames = useMemo(() => new Map(sites.map(s => [s.id, s.name])), [sites]);
  const shownDevices = checklistShown(devices, pickerSearch, siteNames);

  const { data: runs = [] } = useQuery({
    queryKey: ['command-runs'],
    queryFn: () => commandsApi.listRuns().then(r => r.data),
    refetchInterval: 5_000,
  });

  const { data: detail } = useQuery<CommandRunDetail>({
    queryKey: ['command-run', openRun],
    queryFn: () => commandsApi.getRun(openRun!).then(r => r.data),
    enabled: openRun != null,
    refetchInterval: 3_000,
  });

  // {{var:name}} (#655): one field per variable, filled from what's typed, else
  // the values last used on this device (one device only), else the default.
  const defs = useMemo(() => defsFor(command, template?.variables), [command, template]);
  const malformed = malformedVariable(command);
  const hasVars = defs.length > 0 || !!malformed;
  const singleDevice = selected.length === 1 ? selected[0] : null;
  const { data: remembered } = useQuery({
    queryKey: ['template-values', template?.id, singleDevice],
    queryFn: () => commandTemplatesApi.rememberedValues(template!.id, singleDevice!).then(r => r.data),
    enabled: !!template && singleDevice != null && defs.length > 0,
  });
  const typedValues = useMemo(() => (typed.templateId === (template?.id ?? null) ? typed.values : {}), [typed, template]);
  const varValues = useMemo(() => ({
    ...(template && singleDevice != null && remembered?.values ? remembered.values : {}),
    ...typedValues,
  }), [template, singleDevice, remembered, typedValues]);
  const setVarValue = (name: string, value: string) => setTyped({ templateId: template?.id ?? null, values: { ...typedValues, [name]: value } });
  // Interface variables are picked from the interfaces every selected device has.
  const ifaceIds = defs.some(d => d.type === 'interface') && selected.length <= 25 ? selected : [];
  const ifaceQueries = useQueries({
    queries: ifaceIds.map(id => ({
      queryKey: ['interfaces', id],
      queryFn: () => devicesApi.getInterfaces(id).then(r => r.data),
      staleTime: 60_000,
    })),
  });
  const interfaces = ifaceIds.length && ifaceQueries.every(q => q.data)
    ? commonInterfaces(ifaceQueries.map(q => q.data!.map(i => i.name)))
    : null;
  const varErrors = hasVars ? (malformed ? { _: malformed } : formErrors(command, defs, varValues, interfaces)) : {};
  const varsReady = Object.keys(varErrors).length === 0;
  const sentValues = useMemo(() => Object.fromEntries(defs.map(d => [d.name, effectiveValue(d, varValues)])), [defs, varValues]);
  const varsBody = hasVars ? { template_id: template?.id ?? null, variables: sentValues } : undefined;

  const { data: preview, isFetching: previewLoading, error: previewError } = useQuery({
    queryKey: ['command-preview', command, selected, waveSize, varsBody ?? null],
    queryFn: () => commandsApi.preview(command, selected, waveSize, varsBody).then(r => r.data),
    enabled: command.trim().length > 0 && selected.length > 0 && varsReady,
    // A refused value won't be accepted on a second try.
    retry: (n, e) => (e as { response?: { status?: number } })?.response?.status !== 400 && n < 3,
  });
  const previewRefusal = (previewError as { response?: { data?: { error?: string; errors?: Record<string, string> } } } | null)?.response?.data;

  const startRun = useMutation({
    meta: { inlineError: true },
    mutationFn: () => commandsApi.createRun({
      name: (hasVars && template ? template.name : command).slice(0, 60), command, device_ids: selected, ...varsBody,
      wave_size: waveSize, halt_on_failure: haltOnFailure,
      use_change_guard: useGuard, start: true,
      // The server checks this too (U3).
      acknowledge_risk: acknowledged,
    }),
    onSuccess: (r) => {
      setOpenRun(r.data.id);
      setAcknowledged(false);
      queryClient.invalidateQueries({ queryKey: ['command-runs'] });
      queryClient.invalidateQueries({ queryKey: ['template-values'] });
    },
  });


  const risky = preview?.risky ?? false;
  // Guards off on a command that can sever management is the one combination
  // worth insisting the operator states out loud.
  const needsAck = risky && !useGuard;
  const sshOnlySelected = (devices as Device[]).filter((d) => d.ssh_only && selected.includes(d.id));
  // Not until the preview for exactly this command is in: running ahead of it
  // skipped the risk check and its acknowledgement (outside review U3).
  const previewCurrent = !!preview && !previewLoading && preview.source === command;
  // Running needs write access on the server (U10).
  const canRun = canWrite && command.trim() && selected.length > 0 && varsReady && previewCurrent && (!needsAck || acknowledged) && !startRun.isPending;
  // A schedule has no form for variables: it gets the commands with them filled in.
  const scheduleCommand = hasVars ? (varsReady && previewCurrent ? preview.command : null) : command;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Terminal className="w-5 h-5 text-blue-500" /> Bulk Commands
        </h1>
        <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 max-w-3xl">
          Run RouterOS console commands across many devices, in waves, stopping at the first
          failure. Put several commands on separate lines to run them in order. Commands run over
          SSH, so console syntax such as <code>:put</code> works.
        </p>
      </div>

      <div className="card p-5 space-y-4">
        <CommandTemplateBar command={command} onLoad={setCommand} onTemplate={setTemplate} initialTemplateId={initialTemplateId} />
        <label className="block">
          <span className="text-sm font-medium text-gray-700 dark:text-slate-300">Command</span>
          <textarea
            value={command} onChange={e => setCommand(e.target.value)}
            rows={4} spellCheck={false}
            placeholder="/system note set note=&quot;maintenance window&quot;"
            className="input mt-1 w-full font-mono text-sm"
          />
        </label>

        {malformed && <p className="text-xs text-red-600 dark:text-red-400">{malformed}</p>}

        {defs.length > 0 && (
          <TemplateVariablesForm
            defs={defs} values={varValues} onChange={setVarValue}
            errors={{ ...(previewRefusal?.errors ?? {}), ...varErrors }}
            interfaces={interfaces} deviceCount={selected.length}
            remembered={template && singleDevice != null && remembered?.updated_at && !Object.keys(typedValues).length
              ? formatDateTime(new Date(remembered.updated_at)) : null}
            finalCommand={varsReady && previewCurrent ? preview.command : null}
            serverError={previewRefusal?.error && !previewRefusal.errors ? previewRefusal.error : null}
          />
        )}

        {risky && (
          <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-700/60 dark:bg-amber-900/20">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="text-amber-800 dark:text-amber-300">
              <div className="font-medium">This command can cut management access.</div>
              <ul className="mt-1 list-disc list-inside">
                {preview?.reasons.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
              <p className="mt-1">
                It is not blocked — you may know exactly why you are running it. With Change Guard on,
                a device that stops answering afterwards restores itself.
              </p>
            </div>
          </div>
        )}

        {/* Devices */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-700 dark:text-slate-300">
              Devices {selected.length > 0 && `(${selected.length} selected)`}
            </span>
            <div className="flex gap-2 text-xs items-center flex-wrap">
              <SelectVisibleDevicesButton className="underline text-blue-600 dark:text-blue-400"
                title={pickerSearch.trim() ? 'Select the devices the search shows' : 'Select every device'}
                devices={shownDevices} onSelect={setSelected}>All</SelectVisibleDevicesButton>
              <button className="underline text-blue-600 dark:text-blue-400"
                      onClick={() => setSelected([])}>None</button>
              {/* Selecting by tag is what makes a tag worth having: it is the one
                  grouping that crosses sites and device types, and until now
                  nothing consumed it (#149). */}
              {tags.filter(t => devices.some(d => d.tags?.some(dt => dt.id === t.id))).map(t => (
                <button
                  key={t.id}
                  onClick={() => setSelected(shownDevices.filter(d => d.tags?.some(dt => dt.id === t.id)).map(d => d.id))}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
                  style={{ background: `${t.color}22`, color: t.color }}
                  title={pickerSearch.trim() ? `Select the devices tagged ${t.name} that the search shows` : `Select every device tagged ${t.name}`}
                >
                  <span className="w-2 h-2 rounded-full" style={{ background: t.color }} />
                  {t.name}
                </button>
              ))}
            </div>
          </div>
          <DevicePicker devices={devices} selected={selected} onChange={setSelected}
                        search={pickerSearch} onSearchChange={setPickerSearch} />
        </div>

        {/* The controls that make this different from a shell loop */}
        <div className="grid sm:grid-cols-3 gap-3">
          <label className="text-xs">
            <span className="text-gray-500 dark:text-slate-400">Devices per wave</span>
            <input type="number" min={1} max={50} value={waveSize}
                   onChange={e => setWaveSize(Math.max(1, Number(e.target.value) || 1))}
                   className="input mt-1 w-full text-sm" />
            <span className="text-[11px] text-gray-400 dark:text-slate-500">
              {preview ? `${preview.waves} wave${preview.waves === 1 ? '' : 's'}` : 'Start small.'}
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs pt-5">
            <input type="checkbox" checked={haltOnFailure} onChange={e => setHaltOnFailure(e.target.checked)} />
            <span className="text-gray-700 dark:text-slate-300">
              Stop at the first failure
              <span className="block text-[11px] text-gray-400 dark:text-slate-500">
                The reason to run this here rather than in a loop.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs pt-5">
            <input type="checkbox" checked={useGuard} onChange={e => setUseGuard(e.target.checked)} />
            <span className="text-gray-700 dark:text-slate-300">
              Change Guard
              <span className="block text-[11px] text-gray-400 dark:text-slate-500">
                A device that stops answering restores itself.
              </span>
            </span>
          </label>
        </div>

        {/* Change Guard arms over the API, which an SSH-only device lacks (#174). */}
        {useGuard && sshOnlySelected.length > 0 && (
          <p className="text-xs rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300">
            {sshOnlySelected.length === 1 ? `${sshOnlySelected[0].name.trim()} was` : `${sshOnlySelected.length} selected devices were`} added
            over SSH only. Change Guard needs the RouterOS API, so with it on {sshOnlySelected.length === 1 ? 'that device fails' : 'they fail'}.
            To turn the API on (<span className="mono">/ip service enable api-ssl</span>), run without Change Guard.
          </p>
        )}

        {needsAck && (
          <label className="flex items-start gap-2 text-xs rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-700/60 dark:bg-red-900/20">
            <input type="checkbox" className="mt-0.5" checked={acknowledged}
                   onChange={e => setAcknowledged(e.target.checked)} />
            <span className="text-red-800 dark:text-red-300">
              I am running a command that can cut management access, with Change Guard off. If a
              device becomes unreachable it will stay that way until someone attends to it physically.
            </span>
          </label>
        )}

        <div className="flex items-center gap-3">
          <button className="btn-primary text-sm flex items-center gap-2"
                  disabled={!canRun} onClick={() => startRun.mutate()}>
            <Play className="w-4 h-4" />
            {startRun.isPending ? 'Starting…' : `Run on ${selected.length || 0} device${selected.length === 1 ? '' : 's'}`}
          </button>
          {canWrite && (
            <button className="btn-secondary text-sm flex items-center gap-2"
                    disabled={!command.trim() || !scheduleCommand}
                    title={hasVars && !scheduleCommand ? 'Fill in the variables first: the schedule runs the commands with these values.' : undefined}
                    onClick={() => setScheduling('new')}>
              <CalendarClock className="w-4 h-4" /> Schedule…
            </button>
          )}
          {preview?.unreachable && preview.unreachable.length > 0 && (
            <span className="text-xs text-amber-700 dark:text-amber-400">
              {preview.unreachable.length} selected device(s) have no SSH credential and will fail.
            </span>
          )}
          {startRun.isError && (
            <span className="text-xs text-red-600 dark:text-red-400">
              {(startRun.error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Could not start'}
            </span>
          )}
        </div>
      </div>

      {scheduling && (
        <ScheduleForm
          key={scheduling === 'new' ? 'new' : scheduling.id}
          initial={{ command: scheduleCommand ?? command, device_ids: selected, wave_size: waveSize, halt_on_failure: haltOnFailure, use_change_guard: useGuard }}
          existing={scheduling === 'new' ? null : scheduling}
          tags={tags} devices={devices as Device[]}
          timeZone={scheduleData?.time_zone ?? 'UTC'}
          risky={scheduling === 'new' && risky}
          onDone={() => setScheduling(null)}
        />
      )}

      <SchedulesCard
        schedules={scheduleData?.schedules ?? []}
        timeZone={scheduleData?.time_zone ?? 'UTC'}
        canWrite={canWrite}
        onEdit={(sch) => setScheduling(sch)}
        onOpenRun={(id) => setOpenRun(id)}
      />

      {/* Results */}
      <div className="card overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">Recent Runs</h2>
        </div>
        {runs.length === 0 ? (
          <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">Nothing run yet.</div>
        ) : (
          <div className="divide-y divide-gray-100 dark:divide-slate-800">
            {runs.map(r => (
              <div key={r.id}>
                <button className="w-full px-5 py-3 flex items-center gap-3 text-left hover:bg-gray-50 dark:hover:bg-slate-700/40"
                        onClick={() => setOpenRun(openRun === r.id ? null : r.id)}>
                  {openRun === r.id ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                  {r.command_hidden
                    ? <span className="text-xs text-gray-900 dark:text-white truncate flex-1">{r.name}</span>
                    : <span className="font-mono text-xs text-gray-900 dark:text-white truncate flex-1">{r.command}</span>}
                  {r.schedule_id != null && <span title="Started by a schedule"><CalendarClock className="w-3.5 h-3.5 text-gray-400" /></span>}
                  <span className={`text-xs px-2 py-0.5 rounded ${
                    r.status === 'completed' ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                    : r.status === 'missed' ? 'bg-gray-100 text-gray-700 dark:bg-slate-700 dark:text-slate-300'
                    : r.status === 'running' ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>{r.status}</span>
                  <span className="text-xs text-gray-500 dark:text-slate-400 tabular-nums">
                    {r.succeeded}/{r.total}
                  </span>
                </button>

                {openRun === r.id && detail && (
                  <div className="px-5 pb-3 space-y-1">
                    {detail.note && <p className="text-xs text-amber-700 dark:text-amber-400 mb-2">{detail.note}</p>}
                    <div className="flex items-center gap-2 mb-2">
                      {detail.status === 'running' && (
                        <button className="btn-secondary text-xs flex items-center gap-1.5"
                                onClick={() => commandsApi.cancelRun(r.id)}>
                          <Ban className="w-3.5 h-3.5" /> Stop before next wave
                        </button>
                      )}
                      {/* Requested on #118 for archiving and audit. */}
                      <button className="btn-secondary text-xs flex items-center gap-1.5"
                              onClick={() => downloadCsv(r.id)}>
                        <Download className="w-3.5 h-3.5" /> Export CSV
                      </button>
                    </div>
                    {detail.output_hidden && (
                      <p className="text-xs text-gray-500 dark:text-slate-400 mb-1">
                        The command and what the devices printed are shown to operators and admins, since they can include passwords and keys.
                      </p>
                    )}
                    {detail.devices.map(d => (
                      <div key={d.id} className="text-xs border-b border-gray-100 dark:border-slate-800 last:border-0 py-1.5">
                        <button className="flex items-center gap-2 w-full text-left"
                                onClick={() => setExpanded(e => ({ ...e, [d.id]: !e[d.id] }))}>
                          <span className="text-gray-400 w-12">wave {d.wave}</span>
                          <span className="text-gray-900 dark:text-white flex-1 truncate">{d.device_name.trim()}</span>
                          {d.guarded && <ShieldCheck className="w-3 h-3 text-gray-400" />}
                          <span className={
                            d.status === 'success' ? 'text-green-600 dark:text-green-400'
                            : d.status === 'skipped' ? 'text-gray-400'
                            : 'text-red-600 dark:text-red-400'}>{d.status}</span>
                        </button>
                        {expanded[d.id] && (
                          <pre className="mt-1 ml-14 whitespace-pre-wrap break-words text-[11px] text-gray-600 dark:text-slate-300">
                            {d.error ? `${d.error}\n` : ''}{d.output || (d.status === 'success' && !detail.output_hidden ? '(no output)' : '')}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
