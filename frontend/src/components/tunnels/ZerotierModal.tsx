import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Loader2, X } from 'lucide-react';
import clsx from 'clsx';
import { devicesApi, zerotierApi, type ZtDeviceInfo, type ZtMode, type ZtNetworkRequest, type ZtNetworkView, type ZtPlanView } from '../../services/api';
import SinglePicker from '../common/DevicePicker';
import DevicePicker from '../devices/DevicePicker';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { overlaps, parseCidr, parseSubnets } from '../../utils/ipsecTunnel';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const hint = 'text-[11px] text-gray-500 dark:text-slate-400 mt-1';
const NAME = /^[a-z0-9][a-z0-9-]{0,11}$/;
const NETWORK_ID = /^[0-9a-f]{16}$/;

function ReadyChip({ info, loading }: { info?: ZtDeviceInfo; loading: boolean }) {
  if (loading) return <span className="text-xs text-gray-400 inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> checking</span>;
  if (!info) return null;
  const cls = info.state === 'ready' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
    : info.state === 'install' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
      : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
  return <span className={clsx('px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap', cls)}>
    {info.state === 'ready' ? 'ZeroTier installed' : info.state === 'install' ? 'needs the package' : 'can’t run ZeroTier'}
  </span>;
}

/**
 * ZeroTier setup (#465, from Ron): routers join one network, hosted by one of
 * them or by ZeroTier Central. Each router is checked first (package, device
 * mode, space), the package installed where needed, then each router set up
 * on its own under Change Guard, the one that hosts the network first.
 */
