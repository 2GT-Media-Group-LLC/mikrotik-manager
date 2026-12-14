import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Eye, EyeOff, Loader2, RefreshCw, X } from 'lucide-react';
import clsx from 'clsx';
import {
  devicesApi, ipsecTunnelsApi, type IpsecCipher, type IpsecDh, type IpsecEndKey, type IpsecFacts, type IpsecLinkInput,
  type IpsecMode, type IpsecPlanView, type IpsecTunnelRequest, type IpsecTunnelView,
} from '../../services/api';
import DevicePicker from '../common/DevicePicker';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import {
  CIPHER_LABEL, DH_LABEL, freeLinkSubnet, generatePsk, ipToInt, isPeerAddress, overlaps, parseCidr, parseSubnets, pskError, tunnelNameError,
} from '../../utils/ipsecTunnel';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const hint = 'text-[11px] text-gray-500 dark:text-slate-400 mt-1';
const SITE: Record<IpsecEndKey, string> = { a: 'First site', b: 'Second site' };

/** Where the other end reaches this device: a public address on it, else its IP Cloud name. */
function suggestedAddress(f: IpsecFacts | undefined): string {
  if (!f) return '';
  return f.wan.find((w) => !w.private)?.address ?? f.cloud_name ?? '';
}

type LinkForm = IpsecLinkInput;

/**
 * Site-to-site IPsec (#469, from Ron): two sites' networks joined by an IKEv2
 * tunnel, policy-based or route-based (XFRM, RouterOS 7.25+, one or two links).
 * Each managed end is set up on its own, under Change Guard.
 */
