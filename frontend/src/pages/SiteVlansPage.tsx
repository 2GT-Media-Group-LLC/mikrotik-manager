import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Layers, Loader2, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import clsx from 'clsx';
import { sitesApi, siteVlansApi, type SiteVlanDeploy, type SiteVlanView, type SiteVlansState } from '../services/api';
import { useSiteStore } from '../store/siteStore';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../components/ChangeGuardDialog';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const th = 'px-4 py-2 font-medium';

/** Add or edit one VLAN in the site's list. */
function VlanModal({ siteId, vlan, preset, onClose }: {
  siteId: number; vlan?: SiteVlanView; preset?: { vlan_id: number; name: string | null }; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    vlan_id: String(vlan?.vlan_id ?? preset?.vlan_id ?? ''), name: vlan?.name ?? preset?.name ?? '', description: vlan?.description ?? '',
  });
  const id = Number(form.vlan_id);
  const problem = !/^\d{1,4}$/.test(form.vlan_id) || id < 1 || id > 4094 ? 'The VLAN ID must be 1 to 4094'
    : !form.name.trim() ? 'Give the VLAN a name' : form.name.length > 100 ? 'At most 100 characters' : null;
  const save = useMutation({
    mutationFn: () => {
      const body = { vlan_id: id, name: form.name.trim(), description: form.description.trim() };
      return vlan ? siteVlansApi.update(vlan.id, body) : siteVlansApi.create(siteId, body);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['site-vlans'] }); onClose(); },
  });
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold text-gray-900 dark:text-white">{vlan ? 'Edit VLAN' : 'Add VLAN'}</h2>
        <div className="grid grid-cols-3 gap-3">
          <div><label className="label" htmlFor="svl-id">VLAN ID</label>
            <input id="svl-id" className="input font-mono" value={form.vlan_id} onChange={(e) => setForm({ ...form, vlan_id: e.target.value })} placeholder="10" /></div>
          <div className="col-span-2"><label className="label" htmlFor="svl-name">Name</label>
            <input id="svl-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Staff" /></div>
        </div>
        <div><label className="label" htmlFor="svl-desc">Description</label>
          <input id="svl-desc" className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Optional" /></div>
        <p className="text-xs text-gray-500 dark:text-slate-400">The name goes on each device as the bridge VLAN entry&rsquo;s comment, which is the name MikroMan shows for it.</p>
        {(problem && form.vlan_id) || save.isError ? <p className="text-xs text-red-600 dark:text-red-400">{save.isError ? errMsg(save.error) : problem}</p> : null}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
          <button className="btn-primary text-sm" disabled={!!problem || save.isPending} onClick={() => save.mutate()}>{vlan ? 'Save' : 'Add'}</button>
        </div>
      </div>
    </div>
  );
}

