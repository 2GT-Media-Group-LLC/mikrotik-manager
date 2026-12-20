import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Loader2, Plus, RefreshCw, ShieldOff, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { clientIsolationApi, type IsolationTag, type IsolationVlan, type IsolationDeviceView, type IsolationSubject } from '../services/api';
import { useCanWrite, useIsSiteScoped } from '../hooks/useCanWrite';
import { apiErrorMessage } from '../utils/apiError';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../components/ChangeGuardDialog';

/**
 * Client isolation (#590). Every port carrying a tag, or every access port in
 * a VLAN, gets the same bridge horizon, so clients on those ports reach the
 * uplink but not each other. Set on the tag or VLAN, written one device at a
 * time under Change Guard.
 */

const horizonError = (v: string): string | null =>
  /^\d{1,10}$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 4294967295 ? null : 'A whole number from 1 to 4294967295.';

/** A tag's or VLAN's setting: on or off, and the horizon its ports share. */
function IsolationSettings({ setting, canWrite, label, save: saveSetting }: {
  setting: { isolation_on: boolean; isolation_horizon: string | null };
  canWrite: boolean;
  label: string;
  save: (body: { on: boolean; horizon: string }) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [on, setOn] = useState(setting.isolation_on);
  const [horizon, setHorizon] = useState(setting.isolation_horizon ?? '1');
  const save = useMutation({
    mutationFn: () => saveSetting({ on, horizon: on ? horizon.trim() : '' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['client-isolation'] }); },
  });
  const err = on ? horizonError(horizon) : null;
  const dirty = on !== setting.isolation_on || (on && horizon.trim() !== (setting.isolation_horizon ?? ''));
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} disabled={!canWrite} onChange={(e) => setOn(e.target.checked)} />
        {label}
      </label>
      {on && (
        <label className="text-sm">
          <span className="block text-xs text-ink-3 mb-1">Horizon</span>
          <input className="input w-32" value={horizon} disabled={!canWrite} inputMode="numeric"
            onChange={(e) => setHorizon(e.target.value)} aria-invalid={!!err} />
        </label>
      )}
      {canWrite && (
        <button type="button" className="btn-secondary text-sm" disabled={!dirty || !!err || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin inline mr-1" />}Save
        </button>
      )}
      {err && <p className="w-full text-xs text-red-600 dark:text-red-400">{err}</p>}
      {save.error && <p className="w-full text-xs text-red-600 dark:text-red-400">{apiErrorMessage(save.error)}</p>}
    </div>
  );
}

function PortChip({ p, on }: { p: IsolationDeviceView['ports'][number]; on: boolean }) {
  if (p.bridge === undefined) return <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3">{p.name}</span>;
  if (p.skip) {
    return (
      <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3"
        title="Isolating the port towards the upstream device would cut these clients off from the gateway, so it's left as it is">
        {p.name} · {p.skip}
      </span>
    );
  }
  if (p.bridge === null) {
    return <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3" title="Not a bridge port: a horizon has nothing to do here">{p.name} · not on a bridge</span>;
  }
  if (p.change) {
    return (
      <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
        title={`Horizon ${p.horizon ?? 'none'} now, ${p.wanted ?? 'none'} after`}>
        {p.name} · {p.horizon ?? 'none'} → {p.wanted ?? 'none'}
      </span>
    );
  }
  return (
    <span className="text-xs px-1.5 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 inline-flex items-center gap-1"
      title={p.horizon ? `Horizon ${p.horizon}` : 'No horizon'}>
      <Check className="w-3 h-3" />{p.name}{on && p.horizon ? ` · ${p.horizon}` : ''}
    </span>
  );
}

