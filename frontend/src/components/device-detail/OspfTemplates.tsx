import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { devicesApi } from '../../services/api';
import type { Interface } from '../../types';
import { flagOn } from '../../utils/ospfArea';
import { splitList, templateFormOf, templateFormProblem, TEMPLATE_TYPES, type TemplateForm } from '../../utils/ospfTemplate';

const dApi = devicesApi as typeof devicesApi & {
  addOspfTemplate: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  setOspfTemplate: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfTemplate: (id: number, itemId: string) => Promise<unknown>;
  setupOspfPppoePassive: (id: number, d: Record<string, unknown>) => Promise<unknown>;
};

/** The list Passive on All PPPoE Sessions sets up; the backend's PPPOE_LIST. */
const PPPOE_LIST = 'pppoe-sessions';
/** PPPoE, L2TP, SSTP and other server sessions ("pppoe-in"), and anything RouterOS made itself. */
const isDynamic = (i: Interface) => /-in$/.test(i.type ?? '') || i.config_json?.['dynamic'] === 'true';

type Row = Record<string, string>;
const errMsg = (err: unknown) => (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
const th = 'table-header px-4 py-2.5 text-left';
const td = 'px-4 py-2.5 text-gray-500 dark:text-slate-400';
const yes = (v: string | undefined) => v === 'true' || v === 'yes';
const NEW: TemplateForm = { area: '', interfaces: [], networks: '', type: 'broadcast', cost: '', priority: '', passive: false, use_bfd: false, comment: '' };
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TEMPLATE_TYPES.map((t) => [t.value, t.label]));

/**
 * OSPF interface templates on one router (#659): which interfaces or networks
 * run OSPF, in which area, and how (network type, cost, priority, passive,
 * BFD). RouterOS 7; under Change Guard, with Review changes.
 */
