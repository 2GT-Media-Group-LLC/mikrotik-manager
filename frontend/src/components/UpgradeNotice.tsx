import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, X } from 'lucide-react';
import { platformBackupApi, type UpgradeNotice } from '../services/api';
import { useIsFleetAdmin } from '../hooks/useCanWrite';
import { apiErrorMessage } from '../utils/apiError';
import { passphraseHint, upgradeSummary } from '../utils/upgradeNotice';
import { docsUrl } from '../version';

const KEY = ['upgrade-notice'];
const useUpgradeNotice = (enabled = true) => useQuery({
  queryKey: KEY, queryFn: () => platformBackupApi.upgradeNotice().then((r) => r.data.notice), enabled, staleTime: 5 * 60_000,
}).data ?? null;

const tone = (ok: boolean) => (ok
  ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-100'
  : 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100');

/** After an update to a new version, on every page, for fleet admins until one of them dismisses it. */
export function UpgradeBanner() {
  const n = useUpgradeNotice(useIsFleetAdmin());
  if (!n) return null;
  return (
    <div className={`flex items-center justify-between gap-3 border-b px-4 py-2 text-sm ${tone(n.ok)}`}>
      <span className="flex items-center gap-2">
        {n.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
        {upgradeSummary(n)}
      </span>
      <Link to="/settings?tab=platformbackup" className="shrink-0 rounded px-3 py-1 text-xs font-medium border border-current hover:opacity-80">
        {n.ok ? 'View the backup' : 'Back up now'}
      </Link>
    </div>
  );
}

/** On Settings → Server Backup: the backup from before the update, its passphrase and how to go back. */
export function UpgradeCard({ onDownload }: { onDownload: (id: number) => void }) {
  const n = useUpgradeNotice();
  const canWrite = useIsFleetAdmin();
  return n ? <Card n={n} canWrite={canWrite} onDownload={onDownload} /> : null;
}

function Card({ n, canWrite, onDownload }: { n: UpgradeNotice; canWrite: boolean; onDownload: (id: number) => void }) {
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const show = useMutation({ mutationFn: () => platformBackupApi.madePassphrase(n.backup_id!).then((r) => r.data.passphrase) });
  const dismiss = useMutation({ mutationFn: () => platformBackupApi.dismissUpgradeNotice(), onSuccess: () => qc.setQueryData(KEY, null) });
  const hint = passphraseHint(n);
  const copy = () => { void navigator.clipboard?.writeText(show.data ?? '').then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); };
  return (
    <div className="settings-section">
      <div className={`rounded-lg border p-4 space-y-3 text-sm ${tone(n.ok)}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-semibold">{n.ok ? 'Backup From Before the Update' : 'No Backup Before the Update'}</h3>
            <p className="mt-1">{upgradeSummary(n)}</p>
          </div>
          {canWrite && (
            <button type="button" className="p-1 hover:opacity-70" title="Dismiss" aria-label="Dismiss" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}><X className="w-4 h-4" /></button>
          )}
        </div>
        {n.ok ? (
          <>
            <p>It is kept on this server only, so download it and keep it somewhere else. It holds the setup, not history such as events and outages.</p>
            {hint && <p>{hint}</p>}
            {canWrite && n.backup_id !== null && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-secondary text-xs flex items-center gap-1.5" onClick={() => onDownload(n.backup_id!)}><Download className="w-3.5 h-3.5" /> Download</button>
                {n.passphrase === 'file' && !show.data && (
                  <button type="button" className="btn-secondary text-xs" disabled={show.isPending} onClick={() => show.mutate()}>Show its passphrase</button>
                )}
                {show.data && (
                  <span className="flex items-center gap-2">
                    <code className="font-mono text-xs select-all rounded border border-current px-2 py-1">{show.data}</code>
                    <button type="button" className="p-1 hover:opacity-70" title="Copy" aria-label="Copy the passphrase" onClick={copy}>{copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}</button>
                  </span>
                )}
              </div>
            )}
            {show.data && <p>Save it with the backup: the backup can&apos;t be opened without it.</p>}
            <a href={docsUrl('platform-backup/#going-back-after-an-update')} target="_blank" rel="noreferrer" className="underline">How to go back to the version before</a>
            {show.isError && <p className="text-red-600 dark:text-red-400">{apiErrorMessage(show.error)}</p>}
          </>
        ) : (
          <p>The update itself went fine. Back up below now, so there is one before the next.</p>
        )}
      </div>
    </div>
  );
}
