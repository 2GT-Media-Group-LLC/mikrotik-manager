import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Loader2, Lock, X } from 'lucide-react';
import clsx from 'clsx';
import {
  devicesApi, ipsecTunnelsApi, wireguardTunnelsApi, type IpsecFacts, type WgEndKey, type WgPlanView, type WgRouting,
  type WgTunnelRequest, type WgTunnelView,
} from '../../services/api';
import DevicePicker from '../common/DevicePicker';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { freeLinkSubnet, isPeerAddress, overlaps, parseCidr, parseSubnets } from '../../utils/ipsecTunnel';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const hint = 'text-[11px] text-gray-500 dark:text-slate-400 mt-1';
const SITE: Record<WgEndKey, string> = { a: 'First site', b: 'Second site' };
const ENDS: WgEndKey[] = ['a', 'b'];

/** Where the other end reaches this device: a public address on it, else its IP Cloud name; none when it's behind NAT. */
function suggestedAddress(f: IpsecFacts | undefined): string {
  if (!f) return '';
  return f.wan.find((w) => !w.private)?.address ?? f.cloud_name ?? '';
}

function nameError(name: string): string | null {
  if (!name) return 'Name the tunnel.';
  return /^[a-z0-9][a-z0-9-]{0,19}$/.test(name) ? null : 'Up to 20 lowercase letters, digits and dashes.';
}

interface EndForm { deviceId: number | null; nets: string; address: string; port: string }

/**
 * Site-to-site WireGuard (#626, from Ron): two routers joined by a WireGuard
 * interface of their own each. The end with an address listens; one behind
 * NAT connects to it. Static routes or OSPF. Each end is set up on its own,
 * under Change Guard. A locked tunnel can change only its networks.
 */
