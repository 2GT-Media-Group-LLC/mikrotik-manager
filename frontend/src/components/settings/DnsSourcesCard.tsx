import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, Trash2, Loader2, RefreshCw, CheckCircle2, AlertTriangle, Search } from 'lucide-react';
import { dnsSourcesApi, sitesApi, type DnsSource, type DnsSourceInput } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';

/**
 * Settings → DNS Logs (#366 step 3): AdGuard Home, Pi-hole and Technitium DNS (#636) servers, and NextDNS (#710),
 * whose query logs show what clients look up and what was blocked; AdGuard
 * Home also gives destinations the domain the client asked for. Any number
 * per site, for resolvers that share the load. Fleet admins only.
 */

type Kind = DnsSource['kind'];
const PRODUCT: Record<Kind, string> = { adguard: 'AdGuard Home', pihole: 'Pi-hole', technitium: 'Technitium DNS', nextdns: 'NextDNS' };

type Form = { id: number | null; kind: Kind; name: string; site_id: string; url: string; username: string; password: string; tls_verify: boolean; enabled: boolean; public_addresses: string };

function urlProblem(url: string): string | null {
  if (!url.trim()) return 'Enter the server’s web address';
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Start with http:// or https://';
    if (u.username || u.password) return 'Put the login in its own fields';
    if (u.search || u.hash) return 'Leave out anything after ? or #';
  } catch { return 'Not a valid address'; }
  return null;
}

/** The same check as the server's, short of its private-address one. */
function publicAddressProblem(v: string): string | null {
  const bad = v.split(/[\s,]+/).filter(Boolean).find((x) => !/^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:.]+)(\/\d{1,3})?$/i.test(x));
  return bad ? `${bad} isn’t an address, like 203.0.113.5` : null;
}

