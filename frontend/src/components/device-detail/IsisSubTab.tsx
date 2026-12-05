import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import { routingApi, type IsisLsp, type IsisReach } from '../../services/api';

/**
 * IS-IS on one device (#564), read-only: its instances, the interfaces it
 * runs on, its adjacencies (named as managed devices where the neighbour's
 * MAC is one) and the link-state database, each LSP opening to the
 * neighbours and prefixes it advertises.
 */

const Empty = ({ text }: { text: string }) => (
  <div className="card p-6 text-center text-sm text-gray-400 dark:text-slate-500">{text}</div>
);
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
            {head.map((h) => <th key={h} className="table-header px-4 py-2.5 text-left">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">{children}</tbody>
      </table>
    </div>
  );
}
const Td = ({ children, mono = true }: { children: React.ReactNode; mono?: boolean }) => (
  <td className={clsx('px-4 py-2.5 text-xs text-gray-700 dark:text-slate-300', mono && 'font-mono')}>{children}</td>
);

/** "l1.metric=10, l2.metric=20" for whichever levels are set. */
const perLevel = (r: Record<string, string>, field: string) =>
  ['l1', 'l2'].filter((l) => r[`${l}.${field}`] !== undefined).map((l) => `${l.toUpperCase()} ${r[`${l}.${field}`]}`).join(' · ') || '—';