export default function WireguardTunnelModal({ tunnel, onClose }: { tunnel?: WgTunnelView; onClose: () => void }) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const editing = !!tunnel;
  const locked = !!tunnel?.lock_reason;
  const cfg = tunnel?.config;
  const { data: devices = [] } = useQuery({ queryKey: ['devices', 'all-sites'], queryFn: () => devicesApi.listAllSites().then((r) => r.data), staleTime: 60_000 });

  const startEnd = (e: WgEndKey): EndForm => ({
    deviceId: cfg?.[e].deviceId ?? null, nets: cfg?.[e].subnets.join(', ') ?? '', address: cfg?.[e].address ?? '', port: String(cfg?.[e].port ?? 13231),
  });
  const [name, setName] = useState(cfg?.name ?? '');
  const [routing, setRouting] = useState<WgRouting>(cfg?.routing ?? 'static');
  const [ends, setEnds] = useState<Record<WgEndKey, EndForm>>({ a: startEnd('a'), b: startEnd('b') });
  const [link, setLink] = useState(cfg?.link ?? '172.31.254.0/30');
  const [touched, setTouched] = useState(false);
  const [plan, setPlan] = useState<WgPlanView | null>(null);
  const [tunnelId, setTunnelId] = useState<number | undefined>(tunnel?.id);
  const [done, setDone] = useState<Partial<Record<WgEndKey, string>>>({});
  const [failure, setFailure] = useState('');

  const facts = (id: number | null) => ({
    queryKey: ['ipsec-facts', id],
    queryFn: () => ipsecTunnelsApi.facts(id!).then((r) => r.data),
    enabled: id != null,
    retry: false,
    staleTime: 60_000,
  });
  const factsOf = { a: useQuery(facts(ends.a.deviceId)), b: useQuery(facts(ends.b.deviceId)) };

  // A device chosen fills its networks and address, unless editing.
  const [filled, setFilled] = useState<Record<string, IpsecFacts | undefined>>({});
  for (const e of ENDS) {
    const f = factsOf[e].data;
    if (!f || filled[e] === f || editing) continue;
    setFilled((x) => ({ ...x, [e]: f }));
    setEnds((x) => ({ ...x, [e]: { ...x[e], nets: f.networks.map((n) => n.network).join(', '), address: suggestedAddress(f) } }));
  }

  const nameOf = (e: WgEndKey) => devices.find((d) => d.id === ends[e].deviceId)?.name ?? (e === 'a' ? 'the first site' : 'the second site');
  const nets = routing === 'ospf'
    ? { a: { subnets: [] as string[], error: null }, b: { subnets: [] as string[], error: null } }
    : { a: parseSubnets(ends.a.nets), b: parseSubnets(ends.b.nets) };
  // No networks is fine here: the link's own addresses still reach each other.
  const netError = (e: WgEndKey) => (ends[e].nets.trim() ? nets[e].error : null);
  const linkCidr = parseCidr(link);
  const all = [...nets.a.subnets, ...nets.b.subnets];
  const errors = {
    name: editing ? null : nameError(name),
    aDevice: ends.a.deviceId ? null : 'Choose the device.',
    bDevice: !ends.b.deviceId ? 'Choose the device.' : ends.b.deviceId === ends.a.deviceId ? 'Choose a different device.' : null,
    aNets: netError('a'),
    bNets: netError('b') ?? nets.a.subnets.flatMap((x) => nets.b.subnets.filter((y) => overlaps(parseCidr(x)!, parseCidr(y)!)).map((y) => `${x} and ${y} overlap.`))[0] ?? null,
    aAddress: ends.a.address.trim() && !isPeerAddress(ends.a.address.trim()) ? 'An IPv4 address or a DNS name, or empty.' : null,
    bAddress: ends.b.address.trim() && !isPeerAddress(ends.b.address.trim()) ? 'An IPv4 address or a DNS name, or empty.'
      : !ends.a.address.trim() && !ends.b.address.trim() ? 'One end needs an address the other can reach: with both behind NAT, neither can connect.' : null,
    aPort: /^\d+$/.test(ends.a.port) && +ends.a.port >= 1 && +ends.a.port <= 65535 ? null : '1 to 65535.',
    bPort: /^\d+$/.test(ends.b.port) && +ends.b.port >= 1 && +ends.b.port <= 65535 ? null : '1 to 65535.',
    link: !linkCidr || (linkCidr.prefix !== 30 && linkCidr.prefix !== 31) ? 'A /30 or /31.' : all.some((s) => overlaps(parseCidr(s)!, linkCidr)) ? 'Overlaps a site network.' : null,
  };
  const valid = Object.values(errors).every((x) => !x);

  const body = (): WgTunnelRequest => ({
    ...(tunnelId ? { id: tunnelId } : {}),
    name, routing, link: link.trim(),
    a: { deviceId: ends.a.deviceId, subnets: routing === 'ospf' ? [] : nets.a.subnets, address: ends.a.address.trim().toLowerCase(), port: Number(ends.a.port) },
    b: { deviceId: ends.b.deviceId, subnets: routing === 'ospf' ? [] : nets.b.subnets, address: ends.b.address.trim().toLowerCase(), port: Number(ends.b.port) },
  });

  const planMut = useMutation({
    mutationFn: () => wireguardTunnelsApi.plan(body()).then((r) => r.data),
    onSuccess: (p) => { setPlan(p); setFailure(''); setDone({}); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const showPlan = () => { setTouched(true); if (valid) planMut.mutate(); };

  const applyMut = useMutation({
    mutationFn: ({ end, confirm }: { end: WgEndKey; confirm: boolean }) =>
      wireguardTunnelsApi.apply(plan!.ends[end]!.device_id, body(), confirm).then((r) => ({ end, data: r.data, res: r })),
    onSuccess: ({ end, data, res }) => {
      guard.onSuccess(res);
      if (data.id) setTunnelId(data.id);
      setDone((d) => ({ ...d, [end]: [data.message, ...(data.warnings ?? [])].join(' ') }));
      setFailure('');
      qc.invalidateQueries({ queryKey: ['wireguard-tunnels'] });
      qc.invalidateQueries({ queryKey: ['tunnels'] });
    },
  });
  const apply = (end: WgEndKey) => {
    const fail = (e: unknown) => setFailure(`${nameOf(end)}: ${errMsg(e)}`);
    applyMut.mutate({ end, confirm: false }, { onError: guard.onError(() => applyMut.mutate({ end, confirm: true }, { onError: fail }), fail) });
  };

  const setEnd = (e: WgEndKey, patch: Partial<EndForm>) => { setEnds((x) => ({ ...x, [e]: { ...x[e], ...patch } })); setPlan(null); };
  const field = (error: string | null | undefined) => touched && error ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{error}</p> : null;

  const order = plan?.order ?? [];
  const next = order.find((e) => !done[e]);
  const anyProblem = plan && order.some((e) => plan.ends[e]?.problems.length);
  const behindNat = ENDS.find((e) => !ends[e].address.trim());

  const endBlock = (e: WgEndKey) => {
    const f = factsOf[e];
    const err = e === 'a'
      ? { device: errors.aDevice, nets: errors.aNets, address: errors.aAddress, port: errors.aPort }
      : { device: errors.bDevice, nets: errors.bNets, address: errors.bAddress, port: errors.bPort };
    return (
      <div className="space-y-2 rounded-lg border border-gray-200 dark:border-slate-700 p-3">
        <span className="text-sm font-medium text-gray-800 dark:text-slate-200">{SITE[e]}</span>
        <div>
          <DevicePicker devices={devices} value={ends[e].deviceId} disabled={editing}
            onChange={(id) => setEnd(e, { deviceId: id })} describe={(d) => d.ros_version ?? null} placeholder="Choose the device" />
          {field(err.device)}
          {f.isFetching && <p className={clsx(hint, 'flex items-center gap-1')}><Loader2 className="w-3 h-3 animate-spin" /> Reading it…</p>}
          {f.error && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{errMsg(f.error)}</p>}
        </div>
        {routing === 'static' && <div>
          <label className="label">Its networks in the tunnel</label>
          <input className="input font-mono text-xs" value={ends[e].nets} onChange={(ev) => setEnd(e, { nets: ev.target.value })} placeholder="10.1.0.0/24, 10.1.10.0/24" />
          {field(err.nets)}
          {f.data && f.data.networks.length > 0 && (
            <p className={hint}>On it: {f.data.networks.map((n) => `${n.network} (${n.interface})`).join(', ')}. Keep only the ones the other site should reach.</p>
          )}
        </div>}
        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label className="label">Reached at</label>
            <input className="input font-mono text-xs" value={ends[e].address} onChange={(ev) => setEnd(e, { address: ev.target.value })}
              placeholder="Empty when it's behind NAT" disabled={locked} />
            {field(err.address)}
            {f.data && f.data.wan.length > 0 && (
              <p className={hint}>Its internet side: {[...f.data.wan.map((w) => `${w.address}${w.private ? ' (private: behind NAT?)' : ''}`), ...(f.data.cloud_name ? [f.data.cloud_name] : [])].join(', ')}</p>
            )}
          </div>
          <div>
            <label className="label">Listen port</label>
            <input className="input font-mono text-xs" value={ends[e].port} onChange={(ev) => setEnd(e, { port: ev.target.value.trim() })} disabled={locked} />
            {field(err.port)}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-3xl mx-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{editing ? `Edit WireGuard Tunnel ${tunnel.name}` : 'New Site-to-Site WireGuard Tunnel'}</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            Joins two routers with a WireGuard interface of their own each, <code>wg-{name || 'name'}</code>, so a main router with several sites has one per site.
            Keys are made for you. Each router is set up on its own, under Change Guard, and its firewall gets only what it needs.
          </p>
          {locked && (
            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5"><Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              This tunnel is locked: only its networks (what its peers allow) can change. {tunnel?.lock_reason}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Name</label>
              <input className="input" value={name} onChange={(e) => { setName(e.target.value.toLowerCase()); setPlan(null); }} placeholder="branch-2" maxLength={20} disabled={editing} />
              {field(errors.name)}
            </div>
            <div>
              <label className="label">Routing</label>
              <select className="input" value={routing} onChange={(e) => { setRouting(e.target.value as WgRouting); setPlan(null); }} disabled={locked}>
                <option value="static">Static routes</option>
                <option value="ospf">OSPF</option>
              </select>
              <p className={hint}>
                {routing === 'static'
                  ? 'Each router gets routes to the other’s networks through the tunnel.'
                  : 'The new interface joins OSPF on each router, point-to-point, in its backbone area. Both routers must already run OSPF; the networks they share come from it.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {endBlock('a')}
            {endBlock('b')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Link subnet</label>
              <div className="flex gap-2">
                <input className="input font-mono text-xs flex-1" value={link} onChange={(e) => { setLink(e.target.value.trim()); setPlan(null); }} disabled={locked} />
                {!locked && <button type="button" className="btn-secondary text-xs px-2" onClick={() => { setLink(freeLinkSubnet([link, ...all])); setPlan(null); }}>Suggest</button>}
              </div>
              {field(errors.link)}
              <p className={hint}>A /30 or /31 for the two ends of the tunnel. {nameOf('a')} takes the first address, {nameOf('b')} the second.</p>
            </div>
            <div className="text-[11px] text-gray-500 dark:text-slate-400 self-end pb-2">
              {!ends.a.deviceId || !ends.b.deviceId
                ? 'Leave an end’s address empty when it’s behind NAT: it connects to the other end, which waits for it.'
                : behindNat
                ? `${nameOf(behindNat)} has no address the other can reach, so it connects to ${nameOf(behindNat === 'a' ? 'b' : 'a')}, with a keepalive every 25 seconds to keep its NAT open.`
                : 'Both ends can be reached, so either one can start the tunnel.'}
            </div>
          </div>

          {failure && <p className="text-xs text-red-600 dark:text-red-400">{failure}</p>}

          {!plan && (
            <div className="flex items-center gap-2">
              <button className="btn-primary text-sm inline-flex items-center gap-2" onClick={showPlan} disabled={planMut.isPending}>
                {planMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />} Show the plan
              </button>
              <button className="btn-secondary text-sm ml-auto" onClick={onClose}>Close</button>
            </div>
          )}

          {plan && (
            <div className="space-y-3 border-t border-gray-200 dark:border-slate-700 pt-4">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">The Plan</h3>
              {plan.warnings.map((w) => (
                <p key={w} className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w}</p>
              ))}
              {order.map((e, i) => {
                const p = plan.ends[e]!;
                return (
                  <div key={e} className="rounded-lg border border-gray-200 dark:border-slate-700 p-3 space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-medium text-gray-800 dark:text-slate-200">
                      {done[e] ? <Check className="w-4 h-4 text-green-600" /> : <span className="text-xs text-gray-400">{i + 1}.</span>}
                      {p.name}
                      <span className="text-xs font-normal text-gray-500 dark:text-slate-400">{p.steps.length ? `${p.steps.length} change${p.steps.length === 1 ? '' : 's'}` : 'nothing to change'}</span>
                    </div>
                    {p.problems.map((x) => <p key={x} className="text-xs text-red-600 dark:text-red-400">{x}</p>)}
                    {p.warnings.map((x) => <p key={x} className="text-xs text-amber-700 dark:text-amber-400">{x}</p>)}
                    {p.steps.length > 0 && (
                      <details className="text-xs text-gray-600 dark:text-slate-300">
                        <summary className="cursor-pointer select-none">What changes</summary>
                        <ol className="list-decimal ml-5 mt-1 space-y-0.5">{p.steps.map((s, j) => <li key={j}>{s.description}</li>)}</ol>
                      </details>
                    )}
                    {done[e] && <p className="text-xs text-green-600 dark:text-green-400">{done[e]}</p>}
                  </div>
                );
              })}

              <GuardedWriteUi state={guard} deviceId={next ? plan.ends[next]!.device_id : plan.ends[order[0]]!.device_id}
                deviceName={next ? plan.ends[next]!.name : undefined} pending={applyMut.isPending} />

              <div className="flex items-center gap-2 flex-wrap">
                {next ? (
                  <button className="btn-primary text-sm inline-flex items-center gap-2" onClick={() => apply(next)} disabled={applyMut.isPending || !!anyProblem}>
                    {applyMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                    Set up {plan.ends[next]!.name} ({order.indexOf(next) + 1} of {order.length})
                  </button>
                ) : (
                  <span className="text-sm text-green-600 dark:text-green-400 inline-flex items-center gap-1.5"><Check className="w-4 h-4" />
                    Both ends are set up. The tunnel comes up at the first handshake; its state shows on this page within a minute.</span>
                )}
                {next && !Object.keys(done).length && (
                  <ReviewChangesButton className="text-sm" deviceName={order.map((e) => plan.ends[e]!.name).join(' and ')} disabled={applyMut.isPending || !!anyProblem}
                    requests={() => order.map((e) => () => wireguardTunnelsApi.apply(plan.ends[e]!.device_id, body()))} />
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
