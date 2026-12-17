import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { Check, FlaskConical, KeyRound, Pencil, Trash2, X } from 'lucide-react';
import { clientIpSourcesApi, type ClientIpSource, type FirewallKind, type FirewallApiInput } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { docsUrl } from '../../version';

const KINDS: { kind: FirewallKind; label: string; url: string; hint: string }[] = [
  { kind: 'opnsense', label: 'OPNsense', url: 'https://192.168.1.1',
    hint: 'An API key and secret. Under System → Access → Users, a user with the Diagnostics: ARP Table privilege, and Status: DHCP leases (ISC), Services: DHCP: Kea(v4) or Services: Dnsmasq DNS/DHCP: Settings for its leases; then the key button on its row.' },
  { kind: 'pfsense', label: 'pfSense 26.07 or later', url: 'https://192.168.1.1:8443',
    hint: 'pfSense’s built-in API, on port 8443 (add a firewall rule letting MikroTik Manager reach it), with a username and password. An account without two-factor login.' },
  { kind: 'pfrest', label: 'pfSense REST API package', url: 'https://192.168.1.1',
    hint: 'For older pfSense: install pfSense-pkg-RESTAPI, turn on API key login under System → REST API, and give it a key with read access to the ARP table and DHCP leases.' },
];

/**
 * A firewall's own API on its SNMP device's page (#595): its ARP table and
 * DHCP leases fill in the site's client addresses and names, read only,
 * along with each SNMP read. Secrets go in and never come back out.
 */
