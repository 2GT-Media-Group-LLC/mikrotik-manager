import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, Link } from 'react-router-dom';
import {
  AppWindow, Film, Music, Users, MessageCircle, Video, Gamepad2, Cloud, Briefcase, Search, ShoppingCart,
  Download, Megaphone, Sparkles, Code, Building2, Home, HelpCircle, ChevronDown, ChevronRight, ArrowDown, ArrowUp,
  type LucideIcon,
} from 'lucide-react';
import clsx from 'clsx';
import { trafficApi, type AppCategory, type AppKind } from '../../services/api';
import { formatBytes } from '../../utils/formatBytes';
import { OwnerLine } from './DestinationsList';

/** An icon per category: brand logos aren't ours to use. */
const CATEGORY_ICON: Record<AppCategory, LucideIcon> = {
  video: Film, music: Music, social: Users, messaging: MessageCircle, calls: Video, gaming: Gamepad2,
  cloud: Cloud, productivity: Briefcase, search: Search, shopping: ShoppingCart, updates: Download,
  ads: Megaphone, ai: Sparkles, developer: Code, other: AppWindow,
};

export function appIcon(category: AppCategory | null, kind: AppKind): LucideIcon {
  if (category) return CATEGORY_ICON[category] ?? AppWindow;
  return kind === 'owner' ? Building2 : kind === 'local' ? Home : HelpCircle;
}

const KIND_NOTE: Partial<Record<AppKind, string>> = {
  owner: 'owner',
};

function clientLabel(c: { mac: string; custom_name: string | null; hostname: string | null; vendor: string | null }): string {
  if (c.mac === 'unknown') return 'Unattributed (local)';
  return c.custom_name || c.hostname || c.vendor || c.mac;
}

