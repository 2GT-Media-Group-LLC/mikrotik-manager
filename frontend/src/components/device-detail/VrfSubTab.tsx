import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { vrfApi, type VrfView } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import ReviewChangesButton from '../common/ReviewChangesButton';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,62}$/;

/**
 * VRFs (#484, from Ron): which interfaces each VRF holds, its routes, and the
 * routes that leak between VRFs. Routes are added on IPv4 Routes, where the
 * gateway can resolve in another VRF.
 */
export default function VrfSubTab({ deviceId, deviceName }: { deviceId: number; deviceName?: string }) {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const { data, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ['vrf', deviceId], queryFn: () => vrfApi.get(deviceId).then((r) => r.data), retry: false });
  const [form, setForm] = useState<{ id?: string; name: string; interfaces: string[]; disabled: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [removing, setRemoving] = useState<VrfView | null>(null);

  const done = (msg: string) => { setMessage(msg); setFailure(''); setForm(null); setRemoving(null); void qc.invalidateQueries({ queryKey: ['vrf', deviceId] }); void qc.invalidateQueries({ queryKey: ['routing', deviceId] }); };
  const fail = (e: unknown) => { setMessage(''); setFailure(errMsg(e)); };
  const save = useMutation({
    mutationFn: ({ confirm, moveUp }: { confirm: boolean; moveUp?: boolean }) => {
      const body = { name: form!.name.trim(), interfaces: form!.interfaces, disabled: form!.disabled, ...(moveUp ? { move_above_main: true } : {}) };
      return form!.id ? vrfApi.update(deviceId, form!.id, body, confirm) : vrfApi.add(deviceId, body, confirm);
    },
    onSuccess: (r) => { guard.onSuccess(r); done(r.data.message); },
  });
  const remove = useMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm: boolean }) => vrfApi.remove(deviceId, id, confirm),
    onSuccess: (r) => { guard.onSuccess(r); done(r.data.message); },
  });
  const moveUp = useMutation({
    mutationFn: (v: VrfView) => vrfApi.update(deviceId, v.id, { name: v.name, interfaces: v.interfaces, disabled: v.disabled, move_above_main: true }),
    onSuccess: (r) => { guard.onSuccess(r); done(r.data.message); },
    onError: fail,
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>;
  if (error) return <p className="text-sm text-red-600 dark:text-red-400">{errMsg(error)}</p>;
  if (!data) return null;

  const taken = new Map<string, string>();
  for (const v of data.vrfs) if (!v.builtin) for (const i of v.interfaces) taken.set(i, v.name);
  const nameError = form && !NAME.test(form.name.trim()) ? 'Letters, digits, dots, dashes and underscores, starting with a letter.' : form && form.name.trim() === 'main' ? '"main" is the built-in VRF.' : null;
  const routesIn = (name: string) => data.routes.filter((r) => r.table === name);
  const apiVrf = data.services.find((s) => s.name === 'api' || s.name === 'api-ssl')?.vrf ?? 'main';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-sm text-gray-500 dark:text-slate-400 max-w-3xl">
          Each VRF is a separate routing instance with its own table, named after it. RouterOS puts an interface in the first VRF
          that lists it, and <code>main</code> takes the rest. To leak a route from one VRF into another, add it on <strong>IPv4 Routes</strong> with
          its gateway resolved in the other VRF.
        </p>
        <div className="flex gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-2 text-sm">
            <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
          </button>
          {canWrite && <button className="btn-primary text-sm flex items-center gap-2" onClick={() => { setForm({ name: '', interfaces: [], disabled: false }); setMessage(''); setFailure(''); }}><Plus className="w-4 h-4" /> Add VRF</button>}
        </div>
      </div>

      {form && (
        <div className="card p-4 space-y-3">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">{form.id ? `Edit VRF ${form.name}` : 'New VRF'}</h4>
          <div className="max-w-xs">
            <label className="label">Name</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="customer_a" />
            {nameError && form.name && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{nameError}</p>}
          </div>
          <div>
            <label className="label">Interfaces</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 max-h-56 overflow-y-auto border border-gray-200 dark:border-slate-700 rounded-lg p-2">
              {data.interfaces.map((i) => {
                const other = taken.get(i.name);
                const inOther = !!other && !(form.id && data.vrfs.find((v) => v.id === form.id)?.interfaces.includes(i.name));
                const mgmt = i.name === data.management_interface;
                return (
                  <label key={i.name} className={clsx('flex items-center gap-1.5 text-sm', (inOther || mgmt) && 'opacity-50')}
                    title={mgmt ? 'MikroTik Manager reaches the router through it: in a VRF it would be cut off' : inOther ? `In the VRF ${other}` : i.type ?? undefined}>
                    <input type="checkbox" disabled={inOther || mgmt} checked={form.interfaces.includes(i.name)}
                      onChange={(e) => setForm({ ...form, interfaces: e.target.checked ? [...form.interfaces, i.name] : form.interfaces.filter((x) => x !== i.name) })} />
                    <span className="font-mono text-xs">{i.name}</span>
                    {mgmt && <span className="text-[10px] text-amber-600">management</span>}
                    {inOther && <span className="text-[10px] text-gray-500">{other}</span>}
                  </label>
                );
              })}
            </div>
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">Their connected routes move into the VRF&rsquo;s table. Services such as the API keep answering in main.</p>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.disabled} onChange={(e) => setForm({ ...form, disabled: e.target.checked })} /> Disabled</label>
          {failure && <p className="text-sm text-red-600 dark:text-red-400">{failure}</p>}
          <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={deviceName} pending={save.isPending} />
          <div className="flex gap-2 flex-wrap">
            <button className="btn-primary text-sm flex items-center gap-2" disabled={!!nameError || !form.interfaces.length || save.isPending}
              onClick={() => save.mutate({ confirm: false }, { onError: guard.onError(() => save.mutate({ confirm: true }, { onError: fail }), fail) })}>
              {save.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{form.id ? 'Save' : 'Add VRF'}
            </button>
            <ReviewChangesButton deviceName={deviceName} disabled={!!nameError || !form.interfaces.length || save.isPending}
              request={() => (form.id ? vrfApi.update(deviceId, form.id, { name: form.name.trim(), interfaces: form.interfaces, disabled: form.disabled }) : vrfApi.add(deviceId, { name: form.name.trim(), interfaces: form.interfaces, disabled: form.disabled }))} />
            <button className="btn-secondary text-sm" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      {!form && (message || failure) && <p className={clsx('text-sm', failure ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400')}>{failure || message}</p>}
      {apiVrf !== 'main' && <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />The API service answers in the VRF {apiVrf}.</p>}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm min-w-[36rem]">
          <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
            <th className="table-header px-4 py-2.5 text-left">VRF</th><th className="table-header px-4 py-2.5 text-left">Interfaces</th>
            <th className="table-header px-4 py-2.5 text-left">Routes</th>{canWrite && <th className="table-header px-4 py-2.5 w-24" />}
          </tr></thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
            {data.vrfs.map((v) => {
              const rs = routesIn(v.name);
              return (
                <tr key={v.id} className={clsx(v.disabled && 'opacity-60')}>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-medium text-gray-900 dark:text-white">{v.name}{v.builtin && <span className="ml-1 text-xs text-gray-400">built-in</span>}{v.disabled && <span className="ml-1 text-xs text-gray-400">disabled</span>}</div>
                    {v.shadowed && (
                      <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1 mt-0.5">
                        <AlertTriangle className="w-3 h-3" /> Below main, so it gets no interfaces.
                        {canWrite && <button className="underline" disabled={moveUp.isPending} onClick={() => moveUp.mutate(v)}>Move it above main</button>}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 align-top font-mono text-xs text-gray-600 dark:text-slate-300">{v.interfaces.join(', ')}</td>
                  <td className="px-4 py-2.5 align-top text-xs text-gray-600 dark:text-slate-300">
                    {rs.length === 0 ? '—' : `${rs.filter((r) => r.connected).length} connected, ${rs.filter((r) => !r.dynamic).length} static, ${rs.filter((r) => r.dynamic && !r.connected).length} other`}
                  </td>
                  {canWrite && (
                    <td className="px-4 py-2.5 align-top text-right whitespace-nowrap">
                      {!v.builtin && <>
                        <button className="p-1 text-gray-400 hover:text-blue-600" title="Edit" onClick={() => { setForm({ id: v.id, name: v.name, interfaces: v.interfaces, disabled: v.disabled }); setMessage(''); setFailure(''); }}><Pencil className="w-3.5 h-3.5" /></button>
                        <button className="p-1 text-gray-400 hover:text-red-600" title="Remove" onClick={() => setRemoving(v)}><Trash2 className="w-3.5 h-3.5" /></button>
                      </>}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {removing && (
        <div className="card p-4 space-y-2 border-red-200 dark:border-red-900">
          <p className="text-sm text-gray-800 dark:text-slate-200">Remove the VRF <strong>{removing.name}</strong>? Its interfaces go back to main{routesIn(removing.name).some((r) => !r.dynamic) ? `, and its ${routesIn(removing.name).filter((r) => !r.dynamic).length} static routes stay in a table nothing uses until you remove them` : ''}.</p>
          <div className="flex gap-2">
            <button className="btn-danger text-sm" disabled={remove.isPending} onClick={() => remove.mutate({ id: removing.id, confirm: false }, { onError: guard.onError(() => remove.mutate({ id: removing.id, confirm: true }, { onError: fail }), fail) })}>
              {remove.isPending ? 'Removing…' : 'Remove'}
            </button>
            <button className="btn-secondary text-sm" onClick={() => setRemoving(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="card p-4">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Route Leaks</h4>
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-2">Static routes in one table whose gateway is in another: how traffic crosses between VRFs.</p>
        {data.leaks.length === 0 ? <p className="text-sm text-gray-400">None.</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500 dark:text-slate-400"><th className="py-1 font-medium">Destination</th><th className="py-1 font-medium">In table</th><th className="py-1 font-medium">Through</th><th className="py-1 font-medium">Gateway</th></tr></thead>
            <tbody>{data.leaks.map((l) => (
              <tr key={l.id} className="border-t border-gray-100 dark:border-slate-700"><td className="py-1.5 font-mono">{l.dst}</td><td className="py-1.5">{l.table}</td><td className="py-1.5">{l.via}</td><td className="py-1.5 font-mono text-xs">{l.gateway}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