function ReachList({ title, items }: { title: string; items: IsisReach[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-1">{title} ({items.length})</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((r) => (
          <span key={r.target} className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-300">
            {r.target}{r.metric != null && <span className="text-gray-400 dark:text-slate-500"> · {r.metric}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function IsisSubTab({ deviceId }: { deviceId: number }) {
  const { data, isLoading, refetch, isFetching, error } = useQuery({
    queryKey: ['routing-isis', deviceId],
    queryFn: () => routingApi.isis(deviceId).then((r) => r.data),
  });
  // The stored adjacencies name a neighbour that is a managed device.
  const { data: peers = [] } = useQuery({
    queryKey: ['routing-peers', deviceId],
    queryFn: () => routingApi.peers(deviceId).then((r) => r.data),
  });
  const [open, setOpen] = useState<Set<string>>(new Set());

  if (isLoading) return <div className="flex justify-center py-8"><RefreshCw className="w-5 h-5 animate-spin text-gray-400" /></div>;
  if (error || !data) return <Empty text="Couldn't read IS-IS from the device." />;
  if (!data.supported) return <Empty text="IS-IS needs RouterOS 7.13 or later." />;

  const managed = new Map(peers.filter((p) => p.protocol === 'isis' && p.neighbor_device_name)
    .map((p) => [p.remote_id ?? '', { id: p.neighbor_device_id, name: p.neighbor_device_name }]));
  const ownIds = new Set(data.instances.map((i) => i['system-id']).filter(Boolean));
  const who = (systemId: string) => ownIds.has(systemId) ? 'this router' : managed.get(systemId)?.name ?? null;
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-500 dark:text-slate-400">Read from the device now. Set IS-IS up in WinBox or the terminal.</p>
        <button onClick={() => refetch()} className="btn-secondary flex items-center gap-1.5 text-xs" disabled={isFetching}>
          <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} /> Refresh
        </button>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Instances</h3>
        {data.instances.length === 0 ? <Empty text="No IS-IS instances." /> : (
          <Table head={['Name', 'System ID', 'Areas', 'Address families', 'Redistribute', 'Status']}>
            {data.instances.map((r) => (
              <tr key={r['.id'] ?? r['name']}>
                <Td>{r['name']}</Td><Td>{r['system-id'] ?? '—'}</Td><Td>{r['areas'] ?? '—'}</Td><Td>{r['afi'] ?? '—'}</Td>
                <Td>{perLevel(r, 'redistribute')}</Td>
                <Td mono={false}>{yes(r['disabled']) ? 'Disabled' : yes(r['inactive']) ? 'Inactive' : 'Running'}</Td>
              </tr>
            ))}
          </Table>
        )}
      </div>

      {data.instances.length > 0 && (<>
        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Neighbors</h3>
          {data.neighbors.length === 0 ? <Empty text="No IS-IS neighbors." /> : (
            <Table head={['Neighbor', 'System ID', 'Interface', 'Level', 'MAC', 'State']}>
              {data.neighbors.map((n, i) => {
                const dev = managed.get(n['srcid'] ?? '');
                const up = /^up$/i.test(n['state'] ?? '');
                return (
                  <tr key={n['.id'] ?? i}>
                    <Td mono={false}>{dev?.id ? <Link to={`/devices/${dev.id}`} className="text-blue-600 dark:text-blue-400 hover:underline">{dev.name}</Link> : <span className="text-gray-400">not managed</span>}</Td>
                    <Td>{n['srcid'] ?? '—'}</Td><Td>{n['interface'] ?? '—'}</Td><Td>{(n['level-type'] ?? '').toUpperCase() || '—'}</Td>
                    <Td>{n['snpa'] ?? '—'}</Td>
                    <Td mono={false}><span className={up ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>{n['state'] ?? 'unknown'}</span></Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Interfaces</h3>
          {data.interfaces.length === 0 ? <Empty text="No IS-IS interfaces." /> : (
            <Table head={['Interface', 'Instance', 'Metric', 'Hello interval', 'Priority', 'Passive']}>
              {data.interfaces.map((r, i) => (
                <tr key={r['.id'] ?? i}>
                  <Td>{r['interface']}</Td><Td>{r['instance'] ?? '—'}</Td><Td>{perLevel(r, 'metric')}</Td>
                  <Td>{perLevel(r, 'hello-interval')}</Td><Td>{perLevel(r, 'priority')}</Td>
                  <Td mono={false}>{['l1', 'l2'].some((l) => yes(r[`${l}.passive`])) || yes(r['passive']) ? 'Yes' : 'No'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Link-state database</h3>
          <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
            Every router&apos;s LSPs as this one holds them. Open one for the neighbours and prefixes it advertises, with their metrics.
            An LSP ending in a pseudonode number other than 00 is the designated router speaking for a LAN.
          </p>
          {data.lsps.length === 0 ? <Empty text="No LSPs." /> : (
            <Table head={['', 'LSP ID', 'Router', 'Level', 'Sequence', 'Age (s)', 'Neighbors', 'IPv4', 'IPv6']}>
              {data.lsps.map((l: IsisLsp) => {
                const k = `${l.instance}|${l.level}|${l.lspId}`;
                const isOpen = open.has(k);
                return (
                  <Fragment key={k}>
                    <tr className="cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700/30" onClick={() => toggle(k)}>
                      <Td mono={false}>{isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}</Td>
                      <Td>{l.lspId}</Td>
                      <Td mono={false}>{l.pseudonode
                        ? <span className="text-gray-500 dark:text-slate-400">LAN{who(l.systemId) ? `, through ${who(l.systemId)}` : ''}</span>
                        : who(l.systemId) ?? <span className="text-gray-400">—</span>}</Td>
                      <Td>{(l.level ?? '').toUpperCase()}</Td><Td>{l.sequence ?? '—'}</Td><Td>{l.age ?? '—'}</Td>
                      <Td>{l.neighbors.length}</Td><Td>{l.ipv4.length}</Td><Td>{l.ipv6.length}</Td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={9} className="px-4 py-3 bg-gray-50/60 dark:bg-slate-800/40 space-y-3">
                          <ReachList title="Neighbors" items={l.neighbors} />
                          <ReachList title="IPv4 prefixes" items={l.ipv4} />
                          <ReachList title="IPv6 prefixes" items={l.ipv6} />
                          {l.neighbors.length + l.ipv4.length + l.ipv6.length === 0 && <p className="text-xs text-gray-400">Nothing advertised.</p>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </Table>
          )}
        </div>
      </>)}
    </div>
  );
}
