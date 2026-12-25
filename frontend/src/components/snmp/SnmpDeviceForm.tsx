import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Check, X, FlaskConical } from 'lucide-react';
import { clientIpSourcesApi, sitesApi, type ClientIpSource, type ClientIpSourceInput, type SnmpRole } from '../../services/api';
import { useSiteStore, type Site } from '../../store/siteStore';
import { useAdminIn } from '../../hooks/useCanWrite';
import { apiErrorMessage } from '../../utils/apiError';
import { SNMP_ROLES } from '../../utils/snmpDevices';

const EMPTY: ClientIpSourceInput = { site_id: 0, address: '', port: 161, version: 'v2c', name: '', role: 'gateway' };

/** The sites the account can add SNMP devices to: where it's an admin. */
export function useSnmpSites(): Site[] {
  const adminIn = useAdminIn();
  const { data = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 60_000 });
  return data.filter((s) => adminIn(s.id));
}

/** A gateway's or switch's ARP table is read; for another role, what answered. */
export function testMessage(r: { found?: number; would_fill?: number; identity?: { name: string | null; description: string | null } }): string {
  if (r.identity) {
    const what = [r.identity.name, r.identity.description].filter(Boolean).join(': ');
    return what ? `It answered: ${what}` : 'It answered over SNMP.';
  }
  const found = r.found ?? 0;
  const fill = r.would_fill ?? 0;
  return `Read ${found} ARP entr${found === 1 ? 'y' : 'ies'}; would fill the address of ${fill} client${fill === 1 ? '' : 's'}.`;
}

/**
 * Add or change an SNMP device (#607): its role, site, address and SNMP
 * login. Secrets are write-only: once saved they show as "set" and a blank
 * field keeps them.
 */