/** Copy some or all of another site's VLANs into this one. */
function CopyFromSiteModal({ siteId, sites, have, onClose }: {
  siteId: number; sites: { id: number; name: string }[]; have: SiteVlanView[]; onClose: () => void;
}) {
  const qc = useQueryClient();
  const others = sites.filter((s) => s.id !== siteId);
  const [from, setFrom] = useState<number | null>(others[0]?.id ?? null);
  const src = useQuery({ queryKey: ['site-vlans', from], queryFn: () => siteVlansApi.list(from!).then((r) => r.data), enabled: from != null });
  const [chosen, setChosen] = useState<Set<number> | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const list = src.data?.vlans ?? [];
  const picked = chosen ?? new Set(list.map((v) => v.vlan_id));
  const clash = (v: SiteVlanView) => have.find((h) => h.vlan_id === v.vlan_id && h.name !== v.name);
  const run = useMutation({
    mutationFn: () => siteVlansApi.import(siteId, list.filter((v) => picked.has(v.vlan_id)).map((v) => ({ vlan_id: v.vlan_id, name: v.name, description: v.description })), overwrite),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['site-vlans'] }); onClose(); },
  });
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-lg p-5 space-y-3 max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold text-gray-900 dark:text-white">Copy VLANs from Another Site</h2>
        {others.length === 0 ? <p className="text-sm text-gray-500">There&rsquo;s no other site to copy from.</p> : (
          <>
            <div><label className="label" htmlFor="svl-from">From</label>
              <select id="svl-from" className="input" value={from ?? ''} onChange={(e) => { setFrom(Number(e.target.value)); setChosen(null); }}>
                {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
            <div className="overflow-y-auto flex-1 border border-gray-100 dark:border-slate-700 rounded">
              {src.isLoading ? <p className="p-3 text-sm text-gray-400">Loading…</p> : list.length === 0 ? <p className="p-3 text-sm text-gray-500">That site has no VLANs in its list.</p> : list.map((v) => {
                const c = clash(v);
                return (
                  <label key={v.vlan_id} className="flex items-center gap-2 px-3 py-1.5 text-sm border-b border-gray-50 dark:border-slate-700/50 last:border-0">
                    <input type="checkbox" checked={picked.has(v.vlan_id)} onChange={() => {
                      const next = new Set(picked); if (next.has(v.vlan_id)) next.delete(v.vlan_id); else next.add(v.vlan_id); setChosen(next);
                    }} />
                    <span className="font-mono w-12">{v.vlan_id}</span><span className="text-gray-900 dark:text-white">{v.name}</span>
                    {c && <span className="text-xs text-amber-600">here: {c.name}</span>}
                  </label>
                );
              })}
            </div>
            {list.some(clash) && (
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Use the other site&rsquo;s name where they differ
              </label>
            )}
          </>
        )}
        {run.isError && <p className="text-xs text-red-600 dark:text-red-400">{errMsg(run.error)}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
          <button className="btn-primary text-sm" disabled={!picked.size || run.isPending || !list.length} onClick={() => run.mutate()}>Copy {picked.size || ''}</button>
        </div>
      </div>
    </div>
  );
}