export default function ZerotierModal({ network, onClose }: { network?: ZtNetworkView; onClose: () => void }) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const editing = !!network;
  // Every site's routers, not only the chosen site's: a network can span sites (#605).
  const { data: devices = [] } = useQuery({ queryKey: ['devices', 'all-sites'], queryFn: () => devicesApi.listAllSites().then((r) => r.data), staleTime: 60_000 });
  const routers = devices.filter((d) => d.device_type === 'router' || d.device_type === 'switch' || d.device_type === 'wireless_ap');

  const [name, setName] = useState(network?.name ?? '');
  const [mode, setMode] = useState<ZtMode>(network?.mode ?? 'hosted');
  const [host, setHost] = useState<number | null>(network?.controller_device_id ?? null);
  const [subnet, setSubnet] = useState(network?.subnet || '172.27.27.0/24');
  const [networkId, setNetworkId] = useState(network?.mode === 'central' ? network.network_id ?? '' : '');
  const [members, setMembers] = useState<number[]>(network?.members.filter((m) => m.deviceId !== network.controller_device_id).map((m) => m.deviceId) ?? []);
  const [lans, setLans] = useState<Record<number, string>>(Object.fromEntries((network?.members ?? []).map((m) => [m.deviceId, m.lans.join(', ')])));
  const [openFirewall, setOpenFirewall] = useState(network?.open_firewall ?? true);
  const [touched, setTouched] = useState(false);
  const [plan, setPlan] = useState<ZtPlanView | null>(null);
  const [netId, setNetId] = useState<number | undefined>(network?.id);
  const [done, setDone] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState('');
  const [installing, setInstalling] = useState<Record<number, string>>({});

  const all = mode === 'hosted' ? [...(host ? [host] : []), ...members.filter((m) => m !== host)] : members;
  const infos = useQueries({
    queries: all.map((id) => ({
      queryKey: ['zt-device', id],
      queryFn: () => zerotierApi.device(id).then((r) => r.data),
      retry: false,
      staleTime: 30_000,
    })),
  });
  const infoOf = (id: number) => infos[all.indexOf(id)];
  const nameOf = (id: number) => devices.find((d) => d.id === id)?.name ?? `device ${id}`;

  const sub = parseCidr(subnet);
  const lanErrors: Record<number, string | null> = {};
  for (const id of all) {
    const text = lans[id] ?? '';
    if (!text.trim()) { lanErrors[id] = null; continue; }
    const p = parseSubnets(text);
    lanErrors[id] = p.error ?? (sub && p.subnets.some((s) => overlaps(parseCidr(s)!, sub)) ? 'Overlaps the ZeroTier subnet.' : null);
  }
  const errors = {
    name: editing ? null : NAME.test(name) ? null : 'Up to 12 lowercase letters, digits and dashes.',
    host: mode === 'hosted' && !host ? 'Choose the router that hosts the network.' : null,
    subnet: mode === 'hosted' && (!sub || sub.prefix < 16 || sub.prefix > 28) ? 'A private subnet, /16 to /28.' : null,
    networkId: mode === 'central' && !NETWORK_ID.test(networkId.trim().toLowerCase()) ? 'The 16-character network ID from ZeroTier Central.' : null,
    members: (mode === 'hosted' ? members.filter((m) => m !== host).length : members.length) === 0 ? 'Choose the routers that join.' : null,
  };
  const valid = Object.values(errors).every((e) => !e) && Object.values(lanErrors).every((e) => !e);
  const notReady = all.filter((id) => infoOf(id)?.data && infoOf(id)!.data!.state !== 'ready');

  const body = (): ZtNetworkRequest => ({
    ...(netId ? { id: netId } : {}),
    name, mode, openFirewall,
    ...(mode === 'hosted' ? { controllerId: host, subnet } : { networkId: networkId.trim().toLowerCase() }),
    members: all.map((id) => ({ deviceId: id, lans: mode === 'hosted' ? parseSubnets(lans[id] ?? '').subnets : [] })),
  });

  const install = useMutation({
    mutationFn: (id: number) => zerotierApi.installPackage(id).then((r) => ({ id, msg: r.data.message })),
    onSuccess: ({ id, msg }) => setInstalling((x) => ({ ...x, [id]: msg })),
    onError: (e, id) => setInstalling((x) => ({ ...x, [id]: `Couldn’t install: ${errMsg(e)}` })),
  });
  const planMut = useMutation({
    mutationFn: () => zerotierApi.plan(body()).then((r) => r.data),
    onSuccess: (p) => { setPlan(p); setFailure(''); setDone({}); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const applyMut = useMutation({
    mutationFn: ({ id, confirm }: { id: number; confirm: boolean }) => zerotierApi.apply(id, body(), confirm).then((r) => ({ id, data: r.data, res: r })),
    onSuccess: ({ id, data, res }) => {
      guard.onSuccess(res);
      if (data.id) setNetId(data.id);
      setDone((d) => ({ ...d, [id]: [data.message, ...(data.warnings ?? [])].join(' ') }));
      setFailure('');
      qc.invalidateQueries({ queryKey: ['zerotier'] });
      qc.invalidateQueries({ queryKey: ['zt-device', id] });
    },
  });
  const apply = (id: number) => {
    const fail = (e: unknown) => setFailure(`${nameOf(id)}: ${errMsg(e)}`);
    applyMut.mutate({ id, confirm: false }, { onError: guard.onError(() => applyMut.mutate({ id, confirm: true }, { onError: fail }), fail) });
  };
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPlan(null); };
  const field = (e: string | null | undefined) => touched && e ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{e}</p> : null;
  const order = plan?.ends.map((e) => e.device_id) ?? [];
  const next = order.find((id) => !done[id]);
  const blocked = plan?.ends.some((e) => e.readiness !== 'ready');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-3xl mx-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{editing ? `Edit ZeroTier Network ${network.name}` : 'New ZeroTier Network'}</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            Puts routers on one ZeroTier network. ZeroTier runs on ARM and ARM64 routers with the zerotier package, and needs internet access
            to ZeroTier&rsquo;s root servers. Each router is set up on its own, under Change Guard.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Name</label>
              <input className="input" value={name} onChange={(e) => edit(setName)(e.target.value.toLowerCase())} placeholder="sites" maxLength={12} disabled={editing} />
              {field(errors.name)}
              <p className={hint}>The routers&rsquo; interface is <code>zt-{name || 'name'}</code>.</p>
            </div>
            <div>
              <label className="label">Hosted by</label>
              <select className="input" value={mode} onChange={(e) => edit(setMode)(e.target.value as ZtMode)} disabled={editing}>
                <option value="hosted">One of these routers (its own controller)</option>
                <option value="central">ZeroTier Central (a network you have)</option>
              </select>
            </div>
          </div>

          {mode === 'hosted' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">Router that hosts it</label>
                <SinglePicker devices={routers} value={host} onChange={(id) => { setHost(id); setPlan(null); }} disabled={editing} placeholder="Choose the router" />
                {field(errors.host)}
                <p className={hint}>It admits the others and gives them addresses and routes. It joins the network too.</p>
              </div>
              <div>
                <label className="label">Subnet</label>
                <input className="input font-mono text-xs" value={subnet} onChange={(e) => edit(setSubnet)(e.target.value.trim())} />
                {field(errors.subnet)}
                <p className={hint}>Each router gets a fixed address in it, the host the first. Not used anywhere else.</p>
              </div>
            </div>
          ) : (
            <div>
              <label className="label">Network ID</label>
              <input className="input font-mono text-xs" value={networkId} onChange={(e) => edit(setNetworkId)(e.target.value)} placeholder="1d71939404912b40" disabled={editing} />
              {field(errors.networkId)}
              <p className={hint}>From my.zerotier.com. Authorize each router there once it has joined; its ZeroTier address is shown here.</p>
            </div>
          )}

          <div>
            <label className="label">Routers that join</label>
            <DevicePicker devices={routers.filter((d) => d.id !== host)} selected={members} onChange={(ids) => { setMembers(ids); setPlan(null); }} maxHeight="max-h-48" />
            {field(errors.members)}
          </div>

          {all.length > 0 && (
            <div className="rounded-lg border border-gray-200 dark:border-slate-700 divide-y divide-gray-100 dark:divide-slate-700">
              {all.map((id) => {
                const q = infoOf(id);
                const info = q?.data;
                return (
                  <div key={id} className="p-3 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{nameOf(id)}</span>
                      {mode === 'hosted' && id === host && <span className="text-xs text-blue-600 dark:text-blue-400">hosts it</span>}
                      <ReadyChip info={info} loading={!!q?.isFetching} />
                      {info?.zt_address && <span className="text-xs font-mono text-gray-500 dark:text-slate-400">ZeroTier address {info.zt_address}</span>}
                      {info?.state === 'install' && !installing[id] && (
                        <button className="btn-secondary text-xs ml-auto" disabled={install.isPending}
                          onClick={() => install.mutate(id)}
                          title="Downloads and installs the package, then reboots the router">
                          {install.isPending && install.variables === id ? 'Installing…' : `Install the package (${((info.package_size ?? 0) / 1048576).toFixed(1)} MB, reboots)`}
                        </button>
                      )}
                      {installing[id] && (
                        <button className="btn-secondary text-xs ml-auto" onClick={() => { setInstalling((x) => { const n = { ...x }; delete n[id]; return n; }); void q?.refetch(); }}>Check again</button>
                      )}
                    </div>
                    {q?.error && <p className="text-xs text-red-600 dark:text-red-400">{errMsg(q.error)}</p>}
                    {info?.state === 'blocked' && info.problems.map((p) => <p key={p} className="text-xs text-red-600 dark:text-red-400">{p}</p>)}
                    {installing[id] && <p className="text-xs text-gray-600 dark:text-slate-300">{installing[id]}</p>}
                    {mode === 'hosted' && (
                      <div>
                        <input className="input font-mono text-xs" value={lans[id] ?? ''} onChange={(e) => { setLans((x) => ({ ...x, [id]: e.target.value })); setPlan(null); }}
                          placeholder="Its networks the others reach through it (optional), e.g. 10.1.0.0/24" />
                        {field(lanErrors[id])}
                        {info && info.lans.length > 0 && <p className={hint}>On it: {info.lans.join(', ')}</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={openFirewall} onChange={(e) => edit(setOpenFirewall)(e.target.checked)} />
            <span>Let the network&rsquo;s members reach the routers
              <span className="block text-[11px] text-gray-500 dark:text-slate-400">An accept rule for the ZeroTier interface, before the input chain&rsquo;s first drop rule; only where the router has one.</span>
            </span>
          </label>

          {failure && <p className="text-xs text-red-600 dark:text-red-400">{failure}</p>}

          {!plan && (
            <div className="flex items-center gap-2">
              <button className="btn-primary text-sm inline-flex items-center gap-2" disabled={planMut.isPending}
                onClick={() => { setTouched(true); if (valid) planMut.mutate(); }}>
                {planMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />} Show the plan
              </button>
              {notReady.length > 0 && <span className="text-xs text-amber-700 dark:text-amber-400">{notReady.map(nameOf).join(', ')} {notReady.length === 1 ? 'isn’t' : 'aren’t'} ready yet.</span>}
              <button className="btn-secondary text-sm ml-auto" onClick={onClose}>Close</button>
            </div>
          )}

          {plan && (
            <div className="space-y-3 border-t border-gray-200 dark:border-slate-700 pt-4">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">The Plan</h3>
              {plan.warnings.map((w) => <p key={w} className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w}</p>)}
              {plan.ends.map((e, i) => (
                <div key={e.device_id} className="rounded-lg border border-gray-200 dark:border-slate-700 p-3 space-y-1.5">
                  <div className="flex items-center gap-2 text-sm font-medium text-gray-800 dark:text-slate-200">
                    {done[e.device_id] ? <Check className="w-4 h-4 text-green-600" /> : <span className="text-xs text-gray-400">{i + 1}.</span>}
                    {e.name}{e.role === 'controller' && <span className="text-xs font-normal text-blue-600 dark:text-blue-400">hosts it</span>}
                    <span className="text-xs font-normal text-gray-500 dark:text-slate-400">{e.steps.length ? `${e.steps.length} change${e.steps.length === 1 ? '' : 's'}` : 'nothing to change'}</span>
                  </div>
                  {e.readiness !== 'ready' && <p className="text-xs text-red-600 dark:text-red-400">{e.readiness === 'install' ? 'Install the zerotier package first.' : e.problems.join(' ')}</p>}
                  {e.warnings.map((w) => <p key={w} className="text-xs text-amber-700 dark:text-amber-400">{w}</p>)}
                  {e.steps.length > 0 && (
                    <details className="text-xs text-gray-600 dark:text-slate-300">
                      <summary className="cursor-pointer select-none">What changes</summary>
                      <ol className="list-decimal ml-5 mt-1 space-y-0.5">{e.steps.map((s, j) => <li key={j}>{s}</li>)}</ol>
                    </details>
                  )}
                  {done[e.device_id] && <p className="text-xs text-green-600 dark:text-green-400">{done[e.device_id]}</p>}
                </div>
              ))}
              {next && <GuardedWriteUi state={guard} deviceId={next} deviceName={nameOf(next)} pending={applyMut.isPending} />}
              <div className="flex items-center gap-2 flex-wrap">
                {next ? (
                  <button className="btn-primary text-sm inline-flex items-center gap-2" onClick={() => apply(next)} disabled={applyMut.isPending || !!blocked}>
                    {applyMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                    Set up {nameOf(next)}{order.length > 1 ? ` (${order.indexOf(next) + 1} of ${order.length})` : ''}
                  </button>
                ) : (
                  <span className="text-sm text-green-600 dark:text-green-400 inline-flex items-center gap-1.5"><Check className="w-4 h-4" />
                    Every router is set up. {mode === 'central' ? 'Authorize them in ZeroTier Central.' : 'They join within a minute.'}</span>
                )}
                {next && (
                  <ReviewChangesButton className="text-sm" deviceName={nameOf(next)} disabled={applyMut.isPending || !!blocked}
                    request={() => zerotierApi.apply(next, body())} />
                )}
                <button className="btn-secondary text-sm" onClick={() => setPlan(null)} disabled={applyMut.isPending}>Back</button>
                <button className="btn-secondary text-sm ml-auto" onClick={onClose}>Close</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