function SourceForm({ initial, saved, onDone }: { initial: Form; saved?: DnsSource; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(initial);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data) });
  const set = (patch: Partial<Form>) => { setF({ ...f, ...patch }); setTestResult(null); };

  const cloud = f.kind === 'nextdns';
  // The saved password goes with the source only to the address it was saved for (as the server checks).
  const moved = !!saved && (cloud ? saved.kind !== 'nextdns' : saved.kind === 'nextdns' || f.url.trim().replace(/\/+$/, '') !== saved.url || (saved.tls_verify && !f.tls_verify));
  const needsPassword = !!saved?.has_password && moved && !f.password;
  const errors = {
    name: !f.name.trim() ? 'Give it a name' : null,
    site_id: !f.site_id ? 'Choose a site' : null,
    url: cloud ? null : urlProblem(f.url),
    profile: cloud && !/^[A-Za-z0-9_-]{1,64}$/.test(f.username.trim()) ? 'Enter the profile’s ID, like abc123' : null,
    public_addresses: cloud ? publicAddressProblem(f.public_addresses) : null,
    password: cloud && !f.password && (!saved?.has_password || moved) ? 'Enter the API key'
      : needsPassword ? 'The address changed, so enter the password again' : f.password.startsWith('enc:') ? 'Enter the password itself' : null,
  };
  const invalid = Object.values(errors).some(Boolean);

  const body = (): DnsSourceInput => ({
    name: f.name.trim(), kind: f.kind, site_id: Number(f.site_id), url: f.url.trim(), username: f.kind === 'pihole' ? '' : f.username.trim(),
    ...(cloud ? { public_addresses: f.public_addresses.trim() } : {}),
    ...(f.password ? { password: f.password } : {}), tls_verify: f.tls_verify, enabled: f.enabled,
  });
  const save = useMutation({
    mutationFn: () => (f.id ? dnsSourcesApi.update(f.id, body()) : dnsSourcesApi.create(body())),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['dns-sources'] }); onDone(); },
  });
  const test = useMutation({
    mutationFn: () => dnsSourcesApi.test({ ...body(), ...(f.id ? { id: f.id } : {}) }).then((r) => r.data),
    onSuccess: (r) => setTestResult({ ok: true, text: [`Connected. ${r.entries ? `The query log answered with ${r.entries} recent entr${r.entries === 1 ? 'y' : 'ies'}.` : 'The query log has no entries from the last hour.'}`, ...(r.notes ?? [])].join(' ') }),
    onError: (e) => setTestResult({ ok: false, text: apiErrorMessage(e) }),
  });

  const field = (label: string, err: string | null, input: React.ReactNode, help?: string) => (
    <label className="block">
      <span className="block text-xs font-medium text-ink-2 mb-1">{label}</span>
      {input}
      {err ? <span className="block text-[11.5px] text-red-600 dark:text-red-400 mt-0.5">{err}</span>
        : help && <span className="block text-[11px] text-ink-3 mt-0.5">{help}</span>}
    </label>
  );

  return (
    <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap gap-4 text-sm text-ink-2" role="radiogroup" aria-label="Server type">
        {(['adguard', 'pihole', 'technitium', 'nextdns'] as const).map((k) => (
          <label key={k} className="flex items-center gap-2">
            <input type="radio" name={`kind-${f.id ?? 'new'}`} checked={f.kind === k} onChange={() => set({ kind: k, ...(k === 'nextdns' || cloud ? { url: '', username: '', password: '', tls_verify: true } : {}) })} />{PRODUCT[k]}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {field('Name', errors.name, <input className="input w-full" value={f.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} placeholder={f.kind === 'pihole' ? 'Pi-hole 1' : f.kind === 'technitium' ? 'Office Technitium' : cloud ? 'Home NextDNS' : 'Office AdGuard'} />)}
        {field('Site', errors.site_id,
          <select className="input w-full" value={f.site_id} onChange={(e) => set({ site_id: e.target.value })}>
            <option value="">Choose…</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>, 'Its clients are matched to this site’s clients by address')}
      </div>
      {cloud ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {field('Profile ID', f.username ? errors.profile : null, <input className="input w-full font-mono text-sm" value={f.username} maxLength={64} autoComplete="off" onChange={(e) => set({ username: e.target.value })} placeholder="abc123" />,
              'The ID on the profile’s Setup page')}
            {field('API key', f.password ? errors.password : null, <input className="input w-full" type="password" value={f.password} autoComplete="new-password" onChange={(e) => set({ password: e.target.value })}
              placeholder={saved?.has_password && !moved ? 'Unchanged' : ''} />,
              saved?.has_password && !moved ? 'Leave empty to keep the saved one' : 'From the API section of your NextDNS account page. Stored encrypted, and sent only to api.nextdns.io')}
          </div>
          {field('The site’s public addresses (optional)', errors.public_addresses, <input className="input w-full font-mono text-sm" value={f.public_addresses} maxLength={1000} onChange={(e) => set({ public_addresses: e.target.value })} placeholder="203.0.113.5" />,
            'Needed only when the site’s router doesn’t hold its public address itself, such as behind the provider’s own box. Separate several with commas')}
          <p className="text-xs text-ink-3">
            NextDNS sees a whole site as one public address. A lookup is matched to a client only when a NextDNS app or the NextDNS CLI
            reports the device’s local address and the lookup came from this site, or when it came over IPv6 from the client’s own address.
            With only the router pointed at NextDNS, lookups count for the site, not per client.
          </p>
        </>
      ) : field('Address', errors.url, <input className="input w-full font-mono text-sm" value={f.url} onChange={(e) => set({ url: e.target.value })}
        placeholder={f.kind === 'pihole' ? 'http://192.168.88.3' : f.kind === 'technitium' ? 'http://192.168.88.4:5380' : 'http://192.168.88.2:3000'} />,
        `The ${PRODUCT[f.kind]} web interface address, as MikroMan’s server reaches it`)}
      {!cloud && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {f.kind !== 'pihole' && field('Username', null, <input className="input w-full" value={f.username} maxLength={200} autoComplete="off" onChange={(e) => set({ username: e.target.value })}
          placeholder={f.kind === 'technitium' ? 'none, with an API token' : ''} />)}
        {field(f.kind === 'pihole' ? 'Password or app password' : f.kind === 'technitium' ? 'API token or password' : 'Password', errors.password,
          <input className="input w-full" type="password" value={f.password} autoComplete="new-password" onChange={(e) => set({ password: e.target.value })}
            placeholder={saved?.has_password ? 'Unchanged' : ''} />,
          saved?.has_password ? 'Leave empty to keep the saved one'
            : f.kind === 'pihole' ? 'Stored encrypted. With two-factor login on, use an app password from Pi-hole’s settings'
              : f.kind === 'technitium' ? 'Stored encrypted. An API token (Administration → Sessions → Create Token) with no username, or a username and its password'
                : 'Stored encrypted')}
      </div>}
      <div className="flex flex-wrap gap-4 text-sm text-ink-2">
        {!cloud && <label className="flex items-center gap-2"><input type="checkbox" checked={f.tls_verify} onChange={(e) => set({ tls_verify: e.target.checked })} />Check the server&apos;s certificate (https)</label>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />Read its log every minute</label>
      </div>
      {testResult && (
        <p className={testResult.ok ? 'text-sm text-green-600 dark:text-green-400' : 'text-sm text-red-600 dark:text-red-400'}>{testResult.text}</p>
      )}
      {save.isError && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(save.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary flex items-center gap-1.5" disabled={invalid || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}Save
        </button>
        <button type="button" className="btn-secondary flex items-center gap-1.5" disabled={!!(errors.url || errors.profile || errors.public_addresses || errors.password) || test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}Test
        </button>
        <button type="button" className="text-sm text-gray-500 hover:underline" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

export default function DnsSourcesCard() {
  const qc = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const { data: sources = [], isLoading } = useQuery({
    queryKey: ['dns-sources'],
    queryFn: () => dnsSourcesApi.list().then((r) => r.data),
    refetchInterval: 30_000,
  });
  const remove = useMutation({
    mutationFn: (id: number) => dnsSourcesApi.remove(id),
    onSuccess: () => { setConfirmDelete(null); qc.invalidateQueries({ queryKey: ['dns-sources'] }); },
  });
  const poll = useMutation({
    mutationFn: (id: number) => dnsSourcesApi.poll(id),
    onSettled: () => qc.invalidateQueries({ queryKey: ['dns-sources'] }),
  });
  const blank: Form = { id: null, kind: 'adguard', name: '', site_id: '', url: '', username: '', password: '', tls_verify: true, enabled: true, public_addresses: '' };

  return (
    <div className="settings-section space-y-4">
      <div>
        <h3 className="font-semibold text-ink">DNS Servers</h3>
        <p className="text-xs text-ink-3 mt-1">
          NetFlow shows where traffic goes, but not the names behind it. Add the AdGuard Home, Pi-hole or Technitium DNS servers, or the NextDNS profile, that
          answer a site&apos;s DNS (all of them, when several share the load) and MikroMan reads their query logs
          every minute: Traffic shows the names each client looked up and which were blocked. AdGuard Home and Technitium
          also log the addresses each name answered with, so destinations get the domain the client asked for (Technitium
          needs a query log app, such as Query Logs (Sqlite) from its App Store); Pi-hole
          and NextDNS don&apos;t, so for those sites names come from the routers&apos; DNS caches instead (Settings → Polling).
          Lookups are counted per hour and kept for the days set under General → Data Retention; the logs themselves
          stay on the servers.
        </p>
      </div>
      {isLoading ? <p className="text-sm text-gray-400">Loading…</p> : (
        <div className="space-y-3">
          {sources.map((s) => editing === s.id ? (
            <SourceForm key={s.id} saved={s} onDone={() => setEditing(null)}
              initial={{ id: s.id, kind: s.kind, name: s.name, site_id: String(s.site_id), url: s.url, username: s.username, password: '', tls_verify: s.tls_verify, enabled: s.enabled, public_addresses: s.public_addresses }} />
          ) : (
            <div key={s.id} className="flex flex-wrap items-start gap-3 border border-gray-200 dark:border-slate-700 rounded-lg px-4 py-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  {s.last_error ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <CheckCircle2 className={s.enabled ? 'w-4 h-4 text-green-500' : 'w-4 h-4 text-gray-300'} />}
                  <span className="font-medium text-ink">{s.name}</span>
                  <span className="text-xs text-ink-3">{PRODUCT[s.kind]}</span>
                  <span className="text-xs text-gray-400">{s.site_name}</span>
                  {!s.enabled && <span className="text-xs text-gray-400">paused</span>}
                </div>
                <div className="font-mono text-xs text-ink-3 truncate">{s.kind === 'nextdns' ? `Profile ${s.username}` : s.url}</div>
                <div className="text-xs text-ink-3 mt-0.5">
                  {Number(s.queries_counted).toLocaleString()} lookups counted
                  {Number(s.queries_unmatched) > 0 && `, ${Number(s.queries_unmatched).toLocaleString()} not matched to a client`}
                  {s.last_polled_at && ` · last read ${formatDateTime(s.last_polled_at)}`}
                </div>
                {s.last_error && <div className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">{s.last_error}</div>}
                {!s.last_error && s.last_note && <div className="text-xs text-ink-3 mt-0.5">{s.last_note}</div>}
              </div>
              <div className="flex items-center gap-1">
                <button type="button" className="btn-secondary px-2" title="Read now" disabled={poll.isPending} onClick={() => poll.mutate(s.id)}>
                  <RefreshCw className={poll.isPending && poll.variables === s.id ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />
                </button>
                <button type="button" className="btn-secondary px-2" title="Edit" onClick={() => setEditing(s.id)}><Pencil className="w-4 h-4" /></button>
                {confirmDelete === s.id ? (
                  <>
                    <button type="button" className="btn-danger text-xs px-2 py-1" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>Remove</button>
                    <button type="button" className="text-xs text-gray-500 px-1" onClick={() => setConfirmDelete(null)}>Keep</button>
                  </>
                ) : (
                  <button type="button" className="btn-secondary px-2 text-red-600" title="Remove" onClick={() => setConfirmDelete(s.id)}><Trash2 className="w-4 h-4" /></button>
                )}
              </div>
            </div>
          ))}
          {editing === 'new'
            ? <SourceForm initial={blank} onDone={() => setEditing(null)} />
            : (
              <button type="button" className="btn-secondary flex items-center gap-1.5" onClick={() => setEditing('new')}>
                <Plus className="w-4 h-4" />Add a DNS server
              </button>
            )}
          {poll.isError && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(poll.error)}</p>}
        </div>
      )}
    </div>
  );
}
