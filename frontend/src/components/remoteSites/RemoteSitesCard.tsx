import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Globe, Play, Trash2 } from 'lucide-react';
import { remoteSitesApi, type RemoteSite } from '../../services/api';
import RemoveRemoteSiteModal from './RemoveRemoteSiteModal';
import { StatusChip, statusKey } from './WaitStep';

/** One site, with its state read from its hub: once a minute is plenty for a list. */
function SiteRow({ site, first, canWrite, onResume, onRemove }: {
  site: RemoteSite;
  first: boolean;
  canWrite: boolean;
  onResume: () => void;
  onRemove: () => void;
}) {
  const q = useQuery({
    queryKey: statusKey(site.id),
    queryFn: () => remoteSitesApi.status(site.id).then((r) => r.data),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const added = site.device_id !== null || q.data?.device_id != null;
  return (
    <tr style={{ borderTop: first ? undefined : '1px solid var(--line)' }}>
      <td className="px-4 py-2 font-medium" style={{ color: 'var(--ink)' }}>{site.name}</td>
      <td className="px-4 py-2" style={{ color: 'var(--ink-2)' }}>
        {site.hub_name} <span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>{site.wg_interface}</span>
      </td>
      <td className="px-4 py-2 mono" style={{ color: 'var(--ink-2)' }}>{site.tunnel_address}</td>
      <td className="px-4 py-2">
        {site.device_id !== null
          ? <Link to={`/devices/${site.device_id}`} className="underline" style={{ color: 'var(--ink-2)' }}>{site.device_name ?? `device ${site.device_id}`}</Link>
          : <span style={{ color: 'var(--ink-4)' }}>{added ? 'Added' : 'Not added yet'}</span>}
      </td>
      <td className="px-4 py-2"><StatusChip status={q.data} error={q.error} loading={q.isLoading} /></td>
      {canWrite && (
        <td className="px-4 py-2">
          <div className="flex items-center justify-end gap-1">
            {!added && (
              <button type="button" className="btn-secondary text-[11px] py-[3px] px-2 inline-flex items-center gap-1"
                onClick={onResume} title="Wait for its handshake, then add its router">
                <Play className="w-3 h-3" /> Resume
              </button>
            )}
            <button type="button" className="p-1.5 rounded transition-colors" style={{ color: 'var(--ink-3)' }}
              onClick={onRemove} title="Remove the site: its peer comes off the hub" aria-label={`Remove ${site.name}`}>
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
 * which takes its peer off the hub.
 */
export default function RemoteSitesCard({ canWrite, onResume }: { canWrite: boolean; onResume: (site: RemoteSite) => void }) {
  const [removing, setRemoving] = useState<RemoteSite | null>(null);
  const { data: sites = [] } = useQuery({
    queryKey: ['remote-sites'],
    queryFn: () => remoteSitesApi.list().then((r) => r.data),
    staleTime: 30_000,
  });
  if (sites.length === 0) return null;

  return (
    <div className="space-y-3">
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
              <th className="px-4 py-2 font-medium">Device</th>
              <th className="px-4 py-2 font-medium">State</th>
              {canWrite && <th className="px-4 py-2" />}
            </tr>
          </thead>
          <tbody>
            {sites.map((s, i) => (
              <SiteRow key={s.id} site={s} first={i === 0} canWrite={canWrite}
                onResume={() => onResume(s)} onRemove={() => setRemoving(s)} />
            ))}
          </tbody>
        </table>
      </div>
      {removing && <RemoveRemoteSiteModal site={removing} onClose={() => setRemoving(null)} onRemoved={() => setRemoving(null)} />}
    </div>
  );
}