export default function IpsecTunnelModal({ tunnel, onClose }: { tunnel?: IpsecTunnelView; onClose: () => void }) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const editing = !!tunnel;
  const cfg = tunnel?.config;
  // Both sites' devices, not only the chosen site's: a tunnel joins two (#605).
  const { data: devices = [] } = useQuery({ queryKey: ['devices', 'all-sites'], queryFn: () => devicesApi.listAllSites().then((r) => r.data), staleTime: 60_000 });

  const [name, setName] = useState(cfg?.name ?? '');
  const [mode, setMode] = useState<IpsecMode>(cfg?.mode ?? 'route');
  const [aDevice, setADevice] = useState<number | null>(cfg?.a.deviceId ?? null);
  const [bDevice, setBDevice] = useState<number | null>(cfg?.b.deviceId ?? null);
  const [bExternal, setBExternal] = useState(!!cfg && cfg.b.deviceId === null);
  const [bLabel, setBLabel] = useState(cfg && cfg.b.deviceId === null ? cfg.b.name : '');
  const [aNets, setANets] = useState(cfg?.a.subnets.join(', ') ?? '');
  const [bNets, setBNets] = useState(cfg?.b.subnets.join(', ') ?? '');
  const [links, setLinks] = useState<LinkForm[]>(cfg?.links ?? [{ aAddress: '', bAddress: '', tunnel: '172.31.255.0/30', distance: 1 }]);
  const [initiator, setInitiator] = useState<IpsecEndKey>(cfg?.initiator ?? 'a');
  const [dh, setDh] = useState<IpsecDh>(cfg?.dh ?? 'ecp256');
  const [cipher, setCipher] = useState<IpsecCipher>(cfg?.cipher ?? 'aes-256-gcm');
  const [psk, setPsk] = useState(editing ? '' : generatePsk());
  const [showPsk, setShowPsk] = useState(!editing);
  const [touched, setTouched] = useState(false);
  const [plan, setPlan] = useState<IpsecPlanView | null>(null);
  const [tunnelId, setTunnelId] = useState<number | undefined>(tunnel?.id);
  const [done, setDone] = useState<Partial<Record<IpsecEndKey, string>>>({});
  const [failure, setFailure] = useState('');
  const [copied, setCopied] = useState(false);

  const facts = (id: number | null) => ({
    queryKey: ['ipsec-facts', id],
    queryFn: () => ipsecTunnelsApi.facts(id!).then((r) => r.data),
    enabled: id != null,
    retry: false,
    staleTime: 60_000,
  });
  const aFacts = useQuery(facts(aDevice));
  const bFacts = useQuery(facts(bExternal ? null : bDevice));

  // A device chosen fills its networks and address, unless already filled.
  const [filled, setFilled] = useState<Record<string, IpsecFacts | undefined>>({});
  for (const [end, f] of [['a', aFacts.data], ['b', bExternal ? undefined : bFacts.data]] as const) {
    if (!f || filled[end] === f || editing) continue;
    setFilled((x) => ({ ...x, [end]: f }));
    const nets = f.networks.map((n) => n.network).join(', ');
    if (end === 'a') setANets(nets); else setBNets(nets);
    const addr = suggestedAddress(f);
    setLinks((ls) => ls.map((l, i) => (i === 0 ? { ...l, [end === 'a' ? 'aAddress' : 'bAddress']: addr } : l)));
  }

  const aName = devices.find((d) => d.id === aDevice)?.name ?? 'the first site';
  const bName = bExternal ? (bLabel || 'the other device') : devices.find((d) => d.id === bDevice)?.name ?? 'the second site';
  const endName = (e: IpsecEndKey) => (e === 'a' ? aName : bName);
  const a = parseSubnets(aNets);
  const b = parseSubnets(bNets);

  const linkErrors = links.map((l, i) => {
    const e: Partial<Record<keyof LinkForm, string>> = {};
    for (const [k, end] of [['aAddress', 'a'], ['bAddress', 'b']] as const) {
      const v = l[k].trim();
      if (!v && end !== initiator) e[k] = 'Needed: this end waits for the other to start the tunnel.';
      else if (v && !isPeerAddress(v)) e[k] = 'An IPv4 address or a DNS name.';
      else if (mode === 'route' && ipToInt(v) === null) e[k] = 'Route-based needs the IPv4 address on the device itself. Use policy-based for an end behind NAT or with a dynamic address.';
    }
    if (mode === 'route') {
      const t = parseCidr(l.tunnel);
      if (!t || (t.prefix !== 30 && t.prefix !== 31)) e.tunnel = 'A /30 or /31.';
      else if ([...a.subnets, ...b.subnets].some((s) => overlaps(parseCidr(s)!, t))) e.tunnel = 'Overlaps a site network.';
      else if (i === 1 && parseCidr(links[0].tunnel) && overlaps(parseCidr(links[0].tunnel)!, t)) e.tunnel = 'Overlaps the first link.';
      if (!Number.isInteger(l.distance) || l.distance < 1 || l.distance > 254) e.distance = '1 to 254.';
      else if (i === 1 && l.distance === links[0].distance) e.distance = 'Use a different distance from the first link.';
    }
    return e;
  });
  const crossOverlap = a.subnets.flatMap((x) => b.subnets.filter((y) => overlaps(parseCidr(x)!, parseCidr(y)!)).map((y) => `${x} and ${y} overlap.`))[0] ?? null;
  const errors = {
    name: editing ? null : tunnelNameError(name),
    a: !aDevice ? 'Choose the device.' : a.error,
    bDevice: bExternal ? (bLabel.trim() ? null : 'Name the other device.') : !bDevice ? 'Choose the device.' : bDevice === aDevice ? 'Choose a different device.' : null,
    b: b.error ?? crossOverlap,
    psk: pskError(psk, editing),
  };
  const valid = Object.values(errors).every((e) => !e) && linkErrors.every((e) => !Object.keys(e).length);

  const body = (): IpsecTunnelRequest => ({
    ...(tunnelId ? { id: tunnelId } : {}),
    name, mode, initiator, dh, cipher, psk,
    a: { deviceId: aDevice, name: aName, subnets: a.subnets },
    b: { deviceId: bExternal ? null : bDevice, name: bExternal ? bLabel.trim() : bName, subnets: b.subnets },
    links: links.map((l) => ({ ...l, aAddress: l.aAddress.trim().toLowerCase(), bAddress: l.bAddress.trim().toLowerCase() })),
  });

  const planMut = useMutation({
    mutationFn: () => ipsecTunnelsApi.plan(body()).then((r) => r.data),
    onSuccess: (p) => { setPlan(p); setFailure(''); setDone({}); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const showPlan = () => { setTouched(true); if (valid) planMut.mutate(); };

  const applyMut = useMutation({
    mutationFn: ({ end, confirm }: { end: IpsecEndKey; confirm: boolean }) =>
      ipsecTunnelsApi.apply(plan!.ends[end]!.device_id, body(), confirm).then((r) => ({ end, data: r.data, res: r })),
    onSuccess: ({ end, data, res }) => {
      guard.onSuccess(res);
      if (data.id) setTunnelId(data.id);
      setDone((d) => ({ ...d, [end]: [data.message, ...(data.warnings ?? [])].join(' ') }));
      setFailure('');
      qc.invalidateQueries({ queryKey: ['ipsec-tunnels'] });
      qc.invalidateQueries({ queryKey: ['tunnels'] });
    },
  });
  const apply = (end: IpsecEndKey) => {
    const fail = (e: unknown) => setFailure(`${endName(end)}: ${errMsg(e)}`);
    applyMut.mutate({ end, confirm: false }, { onError: guard.onError(() => applyMut.mutate({ end, confirm: true }, { onError: fail }), fail) });
  };

  const setLink = (i: number, patch: Partial<LinkForm>) => { setLinks((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l))); setPlan(null); };
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPlan(null); };
  const field = (error: string | null | undefined) => touched && error ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{error}</p> : null;

  const managedOrder = plan?.order ?? [];
  const next = managedOrder.find((e) => !done[e]);
  const anyProblem = plan && managedOrder.some((e) => plan.ends[e]?.problems.length);
  const ext = plan?.external;
  const copyExternal = () => {
    if (!ext) return;
    void navigator.clipboard?.writeText(ext.settings.map((s) => `${s.label}: ${s.value}`).join('\n')).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  };

  const endBlock = (end: IpsecEndKey) => {
    const f = end === 'a' ? aFacts : bFacts;
    const external = end === 'b' && bExternal;
    return (
      <div className="space-y-2 rounded-lg border border-gray-200 dark:border-slate-700 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-gray-800 dark:text-slate-200">{SITE[end]}</span>
          {end === 'b' && !editing && (
            <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-slate-300">
              <input type="checkbox" checked={bExternal} onChange={(e) => edit(setBExternal)(e.target.checked)} />
              Not in MikroTik Manager
            </label>
          )}
        </div>
        {external ? (
          <div>
            <input className="input" value={bLabel} onChange={(e) => edit(setBLabel)(e.target.value)} placeholder="Its name, e.g. Head office firewall" maxLength={64} disabled={editing} />
            {field(errors.bDevice)}
            <p className={hint}>Another vendor, or a MikroTik you set up yourself. You get the settings to enter on it.</p>
          </div>
        ) : (
          <div>
            <DevicePicker devices={devices} value={end === 'a' ? aDevice : bDevice} disabled={editing}
              onChange={(id) => { (end === 'a' ? setADevice : setBDevice)(id); setPlan(null); }}
              describe={(d) => d.ros_version ?? null} placeholder="Choose the device" />
            {field(end === 'a' ? (aDevice ? null : errors.a) : errors.bDevice)}
            {f.isFetching && <p className={clsx(hint, 'flex items-center gap-1')}><Loader2 className="w-3 h-3 animate-spin" /> Reading it…</p>}
            {f.error && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{errMsg(f.error)}</p>}
          </div>
        )}
        <div>
          <label className="label">Its networks in the tunnel</label>
          <input className="input font-mono text-xs" value={end === 'a' ? aNets : bNets}
            onChange={(e) => edit(end === 'a' ? setANets : setBNets)(e.target.value)} placeholder="10.1.0.0/24, 10.1.10.0/24" />
          {field(end === 'a' ? (aDevice ? a.error : null) : errors.b)}
          {!external && f.data && f.data.networks.length > 0 && (
            <p className={hint}>On it: {f.data.networks.map((n) => `${n.network} (${n.interface})`).join(', ')}. Keep only the ones the other site should reach.</p>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-3xl mx-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{editing ? `Edit IPsec Tunnel ${tunnel.name}` : 'New Site-to-Site IPsec Tunnel'}</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            Joins two sites&rsquo; networks with an IKEv2 tunnel and a pre-shared key. Each device is set up on its own, under Change Guard,
            and its firewall gets only what it needs. Everything it adds is named <code>mtm-{name || 'name'}</code>, so the tunnel can be changed or removed here later.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Name</label>
              <input className="input" value={name} onChange={(e) => edit(setName)(e.target.value.toLowerCase())} placeholder="office-2" maxLength={23} disabled={editing} />
              {field(errors.name)}
            </div>
            <div>
              <label className="label">Type</label>
              <select className="input" value={mode} onChange={(e) => {
                const m = e.target.value as IpsecMode;
                setMode(m); setPlan(null);
                if (m === 'policy') setLinks((ls) => ls.slice(0, 1));
              }} disabled={editing}>
                <option value="route">Route-based (GRE over IPsec)</option>
                <option value="policy">Policy-based</option>
              </select>
              <p className={hint}>
                {mode === 'route'
                  ? 'Each link is a GRE interface inside IPsec: routes decide what goes through it, and a second link takes over when the first goes down. Both ends need their public address on the device itself.'
                  : 'A policy for each pair of networks. Works with any IKEv2 device and through NAT, with one link.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {endBlock('a')}
            {endBlock('b')}
          </div>

          <div className="space-y-2">
            <label className="label">Starts the tunnel</label>
            <div className="flex gap-4 text-sm flex-wrap">
              {(['a', 'b'] as IpsecEndKey[]).map((e) => (
                <label key={e} className="flex items-center gap-1.5">
                  <input type="radio" checked={initiator === e} onChange={() => edit(setInitiator)(e)} /> {endName(e)}
                </label>
              ))}
            </div>
            <p className={hint}>The other end waits for it.{mode === 'policy' ? ' An end without a fixed address (behind NAT, or a dynamic one) must be the one that starts.' : ''}</p>
          </div>

          {links.map((l, i) => (
            <div key={i} className="space-y-2 rounded-lg border border-gray-200 dark:border-slate-700 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-gray-800 dark:text-slate-200">{links.length > 1 ? `Link ${i + 1}${i === 0 ? ' (main)' : ' (backup)'}` : 'Link'}</span>
                {i === 1 && <button className="text-xs text-red-600 dark:text-red-400 hover:underline" onClick={() => { setLinks((ls) => ls.slice(0, 1)); setPlan(null); }}>Remove link 2</button>}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['a', 'b'] as IpsecEndKey[]).map((e) => {
                  const k = e === 'a' ? 'aAddress' : 'bAddress';
                  const f = (e === 'a' ? aFacts : bFacts).data;
                  return (
                    <div key={e}>
                      <label className="label">{endName(e)} is reached at</label>
                      <input className="input font-mono text-xs" value={l[k]} onChange={(ev) => setLink(i, { [k]: ev.target.value })}
                        placeholder={mode === 'route' ? '203.0.113.10' : e === initiator ? 'Empty if it has no fixed address' : '203.0.113.10 or office.example.com'} />
                      {field(linkErrors[i][k])}
                      {f && !(e === 'b' && bExternal) && f.wan.length > 0 && (
                        <p className={hint}>Its internet side: {[...f.wan.map((w) => `${w.address}${w.private ? ' (private: behind NAT?)' : ''}`), ...(f.cloud_name ? [f.cloud_name] : [])].join(', ')}</p>
                      )}
                    </div>
                  );
                })}
                {mode === 'route' && <>
                  <div>
                    <label className="label">Link subnet</label>
                    <input className="input font-mono text-xs" value={l.tunnel} onChange={(e) => setLink(i, { tunnel: e.target.value.trim() })} />
                    {field(linkErrors[i].tunnel)}
                    <p className={hint}>A /30 or /31 for the two ends of the GRE interface. {aName} takes the first address, {bName} the second.</p>
                  </div>
                  <div>
                    <label className="label">Distance</label>
                    <input className="input" type="number" min={1} max={254} value={l.distance} onChange={(e) => setLink(i, { distance: Number(e.target.value) })} />
                    {field(linkErrors[i].distance)}
                    <p className={hint}>The routes&rsquo; distance: the link with the lowest carries the traffic.</p>
                  </div>
                </>}
              </div>
            </div>
          ))}
          {mode === 'route' && links.length === 1 && (
            <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                One link: when it fails, the sites lose each other until it comes back. A second link over another WAN, with a higher distance,
                takes over by itself.{' '}
                <button className="underline" onClick={() => {
                  setLinks((ls) => [...ls, { aAddress: '', bAddress: '', tunnel: freeLinkSubnet([ls[0].tunnel, ...a.subnets, ...b.subnets]), distance: ls[0].distance + 1 }]);
                  setPlan(null);
                }}>Add a second link</button>
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-3">
              <label className="label">Pre-shared key</label>
              <div className="flex gap-2">
                <input className="input font-mono text-xs flex-1" type={showPsk ? 'text' : 'password'} autoComplete="new-password" value={psk}
                  onChange={(e) => edit(setPsk)(e.target.value)} placeholder={editing ? 'Leave empty to keep the one on the devices' : ''} />
                <button type="button" className="btn-secondary text-xs px-2" onClick={() => setShowPsk((s) => !s)} title={showPsk ? 'Hide' : 'Show'}>
                  {showPsk ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
                <button type="button" className="btn-secondary text-xs px-2 inline-flex items-center gap-1" onClick={() => { edit(setPsk)(generatePsk()); setShowPsk(true); }}>
                  <RefreshCw className="w-3.5 h-3.5" /> New
                </button>
              </div>
              {field(errors.psk)}
              <p className={hint}>Sent to the devices only; MikroTik Manager doesn&rsquo;t keep it.{bExternal ? ' Copy it for the other device.' : ''}</p>
            </div>
            <div>
              <label className="label">Diffie-Hellman group</label>
              <select className="input" value={dh} onChange={(e) => edit(setDh)(e.target.value as IpsecDh)}>
                {Object.entries(DH_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Encryption</label>
              <select className="input" value={cipher} onChange={(e) => edit(setCipher)(e.target.value as IpsecCipher)}>
                {Object.entries(CIPHER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div className="text-[11px] text-gray-500 dark:text-slate-400 self-end pb-2">Group 19 and AES-256-GCM are recommended. Phase 1 is AES-256 with SHA-256; the group is used for PFS too.</div>
          </div>
          {!dh.startsWith('ecp') && (
            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              This group is weaker than groups 19, 20 and 21. Use it only when the other end can&rsquo;t do better.</p>
          )}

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
              {managedOrder.map((e, i) => {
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
              {ext && (
                <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-gray-800 dark:text-slate-200">Set up {ext.name} by hand</span>
                    <button className="btn-secondary text-xs inline-flex items-center gap-1" onClick={copyExternal}>
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} Copy
                    </button>
                  </div>
                  <table className="text-xs w-full"><tbody>
                    {ext.settings.map((s) => (
                      <tr key={s.label}><td className="pr-3 py-0.5 text-gray-500 dark:text-slate-400 whitespace-nowrap align-top">{s.label}</td><td className="font-mono break-all">{s.value}</td></tr>
                    ))}
                  </tbody></table>
                </div>
              )}

              <GuardedWriteUi state={guard} deviceId={next ? plan.ends[next]!.device_id : plan.ends[managedOrder[0]]!.device_id}
                deviceName={next ? plan.ends[next]!.name : undefined} pending={applyMut.isPending} />

              <div className="flex items-center gap-2 flex-wrap">
                {next ? (
                  <button className="btn-primary text-sm inline-flex items-center gap-2" onClick={() => apply(next)} disabled={applyMut.isPending || !!anyProblem}>
                    {applyMut.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                    Set up {plan.ends[next]!.name}{managedOrder.length > 1 ? ` (${managedOrder.indexOf(next) + 1} of ${managedOrder.length})` : ''}
                  </button>
                ) : (
                  <span className="text-sm text-green-600 dark:text-green-400 inline-flex items-center gap-1.5"><Check className="w-4 h-4" />
                    {managedOrder.length > 1 ? 'Both ends are set up.' : 'Set up.'} The tunnel comes up when {endName(initiator)} connects; its state shows on this page within a minute.</span>
                )}
                {next && !Object.keys(done).length && (
                  <ReviewChangesButton className="text-sm" deviceName={managedOrder.map((e) => plan.ends[e]!.name).join(' and ')} disabled={applyMut.isPending || !!anyProblem}
                    requests={() => managedOrder.map((e) => () => ipsecTunnelsApi.apply(plan.ends[e]!.device_id, body()))} />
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