/** Each device a tag or VLAN covers, read now, with what changes and Apply. */
function IsolationPlan({ subject, setting, canWrite, empty }: {
  subject: IsolationSubject;
  setting: { isolation_on: boolean; isolation_horizon: string | null };
  canWrite: boolean;
  empty: ReactNode;
}) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const planKey = ['client-isolation', 'plan', subject];
  const plan = useQuery({
    queryKey: [...planKey, setting.isolation_on, setting.isolation_horizon],
    queryFn: () => clientIsolationApi.plan(subject).then((r) => r.data.devices),
    staleTime: 15_000,
  });
  const [running, setRunning] = useState<number | null>(null);
  const [done, setDone] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState<{ id: number; text: string } | null>(null);
  const devices = plan.data ?? [];
  const pending = devices.filter((d) => !d.error && d.ports.some((p) => p.change));
  const nameOf = (id: number) => devices.find((d) => d.id === id)?.name ?? `device ${id}`;
  // Isolated ports the switch isn't offloading: their traffic goes through the CPU.
  const notOffloaded = setting.isolation_on
    ? devices.flatMap((d) => d.ports.filter((p) => p.bridge && !p.change && p.horizon && p.hw === false).map((p) => `${d.name} ${p.name}`))
    : [];

  /** Each device in turn; stop at the first that fails or needs a decision. */
  const run = async (ids: number[], confirmFirst = false) => {
    setFailure(null);
    for (const [i, id] of ids.entries()) {
      setRunning(id);
      try {
        const res = await clientIsolationApi.apply(id, subject, confirmFirst && i === 0);
        guard.onSuccess(res);
        setDone((d) => ({ ...d, [id]: res.data.message }));
      } catch (e) {
        guard.onError(() => { void run(ids.slice(i), true); }, (err) => setFailure({ id, text: `${nameOf(id)}: ${apiErrorMessage(err)}` }))(e);
        break;
      }
    }
    setRunning(null);
    void qc.invalidateQueries({ queryKey: planKey });
  };

  if (plan.isLoading) return <p className="text-sm text-ink-3 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Reading each device&rsquo;s bridge ports…</p>;
  if (plan.error) return <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(plan.error)}</p>;
  if (!devices.length) return <p className="text-sm text-ink-3">{empty}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && pending.length > 0 && (
          <button type="button" className="btn-primary text-sm" disabled={running != null} onClick={() => run(pending.map((d) => d.id))}>
            {running != null && <Loader2 className="w-3.5 h-3.5 animate-spin inline mr-1" />}
            Apply to {pending.length === 1 ? pending[0].name : `${pending.length} devices`}
          </button>
        )}
        {pending.length === 0 && <span className="text-sm text-green-700 dark:text-green-400 inline-flex items-center gap-1"><Check className="w-4 h-4" />Every device matches.</span>}
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1" onClick={() => plan.refetch()} disabled={plan.isFetching}>
          <RefreshCw className={`w-3.5 h-3.5 ${plan.isFetching ? 'animate-spin' : ''}`} />Read again
        </button>
      </div>
      {notOffloaded.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          Not hardware offloaded with the horizon, so their traffic goes through the CPU: {notOffloaded.join(', ')}.
          Fine for client ports on a quiet switch; watch the CPU on a busy one.
        </p>
      )}
      {(running ?? failure?.id) != null && <GuardedWriteUi state={guard} deviceId={(running ?? failure?.id)!} deviceName={nameOf((running ?? failure?.id)!)} pending={running != null} />}
      {failure && <p className="text-sm text-red-600 dark:text-red-400">{failure.text}</p>}
      <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
        {devices.map((d) => {
          const n = d.ports.filter((p) => p.change).length;
          return (
            <div key={d.id} className="p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`/devices/${d.id}`} className="text-sm font-medium text-ink hover:underline">{d.name}</Link>
                {d.error ? <span className="text-xs text-red-600 dark:text-red-400">{d.error}</span>
                  : done[d.id] && n === 0 ? <span className="text-xs text-green-700 dark:text-green-400">{done[d.id]}</span>
                  : running === d.id ? <span className="text-xs text-blue-600 inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" />Applying…</span>
                  : n > 0 ? <span className="text-xs text-amber-700 dark:text-amber-400">{n} port{n === 1 ? '' : 's'} to change</span>
                  : null}
                {canWrite && !d.error && n > 0 && (
                  <span className="ml-auto flex items-center gap-2">
                    <button type="button" className="btn-secondary text-xs" disabled={running != null} onClick={() => run([d.id])}>Apply</button>
                    <ReviewChangesButton className="text-xs" deviceName={d.name} disabled={running != null} request={() => clientIsolationApi.apply(d.id, subject)} />
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">{d.ports.map((p) => <PortChip key={p.name} p={p} on={setting.isolation_on} />)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The VLAN ID typed in "Add a VLAN", or why it can't be added. */
const vlanInputError = (v: string, listed: number[]): string | null => {
  if (!/^\d{1,4}$/.test(v.trim()) || Number(v) < 1 || Number(v) > 4094) return 'A VLAN ID from 1 to 4094.';
  return listed.includes(Number(v)) ? 'That VLAN is already on the list.' : null;
};

function AddVlan({ listed, onAdded }: { listed: number[]; onAdded: (vlan: number) => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const add = useMutation({
    mutationFn: (vlan: number) => clientIsolationApi.saveVlan(vlan, { on: false, horizon: '' }),
    onSuccess: (_r, vlan) => { setValue(''); onAdded(vlan); void qc.invalidateQueries({ queryKey: ['client-isolation'] }); },
  });
  const err = value.trim() ? vlanInputError(value, listed) : null;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">
        <span className="block text-xs text-ink-3 mb-1">VLAN ID</span>
        <input className="input w-28" value={value} inputMode="numeric" placeholder="1–4094" aria-invalid={!!err}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && value.trim() && !err) add.mutate(Number(value)); }} />
      </label>
      <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1"
        disabled={!value.trim() || !!err || add.isPending} onClick={() => add.mutate(Number(value))}>
        {add.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}Add VLAN
      </button>
      {err && <p className="w-full text-xs text-red-600 dark:text-red-400">{err}</p>}
      {add.error && <p className="w-full text-xs text-red-600 dark:text-red-400">{apiErrorMessage(add.error)}</p>}
    </div>
  );
}

function RemoveVlan({ vlan }: { vlan: IsolationVlan }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => clientIsolationApi.removeVlan(vlan.vlan_id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['client-isolation'] }); },
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-secondary text-xs inline-flex items-center gap-1" disabled={vlan.isolation_on || remove.isPending}
        title={vlan.isolation_on ? 'Turn isolation off and apply it first, so its ports lose the horizon' : `Take VLAN ${vlan.vlan_id} off the list`}
        onClick={() => remove.mutate()}>
        <Trash2 className="w-3.5 h-3.5" />Remove from list
      </button>
      {vlan.isolation_on && <span className="text-xs text-ink-3">Turn isolation off and apply it before removing the VLAN.</span>}
      {remove.error && <span className="text-xs text-red-600 dark:text-red-400">{apiErrorMessage(remove.error)}</span>}
    </div>
  );
}

