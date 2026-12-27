import { useState, useEffect, useMemo } from 'react';
import LoadError from '../components/common/LoadError';
import BlockedClientsStrip from '../components/clients/BlockedClientsStrip';
import MissingIpHint from '../components/clients/MissingIpHint';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useFleetRefresh } from '../hooks/useFleetRefresh';
import {
  Wifi, Network, Users, X, Pencil, Trash2, ChevronUp, ChevronDown, ChevronsUpDown, ListChecks,
  ChevronLeft, ChevronRight, RefreshCw, WifiOff, KeyRound,
} from 'lucide-react';
import { vpnServiceLabel, sessionClientKind } from '../utils/vpnClient';
import { disconnectClient } from '../utils/disconnectClient';
import { CATEGORY_META } from '../utils/clientCategories';
import { RSSI_ZONES } from '../utils/wifiChannels';
import { clientsApi, devicesApi, unifiApi } from '../services/api';
import type { Client } from '../types';
import { useCanWrite } from '../hooks/useCanWrite';
import { formatDistanceToNow } from 'date-fns';
import { useThemeStore } from '../store/themeStore';
import clsx from 'clsx';
import { FilterBar, FilterSearch, FilterSelect, FilterSegment, FilterDivider } from '../components/common/FilterBar';
import { formatRate, formatRatePair } from '../utils/wifiRate';
import ClientAddressLists from '../components/clients/ClientAddressLists';
import DevicePicker from '../components/common/DevicePicker';
import ColumnPicker from '../components/devices/ColumnPicker';
import { CLIENT_COLUMNS, clientColumnsFor, loadClientColumnPrefs, saveClientColumnPrefs, type ClientColumnId } from '../utils/clientColumns';
import type { ColumnPrefs } from '../utils/columnPrefs';
import { useColumnResize } from '../hooks/useColumnResize';


const REFRESH_OPTIONS = [
  { label: 'Not Updating', value: null },
  { label: '30 seconds',   value: 30_000 },
  { label: '1 minute',     value: 60_000 },
  { label: '3 minutes',    value: 180_000 },
] as const;

const STORAGE_KEY = 'clients-refresh-interval';

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const PAGE_SIZE_KEY = 'clients-page-size';
const INFRA_KEY = 'mtm.clients.showNetworkDevices';

function readStoredPageSize(): number {
  const n = Number(localStorage.getItem(PAGE_SIZE_KEY));
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(n) ? n : 50;
}

// Build a compact list of page numbers (1-based) with ellipses, always keeping
// the first, last, current page and its immediate neighbours visible.
function getPageList(current0: number, totalPages: number): (number | 'ellipsis')[] {
  const cur = current0 + 1;
  const wanted = new Set<number>([1, totalPages]);
  for (let i = cur - 1; i <= cur + 1; i++) {
    if (i >= 1 && i <= totalPages) wanted.add(i);
  }
  const sorted = Array.from(wanted).sort((a, b) => a - b);
  const out: (number | 'ellipsis')[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push('ellipsis');
    out.push(p);
    prev = p;
  }
  return out;
}

function CategoryIcon({ category }: { category?: string }) {
  const meta = category && category !== 'unknown' ? CATEGORY_META[category] : undefined;
  if (!meta) return null;
  const Icon = meta.icon;
  return (
    <span title={meta.label} className="flex-shrink-0 text-gray-400 dark:text-slate-500">
      <Icon className="w-3.5 h-3.5" />
    </span>
  );
}

function signalLabel(dbm: number): string {
  if (dbm >= -55) return 'Excellent';
  if (dbm >= -65) return 'Good';
  if (dbm >= -75) return 'Fair';
  return 'Poor';
}

function signalColor(dbm: number): string {
  if (dbm >= -55) return 'text-green-600 dark:text-green-400';
  if (dbm >= -65) return 'text-lime-600 dark:text-lime-400';
  if (dbm >= -75) return 'text-yellow-600 dark:text-yellow-400';
  return 'text-red-500 dark:text-red-400';
}

function formatDataBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function readStoredInterval(): number | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === 'null') return null;
  const n = Number(raw);
  return REFRESH_OPTIONS.some((o) => o.value === n) ? n : 30_000;
}

