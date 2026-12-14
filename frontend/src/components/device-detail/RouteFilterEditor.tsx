import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Power, RefreshCw, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { routeFilterApi } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import ReviewChangesButton from '../common/ReviewChangesButton';
import {
  FILTER_AFIS, FILTER_PROTOCOLS, OSPF_TYPES, buildFilterRule, describeFilterRule, filterFieldsProblem, parseFilterRule, type FilterAction, type FilterFields,
} from '../../utils/routeFilterRule';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const CHAIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
type Row = Record<string, string>;

interface FormState { id?: string; chain: string; comment: string; disabled: boolean; mode: 'fields' | 'text'; fields: FilterFields; text: string }
const blank = (chain = ''): FormState => ({ chain, comment: '', disabled: false, mode: 'fields', fields: { action: 'accept' }, text: '' });

/** Text box for one field, with a label. */
function F({ label, value, onChange, placeholder, mono = true, hint }: { label: string; value?: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean; hint?: string }) {
  return (
    <div>
      <label className="label">{label}</label>
      <input className={clsx('input', mono && 'font-mono text-xs')} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} title={hint} />
    </div>
  );
}

function Sel({ label, value, onChange, options, empty = 'any' }: { label: string; value?: string; onChange: (v: string) => void; options: readonly string[]; empty?: string }) {
  return (
    <div>
      <label className="label">{label}</label>
      <select className="input" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}

/**
 * Routing filter rules on RouterOS 7 (#544, from Ron): v7 writes each rule as
 * a script; this builds it from v6-style fields (match, then set and
 * accept/reject/jump), reads a rule of that shape back for editing, and edits
 * anything else as text. Rules are shown by chain in the order RouterOS runs
 * them, with what uses each chain. Every change runs under Change Guard.
 */
export default function RouteFilterEditor({ deviceId, deviceName, fallback }: { deviceId: number; deviceName?: string; fallback: ReactNode }) {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const { data, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ['routing-filters-v7', deviceId], queryFn: () => routeFilterApi.get(deviceId).then((r) => r.data), retry: false });
  const [form, setForm] = useState<FormState | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['routing-filters-v7', deviceId] }); void qc.invalidateQueries({ queryKey: ['routing-filters', deviceId] }); };
  const fail = (e: unknown) => { setMessage(''); setFailure(errMsg(e)); };
  const ok = (m: string) => { setMessage(m); setFailure(''); refresh(); };

  const body = (f: FormState) => ({
    chain: f.chain.trim(), comment: f.comment, disabled: f.disabled,
    ...(f.mode === 'fields' ? { fields: f.fields } : { rule: f.text }),
  });
  const save = useMutation({
    mutationFn: ({ confirm }: { confirm: boolean }) => (form!.id ? routeFilterApi.update(deviceId, form!.id, body(form!), confirm) : routeFilterApi.add(deviceId, body(form!), confirm)),
    onSuccess: (r) => { guard.onSuccess(r); ok(form!.id ? 'Rule saved.' : 'Rule added at the end of its chain.'); setForm(null); },
  });
  const act = useMutation({
    mutationFn: ({ kind, id, before }: { kind: 'move' | 'toggle' | 'remove'; id: string; before?: string | null; disabled?: boolean }) => {
      if (kind === 'move') return routeFilterApi.move(deviceId, id, before ?? null);
      if (kind === 'remove') return routeFilterApi.remove(deviceId, id);
      const r = data!.rules.find((x) => x['.id'] === id)!;
      return routeFilterApi.update(deviceId, id, { disabled: r.disabled !== 'true' });
    },
    onSuccess: (r, v) => { guard.onSuccess(r); setRemoving(null); ok(v.kind === 'move' ? 'Rule moved.' : v.kind === 'remove' ? 'Rule removed.' : 'Rule changed.'); },
    onError: fail,
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>;
  if (error) return <p className="text-sm text-red-600 dark:text-red-400">{errMsg(error)}</p>;
  if (!data) return null;
  if (!data.v7) return <>{fallback}</>;

  const chains = [...new Set(data.rules.map((r) => r.chain).filter(Boolean))];
  const byChain = (c: string) => data.rules.filter((r) => r.chain === c);
  const preview = form ? (form.mode === 'fields' ? (filterFieldsProblem(form.fields) ? null : buildFilterRule(form.fields)) : form.text.trim()) : null;
  const problem = form ? (!CHAIN.test(form.chain.trim()) ? 'Name the chain: letters, digits, dots, dashes and underscores.' : form.mode === 'fields' ? filterFieldsProblem(form.fields) : form.text.trim() ? null : 'Enter the rule.') : null;
  // Text the fields can't show (#544: two if-blocks, set comment) stays text: switching would
  // swap the rule for an empty one, and Save would write that over it.
  const fieldsCantShow = !!form && form.mode === 'text' && !!form.text.trim() && !parseFilterRule(form.text);
  const setF = (patch: Partial<FilterFields>) => setForm((x) => (x ? { ...x, fields: { ...x.fields, ...patch } } : x));
  const edit = (r: Row) => {
    const f = parseFilterRule(r.rule ?? '');
    setForm({ id: r['.id'], chain: r.chain, comment: r.comment ?? '', disabled: r.disabled === 'true', mode: f ? 'fields' : 'text', fields: f ?? { action: 'accept' }, text: r.rule ?? '' });
    setMessage(''); setFailure('');
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-sm text-gray-500 dark:text-slate-400 max-w-3xl">
          RouterOS 7 runs each chain&rsquo;s rules top to bottom; a route that reaches the end of a chain is rejected. Build a rule from fields,
          as on RouterOS 6, or write it as text.
        </p>
        <div className="flex gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-2 text-sm"><RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh</button>
          {canWrite && <button className="btn-primary text-sm flex items-center gap-2" onClick={() => { setForm(blank(chains[0] ?? '')); setMessage(''); setFailure(''); }}><Plus className="w-4 h-4" /> Add rule</button>}
        </div>
      </div>

      {form && (
        <div className="card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white">{form.id ? 'Edit rule' : 'New rule'}</h4>
            <div className="flex rounded-lg border border-gray-200 dark:border-slate-700 p-0.5 text-xs">
              {(['fields', 'text'] as const).map((m) => (
                <button key={m} className={clsx('px-2.5 py-1 rounded-md disabled:opacity-40 disabled:cursor-not-allowed', form.mode === m ? 'bg-blue-600 text-white' : 'text-gray-600 dark:text-slate-300')}
                  disabled={m === 'fields' && fieldsCantShow}
                  title={m === 'fields' && fieldsCantShow ? 'This rule does more than the fields can show. Edit it as text.' : undefined}
                  onClick={() => setForm({ ...form, mode: m, text: m === 'text' && preview ? preview : form.text, fields: m === 'fields' ? (form.text.trim() ? parseFilterRule(form.text) ?? form.fields : { action: 'accept' }) : form.fields })}>
                  {m === 'fields' ? 'Fields' : 'Text'}
                </button>
              ))}
            </div>
          </div>
          {fieldsCantShow && <p className="text-xs text-gray-500 dark:text-slate-400">This rule does more than the fields can show, such as several if-blocks or setting a comment, so it stays as text.</p>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="label">Chain</label>
              <input className="input font-mono text-xs" list="filter-chains" value={form.chain} onChange={(e) => setForm({ ...form, chain: e.target.value })} placeholder="bgp-in" />
              <datalist id="filter-chains">{chains.map((c) => <option key={c} value={c} />)}</datalist>
            </div>
            <F label="Comment" value={form.comment} onChange={(v) => setForm({ ...form, comment: v })} mono={false} />
            <label className="flex items-center gap-2 text-sm self-end pb-2"><input type="checkbox" checked={form.disabled} onChange={(e) => setForm({ ...form, disabled: e.target.checked })} /> Disabled</label>
          </div>

          {form.mode === 'fields' ? (<>
            <div className="text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wide">Match (all of these; leave empty for any)</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <F label="Destination" value={form.fields.dst} onChange={(v) => setF({ dst: v.trim() || undefined })} placeholder="10.0.0.0/8 or a list" />
              <div>
                <label className="label">Prefix match</label>
                <select className="input" value={form.fields.dstExact ? 'exact' : 'in'} onChange={(e) => setF({ dstExact: e.target.value === 'exact' || undefined })}>
                  <option value="in">in it (subnets too)</option><option value="exact">exactly it</option>
                </select>
              </div>
              <F label="Prefix length" value={form.fields.dstLen} onChange={(v) => setF({ dstLen: v.trim() || undefined })} placeholder="24 or 16-24" />
              <Sel label="Protocol" value={form.fields.protocol} onChange={(v) => setF({ protocol: v || undefined })} options={FILTER_PROTOCOLS} />
              <Sel label="Address family" value={form.fields.afi} onChange={(v) => setF({ afi: v || undefined })} options={FILTER_AFIS} />
              <F label="BGP AS path (regex)" value={form.fields.asPath} onChange={(v) => setF({ asPath: v.trim() || undefined })} placeholder="^65001 or ^(65001|65002)" />
              <F label="From peer AS" value={form.fields.remoteAs} onChange={(v) => setF({ remoteAs: v.trim() || undefined })} placeholder="65010" />
              <Sel label="OSPF route type" value={form.fields.ospfType} onChange={(v) => setF({ ospfType: v || undefined })} options={OSPF_TYPES} />
              <F label="From routing table" value={form.fields.table} onChange={(v) => setF({ table: v.trim() || undefined })} placeholder="main" />
            </div>
            <div className="text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wide">Then</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <F label="Set distance" value={form.fields.setDistance} onChange={(v) => setF({ setDistance: v.trim() || undefined })} placeholder="20 or +1" />
              <F label="Set local preference" value={form.fields.setLocalPref} onChange={(v) => setF({ setLocalPref: v.trim() || undefined })} placeholder="200" />
              <F label="Set MED (out)" value={form.fields.setMed} onChange={(v) => setF({ setMed: v.trim() || undefined })} placeholder="50" />
              <F label="Prepend own AS (times)" value={form.fields.setPrepend} onChange={(v) => setF({ setPrepend: v.trim() || undefined })} placeholder="2" />
              <F label="Add communities" value={form.fields.addCommunities} onChange={(v) => setF({ addCommunities: v.trim() || undefined })} placeholder="65000:100,no-export" />
              <F label="Set preferred source" value={form.fields.setPrefSrc} onChange={(v) => setF({ setPrefSrc: v.trim() || undefined })} placeholder="10.1.1.1" />
              <label className="flex items-center gap-2 text-sm self-end pb-2"><input type="checkbox" checked={!!form.fields.setBlackhole} onChange={(e) => setF({ setBlackhole: e.target.checked || undefined })} /> Blackhole</label>
              <div>
                <label className="label">And</label>
                <select className="input" value={form.fields.action} onChange={(e) => setF({ action: e.target.value as FilterAction })}>
                  <option value="accept">accept</option><option value="reject">reject</option><option value="return">return to the calling chain</option><option value="jump">jump to a chain</option>
                </select>
              </div>
              {form.fields.action === 'jump' && <F label="Jump to chain" value={form.fields.jumpChain} onChange={(v) => setF({ jumpChain: v.trim() || undefined })} placeholder="bgp-in-common" />}
            </div>
          </>) : (
            <div>
              <label className="label">Rule</label>
              <textarea className="input font-mono text-xs h-24" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })}
                placeholder="if (dst in 10.0.0.0/8 && dst-len in 8-24) { set bgp-local-pref 200; accept; }" />
              <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">RouterOS checks the rule when it&rsquo;s saved and says what&rsquo;s wrong with it.</p>
            </div>
          )}
          {preview && form.mode === 'fields' && <div className="text-xs"><span className="text-gray-500 dark:text-slate-400">RouterOS rule: </span><code className="font-mono text-gray-800 dark:text-slate-200 break-all">{preview}</code></div>}
          {problem && <p className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
          {failure && <p className="text-xs text-red-600 dark:text-red-400">{failure}</p>}
          <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={deviceName} pending={save.isPending} />
          <div className="flex gap-2 flex-wrap">
            <button className="btn-primary text-sm flex items-center gap-2" disabled={!!problem || save.isPending}
              onClick={() => save.mutate({ confirm: false }, { onError: guard.onError(() => save.mutate({ confirm: true }, { onError: fail }), fail) })}>
              {save.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{form.id ? 'Save' : 'Add rule'}
            </button>
            <ReviewChangesButton deviceName={deviceName} disabled={!!problem || save.isPending}
              request={() => (form.id ? routeFilterApi.update(deviceId, form.id, body(form)) : routeFilterApi.add(deviceId, body(form)))} />
            <button className="btn-secondary text-sm" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      {!form && (message || failure) && <p className={clsx('text-sm', failure ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400')}>{failure || message}</p>}
      {!form && <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={deviceName} pending={act.isPending} />}

      {chains.length === 0 && <div className="card p-6 text-center text-sm text-gray-400">No routing filter rules.</div>}
      {chains.map((c) => {
        const rules = byChain(c);
        return (
          <div key={c} className="card overflow-x-auto">
            <div className="px-4 py-2.5 border-b border-gray-200 dark:border-slate-700 flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-semibold text-gray-900 dark:text-white">{c}</span>
              <span className="text-xs text-gray-500 dark:text-slate-400">{rules.length} rule{rules.length === 1 ? '' : 's'}</span>
              {(data.usedBy[c] ?? []).map((u) => <span key={u} className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">{u}</span>)}
              {!data.usedBy[c] && <span className="text-[11px] text-gray-400">not used by BGP or OSPF (it may be jumped to)</span>}
            </div>
            <table className="w-full text-sm min-w-[36rem]">
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700">
                {rules.map((r, i) => {
                  const words = describeFilterRule(r.rule ?? '');
                  const disabled = r.disabled === 'true';
                  return (
                    <tr key={r['.id']} className={clsx(disabled && 'opacity-50')}>
                      <td className="px-4 py-2 w-8 text-xs text-gray-400 align-top">{i + 1}</td>
                      <td className="px-2 py-2 align-top">
                        {words && <div className="text-sm text-gray-900 dark:text-white">{words}</div>}
                        <code className={clsx('font-mono break-all', words ? 'text-[11px] text-gray-500 dark:text-slate-400' : 'text-xs text-gray-800 dark:text-slate-200')}>{r.rule}</code>
                        {r.comment && <div className="text-xs text-gray-400">{r.comment}</div>}
                        {r.invalid === 'true' && <div className="text-xs text-red-600">RouterOS marks this rule invalid.</div>}
                      </td>
                      {canWrite && (
                        <td className="px-3 py-2 align-top text-right whitespace-nowrap">
                          {removing === r['.id'] ? (
                            <span className="inline-flex gap-1">
                              <button className="btn-danger text-xs px-2 py-1" disabled={act.isPending} onClick={() => act.mutate({ kind: 'remove', id: r['.id'] })}>Remove</button>
                              <button className="btn-secondary text-xs px-2 py-1" onClick={() => setRemoving(null)}>Cancel</button>
                            </span>
                          ) : <>
                            <button className="p-1 text-gray-400 hover:text-blue-600 disabled:opacity-30" title="Move up" disabled={i === 0 || act.isPending} onClick={() => act.mutate({ kind: 'move', id: r['.id'], before: rules[i - 1]['.id'] })}><ArrowUp className="w-3.5 h-3.5" /></button>
                            <button className="p-1 text-gray-400 hover:text-blue-600 disabled:opacity-30" title="Move down" disabled={i === rules.length - 1 || act.isPending}
                              onClick={() => {
                                // Before the rule after the next one, or to the end of the list.
                                const all = data.rules;
                                const after = all[all.findIndex((x) => x['.id'] === rules[i + 1]['.id']) + 1];
                                act.mutate({ kind: 'move', id: r['.id'], before: after ? after['.id'] : null });
                              }}><ArrowDown className="w-3.5 h-3.5" /></button>
                            <button className="p-1 text-gray-400 hover:text-amber-600" title={disabled ? 'Enable' : 'Disable'} disabled={act.isPending} onClick={() => act.mutate({ kind: 'toggle', id: r['.id'] })}><Power className="w-3.5 h-3.5" /></button>
                            <button className="p-1 text-gray-400 hover:text-blue-600" title="Edit" onClick={() => edit(r)}><Pencil className="w-3.5 h-3.5" /></button>
                            <button className="p-1 text-gray-400 hover:text-red-600" title="Remove" onClick={() => setRemoving(r['.id'])}><Trash2 className="w-3.5 h-3.5" /></button>
                          </>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