const coverage = (ports: number, devices: number, what: string) =>
  ports ? `${ports} ${what}${ports === 1 ? '' : 's'} on ${devices} device${devices === 1 ? '' : 's'}` : null;

function StateBadge({ on, horizon }: { on: boolean; horizon: string | null }) {
  return on
    ? <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300">Isolated · horizon {horizon}</span>
    : <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--surface-3)] text-ink-3">Off</span>;
}

export default function ClientIsolationPage() {
  const canWrite = useCanWrite();
  // A tag's or VLAN's setting is shared by every site: only fleet accounts
  // change it. Applying it is per device, so site operators still can.
  const siteScoped = useIsSiteScoped();
  const canSet = canWrite && !siteScoped;
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['client-isolation'],
    queryFn: () => clientIsolationApi.list().then((r) => r.data),
  });
  const tags: IsolationTag[] = data?.tags ?? [];
  const vlans: IsolationVlan[] = data?.vlans ?? [];
  const toggle = (key: string) => setOpen(open === key ? null : key);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><ShieldOff className="w-6 h-6" />Client Isolation</h1>
        <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Keep clients on the same VLAN from reaching each other. Every port with the tag, or every access port in the
          VLAN, gets the same bridge horizon: ports sharing a horizon don&rsquo;t forward to each other, only to ports
          without it, such as the uplink to your router.
        </p>
        <p className="text-sm text-gray-500 dark:text-slate-400 mt-2 max-w-3xl">
          A horizon works inside one bridge on one device. Clients on two different switches still meet through the
          switches&rsquo; uplinks, unless the ports between switches carry the tag too: tag the downlinks towards your
          access switches, never the port towards your router.
        </p>
      </div>

      {isLoading && <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-ink">By Port Tag</h2>
        {!isLoading && !tags.length && (
          <div className="card p-6 text-sm text-ink-3">
            No port tags yet. On a device&rsquo;s faceplate, select ports and choose <span className="font-medium">Tags</span> to make one,
            such as &ldquo;Clients&rdquo;.
          </div>
        )}
        {tags.map((t) => {
          const key = `tag-${t.id}`;
          const isOpen = open === key;
          return (
            <div key={key} className="card">
              <button type="button" className="w-full flex items-center gap-3 p-4 text-start" onClick={() => toggle(key)} aria-expanded={isOpen}>
                {isOpen ? <ChevronDown className="w-4 h-4 text-ink-3" /> : <ChevronRight className="w-4 h-4 text-ink-3" />}
                <span className="w-3 h-3 rounded-full shrink-0" style={{ background: t.color }} aria-hidden="true" />
                <span className="font-medium text-ink">{t.name}</span>
                <span className="text-xs text-ink-3">{coverage(t.ports, t.devices, 'port') ?? 'On no ports here'}</span>
                <span className="ml-auto"><StateBadge on={t.isolation_on} horizon={t.isolation_horizon} /></span>
              </button>
              {isOpen && (
                <div className="border-t border-[var(--line)] p-4 space-y-4">
                  <IsolationSettings key={`${t.isolation_on}-${t.isolation_horizon}`} setting={t} canWrite={canSet}
                    label="Isolate clients on ports with this tag" save={(body) => clientIsolationApi.save(t.id, body)} />
                  {(t.isolation_on || t.isolation_horizon) && (
                    <IsolationPlan subject={{ tag: t.id }} setting={t} canWrite={canWrite}
                      empty={<>No port has this tag here yet. Tag ports on a device&rsquo;s faceplate: select ports, then <span className="font-medium">Tags</span>.</>} />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-ink">By VLAN</h2>
        <p className="text-sm text-gray-500 dark:text-slate-400 max-w-3xl">
          Every access port whose untagged VLAN (PVID) is this one gets the horizon, on bridges with VLAN filtering on.
          Trunks are left alone, and so is each device&rsquo;s way up towards its upstream device. Ports are read from each
          device when you open the VLAN, so ports moved into the VLAN later show up as changes to apply.
        </p>
        {canSet && <AddVlan listed={vlans.map((v) => v.vlan_id)} onAdded={(v) => setOpen(`vlan-${v}`)} />}
        {!isLoading && !vlans.length && !canSet && <div className="card p-6 text-sm text-ink-3">No VLAN is isolated.</div>}
        {vlans.map((v) => {
          const key = `vlan-${v.vlan_id}`;
          const isOpen = open === key;
          return (
            <div key={key} className="card">
              <button type="button" className="w-full flex items-center gap-3 p-4 text-start" onClick={() => toggle(key)} aria-expanded={isOpen}>
                {isOpen ? <ChevronDown className="w-4 h-4 text-ink-3" /> : <ChevronRight className="w-4 h-4 text-ink-3" />}
                <span className="font-medium text-ink">VLAN {v.vlan_id}</span>
                <span className="text-xs text-ink-3">{coverage(v.ports, v.devices, 'access port') ?? 'No access ports here'}</span>
                <span className="ml-auto"><StateBadge on={v.isolation_on} horizon={v.isolation_horizon} /></span>
              </button>
              {isOpen && (
                <div className="border-t border-[var(--line)] p-4 space-y-4">
                  <IsolationSettings key={`${v.isolation_on}-${v.isolation_horizon}`} setting={v} canWrite={canSet}
                    label="Isolate clients on this VLAN's access ports" save={(body) => clientIsolationApi.saveVlan(v.vlan_id, body)} />
                  {(v.isolation_on || v.isolation_horizon) && (
                    <IsolationPlan subject={{ vlan: v.vlan_id }} setting={v} canWrite={canWrite}
                      empty={`No device here has access ports in VLAN ${v.vlan_id}.`} />
                  )}
                  {canSet && <RemoveVlan vlan={v} />}
                </div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