/** Put some of the site's VLANs on one device: bridge, tagged and access ports, then apply. */
function DeployModal({ device, state, onClose }: {
  device: { id: number; name: string }; state: SiteVlansState; onClose: () => void;
}) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const cov = state.coverage.find((c) => c.device_id === device.id);
  const [ids, setIds] = useState<number[]>(() => cov?.vlans.filter((v) => v.state !== 'ok').map((v) => v.vlan_id) ?? []);
  const [bridge, setBridge] = useState<string | null>(null);
  const [ports, setPorts] = useState<Record<number, { tagged: string[]; untagged: string[] }> | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const spec: SiteVlanDeploy = useMemo(() => ({
    vlan_ids: ids, bridge,
    ...(ports ? { ports: Object.fromEntries(ids.map((v) => [v, ports[v] ?? { tagged: [], untagged: [] }])) } : {}),
  }), [ids, bridge, ports]);
  const plan = useQuery({
    queryKey: ['site-vlans-plan', device.id, spec],
    queryFn: () => siteVlansApi.plan(device.id, spec).then((r) => r.data),
    enabled: ids.length > 0,
    retry: false,
  });
  const p = plan.data;
  // Until a port is ticked, every chosen VLAN is tagged on the trunks the plan found, as the server does.
  const shown = ports ?? (p?.bridge ? Object.fromEntries(state.vlans.map((v) => [v.vlan_id, { tagged: p.trunks, untagged: [] as string[] }])) : null);
  const toggle = (vlan: number, kind: 'tagged' | 'untagged', port: string) => setPorts((cur) => {
    const base = cur ?? shown ?? {};
    const was = base[vlan] ?? { tagged: [], untagged: [] };
    const other = kind === 'tagged' ? 'untagged' : 'tagged';
    const on = was[kind].includes(port);
    const next = { ...was, [kind]: on ? was[kind].filter((x) => x !== port) : [...was[kind], port], [other]: was[other].filter((x) => x !== port) };
    // A port is an access port in one VLAN only.
    const out = { ...base, [vlan]: next };
    if (kind === 'untagged' && !on) for (const k of Object.keys(out)) if (Number(k) !== vlan) out[Number(k)] = { ...out[Number(k)], untagged: out[Number(k)].untagged.filter((x) => x !== port) };
    return out;
  });
  const apply = useMutation({
    mutationFn: (confirm: boolean) => siteVlansApi.apply(device.id, spec, confirm),
    onSuccess: (res) => {
      guard.onSuccess(res);
      setDone([res.data.message, ...(res.data.warnings ?? [])].join(' '));
      qc.invalidateQueries({ queryKey: ['site-vlans'] });
      qc.invalidateQueries({ queryKey: ['site-vlans-plan', device.id] });
    },
    onError: guard.onError(() => apply.mutate(true), (e) => setFailure(errMsg(e))),
  });
  const name = (v: number) => state.vlans.find((x) => x.vlan_id === v)?.name ?? '';
  const nothing = !!p && !p.blocked && p.steps.length === 0;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-3xl p-5 space-y-4 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-gray-900 dark:text-white">Deploy VLANs to {device.name}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close"><X className="w-4 h-4" /></button>
        </div>
        <fieldset>
          <legend className="label">VLANs</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {state.vlans.map((v) => {
              const st = cov?.vlans.find((x) => x.vlan_id === v.vlan_id)?.state;
              return (
                <label key={v.vlan_id} className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300">
                  <input type="checkbox" checked={ids.includes(v.vlan_id)} onChange={() => setIds(ids.includes(v.vlan_id) ? ids.filter((x) => x !== v.vlan_id) : [...ids, v.vlan_id].sort((a, b) => a - b))} />
                  <span className="font-mono">{v.vlan_id}</span> {v.name}{st === 'ok' && <Check className="w-3 h-3 text-green-500" aria-label="already there" />}
                </label>
              );
            })}
          </div>
        </fieldset>
        {ids.length === 0 ? <p className="text-sm text-gray-500">Choose the VLANs to put on this device.</p> : plan.isLoading ? (
          <p className="text-sm text-gray-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Reading {device.name}…</p>
        ) : plan.isError ? <p className="text-sm text-red-600 dark:text-red-400">{errMsg(plan.error)}</p> : p && (
          <>
            {p.bridges.length > 1 || p.blocked?.includes('choose') ? (
              <div className="w-full sm:w-64"><label className="label" htmlFor="svl-bridge">Bridge</label>
                <select id="svl-bridge" className="input" value={bridge ?? p.bridge ?? ''} onChange={(e) => { setBridge(e.target.value || null); setPorts(null); }}>
                  {!p.bridge && <option value="">Choose…</option>}
                  {p.bridges.map((b) => <option key={b} value={b}>{b}</option>)}
                </select></div>
            ) : p.bridge && <p className="text-sm text-gray-600 dark:text-slate-300">On bridge <span className="font-mono">{p.bridge}</span>{p.trunks.length > 0 && <>, trunks <span className="font-mono">{p.trunks.join(', ')}</span></>}</p>}
            {p.blocked && <p className="text-sm text-red-600 dark:text-red-400">{p.blocked}</p>}
            {p.bridge && shown && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-gray-500 dark:text-slate-400 border-b border-gray-100 dark:border-slate-700">
                    <th className={th}>VLAN</th><th className={th}>Tagged on</th><th className={th}>Access ports</th><th className={th}>What changes</th>
                  </tr></thead>
                  <tbody>
                    {ids.map((v) => {
                      const cell = p.cells.find((c) => c.vlanId === v);
                      const mine = shown[v] ?? { tagged: [], untagged: [] };
                      return (
                        <tr key={v} className="border-b border-gray-50 dark:border-slate-700/50 align-top">
                          <td className="px-4 py-2 whitespace-nowrap"><span className="font-mono">{v}</span> <span className="text-gray-500">{name(v)}</span></td>
                          {(['tagged', 'untagged'] as const).map((kind) => (
                            <td key={kind} className="px-4 py-2">
                              <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                                {p.ports.filter((x) => kind === 'tagged' || x !== p.bridge).map((port) => (
                                  <label key={port} className="flex items-center gap-1 font-mono text-xs text-gray-700 dark:text-slate-300">
                                    <input type="checkbox" checked={(kind === 'tagged' ? mine.tagged : mine.untagged).includes(port)} onChange={() => toggle(v, kind, port)} />{port}
                                  </label>
                                ))}
                              </div>
                            </td>
                          ))}
                          <td className={clsx('px-4 py-2 text-xs', cell?.state === 'blocked' ? 'text-red-600 dark:text-red-400' : 'text-gray-600 dark:text-slate-300')}>
                            {cell ? (cell.state === 'ok' ? 'Nothing' : cell.state === 'add' ? ['Added', ...cell.notes].join('; ') : cell.notes.join('; ')) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-gray-500 dark:text-slate-400">
              Deploying only adds: the VLAN, its name and the tagged ports. An access port moves to the VLAN (its PVID), which takes it out of the one it was in.
            </p>
            {p.cautions.map((c) => <p key={c} className="text-xs text-amber-700 dark:text-amber-400 flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{c}</p>)}
            {p.steps.length > 0 && (
              <ol className="text-xs text-gray-600 dark:text-slate-300 list-decimal ml-5 space-y-0.5">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            )}
          </>
        )}
        {done && <p className="text-sm text-green-700 dark:text-green-400">{done}</p>}
        {failure && <p className="text-sm text-red-600 dark:text-red-400">{failure}</p>}
        <div className="flex gap-2">
          <button className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={!p || !!p.blocked || nothing || apply.isPending || !ids.length}
            onClick={() => { setFailure(null); setDone(null); apply.mutate(false); }}>
            {apply.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{nothing ? 'Already There' : 'Deploy'}
          </button>
          <ReviewChangesButton request={() => siteVlansApi.apply(device.id, spec)} onApply={() => apply.mutate(false)} applyLabel="Deploy"
            disabled={!p || !!p.blocked || nothing || apply.isPending || !ids.length} />
          <button className="btn-secondary text-sm" onClick={onClose}>Close</button>
        </div>
        <GuardedWriteUi state={guard} deviceId={device.id} deviceName={device.name} pending={apply.isPending} />
      </div>
    </div>
  );
}

const STATE_CHIP: Record<string, { label: string; cls: string; title: string }> = {
  ok: { label: '✓', cls: 'text-green-600 dark:text-green-400', title: 'There, with the site’s name' },
  renamed: { label: '≠', cls: 'text-amber-600', title: 'There, under another name' },
  unnamed: { label: '?', cls: 'text-amber-600', title: 'There, with no name' },
  missing: { label: '—', cls: 'text-gray-300 dark:text-slate-600', title: 'Not on this device' },
};

/**
 * Site VLANs (#662): a site's VLAN IDs and names in one list, how each of its
 * devices stands against it, and putting them on a device's bridge.
 */
export default function SiteVlansPage() {
  const qc = useQueryClient();
  const current = useSiteStore((s) => s.currentSiteId);
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 60_000 });
  const [picked, setPicked] = useState<number | null>(null);
  const siteId = current ?? picked ?? sites.find((s) => s.is_default)?.id ?? sites[0]?.id ?? null;
  const list = useQuery({ queryKey: ['site-vlans', siteId], queryFn: () => siteVlansApi.list(siteId!).then((r) => r.data), enabled: siteId != null });
  const state = list.data;
  const vlans = state?.vlans ?? [];
  const canWrite = !!state?.can_write;

  const [editing, setEditing] = useState<SiteVlanView | { preset: { vlan_id: number; name: string | null } } | 'new' | null>(null);
  const [copying, setCopying] = useState(false);
  const [deploying, setDeploying] = useState<{ id: number; name: string } | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const remove = useMutation({ mutationFn: (id: number) => siteVlansApi.remove(id), onSuccess: () => { setDeleting(null); qc.invalidateQueries({ queryKey: ['site-vlans'] }); } });
  const addAll = useMutation({
    mutationFn: () => siteVlansApi.import(siteId!, (state?.suggestions ?? []).filter((s) => s.name).map((s) => ({ vlan_id: s.vlan_id, name: s.name! })), false),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['site-vlans'] }),
  });
  const named = (state?.suggestions ?? []).filter((s) => s.name);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Layers className="w-6 h-6" />Site VLANs</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            The site&rsquo;s VLAN IDs and names in one place, and which devices have them. Deploy puts them on any device&rsquo;s bridge,
            router, switch or access point, with the same names everywhere.
          </p>
        </div>
        {current == null && sites.length > 1 && (
          <select className="input w-auto" value={siteId ?? ''} onChange={(e) => setPicked(Number(e.target.value))} aria-label="Site">
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>

      <div className="card">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 gap-2 flex-wrap">
          <h2 className="font-semibold text-gray-900 dark:text-white">VLANs</h2>
          {canWrite && (
            <div className="flex gap-2">
              <button className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={() => setCopying(true)}><Copy className="w-4 h-4" />Copy from Site</button>
              <button className="btn-primary text-sm inline-flex items-center gap-1.5" onClick={() => setEditing('new')}><Plus className="w-4 h-4" />Add VLAN</button>
            </div>
          )}
        </div>
        {list.isLoading ? <div className="p-6 text-sm text-gray-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading…</div>
          : vlans.length === 0 ? <p className="p-6 text-sm text-gray-500 dark:text-slate-400">No VLANs yet. Add the site&rsquo;s VLANs, or take them from what the site already uses below.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500 dark:text-slate-400 border-b border-gray-100 dark:border-slate-700">
                <th className={th}>VLAN</th><th className={th}>Name</th><th className={th}>Description</th><th />
              </tr></thead>
              <tbody>
                {vlans.map((v) => (
                  <tr key={v.id} className="border-b border-gray-50 dark:border-slate-700/50 last:border-0">
                    <td className="px-4 py-2 font-mono text-gray-900 dark:text-white">{v.vlan_id}</td>
                    <td className="px-4 py-2 font-medium text-gray-900 dark:text-white">{v.name}</td>
                    <td className="px-4 py-2 text-gray-600 dark:text-slate-300">{v.description}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {canWrite && (deleting === v.id ? (
                        <span className="inline-flex items-center gap-2 text-xs">Remove from the list? Devices keep it.
                          <button className="text-red-600 dark:text-red-400 font-medium" onClick={() => remove.mutate(v.id)}>Remove</button>
                          <button className="text-gray-500" onClick={() => setDeleting(null)}>Keep</button>
                        </span>
                      ) : <>
                        <button className="p-1 text-gray-400 hover:text-blue-500" onClick={() => setEditing(v)} aria-label={`Edit VLAN ${v.vlan_id}`}><Pencil className="w-3.5 h-3.5" /></button>
                        <button className="p-1 text-gray-400 hover:text-red-500" onClick={() => setDeleting(v.id)} aria-label={`Remove VLAN ${v.vlan_id}`}><Trash2 className="w-3.5 h-3.5" /></button>
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        {canWrite && (state?.suggestions.length ?? 0) > 0 && (
          <div className="p-4 border-t border-gray-100 dark:border-slate-700">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs text-gray-500 dark:text-slate-400">Used in this site but not in the list (from IPAM, Site Wi-Fi and the devices):</span>
              {named.length > 1 && <button className="text-xs text-blue-600 dark:text-blue-400 inline-flex items-center gap-1" onClick={() => addAll.mutate()} disabled={addAll.isPending}><Upload className="w-3 h-3" />Add the {named.length} named ones</button>}
            </div>
            <div className="flex flex-wrap gap-2">
              {state!.suggestions.map((s) => (
                <button key={s.vlan_id} className="text-xs px-2 py-1 rounded border border-gray-200 dark:border-slate-600 hover:border-blue-400 text-gray-700 dark:text-slate-300"
                  title={`Seen on ${s.from.join(', ')}`} onClick={() => setEditing({ preset: { vlan_id: s.vlan_id, name: s.name } })}>
                  <span className="font-mono">{s.vlan_id}</span>{s.name ? ` ${s.name}` : ''} <Plus className="w-3 h-3 inline" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {vlans.length > 0 && (state?.devices.length ?? 0) > 0 && (
        <div className="card overflow-x-auto">
          <div className="p-4 border-b border-gray-200 dark:border-slate-700">
            <h2 className="font-semibold text-gray-900 dark:text-white">Devices</h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">From each device&rsquo;s last poll: ✓ there with the site&rsquo;s name, ≠ under another name, ? with no name, — not there.</p>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500 dark:text-slate-400 border-b border-gray-100 dark:border-slate-700">
              <th className={th}>Device</th>
              {vlans.map((v) => <th key={v.id} className="px-2 py-2 font-medium text-center font-mono" title={v.name}>{v.vlan_id}</th>)}
              <th className={th}>Not in the List</th><th />
            </tr></thead>
            <tbody>
              {state!.devices.map((d) => {
                const cov = state!.coverage.find((c) => c.device_id === d.id);
                return (
                  <tr key={d.id} className="border-b border-gray-50 dark:border-slate-700/50 last:border-0">
                    <td className="px-4 py-2 text-gray-900 dark:text-white whitespace-nowrap">{d.name}{d.status !== 'online' && <span className="ml-1.5 text-xs text-gray-400">{d.status}</span>}</td>
                    {vlans.map((v) => {
                      const c = cov?.vlans.find((x) => x.vlan_id === v.vlan_id);
                      const chip = STATE_CHIP[c?.state ?? 'missing'];
                      return <td key={v.id} className={clsx('px-2 py-2 text-center', chip.cls)} title={c?.device_name ? `${chip.title}: ${c.device_name}` : chip.title}>{chip.label}</td>;
                    })}
                    <td className="px-4 py-2 text-xs text-gray-500 dark:text-slate-400">
                      {cov?.extra.map((x) => (
                        <span key={x.vlan_id} className="mr-2 whitespace-nowrap">
                          <span className="font-mono">{x.vlan_id}</span>{x.name ? ` ${x.name}` : ''}
                          {canWrite && <button className="ml-0.5 text-blue-600 dark:text-blue-400" title="Add to the site's list" onClick={() => setEditing({ preset: { vlan_id: x.vlan_id, name: x.name } })}><Plus className="w-3 h-3 inline" /></button>}
                        </span>
                      ))}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {canWrite && <button className="btn-secondary text-xs" disabled={d.status !== 'online'} title={d.status !== 'online' ? 'Offline' : undefined} onClick={() => setDeploying({ id: d.id, name: d.name })}>Deploy…</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && siteId != null && (
        <VlanModal siteId={siteId} onClose={() => setEditing(null)}
          vlan={typeof editing === 'object' && 'id' in editing ? editing : undefined}
          preset={typeof editing === 'object' && 'preset' in editing ? editing.preset : undefined} />
      )}
      {copying && siteId != null && <CopyFromSiteModal siteId={siteId} sites={sites} have={vlans} onClose={() => setCopying(false)} />}
      {deploying && state && <DeployModal device={deploying} state={state} onClose={() => setDeploying(null)} />}
    </div>
  );
}
