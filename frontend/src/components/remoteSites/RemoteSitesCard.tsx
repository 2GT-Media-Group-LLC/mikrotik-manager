import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe, Network, Pencil, Play, RotateCcw, Trash2 } from 'lucide-react';
import type { RemoteSite, RemoteSiteStatusEntry } from '../../services/api';
import RemoveRemoteSiteModal from './RemoveRemoteSiteModal';
import RenameRemoteSiteModal from './RenameRemoteSiteModal';
import SiteSubnetsModal from './SiteSubnetsModal';
import { EXPIRY_FAILING_CHIP, expiryFailingReason, siteAction, siteExpired } from '../../utils/remoteSiteWizard';
import { StatusChip } from './WaitStep';
import { useRemoteSites, useRemoteSiteStatuses } from './queries';

/** Whether an element is on screen; true where the browser can't tell. */
function useOnScreen(el: Element | null): boolean {
  const [on, setOn] = useState(false);
  const supported = typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!el || !supported) return;
    const io = new IntersectionObserver((entries) => setOn(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [el, supported]);
  return supported ? on : true;
}

/** One site, with its state as its hub was last read. */
function SiteRow({ site, entry, statusError, loading, first, canWrite, onResume, onRename, onRemove, onSubnets }: {
  site: RemoteSite;
  entry: RemoteSiteStatusEntry | undefined;
  statusError: unknown;
  loading: boolean;
  first: boolean;
  canWrite: boolean;
  onResume: () => void;
  onRename: () => void;
  onRemove: (expired: boolean) => void;
  /** `suggested`: what its peer on the hub was given by hand, to start from. */
  onSubnets: (suggested: string[] | null) => void;
}) {
  const status = entry?.status ?? undefined;
  const added = site.has_device || !!status?.has_device;
  const action = siteAction(site, status);
  const expired = siteExpired(site, status);
  const failing = expiryFailingReason(site, status);
  // The request failed, or it worked but this site's hub couldn't be read.
  const error = statusError ?? (entry?.error ? new Error(entry.error) : undefined);
  return (
    <tr style={{ borderTop: first ? undefined : '1px solid var(--line)' }}>
      <td className="px-4 py-2 font-medium" style={{ color: 'var(--ink)' }}>{site.name}</td>
      <td className="px-4 py-2" style={{ color: 'var(--ink-2)' }}>
        {site.hub_name} <span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>{site.wg_interface}</span>
      </td>
      <td className="px-4 py-2 mono" style={{ color: 'var(--ink-2)' }}>{site.tunnel_address}</td>
      <td className="px-4 py-2 mono" style={{ color: 'var(--ink-2)' }}>
        {site.subnets.length ? site.subnets.join(', ') : <span style={{ color: 'var(--ink-4)' }}>—</span>}
        {site.devices_behind > 0 && (
          <span className="ml-1 text-[11px]" style={{ color: 'var(--ink-4)' }}>· {site.devices_behind} device{site.devices_behind === 1 ? '' : 's'}</span>
        )}
      </td>
      <td className="px-4 py-2">
        {site.device_id !== null
          ? <Link to={`/devices/${site.device_id}`} className="underline" style={{ color: 'var(--ink-2)' }}>{site.device_name ?? `device ${site.device_id}`}</Link>
          : <span style={{ color: 'var(--ink-4)' }}>{added ? 'Added' : 'Not added yet'}</span>}
      </td>
      <td className="px-4 py-2">
        <StatusChip status={status} error={status ? undefined : error} loading={loading || (!!entry?.refreshing && !status)} />
        {failing && (
          <span className="ml-1 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
            title={failing}>
            {EXPIRY_FAILING_CHIP}
          </span>
        )}
      </td>
      {canWrite && (
        <td className="px-4 py-2">
          <div className="flex items-center justify-end gap-1">
            {action === 'resume' && (
              <button type="button" className="btn-secondary text-[11px] py-[3px] px-2 inline-flex items-center gap-1"
                onClick={onResume} title="Wait for its handshake, then add its router">
                <Play className="w-3 h-3" /> Resume
              </button>
            )}
            {action === 'start_over' && (
              <button type="button" className="btn-secondary text-[11px] py-[3px] px-2 inline-flex items-center gap-1"
                onClick={onResume} title="It didn't connect in time and its peer was removed from the hub: remove it, then connect it again">
                <RotateCcw className="w-3 h-3" /> Remove and start over
              </button>
            )}
            {!expired && (
              <button type="button" className="btn-secondary text-[11px] py-[3px] px-2 inline-flex items-center gap-1"
                onClick={() => onSubnets(status?.suggested_subnets ?? null)} title="The networks behind its router that can be managed too">
                <Network className="w-3 h-3" /> Subnets
              </button>
            )}
            <button type="button" className="p-1.5 rounded transition-colors" style={{ color: 'var(--ink-3)' }}
              onClick={onRename} title="Rename the site" aria-label={`Rename ${site.name}`}>
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button type="button" className="p-1.5 rounded transition-colors" style={{ color: 'var(--ink-3)' }}
              onClick={() => onRemove(expired)} title={expired ? 'Remove the expired site' : 'Remove the site: its peer comes off the hub'}
              aria-label={`Remove ${site.name}`}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </td>
      )}
    </tr>
  );
}

