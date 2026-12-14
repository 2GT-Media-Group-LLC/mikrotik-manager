import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Pencil, RefreshCw } from 'lucide-react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { devicesApi } from '../../services/api';
import { areaFormProblem, rangeFormProblem, areaFormOf, rangeFormOf, flagOn, type AreaForm, type RangeForm } from '../../utils/ospfArea';

const dApi = devicesApi as typeof devicesApi & {
  addOspfArea: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  setOspfArea: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfArea: (id: number, itemId: string) => Promise<unknown>;
  addOspfRange: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  setOspfRange: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfRange: (id: number, itemId: string) => Promise<unknown>;
};

type Row = Record<string, string>;
const errMsg = (err: unknown) => (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
const th = 'table-header px-4 py-2.5 text-left';
const td = 'px-4 py-2.5 text-gray-500 dark:text-slate-400';
const yes = (v: string | undefined) => v === 'true' || v === 'yes';
const NEW_AREA: AreaForm = { name: '', area_id: '0.0.0.0', instance: '', type: 'default', default_cost: '', no_summaries: false, comment: '' };
const NEW_RANGE: RangeForm = { area: '', prefix: '', advertise: true, cost: '', comment: '' };
const TYPE_LABEL: Record<string, string> = { default: 'Normal', stub: 'Stub', nssa: 'NSSA' };

/**
 * OSPF areas and area ranges on one router (#606): add, edit and remove each,
 * under Change Guard, with Review changes. A range summarises the networks it
 * covers into one route at an area border router, or hides them.
 */
export default function OspfAreas({ deviceId, areas, ranges, instances, canWrite, onError }: {
  deviceId: number; areas: Row[]; ranges: Row[]; instances: Row[]; canWrite: boolean; onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['routing-ospf', deviceId] });

  // Areas: null is closed, '' is a new one, otherwise the .id being edited.
  const [areaEdit, setAreaEdit] = useState<string | null>(null);
  const [areaForm, setAreaForm] = useState<AreaForm>(NEW_AREA);
  const areaProblem = areaFormProblem(areaForm);
  const areaRequest = () => (areaEdit ? dApi.setOspfArea(deviceId, areaEdit, { ...areaForm }) : dApi.addOspfArea(deviceId, { ...areaForm }));
  const saveArea = useMutation({
    mutationFn: areaRequest,
    onSuccess: () => { done(); setAreaEdit(null); onError(''); },
    onError: (err: unknown) => onError(errMsg(err)),
  });
  const removeArea = useMutation({
    mutationFn: (id: string) => dApi.removeOspfArea(deviceId, id),
    onSuccess: done, onError: (err: unknown) => onError(errMsg(err)),
  });

  const [rangeEdit, setRangeEdit] = useState<string | null>(null);
  const [rangeForm, setRangeForm] = useState<RangeForm>(NEW_RANGE);
  const rangeProblem = rangeFormProblem(rangeForm);
  const rangeRequest = () => (rangeEdit ? dApi.setOspfRange(deviceId, rangeEdit, { ...rangeForm }) : dApi.addOspfRange(deviceId, { ...rangeForm }));
  const saveRange = useMutation({
    mutationFn: rangeRequest,
    onSuccess: () => { done(); setRangeEdit(null); onError(''); },
    onError: (err: unknown) => onError(errMsg(err)),
  });
  const removeRange = useMutation({
    mutationFn: (id: string) => dApi.removeOspfRange(deviceId, id),
    onSuccess: done, onError: (err: unknown) => onError(errMsg(err)),
  });

  const areaNames = areas.map((a) => a['name']).filter(Boolean);
  const instanceNames = instances.map((i) => i['name']).filter(Boolean);
  const stubby = areaForm.type !== 'default';

  return (
    <>
      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Areas</h3>
        {canWrite && (
          <div className="mb-3">
            {areaEdit !== null ? (
              <div className="card p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div><label className="label" htmlFor="ospf-area-name">Name</label>
                    <input id="ospf-area-name" className="input" value={areaForm.name} onChange={(e) => setAreaForm((f) => ({ ...f, name: e.target.value }))} placeholder="backbone" /></div>
                  <div><label className="label" htmlFor="ospf-area-id">Area ID</label>
                    <input id="ospf-area-id" className="input font-mono" value={areaForm.area_id} onChange={(e) => setAreaForm((f) => ({ ...f, area_id: e.target.value }))} placeholder="0.0.0.0" /></div>
                  <div><label className="label" htmlFor="ospf-area-instance">Instance</label>
                    {instanceNames.length ? (
                      <select id="ospf-area-instance" className="input" value={areaForm.instance} onChange={(e) => setAreaForm((f) => ({ ...f, instance: e.target.value }))}>
                        {!areaForm.instance && <option value="">Choose…</option>}
                        {[...new Set([...instanceNames, ...(areaForm.instance ? [areaForm.instance] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    ) : <input id="ospf-area-instance" className="input" value={areaForm.instance} onChange={(e) => setAreaForm((f) => ({ ...f, instance: e.target.value }))} placeholder="default" />}
                  </div>
                  <div><label className="label" htmlFor="ospf-area-type">Type</label>
                    <select id="ospf-area-type" className="input" value={areaForm.type}
                      onChange={(e) => setAreaForm((f) => ({ ...f, type: e.target.value as AreaForm['type'], ...(e.target.value === 'default' ? { no_summaries: false, default_cost: '' } : {}) }))}>
                      <option value="default">Normal</option><option value="stub">Stub</option><option value="nssa">NSSA</option>
                    </select></div>
                  {stubby && (
                    <div><label className="label" htmlFor="ospf-area-cost">Default cost</label>
                      <input id="ospf-area-cost" className="input font-mono" value={areaForm.default_cost} onChange={(e) => setAreaForm((f) => ({ ...f, default_cost: e.target.value }))} placeholder="RouterOS default" /></div>
                  )}
                  {stubby && (
                    <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300 sm:mt-6"
                      title="A totally stubby area: routers in it get only a default route, no summaries of other areas">
                      <input type="checkbox" checked={areaForm.no_summaries} onChange={(e) => setAreaForm((f) => ({ ...f, no_summaries: e.target.checked }))} />
                      No summaries
                    </label>
                  )}
                  <div className="sm:col-span-3"><label className="label" htmlFor="ospf-area-comment">Comment</label>
                    <input id="ospf-area-comment" className="input" value={areaForm.comment} onChange={(e) => setAreaForm((f) => ({ ...f, comment: e.target.value }))} /></div>
                </div>
                {areaProblem && (areaForm.name || areaEdit) && <p className="text-xs text-red-600 dark:text-red-400">{areaProblem}</p>}
                <div className="flex gap-2">
                  <button onClick={() => saveArea.mutate()} disabled={!!areaProblem || saveArea.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                    {saveArea.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {areaEdit ? 'Save' : 'Add'}
                  </button>
                  <ReviewChangesButton request={areaRequest} onApply={() => saveArea.mutate()} applyLabel={areaEdit ? 'Save' : 'Add'} disabled={!!areaProblem || saveArea.isPending} />
                  <button onClick={() => setAreaEdit(null)} className="btn-secondary text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => { setAreaForm({ ...NEW_AREA, instance: instanceNames.length === 1 ? instanceNames[0] : '' }); setAreaEdit(''); }}
                className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Area</button>
            )}
          </div>
        )}
        {areas.length === 0 ? <p className="text-center py-8 text-gray-400 dark:text-slate-500">No OSPF areas.</p> : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className={th}>Name</th><th className={th}>Area</th><th className={th}>Instance</th><th className={th}>Type</th><th className={th}>Comment</th>
                {canWrite && <th className="w-16" />}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {areas.map((a, i) => (
                  <tr key={a['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{a['name'] || '—'}</td>
                    <td className={`${td} font-mono`}>{a['area-id'] || a['area'] || '—'}</td>
                    <td className={td}>{a['instance'] || '—'}</td>
                    <td className={td}>
                      {TYPE_LABEL[a['type'] ?? 'default'] ?? a['type']}
                      {flagOn(a['no-summaries']) && <span className="text-xs"> · no summaries</span>}
                      {a['default-cost'] && a['type'] !== 'default' && <span className="text-xs"> · default cost {a['default-cost']}</span>}
                    </td>
                    <td className={td}>{a['comment'] || ''}</td>
                    {canWrite && <td className="px-2 py-2.5 whitespace-nowrap">
                      {a['.id'] && <>
                        <button onClick={() => { setAreaForm(areaFormOf(a)); setAreaEdit(a['.id']); }} className="p-1 text-gray-400 hover:text-blue-500" title="Edit area" aria-label={`Edit area ${a['name']}`}><Pencil className="w-3.5 h-3.5" /></button>
                        <button onClick={() => { if (confirm(`Remove area ${a['name']}?`)) removeArea.mutate(a['.id']); }} className="p-1 text-gray-400 hover:text-red-500" title="Remove area" aria-label={`Remove area ${a['name']}`}><Trash2 className="w-3.5 h-3.5" /></button>
                      </>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Area Ranges</h3>
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
          On an area border router, a range sums up the area&rsquo;s networks it covers into one route for the other areas, or hides them when not advertised.
        </p>
        {canWrite && (
          <div className="mb-3">
            {rangeEdit !== null ? (
              <div className="card p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div><label className="label" htmlFor="ospf-range-area">Area</label>
                    <select id="ospf-range-area" className="input" value={rangeForm.area} onChange={(e) => setRangeForm((f) => ({ ...f, area: e.target.value }))}>
                      {!rangeForm.area && <option value="">Choose…</option>}
                      {[...new Set([...areaNames, ...(rangeForm.area ? [rangeForm.area] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select></div>
                  <div><label className="label" htmlFor="ospf-range-prefix">Prefix</label>
                    <input id="ospf-range-prefix" className="input font-mono" value={rangeForm.prefix} onChange={(e) => setRangeForm((f) => ({ ...f, prefix: e.target.value }))} placeholder="10.1.0.0/16" /></div>
                  <div><label className="label" htmlFor="ospf-range-cost">Cost</label>
                    <input id="ospf-range-cost" className="input font-mono" value={rangeForm.cost} onChange={(e) => setRangeForm((f) => ({ ...f, cost: e.target.value }))} placeholder="Worked out" /></div>
                  <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300"
                    title="Off: the networks in the range aren't advertised to other areas at all">
                    <input type="checkbox" checked={rangeForm.advertise} onChange={(e) => setRangeForm((f) => ({ ...f, advertise: e.target.checked }))} />
                    Advertise
                  </label>
                  <div className="sm:col-span-2"><label className="label" htmlFor="ospf-range-comment">Comment</label>
                    <input id="ospf-range-comment" className="input" value={rangeForm.comment} onChange={(e) => setRangeForm((f) => ({ ...f, comment: e.target.value }))} /></div>
                </div>
                {rangeProblem && (rangeForm.prefix || rangeEdit) && <p className="text-xs text-red-600 dark:text-red-400">{rangeProblem}</p>}
                <div className="flex gap-2">
                  <button onClick={() => saveRange.mutate()} disabled={!!rangeProblem || saveRange.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                    {saveRange.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {rangeEdit ? 'Save' : 'Add'}
                  </button>
                  <ReviewChangesButton request={rangeRequest} onApply={() => saveRange.mutate()} applyLabel={rangeEdit ? 'Save' : 'Add'} disabled={!!rangeProblem || saveRange.isPending} />
                  <button onClick={() => setRangeEdit(null)} className="btn-secondary text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => { setRangeForm({ ...NEW_RANGE, area: areaNames.length === 1 ? areaNames[0] : '' }); setRangeEdit(''); }}
                disabled={areaNames.length === 0} title={areaNames.length === 0 ? 'Add an area first' : undefined}
                className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Range</button>
            )}
          </div>
        )}
        {ranges.length === 0 ? <p className="text-center py-6 text-gray-400 dark:text-slate-500">No area ranges.</p> : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className={th}>Area</th><th className={th}>Prefix</th><th className={th}>Advertise</th><th className={th}>Cost</th><th className={th}>Comment</th>
                {canWrite && <th className="w-16" />}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {ranges.map((r, i) => (
                  <tr key={r['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{r['area'] || '—'}</td>
                    <td className={`${td} font-mono`}>{r['prefix'] || r['range'] || '—'}</td>
                    <td className={td}>{r['advertise'] === undefined || yes(r['advertise']) ? 'Yes' : 'No'}</td>
                    <td className={`${td} font-mono`}>{/^\d+$/.test(r['cost'] ?? '') ? r['cost'] : 'worked out'}</td>
                    <td className={td}>{r['comment'] || ''}</td>
                    {canWrite && <td className="px-2 py-2.5 whitespace-nowrap">
                      {r['.id'] && <>
                        <button onClick={() => { setRangeForm(rangeFormOf(r)); setRangeEdit(r['.id']); }} className="p-1 text-gray-400 hover:text-blue-500" title="Edit range" aria-label={`Edit range ${r['prefix'] ?? ''}`}><Pencil className="w-3.5 h-3.5" /></button>
                        <button onClick={() => { if (confirm(`Remove range ${r['prefix'] ?? ''}?`)) removeRange.mutate(r['.id']); }} className="p-1 text-gray-400 hover:text-red-500" title="Remove range" aria-label={`Remove range ${r['prefix'] ?? ''}`}><Trash2 className="w-3.5 h-3.5" /></button>
                      </>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
