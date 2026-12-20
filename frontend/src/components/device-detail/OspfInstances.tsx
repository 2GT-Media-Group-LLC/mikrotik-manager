import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { devicesApi } from '../../services/api';
import { instanceFormOf, instanceFormProblem, ORIGINATE_DEFAULT, REDISTRIBUTE, type InstanceForm } from '../../utils/ospfTemplate';

const dApi = devicesApi as typeof devicesApi & {
  addOspfInstance: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  setOspfInstance: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfInstance: (id: number, itemId: string) => Promise<unknown>;
  getRouteFilters: (id: number) => Promise<{ data: Record<string, unknown> }>;
};

type Row = Record<string, string>;
const errMsg = (err: unknown) => (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
const th = 'table-header px-4 py-2.5 text-left';
const td = 'px-4 py-2.5 text-gray-500 dark:text-slate-400';
const NEW: InstanceForm = { name: '', router_id: '', originate_default: 'never', in_filter_chain: '', out_filter_chain: '', redistribute: [] };
const OD_LABEL: Record<string, string> = Object.fromEntries(ORIGINATE_DEFAULT.map((o) => [o.value, o.label]));

/**
 * OSPF instances on one router (#629, #659): add, change and remove, with the
 * router ID, the default route sent into the area, the in and out filter
 * chains, and what else is redistributed into OSPF.
 */
export default function OspfInstances({ deviceId, instances, areas, canWrite, onError }: {
  deviceId: number; instances: Row[]; areas: Row[]; canWrite: boolean; onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['routing-ospf', deviceId] });
  // null is closed, '' is a new one, otherwise the .id being edited.
  const [edit, setEdit] = useState<string | null>(null);
  const [form, setForm] = useState<InstanceForm>(NEW);
  const problem = instanceFormProblem(form);
  const request = () => (edit ? dApi.setOspfInstance(deviceId, edit, { ...form }) : dApi.addOspfInstance(deviceId, { ...form }));
  const save = useMutation({
    mutationFn: request,
    onSuccess: () => { done(); setEdit(null); onError(''); },
    onError: (err: unknown) => onError(errMsg(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => dApi.removeOspfInstance(deviceId, id),
    onSuccess: done, onError: (err: unknown) => onError(errMsg(err)),
  });
  // The chains on the Route Filters sub-tab, to choose from (#659); one the instance names that isn't there stays choosable.
  const { data: filters } = useQuery({
    queryKey: ['routing-filters', deviceId],
    queryFn: () => dApi.getRouteFilters(deviceId).then((r) => r.data),
    enabled: edit !== null,
    staleTime: 60_000,
  });
  const chains = (filters?.chains as string[] | undefined) ?? [];
  const choices = (current: string) => (current && !chains.includes(current) ? [...chains, current] : chains);
  const set = (patch: Partial<InstanceForm>) => setForm((f) => ({ ...f, ...patch }));
  const toggle = (k: string) => set({ redistribute: form.redistribute.includes(k) ? form.redistribute.filter((x) => x !== k) : [...form.redistribute, k] });

  return (
    <div>
      {canWrite && (
        <div className="mb-3">
          {edit !== null ? (
            <div className="card p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div><label className="label" htmlFor="ospf-inst-name">Name</label>
                  <input id="ospf-inst-name" className="input" value={form.name} disabled={!!edit} onChange={(e) => set({ name: e.target.value })} placeholder="default"
                    title={edit ? "An instance can't be renamed: its areas name it" : undefined} /></div>
                <div><label className="label" htmlFor="ospf-inst-rid">Router ID</label>
                  <input id="ospf-inst-rid" className="input font-mono" value={form.router_id} onChange={(e) => set({ router_id: e.target.value })} placeholder="RouterOS picks one" /></div>
                <div><label className="label" htmlFor="ospf-inst-od">Originate default</label>
                  <select id="ospf-inst-od" className="input" value={form.originate_default} onChange={(e) => set({ originate_default: e.target.value })}
                    title="Whether this router sends a default route into its areas">
                    {ORIGINATE_DEFAULT.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select></div>
                {([['in_filter_chain', 'ospf-inst-in', 'In filter chain', 'The route filter chain routes learned through OSPF go through'],
                  ['out_filter_chain', 'ospf-inst-out', 'Out filter chain', 'The route filter chain routes sent out through OSPF go through']] as const).map(([k, id, label, hint]) => {
                  const value = k === 'in_filter_chain' ? form.in_filter_chain : form.out_filter_chain;
                  return (
                  <div key={k}><label className="label" htmlFor={id}>{label}</label>
                    <select id={id} className="input font-mono" value={value} onChange={(e) => set(k === 'in_filter_chain' ? { in_filter_chain: e.target.value } : { out_filter_chain: e.target.value })}
                      title={`${hint}. Make chains under Route Filters.`}>
                      <option value="">None</option>
                      {choices(value).map((ch) => <option key={ch} value={ch}>{ch}{chains.includes(ch) ? '' : ' (not on the device)'}</option>)}
                    </select></div>
                  );
                })}
              </div>
              <fieldset>
                <legend className="label">Redistribute</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {REDISTRIBUTE.map((k) => (
                    <label key={k} className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300">
                      <input type="checkbox" checked={form.redistribute.includes(k)} onChange={() => toggle(k)} /> {k}
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Filter chains are the routing filter rules on the <strong>Route Filters</strong> sub-tab: add a rule there to start a new chain.
              </p>
              {problem && (form.name || edit) && <p className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
              <div className="flex gap-2">
                <button onClick={() => save.mutate()} disabled={!!problem || save.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {save.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {edit ? 'Save' : 'Add'}
                </button>
                <ReviewChangesButton request={request} onApply={() => save.mutate()} applyLabel={edit ? 'Save' : 'Add'} disabled={!!problem || save.isPending} />
                <button onClick={() => setEdit(null)} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => { setForm(NEW); setEdit(''); }} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Instance</button>
          )}
        </div>
      )}
      {instances.length === 0 ? <p className="text-center py-8 text-gray-400 dark:text-slate-500">No OSPF instances.</p> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
              <th className={th}>Name</th><th className={th}>Router ID</th><th className={th}>Default Route</th>
              <th className={th}>Filters</th><th className={th}>Redistribute</th><th className={th}>State</th>
              {canWrite && <th className="w-16" />}
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {instances.map((inst, i) => (
                <tr key={inst['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                  <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{inst['name'] || '—'}</td>
                  <td className={`${td} font-mono`}>{inst['router-id'] || '—'}</td>
                  <td className={td}>{OD_LABEL[inst['originate-default'] ?? 'never'] ?? inst['originate-default']}</td>
                  <td className={`${td} font-mono text-xs`}>
                    {inst['in-filter-chain'] || inst['out-filter-chain']
                      ? <>{inst['in-filter-chain'] && <div>in: {inst['in-filter-chain']}</div>}{inst['out-filter-chain'] && <div>out: {inst['out-filter-chain']}</div>}</>
                      : '—'}
                  </td>
                  <td className={`${td} text-xs`}>{(inst['redistribute'] || '').split(',').filter(Boolean).join(', ') || '—'}</td>
                  <td className={td}>{inst['inactive'] === 'true' ? 'Inactive' : inst['state'] || inst['status'] || 'Active'}</td>
                  {canWrite && <td className="px-2 py-2.5 whitespace-nowrap">
                    {inst['.id'] && <>
                      <button onClick={() => { setForm(instanceFormOf(inst)); setEdit(inst['.id']); }} className="p-1 text-gray-400 hover:text-blue-500"
                        title="Edit instance" aria-label={`Edit instance ${inst['name']}`}><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => {
                        const used = areas.filter((a) => a['instance'] === inst['name']).length;
                        if (used) { onError(`OSPF instance ${inst['name']} still has ${used} area${used === 1 ? '' : 's'}: remove ${used === 1 ? 'it' : 'them'} first.`); return; }
                        // Typed out (#629): removing an instance drops every route OSPF learned through it.
                        const typed = prompt(`Remove OSPF instance ${inst['name']}? Type its name to confirm.`);
                        if (typed === inst['name']) remove.mutate(inst['.id']);
                        else if (typed !== null) onError(`The name didn't match, so ${inst['name']} was kept.`);
                      }} className="p-1 text-gray-400 hover:text-red-500" title="Remove instance" aria-label={`Remove instance ${inst['name']}`}><Trash2 className="w-3.5 h-3.5" /></button>
                    </>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
