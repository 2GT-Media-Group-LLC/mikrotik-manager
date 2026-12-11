import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BarChart3, X } from 'lucide-react';
import { systemApi } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { TelemetryPreview } from './settings/UsageStatsCard';

/**
 * The one-time question about anonymous usage statistics, for fleet admins.
 *
 * Asked on a stable release (1.2, then 1.3); betas never ask. "No thanks"
 * holds until the next stable line; closing it without an answer asks again
 * at the next update; "Yes" turns it on. Anyone, sharing or not, is asked
 * again when what's sent changes. The server decides when to ask.
 */
export default function TelemetryPrompt() {
  const user = useAuthStore((s) => s.user);
  const fleetAdmin = user?.role === 'admin' && !(user as { siteRoles?: unknown }).siteRoles;
  const qc = useQueryClient();
  const [showPreview, setShowPreview] = useState(false);
  const { data } = useQuery({
    queryKey: ['telemetry'],
    queryFn: () => systemApi.telemetry().then((r) => r.data),
    enabled: fleetAdmin,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  // 'yes' turns it on (or keeps it on), 'no' is No thanks (or Stop sharing),
  // 'later' closes it without an answer: asked again at the next update.
  const answer = useMutation({
    mutationFn: (choice: 'yes' | 'no' | 'later') => {
      if (choice === 'yes') return systemApi.setTelemetry(true).then((r) => r.data);
      if (choice === 'no' && data?.enabled) return systemApi.setTelemetry(false).then((r) => r.data);
      return systemApi.dismissTelemetry(choice === 'later').then(() => null);
    },
    onSuccess: (view) => {
      if (view) qc.setQueryData(['telemetry'], view);
      else qc.setQueryData(['telemetry'], (old: typeof data) => (old ? { ...old, ask: false } : old));
      qc.invalidateQueries({ queryKey: ['dark-site'] });
    },
  });

  if (!fleetAdmin || !data?.ask) return null;

  return (
    <div className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800 px-4 py-2.5 text-sm text-blue-900 dark:text-blue-100">
      <div className="flex items-start gap-3">
        <BarChart3 className="w-4 h-4 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          {data.changed ? (
            <>
              <span className="font-semibold">What this install shares has changed.</span>{' '}
              You turned on anonymous usage statistics; the daily report now carries more than when you said yes.
              Have a look at what&apos;s sent, then keep sharing or stop.{' '}
            </>
          ) : (
            <>
              <span className="font-semibold">Share anonymous usage statistics?</span>{' '}
              Once a day, this install would send its version and how many devices, sites and clients it has, with a
              random id. No names, addresses or settings. It helps us see how MikroTik Manager is used. You can change
              this any time in Settings → System Defaults.{' '}
            </>
          )}
          <button onClick={() => setShowPreview((s) => !s)} className="underline hover:no-underline">
            {showPreview ? 'Hide what’s sent' : 'Show what’s sent'}
          </button>
          {showPreview && <div className="max-w-xl"><TelemetryPreview view={data} /></div>}
          <div className="flex flex-wrap gap-2 mt-2">
            <button
              onClick={() => answer.mutate('yes')}
              disabled={answer.isPending}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-3 py-1 rounded font-medium disabled:opacity-50"
            >
              {data.changed ? 'Keep sharing' : 'Yes, share'}
            </button>
            <button
              onClick={() => answer.mutate('no')}
              disabled={answer.isPending}
              className="btn-secondary text-xs px-3 py-1 disabled:opacity-50"
            >
              {data.changed ? 'Stop sharing' : 'No thanks'}
            </button>
          </div>
        </div>
        <button
          onClick={() => answer.mutate('later')}
          disabled={answer.isPending}
          aria-label="Close (ask me at the next update)"
          className="shrink-0 text-blue-700/70 hover:text-blue-900 dark:text-blue-200/70 dark:hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
