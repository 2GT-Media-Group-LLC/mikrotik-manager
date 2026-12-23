import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Trash2, X } from 'lucide-react';
import { remoteSitesApi, type RemoteSiteRemoveResponse } from '../../services/api';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { apiErrorMessage } from '../../utils/apiError';
import { removeOffersReview, removeOutcome, removeServiceNote, siteExpired, type WizardSite } from '../../utils/remoteSiteWizard';
import { Notice } from './parts';
import { REMOTE_SITES_KEY } from './queries';

/**
 * Remove a remote site: its peer comes off the hub under Change Guard, then
 * its device and record go. A peer someone changed on the hub is left alone,
 * and the server says so (409 peer_changed). An expired site's peer is
 * already gone, so only its record goes: nothing to review on the hub.
 */
export default function RemoveRemoteSiteModal({ site, expired = siteExpired(site), onClose, onRemoved }: {
  site: WizardSite;
  /** Its peer was already taken off the hub when it expired; default: as the site was listed. */
  expired?: boolean;
  onClose: () => void;
  onRemoved: (res: RemoteSiteRemoveResponse) => void;
}) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const [error, setError] = useState('');
  const [kept, setKept] = useState<{ tone: 'good' | 'warn' | 'bad'; message: string } | null>(null);
  const hub = site.hub_name ?? 'the hub';
  const service = removeServiceNote(site.hub_tunnel_address);

  const remove = useMutation({
    mutationFn: (confirm: boolean) => remoteSitesApi.remove(site.id, confirm),
    onSuccess: (res) => {
      guard.onSuccess(res);
      setError('');
      void qc.invalidateQueries({ queryKey: REMOTE_SITES_KEY });
      void qc.invalidateQueries({ queryKey: ['devices'] });
      // Change Guard put the hub back (the peer, the site and its device stay), or the site couldn't be forgotten.
      const out = removeOutcome(res.data);
      if (!out.done) { setKept(out); return; }
      onRemoved(res.data);
    },
    onError: guard.onError(() => remove.mutate(true), (e) => setError(apiErrorMessage(e, 'Couldn’t remove the site'))),
  });

  return (
    <div className="fixed inset-0 !mt-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Trash2 className="w-4 h-4" /> Remove Remote Site
          </h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          {expired ? (
            <p className="text-sm text-gray-700 dark:text-slate-200">
              <strong>{site.name}</strong> expired: its peer was already taken off {hub} ({site.wg_interface}). This
              removes the site from MikroMan, so you can connect it again with a new script.
            </p>
          ) : (
            <p className="text-sm text-gray-700 dark:text-slate-200">
              Takes <strong>{site.name}</strong>&apos;s peer off {hub} ({site.wg_interface}), under Change Guard, then
              removes {site.has_device ? <>its device{site.device_name ? <> <strong>{site.device_name}</strong></> : null} and </> : null}
              the site from MikroMan.
            </p>
          )}
          {!!site.devices_behind && (
            <Notice tone="warn">
              {site.devices_behind === 1 ? '1 device is' : `${site.devices_behind} devices are`} reached through this
              site ({site.subnets.join(', ')}). They stay in MikroMan but go offline: delete them, or change how
              they&apos;re reached.
            </Notice>
          )}
          <div className="text-xs text-gray-500 dark:text-slate-400 space-y-1.5">
            <p>
              The site router keeps the interface, address and firewall rules its script made (comment
              <span className="mono"> mtm-remote-site</span>); remove them there if it won&apos;t connect again.
            </p>
            <p>
              Where API, API-SSL or SSH was limited to some addresses, the script also added the hub&apos;s address
              to the allowed list{service ? <>: <span className="mono">{service.menu}</span> — {service.description}</> : null}.
              Removing the site doesn&apos;t undo that on the router: take the address out there if you no longer want it.
            </p>
          </div>

          {error && <Notice tone="bad">{error}</Notice>}
          {kept && <Notice tone={kept.tone}>{kept.message}</Notice>}
          <GuardedWriteUi state={guard} deviceId={site.hub_device_id} deviceName={site.hub_name} pending={remove.isPending} />

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" className="btn-secondary" onClick={onClose}>{kept ? 'Close' : 'Cancel'}</button>
            {!kept && (
              <>
                {removeOffersReview(expired) && (
                  <ReviewChangesButton request={() => remoteSitesApi.remove(site.id)} deviceName={site.hub_name}
                    onApply={() => remove.mutate(false)} applyLabel="Remove site" disabled={remove.isPending} />
                )}
                <button type="button" className="btn-danger inline-flex items-center gap-2" disabled={remove.isPending}
                  onClick={() => remove.mutate(false)}>
                  {remove.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  {remove.isPending ? 'Removing…' : 'Remove site'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
