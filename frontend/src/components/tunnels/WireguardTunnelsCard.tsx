import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Lock, Plus, Unlock } from 'lucide-react';
import clsx from 'clsx';
import { wireguardTunnelsApi, type WgTunnelView } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import WireguardTunnelModal from './WireguardTunnelModal';
import TunnelDiagram from './TunnelDiagram';
import { wgDiagram } from '../../utils/tunnelDiagram';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';

function StateBadge({ end }: { end: WgTunnelView['ends'][number] }) {
  const cls = end.state === 'up' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
    : end.state === 'down' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
      : 'bg-gray-100 text-gray-500 dark:bg-slate-700 dark:text-slate-400';
  const ago = end.last_handshake_sec;
  return (
    <span className={clsx('px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap', cls)}
      title={ago != null ? `Last handshake ${ago < 120 ? `${ago} s` : `${Math.round(ago / 60)} min`} ago` : undefined}>
      {end.name}: {end.state === 'up' ? 'up' : end.state === 'down' ? 'no handshake' : 'not polled yet'}
    </span>
  );
}

/**
 * Site-to-site WireGuard tunnels set up by MikroMan (#626), with each
 * end's last handshake from the slow poll, a lock, and the wizard to add,
 * change or remove one.
 */
export default function WireguardTunnelsCard() {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const [modal, setModal] = useState<{ tunnel?: WgTunnelView } | null>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  // The tunnel whose diagram is open (#660).
  const [diagramId, setDiagramId] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const { data: tunnels = [], isLoading } = useQuery({
    queryKey: ['wireguard-tunnels'],
    queryFn: () => wireguardTunnelsApi.list().then((r) => r.data),
    refetchInterval: 60_000,
  });
  const removing = tunnels.find((t) => t.id === removingId) ?? null;
  const diagram = tunnels.find((t) => t.id === diagramId) ?? null;

  const done = (msg: string) => {
    setMessage(msg); setFailure('');
    qc.invalidateQueries({ queryKey: ['wireguard-tunnels'] });
    qc.invalidateQueries({ queryKey: ['tunnels'] });
  };
  const lockMut = useMutation({
    mutationFn: ({ t, locked }: { t: WgTunnelView; locked: boolean }) => wireguardTunnelsApi.lock(t.id, locked),
    onSuccess: (res, v) => done(`${v.t.name} is ${res.data.locked ? 'locked' : 'unlocked'}.`),
    onError: (e) => { setMessage(''); setFailure(errMsg(e)); },
  });
  const removeMut = useMutation({
    mutationFn: ({ t, deviceId, confirm }: { t: WgTunnelView; deviceId: number; confirm: boolean }) => wireguardTunnelsApi.remove(t.id, deviceId, confirm),
    onSuccess: (res) => { guard.onSuccess(res); done(res.data.message); if (res.data.removed) setRemovingId(null); },
  });
  const forgetMut = useMutation({
    mutationFn: (t: WgTunnelView) => wireguardTunnelsApi.forget(t.id),
    onSuccess: (res) => { done(res.data.message); setRemovingId(null); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const remove = (t: WgTunnelView, deviceId: number) => {
    const fail = (e: unknown) => { setMessage(''); setFailure(errMsg(e)); };
    removeMut.mutate({ t, deviceId, confirm: false }, { onError: guard.onError(() => removeMut.mutate({ t, deviceId, confirm: true }, { onError: fail }), fail) });
  };

  return (
    <div className="card">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-slate-700 flex-wrap">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Site-to-site WireGuard</h2>
          <span className="text-xs text-gray-500 dark:text-slate-400">tunnels set up here</span>
        </div>
        {canWrite && (
          <button className="btn-primary text-sm inline-flex items-center gap-1.5" onClick={() => setModal({})}>
            <Plus className="w-4 h-4" /> New tunnel
          </button>
        )}
      </div>
      {isLoading ? (
        <div className="p-6 flex justify-center text-gray-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
      ) : tunnels.length === 0 ? (
        <p className="p-4 text-sm text-gray-500 dark:text-slate-400">
          None yet. A tunnel joins two routers in MikroMan; a main router with several sites gets one tunnel, and one interface, per site.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[40rem]">
            <thead>
              <tr className="border-b border-gray-200 dark:border-slate-700">
                <th className="table-header px-4 py-2.5 text-left">Tunnel</th>
                <th className="table-header px-4 py-2.5 text-left">Ends</th>
                <th className="table-header px-4 py-2.5 text-left">State</th>
                <th className="table-header px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {tunnels.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1.5">
                      {t.name}
                      {t.lock_reason && <span title={t.lock_reason}><Lock className="w-3.5 h-3.5 text-amber-600" aria-label="Locked" /></span>}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-slate-400">wg-{t.name}, {t.config.link}, {t.config.routing === 'ospf' ? 'OSPF' : 'static routes'}</div>
                  </td>
                  <td className="px-4 py-2.5 align-top text-xs">
                    {t.ends.map((e) => (
                      <div key={e.end}>
                        <span className="text-gray-900 dark:text-white">{e.name}</span>
                        <span className="text-gray-500 dark:text-slate-400"> {t.config[e.end].address ? `at ${t.config[e.end].address}:${t.config[e.end].port}` : 'behind NAT'}</span>
                        {t.config[e.end].subnets.length > 0 && <span className="text-gray-500 dark:text-slate-400">, {t.config[e.end].subnets.join(', ')}</span>}
                        {!e.deleted && t.configured[e.end] === false && <span className="text-amber-600"> (removed)</span>}
                        {!e.deleted && t.configured[e.end] === undefined && <span className="text-amber-600"> (not set up yet)</span>}
                      </div>
                    ))}
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="flex flex-col gap-1 items-start">
                      {t.ends.filter((e) => !e.deleted && t.configured[e.end]).map((e) => <StateBadge key={e.end} end={e} />)}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 align-top text-right whitespace-nowrap">
                    <button className="text-xs text-blue-600 dark:text-blue-400 hover:underline mr-3" aria-expanded={diagramId === t.id}
                      onClick={() => {
                        const open = diagramId !== t.id;
                        setDiagramId(open ? t.id : null);
                        if (open) setTimeout(() => document.getElementById(`tunnel-diagram-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
                      }}>{diagramId === t.id ? 'Hide diagram' : 'Diagram'}</button>
                    {canWrite && <>
                      {t.auto_locked ? null : (
                        <button className="text-xs text-gray-600 dark:text-slate-300 hover:underline inline-flex items-center gap-1" disabled={lockMut.isPending}
                          onClick={() => lockMut.mutate({ t, locked: !t.locked })} title={t.locked ? 'Let it be changed and removed again' : 'Keep it as it is: only its networks can change, and it can’t be removed'}>
                          {t.locked ? <><Unlock className="w-3 h-3" /> Unlock</> : <><Lock className="w-3 h-3" /> Lock</>}
                        </button>
                      )}
                      <button className="text-xs text-blue-600 dark:text-blue-400 hover:underline ml-3" onClick={() => setModal({ tunnel: t })}>Edit</button>
                      {!t.lock_reason && (
                        <button className="text-xs text-red-600 dark:text-red-400 hover:underline ml-3" onClick={() => { setRemovingId(t.id); setMessage(''); setFailure(''); }}>Remove</button>
                      )}
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {diagram && (
        // Below the table, not in it: a phone shows the whole picture, not the table's scrolled width.
        <div id={`tunnel-diagram-${diagram.id}`} className="border-t border-gray-200 dark:border-slate-700 p-4 space-y-3 bg-gray-50/60 dark:bg-slate-900/30">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{diagram.name}</h3>
            <button className="text-xs text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setDiagramId(null)}>Close</button>
          </div>
          <TunnelDiagram model={wgDiagram(diagram)} />
        </div>
      )}

      {removing && (
        <div className="border-t border-gray-200 dark:border-slate-700 p-4 space-y-2 bg-red-50/40 dark:bg-red-950/10">
          <p className="text-sm text-gray-800 dark:text-slate-200">
            Remove <strong>{removing.name}</strong>: everything it added on each router (the interface, its peer and address, the routes or OSPF, its firewall rules),
            one router at a time. The sites lose each other through it.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            {removing.ends.filter((e) => !e.deleted && e.device_id && removing.configured[e.end] !== false).map((e) => (
              <button key={e.end} className="btn-danger text-sm inline-flex items-center gap-1.5" disabled={removeMut.isPending}
                onClick={() => remove(removing, e.device_id!)}>
                {removeMut.isPending && removeMut.variables?.deviceId === e.device_id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Remove from {e.name}
              </button>
            ))}
            {removing.ends.every((e) => e.deleted || removing.configured[e.end] === false) && (
              <button className="btn-danger text-sm" onClick={() => forgetMut.mutate(removing)} disabled={forgetMut.isPending}>Forget it here</button>
            )}
            <button className="btn-secondary text-sm ml-auto" onClick={() => setRemovingId(null)}>Cancel</button>
          </div>
          <GuardedWriteUi state={guard} deviceId={removeMut.variables?.deviceId ?? removing.ends.find((e) => e.device_id)?.device_id ?? 0} pending={removeMut.isPending} />
        </div>
      )}
      {(message || failure) && (
        <p className={clsx('px-4 pb-3 text-xs', failure ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400')}>{failure || message}</p>
      )}
      {modal && <WireguardTunnelModal tunnel={modal.tunnel} onClose={() => setModal(null)} />}
    </div>
  );
}
