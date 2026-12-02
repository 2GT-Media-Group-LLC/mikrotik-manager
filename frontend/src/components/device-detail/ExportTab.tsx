import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Camera, Download, FileDown, Loader2 } from 'lucide-react';
import { configHistoryApi } from '../../services/api';
import { useCanWrite } from '../../hooks/useCanWrite';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { RSC_SECTIONS, buildRsc, sectionSummary, splitRsc, type RscSectionKey } from '../../utils/rscSections';

interface Props {
  deviceId: number;
  deviceName: string;
}

function apiError(err: unknown, fallback: string): string {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
}

function saveText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * The device's configuration a section at a time (#550), from a Config History
 * snapshot: the firewall, the DHCP server and so on, each as a script that can
 * be imported on another device. Snapshots never hold passwords or keys.
 */
export default function ExportTab({ deviceId, deviceName }: Props) {
  const { formatDateTime } = useDateTimeFormat();
  const canWrite = useCanWrite();
  const queryClient = useQueryClient();
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<RscSectionKey>>(new Set());
  const [error, setError] = useState('');

  const { data: history = [], isLoading } = useQuery({
    queryKey: ['config-history', deviceId],
    queryFn: () => configHistoryApi.list(deviceId).then((r) => r.data),
  });
  const snapshotId = pickedId ?? history[0]?.id ?? null;

  const { data: snapshot, error: snapshotError, isFetching } = useQuery({
    queryKey: ['config-snapshot', deviceId, snapshotId],
    queryFn: () => configHistoryApi.get(deviceId, snapshotId!).then((r) => r.data),
    enabled: snapshotId !== null,
    retry: false,
  });

  const capture = useMutation({
    mutationFn: () => configHistoryApi.capture(deviceId),
    onSuccess: () => {
      setPickedId(null);
      setError('');
      queryClient.invalidateQueries({ queryKey: ['config-history', deviceId] });
    },
    onError: (err) => setError(apiError(err, 'The snapshot could not be taken.')),
  });

  const split = useMemo(() => (snapshot?.config_text ? splitRsc(snapshot.config_text) : null), [snapshot]);
  const summary = useMemo(() => (split ? sectionSummary(split) : null), [split]);

  const safeName = deviceName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || `device-${deviceId}`;
  const stamp = snapshot ? new Date(snapshot.collected_at).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-') : '';
  const takenAt = snapshot ? formatDateTime(new Date(snapshot.collected_at)) : '';

  const download = (keys: RscSectionKey[], file: string, what: string) => {
    if (!split) return;
    saveText(`${safeName}_${stamp}_${file}.rsc`,
      buildRsc(split, keys, `${what}, from ${deviceName}'s configuration of ${takenAt}, exported by MikroTik Manager`));
  };
  const present = RSC_SECTIONS.filter((s) => summary?.has(s.key));
  const toggle = (key: RscSectionKey) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const chosen = present.filter((s) => selected.has(s.key));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <FileDown className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Export</h2>
        </div>
        {canWrite && (
          <button onClick={() => capture.mutate()} disabled={capture.isPending} className="btn-secondary flex items-center gap-2">
            {capture.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
            Take a snapshot now
          </button>
        )}
      </div>

      <p className="text-sm text-gray-500 dark:text-slate-400">
        Download the configuration a section at a time, to move it to another device. Each file is a RouterOS
        script for <code className="text-xs">/import</code>. It comes from a{' '}
        <a href="?tab=config-history" className="text-blue-600 dark:text-blue-400 hover:underline">Config History</a>{' '}
        snapshot, which leaves out passwords and keys.
      </p>

      {error && (
        <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center h-40 text-gray-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
      ) : history.length === 0 ? (
        <div className="card p-10 text-center">
          <p className="font-medium text-gray-700 dark:text-slate-300">No configuration snapshot yet</p>
          <p className="text-sm text-gray-400 dark:text-slate-500 mt-1">
            {canWrite ? 'Take one now, or wait for the next configuration check.' : 'One is taken at the next configuration check.'}
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <label htmlFor="export-snapshot" className="text-gray-600 dark:text-slate-300">Snapshot</label>
            <select
              id="export-snapshot"
              value={snapshotId ?? ''}
              onChange={(e) => { setPickedId(Number(e.target.value)); setSelected(new Set()); }}
              className="input py-1.5 text-sm w-auto max-w-full"
            >
              {history.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {formatDateTime(new Date(s.collected_at))}{i === 0 ? ' (latest)' : ''}
                </option>
              ))}
            </select>
            {isFetching && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
          </div>

          {snapshotError ? (
            <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
              <AlertCircle className="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-amber-700 dark:text-amber-300">{apiError(snapshotError, 'This snapshot could not be read.')}</p>
            </div>
          ) : snapshot && !snapshot.config_text ? (
            <p className="text-sm text-gray-500 dark:text-slate-400">
              This snapshot is from before snapshots kept the device&apos;s own export, so it can&apos;t be split. Pick a later one, or take a new one.
            </p>
          ) : split && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm min-w-[36rem]">
                <thead>
                  <tr className="border-b border-gray-200 dark:border-slate-700">
                    <th className="table-header px-4 py-2.5 w-8"><span className="sr-only">Select</span></th>
                    <th className="table-header px-4 py-2.5 text-left">Section</th>
                    <th className="table-header px-4 py-2.5 text-right">Lines</th>
                    <th className="table-header px-4 py-2.5 text-left">File</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
                  {RSC_SECTIONS.map((s) => {
                    const info = summary?.get(s.key);
                    return (
                      <tr key={s.key} className={info ? '' : 'opacity-50'}>
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select ${s.label}`}
                            checked={selected.has(s.key)}
                            disabled={!info}
                            onChange={() => toggle(s.key)}
                            className="rounded"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-gray-900 dark:text-white">{s.label}</div>
                          <div className="text-xs text-gray-500 dark:text-slate-400" title={info?.paths.join('\n')}>
                            {info ? s.description : 'Not in this configuration'}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-gray-600 dark:text-slate-300">{info?.lines ?? '—'}</td>
                        <td className="px-4 py-2.5">
                          {info && (
                            <button
                              onClick={() => download([s.key], s.file, s.label)}
                              className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" /> {s.file}.rsc
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {split && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => download(chosen.map((s) => s.key), 'selection', chosen.map((s) => s.label).join(', '))}
                disabled={chosen.length === 0}
                className="btn-primary flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                Download selected{chosen.length > 0 ? ` (${chosen.length})` : ''} as one file
              </button>
              <button
                onClick={() => download(present.map((s) => s.key), 'config', 'The whole configuration')}
                className="btn-secondary flex items-center gap-2"
              >
                <Download className="w-4 h-4" /> Whole configuration
              </button>
            </div>
          )}

          {split && (
            <p className="text-xs text-gray-500 dark:text-slate-400">
              Sections refer to each other: firewall rules name interface lists, a DHCP server names its bridge and
              pool. Import them in the order listed here, or download them together as one file, which keeps the
              device&apos;s own order. Interface names may differ on other hardware, so read a file through before
              importing it.
            </p>
          )}
        </>
      )}
    </div>
  );
}