export default function OspfTemplates({ deviceId, templates, areas, interfaceLists = [], pppoeServers = 0, canWrite, onError }: {
  deviceId: number; templates: Row[]; areas: Row[]; interfaceLists?: string[]; pppoeServers?: number; canWrite: boolean; onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['routing-ospf', deviceId] });
  const [edit, setEdit] = useState<string | null>(null);
  const [form, setForm] = useState<TemplateForm>(NEW);
  const [filter, setFilter] = useState('');
  const [showDynamic, setShowDynamic] = useState(false);
  // Passive on All PPPoE Sessions: null is closed, otherwise the area chosen.
  const [pppoeArea, setPppoeArea] = useState<string | null>(null);
  const { data: interfaces = [] } = useQuery({
    queryKey: ['interfaces', deviceId],
    queryFn: () => devicesApi.getInterfaces(deviceId).then((r) => r.data as Interface[]),
    enabled: edit !== null,
  });
  const problem = templateFormProblem(form);
  const body = () => ({ ...form, networks: splitList(form.networks) });
  const request = () => (edit ? dApi.setOspfTemplate(deviceId, edit, body()) : dApi.addOspfTemplate(deviceId, body()));
  const save = useMutation({
    mutationFn: request,
    onSuccess: () => { done(); setEdit(null); onError(''); },
    onError: (err: unknown) => onError(errMsg(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => dApi.removeOspfTemplate(deviceId, id),
    onSuccess: done, onError: (err: unknown) => onError(errMsg(err)),
  });
  const pppoeRequest = () => dApi.setupOspfPppoePassive(deviceId, { area: pppoeArea ?? '' });
  const pppoe = useMutation({
    mutationFn: pppoeRequest,
    onSuccess: () => { done(); setPppoeArea(null); onError(''); },
    onError: (err: unknown) => onError(errMsg(err)),
  });
  const pppoeDone = templates.some((t) => splitList(t['interfaces'] ?? '').includes(PPPOE_LIST));
  const set = (patch: Partial<TemplateForm>) => setForm((f) => ({ ...f, ...patch }));
  const areaNames = areas.map((a) => a['name']).filter(Boolean);
  // A router with hundreds of PPPoE sessions lists them all (#659): those stay out of the way unless asked for.
  const dynamicNames = new Set(interfaces.filter(isDynamic).map((i) => i.name));
  const listNames = new Set(interfaceLists);
  const needle = filter.trim().toLowerCase();
  const shown = (n: string) => form.interfaces.includes(n) || ((showDynamic || !dynamicNames.has(n)) && (!needle || n.toLowerCase().includes(needle)));
  // Interfaces the template names that the device no longer lists stay choosable, so an edit keeps them.
  const ifaceNames = [...new Set([...interfaces.map((i) => i.name), ...form.interfaces.filter((n) => !listNames.has(n))])].filter(shown);
  const listChoices = interfaceLists.filter(shown);
  const toggle = (n: string) => set({ interfaces: form.interfaces.includes(n) ? form.interfaces.filter((x) => x !== n) : [...form.interfaces, n] });

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Interface Templates</h3>
      <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
        Which interfaces or networks run OSPF, and in which area. A passive one is advertised but forms no neighbors: use it for a loopback or a LAN.
      </p>
      {canWrite && (
        <div className="mb-3">
          {edit !== null ? (
            <div className="card p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div><label className="label" htmlFor="ospf-tpl-area">Area</label>
                  <select id="ospf-tpl-area" className="input" value={form.area} onChange={(e) => set({ area: e.target.value })}>
                    {!form.area && <option value="">Choose…</option>}
                    {[...new Set([...areaNames, ...(form.area ? [form.area] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select></div>
                <div><label className="label" htmlFor="ospf-tpl-type">Network type</label>
                  <select id="ospf-tpl-type" className="input" value={form.type} onChange={(e) => set({ type: e.target.value })}>
                    {TEMPLATE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="label" htmlFor="ospf-tpl-cost">Cost</label>
                    <input id="ospf-tpl-cost" className="input font-mono" value={form.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="1" /></div>
                  <div><label className="label" htmlFor="ospf-tpl-prio">Priority</label>
                    <input id="ospf-tpl-prio" className="input font-mono" value={form.priority} onChange={(e) => set({ priority: e.target.value })} placeholder="128"
                      title="Which router becomes the designated router on a broadcast network; 0 never does" /></div>
                </div>
                <fieldset className="sm:col-span-3">
                  <div className="flex flex-wrap items-center gap-3 mb-1">
                    <legend className="label mb-0">Interfaces</legend>
                    <input id="ospf-tpl-filter" className="input py-1 text-sm w-48" value={filter} onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter…" aria-label="Filter interfaces" />
                    {dynamicNames.size > 0 && (
                      <label className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-slate-400"
                        title="PPPoE, L2TP, SSTP and other sessions come and go: choose an interface list for them instead">
                        <input type="checkbox" checked={showDynamic} onChange={(e) => setShowDynamic(e.target.checked)} />
                        Show {dynamicNames.size} dynamic interface{dynamicNames.size === 1 ? '' : 's'} (PPPoE and other sessions)
                      </label>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 max-h-32 overflow-y-auto">
                    {interfaces.length === 0 && <span className="text-xs text-gray-400">Loading interfaces…</span>}
                    {interfaces.length > 0 && ifaceNames.length === 0 && <span className="text-xs text-gray-400">No interface matches.</span>}
                    {ifaceNames.map((n) => (
                      <label key={n} className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300 font-mono">
                        <input type="checkbox" checked={form.interfaces.includes(n)} onChange={() => toggle(n)} /> {n}
                      </label>
                    ))}
                  </div>
                  {listChoices.length > 0 && (
                    <div className="mt-2">
                      <span className="text-xs text-gray-500 dark:text-slate-400">Interface lists: every interface in the list, also ones that join later</span>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
                        {listChoices.map((n) => (
                          <label key={n} className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300 font-mono">
                            <input type="checkbox" checked={form.interfaces.includes(n)} onChange={() => toggle(n)} /> {n}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </fieldset>
                <div className="sm:col-span-3"><label className="label" htmlFor="ospf-tpl-nets">Networks</label>
                  <input id="ospf-tpl-nets" className="input font-mono" value={form.networks} onChange={(e) => set({ networks: e.target.value })}
                    placeholder="10.1.0.0/24, 2001:db8::/64 (or leave empty and choose interfaces)" /></div>
                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300"
                  title="Advertise these networks but send no hellos, so no neighbor forms here">
                  <input type="checkbox" checked={form.passive} onChange={(e) => set({ passive: e.target.checked })} /> Passive
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300"
                  title="Notice a dead neighbor in well under a second. Set up BFD on the BFD sub-tab too.">
                  <input type="checkbox" checked={form.use_bfd} onChange={(e) => set({ use_bfd: e.target.checked })} /> Use BFD
                </label>
                <div className="sm:col-span-3"><label className="label" htmlFor="ospf-tpl-comment">Comment</label>
                  <input id="ospf-tpl-comment" className="input" value={form.comment} onChange={(e) => set({ comment: e.target.value })} /></div>
              </div>
              {problem && (form.area || edit) && <p className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
              <div className="flex gap-2">
                <button onClick={() => save.mutate()} disabled={!!problem || save.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {save.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {edit ? 'Save' : 'Add'}
                </button>
                <ReviewChangesButton request={request} onApply={() => save.mutate()} applyLabel={edit ? 'Save' : 'Add'} disabled={!!problem || save.isPending} />
                <button onClick={() => setEdit(null)} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : pppoeArea !== null ? (
            <div className="card p-4 space-y-3">
              <p className="text-sm text-gray-700 dark:text-slate-300">
                Every PPPoE session this router serves runs OSPF passive: its address is advertised, but no neighbor forms with a subscriber.
                This adds the interface list <span className="font-mono">{PPPOE_LIST}</span>, sets the PPP profiles the PPPoE server uses to put
                each session in it as it connects, and adds one passive template for the list.
                Sessions already connected join the list the next time they connect.
              </p>
              <div className="w-full sm:w-64"><label className="label" htmlFor="ospf-pppoe-area">Area</label>
                <select id="ospf-pppoe-area" className="input" value={pppoeArea} onChange={(e) => setPppoeArea(e.target.value)}>
                  {!pppoeArea && <option value="">Choose…</option>}
                  {areaNames.map((n) => <option key={n} value={n}>{n}</option>)}
                </select></div>
              <div className="flex gap-2">
                <button onClick={() => pppoe.mutate()} disabled={!pppoeArea || pppoe.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {pppoe.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Apply
                </button>
                <ReviewChangesButton request={pppoeRequest} onApply={() => pppoe.mutate()} applyLabel="Apply" disabled={!pppoeArea || pppoe.isPending} />
                <button onClick={() => setPppoeArea(null)} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => { setForm({ ...NEW, area: areaNames.length === 1 ? areaNames[0] : '' }); setFilter(''); setEdit(''); }}
                disabled={areaNames.length === 0} title={areaNames.length === 0 ? 'Add an area first' : undefined}
                className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Template</button>
              {pppoeServers > 0 && !pppoeDone && (
                <button onClick={() => setPppoeArea(areaNames.length === 1 ? areaNames[0] : '')}
                  disabled={areaNames.length === 0} title={areaNames.length === 0 ? 'Add an area first' : 'Advertise every PPPoE session without forming neighbors on them'}
                  className="btn-secondary text-sm">Passive on All PPPoE Sessions</button>
              )}
            </div>
          )}
        </div>
      )}
      {templates.length === 0 ? <p className="text-center py-6 text-gray-400 dark:text-slate-500">No interface templates: OSPF runs on no interface yet.</p> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
              <th className={th}>Interfaces / Networks</th><th className={th}>Area</th><th className={th}>Type</th>
              <th className={th}>Cost</th><th className={th}>Priority</th><th className={th}>Options</th><th className={th}>Comment</th>
              {canWrite && <th className="w-16" />}
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {templates.map((t, i) => {
                const what = [...splitList(t['interfaces'] ?? ''), ...splitList(t['networks'] ?? '')];
                // Version 6's /routing ospf interface rows have no area: shown, not edited here.
                const editable = !!t['.id'] && t['area'] !== undefined;
                return (
                  <tr key={t['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-mono text-gray-900 dark:text-white">
                      {what.length ? what.join(', ') : t['interface'] || 'every interface'}
                      {t['inactive'] === 'true' && <span className="ml-2 text-xs font-sans text-amber-600" title={t['.about'] || undefined}>inactive</span>}
                    </td>
                    <td className={td}>{t['area'] || '—'}</td>
                    <td className={td}>{TYPE_LABEL[t['type'] ?? ''] ?? t['type'] ?? '—'}</td>
                    <td className={`${td} font-mono`}>{t['cost'] || '—'}</td>
                    <td className={`${td} font-mono`}>{t['priority'] || '—'}</td>
                    <td className={`${td} text-xs`}>{[flagOn(t['passive']) && 'passive', yes(t['use-bfd']) && 'BFD'].filter(Boolean).join(', ') || '—'}</td>
                    <td className={td}>{t['comment'] || ''}</td>
                    {canWrite && <td className="px-2 py-2.5 whitespace-nowrap">
                      {editable && <>
                        <button onClick={() => { setForm(templateFormOf(t)); setFilter(''); setEdit(t['.id']); }} className="p-1 text-gray-400 hover:text-blue-500"
                          title="Edit template" aria-label={`Edit template ${what.join(', ')}`}><Pencil className="w-3.5 h-3.5" /></button>
                        <button onClick={() => { if (confirm(`Stop running OSPF on ${what.join(', ') || 'this template'}? Neighbors on it go down.`)) remove.mutate(t['.id']); }}
                          className="p-1 text-gray-400 hover:text-red-500" title="Remove template" aria-label={`Remove template ${what.join(', ')}`}><Trash2 className="w-3.5 h-3.5" /></button>
                      </>}
                    </td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
