import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Network, Plus, RefreshCw, Search, X } from 'lucide-react';
import { ipamApi, sitesApi, type IpamSubnet } from '../services/api';
import { useCanWrite } from '../hooks/useCanWrite';
import SortHeaderCell from '../components/common/SortHeaderCell';
import { useRememberedSort } from '../hooks/useRememberedSort';
import { SUBNET_COLUMNS, sortSubnets } from '../utils/ipamSort';

function errText(e: unknown): string {
  return (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'That didn’t work';
}

export const SOURCE_LABEL: Record<string, string> = { router: 'Router', snmp: 'SNMP', manual: 'Added by hand' };

/** Used, DHCP pool and free, as one bar. */
export function UsageBar({ s }: { s: Pick<IpamSubnet, 'counts' | 'family'> }) {
  const { usable, used, pool } = s.counts;
  // An IPv6 subnet is too big to count free addresses: say how many are in use.
  if (s.family === 6) return <div className="text-xs text-gray-600 dark:text-slate-300">{used} address{used === 1 ? '' : 'es'} in use</div>;
  if (!usable) return null;
  const pct = (n: number) => `${Math.min(100, (n / usable) * 100)}%`;
  const usedPct = Math.round((used / usable) * 100);
  return (
    <div className="min-w-[9rem]" title={`${used} used, ${pool} in DHCP pools, ${s.counts.free} free of ${usable}`}>
      <div className="flex h-2 rounded-full overflow-hidden bg-gray-100 dark:bg-slate-700">
        <span className="bg-blue-500" style={{ width: pct(used) }} />
        <span className="bg-amber-400/70" style={{ width: pct(pool) }} />
      </div>
      <div className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">{usedPct}% used · {s.counts.free} free</div>
    </div>
  );
}

export interface SubnetForm { id: number | null; site_id: number | null; cidr: string; name: string; vlan_id: string; gateway: string; notes: string; hidden: boolean; fixedCidr: boolean }

/** Add a subnet, or name, describe or hide a discovered one. */
export function SubnetModal({ form, setForm, onClose, onSaved }: {
  form: SubnetForm; setForm: (f: SubnetForm) => void; onClose: () => void; onSaved: () => void;
}) {
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data) });
  const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name.trim() || null, vlan_id: form.vlan_id ? Number(form.vlan_id) : null,
        gateway: form.gateway.trim() || null, notes: form.notes.trim() || null, hidden: form.hidden,
      };
      return form.id ? ipamApi.updateSubnet(form.id, body) : ipamApi.saveSubnet({ site_id: form.site_id, cidr: form.cidr.trim(), ...body });
    },
    onSuccess: () => { onSaved(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const set = (k: keyof SubnetForm, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Subnet">
      <form className="card w-full max-w-md mx-4" onSubmit={(e) => { e.preventDefault(); setErr(''); save.mutate(); }}>
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="font-semibold text-gray-900 dark:text-white">{form.fixedCidr ? `Subnet ${form.cidr}` : 'Add Subnet'}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-3">
          {!form.fixedCidr && (
            <>
              <div><label className="label" htmlFor="ipam-site">Site</label>
                <select id="ipam-site" className="input" value={form.site_id ?? ''} onChange={(e) => set('site_id', e.target.value ? Number(e.target.value) : null)}>
                  <option value="">No site</option>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select></div>
              <div><label className="label" htmlFor="ipam-cidr">Subnet</label>
                <input id="ipam-cidr" className="input font-mono" placeholder="192.168.10.0/24 or 2001:db8:10::/64" value={form.cidr} onChange={(e) => set('cidr', e.target.value)} required /></div>
            </>
          )}
          <div><label className="label" htmlFor="ipam-name">Name</label>
            <input id="ipam-name" className="input" placeholder="Office LAN" maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="ipam-vlan">VLAN</label>
              <input id="ipam-vlan" className="input font-mono" inputMode="numeric" placeholder="10" value={form.vlan_id} onChange={(e) => set('vlan_id', e.target.value.replace(/\D/g, ''))} /></div>
            <div><label className="label" htmlFor="ipam-gw">Gateway</label>
              <input id="ipam-gw" className="input font-mono" placeholder="192.168.10.1" value={form.gateway} onChange={(e) => set('gateway', e.target.value)} /></div>
          </div>
          <div><label className="label" htmlFor="ipam-notes">Notes</label>
            <textarea id="ipam-notes" className="input" rows={2} maxLength={1000} value={form.notes} onChange={(e) => set('notes', e.target.value)} /></div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
            <input type="checkbox" checked={form.hidden} onChange={(e) => set('hidden', e.target.checked)} /> Hide from the list
          </label>
          {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-gray-200 dark:border-slate-700">
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button type="submit" disabled={save.isPending} className="btn-primary">Save</button>
        </div>
      </form>
    </div>
  );
}

export const subnetHref = (s: { site_id: number | null; cidr: string }) =>
  `/ipam/subnet?cidr=${encodeURIComponent(s.cidr)}${s.site_id != null ? `&site=${s.site_id}` : ''}`;

export const blankForm = (over: Partial<SubnetForm> = {}): SubnetForm => ({
  id: null, site_id: null, cidr: '', name: '', vlan_id: '', gateway: '', notes: '', hidden: false, fixedCidr: false, ...over,
});

/**
 * IPAM: every subnet the manager can see, from managed routers, SNMP gateways
 * (any brand) and subnets added by hand, with what's used and free.
 */
export default function IpamPage() {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const { data, isLoading, refetch, isFetching } = useQuery({ queryKey: ['ipam'], queryFn: () => ipamApi.subnets().then((r) => r.data), refetchInterval: 60_000 });
  const [q, setQ] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [form, setForm] = useState<SubnetForm | null>(null);
  const { sort, sortBy } = useRememberedSort('ipam', SUBNET_COLUMNS);
  const subnets = useMemo(() => {
    const t = q.trim().toLowerCase();
    const found = (data?.subnets ?? []).filter((s) => (showHidden || !s.hidden) && (!t
      || [s.cidr, s.name, s.site_name, s.gateway, s.vlan_id != null ? `vlan ${s.vlan_id}` : '', ...s.sources.map((x) => x.via)].some((v) => (v ?? '').toLowerCase().includes(t))));
    return sort ? sortSubnets(found, sort) : found;
  }, [data, q, showHidden, sort]);
  const hiddenCount = (data?.subnets ?? []).filter((s) => s.hidden).length;
  const multiSite = new Set((data?.subnets ?? []).map((s) => s.site_id)).size > 1;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Network className="w-5 h-5" /> IPAM</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            Every subnet MikroMan can see: from managed routers&apos; addresses, from SNMP gateways such as a third-party
            firewall, and ones added by hand. Open one for its addresses, free space and reservations.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-1.5 text-sm"><RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} /> Refresh</button>
          {canWrite && <button onClick={() => setForm(blankForm())} className="btn-primary flex items-center gap-1.5 text-sm"><Plus className="w-4 h-4" /> Add Subnet</button>}
        </div>
      </div>

      {!!data?.problems.length && (
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white flex items-center gap-2 mb-2"><AlertTriangle className="w-4 h-4 text-amber-500" /> Problems ({data.problems.length})</h2>
          <ul className="space-y-1 text-sm text-gray-700 dark:text-slate-300">
            {data.problems.map((p, i) => (
              <li key={i}>{p.cidr ? <Link className="text-blue-600 hover:underline font-mono mr-1" to={subnetHref({ site_id: p.site_id ?? null, cidr: p.cidr })}>{p.cidr}</Link> : null}{p.text}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex items-center gap-3 flex-wrap p-3 border-b border-gray-200 dark:border-slate-700">
          <div className="relative flex-1 min-w-[14rem]">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-gray-400" />
            <input className="input pl-8" placeholder="Find a subnet, name, site, gateway or VLAN" aria-label="Find a subnet" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {hiddenCount > 0 && (
            <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-slate-300">
              <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show hidden ({hiddenCount})
            </label>
          )}
        </div>
        {isLoading ? <div className="p-8 text-center text-gray-400">Loading…</div>
          : subnets.length === 0 ? <div className="p-8 text-center text-gray-400">No subnets yet. They appear as routers are polled, or add one.</div>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50 text-left">
                    <SortHeaderCell label="Subnet" column="subnet" sort={sort} onSort={sortBy} />
                    {multiSite && <SortHeaderCell label="Site" column="site" sort={sort} onSort={sortBy} />}
                    <SortHeaderCell label="VLAN" column="vlan" sort={sort} onSort={sortBy} />
                    <SortHeaderCell label="Gateway" column="gateway" sort={sort} onSort={sortBy} />
                    <SortHeaderCell label="Found by" column="found" sort={sort} onSort={sortBy} />
                    <SortHeaderCell label="DHCP" column="dhcp" sort={sort} onSort={sortBy} />
                    <SortHeaderCell label="Usage" column="usage" sort={sort} onSort={sortBy} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                  {subnets.map((s) => (
                    <tr key={s.key} className={s.hidden ? 'opacity-50' : ''}>
                      <td className="px-4 py-2">
                        <Link to={subnetHref(s)} className="font-mono text-blue-600 dark:text-blue-400 hover:underline">{s.cidr}</Link>
                        {s.name && <div className="text-xs text-gray-500 dark:text-slate-400">{s.name}</div>}
                        {s.public && <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-300" title="A public network, usually a router's internet uplink">Internet</span>}
                      </td>
                      {multiSite && <td className="px-4 py-2 text-gray-600 dark:text-slate-300">{s.site_name ?? '—'}</td>}
                      <td className="px-4 py-2 font-mono">{s.vlan_id ?? '—'}</td>
                      <td className="px-4 py-2 font-mono">{s.gateway ?? '—'}</td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1">
                          {[...new Set(s.sources.map((x) => x.source))].map((src) => (
                            <span key={src} className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                              title={s.sources.filter((x) => x.source === src).map((x) => [x.via, x.iface].filter(Boolean).join(' · ')).filter(Boolean).join('\n')}>
                              {SOURCE_LABEL[src]}{src !== 'manual' && s.sources.filter((x) => x.source === src).length > 1 ? ` ×${s.sources.filter((x) => x.source === src).length}` : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-xs text-gray-600 dark:text-slate-300">
                        {s.pools.length ? s.pools.map((p) => `${p.name}${p.size ? ` ${p.used ?? 0}/${p.size}` : ''}`).join(', ') : '—'}
                      </td>
                      <td className="px-4 py-2"><UsageBar s={s} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>

      {!!data?.unassigned.length && (
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Addresses Outside Any Subnet</h2>
          <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
            Clients whose address isn&apos;t in a known subnet, grouped by /24. Add one as a subnet, or add the router that owns it
            as an SNMP device with the Gateway role (Devices → Add device → SNMP device).
          </p>
          <ul className="divide-y divide-gray-100 dark:divide-slate-700">
            {data.unassigned.map((g) => (
              <li key={`${g.siteId}-${g.cidr}`} className="flex items-center gap-3 py-1.5 text-sm">
                <span className="font-mono w-40">{g.cidr}</span>
                {multiSite && <span className="text-gray-500 dark:text-slate-400 w-32">{g.site_name ?? 'No site'}</span>}
                <span className="text-gray-500 dark:text-slate-400 flex-1">{g.count} address{g.count === 1 ? '' : 'es'}</span>
                {canWrite && <button className="btn-secondary text-xs py-1" onClick={() => setForm(blankForm({ site_id: g.siteId, cidr: g.cidr }))}>Add as Subnet</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {form && <SubnetModal form={form} setForm={setForm} onClose={() => setForm(null)} onSaved={() => qc.invalidateQueries({ queryKey: ['ipam'] })} />}
    </div>
  );
}
