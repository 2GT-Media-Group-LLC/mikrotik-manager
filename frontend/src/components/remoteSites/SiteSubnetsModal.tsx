import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, Network, X } from 'lucide-react';
import { remoteSitesApi, type RemoteSiteSubnetsResponse } from '../../services/api';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { apiErrorMessage } from '../../utils/apiError';
import { buildRemoteSiteLanScript, collectorProblem } from '../../utils/remoteSiteScript';
import { copyScript } from '../../utils/remoteSiteScriptSave';
import { checkSubnetsText, otherSites } from '../../utils/remoteSiteSubnets';
import type { WizardSite } from '../../utils/remoteSiteWizard';
import { HUBS_KEY } from './hubsKey';
import { Notice, Warnings, fieldError, hint } from './parts';
import { REMOTE_SITES_KEY, useRemoteSites } from './queries';

/**
 * The networks behind a connected site's router (#711). Saving sets the
 * hub's side, its peer and routes, under Change Guard. The site router needs
 * its own rules for them, given here as commands to paste: they hold no key,
 * so unlike the site's script they can be shown at any time.
 */
export default function SiteSubnetsModal({ site, suggested, onClose }: {
  site: WizardSite;
  /** Networks its peer on the hub was given by hand: the form starts with them. */
  suggested?: string[] | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const [typed, setTyped] = useState((suggested ?? site.subnets).join(', '));
  const [saved, setSaved] = useState(site.subnets);
  const [result, setResult] = useState<RemoteSiteSubnetsResponse | null>(null);
  const [error, setError] = useState('');
  const [copy, setCopy] = useState<{ ok: boolean; message: string } | null>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const hub = site.hub_name ?? 'the hub';
  const { data: sites = [] } = useRemoteSites();
  const { data: hubs } = useQuery({ queryKey: HUBS_KEY, queryFn: () => remoteSitesApi.hubs().then((r) => r.data), staleTime: 60_000 });
  const check = checkSubnetsText(typed, {
    hubName: hub, tunnel: site.hub_tunnel_address, sites: otherSites(sites, site.hub_device_id, site.id),
    hubNetworks: hubs?.find((h) => h.device_id === site.hub_device_id)?.networks ?? [],
  });

  const save = useMutation({
    mutationFn: (confirm: boolean) => remoteSitesApi.subnets(site.id, check.subnets, confirm),
    onSuccess: (res) => {
      guard.onSuccess(res);
      setError('');
      setResult(res.data);
      if (res.data.remote_site) setSaved(res.data.remote_site.subnets);
      void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
    },
    onError: guard.onError(() => save.mutate(true), (e) => setError(apiErrorMessage(e, 'Couldn’t set the subnets'))),
  });

  // NetFlow back to MikroMan: kept with the site, so the commands stay the same next time.
  const flowKey = ['remote-site-netflow', site.id];
  const flow = useQuery({ queryKey: flowKey, queryFn: () => remoteSitesApi.netflow(site.id).then((r) => r.data) });
  const setFlow = useMutation({
    mutationFn: (enabled: boolean) => remoteSitesApi.setNetflow(site.id, enabled),
    onSuccess: (res) => { qc.setQueryData(flowKey, res.data); setFlowTouched(true); setCopy(null); },
  });
  const [flowTouched, setFlowTouched] = useState(false);
  const target = flow.data?.collector ?? null;
  const flowProblem = target ? collectorProblem(target, { hubTunnelAddress: site.hub_tunnel_address, subnets: saved, hubEndpoint: site.hub_endpoint }) : null;
  const collector = flow.data?.enabled && target && !flowProblem ? target : null;

  const script = useMemo(() => buildRemoteSiteLanScript({ hubTunnelAddress: site.hub_tunnel_address, subnets: saved, collector }),
    [site.hub_tunnel_address, saved, collector]);
  // Not before the choice is known: commands without it would take the way to the collector off.
  const showScript = flow.data !== undefined && (saved.length > 0 || result !== null || collector !== null || flowTouched);
  const copyIt = async () => {
    const r = await copyScript(script, navigator.clipboard);
    setCopy(r.ok ? { ok: true, message: '' } : { ok: false, message: r.message });
    if (!r.ok) { text.current?.focus(); text.current?.select(); }
  };
  const failed = !!result && (!!result.undo_failed || !!result.guard?.auto_reverting);

  return (
    <div className="fixed inset-0 !mt-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Network className="w-4 h-4" /> Subnets Behind {site.name}
          </h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-sm text-gray-700 dark:text-slate-200">
            Devices in these networks can be managed too, each at its own address: {hub} sends their addresses through
            the site&apos;s tunnel. Then add them with <strong>Connect via</strong> set to {hub}&apos;s jump host.
          </p>
          <div>
            <label className="label" htmlFor="site-subnets">1. On {hub}</label>
            <input id="site-subnets" className="input mono" value={typed} autoFocus placeholder="192.168.62.0/24"
              onChange={(e) => { setTyped(e.target.value); setResult(null); }} />
            {check.error ? <p className={fieldError}>{check.error}</p>
              : <p className={hint}>Separate several with commas. Leave empty to reach only the site&apos;s router.</p>}
          </div>
          {error && <Notice tone="bad">{error}</Notice>}
          {result && <Notice tone={failed ? 'warn' : 'good'}>{result.message}</Notice>}
          <Warnings items={result?.warnings} />
          <GuardedWriteUi state={guard} deviceId={site.hub_device_id} deviceName={site.hub_name} pending={save.isPending} />
          <div className="flex flex-wrap justify-end gap-2">
            <ReviewChangesButton request={() => remoteSitesApi.subnets(site.id, check.subnets)} deviceName={site.hub_name}
              onApply={() => save.mutate(false)} applyLabel="Save subnets" disabled={check.error !== null || save.isPending} />
            <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={check.error !== null || save.isPending}
              onClick={() => save.mutate(false)}>
              {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />} {save.isPending ? 'Saving…' : 'Save subnets'}
            </button>
          </div>

          <div>
            <p className="label">2. NetFlow to MikroMan (optional)</p>
            {flow.error ? <Notice tone="bad">{apiErrorMessage(flow.error, 'Couldn’t read the NetFlow setting')}</Notice>
              : target ? (
                <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-slate-200">
                  <input type="checkbox" className="mt-0.5" checked={flow.data?.enabled === true} disabled={setFlow.isPending || (!!flowProblem && !flow.data?.enabled)}
                    onChange={(e) => setFlow.mutate(e.target.checked)} />
                  <span>Send NetFlow to MikroMan at <span className="mono">{target.address}</span> through the tunnel</span>
                </label>
              ) : <p className={hint}>{flow.isLoading ? 'Loading…' : 'Set the Collector Address under Network Services → NetFlow first.'}</p>}
            {target && flowProblem && <p className={fieldError}>{flowProblem}</p>}
            {setFlow.error && <p className={fieldError}>{apiErrorMessage(setFlow.error, 'Couldn’t save that')}</p>}
            {target && !flowProblem && (
              <p className={hint}>
                Without it, the site&apos;s devices have no way to {target.address}. The commands below set it up on the site&apos;s router.
                If {hub}&apos;s firewall limits what it forwards, it also has to accept UDP {target.port} from the tunnel to {target.address}.
              </p>
            )}
          </div>

          {showScript && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="label">3. On {site.name}&apos;s router</span>
                <button type="button" onClick={() => { void copyIt(); }} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1">
                  {copy?.ok ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />} {copy?.ok ? 'Copied' : 'Copy'}
                </button>
              </div>
              <textarea ref={text} readOnly value={script} rows={10} spellCheck={false} wrap="off" aria-label="Commands for the site router"
                onFocus={(e) => e.currentTarget.select()}
                className="w-full text-xs font-mono bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg p-3 max-h-60 overflow-auto whitespace-pre resize-y text-gray-800 dark:text-slate-200" />
              {copy && !copy.ok && <Notice tone="warn" className="mt-2">{copy.message}</Notice>}
              <p className={hint}>
                {saved.length > 0
                  ? <>Paste this into the router&apos;s terminal{collector ? '' : ', unless the site’s script was made with these subnets'}. It lets {hub} reach
                    API, API-SSL and SSH in {saved.join(', ')} and nothing else, and makes the devices answer this router whatever their gateway is.</>
                  : collector ? <>Paste this into the router&apos;s terminal to send NetFlow through the tunnel.</>
                    : <>Paste this into the router&apos;s terminal to take off what earlier commands added.</>}
                {collector && saved.length > 0 && <> NetFlow to {collector.address} goes through the tunnel.</>}
              </p>
            </div>
          )}
          <div className="flex justify-end">
            <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
