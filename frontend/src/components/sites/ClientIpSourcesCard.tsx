import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Network, Pencil, Trash2, Plus, RefreshCw, Check, X, FlaskConical } from 'lucide-react';
import { clientIpSourcesApi, type ClientIpSource, type ClientIpSourceInput } from '../../services/api';
import type { Site } from '../../store/siteStore';
import { useAdminIn } from '../../hooks/useCanWrite';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { apiErrorMessage } from '../../utils/apiError';

const EMPTY: ClientIpSourceInput = { site_id: 0, address: '', port: 161, version: 'v2c', name: '' };

/**
 * Client IPs from a gateway that isn't a MikroTik: its ARP table over SNMP
 * fills in the addresses of a site's clients that no MikroTik reports.
 * Secrets are write-only: once saved they show as "set".
 */
export default function ClientIpSourcesCard({ sites }: { sites: Site[] }) {
  const qc = useQueryClient();
  const adminIn = useAdminIn();
  const { formatDateTime } = useDateTimeFormat();
  const editable = sites.filter((s) => adminIn(s.id));
  const { data: rows = [] } = useQuery({ queryKey: ['client-ip-sources'], queryFn: () => clientIpSourcesApi.list().then((r) => r.data) });
  const [form, setForm] = useState<ClientIpSourceInput | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [stored, setStored] = useState<ClientIpSource | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [test, setTest] = useState<string | null>(null);
  const [runNote, setRunNote] = useState<Record<number, string>>({});
  const { data: suggestions = [] } = useQuery({
    queryKey: ['client-ip-sources-suggest', form?.site_id],
    queryFn: () => clientIpSourcesApi.suggest(form!.site_id).then((r) => r.data),
    enabled: !!form && form.site_id > 0 && editingId == null,
  });

  // Opened from the Clients page's hint: bring the card into view.
  useEffect(() => {
    if (window.location.hash === '#client-ip-sources') document.getElementById('client-ip-sources')?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  if (editable.length === 0 && rows.length === 0) return null;
  const siteName = (id: number) => sites.find((s) => s.id === id)?.name ?? `Site ${id}`;
  const set = (patch: Partial<ClientIpSourceInput>) => setForm((f) => (f ? { ...f, ...patch } : f));

  const startAdd = () => {
    setEditingId(null); setStored(null); setError(''); setTest(null);
    setForm({ ...EMPTY, site_id: editable.length === 1 ? editable[0].id : 0 });
  };
  const startEdit = (r: ClientIpSource) => {
    setEditingId(r.id); setStored(r); setError(''); setTest(null);
    setForm({
      site_id: r.site_id, name: r.name ?? '', address: r.address, port: r.port, version: r.version, enabled: r.enabled,
      v3_user: r.v3_user ?? '', v3_auth_protocol: r.v3_auth_protocol ?? 'sha', v3_priv_protocol: r.v3_priv_protocol ?? 'aes',
    });
  };
  /** Only typed secrets are sent: left blank, the stored one is kept. */
  const payload = (): ClientIpSourceInput => {
    const f = form!;
    const out: ClientIpSourceInput = { ...f, ...(editingId ? { id: editingId } : {}) };
    for (const k of ['community', 'v3_auth_key', 'v3_priv_key'] as const) if (!f[k]) delete out[k];
    return out;
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  const save = () => run('save', async () => {
    if (editingId) await clientIpSourcesApi.update(editingId, payload());
    else await clientIpSourcesApi.create(payload());
    setForm(null); setEditingId(null);
    qc.invalidateQueries({ queryKey: ['client-ip-sources'] });
    qc.invalidateQueries({ queryKey: ['clients'] });
  });
  const doTest = () => run('test', async () => {
    setTest(null);
    const r = (await clientIpSourcesApi.test(payload())).data;
    setTest(`Read ${r.found} ARP entr${r.found === 1 ? 'y' : 'ies'}; would fill the address of ${r.would_fill} client${r.would_fill === 1 ? '' : 's'}.`);
  });
  const remove = (r: ClientIpSource) => run(`rm${r.id}`, async () => {
    await clientIpSourcesApi.remove(r.id);
    qc.invalidateQueries({ queryKey: ['client-ip-sources'] });
  });
  const runNow = (r: ClientIpSource) => run(`run${r.id}`, async () => {
    const out = (await clientIpSourcesApi.run(r.id).catch((e) => ({ data: { found: 0, filled: 0, error: apiErrorMessage(e) } }))).data;
    setRunNote((n) => ({ ...n, [r.id]: out.error ? out.error : `${out.found} entries, ${out.filled} filled` }));
    qc.invalidateQueries({ queryKey: ['client-ip-sources'] });
  });

  const v3 = form?.version === 'v3';
  const canSave = !!form && form.site_id > 0 && form.address.trim() !== ''
    && (v3 ? !!form.v3_user?.trim() : !!form.community || !!stored?.has_community);

  return (
    <div className="card p-5" id="client-ip-sources">
      <div className="flex items-start justify-between gap-3 mb-1">
        <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><Network className="w-4 h-4" /> Client IP sources</h3>
        {editable.length > 0 && !form && (
          <button className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={startAdd}><Plus className="w-3.5 h-3.5" /> Add</button>
        )}
      </div>
      <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
        When a firewall or router that isn&apos;t a MikroTik routes a site&apos;s VLANs, no MikroTik sees those clients&apos;
        addresses. Add that gateway here: every five minutes its ARP table is read over SNMP (read-only) and fills in the
        addresses of the site&apos;s clients that have none. An address a MikroTik reports always wins.
      </p>

      {rows.length > 0 && (
        <div className="divide-y divide-gray-100 dark:divide-slate-700 border border-gray-200 dark:border-slate-700 rounded-lg mb-3">
          {rows.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="text-gray-900 dark:text-white">
                  {r.name || r.address} <span className="text-xs text-gray-500 dark:text-slate-400">{siteName(r.site_id)} · {r.address}:{r.port} · SNMP{r.version}{r.enabled ? '' : ' · off'}</span>
                </div>
                <div className={r.last_error ? 'text-xs text-red-600 dark:text-red-400' : 'text-xs text-gray-500 dark:text-slate-400'}>
                  {runNote[r.id] ?? (r.last_error ? `Last read failed: ${r.last_error}`
                    : r.last_run_at ? `Last read ${formatDateTime(r.last_run_at)}: ${r.last_found ?? 0} ARP entries, ${r.last_filled ?? 0} filled` : 'Not read yet')}
                </div>
              </div>
              {adminIn(r.site_id) && (
                <div className="flex items-center gap-1">
                  <button className="btn-secondary px-2 py-1 text-xs inline-flex items-center gap-1" disabled={!!busy} onClick={() => void runNow(r)} title="Read it now">
                    <RefreshCw className={busy === `run${r.id}` ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} /> Read now
                  </button>
                  <button className="btn-secondary px-2 py-1" disabled={!!busy} onClick={() => startEdit(r)} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                  <button className="btn-secondary px-2 py-1" disabled={!!busy} onClick={() => void remove(r)} title="Remove (addresses already filled stay)"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {form && (
        <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs text-gray-600 dark:text-slate-300">Site
              <select className="input mt-0.5" value={form.site_id} disabled={editingId != null} onChange={(e) => set({ site_id: Number(e.target.value) })}>
                <option value={0}>Pick a site</option>
                {editable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-gray-600 dark:text-slate-300">Name (optional)
              <input className="input mt-0.5" value={form.name ?? ''} maxLength={100} onChange={(e) => set({ name: e.target.value })} placeholder="Firewall" />
            </label>
            <label className="text-xs text-gray-600 dark:text-slate-300">Address
              <input className="input mt-0.5 font-mono" value={form.address} onChange={(e) => set({ address: e.target.value })} placeholder="192.168.0.1" />
              {suggestions.length > 0 && (
                <span className="mt-1 flex flex-wrap gap-1">
                  {suggestions.map((s) => (
                    <button key={s.address} type="button" className="px-1.5 py-0.5 rounded border border-gray-300 dark:border-slate-600 text-[11px]"
                      onClick={() => set({ address: s.address, name: form.name || s.name || '' })} title="A router its neighbours report that MikroTik Manager doesn't manage">
                      {s.address}{s.name ? ` (${s.name})` : ''}
                    </button>
                  ))}
                </span>
              )}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-gray-600 dark:text-slate-300">Port
                <input className="input mt-0.5" type="number" min={1} max={65535} value={form.port ?? 161} onChange={(e) => set({ port: Number(e.target.value) })} />
              </label>
              <label className="text-xs text-gray-600 dark:text-slate-300">SNMP
                <select className="input mt-0.5" value={form.version} onChange={(e) => set({ version: e.target.value as 'v2c' | 'v3' })}>
                  <option value="v2c">v2c</option>
                  <option value="v3">v3</option>
                </select>
              </label>
            </div>
            {!v3 ? (
              <label className="text-xs text-gray-600 dark:text-slate-300">Community
                <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.community ?? ''}
                  onChange={(e) => set({ community: e.target.value })} placeholder={stored?.has_community ? 'Set (leave blank to keep)' : ''} />
              </label>
            ) : (
              <>
                <label className="text-xs text-gray-600 dark:text-slate-300">User
                  <input className="input mt-0.5" value={form.v3_user ?? ''} onChange={(e) => set({ v3_user: e.target.value })} autoComplete="off" />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-gray-600 dark:text-slate-300">Authentication
                    <select className="input mt-0.5" value={form.v3_auth_protocol ?? 'sha'} onChange={(e) => set({ v3_auth_protocol: e.target.value })}>
                      <option value="sha">SHA</option><option value="sha256">SHA-256</option><option value="sha512">SHA-512</option><option value="md5">MD5</option>
                    </select>
                  </label>
                  <label className="text-xs text-gray-600 dark:text-slate-300">Key
                    <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.v3_auth_key ?? ''}
                      onChange={(e) => set({ v3_auth_key: e.target.value })} placeholder={stored?.has_auth_key ? 'Set' : 'None'} />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-gray-600 dark:text-slate-300">Privacy
                    <select className="input mt-0.5" value={form.v3_priv_protocol ?? 'aes'} onChange={(e) => set({ v3_priv_protocol: e.target.value })}>
                      <option value="aes">AES-128</option><option value="aes256b">AES-256 (Blumenthal)</option><option value="aes256r">AES-256 (Reeder)</option><option value="des">DES</option>
                    </select>
                  </label>
                  <label className="text-xs text-gray-600 dark:text-slate-300">Key
                    <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.v3_priv_key ?? ''}
                      onChange={(e) => set({ v3_priv_key: e.target.value })} placeholder={stored?.has_priv_key ? 'Set' : 'None'} />
                  </label>
                </div>
              </>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
            <input type="checkbox" checked={form.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} /> Read it every five minutes
          </label>
          {test && <p className="text-xs text-green-700 dark:text-green-400">{test}</p>}
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={() => { setForm(null); setEditingId(null); }}><X className="w-3.5 h-3.5" /> Cancel</button>
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!canSave || !!busy} onClick={() => void doTest()}>
              <FlaskConical className={busy === 'test' ? 'w-3.5 h-3.5 animate-pulse' : 'w-3.5 h-3.5'} /> {busy === 'test' ? 'Reading…' : 'Test'}
            </button>
            <button className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={!canSave || !!busy} onClick={() => void save()}>
              <Check className="w-3.5 h-3.5" /> {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
      {!form && error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
