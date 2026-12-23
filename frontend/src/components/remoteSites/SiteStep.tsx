import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, KeyRound, Loader2, Plus } from 'lucide-react';
import { remoteSitesApi, sitesApi, type RemoteSiteCreateResponse, type RemoteSiteHub } from '../../services/api';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi, guardOutcomeMessage } from '../ChangeGuardDialog';
import { useAuthStore } from '../../store/authStore';
import { useSiteStore } from '../../store/siteStore';
import { apiErrorMessage } from '../../utils/apiError';
import { createOutcome, endpointInUse, siteFormErrors, siteSubnet, type HubOption } from '../../utils/remoteSiteWizard';
import { createRemoteSite, type SiteKeys } from '../../utils/remoteSiteKeys';
import { checkSubnetsText, otherSites } from '../../utils/remoteSiteSubnets';
import { Notice, fieldError, hint } from './parts';
import { CREATE_MUTATION_KEY, useRemoteSites } from './queries';

/** The sites this account may add a router to, as Add Device offers them; the one in view first. */
function useSiteChoices() {
  const siteRoles = useAuthStore((s) => s.user?.siteRoles);
  const current = useSiteStore((s) => s.currentSiteId);
  const { data: all = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 60_000 });
  const sites = siteRoles ? all.filter((s) => ['admin', 'operator'].includes(siteRoles[String(s.id)] ?? '')) : all;
  const preferred = sites.find((s) => s.id === current)?.id ?? sites.find((s) => s.is_default)?.id ?? sites[0]?.id ?? null;
  return { sites, preferred };
}

/**
 * Step 2: the site. Its key pair was made in this browser; only the public
 * key goes to the manager, which adds the hub's peer for it under Change
 * Guard and picks its tunnel address.
 */