function ClientModal({
  client,
  onClose,
}: {
  client: Client;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(client.custom_name || '');

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: () => clientsApi.updateHostname(client.mac_address, name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      onClose();
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">Edit Client</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-sm text-gray-500 dark:text-slate-400 mb-4">
          <div className="flex justify-between">
            <span>MAC</span>
            <span className="font-mono text-gray-800 dark:text-white">{client.mac_address}</span>
          </div>
          {client.vendor && (
            <div className="flex justify-between">
              <span>Vendor</span>
              <span className="text-gray-800 dark:text-white">{client.vendor}</span>
            </div>
          )}
          {client.ip_address && (
            <div className="flex justify-between">
              <span>IP</span>
              <span className="font-mono text-gray-800 dark:text-white">{client.ip_address}</span>
            </div>
          )}
          {client.interface_name && (
            <div className="flex justify-between">
              <span>Port</span>
              <span className="font-mono text-gray-800 dark:text-white">{client.interface_name}</span>
            </div>
          )}
          {client.hostname && (
            <div className="flex justify-between">
              <span>Discovered Hostname</span>
              <span className="font-mono text-gray-800 dark:text-white">{client.hostname}</span>
            </div>
          )}
        </div>

        <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">
          Custom Name
        </label>
        <input
          type="text"
          className="input w-full mb-1"
          placeholder={client.hostname || 'e.g. Office Printer'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') mutation.mutate(); }}
          autoFocus
        />
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-4">
          Overrides the auto-discovered hostname. Persists even when the client is offline.
        </p>

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="btn-secondary">Cancel</button>
          <button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
            className="btn-primary"
          >
            {mutation.isPending ? 'Saving…' : 'Save'}
          </button>
        </div>
        {mutation.isError && (
          <p className="mt-2 text-xs text-red-500">Failed to save name.</p>
        )}
      </div>
    </div>
  );
}

/** Each Clients column's cell style, as it was before columns could be hidden (#336). */
const CELL_CLASS: Record<ClientColumnId, string> = {
  host: 'px-4 py-2.5',
  ip: 'px-4 py-2.5 font-mono text-gray-600 dark:text-slate-400 truncate',
  ssid: 'px-4 py-2.5 text-xs text-gray-600 dark:text-slate-400 truncate',
  signal: 'px-4 py-2.5 text-xs whitespace-nowrap',
  rate: 'px-4 py-2.5 text-xs whitespace-nowrap text-gray-600 dark:text-slate-400',
  type: 'px-4 py-2.5',
  port: 'px-4 py-2.5 font-mono text-xs text-gray-500 dark:text-slate-400 truncate',
  vlan: 'px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400',
  device: 'px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400 truncate',
  data: 'px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400 whitespace-nowrap',
  seen: 'px-4 py-2.5 text-xs text-gray-400 dark:text-slate-500',
  active: 'px-4 py-2.5 text-center',
};

export default function ClientsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const compact = useThemeStore((st) => st.density) === 'compact';
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  // Wired/wireless filter lives in the URL (?type=wireless) so the sidebar and
  // the legacy /wireless/clients route can deep-link to a pre-filtered view.
  const [searchParams, setSearchParams] = useSearchParams();
  const rawType = searchParams.get('type');
  const typeFilter: 'wired' | 'wireless' | 'vpn' | null =
    rawType === 'wired' || rawType === 'wireless' || rawType === 'vpn' ? rawType : null;
  const setTypeFilter = (t: 'wired' | 'wireless' | 'vpn' | null) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (t) next.set('type', t); else next.delete('type');
      return next;
    }, { replace: true });
    setPage(0);
  };
  const isWireless = typeFilter === 'wireless';
  // Filtered to wired, every row is wired: no Type column (#222).
  const isWired = typeFilter === 'wired';
  // Hidden and resized columns, remembered in this browser (#336).
  const [colPrefs, setColPrefs] = useState<ColumnPrefs<ClientColumnId>>(loadClientColumnPrefs);
  useEffect(() => { saveClientColumnPrefs(colPrefs); }, [colPrefs]);
  const { startResize, resetWidth } = useColumnResize(setColPrefs);
  const shownCols = clientColumnsFor(colPrefs, isWireless ? 'wireless' : isWired ? 'wired' : 'all', showAll);

  // VLAN and signal-range filters live in the URL alongside type, so the AP
  // Deployment Density chart can hand off the band the user clicked (#99) and any
  // filtered view stays shareable (#100).
  const urlNum = (k: string): number | undefined => {
    const v = searchParams.get(k);
    if (v == null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const vlanFilter = urlNum('vlan');
  const signalMin = urlNum('smin');
  const signalMax = urlNum('smax');
  const setUrlFilter = (patch: Record<string, string | null>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v == null || v === '') next.delete(k); else next.set(k, v);
      }
      return next;
    }, { replace: true });
    setPage(0);
  };
  // The device clients are connected to (#222).
  const deviceFilter = urlNum('device');
  const activeFilterCount = [vlanFilter, signalMin ?? signalMax, deviceFilter].filter(v => v !== undefined).length;
  const [page, setPage] = useState(0);
  // Firewall address lists for one client (#145).
  const [listsFor, setListsFor] = useState<Client | null>(null);
  // Result of disconnecting a wireless client from its access point (#338).
  const [kickNote, setKickNote] = useState<{ ok: boolean; message: string } | null>(null);
  const kickClient = async (client: Client) => {
    const r = await disconnectClient(client.mac_address, client.custom_name || client.hostname || client.mac_address, client.device_name);
    if (!r) return;
    setKickNote(r);
    if (r.ok) queryClient.invalidateQueries({ queryKey: ['clients'] });
  };
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [sortCol, setSortCol] = useState<string>('last_seen');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [refreshInterval, setRefreshInterval] = useState<number | null>(readStoredInterval);
  const [pageSize, setPageSize] = useState(readStoredPageSize);

  const handleIntervalChange = (val: number | null) => {
    setRefreshInterval(val);
    localStorage.setItem(STORAGE_KEY, String(val));
  };

  const handlePageSizeChange = (n: number) => {
    setPageSize(n);
    setPage(0);
    localStorage.setItem(PAGE_SIZE_KEY, String(n));
  };

  // Sorting is server-side (across the whole dataset, not just the current
  // page), so changing the sort returns to page 1 and refetches.
  const toggleSort = (col: string) => {
    if (sortCol === col) setSortDir((d) => d === 'asc' ? 'desc' : 'asc');
    // Signal is dBm: the first click shows the strongest first, which is what
    // someone sorting by signal is almost always looking for.
    else { setSortCol(col); setSortDir(col === 'signal_strength' ? 'desc' : 'asc'); }
    setPage(0);
  };

  // Managed devices' own MACs and VRRP MACs are left out unless asked for (#363).
  const [showInfra, setShowInfra] = useState(() => localStorage.getItem(INFRA_KEY) === '1');
  const toggleInfra = () => setShowInfra((v) => { localStorage.setItem(INFRA_KEY, v ? '0' : '1'); setPage(0); return !v; });
  const { data: unifiConsoles = [] } = useQuery({
    queryKey: ['unifi-consoles'], queryFn: () => unifiApi.consoles().then((r) => r.data), staleTime: 300_000,
  });
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['clients', { search, showAll, typeFilter, vlanFilter, deviceFilter, signalMin, signalMax, page, pageSize, sortCol, sortDir, showInfra }],
    queryFn: () =>
      clientsApi
        .list({
          search: search || undefined,
          active: showAll ? undefined : true,
          client_type: typeFilter ?? undefined,
          vlan_id: vlanFilter,
          deviceId: deviceFilter,
          signal_min: signalMin,
          signal_max: signalMax,
          limit: pageSize, offset: page * pageSize, sort: sortCol, dir: sortDir,
          infra: showInfra ? 'show' : undefined,
        })
        .then((r) => r.data),
    refetchInterval: refreshInterval ?? false,
    // Keep the current rows on screen while a sort/page/search refetch is in
    // flight so the table doesn't blank out and jump.
    placeholderData: keepPreviousData,
  });
  // Refresh asks the devices in view for a fresh poll, then reads again as it lands.
  const { refresh, refreshing } = useFleetRefresh(['fast'], refetch);

  // Devices clients can be connected to, for the device filter (#222).
  const { data: allDevices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then((r) => r.data),
    staleTime: 60_000,
  });
  const deviceOptions = useMemo(() => [...allDevices].sort((a, b) => a.name.localeCompare(b.name)), [allDevices]);

  // Offer only VLANs the fleet actually uses, so the list never presents a
  // choice that would return nothing.
  // From the server's list of VLANs across all matching clients, not just the
  // rows on this page (outside review U14).
  const vlanOptions = useMemo(() => {
    const seen = new Set<number>(data?.vlans ?? []);
    for (const c of (data?.clients ?? [])) if (c.vlan_id != null) seen.add(c.vlan_id);
    if (vlanFilter != null) seen.add(vlanFilter);   // keep the active choice selectable
    return [...seen].sort((a, b) => a - b);
  }, [data, vlanFilter]);

  // A page past the end (rows purged, or a filter shrank the list) used to
  // leave an empty table with no way back but the pager (U14).
  useEffect(() => {
    if (!data || page === 0) return;
    const last = Math.max(0, Math.ceil((data.total ?? 0) / pageSize) - 1);
    if (page > last) setPage(last);
  }, [data, page, pageSize]);

  const [purgeResult, setPurgeResult] = useState('');
  const purgeMutation = useMutation({
    mutationFn: () => clientsApi.purgeStale(),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      setPurgeResult(r.data.message);
      setTimeout(() => setPurgeResult(''), 5000);
    },
  });

  // Server returns rows already sorted + paginated for the active sort column.
  const clients = data?.clients ?? [];
  const total = data?.total ?? 0;

  return (
    <div className="space-y-4">
      {listsFor?.ip_address && (
        <ClientAddressLists address={listsFor.ip_address} defaultDeviceId={listsFor.device_id}
          clientName={listsFor.custom_name || listsFor.hostname || listsFor.mac_address} onClose={() => setListsFor(null)} />
      )}
      {editingClient && (
        <ClientModal client={editingClient} onClose={() => setEditingClient(null)} />
      )}

      {/* Title row with the page's actions; filters below in the shared bar,
          the same as on Devices (#222). */}
      <div className="flex items-center gap-2 flex-wrap">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">
          Clients
          {total > 0 && (
            <span className="ml-2 text-sm font-normal text-gray-500 dark:text-slate-400">
              ({total} {showAll ? 'total' : 'online'})
            </span>
          )}
        </h1>
        <div className="ml-auto flex items-center gap-2">
          {purgeResult && <span className="text-xs text-green-600 dark:text-green-400">{purgeResult}</span>}
          {canWrite && (
            <button
              onClick={() => {
                if (confirm('Purge all inactive clients older than the configured retention period?')) {
                  purgeMutation.mutate();
                }
              }}
              disabled={purgeMutation.isPending}
              className="btn-secondary flex items-center gap-1.5 text-[12px] py-[6px]"
              title="Delete inactive client records older than the retention period (set in Settings)"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Purge stale
            </button>
          )}
          <button
            onClick={() => void refresh()}
            disabled={isFetching || refreshing}
            className="btn-secondary flex items-center gap-1.5 text-[12px] py-[6px] disabled:opacity-60"
          >
            <RefreshCw className={clsx('w-3.5 h-3.5', (isFetching || refreshing) && 'animate-spin')} />
            Refresh
          </button>
          <select
            value={String(refreshInterval)}
            onChange={(e) => {
              const raw = e.target.value;
              handleIntervalChange(raw === 'null' ? null : Number(raw));
            }}
            title="Refresh automatically"
            aria-label="Refresh automatically"
            className="text-[12px] rounded-lg border border-line bg-surface-2 text-ink px-2 py-[6px] focus:outline-none focus:ring-2 focus:ring-accent"
          >
            {REFRESH_OPTIONS.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <BlockedClientsStrip />
      <MissingIpHint />

      <FilterBar>
        <FilterSearch value={search} onChange={(v) => { setSearch(v); setPage(0); }} placeholder="Search hostname, MAC, IP, or vendor…" />
        {/* Signal band — the same buckets the AP density chart clusters by, which
            is what lets that chart link straight here (#99). First after the
            search, so the rest of the row doesn't move when it appears (#222). */}
        {isWireless && (
          <FilterSelect
            value={signalMin != null || signalMax != null ? `${signalMin ?? ''}:${signalMax ?? ''}` : ''}
            onChange={(v) => {
              const [lo, hi] = v.split(':');
              setUrlFilter({ smin: lo || null, smax: hi || null });
            }}
            title="Signal"
          >
            <option value="">Any signal</option>
            {RSSI_ZONES.map(z => (
              <option key={z.label} value={`${z.min}:${z.max}`}>
                {z.label} ({z.min} to {z.max} dBm)
              </option>
            ))}
          </FilterSelect>
        )}
        <FilterSegment
          options={[{ value: 'online', label: 'online' }, { value: 'all', label: 'all' }]}
          value={showAll ? 'all' : 'online'}
          onChange={(v) => { setShowAll(v === 'all'); setPage(0); }}
        />
        <FilterDivider />
        <FilterSegment
          options={[{ value: '', label: 'any type' }, { value: 'wired', label: 'wired' }, { value: 'wireless', label: 'wireless' }, { value: 'vpn', label: 'VPN' }]}
          value={typeFilter ?? ''}
          onChange={(v) => setTypeFilter((v || null) as 'wired' | 'wireless' | 'vpn' | null)}
        />
        <DevicePicker
          variant="filter" title="Connected to" emptyLabel="All devices" devices={deviceOptions}
          value={deviceFilter ?? null}
          onChange={(id) => setUrlFilter({ device: id == null ? null : String(id) })}
        />
        {/* VLAN filter — populated from what the fleet actually uses, so the
            operator picks a real VLAN rather than guessing an id (#100). */}
        {vlanOptions.length > 0 && (
          <FilterSelect value={vlanFilter != null ? String(vlanFilter) : ''} onChange={(v) => setUrlFilter({ vlan: v || null })} title="VLAN">
            <option value="">All VLANs</option>
            {vlanOptions.map(v => <option key={v} value={v}>VLAN {v}</option>)}
          </FilterSelect>
        )}
        {activeFilterCount > 0 && (
          <button
            onClick={() => setUrlFilter({ vlan: null, smin: null, smax: null, device: null })}
            className="mono text-[11.5px] px-[8px] py-[4px] rounded-[5px]"
            style={{ color: 'var(--ink-3)' }}
          >
            clear {activeFilterCount} filter{activeFilterCount !== 1 ? 's' : ''}
          </button>
        )}
        {(data?.unifi_only ?? 0) > 0 && (
          <Link to={unifiConsoles.length === 1 ? `/unifi-consoles/${unifiConsoles[0].id}` : '/devices'} className="mono text-[11.5px] px-[8px] py-[4px] rounded-[5px] hover:underline" style={{ color: 'var(--ink-3)' }}
            title="Clients a UniFi console reports that no MikroTik device sees: listed on the console's page">
            {data!.unifi_only} more only UniFi sees
          </Link>
        )}
        {(showInfra || (data?.network_device_macs ?? 0) > 0) && (
          <button onClick={toggleInfra} className="mono text-[11.5px] px-[8px] py-[4px] rounded-[5px]" style={{ color: 'var(--ink-3)' }}
            title="MAC addresses of your managed devices, of other switches, gateways and access points, and of VRRP, which other devices learn but aren't clients">
            {showInfra
              ? 'hide network devices'
              : `${data?.network_device_macs} network device MAC${data?.network_device_macs === 1 ? '' : 's'} hidden · show`}
          </button>
        )}
        <div className="ml-auto"><ColumnPicker prefs={colPrefs} onChange={setColPrefs} columns={CLIENT_COLUMNS} /></div>
      </FilterBar>

      {isLoading ? (
        <div className="flex items-center justify-center h-48 text-gray-400">Loading...</div>
      ) : isError && clients.length === 0 ? (
        <div className="card"><LoadError what="clients" error={error} /></div>
      ) : clients.length === 0 ? (
        <div className="card p-12 flex flex-col items-center gap-3 text-center">
          <Users className="w-12 h-12 text-gray-300 dark:text-slate-600" />
          <p className="text-gray-500 dark:text-slate-400">
            {showAll ? 'No clients found' : 'No active clients detected'}
          </p>
        </div>
      ) : (
        <>
          <div className="card overflow-hidden">
            {kickNote && (
              <div role="status" className={clsx('flex items-center gap-2 px-4 py-2 text-xs border-b',
                kickNote.ok ? 'text-green-700 dark:text-green-400 border-green-200 dark:border-green-900 bg-green-50 dark:bg-green-900/20'
                  : 'text-red-700 dark:text-red-400 border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/20')}>
                <span className="flex-1">{kickNote.message}</span>
                <button type="button" onClick={() => setKickNote(null)} className="opacity-60 hover:opacity-100" aria-label="Dismiss"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}
            <div className="overflow-x-auto">
            {/* A floor on the width, so a narrow window scrolls sideways rather than
                cutting addresses off; the IP column is sized for a full IPv4 address (#336). */}
            <table className="w-full min-w-[1100px] text-sm table-fixed">
              <colgroup>
                {shownCols.map((c) => {
                  const w = colPrefs.widths[c.id] ?? c.width;
                  return <col key={c.id} style={w ? { width: `${w}px` } : undefined} />;
                })}
              </colgroup>
              <thead>
                <tr className="border-b border-gray-200 dark:border-slate-700">
                  {shownCols.map((c) => (
                    <th
                      key={c.id}
                      className={clsx('table-header px-4 py-2.5 select-none whitespace-nowrap relative', c.sortCol && 'cursor-pointer', c.id === 'active' ? 'text-center' : 'text-left')}
                      onClick={c.sortCol ? () => toggleSort(c.sortCol!) : undefined}
                    >
                      <span className="inline-flex items-center gap-1">
                        {c.label}
                        {c.sortCol && (sortCol === c.sortCol ? (
                          sortDir === 'asc'
                            ? <ChevronUp className="w-3 h-3 text-blue-500" />
                            : <ChevronDown className="w-3 h-3 text-blue-500" />
                        ) : (
                          <ChevronsUpDown className="w-3 h-3 text-gray-300 dark:text-slate-600" />
                        ))}
                      </span>
                      {/* Drag to resize, double-click to reset this column (#336). */}
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize ${c.label} column`}
                        title="Drag to resize; double-click to reset"
                        onMouseDown={(e) => startResize(e, c.id)}
                        onDoubleClick={() => resetWidth(c.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute top-0 right-0 h-full w-[6px] cursor-col-resize"
                        style={{ borderRight: colPrefs.widths[c.id] ? '2px solid var(--line)' : undefined }}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                {clients.map((client) => {
                  // Where a UniFi console sees it (1.2), and so wired or Wi-Fi by its word.
                  // UniFi knows a client's AP, and a wired one's UniFi switch; a wired client it puts on
                  // the gateway is behind something it can't see, where MTM's own switch and port say more.
                  const unifi = client.unifi?.device_name && !(client.unifi.wired && client.unifi.role === 'gateway' && client.device_name)
                    ? client.unifi : null;
                  const kind = client.client_type === 'vpn' || !unifi ? client.client_type : unifi.wired ? 'wired' : 'wireless';
                  const cell: Record<ClientColumnId, React.ReactNode> = {
                    host: (<>
                      <div className="flex items-center gap-1.5 min-w-0">
                        {client.client_type === 'vpn'
                          ? <span title={sessionClientKind(client.vpn?.service)} className="flex-shrink-0"><KeyRound className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" /></span>
                          : <CategoryIcon category={client.device_category} />}
                        <button
                          onClick={() => navigate(`/clients/${encodeURIComponent(client.mac_address)}`)}
                          className="font-medium text-blue-600 dark:text-blue-400 hover:underline text-left truncate"
                          title={client.custom_name || client.hostname || undefined}
                        >
                          {client.custom_name || client.hostname || (
                            <span className="text-gray-400 dark:text-slate-500 italic">No hostname</span>
                          )}
                        </button>
                        {client.custom_name && (
                          <span className="text-xs text-blue-500 dark:text-blue-400 ml-1 flex-shrink-0">custom</span>
                        )}
                        {canWrite && (
                          <button
                            onClick={(e) => { e.stopPropagation(); setEditingClient(client); }}
                            className="p-0.5 rounded hover:bg-gray-100 dark:hover:bg-slate-700 flex-shrink-0"
                            title="Edit name"
                          >
                            <Pencil className="w-3 h-3 text-gray-300 dark:text-slate-600 hover:text-gray-500 dark:hover:text-slate-400" />
                          </button>
                        )}
                        {canWrite && client.ip_address && (
                          <button
                            onClick={(e) => { e.stopPropagation(); setListsFor(client); }}
                            className="p-0.5 rounded hover:bg-gray-100 dark:hover:bg-slate-700 flex-shrink-0"
                            title="Firewall address lists for this client's address"
                          >
                            <ListChecks className="w-3 h-3 text-gray-300 dark:text-slate-600 hover:text-gray-500 dark:hover:text-slate-400" />
                          </button>
                        )}
                        {canWrite && client.client_type === 'wireless' && client.active && (
                          <button
                            onClick={(e) => { e.stopPropagation(); void kickClient(client); }}
                            className="p-0.5 rounded hover:bg-gray-100 dark:hover:bg-slate-700 flex-shrink-0"
                            title="Disconnect from the access point (it normally reconnects within seconds)"
                            aria-label="Disconnect from the access point"
                          >
                            <WifiOff className="w-3 h-3 text-gray-300 dark:text-slate-600 hover:text-amber-500 dark:hover:text-amber-400" />
                          </button>
                        )}
                      </div>
                      {client.client_type === 'vpn' ? (
                        // A VPN user has no MAC: what the VPN server says instead.
                        <div className="text-xs text-gray-400 dark:text-slate-500 truncate">
                          {sessionClientKind(client.vpn?.service)}{client.vpn && client.vpn.service !== 'pppoe' ? ` · ${vpnServiceLabel(client.vpn.service)}` : ''}{client.vpn?.remote ? ` from ${client.vpn.remote}` : ''}
                        </div>
                      ) : compact ? (
                        // Compact rows: MAC and vendor share one line, the vendor cut short.
                        <div className="text-xs text-gray-400 dark:text-slate-500 truncate" title={client.vendor ?? undefined}>
                          <span className="font-mono">{client.mac_address}</span>
                          {client.vendor && <> · {client.vendor}</>}
                        </div>
                      ) : (<>
                        {client.vendor && (
                          <div className="text-xs text-gray-400 dark:text-slate-500 truncate" title={client.vendor}>{client.vendor}</div>
                        )}
                        <div className="text-xs font-mono text-gray-400 dark:text-slate-500 truncate">
                          {client.mac_address}
                        </div>
                      </>)}
                    </>),
                    ip: client.ip_address || '—',
                    ssid: (client as Client & { ssid?: string }).ssid || '—',
                    signal: client.signal_strength != null ? (
                      <span className={clsx('font-medium', signalColor(client.signal_strength))}>
                        {client.signal_strength} dBm
                        <span className="ml-1 font-normal opacity-75">({signalLabel(client.signal_strength)})</span>
                      </span>
                    ) : (
                      <span className="text-gray-400 dark:text-slate-500">—</span>
                    ),
                    rate: formatRatePair(client.tx_rate_bps, client.rx_rate_bps) ? (
                      <>
                        <div>TX {formatRate(client.tx_rate_bps) ?? '—'}</div>
                        <div>RX {formatRate(client.rx_rate_bps) ?? '—'}</div>
                      </>
                    ) : <span className="text-gray-400 dark:text-slate-500">—</span>,
                    type: (
                      <span
                        className={clsx(
                          'inline-flex items-center gap-1 text-xs font-medium',
                          kind === 'wireless'
                            ? 'text-purple-600 dark:text-purple-400'
                            : client.client_type === 'vpn'
                              ? 'text-teal-600 dark:text-teal-400'
                              : 'text-blue-600 dark:text-blue-400'
                        )}
                      >
                        {kind === 'wireless' ? (
                          <Wifi className="w-3 h-3" />
                        ) : client.client_type === 'vpn' ? (
                          <KeyRound className="w-3 h-3" />
                        ) : (
                          <Network className="w-3 h-3" />
                        )}
                        {client.client_type === 'vpn' ? (client.vpn?.service === 'pppoe' ? 'PPPoE' : `VPN${client.vpn ? ` · ${vpnServiceLabel(client.vpn.service)}` : ''}`) : kind}
                        {client.signal_strength != null && (
                          <span className="text-gray-400 ml-1 whitespace-nowrap">({client.signal_strength} dBm)</span>
                        )}
                      </span>
                    ),
                    // On a UniFi access point: Wi-Fi there, whatever port a MikroTik hears it on.
                    port: unifi && !unifi.wired ? 'Wi-Fi' : client.interface_name || '—',
                    vlan: client.vlan_id != null
                      ? <span className="px-1.5 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded font-mono">{client.vlan_id}</span>
                      : '—',
                    device: unifi ? (
                      <span>{unifi.device_name}<span className="ml-1 text-[10px] text-gray-400 dark:text-slate-500">UniFi</span></span>
                    ) : client.device_name || '—',
                    data: client.traffic_today_bytes ? formatDataBytes(client.traffic_today_bytes) : '—',
                    seen: client.last_seen
                      ? formatDistanceToNow(new Date(client.last_seen), { addSuffix: true })
                      : '—',
                    active: (
                      <span
                        className={clsx(
                          'w-2 h-2 rounded-full inline-block',
                          client.active ? 'bg-green-500' : 'bg-gray-300 dark:bg-slate-600'
                        )}
                      />
                    ),
                  };
                  // Hover shows the whole of a cell a narrow column cuts off.
                  const title: Partial<Record<ClientColumnId, string | undefined>> = {
                    ip: client.ip_address || undefined,
                    ssid: (client as Client & { ssid?: string }).ssid || undefined,
                    port: client.interface_name || undefined,
                    device: unifi ? `On ${unifi.device_name}, by its UniFi console${client.device_name ? `; ${client.device_name} hears it${client.interface_name ? ` on ${client.interface_name}` : ''}` : ''}` : client.device_name || undefined,
                    rate: 'Link rate from the access point\'s side: TX is towards the client, RX from it',
                  };
                  return (
                    <tr key={client.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/30">
                      {shownCols.map((c) => (
                        <td key={c.id} className={CELL_CLASS[c.id]} title={title[c.id]}>{cell[c.id]}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>

          {/* Pagination */}
          {total > 0 && (() => {
            const totalPages = Math.max(1, Math.ceil(total / pageSize));
            return (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-sm">
                {/* Entries-per-page + range summary */}
                <div className="flex items-center gap-2 text-gray-500 dark:text-slate-400">
                  <span>Show</span>
                  <select
                    value={pageSize}
                    onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                    className="text-sm rounded-lg border border-line bg-surface-2 text-ink px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-accent"
                  >
                    {PAGE_SIZE_OPTIONS.map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                  <span>entries</span>
                  <span className="ml-1 hidden sm:inline">
                    ({page * pageSize + 1}–{Math.min((page + 1) * pageSize, total)} of {total})
                  </span>
                </div>

                {/* Numbered page selection */}
                {totalPages > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      disabled={page === 0}
                      aria-label="Previous page"
                      className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    {getPageList(page, totalPages).map((item, i) =>
                      item === 'ellipsis' ? (
                        <span key={`e${i}`} className="px-1.5 text-gray-400 dark:text-slate-500 select-none">…</span>
                      ) : (
                        <button
                          key={item}
                          onClick={() => setPage(item - 1)}
                          aria-current={item - 1 === page ? 'page' : undefined}
                          className={clsx(
                            'inline-flex items-center justify-center min-w-[2rem] h-8 px-2 rounded-lg text-sm font-medium transition-colors',
                            item - 1 === page
                              ? 'bg-blue-600 text-white shadow-sm'
                              : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700'
                          )}
                        >
                          {item}
                        </button>
                      )
                    )}
                    <button
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      disabled={page >= totalPages - 1}
                      aria-label="Next page"
                      className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
