import { useState } from 'react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { LockoutVerdictDialog, lockoutVerdictOf, type LockoutVerdict } from '../ChangeGuardDialog';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, AlertCircle, RefreshCw, Pencil } from 'lucide-react';
import { devicesApi } from '../../services/api';
import clsx from 'clsx';
import { useCanWrite } from '../../hooks/useCanWrite';
import RoutingRulesSubTab from './RoutingRulesSubTab';
import VrfSubTab from './VrfSubTab';
import IsisSubTab from './IsisSubTab';
import WanFailoverSubTab from './WanFailoverSubTab';
import OspfAreas from './OspfAreas';
import RouteFilterEditor from './RouteFilterEditor';
import { vrfApi } from '../../services/api';
import { routeInputProblem, ipv6RouteInputProblem } from '../../utils/ipPrefix';
import SortableHeader from '../common/SortableHeader';
import { sortRoutes, useRouteSort, type RouteColumn, type RouteSort } from '../../utils/routeSort';

/** A route table's column header: click to sort by it, Shift-click to add it to the sort (#638). */
function RouteTh({ label, col, sort, flip }: { label: string; col: RouteColumn; sort: RouteSort[]; flip: (c: RouteColumn, add?: boolean) => void }) {
  const at = sort.findIndex((s) => s.key === col);
  return (
    <th className="table-header px-4 py-2.5 text-left">
      <SortableHeader label={label} active={at >= 0} dir={at >= 0 ? sort[at].dir : 'asc'}
        order={sort.length > 1 && at >= 0 ? at + 1 : undefined}
        title={`Sort by ${label}. Shift-click to sort by it as well.`}
        onClick={(e) => flip(col, e.shiftKey)} />
    </th>
  );
}

// ─── Extended devicesApi type (routing protocol methods added at runtime) ──────
const dApi = devicesApi as typeof devicesApi & {
  getOspf: (id: number) => Promise<{ data: Record<string, unknown> }>;
  getBgp: (id: number) => Promise<{ data: Record<string, unknown> }>;
  getRoutingTables: (id: number) => Promise<{ data: Record<string, string>[] }>;
  getRouteFilters: (id: number) => Promise<{ data: Record<string, unknown> }>;
  getRouterIds: (id: number) => Promise<{ data: Record<string, string>[] }>;
  addOspfInstance: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfInstance: (id: number, itemId: string) => Promise<unknown>;
  addOspfArea: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  removeOspfArea: (id: number, itemId: string) => Promise<unknown>;
  addBgpConnection: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  removeBgpConnection: (id: number, itemId: string) => Promise<unknown>;
  updateBgpConnection: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  addBgpInstance: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  updateBgpInstance: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeBgpInstance: (id: number, itemId: string) => Promise<unknown>;
  getBfd: (id: number) => Promise<{ data: { configurations: Record<string, string>[]; sessions: Record<string, string>[]; ros6: boolean } }>;
  addBfd: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  updateBfd: (id: number, itemId: string, d: Record<string, unknown>) => Promise<unknown>;
  removeBfd: (id: number, itemId: string) => Promise<unknown>;
  addRoutingTable: (id: number, d: { name: string; fib?: boolean }) => Promise<unknown>;
  removeRoutingTable: (id: number, itemId: string) => Promise<unknown>;
  addFilterRule: (id: number, d: Record<string, unknown>) => Promise<unknown>;
  removeFilterRule: (id: number, itemId: string) => Promise<unknown>;
};

// In the order a router is usually set up (#629, Ron): where routes live, how
// they're filtered, the routes themselves, then the protocols.
// WAN Failover (#654) sits beside the routes it writes.
const SUB_TABS = ['VRFs', 'Tables', 'Route Filters', 'IPv4 Routes', 'IPv6 Routes', 'WAN Failover', 'Rules', 'BFD', 'IS-IS', 'OSPF', 'BGP'] as const;
type SubTab = (typeof SUB_TABS)[number];

// ─── Reusable helpers ─────────────────────────────────────────────────────────
function errMsg(err: unknown) {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
}

/** RouterOS's own fields (.id, .nextid) mean nothing to a reader; flags read as yes/no, as in Winbox. */
function kvCell(v: unknown): string {
  const s = String(v ?? '');
  return s === 'true' ? 'yes' : s === 'false' ? 'no' : s;
}