export default function SnmpDeviceForm({ sites, stored, initial, onDone, onCancel }: {
  /** The sites the account can add to. */
  sites: Site[];
  /** The source being changed; none to add one. */
  stored?: ClientIpSource | null;
  /** A new one's name, address and role to start from: a discovered neighbour's (#607). */
  initial?: Partial<Pick<ClientIpSourceInput, 'name' | 'address' | 'role'>>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const current = useSiteStore((x) => x.currentSiteId);
  const [form, setForm] = useState<ClientIpSourceInput>(() => stored ? {
    site_id: stored.site_id, name: stored.name ?? '', role: stored.role ?? 'gateway', address: stored.address, port: stored.port,
    version: stored.version, enabled: stored.enabled,
    v3_user: stored.v3_user ?? '', v3_auth_protocol: stored.v3_auth_protocol ?? 'sha', v3_priv_protocol: stored.v3_priv_protocol ?? 'aes',
  } : { ...EMPTY, ...initial, site_id: sites.length === 1 ? sites[0].id : sites.some((x) => x.id === current) ? current! : 0 });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [test, setTest] = useState<string | null>(null);
  const editingId = stored?.id ?? null;
  const { data: suggestions = [] } = useQuery({
    queryKey: ['client-ip-sources-suggest', form.site_id],
    queryFn: () => clientIpSourcesApi.suggest(form.site_id).then((r) => r.data),
    enabled: form.site_id > 0 && editingId == null && form.role === 'gateway',
  });
  const set = (patch: Partial<ClientIpSourceInput>) => { setForm((f) => ({ ...f, ...patch })); setTest(null); };

  /** Only typed secrets are sent: left blank, the stored one is kept. */
  const payload = (): ClientIpSourceInput => {
    const out: ClientIpSourceInput = { ...form, ...(editingId ? { id: editingId } : {}) };
    for (const k of ['community', 'v3_auth_key', 'v3_priv_key'] as const) if (!form[k]) delete out[k];
    return out;
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  const save = () => run('save', async () => {
    if (editingId) await clientIpSourcesApi.update(editingId, payload());
    else await clientIpSourcesApi.create(payload());
    for (const key of ['client-ip-sources', 'gateways', 'clients', 'topology']) qc.invalidateQueries({ queryKey: [key] });
    onDone();
  });
  const doTest = () => run('test', async () => {
    setTest(null);
    setTest(testMessage((await clientIpSourcesApi.test(payload())).data));
  });

  const v3 = form.version === 'v3';
  // Saved secrets belong to the address they were entered for.
  const moved = !!stored && form.address.trim() !== ''
    && (form.address.trim().toLowerCase() !== stored.address.toLowerCase() || (form.port ?? 161) !== stored.port);
  const again = (has: boolean | undefined, typed: string | null | undefined) => moved && !!has && !typed;
  const retype = v3
    ? again(stored?.has_auth_key, form.v3_auth_key) || again(stored?.has_priv_key, form.v3_priv_key)
    : again(stored?.has_community, form.community);
  const canSave = !retype && form.site_id > 0 && form.address.trim() !== ''
    && (v3 ? !!form.v3_user?.trim() : !!form.community || !!stored?.has_community);
  const role = SNMP_ROLES.find((r) => r.role === form.role) ?? SNMP_ROLES[0];
  const label = 'text-xs text-gray-600 dark:text-slate-300';

  return (
    <div className="space-y-3">
      <div>
        <span className={label}>Role</span>
        <div className="mt-0.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Role">
          {SNMP_ROLES.map((r) => (
            <label key={r.role}>
              <input type="radio" name="snmp-role" value={r.role} checked={form.role === r.role} onChange={() => set({ role: r.role as SnmpRole })} className="peer sr-only" />
              <span className={clsx('inline-flex cursor-pointer items-center rounded-md border px-2.5 py-1 text-sm peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-accent',
                form.role === r.role ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2 hover:bg-surface-3')}>
                {r.label}
              </span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-ink-3">{role.hint}</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className={label}>Site
          <select className="input mt-0.5" value={form.site_id} disabled={editingId != null} onChange={(e) => set({ site_id: Number(e.target.value) })}>
            <option value={0}>Pick a site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className={label}>Name (optional)
          <input className="input mt-0.5" value={form.name ?? ''} maxLength={100} onChange={(e) => set({ name: e.target.value })}
            placeholder={form.role === 'ap' ? 'AP01' : form.role === 'switch' ? 'Core switch' : form.role === 'other' ? 'UPS' : 'Firewall'} />
        </label>
        <label className={label}>Address
          <input className="input mt-0.5 font-mono" value={form.address} onChange={(e) => set({ address: e.target.value })} placeholder="192.168.0.1" />
          {suggestions.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {suggestions.map((s) => (
                <button key={s.address} type="button" className="px-1.5 py-0.5 rounded border border-gray-300 dark:border-slate-600 text-[11px]"
                  onClick={() => set({ address: s.address, name: form.name || s.name || '' })} title="A router its neighbours report that MikroMan doesn't manage">
                  {s.address}{s.name ? ` (${s.name})` : ''}
                </button>
              ))}
            </span>
          )}
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>Port
            <input className="input mt-0.5" type="number" min={1} max={65535} value={form.port ?? 161} onChange={(e) => set({ port: Number(e.target.value) })} />
          </label>
          <label className={label}>SNMP
            <select className="input mt-0.5" value={form.version} onChange={(e) => set({ version: e.target.value as 'v2c' | 'v3' })}>
              <option value="v2c">v2c</option>
              <option value="v3">v3</option>
            </select>
          </label>
        </div>
        {!v3 ? (
          <label className={label}>Community
            <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.community ?? ''}
              onChange={(e) => set({ community: e.target.value })} placeholder={stored?.has_community ? (moved ? 'Enter it again' : 'Set (leave blank to keep)') : ''} />
          </label>
        ) : (
          <>
            <label className={label}>User
              <input className="input mt-0.5" value={form.v3_user ?? ''} onChange={(e) => set({ v3_user: e.target.value })} autoComplete="off" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>Authentication
                <select className="input mt-0.5" value={form.v3_auth_protocol ?? 'sha'} onChange={(e) => set({ v3_auth_protocol: e.target.value })}>
                  <option value="sha">SHA</option><option value="sha256">SHA-256</option><option value="sha512">SHA-512</option><option value="md5">MD5</option>
                </select>
              </label>
              <label className={label}>Key
                <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.v3_auth_key ?? ''}
                  onChange={(e) => set({ v3_auth_key: e.target.value })} placeholder={stored?.has_auth_key ? (moved ? 'Enter it again' : 'Set') : 'None'} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>Privacy
                <select className="input mt-0.5" value={form.v3_priv_protocol ?? 'aes'} onChange={(e) => set({ v3_priv_protocol: e.target.value })}>
                  <option value="aes">AES-128</option><option value="aes256b">AES-256 (Blumenthal)</option><option value="aes256r">AES-256 (Reeder)</option><option value="des">DES</option>
                </select>
              </label>
              <label className={label}>Key
                <input className="input mt-0.5" type="password" autoComplete="new-password" value={form.v3_priv_key ?? ''}
                  onChange={(e) => set({ v3_priv_key: e.target.value })} placeholder={stored?.has_priv_key ? (moved ? 'Enter it again' : 'Set') : 'None'} />
              </label>
            </div>
          </>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
        <input type="checkbox" checked={form.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} /> Read it every five minutes
      </label>
      {retype && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          {v3 ? 'The address changed, so enter the SNMPv3 keys again.' : 'The address changed, so enter the community again.'}
        </p>
      )}
      {test && <p className="text-xs text-green-700 dark:text-green-400">{test}</p>}
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={onCancel}><X className="w-3.5 h-3.5" /> Cancel</button>
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!canSave || !!busy} onClick={() => void doTest()}>
          <FlaskConical className={busy === 'test' ? 'w-3.5 h-3.5 animate-pulse' : 'w-3.5 h-3.5'} /> {busy === 'test' ? 'Reading…' : 'Test'}
        </button>
        <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={!canSave || !!busy} onClick={() => void save()}>
          <Check className="w-3.5 h-3.5" /> {busy === 'save' ? 'Saving…' : editingId ? 'Save' : 'Add'}
        </button>
      </div>
    </div>
  );
}
