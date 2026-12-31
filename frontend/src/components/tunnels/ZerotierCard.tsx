import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Loader2, Plus } from 'lucide-react';
import clsx from 'clsx';
import { tunnelsApi, zerotierApi, type ZtNetworkView } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import ZerotierModal from './ZerotierModal';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';

function StateBadge({ s }: { s: ZtNetworkView['members'][number]['state'] }) {
  const status = s?.status ?? 'unknown';
  const cls = status === 'up' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
    : status === 'down' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
      : 'bg-gray-100 text-gray-500 dark:bg-slate-700 dark:text-slate-400';
  return <span className={clsx('px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap', cls)}>{s?.state ?? 'not polled yet'}</span>;
}

/** The hosting router's member list, live: every member, MTM's routers or not. */
function LiveMembers({ id }: { id: number }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['zerotier-members', id], queryFn: () => zerotierApi.members(id).then((r) => r.data.members), retry: false });
  if (isLoading) return <p className="text-xs text-gray-400 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Reading the members…</p>;
  if (error) return <p className="text-xs text-red-600 dark:text-red-400">{errMsg(error)}</p>;
  if (!data?.length) return <p className="text-xs text-gray-500 dark:text-slate-400">No members yet.</p>;
  return (
    <table className="text-xs w-full mt-1">
      <thead><tr className="text-gray-500 dark:text-slate-400 text-left"><th className="pr-3 font-normal">Member</th><th className="pr-3 font-normal">ZeroTier address</th><th className="pr-3 font-normal">Address</th><th className="pr-3 font-normal">Authorized</th><th className="font-normal">Last seen</th></tr></thead>
      <tbody>
        {data.map((m) => (
          <tr key={m.zt_address}>
            <td className="pr-3">{m.name ?? '—'}</td><td className="pr-3 font-mono">{m.zt_address}</td><td className="pr-3 font-mono">{m.ip_address ?? '—'}</td>
            <td className={clsx('pr-3', m.authorized ? 'text-green-600 dark:text-green-400' : 'text-amber-600')}>{m.authorized ? 'yes' : 'no'}</td>
            <td>{m.lost ? 'lost' : m.last_seen ? `${m.last_seen} ago` : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** ZeroTier networks set up here (#465), each router's state from the slow poll, and the setup. */
export default function ZerotierCard() {
  const qc = useQueryClient();
  const canWrite = useCanWrite();
  const guard = useGuardedWrite();
  const [modal, setModal] = useState<{ network?: ZtNetworkView } | null>(null);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const { data: networks = [], isLoading } = useQuery({ queryKey: ['zerotier'], queryFn: () => zerotierApi.list().then((r) => r.data), refetchInterval: 60_000 });
  // Networks set up on the routers themselves (#768): not managed here, but not nothing either.
  const { data: tunnels = [] } = useQuery({ queryKey: ['tunnels'], queryFn: () => tunnelsApi.list().then((r) => r.data), refetchInterval: 60_000 });
  const setUpHere = new Set(networks.map((n) => n.network_id));
  const found = new Set(tunnels.filter((t) => t.kind === 'zerotier' && t.remote_address && !setUpHere.has(t.remote_address)).map((t) => t.remote_address)).size;
  const removing = networks.find((n) => n.id === removingId) ?? null;

  const done = (msg: string) => { setMessage(msg); setFailure(''); qc.invalidateQueries({ queryKey: ['zerotier'] }); qc.invalidateQueries({ queryKey: ['tunnels'] }); };
  const removeMut = useMutation({
    mutationFn: ({ n, deviceId, confirm }: { n: ZtNetworkView; deviceId: number; confirm: boolean }) => zerotierApi.remove(n.id, deviceId, confirm),
    onSuccess: (res) => { guard.onSuccess(res); done([res.data.message, ...(res.data.warnings ?? [])].join(' ')); if (res.data.removed) setRemovingId(null); },
  });
  const forgetMut = useMutation({
    mutationFn: (n: ZtNetworkView) => zerotierApi.forget(n.id),
    onSuccess: (res) => { done(res.data.message); setRemovingId(null); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const remove = (n: ZtNetworkView, deviceId: number) => {
    const fail = (e: unknown) => { setMessage(''); setFailure(errMsg(e)); };
    removeMut.mutate({ n, deviceId, confirm: false }, { onError: guard.onError(() => removeMut.mutate({ n, deviceId, confirm: true }, { onError: fail }), fail) });
  };
  const host = (n: ZtNetworkView) => n.members.find((m) => m.deviceId === n.controller_device_id);

  return (
    <div className="card">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-slate-700 flex-wrap">
        <div className="flex items-center gap-2">
          <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">ZeroTier</h2>
          <span className="text-xs text-gray-500 dark:text-slate-400">networks set up here</span>
        </div>
        {canWrite && <button className="btn-primary text-sm inline-flex items-center gap-1.5" onClick={() => setModal({})}><Plus className="w-4 h-4" /> New network</button>}
      </div>
      {isLoading ? (
        <div className="p-6 flex justify-center text-gray-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
      ) : networks.length === 0 ? (
        <p className="p-4 text-sm text-gray-500 dark:text-slate-400">{found > 0 ? 'None set up here yet.' : 'None yet.'} A ZeroTier network puts routers on one virtual LAN, hosted by one of them or by ZeroTier Central.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[40rem]">
            <thead><tr className="border-b border-gray-200 dark:border-slate-700">
              <th className="table-header px-4 py-2.5 text-left">Network</th><th className="table-header px-4 py-2.5 text-left">Routers</th><th className="table-header px-4 py-2.5" />
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {networks.map((n) => (
                <tr key={n.id}>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-medium text-gray-900 dark:text-white">{n.name}</div>
                    <div className="text-xs text-gray-500 dark:text-slate-400">
                      {n.mode === 'hosted' ? `Hosted by ${host(n)?.name ?? 'a removed router'}` : 'ZeroTier Central'}
                      {n.subnet ? `, ${n.subnet}` : ''}
                    </div>
                    {n.network_id && <div className="text-xs font-mono text-gray-500 dark:text-slate-400">{n.network_id}</div>}
                  </td>
                  <td className="px-4 py-2.5 align-top text-xs space-y-1">
                    {n.members.map((m) => (
                      <div key={m.deviceId} className="flex items-center gap-2 flex-wrap">
                        <span className="text-gray-900 dark:text-white">{m.name}</span>
                        {m.ip && <span className="font-mono text-gray-500 dark:text-slate-400">{m.ip}</span>}
                        {m.configured ? <StateBadge s={m.state} /> : <span className="text-amber-600">not set up yet</span>}
                        {m.lans.length > 0 && <span className="text-gray-500 dark:text-slate-400">shares {m.lans.join(', ')}</span>}
                      </div>
                    ))}
                    {n.mode === 'hosted' && (
                      <button className="text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setOpen(open === n.id ? null : n.id)}>
                        {open === n.id ? 'Hide members' : 'Every member (live)'}
                      </button>
                    )}
                    {open === n.id && <LiveMembers id={n.id} />}
                  </td>
                  <td className="px-4 py-2.5 align-top text-right whitespace-nowrap">
                    {canWrite && <>
                      <button className="text-xs text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setModal({ network: n })}>Edit</button>
                      <button className="text-xs text-red-600 dark:text-red-400 hover:underline ml-3" onClick={() => { setRemovingId(n.id); setMessage(''); setFailure(''); }}>Remove</button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!isLoading && found > 0 && (
        <p className="px-4 py-3 text-sm text-gray-700 dark:text-slate-300 border-t border-gray-200 dark:border-slate-700">
          {found === 1 ? '1 ZeroTier network was' : `${found} ZeroTier networks were`} set up on your routers, not here. {found === 1 ? 'It’s' : 'They’re'} in
          the list at the bottom of this page with {found === 1 ? 'its' : 'their'} status. Change {found === 1 ? 'it' : 'them'} on the router.
        </p>
      )}
      {removing && (
        <div className="border-t border-gray-200 dark:border-slate-700 p-4 space-y-2 bg-red-50/40 dark:bg-red-950/10">
          <p className="text-sm text-gray-800 dark:text-slate-200">
            Take routers out of <strong>{removing.name}</strong>, one at a time: each leaves the network and loses its firewall rule.
            {removing.mode === 'hosted' && ' Removing it from the router that hosts it deletes the network for every member.'}
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            {removing.members.filter((m) => m.configured && !m.deleted).map((m) => (
              <button key={m.deviceId} className="btn-danger text-sm inline-flex items-center gap-1.5" disabled={removeMut.isPending} onClick={() => remove(removing, m.deviceId)}>
                {removeMut.isPending && removeMut.variables?.deviceId === m.deviceId && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Remove from {m.name}{m.deviceId === removing.controller_device_id ? ' (deletes the network)' : ''}
              </button>
            ))}
            {removing.members.every((m) => !m.configured || m.deleted) && (
              <button className="btn-danger text-sm" onClick={() => forgetMut.mutate(removing)} disabled={forgetMut.isPending}>Forget it here</button>
            )}
            <button className="btn-secondary text-sm ml-auto" onClick={() => setRemovingId(null)}>Cancel</button>
          </div>
          <GuardedWriteUi state={guard} deviceId={removeMut.variables?.deviceId ?? removing.members[0]?.deviceId ?? 0} pending={removeMut.isPending} />
        </div>
      )}
      {(message || failure) && <p className={clsx('px-4 pb-3 text-xs', failure ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400')}>{failure || message}</p>}
      {modal && <ZerotierModal network={modal.network} onClose={() => setModal(null)} />}
    </div>
  );
}