export default function FirewallApiCard({ source, siteName }: { source: ClientIpSource; siteName?: string }) {
  const qc = useQueryClient();
  const api = source.api;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FirewallApiInput>({ kind: 'opnsense' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [test, setTest] = useState<string | null>(null);

  const start = () => {
    setForm(api ? { kind: api.kind, url: api.url, username: api.username ?? '', tls_verify: api.tls_verify } : { kind: 'opnsense', url: '', tls_verify: true });
    setOpen(true); setError(''); setTest(null);
  };
  const set = (patch: Partial<FirewallApiInput>) => { setForm((f) => ({ ...f, ...patch })); setTest(null); };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  // Only typed secrets go: left blank, the stored ones stay while the address does.
  const payload = (): FirewallApiInput => {
    const out = { ...form };
    if (!out.key) delete out.key;
    if (!out.secret) delete out.secret;
    return out;
  };
  const refresh = () => { for (const k of ['client-ip-sources', 'gateways', 'clients']) qc.invalidateQueries({ queryKey: [k] }); };
  const doTest = () => run('test', async () => {
    const r = (await clientIpSourcesApi.testApi(source.id, payload())).data;
    setTest(`Read ${r.arp} ARP entr${r.arp === 1 ? 'y' : 'ies'} and ${r.leases} DHCP lease${r.leases === 1 ? '' : 's'}: ${r.clients} client${r.clients === 1 ? '' : 's'}, `
      + `${r.names} with a name. Would fill the address of ${r.would_fill} client${r.would_fill === 1 ? '' : 's'}.`);
  });
  const save = () => run('save', async () => { await clientIpSourcesApi.setApi(source.id, payload()); refresh(); setOpen(false); });
  const remove = () => run('remove', async () => {
    if (!window.confirm('Stop reading this firewall’s API? Addresses and names it already filled in stay.')) return;
    await clientIpSourcesApi.setApi(source.id, { kind: null }); refresh();
  });

  const kind = KINDS.find((k) => k.kind === form.kind) ?? KINDS[0];
  const same = api && api.kind === form.kind && api.url === (form.url ?? '').trim().replace(/\/+$/, '');
  const ready = !!form.url?.trim() && (form.kind === 'opnsense' ? (!!form.key || !!(same && api?.has_key)) && (!!form.secret || !!(same && api?.has_secret))
    : form.kind === 'pfsense' ? !!form.username?.trim() && (!!form.secret || !!(same && api?.has_secret))
      : !!form.key || !!(same && api?.has_key));
  const label = 'text-xs text-gray-600 dark:text-slate-300';

  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold text-ink flex items-center gap-1.5"><KeyRound className="w-4 h-4" />Firewall API{siteName ? ` (${siteName})` : ''}</h2>
          <p className="text-xs text-ink-3 mt-0.5 max-w-3xl">
            Read this firewall’s ARP table and DHCP leases over its own API too: OPNsense or pfSense. They fill in the address of
            clients on every network it routes, and the host names its leases have, read only, with each SNMP read.{' '}
            <a href={docsUrl('gateways/#firewall-api-opnsense-and-pfsense')} target="_blank" rel="noreferrer" className="underline">How</a>
          </p>
        </div>
        {!open && (
          <div className="flex gap-2">
            <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={start}>
              <Pencil className="w-3.5 h-3.5" />{api ? 'Edit' : 'Set up'}
            </button>
            {api && <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => void remove()}><Trash2 className="w-3.5 h-3.5" />Remove</button>}
          </div>
        )}
      </div>
      {api && !open && (
        <p className="text-sm text-ink-2">
          {KINDS.find((k) => k.kind === api.kind)?.label} at <span className="font-mono">{api.url}</span>
          {api.last_error ? <span className="block text-red-600 dark:text-red-400 text-xs mt-0.5">Last read failed: {api.last_error}</span>
            : api.last_read_at ? <span className="block text-xs text-ink-3 mt-0.5">Read {formatDistanceToNow(new Date(api.last_read_at), { addSuffix: true })}: {api.last_found ?? 0} clients, {api.last_filled ?? 0} address{api.last_filled === 1 ? '' : 'es'} filled in.</span>
              : <span className="block text-xs text-ink-3 mt-0.5">Not read yet.</span>}
        </p>
      )}
      {open && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4 text-sm text-ink-2" role="radiogroup" aria-label="Firewall">
            {KINDS.map((k) => (
              <label key={k.kind} className="flex items-center gap-2">
                <input type="radio" name={`fw-kind-${source.id}`} checked={form.kind === k.kind} onChange={() => set({ kind: k.kind })} />{k.label}
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-3">{kind.hint}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className={label}>Address
              <input className="input mt-0.5 font-mono" value={form.url ?? ''} onChange={(e) => set({ url: e.target.value })} placeholder={kind.url} />
            </label>
            {form.kind === 'pfsense' && (
              <label className={label}>Username
                <input className="input mt-0.5" value={form.username ?? ''} autoComplete="off" onChange={(e) => set({ username: e.target.value })} />
              </label>
            )}
            {form.kind !== 'pfsense' && (
              <label className={label}>API key
                <input className="input mt-0.5 font-mono" type="password" autoComplete="new-password" value={form.key ?? ''}
                  onChange={(e) => set({ key: e.target.value })} placeholder={same && api?.has_key ? 'Set (leave blank to keep)' : ''} />
              </label>
            )}
            {form.kind !== 'pfrest' && (
              <label className={label}>{form.kind === 'pfsense' ? 'Password' : 'API secret'}
                <input className="input mt-0.5 font-mono" type="password" autoComplete="new-password" value={form.secret ?? ''}
                  onChange={(e) => set({ secret: e.target.value })} placeholder={same && api?.has_secret ? 'Set (leave blank to keep)' : ''} />
              </label>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" checked={form.tls_verify !== false} onChange={(e) => set({ tls_verify: e.target.checked })} />
            Check the firewall’s certificate (turn off for its own self-signed one)
          </label>
          {test && <p className="text-xs text-green-700 dark:text-green-400">{test}</p>}
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={() => setOpen(false)}><X className="w-3.5 h-3.5" /> Cancel</button>
            <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!ready || !!busy} onClick={() => void doTest()}>
              <FlaskConical className={busy === 'test' ? 'w-3.5 h-3.5 animate-pulse' : 'w-3.5 h-3.5'} /> {busy === 'test' ? 'Reading…' : 'Test'}
            </button>
            <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={!ready || !!busy} onClick={() => void save()}>
              <Check className="w-3.5 h-3.5" /> {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
      {!open && error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
