import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle, Loader2, Trash2, XCircle } from 'lucide-react';
import clsx from 'clsx';
import type { RemoteSiteStatus } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { formatBytes } from '../../utils/formatBytes';
import { siteExpired, statusView, type WizardSite } from '../../utils/remoteSiteWizard';
import { Notice } from './parts';
import SiteSubnetsModal from './SiteSubnetsModal';
import { useRemoteSiteStatus } from './queries';

/** The status chip, as the list and this step show it. */
export function StatusChip({ status, error, loading }: { status?: RemoteSiteStatus; error?: unknown; loading?: boolean }) {
  if (loading && !status) return <span className="text-xs text-gray-400 inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> reading</span>;
  if (!status) return error ? <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-600 dark:bg-slate-700 dark:text-slate-300" title={apiErrorMessage(error)}>unknown</span> : null;
  const v = statusView(status);
  return (
    <span className={clsx('px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap',
      v.tone === 'good' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
        : v.tone === 'bad' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300')} title={v.detail}>
      {v.label}
    </span>
  );
}

/**
 * Step 4: wait for the site's first handshake on the hub. The hub is read
 * every few seconds while this is open; closing the dialog stops it. A site
 * that didn't connect in time has expired (its peer was taken off the hub):
 * all that is left is to remove it and start over.
 */
export default function WaitStep({ site, hubName, canGoBack, onBack, onAdd, onRemove, resumed }: {
  site: WizardSite;
  hubName?: string;
  canGoBack: boolean;
  onBack: () => void;
  onAdd: (status: RemoteSiteStatus) => void;
  /** `expired`: its peer is already gone from the hub, so only the record goes. */
  onRemove: (expired: boolean) => void;
  /** Opened from the list: the script, and its key, are gone. */
  resumed: boolean;
}) {
  const [subnets, setSubnets] = useState<string[] | null>(null);
  const { data: status, error, isFetching } = useRemoteSiteStatus(site.id, true);
  const view = status ? statusView(status) : null;
  const expired = siteExpired(site, status);
  const Icon = view?.tone === 'good' ? CheckCircle : view?.tone === 'bad' ? XCircle : Loader2;

  return (
    <div className="p-5 space-y-4">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        <span className="text-gray-500 dark:text-slate-400">Site</span><span className="text-gray-900 dark:text-white">{site.name}</span>
        <span className="text-gray-500 dark:text-slate-400">Hub</span><span className="text-gray-900 dark:text-white">{hubName ?? `device ${site.hub_device_id}`} · {site.wg_interface}</span>
        <span className="text-gray-500 dark:text-slate-400">Tunnel address</span><span className="mono text-gray-900 dark:text-white">{site.tunnel_address}</span>
      </div>

      {resumed && !expired && !status?.ready_to_add && status?.state !== 'connected' && (
        <Notice tone="info">
          The script can&apos;t be shown again: its private key was only in the browser window that made it. If the
          site router never got it, remove the site and start over.
        </Notice>
      )}

      <div className={clsx('rounded-lg border p-4 flex items-start gap-3',
        view?.tone === 'good' ? 'border-green-200 dark:border-green-800'
          : view?.tone === 'bad' ? 'border-red-200 dark:border-red-800' : 'border-gray-200 dark:border-slate-700')} aria-live="polite">
        <Icon className={clsx('w-5 h-5 flex-shrink-0 mt-0.5',
          view?.tone === 'good' ? 'text-green-600' : view?.tone === 'bad' ? 'text-red-500' : 'text-amber-500 animate-spin')} />
        <div className="flex-1 min-w-0 space-y-1">
          <p className="text-sm font-medium text-gray-900 dark:text-white">{view?.label ?? 'Reading the hub…'}</p>
          {view?.detail && <p className="text-xs text-gray-600 dark:text-slate-300">{view.detail}</p>}
          {status?.suggested_subnets && (
            <button type="button" className="btn-secondary text-xs py-1 px-2" onClick={() => setSubnets(status.suggested_subnets)}>
              {status.suggested_subnets.length ? `Use ${status.suggested_subnets.join(', ')} as its subnets` : 'Set its subnets'}
            </button>
          )}
          {status && (status.rx_bytes !== null || status.endpoint) && (
            <p className="mono text-[11px] text-gray-500 dark:text-slate-400">
              {status.endpoint ? `from ${status.endpoint}` : ''}
              {status.rx_bytes !== null ? ` · rx ${formatBytes(status.rx_bytes)}` : ''}
              {status.tx_bytes !== null ? ` · tx ${formatBytes(status.tx_bytes)}` : ''}
            </p>
          )}
        </div>
        {isFetching && <Loader2 className="w-3.5 h-3.5 text-gray-400 animate-spin" aria-label="Checking" />}
      </div>

      {error ? <Notice tone="warn">{apiErrorMessage(error, 'Couldn’t read the hub')} Trying again in a few seconds.</Notice> : null}

      {subnets && <SiteSubnetsModal site={{ ...site, hub_name: hubName }} suggested={subnets} onClose={() => setSubnets(null)} />}

      {status?.has_device && (
        <Notice tone="good">
          {site.name} is already added as a device.
          {status.device_id !== null && <> <Link className="underline" to={`/devices/${status.device_id}`}>Open it</Link></>}
        </Notice>
      )}

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        {canGoBack && (
          <button type="button" className="btn-secondary inline-flex items-center gap-1.5" onClick={onBack}>
            <ArrowLeft className="w-4 h-4" /> Script
          </button>
        )}
        <button type="button" className={clsx(expired ? 'btn-primary ml-auto' : 'btn-secondary mr-auto', 'inline-flex items-center gap-1.5')}
          onClick={() => onRemove(expired)}
          title={expired ? 'Forget the expired site, then connect it again with a new script' : 'Take its peer off the hub and start over'}>
          <Trash2 className="w-4 h-4" /> Remove and start over
        </button>
        {!expired && (
          <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={!status?.ready_to_add}
            onClick={() => status && onAdd(status)}
            title={status?.ready_to_add ? undefined : 'Ready once the site has connected to the hub'}>
            Add the router <ArrowRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
