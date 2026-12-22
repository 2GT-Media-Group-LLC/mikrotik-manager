import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Check, Copy, Pencil, Plus, Trash2, X } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { ipamApi, networkServicesApi, type IpamAddress, type IpamReservation } from '../services/api';
import { useCanWrite } from '../hooks/useCanWrite';
import { dhcpServerFor } from '../utils/dhcpServerFor';
import { SOURCE_LABEL, SubnetModal, UsageBar, blankForm, type SubnetForm } from './IpamPage';
import SortHeaderCell from '../components/common/SortHeaderCell';
import { useRememberedSort } from '../hooks/useRememberedSort';
import { ADDRESS_COLUMNS, sortAddresses } from '../utils/ipamSort';

function errText(e: unknown): string {
  return (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'That didn’t work';
}

const KIND: Record<string, { label: string; cls: string }> = {
  gateway: { label: 'Gateway', cls: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' },
  device: { label: 'Managed device', cls: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  client: { label: 'Client', cls: 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
  reserved: { label: 'Reserved', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
};

interface ResForm { id: number | null; address: string; mac: string; name: string; note: string; lease: boolean }

/** A reservation kept in MTM; where a managed router runs DHCP here, it can also make the static lease. */
function ReservationModal({ form, setForm, siteId, leaseRouter, onClose, onSaved }: {
  form: ResForm; setForm: (f: ResForm) => void; siteId: number | null;
  leaseRouter: { device_id: number; device_name: string } | null; onClose: () => void; onSaved: () => void;
}) {
  const [err, setErr] = useState('');
  // The router's DHCP servers and leases, to put the static lease on the
  // server whose pool covers the address (#683). Without a server it went to
  // "all", which WinBox shows under the first server.
  const leaseDevice = !form.id && leaseRouter ? leaseRouter.device_id : null;
  const { data: dhcp } = useQuery({
    queryKey: ['ipam-dhcp', leaseDevice],
    queryFn: () => networkServicesApi.getDhcp(leaseDevice!).then((r) => r.data),
    enabled: leaseDevice != null, staleTime: 60_000,
  });
  const { data: leases = [] } = useQuery({
    queryKey: ['ipam-leases', leaseDevice],
    queryFn: () => networkServicesApi.getLeases(leaseDevice!, 'ipv4').then((r) => r.data),
    enabled: leaseDevice != null, staleTime: 30_000,
  });
  const servers = (dhcp?.ipv4 ?? []) as Record<string, string>[];
  const address = form.address.trim();
  const suggested = dhcpServerFor(address, servers, (dhcp?.pools_v4 ?? []) as Record<string, string>[]);
  const [serverPick, setServerPick] = useState('');
  const server = serverPick || suggested || '';
  // A dynamic lease the client already has here: made static, it keeps its
  // server, as Make Static does in WinBox.
  const mac = form.mac.trim().toLowerCase();
  const dynamic = (leases as Record<string, string>[]).find((l) => l.address === address && l.dynamic === 'true'
    && (!mac || String(l['mac-address'] ?? '').toLowerCase() === mac));
  const needsServer = !form.id && form.lease && !dynamic && servers.length > 1 && !server;
  const save = useMutation({
    mutationFn: async () => {
      const body = { mac: form.mac.trim() || null, name: form.name.trim() || null, note: form.note.trim() || null };
      if (form.id) await ipamApi.updateReservation(form.id, body);
      else await ipamApi.addReservation({ site_id: siteId, address, ...body });
      if (!form.id && form.lease && leaseRouter && dynamic) {
        await networkServicesApi.makeLeaseStatic(leaseRouter.device_id, dynamic['.id'], 'ipv4');
      } else if (!form.id && form.lease && leaseRouter && body.mac) {
        await networkServicesApi.addStaticLease(leaseRouter.device_id, {
          protocol: 'ipv4', address, 'mac-address': body.mac, ...(server ? { server } : {}), ...(body.name ? { comment: body.name } : {}),
        } as Parameters<typeof networkServicesApi.addStaticLease>[1]);
      }
    },
    onSuccess: () => { onSaved(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const set = (k: keyof ResForm, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Reservation">
      <form className="card w-full max-w-md mx-4" onSubmit={(e) => { e.preventDefault(); setErr(''); save.mutate(); }}>
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="font-semibold text-gray-900 dark:text-white">{form.id ? `Reservation for ${form.address}` : 'Reserve an Address'}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-3">
          <div><label className="label" htmlFor="res-ip">Address</label>
            <input id="res-ip" className="input font-mono" value={form.address} disabled={!!form.id} onChange={(e) => set('address', e.target.value)} required /></div>
          <div><label className="label" htmlFor="res-mac">MAC address</label>
            <input id="res-mac" className="input font-mono" placeholder="aa:bb:cc:dd:ee:ff" value={form.mac} onChange={(e) => set('mac', e.target.value)} /></div>
          <div><label className="label" htmlFor="res-name">Name</label>
            <input id="res-name" className="input" placeholder="Reception printer" maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} /></div>
          <div><label className="label" htmlFor="res-note">Note</label>
            <textarea id="res-note" className="input" rows={2} maxLength={1000} value={form.note} onChange={(e) => set('note', e.target.value)} /></div>
          {!form.id && leaseRouter && (
            <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-slate-300">
              <input type="checkbox" className="mt-0.5" checked={form.lease} onChange={(e) => set('lease', e.target.checked)} />
              <span>Also make it a static DHCP lease on {leaseRouter.device_name}<span className="block text-xs text-gray-500 dark:text-slate-400">Needs a MAC address. Without it, the reservation is kept in MikroMan only.</span></span>
            </label>
          )}
          {!form.id && leaseRouter && form.lease && (dynamic ? (
            <p className="text-xs text-gray-500 dark:text-slate-400">
              {address} has a dynamic lease on server {dynamic.server || '(unknown)'}. It&apos;s made static there, keeping its server.
            </p>
          ) : servers.length > 0 && (
            <div><label className="label" htmlFor="res-server">DHCP server</label>
              <select id="res-server" className="input" value={server} onChange={(e) => setServerPick(e.target.value)}>
                {!server && <option value="">Choose a server</option>}
                {servers.map((sv) => (
                  <option key={sv.name} value={sv.name}>
                    {sv.name}{sv.interface ? ` (${sv.interface}` : ''}{sv['address-pool'] ? `, pool ${sv['address-pool']})` : sv.interface ? ')' : ''}{sv.disabled === 'true' ? ' (disabled)' : ''}
                  </option>
                ))}
              </select>
              {suggested && server === suggested && <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">Its pool covers {address}.</p>}
              {needsServer && <p className="text-xs text-red-600 dark:text-red-400 mt-1">No server&apos;s pool covers {address}: choose the one it belongs to.</p>}
            </div>
          ))}
          {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-gray-200 dark:border-slate-700">
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button type="submit" disabled={save.isPending || needsServer} className="btn-primary">Save</button>
        </div>
      </form>
    </div>
  );
}

/** What MTM's copy of a reservation says against the router, if anything. */
function differs(r: IpamReservation): string | null {
  if (r.source !== 'dhcp') return null;
  if (r.on_router === false) return `Gone from ${r.device_name ?? 'the router'}`;
  if (r.router_mac && r.mac && r.router_mac !== r.mac) return `${r.device_name ?? 'The router'} now has ${r.router_mac}`;
  return null;
}

type Filter = 'all' | 'used' | 'reserved' | 'problems';

/** One subnet: its addresses, free space and reservations. */
export default function IpamSubnetPage() {
  const [params] = useSearchParams();
  const cidr = params.get('cidr') ?? '';
  const siteId = params.get('site') ? Number(params.get('site')) : null;
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const { data, isLoading, error } = useQuery({
    queryKey: ['ipam-subnet', siteId, cidr], queryFn: () => ipamApi.subnet(siteId, cidr).then((r) => r.data), refetchInterval: 60_000,
  });
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [res, setRes] = useState<ResForm | null>(null);
  const [subnetForm, setSubnetForm] = useState<SubnetForm | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ipam-subnet'] }); void qc.invalidateQueries({ queryKey: ['ipam'] }); };
  const accept = useMutation({ mutationFn: (id: number) => ipamApi.updateReservation(id, { accept_router: true }), onSuccess: refresh });
  const drop = useMutation({ mutationFn: (id: number) => ipamApi.deleteReservation(id), onSuccess: refresh });

  const conflictIps = useMemo(() => new Set((data?.problems ?? []).map((p) => p.split(' ')[0])), [data]);
  const { sort, sortBy } = useRememberedSort('ipam-addresses', ADDRESS_COLUMNS);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    const found = (data?.addresses ?? []).filter((a) => {
      if (filter === 'used' && !a.kind.some((k) => k !== 'reserved')) return false;
      if (filter === 'reserved' && !a.reservation) return false;
      if (filter === 'problems' && !(conflictIps.has(a.ip) || (a.reservation && differs(a.reservation)))) return false;
      return !t || [a.ip, a.name, a.device_name, ...a.macs, a.reservation?.mac, a.reservation?.note].some((v) => (v ?? '').toLowerCase().includes(t));
    });
    return sort ? sortAddresses(found, sort) : found;
  }, [data, filter, q, conflictIps, sort]);

  if (isLoading) return <div className="p-8 text-center text-gray-400">Loading…</div>;
  if (error || !data) return <div className="card p-8 text-center text-gray-500">{errText(error)} · <Link to="/ipam" className="text-blue-600 hover:underline">Back to IPAM</Link></div>;
  const s = data.subnet;
  const v6 = s.family === 6;
  const leaseRouter = s.pools[0] ? { device_id: s.pools[0].device_id, device_name: s.pools[0].device_name } : null;
  const reserve = (a: Partial<IpamAddress> & { ip: string }) => setRes({ id: null, address: a.ip, mac: a.macs?.[0] ?? '', name: a.name ?? '', note: '', lease: !!leaseRouter });
  const editRes = (r: IpamReservation) => setRes({ id: r.id, address: r.address, mac: r.mac ?? '', name: r.name ?? '', note: r.note ?? '', lease: false });

  return (
    <div className="space-y-4">
      <Link to="/ipam" className="text-sm text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-white flex items-center gap-1"><ArrowLeft className="w-4 h-4" /> IPAM</Link>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white font-mono">{s.cidr}{s.name && <span className="font-sans font-semibold text-gray-500 dark:text-slate-400 ml-2">{s.name}</span>}</h1>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600 dark:text-slate-300 mt-1">
            {s.site_name && <span>Site {s.site_name}</span>}
            <span>VLAN {s.vlan_id ?? '—'}</span>
            <span>Gateway <span className="font-mono">{s.gateway ?? '—'}</span></span>
            <span>Hosts <span className="font-mono">{data.first}–{data.last}</span></span>
            <span>Found by {s.sources.map((x) => `${SOURCE_LABEL[x.source]}${x.via ? ` (${x.via})` : ''}`).join(', ') || '—'}</span>
          </div>
          {s.notes && <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 whitespace-pre-line">{s.notes}</p>}
        </div>
        {canWrite && (
          <button className="btn-secondary flex items-center gap-1.5 text-sm" onClick={() => setSubnetForm(blankForm({
            id: s.stored_id, site_id: s.site_id, cidr: s.cidr, name: s.name ?? '', vlan_id: s.vlan_id != null ? String(s.vlan_id) : '',
            gateway: s.gateway ?? '', notes: s.notes ?? '', hidden: s.hidden, fixedCidr: true,
          }))}><Pencil className="w-4 h-4" /> Edit Subnet</button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="card p-4 space-y-2">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Usage</h2>
          <UsageBar s={s} />
          {v6 ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-gray-500 dark:text-slate-400">Clients</dt><dd>{s.counts.clients}</dd>
              <dt className="text-gray-500 dark:text-slate-400">Devices</dt><dd>{s.counts.devices}</dd>
              <dt className="text-gray-500 dark:text-slate-400">Reserved</dt><dd>{s.counts.reservations}</dd>
            </dl>
          ) : (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-gray-500 dark:text-slate-400">Usable</dt><dd>{data.free.usable}</dd>
              <dt className="text-gray-500 dark:text-slate-400">In use</dt><dd>{data.free.used}</dd>
              <dt className="text-gray-500 dark:text-slate-400">DHCP pools</dt><dd>{s.counts.pool}</dd>
              <dt className="text-gray-500 dark:text-slate-400">Free</dt><dd>{data.free.free}</dd>
            </dl>
          )}
        </div>
        <div className="card p-4 space-y-2">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Free Addresses</h2>
          {data.free.nextFree ? (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm text-gray-500 dark:text-slate-400">Next free</span>
              <span className="font-mono text-sm">{data.free.nextFree}</span>
              <button className="btn-secondary text-xs py-1 flex items-center gap-1" onClick={() => { void navigator.clipboard?.writeText(data.free.nextFree!); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} Copy
              </button>
              {canWrite && <button className="btn-secondary text-xs py-1" onClick={() => reserve({ ip: data.free.nextFree! })}>Reserve It</button>}
            </div>
          ) : <p className="text-sm text-gray-500 dark:text-slate-400">{v6 ? 'No free address in the first 65,536.' : 'No free address outside the DHCP pools.'}</p>}
          {v6 && <p className="text-xs text-gray-500 dark:text-slate-400">The first address from ::1 up that nothing here uses, for a fixed address.</p>}
          <ul className="text-xs font-mono text-gray-600 dark:text-slate-300 space-y-0.5 max-h-32 overflow-y-auto">
            {data.free.freeRanges.map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
        <div className="card p-4 space-y-2">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">DHCP</h2>
          {s.pools.length ? s.pools.map((p) => (
            <div key={`${p.device_id}-${p.name}`} className="text-sm">
              <div>{p.name} on {p.device_name}</div>
              <div className="text-xs font-mono text-gray-500 dark:text-slate-400">{p.ranges}{p.size ? ` · ${p.used ?? 0}/${p.size} leased` : ''}</div>
            </div>
          )) : <p className="text-sm text-gray-500 dark:text-slate-400">{v6
            ? 'IPv6 clients usually set their own addresses (SLAAC). Those listed are the ones routers and SNMP gateways see as neighbours.'
            : 'No DHCP pool on a managed router covers this subnet.'}</p>}
        </div>
      </div>

      {data.problems.length > 0 && (
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white flex items-center gap-2 mb-2"><AlertTriangle className="w-4 h-4 text-amber-500" /> Problems</h2>
          <ul className="text-sm space-y-1 text-gray-700 dark:text-slate-300">{data.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex items-center gap-3 flex-wrap p-3 border-b border-gray-200 dark:border-slate-700">
          <div className="inline-flex bg-gray-100 dark:bg-slate-800 p-1 rounded-lg" role="radiogroup" aria-label="Show">
            {(['all', 'used', 'reserved', 'problems'] as Filter[]).map((f) => (
              <button key={f} role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}
                className={`px-3 py-1 text-xs font-medium rounded-md ${filter === f ? 'bg-white dark:bg-slate-700 shadow-sm text-gray-900 dark:text-white' : 'text-gray-500 dark:text-slate-400'}`}>
                {f === 'all' ? 'All' : f === 'used' ? 'In use' : f === 'reserved' ? 'Reserved' : 'Problems'}
              </button>
            ))}
          </div>
          <input className="input flex-1 min-w-[12rem]" placeholder="Find an address, name or MAC" aria-label="Find an address" value={q} onChange={(e) => setQ(e.target.value)} />
          {canWrite && <button className="btn-primary text-sm flex items-center gap-1.5" onClick={() => reserve({ ip: data.free.nextFree ?? '' })}><Plus className="w-4 h-4" /> Reserve</button>}
        </div>
        {rows.length === 0 ? <div className="p-8 text-center text-gray-400">Nothing to show.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50 text-left">
                  <SortHeaderCell label="Address" column="address" sort={sort} onSort={sortBy} />
                  <SortHeaderCell label="What" column="what" sort={sort} onSort={sortBy} />
                  <SortHeaderCell label="Name" column="name" sort={sort} onSort={sortBy} />
                  <SortHeaderCell label="MAC" column="mac" sort={sort} onSort={sortBy} />
                  <SortHeaderCell label="Seen" column="seen" sort={sort} onSort={sortBy} />
                  <SortHeaderCell label="Reservation" column="reservation" sort={sort} onSort={sortBy} />
                  {canWrite && <th className="table-header px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {rows.map((a) => {
                  const r = a.reservation; const diff = r ? differs(r) : null;
                  return (
                    <tr key={a.ip} className={conflictIps.has(a.ip) ? 'bg-red-50/60 dark:bg-red-900/10' : ''}>
                      <td className="px-4 py-2 font-mono">{a.ip}{a.in_pool && <span className="ml-1 text-[10px] text-gray-400" title="Inside a DHCP pool">pool</span>}</td>
                      <td className="px-4 py-2"><div className="flex flex-wrap gap-1">{a.kind.map((k) => <span key={k} className={`text-[11px] px-1.5 py-0.5 rounded ${KIND[k].cls}`}>{KIND[k].label}</span>)}</div></td>
                      <td className="px-4 py-2">{a.name ?? '—'}{a.device_name && a.kind.includes('client') && <div className="text-xs text-gray-500 dark:text-slate-400">via {a.device_name}</div>}</td>
                      <td className="px-4 py-2 font-mono text-xs">{[...new Set([...a.macs, ...(r?.mac ? [r.mac] : [])])].join(', ') || '—'}</td>
                      <td className="px-4 py-2 text-xs text-gray-500 dark:text-slate-400">{a.last_seen ? formatDistanceToNow(new Date(a.last_seen), { addSuffix: true }) : '—'}</td>
                      <td className="px-4 py-2 text-xs">
                        {r ? (
                          <div>
                            <span>{r.source === 'dhcp' ? `Static lease on ${r.device_name ?? 'a router'}${r.dhcp_server ? ` (${r.dhcp_server})` : ''}` : 'In MikroMan'}</span>
                            {r.note && <div className="text-gray-500 dark:text-slate-400">{r.note}</div>}
                            {diff && <div className="text-amber-600 dark:text-amber-400 flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> {diff}</div>}
                          </div>
                        ) : '—'}
                      </td>
                      {canWrite && (
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-1 justify-end">
                            {r && diff && r.on_router !== false && <button className="btn-secondary text-xs py-0.5" onClick={() => accept.mutate(r.id)} title="Take the router's MAC and name into MikroMan's copy">Accept</button>}
                            {r && <button className="p-1 text-gray-400 hover:text-blue-500" aria-label={`Edit reservation for ${a.ip}`} onClick={() => editRes(r)}><Pencil className="w-3.5 h-3.5" /></button>}
                            {r && <button className="p-1 text-gray-400 hover:text-red-500" aria-label={`Delete reservation for ${a.ip}`}
                              onClick={() => { if (confirm(r.source === 'dhcp' && r.on_router ? `Remove MikroMan's copy of ${a.ip}? The static lease stays on ${r.device_name ?? 'the router'} and comes back at the next poll.` : `Remove the reservation for ${a.ip}?`)) drop.mutate(r.id); }}><Trash2 className="w-3.5 h-3.5" /></button>}
                            {!r && !a.kind.includes('gateway') && <button className="btn-secondary text-xs py-0.5" onClick={() => reserve(a)}>Reserve</button>}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {res && <ReservationModal form={res} setForm={setRes} siteId={siteId} leaseRouter={leaseRouter} onClose={() => setRes(null)} onSaved={refresh} />}
      {subnetForm && <SubnetModal form={subnetForm} setForm={setSubnetForm} onClose={() => setSubnetForm(null)} onSaved={refresh} />}
    </div>
  );
}