export default function SiteStep({ option, hub, keys, onCreated, onNotKept, onBack }: {
  option: HubOption;
  hub: RemoteSiteHub;
  /** The site's key pair: only its public key is sent. */
  keys: SiteKeys;
  /** The site was kept; `warnings` include Change Guard's note when it needs attention. */
  onCreated: (res: RemoteSiteCreateResponse, warnings: string[]) => void;
  /** Change Guard put the hub back and the site wasn't kept: a new key is made for the next try. */
  onNotKept: () => void;
  onBack: () => void;
}) {
  const guard = useGuardedWrite();
  const { sites, preferred } = useSiteChoices();
  const [name, setName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [hubAddress, setHubAddress] = useState('');
  const [lans, setLans] = useState('');
  const { data: known = [] } = useRemoteSites();
  const [siteId, setSiteId] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [notKept, setNotKept] = useState<{ tone: 'warn' | 'bad'; message: string } | null>(null);

  const chosenSite = siteId ?? preferred;
  const errors = siteFormErrors({ name, endpoint, hubAddress }, option);
  const behind = checkSubnetsText(lans, {
    hubName: hub.name, hubNetworks: hub.networks ?? [], sites: otherSites(known, hub.device_id, null),
    tunnel: option.ipv4Addresses.length > 1 ? hubAddress || null : option.ipv4Addresses[0] ?? null,
  });
  const valid = Object.keys(errors).length === 0 && behind.error === null;
  const dial = endpointInUse(endpoint, hub.ip_address, option.listenPort);
  const subnet = siteSubnet(option, hubAddress);
  const form = {
    hubId: option.hubId, iface: option.iface, name, endpoint, hubAddress,
    // Sent only when there is a choice; otherwise the server uses the site in view.
    siteId: sites.length > 1 ? chosenSite : null,
    subnets: behind.subnets,
  };

  const create = useMutation({
    // Keyed, so the dialog warns before closing while it runs: the peer may still be added.
    mutationKey: CREATE_MUTATION_KEY,
    mutationFn: (confirm: boolean) => createRemoteSite(remoteSitesApi, form, keys, confirm),
    onSuccess: (res) => {
      guard.onSuccess(res);
      setError('');
      const g = guardOutcomeMessage(res.data.guard);
      const out = createOutcome(res.data, g?.tone === 'warn' ? g.text : null);
      if (!out.kept) {
        // Not kept, or the manager's part failed: no script, and a new key for the next try.
        setNotKept({ tone: out.tone, message: out.message || `Change Guard put ${hub.name} back as it was, so the site wasn't added. Try again.` });
        onNotKept();
        return;
      }
      onCreated(res.data, out.warnings);
    },
    onError: guard.onError(() => create.mutate(true), (e) => setError(apiErrorMessage(e, 'Couldn’t add the site'))),
  });

  const submit = () => {
    setTouched(true);
    setNotKept(null);
    if (valid) create.mutate(false);
  };
  /** A field's error, once the form was sent or the field typed in. */
  const show = (err: string | undefined, typed: string) => (touched || typed !== '' ? err : undefined);

  return (
    <div className="p-5 space-y-4">
      <p className="text-xs text-gray-500 dark:text-slate-400">
        Adds a peer for the site on <strong>{hub.name}</strong> ({option.iface}{subnet ? `, ${subnet}` : ''}) and gives it the next free
        address {subnet ? 'there' : 'in the subnet you choose'}. The change runs under Change Guard.
      </p>

      <div>
        <label className="label" htmlFor="remote-site-name">Site name *</label>
        {/* One over the 100 the server takes, so a pasted longer name shows its error instead of being cut short unseen. */}
        <input id="remote-site-name" className="input" value={name} maxLength={101} autoFocus
          onChange={(e) => setName(e.target.value)} placeholder="e.g. Lyon shop" />
        {show(errors.name, name) && <p className={fieldError}>{errors.name}</p>}
      </div>

      {option.ipv4Addresses.length > 1 && (
        <div>
          <label className="label" htmlFor="remote-site-subnet">Subnet for sites *</label>
          <select id="remote-site-subnet" className="input" value={hubAddress} onChange={(e) => setHubAddress(e.target.value)}>
            <option value="">— Choose —</option>
            {option.ipv4Addresses.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          {show(errors.hubAddress, hubAddress) && <p className={fieldError}>{errors.hubAddress}</p>}
        </div>
      )}

      <div>
        <label className="label" htmlFor="remote-site-endpoint">Hub address sites dial (optional)</label>
        <input id="remote-site-endpoint" className="input" value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)} placeholder={hub.ip_address} />
        {show(errors.endpoint, endpoint) ? <p className={fieldError}>{errors.endpoint}</p> : (
          <p className={hint}>
            The site will dial <span className="mono">{dial.text}</span>. Leave blank for the address MikroMan
            reaches {hub.name} at; give a public host name or address when that one is private.
          </p>
        )}
        {!errors.endpoint && dial.private && (
          <p className="flex items-start gap-1 text-[11px] text-amber-600 dark:text-amber-400 mt-1">
            <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" />
            <span>That is a private address: a site on the internet can&apos;t dial it.</span>
          </p>
        )}
      </div>

      <div>
        <label className="label" htmlFor="remote-site-lans">Subnets behind the router (optional)</label>
        <input id="remote-site-lans" className="input mono" value={lans} onChange={(e) => setLans(e.target.value)} placeholder="192.168.62.0/24" />
        {behind.error ? <p className={fieldError}>{behind.error}</p> : (
          <p className={hint}>
            To manage devices behind this router too, at their own addresses. {hub.name} sends these networks to the
            site, and the script lets it reach API and SSH there. Separate several with commas.
          </p>
        )}
      </div>

      {sites.length > 1 && (
        <div>
          <label className="label" htmlFor="remote-site-site">Add the router to site</label>
          <select id="remote-site-site" className="input" value={chosenSite ?? ''} onChange={(e) => setSiteId(Number(e.target.value))}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.group_name ? ` (${s.group_name})` : ''}</option>)}
          </select>
        </div>
      )}

      <div className="rounded-lg border border-gray-200 dark:border-slate-700 p-3 space-y-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider">
          <KeyRound className="w-3.5 h-3.5" /> Site key pair
        </div>
        <p className="text-xs text-gray-600 dark:text-slate-300">
          Made in this browser. Only the public key is sent to MikroMan; the private key goes into the
          script you get next, and nowhere else.
        </p>
        <p className="mono text-[11px] text-gray-500 dark:text-slate-400 break-all">Public key: {keys.publicKey}</p>
      </div>

      {notKept && <Notice tone={notKept.tone}>{notKept.message}</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      <GuardedWriteUi state={guard} deviceId={hub.device_id} deviceName={hub.name} pending={create.isPending} />

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button type="button" className="btn-secondary inline-flex items-center gap-1.5 mr-auto" onClick={onBack} disabled={create.isPending}>
          <ArrowLeft className="w-4 h-4" /> Back
        </button>
        <ReviewChangesButton request={() => createRemoteSite(remoteSitesApi, form, keys, false)} deviceName={hub.name}
          onApply={submit} applyLabel="Add the site" disabled={!valid || create.isPending} />
        <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={create.isPending} onClick={submit}>
          {create.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
          {create.isPending ? 'Adding the peer…' : 'Add the site'}
        </button>
      </div>
    </div>
  );
}