/** One application opened: who uses it and where it goes. */
function ApplicationDetail({ id, range }: { id: string; range: string }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'clients' | 'destinations'>('clients');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['traffic-application', id, range],
    queryFn: () => trafficApi.application(id, range).then((r) => r.data),
  });
  if (isLoading) return <div className="px-5 py-3 text-sm text-gray-400">Loading…</div>;
  if (isError || !data) return <div className="px-5 py-3 text-sm text-red-500">This couldn&apos;t be read right now.</div>;
  const max = Math.max(1, ...data.clients.map((c) => c.total_bytes));
  return (
    <div className="border-t border-gray-100 dark:border-slate-800 bg-gray-50/60 dark:bg-slate-900/40">
      <div className="px-5 pt-2 flex gap-1 text-xs" role="tablist">
        {(['clients', 'destinations'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={clsx('px-2.5 py-1 rounded', tab === t ? 'bg-indigo-500 text-white' : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700/40')}>
            {t === 'clients' ? `Who’s using it (${data.client_count})` : `Where it goes (${data.destinations.length})`}
          </button>
        ))}
      </div>
      {tab === 'clients' ? (
        <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
          {data.clients.map((c) => {
            const real = c.mac !== 'unknown';
            return (
              <div key={c.mac} onClick={() => real && navigate(`/clients/${encodeURIComponent(c.mac)}`)}
                className={clsx('px-5 py-1.5', real && 'cursor-pointer hover:bg-blue-50 dark:hover:bg-slate-700/40')}>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-gray-900 dark:text-white truncate flex-1">{clientLabel(c)}</span>
                  <span className="text-xs text-gray-500 dark:text-slate-400 w-12 text-right">{(c.share * 100).toFixed(1)}%</span>
                  <span className="text-sm font-medium text-gray-700 dark:text-slate-200 w-20 text-right">{formatBytes(c.total_bytes)}</span>
                </div>
                <div className="h-1 mt-1 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                  <div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.max(2, (c.total_bytes / max) * 100)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
          {data.destinations.map((d) => (
            <div key={d.remote} className="px-5 py-1.5 flex items-center gap-3">
              <div className="flex-1 min-w-0"><OwnerLine d={d} remote={d.remote} /></div>
              <span className="text-xs text-gray-400 dark:text-slate-500 flex-shrink-0">{d.client_count} client{d.client_count === 1 ? '' : 's'}</span>
              <span className="text-sm font-medium text-gray-700 dark:text-slate-200 w-20 text-right flex-shrink-0">{formatBytes(d.total_bytes)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Traffic by Application (#524 step 2): the services behind the busiest
 * destinations, named from the names clients looked up and who owns each
 * address. Best effort: RouterOS has no deep packet inspection.
 */
export default function ApplicationsCard({ range, className }: { range: string; className?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['traffic-applications', range],
    queryFn: () => trafficApi.applications(range).then((r) => r.data),
    refetchInterval: 60_000,
  });
  const apps = data?.applications ?? [];
  const max = Math.max(1, ...apps.map((a) => a.total_bytes));
  return (
    <div className={clsx('card overflow-hidden', className)}>
      <div className="px-5 py-3 border-b border-gray-200 dark:border-slate-700 flex items-center gap-2">
        <AppWindow className="w-4 h-4 text-indigo-500" />
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">Traffic by Application</h2>
        <span className="text-xs text-gray-400 dark:text-slate-500 ml-auto">Click one to see who used it</span>
      </div>
      {isLoading ? <div className="p-6 text-center text-sm text-gray-400">Loading…</div>
        : isError ? <div className="p-6 text-center text-sm text-red-500">Applications couldn&apos;t be read right now.</div>
        : apps.length === 0 ? <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">No destinations recorded in this range.</div>
        : (
          <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-[32rem] overflow-y-auto">
            {apps.map((a) => {
              const Icon = appIcon(a.category, a.kind);
              const isOpen = open === a.id;
              return (
                <div key={a.id}>
                  <button type="button" onClick={() => setOpen(isOpen ? null : a.id)} aria-expanded={isOpen}
                    className="w-full text-left px-5 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/40">
                    <div className="flex items-center gap-2">
                      {isOpen ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" /> : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
                      <Icon className={clsx('w-4 h-4 flex-shrink-0', a.kind === 'service' ? 'text-indigo-500' : 'text-gray-400')} />
                      <span className={clsx('text-sm truncate', a.kind === 'service' ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-600 dark:text-slate-300')}>{a.name}</span>
                      {KIND_NOTE[a.kind] && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400 flex-shrink-0"
                          title="No application matched; this is who owns the addresses">{KIND_NOTE[a.kind]}</span>
                      )}
                      <span className="ml-auto text-xs text-gray-400 dark:text-slate-500 flex-shrink-0">{a.client_count} client{a.client_count === 1 ? '' : 's'}</span>
                      <span className="text-xs text-gray-500 dark:text-slate-400 w-12 text-right flex-shrink-0">{(a.share * 100).toFixed(1)}%</span>
                      <span className="text-sm font-semibold text-gray-700 dark:text-slate-200 w-20 text-right flex-shrink-0">{formatBytes(a.total_bytes)}</span>
                    </div>
                    <div className="ml-[3.25rem] mt-1 h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                      <div className={clsx('h-full rounded-full', a.kind === 'service' ? 'bg-indigo-500' : 'bg-gray-400')}
                        style={{ width: `${Math.max(2, (a.total_bytes / max) * 100)}%` }} />
                    </div>
                    <div className="ml-[3.25rem] mt-0.5 flex gap-3 text-xs text-gray-400 dark:text-slate-500">
                      <span className="inline-flex items-center gap-0.5"><ArrowDown className="w-3 h-3" />{formatBytes(a.download_bytes)}</span>
                      <span className="inline-flex items-center gap-0.5"><ArrowUp className="w-3 h-3" />{formatBytes(a.upload_bytes)}</span>
                    </div>
                  </button>
                  {isOpen && <ApplicationDetail id={a.id} range={range} />}
                </div>
              );
            })}
            {(data?.other_bytes ?? 0) > 0 && (
              <div className="px-5 py-2 text-xs text-gray-400 dark:text-slate-500">
                Plus {formatBytes(data!.other_bytes)} to addresses not kept one by one.
              </div>
            )}
          </div>
        )}
      <div className="px-5 py-2 border-t border-gray-100 dark:border-slate-800 text-[11px] text-gray-400 dark:text-slate-500">
        Named from the DNS names clients looked up and who owns each address; RouterOS can&apos;t see inside connections.
        {data && !data.dns_configured && <> More is named with an AdGuard Home or Pi-hole source (<Link to="/settings?tab=dns" className="text-blue-500 hover:underline">Settings → DNS Query Log</Link>).</>}
      </div>
    </div>
  );
}