/**
 * The remote sites on the Devices page (#567): each site's tunnel, its
 * router once added, and its state on the hub. A site left part-way can be
 * resumed (at the handshake: its script can't be shown again) or removed,
 * which takes its peer off the hub. One that expired (S10) is started over:
 * the wizard opens at its removal. The states come in one request for all
 * sites, once a minute while the card is on screen.
 */
export default function RemoteSitesCard({ canWrite, onResume }: { canWrite: boolean; onResume: (site: RemoteSite) => void }) {
  const [removing, setRemoving] = useState<{ site: RemoteSite; expired: boolean } | null>(null);
  const [renaming, setRenaming] = useState<RemoteSite | null>(null);
  const [subnets, setSubnets] = useState<{ site: RemoteSite; suggested: string[] | null } | null>(null);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const onScreen = useOnScreen(card);
  const { data: sites = [] } = useRemoteSites();
  const statuses = useRemoteSiteStatuses(sites.length > 0 && onScreen);
  if (sites.length === 0) return null;
  const byId = new Map((statuses.data ?? []).map((e) => [e.id, e]));

  return (
    <div className="space-y-3" ref={setCard}>
      <div className="flex flex-wrap items-center gap-2">
        <Globe className="w-4 h-4" style={{ color: 'var(--info)' }} />
        <h2 className="text-[13px] font-semibold" style={{ color: 'var(--ink-2)' }}>Remote Sites</h2>
        <span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>
          — routers behind NAT that dial a hub over WireGuard
        </span>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="text-left mono text-[10.5px] uppercase" style={{ color: 'var(--ink-4)', borderBottom: '1px solid var(--line)' }}>
              <th className="px-4 py-2 font-medium">Site</th>
              <th className="px-4 py-2 font-medium">Hub</th>
              <th className="px-4 py-2 font-medium">Tunnel</th>
              <th className="px-4 py-2 font-medium">Subnets</th>
              <th className="px-4 py-2 font-medium">Device</th>
              <th className="px-4 py-2 font-medium">State</th>
              {canWrite && <th className="px-4 py-2" />}
            </tr>
          </thead>
          <tbody>
            {sites.map((s, i) => (
              <SiteRow key={s.id} site={s} entry={byId.get(s.id)} statusError={statuses.error} loading={statuses.isLoading}
                first={i === 0} canWrite={canWrite} onResume={() => onResume(s)} onRename={() => setRenaming(s)} onRemove={(expired) => setRemoving({ site: s, expired })}
                onSubnets={(suggested) => setSubnets({ site: s, suggested })} />
            ))}
          </tbody>
        </table>
      </div>
      {subnets && <SiteSubnetsModal site={subnets.site} suggested={subnets.suggested} onClose={() => setSubnets(null)} />}
      {renaming && <RenameRemoteSiteModal site={renaming} onClose={() => setRenaming(null)} />}
      {removing && (
        <RemoveRemoteSiteModal site={removing.site} expired={removing.expired} onClose={() => setRemoving(null)} onRemoved={() => setRemoving(null)} />
      )}
    </div>
  );
}