function KVTable({ rows }: { rows: Record<string, string>[] }) {
  if (!rows.length) return <Empty text="No entries." />;
  const keys = Object.keys(rows[0]).filter(k => !k.startsWith('.'));
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
            {keys.map(k => (
              <th key={k} className="table-header px-4 py-2.5 text-left">{k}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
          {rows.map((r, i) => (
            <tr key={i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
              {keys.map(k => (
                <td key={k} className="px-4 py-2.5 font-mono text-xs text-gray-700 dark:text-slate-300">
                  {kvCell(r[k])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-center py-8 text-gray-400 dark:text-slate-500">{text}</p>;
}

function SectionHeader({ title, onRefresh, isFetching }: { title: string; onRefresh: () => void; isFetching: boolean }) {
  return (
    <div className="flex items-center justify-between mb-4">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{title}</h3>
      <button onClick={onRefresh} disabled={isFetching} className="btn-secondary flex items-center gap-1.5 text-xs py-1.5">
        <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
      </button>
    </div>
  );
}

// ─── Routes sub-tab (original) ────────────────────────────────────────────────
function RoutesSubTab({ deviceId, deviceName }: { deviceId: number; deviceName?: string }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const { data: routes = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing', deviceId],
    queryFn: () => devicesApi.getRouting(deviceId).then(r => r.data),
  });

  const { data: tableRows = [] } = useQuery({
    queryKey: ['routing-tables', deviceId],
    queryFn: () => dApi.getRoutingTables(deviceId).then(r => r.data),
  });
  const [tableFilter, setTableFilter] = useState('all');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ dst_address: '', gateway: '', distance: '1', comment: '', routing_table: '', resolve_in: '' });
  // VRFs (#484): a route's gateway resolves in main unless it names another table, which is how routes leak.
  const { data: vrfState } = useQuery({ queryKey: ['vrf', deviceId], queryFn: () => vrfApi.get(deviceId).then((r) => r.data), retry: false, staleTime: 60_000 });
  const vrfNames = (vrfState?.vrfs ?? []).filter((v) => !v.builtin).map((v) => v.name);
  const gatewayIsAddress = /^\d+\.\d+\.\d+\.\d+$/.test(form.gateway.trim());
  // Where the gateway resolves when nothing is chosen: the route's own VRF, or main.
  const ownTable = form.routing_table && vrfNames.includes(form.routing_table) ? form.routing_table : 'main';
  const resolveIn = form.resolve_in || ownTable;
  const gatewayToSend = gatewayIsAddress && resolveIn !== 'main' ? `${form.gateway.trim()}@${resolveIn}`
    : gatewayIsAddress && resolveIn === 'main' && ownTable !== 'main' ? `${form.gateway.trim()}@main` : form.gateway;
  const [addError, setAddError] = useState('');
  const routeProblem = form.dst_address.trim() ? routeInputProblem(form.dst_address, form.gateway) : null;
  const [deleteError, setDeleteError] = useState('');
  // 409 + verdict from the lockout predictor, with the retry that confirms it.
  const [lockout, setLockout] = useState<{ verdict: LockoutVerdict; retry: () => void } | null>(null);

  const addRequest = (confirm: boolean) => devicesApi.addRoute(deviceId, {
    dst_address: form.dst_address,
    gateway: gatewayToSend,
    distance: form.distance ? parseInt(form.distance, 10) : undefined,
    comment: form.comment || undefined,
    // Blank = the device default (main); sent only when a table was picked.
    ...(form.routing_table ? { routing_table: form.routing_table } : {}),
    ...(confirm ? { confirm_lockout: true } : {}),
  });
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['routing', deviceId] });
      setForm({ dst_address: '', gateway: '', distance: '1', comment: '', routing_table: '', resolve_in: '' });
      setShowAdd(false);
      setAddError('');
      setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ verdict, retry: () => addMutation.mutate(true) }); return; }
      setAddError(errMsg(err));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({ routeId, confirm = false }: { routeId: string; confirm?: boolean }) =>
      devicesApi.deleteRoute(deviceId, routeId, confirm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['routing', deviceId] });
      setDeleteError('');
      setLockout(null);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => deleteMutation.mutate({ routeId: vars.routeId, confirm: true }) });
        return;
      }
      setDeleteError(errMsg(err));
    },
  });

  const isDynamic = (r: Record<string, string>) =>
    r['dynamic'] === 'true' || (r['flags'] && /[DCBOE]/.test(r['flags']));

  const tableOf = (r: Record<string, string>) => r['routing-table'] || 'main';
  const typeOf = (r: Record<string, string>) =>
    // RouterOS 7 sends blackhole="" on a blackhole route and omits it elsewhere.
    (r['blackhole'] !== undefined && r['blackhole'] !== 'false' && r['blackhole'] !== 'no') ? 'blackhole' : (r['type'] && r['type'] !== 'unicast' ? r['type'] : '');
  // Tables the device defines, plus any a route names that the table list doesn't.
  const tableNames = Array.from(new Set([
    'main',
    ...tableRows.map(t => t['name']).filter(Boolean),
    ...(routes as Record<string, string>[]).map(tableOf),
  ])).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  const [sort, flipSort] = useRouteSort('routing.sort.ipv4');
  const shownRoutes = sortRoutes((routes as Record<string, string>[]).filter(r => tableFilter === 'all' || tableOf(r) === tableFilter), (r) => ({
    dst: r['dst-address'] || '', gateway: r['gateway'] || '', interface: r['interface'] || '', table: tableOf(r),
    distance: r['distance'] || '', active: r['active'] === 'true' || !!r['flags']?.includes('A'), comment: r['comment'] || '',
  }), sort);

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <select className="input text-sm py-1" value={tableFilter} onChange={e => setTableFilter(e.target.value)} aria-label="Filter by routing table">
            <option value="all">All tables</option>
            {tableNames.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          {deleteError && (
            <span className="text-sm text-red-500 flex items-center gap-1">
              <AlertCircle className="w-4 h-4" />{deleteError}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-2 text-sm">
            <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
          </button>
          {canWrite && (
            <button onClick={() => { setShowAdd(!showAdd); setAddError(''); }} className="btn-primary flex items-center gap-2 text-sm">
              <Plus className="w-4 h-4" /> Add Route
            </button>
          )}
        </div>
      </div>

      {canWrite && showAdd && (
        <div className="card p-4 space-y-3">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">New Static Route</h4>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div><label className="label">Routing table</label>
              <select className="input" value={form.routing_table} onChange={e => setForm(f => ({ ...f, routing_table: e.target.value }))}>
                <option value="">main (default)</option>
                {tableNames.filter(t => t !== 'main').map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
            <div><label className="label">Destination (CIDR)</label>
              <input className="input font-mono" value={form.dst_address} onChange={e => setForm(f => ({ ...f, dst_address: e.target.value }))} placeholder="0.0.0.0/0" /></div>
            <div><label className="label">Gateway</label>
              <input className="input font-mono" value={form.gateway} onChange={e => setForm(f => ({ ...f, gateway: e.target.value }))} placeholder="192.168.1.1" /></div>
            <div><label className="label">Distance</label>
              <input type="number" className="input" value={form.distance} onChange={e => setForm(f => ({ ...f, distance: e.target.value }))} min={1} max={255} /></div>
            <div><label className="label">Comment</label>
              <input className="input" value={form.comment} onChange={e => setForm(f => ({ ...f, comment: e.target.value }))} placeholder="Optional" /></div>
          </div>
          {vrfNames.length > 0 && gatewayIsAddress && (
            <div className="flex items-center gap-2 flex-wrap text-sm">
              <label className="label mb-0" htmlFor="resolve-in">Gateway is in</label>
              <select id="resolve-in" className="input w-auto py-1" value={resolveIn} onChange={e => setForm(f => ({ ...f, resolve_in: e.target.value }))}>
                {['main', ...vrfNames].map(t => <option key={t} value={t}>{t === ownTable ? `${t} (this route's VRF)` : t}</option>)}
              </select>
              {resolveIn !== ownTable && <span className="text-xs text-blue-600 dark:text-blue-400">Leaks {form.dst_address || 'the route'} from {resolveIn} into {ownTable}.</span>}
              <span className="text-xs text-gray-500 dark:text-slate-400 font-mono">gateway={gatewayToSend}</span>
            </div>
          )}
          {(routeProblem || addError) && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4 shrink-0" />{routeProblem || addError}</div>}
          <div className="flex gap-2">
            <button onClick={() => addMutation.mutate(false)} disabled={!form.dst_address || !form.gateway || !!routeProblem || addMutation.isPending} className="btn-primary flex items-center gap-2 text-sm">
              {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Add Route
            </button>
            <ReviewChangesButton request={() => addRequest(false)} onApply={() => addMutation.mutate(false)} applyLabel="Add Route"
              deviceName={deviceName} disabled={!form.dst_address || !form.gateway || !!routeProblem || addMutation.isPending} />
            <button onClick={() => setShowAdd(false)} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        {routes.length === 0 ? (
          <Empty text="No routes found." />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <RouteTh label="Destination" col="dst" sort={sort} flip={flipSort} />
                <RouteTh label="Gateway" col="gateway" sort={sort} flip={flipSort} />
                <RouteTh label="Interface" col="interface" sort={sort} flip={flipSort} />
                <RouteTh label="Table" col="table" sort={sort} flip={flipSort} />
                <RouteTh label="Dist." col="distance" sort={sort} flip={flipSort} />
                <RouteTh label="Status" col="status" sort={sort} flip={flipSort} />
                <RouteTh label="Comment" col="comment" sort={sort} flip={flipSort} />
                {canWrite && <th className="table-header px-4 py-2.5 w-10" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {shownRoutes.map((r, i) => {
                const rtype = typeOf(r);
                const active = r['active'] === 'true' || r['flags']?.includes('A');
                const dynamic = isDynamic(r);
                const routeId = r['.id'] || '';
                return (
                  <tr key={routeId || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-mono text-gray-900 dark:text-white">{r['dst-address'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{r['gateway'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{r['interface'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">
                      {tableOf(r)}
                      {r['vrf-interface'] && <span className="ml-1 text-xs text-gray-400 dark:text-slate-500">({r['vrf-interface']})</span>}
                    </td>
                    <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{r['distance'] || '—'}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className={clsx('text-xs font-medium', active ? 'text-green-600 dark:text-green-400' : 'text-gray-400')}>
                          {active ? 'Active' : 'Inactive'}
                        </span>
                        {dynamic && <span className="text-xs text-gray-400 dark:text-slate-500">(dynamic)</span>}
                        {rtype && <span className="text-xs font-medium text-amber-600 dark:text-amber-400">{rtype}</span>}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-gray-400 dark:text-slate-500 text-xs">{r['comment'] || ''}</td>
                    {canWrite && (
                      <td className="px-4 py-2.5">
                        {!dynamic && routeId && (
                          <button
                            onClick={() => { if (confirm(`Remove route to ${r['dst-address']}?`)) deleteMutation.mutate({ routeId }); }}
                            disabled={deleteMutation.isPending}
                            className="p-1 rounded text-gray-400 hover:text-red-500 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {lockout && (
        <LockoutVerdictDialog
          deviceId={deviceId}
          verdict={lockout.verdict}
          confirmPhrase={deviceName || 'confirm'}
          pending={addMutation.isPending || deleteMutation.isPending}
          onConfirm={lockout.retry}
          onCancel={() => setLockout(null)}
        />
      )}
    </div>
  );
}

// ─── IPv6 Routes sub-tab (#312; static routes editable for #565 parity) ─────
function Ipv6RoutesSubTab({ deviceId, deviceName }: { deviceId: number; deviceName?: string }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  const { data, isLoading, refetch, isFetching, error } = useQuery({
    queryKey: ['routing-ipv6', deviceId],
    queryFn: () => devicesApi.getIpv6Routes(deviceId).then(r => r.data),
  });
  const { data: tableRows = [] } = useQuery({
    queryKey: ['routing-tables', deviceId],
    queryFn: () => dApi.getRoutingTables(deviceId).then(r => r.data),
  });
  const [tableFilter, setTableFilter] = useState('all');
  const routes = data?.routes ?? [];
  const tableNames = Array.from(new Set(['main', ...tableRows.map(t => t['name']).filter(Boolean), ...routes.map(r => r.table)]))
    .sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  const [sort, flipSort] = useRouteSort('routing.sort.ipv6');
  const shown = sortRoutes(routes.filter(r => tableFilter === 'all' || r.table === tableFilter), (r) => ({
    dst: r.dst || '', gateway: r.gateway || '', interface: '', table: r.table || '', distance: String(r.distance ?? ''),
    active: !r.disabled && !!r.active, comment: r.comment || '',
  }), sort);

  const blank = { dst_address: '', gateway: '', distance: '1', comment: '', routing_table: '' };
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(blank);
  const [addError, setAddError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [lockout, setLockout] = useState<{ verdict: LockoutVerdict; retry: () => void } | null>(null);
  const routeProblem = form.dst_address.trim() ? ipv6RouteInputProblem(form.dst_address, form.gateway) : null;
  const addRequest = (confirm: boolean) => devicesApi.addIpv6Route(deviceId, {
    dst_address: form.dst_address.trim(), gateway: form.gateway.trim(),
    distance: form.distance ? parseInt(form.distance, 10) : undefined,
    comment: form.comment || undefined,
    ...(form.routing_table ? { routing_table: form.routing_table } : {}),
    ...(confirm ? { confirm_lockout: true } : {}),
  });
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['routing-ipv6', deviceId] });
      setForm(blank); setShowAdd(false); setAddError(''); setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ verdict, retry: () => addMutation.mutate(true) }); return; }
      setAddError(errMsg(err));
    },
  });
  const deleteMutation = useMutation({
    mutationFn: ({ routeId, confirm = false }: { routeId: string; confirm?: boolean }) => devicesApi.deleteIpv6Route(deviceId, routeId, confirm),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['routing-ipv6', deviceId] }); setDeleteError(''); setLockout(null); },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ verdict, retry: () => deleteMutation.mutate({ routeId: vars.routeId, confirm: true }) }); return; }
      setDeleteError(errMsg(err));
    },
  });
  const editable = canWrite && !!data?.supported;

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {tableNames.length > 1 && (
            <select className="input text-sm py-1" value={tableFilter} onChange={e => setTableFilter(e.target.value)} aria-label="Filter IPv6 routes by routing table">
              <option value="all">All tables</option>
              {tableNames.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          )}
          {deleteError && <span className="text-sm text-red-500 flex items-center gap-1"><AlertCircle className="w-4 h-4" />{deleteError}</span>}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} disabled={isFetching} className="btn-secondary flex items-center gap-2 text-sm">
            <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
          </button>
          {editable && (
            <button onClick={() => { setShowAdd(!showAdd); setAddError(''); }} className="btn-primary flex items-center gap-2 text-sm">
              <Plus className="w-4 h-4" /> Add Route
            </button>
          )}
        </div>
      </div>

      {editable && showAdd && (
        <div className="card p-4 space-y-3">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">New Static IPv6 Route</h4>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div><label className="label">Routing table</label>
              <select className="input" value={form.routing_table} onChange={e => setForm(f => ({ ...f, routing_table: e.target.value }))}>
                <option value="">main (default)</option>
                {tableNames.filter(t => t !== 'main').map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
            <div><label className="label">Destination (prefix)</label>
              <input className="input font-mono" value={form.dst_address} onChange={e => setForm(f => ({ ...f, dst_address: e.target.value }))} placeholder="::/0" /></div>
            <div><label className="label">Gateway</label>
              <input className="input font-mono" value={form.gateway} onChange={e => setForm(f => ({ ...f, gateway: e.target.value }))} placeholder="fe80::1%ether1" /></div>
            <div><label className="label">Distance</label>
              <input type="number" className="input" value={form.distance} onChange={e => setForm(f => ({ ...f, distance: e.target.value }))} min={1} max={255} /></div>
            <div><label className="label">Comment</label>
              <input className="input" value={form.comment} onChange={e => setForm(f => ({ ...f, comment: e.target.value }))} placeholder="Optional" /></div>
          </div>
          <p className="text-xs text-gray-400 dark:text-slate-500">The gateway is an IPv6 address or an interface. A link-local address names its interface: fe80::1%ether1.</p>
          {(routeProblem || addError) && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4 shrink-0" />{routeProblem || addError}</div>}
          <div className="flex gap-2">
            <button onClick={() => addMutation.mutate(false)} disabled={!form.dst_address || !form.gateway || !!routeProblem || addMutation.isPending} className="btn-primary flex items-center gap-2 text-sm">
              {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Add Route
            </button>
            <ReviewChangesButton request={() => addRequest(false)} onApply={() => addMutation.mutate(false)} applyLabel="Add Route"
              deviceName={deviceName} disabled={!form.dst_address || !form.gateway || !!routeProblem || addMutation.isPending} />
            <button onClick={() => setShowAdd(false)} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      )}
      <div className="card overflow-hidden">
        {error ? (
          <Empty text={`Could not read IPv6 routes: ${errMsg(error)}`} />
        ) : data && !data.supported ? (
          <Empty text="IPv6 isn't available on this device (the ipv6 package is off or not installed)." />
        ) : routes.length === 0 ? (
          <Empty text={data?.disabled ? 'IPv6 is turned off on this device (IPv6, Settings in WinBox).' : 'No IPv6 routes.'} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <RouteTh label="Destination" col="dst" sort={sort} flip={flipSort} />
                <RouteTh label="Gateway" col="gateway" sort={sort} flip={flipSort} />
                <RouteTh label="Table" col="table" sort={sort} flip={flipSort} />
                <RouteTh label="Dist." col="distance" sort={sort} flip={flipSort} />
                <RouteTh label="Status" col="status" sort={sort} flip={flipSort} />
                <RouteTh label="Comment" col="comment" sort={sort} flip={flipSort} />
                {editable && <th className="table-header px-4 py-2.5 w-10" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {shown.map((r, i) => (
                <tr key={r.id || i} className={clsx('hover:bg-gray-50 dark:hover:bg-slate-700/30', r.disabled && 'opacity-60')}>
                  <td className="px-4 py-2.5 font-mono text-gray-900 dark:text-white">{r.dst || '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400" title={r.immediateGw && r.immediateGw !== r.gateway ? `via ${r.immediateGw}` : undefined}>{r.gateway || '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{r.table}</td>
                  <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{r.distance || '—'}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className={clsx('text-xs font-medium', r.disabled ? 'text-gray-400' : r.active ? 'text-green-600 dark:text-green-400' : 'text-gray-400')}>
                        {r.disabled ? 'Disabled' : r.active ? 'Active' : 'Inactive'}
                      </span>
                      {r.source && <span className="text-xs text-gray-400 dark:text-slate-500">({r.source})</span>}
                      {r.type && <span className="text-xs font-medium text-amber-600 dark:text-amber-400">{r.type}</span>}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-gray-400 dark:text-slate-500 text-xs">{r.comment}</td>
                  {editable && (
                    <td className="px-4 py-2.5">
                      {!r.dynamic && r.id && (
                        <button
                          onClick={() => { if (confirm(`Remove IPv6 route to ${r.dst}?`)) deleteMutation.mutate({ routeId: r.id }); }}
                          disabled={deleteMutation.isPending}
                          className="p-1 rounded text-gray-400 hover:text-red-500 transition-colors" aria-label={`Remove route to ${r.dst}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
                )}
      </div>

      {lockout && (
        <LockoutVerdictDialog
          deviceId={deviceId}
          verdict={lockout.verdict}
          confirmPhrase={deviceName || 'confirm'}
          pending={addMutation.isPending || deleteMutation.isPending}
          onConfirm={lockout.retry}
          onCancel={() => setLockout(null)}
        />
      )}
    </div>
  );
}

// ─── OSPF sub-tab ─────────────────────────────────────────────────────────────
function OspfSubTab({ deviceId }: { deviceId: number }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing-ospf', deviceId],
    queryFn: () => dApi.getOspf(deviceId).then(r => r.data),
  });

  const [showAddInstance, setShowAddInstance] = useState(false);
  const [instanceForm, setInstanceForm] = useState({ name: '', 'router-id': '' });
  const [error, setError] = useState('');

  const addInstanceRequest = () => dApi.addOspfInstance(deviceId, instanceForm);
  const addInstanceMutation = useMutation({
    mutationFn: addInstanceRequest,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['routing-ospf', deviceId] }); setShowAddInstance(false); setInstanceForm({ name: '', 'router-id': '' }); setError(''); },
    onError: (err: unknown) => setError(errMsg(err)),
  });

  const removeInstanceMutation = useMutation({
    mutationFn: (id: string) => dApi.removeOspfInstance(deviceId, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['routing-ospf', deviceId] }),
    onError: (err: unknown) => setError(errMsg(err)),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;

  const instances = (data?.instances as Record<string, string>[]) || [];
  const areas     = (data?.areas     as Record<string, string>[]) || [];
  const ranges    = (data?.ranges    as Record<string, string>[]) || [];
  // RouterOS 7 interface templates (6: interfaces); the backend sends both as interfaceTemplates.
  const interfaces= (data?.interfaceTemplates as Record<string, string>[]) || [];
  const neighbors = (data?.neighbors  as Record<string, string>[]) || [];

  return (
    <div className="space-y-6">
      {error && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{error}</div>}

      {/* Instances */}
      <div>
        <SectionHeader title="Instances" onRefresh={refetch} isFetching={isFetching} />
        {canWrite && (
          <div className="mb-3">
            {showAddInstance ? (
              <div className="card p-4 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="label">Name</label><input className="input" value={instanceForm.name} onChange={e => setInstanceForm(f => ({ ...f, name: e.target.value }))} placeholder="default" /></div>
                  <div><label className="label">Router ID</label><input className="input font-mono" value={instanceForm['router-id']} onChange={e => setInstanceForm(f => ({ ...f, 'router-id': e.target.value }))} placeholder="1.2.3.4" /></div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => addInstanceMutation.mutate()} disabled={!instanceForm.name || addInstanceMutation.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                    {addInstanceMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Add
                  </button>
                  <ReviewChangesButton request={addInstanceRequest} onApply={() => addInstanceMutation.mutate()} applyLabel="Add" disabled={!instanceForm.name || addInstanceMutation.isPending} />
                  <button onClick={() => setShowAddInstance(false)} className="btn-secondary text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => setShowAddInstance(true)} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Instance</button>
            )}
          </div>
        )}
        {instances.length === 0 ? <Empty text="No OSPF instances." /> : (
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className="table-header px-4 py-2.5 text-left">Name</th>
                <th className="table-header px-4 py-2.5 text-left">Router ID</th>
                <th className="table-header px-4 py-2.5 text-left">State</th>
                {canWrite && <th className="w-10" />}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {instances.map((inst, i) => (
                  <tr key={inst['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{inst['name'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{inst['router-id'] || '—'}</td>
                    <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{inst['state'] || inst['status'] || '—'}</td>
                    {canWrite && <td className="px-4 py-2.5">
                      {inst['.id'] && <button onClick={() => {
                        // Typed out (#629): removing an instance drops every route OSPF learned through it.
                        const typed = prompt(`Remove OSPF instance ${inst['name']}? Type its name to confirm.`);
                        if (typed === inst['name']) removeInstanceMutation.mutate(inst['.id']);
                        else if (typed !== null) setError(`The name didn't match, so ${inst['name']} was kept.`);
                      }} className="p-1 text-gray-400 hover:text-red-500" title="Remove"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Areas and their ranges, added and edited here (#606) */}
      <OspfAreas deviceId={deviceId} areas={areas} ranges={ranges} instances={instances} canWrite={canWrite} onError={setError} />

      {/* Interfaces (read-only) */}
      {interfaces.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Interface Templates</h3>
          <KVTable rows={interfaces} />
        </div>
      )}

      {/* Neighbors (read-only) */}
      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Neighbors</h3>
        {neighbors.length === 0 ? <Empty text="No OSPF neighbors." /> : <KVTable rows={neighbors} />}
      </div>
    </div>
  );
}

// ─── BGP sub-tab ──────────────────────────────────────────────────────────────
// ─── BGP instances (#629): RouterOS 7.20 and later ───────────────────────────
const EMPTY_INSTANCE = { name: '', as: '', router_id: '', comment: '' };

function BgpInstances({ deviceId, instances, connections }: { deviceId: number; instances: Record<string, string>[]; connections: Record<string, string>[] }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  const [form, setForm] = useState(EMPTY_INSTANCE);
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const done = () => { queryClient.invalidateQueries({ queryKey: ['routing-bgp', deviceId] }); setOpen(false); setEditing(null); setForm(EMPTY_INSTANCE); setError(''); };
  const request = () => (editing ? dApi.updateBgpInstance(deviceId, editing, form) : dApi.addBgpInstance(deviceId, form));
  const save = useMutation({ mutationFn: request, onSuccess: done, onError: (e: unknown) => setError(errMsg(e)) });
  const remove = useMutation({
    mutationFn: (id: string) => dApi.removeBgpInstance(deviceId, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['routing-bgp', deviceId] }),
    onError: (e: unknown) => setError(errMsg(e)),
  });
  const used = (name: string) => connections.filter(c => c['instance'] === name).length;
  // Removing one is typed out, as Ron asked: it takes every route BGP learned through it.
  const askRemove = (i: Record<string, string>) => {
    const typed = prompt(`Remove BGP instance ${i['name']} (AS ${i['as']})? Type its name to confirm.`);
    if (typed === i['name']) remove.mutate(i['.id']);
    else if (typed !== null) setError(`The name didn't match, so ${i['name']} was kept.`);
  };

  return (
    <div>
      <SectionHeader title="BGP Instances" onRefresh={() => queryClient.invalidateQueries({ queryKey: ['routing-bgp', deviceId] })} isFetching={false} />
      {error && <div className="flex items-center gap-2 text-sm text-red-500 mb-2"><AlertCircle className="w-4 h-4" />{error}</div>}
      {canWrite && (
        <div className="mb-3">
          {open ? (
            <div className="card p-4 space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div><label className="label">Name</label>
                  <input className="input" value={form.name} disabled={!!editing} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="default"
                    title={editing ? "An instance can't be renamed: its connections name it" : undefined} />
                </div>
                <div><label className="label">Local AS</label><input className="input font-mono" value={form.as} onChange={e => setForm(f => ({ ...f, as: e.target.value }))} placeholder="65001" /></div>
                <div><label className="label">Router ID</label><input className="input font-mono" value={form.router_id} onChange={e => setForm(f => ({ ...f, router_id: e.target.value }))} placeholder="automatic" /></div>
                <div><label className="label">Comment</label><input className="input" value={form.comment} onChange={e => setForm(f => ({ ...f, comment: e.target.value }))} /></div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => save.mutate()} disabled={!form.name || !form.as || save.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {save.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {editing ? 'Save' : 'Add'}
                </button>
                <ReviewChangesButton request={request} onApply={() => save.mutate()} applyLabel={editing ? 'Save' : 'Add'} disabled={!form.name || !form.as || save.isPending} />
                <button onClick={() => { setOpen(false); setEditing(null); setForm(EMPTY_INSTANCE); }} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => { setForm(EMPTY_INSTANCE); setEditing(null); setOpen(true); }} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Instance</button>
          )}
        </div>
      )}
      {instances.length === 0 ? <Empty text="No BGP instances. Adding the first connection makes one, or add one here." /> : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
              <th className="table-header px-4 py-2.5 text-left">Name</th>
              <th className="table-header px-4 py-2.5 text-left">Local AS</th>
              <th className="table-header px-4 py-2.5 text-left">Router ID</th>
              <th className="table-header px-4 py-2.5 text-left">Connections</th>
              <th className="table-header px-4 py-2.5 text-left">Comment</th>
              {canWrite && <th className="w-16" />}
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {instances.map((i, n) => (
                <tr key={i['.id'] || n} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                  <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{i['name']}</td>
                  <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{i['as'] || '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{i['router-id'] || 'automatic'}</td>
                  <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{used(i['name'])}</td>
                  <td className="px-4 py-2.5 text-xs text-gray-400 dark:text-slate-500">{i['comment'] || ''}</td>
                  {canWrite && <td className="px-4 py-2.5 whitespace-nowrap">
                    {i['.id'] && <button onClick={() => { setForm({ name: i['name'] || '', as: i['as'] || '', router_id: i['router-id'] || '', comment: i['comment'] || '' }); setEditing(i['.id']); setOpen(true); setError(''); }}
                      className="p-1 text-gray-400 hover:text-blue-500" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}
                    {i['.id'] && <button onClick={() => askRemove(i)} disabled={used(i['name']) > 0}
                      className="p-1 text-gray-400 hover:text-red-500 disabled:opacity-30" title={used(i['name']) ? 'Remove its connections first' : 'Remove'}><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BgpSubTab({ deviceId }: { deviceId: number }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing-bgp', deviceId],
    queryFn: () => dApi.getBgp(deviceId).then(r => r.data),
  });

  // The form adds a connection, or changes one (#629): `editing` is its .id.
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const EMPTY_BGP = {
    name: '', 'remote.address': '', 'remote.as': '', 'local.role': 'ebgp', local_as: '', instance: '',
    multihop: false, use_bfd: false, tcp_md5_key: '', input_filter: '', output_filter: '', input_affinity: '', output_affinity: '',
    output_network: '', local_address: '', nexthop_choice: 'default',
    default_originate: 'never', redistribute: [] as string[], keep_sent_attributes: false, remove_private_as: false, accept_nlri: '',
  };
  const [form, setForm] = useState(EMPTY_BGP);
  const [error, setError] = useState('');
  const { data: filters } = useQuery({
    queryKey: ['routing-filters', deviceId],
    queryFn: () => dApi.getRouteFilters(deviceId).then(r => r.data),
    enabled: showAdd,
    staleTime: 60_000,
  });
  const chains = (filters?.chains as string[] | undefined) ?? [];
  // The address lists whose networks a connection can advertise (#629).
  const { data: addressLists } = useQuery({
    queryKey: ['bgp-address-lists', deviceId],
    queryFn: () => devicesApi.getAddressLists(deviceId).then(r => [...new Set(r.data.map(e => e['list']).filter(Boolean))].sort()),
    enabled: showAdd,
    staleTime: 60_000,
  });
  /** The choices for a drop-down: what exists, plus the value already set if it's gone. */
  const choices = (names: string[], current: string) => (current && !names.includes(current) ? [...names, current] : names);

  const yes = (v?: string) => v === 'true' || v === 'yes';
  const startEdit = (c: Record<string, string>) => {
    setForm({
      ...EMPTY_BGP,
      name: c['name'] || '', 'remote.address': c['remote.address'] || c['remote-address'] || '',
      'remote.as': c['remote.as'] || c['remote-as'] || '', 'local.role': c['local.role'] || 'ebgp',
      multihop: yes(c['multihop']), use_bfd: yes(c['use-bfd']), tcp_md5_key: c['tcp-md5-key'] || '',
      input_filter: c['input.filter'] || c['in-filter'] || '', output_filter: c['output.filter-chain'] || c['out-filter'] || '',
      input_affinity: c['input.affinity'] || '', output_affinity: c['output.affinity'] || '',
      output_network: c['output.network'] || '', local_address: c['local.address'] || '', nexthop_choice: c['nexthop-choice'] || 'default',
      default_originate: c['output.default-originate'] || c['default-originate'] || 'never',
      redistribute: (c['output.redistribute'] || '').split(',').map(x => x.trim()).filter(Boolean),
      keep_sent_attributes: yes(c['output.keep-sent-attributes']), remove_private_as: yes(c['output.remove-private-as'] || c['remove-private-as']),
      accept_nlri: c['input.accept-nlri'] || '',
    });
    setEditing(c['.id']); setShowAdd(true); setError('');
  };
  const close = () => { setShowAdd(false); setEditing(null); setForm(EMPTY_BGP); };

  const addRequest = () => (editing
    ? dApi.updateBgpConnection(deviceId, editing, form)
    : dApi.addBgpConnection(deviceId, form));
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['routing-bgp', deviceId] }); close(); setError(''); },
    onError: (err: unknown) => setError(errMsg(err)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => dApi.removeBgpConnection(deviceId, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['routing-bgp', deviceId] }),
    onError: (err: unknown) => setError(errMsg(err)),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;

  const connections = (data?.connections as Record<string, string>[]) || [];
  const sessions    = (data?.sessions    as Record<string, string>[]) || [];
  // RouterOS 7.20+ puts the local AS on an instance: use the device's own, or
  // create one from the local AS entered here when it has none.
  const instances   = (data?.instances   as Record<string, string>[]) || [];
  const oneInstance = instances.length === 1 ? instances[0] : null;
  const ros6 = data?.ros6 === true;

  return (
    <div className="space-y-6">
      {error && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{error}</div>}

      {data?.instanceMenu === true && <BgpInstances deviceId={deviceId} instances={instances} connections={connections} />}

      {/* Connections */}
      <div>
        <SectionHeader title="BGP Connections" onRefresh={refetch} isFetching={isFetching} />
        {canWrite && (
          <div className="mb-3">
            {showAdd ? (
              <div className="card p-4 space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div><label className="label">Name</label><input className="input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="peer-name" /></div>
                  <div><label className="label">Remote Address</label><input className="input font-mono" value={form['remote.address']} onChange={e => setForm(f => ({ ...f, 'remote.address': e.target.value }))} placeholder="10.0.0.1" /></div>
                  <div><label className="label">Remote AS</label><input className="input font-mono" value={form['remote.as']} onChange={e => setForm(f => ({ ...f, 'remote.as': e.target.value }))} placeholder="from the peer"
                    title="Leave it empty to accept the AS the peer gives (RouterOS 7); RouterOS 6 needs it" /></div>
                  <div><label className="label">Role</label>
                    <select className="input" value={form['local.role']} onChange={e => setForm(f => ({ ...f, 'local.role': e.target.value }))}>
                      <option value="ebgp">eBGP</option>
                      <option value="ibgp">iBGP</option>
                      {!['ebgp', 'ibgp'].includes(form['local.role']) && <option value={form['local.role']}>{form['local.role']}</option>}
                    </select>
                  </div>
                  {editing ? null : instances.length > 1 ? (
                    <div><label className="label">Instance</label>
                      <select className="input" value={form.instance} onChange={e => setForm(f => ({ ...f, instance: e.target.value }))}>
                        <option value="">Choose…</option>
                        {instances.map(i => <option key={i['.id'] || i['name']} value={i['name']}>{i['name']}{i['as'] ? ` (AS ${i['as']})` : ''}</option>)}
                      </select>
                    </div>
                  ) : (
                    <div><label className="label">Local AS</label>
                      <input className="input font-mono" value={oneInstance ? (oneInstance['as'] || '') : form.local_as} disabled={!!oneInstance}
                        onChange={e => setForm(f => ({ ...f, local_as: e.target.value }))} placeholder="65001"
                        title={oneInstance ? `Set by the device's BGP instance ${oneInstance['name']}` : 'Your AS number'} />
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {(['input_filter', 'output_filter'] as const).map(k => (
                    <div key={k}><label className="label">{k === 'input_filter' ? 'Input Filter' : 'Output Filter'}</label>
                      <select className="input font-mono" value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                        title={`${k === 'input_filter' ? 'The route filter chain routes from this peer go through' : 'The route filter chain routes sent to this peer go through'}. Make chains under Route Filters.`}>
                        <option value="">None</option>
                        {choices(chains, form[k]).map(ch => <option key={ch} value={ch}>{ch}{chains.includes(ch) ? '' : ' (not on the device)'}</option>)}
                      </select>
                    </div>
                  ))}
                  <div><label className="label">TCP MD5 Password</label>
                    <input className="input font-mono" value={form.tcp_md5_key} placeholder="none" autoComplete="off"
                      onChange={e => setForm(f => ({ ...f, tcp_md5_key: e.target.value }))} title="Both ends need the same password" />
                  </div>
                  {!ros6 && <>
                  <div><label className="label">Advertised Networks</label>
                    <select className="input font-mono" value={form.output_network} onChange={e => setForm(f => ({ ...f, output_network: e.target.value }))}
                      title="The address list whose networks are sent to this peer (output.network). Make lists under Firewall → Address Lists.">
                      <option value="">None</option>
                      {choices(addressLists ?? [], form.output_network).map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>
                  <div><label className="label">Local Address</label>
                    <input className="input font-mono" value={form.local_address} placeholder="any" autoComplete="off"
                      onChange={e => setForm(f => ({ ...f, local_address: e.target.value }))} title="The address the connection is made from, a loopback say" />
                  </div>
                  </>}
                  <div><label className="label">Nexthop Choice</label>
                    <select className="input" value={form.nexthop_choice} onChange={e => setForm(f => ({ ...f, nexthop_choice: e.target.value }))}
                      title="The next hop of routes sent to this peer: RouterOS's choice, always this router, or the one the route came with">
                      <option value="default">default</option>
                      <option value="force-self">force-self</option>
                      <option value="propagate">propagate</option>
                    </select>
                  </div>
                  <div><label className="label">Default Originate</label>
                    <select className="input" value={form.default_originate} onChange={e => setForm(f => ({ ...f, default_originate: e.target.value }))}
                      title="Send this peer a default route: never, always, or only while this router has one">
                      <option value="never">never</option>
                      <option value="if-installed">if-installed</option>
                      <option value="always">always</option>
                    </select>
                  </div>
                  {!ros6 && <div><label className="label">Accepted Prefixes</label>
                    <select className="input font-mono" value={form.accept_nlri} onChange={e => setForm(f => ({ ...f, accept_nlri: e.target.value }))}
                      title="Only accept prefixes from this peer that are in this address list (input.accept-nlri)">
                      <option value="">Any</option>
                      {choices(addressLists ?? [], form.accept_nlri).map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>}
                  {!ros6 && (['input_affinity', 'output_affinity'] as const).map(k => (
                    <div key={k}><label className="label">{k === 'input_affinity' ? 'Input Affinity' : 'Output Affinity'}</label>
                      <select className="input" value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                        title="Which CPU core handles this connection's routes (RouterOS 7)">
                        <option value="">Default</option>
                        {['alone', 'afi', 'instance', 'main', 'remote-as', 'vrf'].map(a => <option key={a} value={a}>{a}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300" title="The peer is more than one hop away, a loopback say">
                    <input type="checkbox" checked={form.multihop} onChange={e => setForm(f => ({ ...f, multihop: e.target.checked }))} /> Multihop
                  </label>
                  <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300" title="Use BFD to notice a dead peer quickly; BFD must run on the interface too (the BFD tab)">
                    <input type="checkbox" checked={form.use_bfd} onChange={e => setForm(f => ({ ...f, use_bfd: e.target.checked }))} /> BFD
                  </label>
                  <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300" title="Strip private AS numbers from the AS path of routes sent to this peer">
                    <input type="checkbox" checked={form.remove_private_as} onChange={e => setForm(f => ({ ...f, remove_private_as: e.target.checked }))} /> Remove private AS
                  </label>
                  {!ros6 && <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300" title="Keep what was sent to this peer, so a refresh doesn't need the routes again">
                    <input type="checkbox" checked={form.keep_sent_attributes} onChange={e => setForm(f => ({ ...f, keep_sent_attributes: e.target.checked }))} /> Keep sent attributes
                  </label>}
                </div>
                {!ros6 && (
                  <div>
                    <label className="label">Redistribute</label>
                    <div className="flex flex-wrap gap-1.5" title="Kinds of routes sent to this peer besides BGP's own (output.redistribute)">
                      {['connected', 'static', 'ospf', 'isis', 'rip', 'bgp', 'bgp-mpls-vpn', 'dhcp', 'fantasy', 'modem', 'vpn'].map(k => (
                        <button key={k} type="button"
                          onClick={() => setForm(f => ({ ...f, redistribute: f.redistribute.includes(k) ? f.redistribute.filter(x => x !== k) : [...f.redistribute, k] }))}
                          className={clsx('px-2 py-0.5 rounded border text-xs font-mono',
                            form.redistribute.includes(k) ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 dark:border-slate-600 text-gray-600 dark:text-slate-300')}>
                          {k}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <p className="text-xs text-gray-400">
                  {editing ? 'The connection keeps its instance and local AS.' : oneInstance
                    ? `The connection joins this device's BGP instance ${oneInstance['name']}${oneInstance['as'] ? ` (AS ${oneInstance['as']})` : ''}.`
                    : instances.length > 1
                      ? 'Choose the instance the connection belongs to; it carries the local AS.'
                      : 'With no BGP instance on the device yet, one called default is created with this local AS (RouterOS 7.20 and later need one).'}
                </p>
                <div className="flex gap-2">
                  <button onClick={() => addMutation.mutate()} disabled={!form.name || !form['remote.address'] || (!editing && instances.length > 1 && !form.instance) || addMutation.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                    {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {editing ? 'Save' : 'Add'}
                  </button>
                  <ReviewChangesButton request={addRequest} onApply={() => addMutation.mutate()} applyLabel={editing ? 'Save' : 'Add'} disabled={!form.name || !form['remote.address'] || (!editing && instances.length > 1 && !form.instance) || addMutation.isPending} />
                  <button onClick={close} className="btn-secondary text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => { setForm(EMPTY_BGP); setEditing(null); setShowAdd(true); }} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Connection</button>
            )}
          </div>
        )}
        {connections.length === 0 ? <Empty text="No BGP connections configured." /> : (
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className="table-header px-4 py-2.5 text-left">Name</th>
                <th className="table-header px-4 py-2.5 text-left">Remote Address</th>
                <th className="table-header px-4 py-2.5 text-left">Remote AS</th>
                <th className="table-header px-4 py-2.5 text-left">Role</th>
                <th className="table-header px-4 py-2.5 text-left">Options</th>
                {canWrite && <th className="w-16" />}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {connections.map((c, i) => (
                  <tr key={c['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                    <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{c['name'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['remote.address'] || c['remote-address'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['remote.as'] || c['remote-as'] || <span title="Taken from the peer">any</span>}</td>
                    <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{c['local.role'] || c['local-role'] || '—'}</td>
                    <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400">{[
                      yes(c['multihop']) && 'multihop', yes(c['use-bfd']) && 'BFD', c['tcp-md5-key'] && 'MD5',
                      (c['input.filter'] || c['in-filter']) && `in: ${c['input.filter'] || c['in-filter']}`,
                      (c['output.filter-chain'] || c['out-filter']) && `out: ${c['output.filter-chain'] || c['out-filter']}`,
                      c['output.network'] && `networks: ${c['output.network']}`, c['local.address'] && `from ${c['local.address']}`,
                      c['nexthop-choice'] && c['nexthop-choice'] !== 'default' && `nexthop ${c['nexthop-choice']}`,
                      (c['output.default-originate'] || c['default-originate']) && (c['output.default-originate'] || c['default-originate']) !== 'never' && `default route ${c['output.default-originate'] || c['default-originate']}`,
                      c['output.redistribute'] && `redistribute ${c['output.redistribute']}`,
                      yes(c['output.remove-private-as'] || c['remove-private-as']) && 'no private AS', yes(c['output.keep-sent-attributes']) && 'keeps sent',
                      c['input.accept-nlri'] && `accepts ${c['input.accept-nlri']}`,
                    ].filter(Boolean).join(' · ') || '—'}</td>
                    {canWrite && <td className="px-4 py-2.5 whitespace-nowrap">
                      {c['.id'] && <button onClick={() => startEdit(c)} className="p-1 text-gray-400 hover:text-blue-500" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}
                      {c['.id'] && <button onClick={() => { if (confirm('Remove BGP connection?')) removeMutation.mutate(c['.id']); }} className="p-1 text-gray-400 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Sessions (read-only) */}
      {sessions.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Active Sessions</h3>
          <KVTable rows={sessions} />
        </div>
      )}
    </div>
  );
}

// ─── BFD sub-tab (#629) ───────────────────────────────────────────────────────
const EMPTY_BFD = { interfaces: '', addresses: '', min_rx: '', min_tx: '', multiplier: '', vrf: '', disabled: false };

function BfdSubTab({ deviceId }: { deviceId: number }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing-bfd', deviceId],
    queryFn: () => dApi.getBfd(deviceId).then(r => r.data),
  });
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_BFD);
  const [error, setError] = useState('');
  const { data: ifaces } = useQuery({
    queryKey: ['bfd-interfaces', deviceId],
    queryFn: () => devicesApi.getInterfaces(deviceId).then(r => r.data.map(i => i.name).filter(Boolean).sort()),
    enabled: showAdd,
    staleTime: 60_000,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['routing-bfd', deviceId] });
  const close = () => { setShowAdd(false); setEditing(null); setForm(EMPTY_BFD); };
  const request = () => (editing ? dApi.updateBfd(deviceId, editing, form) : dApi.addBfd(deviceId, form));
  const save = useMutation({
    mutationFn: request,
    onSuccess: () => { invalidate(); close(); setError(''); },
    onError: (err: unknown) => setError(errMsg(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => dApi.removeBfd(deviceId, id),
    onSuccess: invalidate,
    onError: (err: unknown) => setError(errMsg(err)),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;
  const configs = data?.configurations ?? [];
  const sessions = data?.sessions ?? [];
  const ros6 = data?.ros6 === true;
  const chosen = form.interfaces.split(',').map(x => x.trim()).filter(Boolean);
  const toggleIface = (name: string) => setForm(f => {
    const cur = f.interfaces.split(',').map(x => x.trim()).filter(Boolean);
    const next = name === 'all' ? (cur.includes('all') ? [] : ['all'])
      : cur.includes(name) ? cur.filter(x => x !== name) : [...cur.filter(x => x !== 'all'), name];
    return { ...f, interfaces: next.join(',') };
  });
  const startEdit = (c: Record<string, string>) => {
    setForm({
      interfaces: c['interfaces'] || '', addresses: c['addresses'] || '', min_rx: c['min-rx'] || '', min_tx: c['min-tx'] || '',
      multiplier: c['multiplier'] || '', vrf: c['vrf'] || '', disabled: c['disabled'] === 'true',
    });
    setEditing(c['.id']); setShowAdd(true); setError('');
  };

  return (
    <div className="space-y-6">
      {error && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{error}</div>}
      <div>
        <SectionHeader title="BFD" onRefresh={refetch} isFetching={isFetching} />
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
          BFD notices a dead link to a BGP or OSPF neighbour in well under a second. It runs where it&apos;s set up here, for the
          connections that use it (BFD ticked on a BGP connection, say).
        </p>
        {ros6 ? (
          <p className="text-xs text-amber-600 dark:text-amber-400 mb-3">RouterOS 6 keeps BFD per interface: shown here, changed in Winbox.</p>
        ) : canWrite && (
          <div className="mb-3">
            {showAdd ? (
              <div className="card p-4 space-y-3">
                <div>
                  <label className="label">Interfaces</label>
                  <div className="flex flex-wrap gap-1.5">
                    {['all', ...(ifaces ?? [])].map(name => (
                      <button key={name} type="button" onClick={() => toggleIface(name)}
                        className={clsx('px-2 py-0.5 rounded border text-xs font-mono',
                          chosen.includes(name) ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 dark:border-slate-600 text-gray-600 dark:text-slate-300')}>
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="sm:col-span-2"><label className="label">Addresses</label>
                    <input className="input font-mono" value={form.addresses} placeholder="any" onChange={e => setForm(f => ({ ...f, addresses: e.target.value }))}
                      title="Only neighbours at these addresses or prefixes, separated by commas" />
                  </div>
                  <div><label className="label">Min Receive</label>
                    <input className="input font-mono" value={form.min_rx} placeholder="200ms" onChange={e => setForm(f => ({ ...f, min_rx: e.target.value }))} />
                  </div>
                  <div><label className="label">Min Send</label>
                    <input className="input font-mono" value={form.min_tx} placeholder="200ms" onChange={e => setForm(f => ({ ...f, min_tx: e.target.value }))} />
                  </div>
                  <div><label className="label">Multiplier</label>
                    <input className="input font-mono" value={form.multiplier} placeholder="5" onChange={e => setForm(f => ({ ...f, multiplier: e.target.value }))}
                      title="How many missed packets in a row mean the neighbour is down" />
                  </div>
                </div>
                <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-slate-300">
                  <input type="checkbox" checked={form.disabled} onChange={e => setForm(f => ({ ...f, disabled: e.target.checked }))} /> Disabled
                </label>
                <div className="flex gap-2">
                  <button onClick={() => save.mutate()} disabled={!chosen.length || save.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                    {save.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} {editing ? 'Save' : 'Add'}
                  </button>
                  <ReviewChangesButton request={request} onApply={() => save.mutate()} applyLabel={editing ? 'Save' : 'Add'} disabled={!chosen.length || save.isPending} />
                  <button onClick={close} className="btn-secondary text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => { setForm(EMPTY_BFD); setEditing(null); setShowAdd(true); }} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add BFD</button>
            )}
          </div>
        )}
        {configs.length === 0 ? <Empty text="BFD isn't set up on this device." /> : ros6 ? <KVTable rows={configs} /> : (
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className="table-header px-4 py-2.5 text-left">Interfaces</th>
                <th className="table-header px-4 py-2.5 text-left">Addresses</th>
                <th className="table-header px-4 py-2.5 text-left">Min Receive</th>
                <th className="table-header px-4 py-2.5 text-left">Min Send</th>
                <th className="table-header px-4 py-2.5 text-left">Multiplier</th>
                {canWrite && <th className="w-16" />}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {configs.map((c, i) => (
                  <tr key={c['.id'] || i} className={clsx('hover:bg-gray-50 dark:hover:bg-slate-700/30', c['disabled'] === 'true' && 'opacity-50')}>
                    <td className="px-4 py-2.5 font-mono text-gray-900 dark:text-white">{c['interfaces'] || '—'}{c['disabled'] === 'true' && <span className="ml-2 text-xs text-gray-400">disabled</span>}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['addresses'] || 'any'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['min-rx'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['min-tx'] || '—'}</td>
                    <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">{c['multiplier'] || '—'}</td>
                    {canWrite && <td className="px-4 py-2.5 whitespace-nowrap">
                      {c['.id'] && <button onClick={() => startEdit(c)} className="p-1 text-gray-400 hover:text-blue-500" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}
                      {c['.id'] && <button onClick={() => { if (confirm('Remove this BFD configuration?')) remove.mutate(c['.id']); }} className="p-1 text-gray-400 hover:text-red-500" title="Remove"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Sessions</h3>
        {sessions.length ? <KVTable rows={sessions} /> : <Empty text="No BFD sessions." />}
      </div>
    </div>
  );
}

// ─── Route Filters sub-tab ────────────────────────────────────────────────────
function RouteFiltersSubTab({ deviceId }: { deviceId: number }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing-filters', deviceId],
    queryFn: () => dApi.getRouteFilters(deviceId).then(r => r.data),
  });

  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ chain: '', action: 'accept', prefix: '', comment: '' });
  const [error, setError] = useState('');

  const addRequest = () => dApi.addFilterRule(deviceId, { ...form, prefix: form.prefix || undefined });
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['routing-filters', deviceId] }); setShowAdd(false); setForm({ chain: '', action: 'accept', prefix: '', comment: '' }); setError(''); },
    onError: (err: unknown) => setError(errMsg(err)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => dApi.removeFilterRule(deviceId, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['routing-filters', deviceId] }),
    onError: (err: unknown) => setError(errMsg(err)),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;

  const rules = (data?.rules as Record<string, string>[]) || [];

  return (
    <div className="space-y-4">
      {error && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{error}</div>}
      <SectionHeader title="Route Filter Rules" onRefresh={refetch} isFetching={isFetching} />

      {canWrite && (
        <div className="mb-3">
          {showAdd ? (
            <div className="card p-4 space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div><label className="label">Chain</label><input className="input" value={form.chain} onChange={e => setForm(f => ({ ...f, chain: e.target.value }))} placeholder="my-filter" /></div>
                <div><label className="label">Action</label>
                  <select className="input" value={form.action} onChange={e => setForm(f => ({ ...f, action: e.target.value }))}>
                    <option value="accept">accept</option>
                    <option value="reject">reject</option>
                    <option value="discard">discard</option>
                    <option value="return">return</option>
                  </select>
                </div>
                <div><label className="label">Prefix (optional)</label><input className="input font-mono" value={form.prefix} onChange={e => setForm(f => ({ ...f, prefix: e.target.value }))} placeholder="10.0.0.0/8" /></div>
                <div><label className="label">Comment</label><input className="input" value={form.comment} onChange={e => setForm(f => ({ ...f, comment: e.target.value }))} placeholder="Optional" /></div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => addMutation.mutate()} disabled={!form.chain || addMutation.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Add Rule
                </button>
                <ReviewChangesButton request={addRequest} onApply={() => addMutation.mutate()} applyLabel="Add Rule" disabled={!form.chain || addMutation.isPending} />
                <button onClick={() => setShowAdd(false)} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setShowAdd(true)} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Rule</button>
          )}
        </div>
      )}

      {rules.length === 0 ? <Empty text="No route filter rules." /> : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
              <th className="table-header px-4 py-2.5 text-left">#</th>
              <th className="table-header px-4 py-2.5 text-left">Chain</th>
              <th className="table-header px-4 py-2.5 text-left">Action</th>
              <th className="table-header px-4 py-2.5 text-left">Prefix / rule</th>
              <th className="table-header px-4 py-2.5 text-left">Comment</th>
              {canWrite && <th className="w-10" />}
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {rules.map((r, i) => (
                <tr key={r['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                  <td className="px-4 py-2.5 text-gray-400 dark:text-slate-500 text-xs">{i + 1}</td>
                  <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{r['chain'] || '—'}</td>
                  <td className="px-4 py-2.5">
                    <span className={clsx('text-xs font-medium', r['action'] === 'accept' ? 'text-green-600 dark:text-green-400' : 'text-red-500')}>
                      {r['action'] || '—'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-gray-500 dark:text-slate-400">{r['rule'] || r['prefix'] || r['dst-address'] || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-gray-400 dark:text-slate-500">{r['comment'] || ''}</td>
                  {canWrite && <td className="px-4 py-2.5">
                    {r['.id'] && <button onClick={() => { if (confirm('Remove filter rule?')) removeMutation.mutate(r['.id']); }} className="p-1 text-gray-400 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Routing Tables sub-tab ───────────────────────────────────────────────────
function TablesSubTab({ deviceId }: { deviceId: number }) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const { data: tables = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ['routing-tables', deviceId],
    queryFn: () => dApi.getRoutingTables(deviceId).then(r => r.data),
  });

  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: '', fib: false });
  const [error, setError] = useState('');

  const addRequest = () => dApi.addRoutingTable(deviceId, form);
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['routing-tables', deviceId] }); setShowAdd(false); setForm({ name: '', fib: false }); setError(''); },
    onError: (err: unknown) => setError(errMsg(err)),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => dApi.removeRoutingTable(deviceId, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['routing-tables', deviceId] }),
    onError: (err: unknown) => setError(errMsg(err)),
  });

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading…</div>;

  return (
    <div className="space-y-4">
      {error && <div className="flex items-center gap-2 text-sm text-red-500"><AlertCircle className="w-4 h-4" />{error}</div>}
      <SectionHeader title="Routing Tables" onRefresh={refetch} isFetching={isFetching} />

      {canWrite && (
        <div className="mb-3">
          {showAdd ? (
            <div className="card p-4 space-y-3">
              <div className="flex items-end gap-3">
                <div className="flex-1"><label className="label">Table Name</label><input className="input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="my-table" /></div>
                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300 mb-1 cursor-pointer">
                  <input type="checkbox" checked={form.fib} onChange={e => setForm(f => ({ ...f, fib: e.target.checked }))} className="rounded" />
                  FIB
                </label>
              </div>
              <div className="flex gap-2">
                <button onClick={() => addMutation.mutate()} disabled={!form.name || addMutation.isPending} className="btn-primary text-sm flex items-center gap-1.5">
                  {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Add Table
                </button>
                <ReviewChangesButton request={addRequest} onApply={() => addMutation.mutate()} applyLabel="Add Table" disabled={!form.name || addMutation.isPending} />
                <button onClick={() => setShowAdd(false)} className="btn-secondary text-sm">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setShowAdd(true)} className="btn-secondary flex items-center gap-1.5 text-sm"><Plus className="w-3.5 h-3.5" /> Add Table</button>
          )}
        </div>
      )}

      {tables.length === 0 ? <Empty text="No custom routing tables." /> : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
              <th className="table-header px-4 py-2.5 text-left">Name</th>
              <th className="table-header px-4 py-2.5 text-left">FIB</th>
              {canWrite && <th className="w-10" />}
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {tables.map((t, i) => (
                <tr key={t['.id'] || i} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                  <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">{t['name'] || '—'}</td>
                  <td className="px-4 py-2.5 text-gray-500 dark:text-slate-400">{t['fib'] === 'true' ? 'Yes' : 'No'}</td>
                  {canWrite && <td className="px-4 py-2.5">
                    {t['.id'] && <button onClick={() => { if (confirm(`Remove table "${t['name']}"?`)) removeMutation.mutate(t['.id']); }} className="p-1 text-gray-400 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Main RoutingTab with sub-tabs ────────────────────────────────────────────
export default function RoutingTab({ deviceId, deviceName, initialSubTab }: { deviceId: number; deviceName?: string; initialSubTab?: SubTab }) {
  const [activeSubTab, setActiveSubTab] = useState<SubTab>(initialSubTab ?? 'IPv4 Routes');

  return (
    <div className="space-y-4">
      {/* Sub-tab bar */}
      <div className="flex gap-1 border-b border-gray-200 dark:border-slate-700">
        {SUB_TABS.map(tab => (
          <button
            key={tab}
            onClick={() => setActiveSubTab(tab)}
            className={clsx(
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px',
              activeSubTab === tab
                ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
                : 'border-transparent text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-300'
            )}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Sub-tab content */}
      {activeSubTab === 'IPv4 Routes'   && <RoutesSubTab deviceId={deviceId} deviceName={deviceName} />}
      {activeSubTab === 'IPv6 Routes'   && <Ipv6RoutesSubTab deviceId={deviceId} deviceName={deviceName} />}
      {activeSubTab === 'WAN Failover'  && <WanFailoverSubTab deviceId={deviceId} deviceName={deviceName} />}
      {activeSubTab === 'Rules'         && <RoutingRulesSubTab deviceId={deviceId} deviceName={deviceName} />}
      {activeSubTab === 'VRFs'          && <VrfSubTab deviceId={deviceId} deviceName={deviceName} />}
      {activeSubTab === 'OSPF'          && <OspfSubTab deviceId={deviceId} />}
      {activeSubTab === 'IS-IS'         && <IsisSubTab deviceId={deviceId} />}
      {activeSubTab === 'BGP'           && <BgpSubTab deviceId={deviceId} />}
      {activeSubTab === 'BFD'           && <BfdSubTab deviceId={deviceId} />}
      {activeSubTab === 'Route Filters' && <RouteFilterEditor deviceId={deviceId} deviceName={deviceName} fallback={<RouteFiltersSubTab deviceId={deviceId} />} />}
      {activeSubTab === 'Tables'        && <TablesSubTab deviceId={deviceId} />}
    </div>
  );
}
