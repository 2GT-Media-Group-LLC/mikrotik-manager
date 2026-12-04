import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { systemApi, type TelemetryView } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { docsUrl } from '../../version';

/** The report, exactly as it goes out. */
export function TelemetryPreview({ view }: { view: TelemetryView }) {
  return (
    <div className="mt-2">
      <pre className="text-[11.5px] font-mono bg-gray-50 dark:bg-slate-900/60 border border-gray-200 dark:border-slate-700 rounded p-3 overflow-x-auto text-gray-700 dark:text-slate-300">
        {JSON.stringify(view.preview, null, 2)}
      </pre>
      <p className="text-[11px] text-gray-400 dark:text-slate-500 mt-1">
        Sent once a day to <span className="font-mono break-all">{view.endpoint}</span>. Nothing else is sent, and the
        address it comes from isn&apos;t stored.
      </p>
    </div>
  );
}

/**
 * Anonymous usage statistics (Settings → General, fleet admins): off unless
 * turned on, with exactly what's sent one click away.
 */
export default function UsageStatsCard() {
  const qc = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const [showPreview, setShowPreview] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ['telemetry'],
    queryFn: () => systemApi.telemetry().then((r) => r.data),
  });
  const save = useMutation({
    mutationFn: (enabled: boolean) => systemApi.setTelemetry(enabled).then((r) => r.data),
    onSuccess: (view) => {
      qc.setQueryData(['telemetry'], view);
      qc.invalidateQueries({ queryKey: ['dark-site'] });
    },
  });

  const enabled = !!data?.enabled;
  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <BarChart3 className="w-4 h-4 text-blue-500" />
            <h3 className="font-semibold text-gray-900 dark:text-white">Anonymous usage statistics</h3>
          </div>
          <p className="text-xs text-gray-400 dark:text-slate-500">
            Helps the developers see how MikroTik Manager is used and how large installs get. Once a day this
            install sends its version and how many devices, sites and clients it has, with a random id. No
            names, addresses, MACs or settings. Off unless you turn it on.{' '}
            <a href={docsUrl('telemetry/')} target="_blank" rel="noreferrer" className="text-blue-500 hover:underline">More</a>
          </p>
        </div>
        <button
          onClick={() => save.mutate(!enabled)}
          disabled={isLoading || save.isPending}
          aria-label={enabled ? 'Turn off anonymous usage statistics' : 'Turn on anonymous usage statistics'}
          className={clsx(
            'relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 cursor-pointer disabled:opacity-50',
            enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600'
          )}
        >
          <span className={clsx(
            'inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200',
            enabled ? 'translate-x-5' : 'translate-x-0'
          )} />
        </button>
      </div>

      {data && (
        <div className="mt-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button onClick={() => setShowPreview((s) => !s)} className="text-blue-500 hover:underline">
              {showPreview ? 'Hide what’s sent' : 'Show what’s sent'}
            </button>
            {enabled && (
              <span className="text-gray-500 dark:text-slate-400">
                {data.last_sent_at
                  ? <>Last report {formatDateTime(data.last_sent_at)}: {data.last_result === 'ok'
                    ? 'sent'
                    : <span className="text-amber-600 dark:text-amber-400">not sent ({data.last_result}); tries again tomorrow</span>}</>
                  : 'First report going out now.'}
              </span>
            )}
            {save.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin text-gray-400" />}
          </div>
          {showPreview && <TelemetryPreview view={data} />}
        </div>
      )}
      {save.isError && <p className="text-xs text-red-500 mt-2">Couldn&apos;t save. Try again.</p>}
    </div>
  );
}
