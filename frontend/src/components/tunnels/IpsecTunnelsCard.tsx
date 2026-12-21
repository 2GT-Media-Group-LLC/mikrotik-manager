import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { ipsecTunnelsApi, type IpsecLinkState, type IpsecTunnelView } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import IpsecTunnelModal from './IpsecTunnelModal';
import TunnelDiagram from './TunnelDiagram';
import { ipsecDiagram } from '../../utils/tunnelDiagram';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';

function LinkBadge({ s, label }: { s: IpsecLinkState | null; label?: string }) {
  const status = s?.status ?? 'unknown';
  const cls = status === 'up' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
    : status === 'down' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
      : status === 'idle' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
        : 'bg-gray-100 text-gray-500 dark:bg-slate-700 dark:text-slate-400';
  return (
    <span className={clsx('px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap', cls)} title={s?.uptime ? `Up ${s.uptime}` : undefined}>
      {label ? `${label}: ` : ''}{s?.state ?? 'not polled yet'}
    </span>
  );
}

/**
 * Site-to-site IPsec tunnels set up by MikroMan (#469), with each
 * end's state from the slow poll, and the wizard to add, change or remove one.
 */
export default function IpsecTunnelsCard() {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const [modal, setModal] = useState<{ tunnel?: IpsecTunnelView } | null>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  // The tunnel whose diagram is open (#660).
  const [diagramId, setDiagramId] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const { data: tunnels = [], isLoading } = useQuery({
    queryKey: ['ipsec-tunnels'],
    queryFn: () => ipsecTunnelsApi.list().then((r) => r.data),
    refetchInterval: 60_000,
  });
  // The row as it is now: each end removed updates it, and the last one deletes it.
  const removing = tunnels.find((t) => t.id === removingId) ?? null;
  const diagram = tunnels.find((t) => t.id === diagramId) ?? null;

  const done = (msg: string) => {
    setMessage(msg); setFailure('');
    qc.invalidateQueries({ queryKey: ['ipsec-tunnels'] });
    qc.invalidateQueries({ queryKey: ['tunnels'] });
  };
  const removeMut = useMutation({
    mutationFn: ({ t, deviceId, confirm }: { t: IpsecTunnelView; deviceId: number; confirm: boolean }) => ipsecTunnelsApi.remove(t.id, deviceId, confirm),
    onSuccess: (res) => { guard.onSuccess(res); done(res.data.message); if (res.data.removed) setRemovingId(null); },
  });
  const forgetMut = useMutation({
    mutationFn: (t: IpsecTunnelView) => ipsecTunnelsApi.forget(t.id),
    onSuccess: (res) => { done(res.data.message); setRemovingId(null); },
    onError: (e) => setFailure(errMsg(e)),
  });
  // An end whose removal failed (#652): it may be unreachable, so offer to
  // stop tracking it without touching the device.
  const [failedEnd, setFailedEnd] = useState<number | null>(null);
  const forgetEndMut = useMutation({
    mutationFn: ({ t, deviceId }: { t: IpsecTunnelView; deviceId: number }) => ipsecTunnelsApi.forgetEnd(t.id, deviceId),
    onSuccess: (res) => { done(res.data.message); setFailedEnd(null); if (res.data.removed) setRemovingId(null); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const remove = (t: IpsecTunnelView, deviceId: number) => {
    setFailedEnd(null);
    const fail = (e: unknown) => { setMessage(''); setFailure(errMsg(e)); setFailedEnd(deviceId); };
    removeMut.mutate({ t, deviceId, confirm: false }, { onError: guard.onError(() => removeMut.mutate({ t, deviceId, confirm: true }, { onError: fail }), fail) });
  };

  return (
    <div className="card">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-slate-700 flex-wrap">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Site-to-site IPsec</h2>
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
          None yet. A tunnel joins two sites&rsquo; networks: two devices in MikroMan, or one and a device elsewhere.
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
                    <div className="font-medium text-gray-900 dark:text-white">{t.name}</div>
                    <div className="text-xs text-gray-500 dark:text-slate-400">
                      {t.mode === 'route' ? `Route-based, ${t.config.links.length} link${t.config.links.length === 1 ? '' : 's'}` : 'Policy-based'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 align-top text-xs">
                    {t.ends.map((e) => (
                      <div key={e.end}>
                        <span className="text-gray-900 dark:text-white">{e.name}</span>
                        <span className="text-gray-500 dark:text-slate-400"> {t.config[e.end].subnets.join(', ')}</span>
                        {e.external && <span className="text-gray-400"> (set up by hand)</span>}
                        {!e.external && !e.deleted && t.configured[e.end] === false && <span className="text-amber-600"> (removed)</span>}
                        {!e.external && !e.deleted && t.configured[e.end] === undefined && <span className="text-amber-600"> (not set up yet)</span>}
                      </div>
                    ))}
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="flex flex-col gap-1 items-start">
                      {t.ends.filter((e) => !e.external && !e.deleted).flatMap((e) => e.links.map((s, i) => (
                        <LinkBadge key={`${e.end}${i}`} s={s} label={`${e.name}${t.config.links.length > 1 ? ` link ${i + 1}` : ''}`} />
                      )))}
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
                      <button className="text-xs text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setModal({ tunnel: t })}>Edit</button>
                      <button className="text-xs text-red-600 dark:text-red-400 hover:underline ml-3" onClick={() => { setRemovingId(t.id); setMessage(''); setFailure(''); setFailedEnd(null); }}>Remove</button>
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
          <TunnelDiagram model={ipsecDiagram(diagram)} />
        </div>
      )}

      {removing && (
        <div className="border-t border-gray-200 dark:border-slate-700 p-4 space-y-2 bg-red-50/40 dark:bg-red-950/10">
          <p className="text-sm text-gray-800 dark:text-slate-200">
            Remove <strong>{removing.name}</strong>: everything it added on each device (the IPsec items, the routes, its firewall rules), one device at a time.
            The sites lose each other through it.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            {removing.ends.filter((e) => !e.external && !e.deleted && e.device_id && removing.configured[e.end] !== false).map((e) => (
              <button key={e.end} className="btn-danger text-sm inline-flex items-center gap-1.5" disabled={removeMut.isPending}
                onClick={() => remove(removing, e.device_id!)}>
                {removeMut.isPending && removeMut.variables?.deviceId === e.device_id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Remove from {e.name}
              </button>
            ))}
            {removing.ends.every((e) => e.external || e.deleted || removing.configured[e.end] === false) && (
              <button className="btn-danger text-sm" onClick={() => forgetMut.mutate(removing)} disabled={forgetMut.isPending}>Forget it here</button>
            )}
            <button className="btn-secondary text-sm ml-auto" onClick={() => setRemovingId(null)}>Cancel</button>
          </div>
          {(() => {
            const e = removing.ends.find((x) => x.device_id === failedEnd && !x.external && !x.deleted && removing.configured[x.end] !== false);
            if (!e || removeMut.isPending) return null;
            return (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-3 space-y-2">
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Couldn&apos;t remove it from {e.name}. If {e.name} can&apos;t be reached, you can stop tracking the tunnel there instead.
                  Nothing is changed on {e.name}: its IPsec items, routes and firewall rules stay until you remove them there.
                </p>
                <button className="btn-secondary text-sm" disabled={forgetEndMut.isPending}
                  onClick={() => forgetEndMut.mutate({ t: removing, deviceId: e.device_id! })}>
                  Forget it on {e.name} without removing
                </button>
              </div>
            );
          })()}
          {removing.ends.some((e) => e.external) && <p className="text-xs text-gray-500 dark:text-slate-400">The device set up by hand keeps its side until you remove it there.</p>}
          <GuardedWriteUi state={guard} deviceId={removeMut.variables?.deviceId ?? removing.ends.find((e) => e.device_id)?.device_id ?? 0} pending={removeMut.isPending} />
        </div>
      )}
      {(message || failure) && (
        <p className={clsx('px-4 pb-3 text-xs', failure ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400')}>{failure || message}</p>
      )}
      {modal && <IpsecTunnelModal tunnel={modal.tunnel} onClose={() => setModal(null)} />}
    </div>
  );
}
