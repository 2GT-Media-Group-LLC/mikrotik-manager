import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { monitorsApi } from '../../services/api';
import { useMonitor } from '../../hooks/useMonitor';
import { apiErrorMessage } from '../../utils/apiError';
import { monitorChanged, monitorForm, monitorFormError, type MonitorForm } from '../../utils/pingMonitor';
import MonitorFields from './MonitorFields';
import MonitorStatus from './MonitorStatus';

/**
 * Ping monitoring on a client's page (#708). A viewer sees it once it's on;
 * someone who can change it can turn it on here.
 */
export default function ClientMonitorCard({ mac, canWrite }: { mac: string; canWrite: boolean }) {
  const qc = useQueryClient();
  const subject = { client: mac };
  const { data, error } = useMonitor(subject, '24h');
  const [edited, setEdited] = useState<MonitorForm | null>(null);
  const was = data?.monitor ?? null;
  const form = edited ?? monitorForm(was);
  const changed = !!edited && monitorChanged(edited, was);
  const save = useMutation({
    mutationFn: () => monitorsApi.save(subject, {
      enabled: form.enabled, interval_sec: form.intervalSec, ...(form.enabled ? { fail_threshold: Number(form.failThreshold) } : {}),
    }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['monitors'] }); setEdited(null); },
  });
  // No client in these sites to monitor (a UniFi-only one, say), or not loaded yet.
  if (error || !data || (!canWrite && !was)) return null;

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Activity className="w-4 h-4 text-gray-400" />
        <h2 className="text-sm font-semibold text-gray-800 dark:text-white">Ping Monitoring</h2>
      </div>
      {canWrite && (
        <div className="max-w-md space-y-2">
          <MonitorFields form={form} onChange={(f) => { save.reset(); setEdited(f); }} disabled={save.isPending} />
          {!form.enabled && !was && <p className="text-xs text-ink-3">MikroMan pings this client at its current address, and alerts when it stops answering.</p>}
          {changed && (
            <div className="flex gap-2">
              <button type="button" className="btn-primary text-sm" disabled={save.isPending || !!monitorFormError(form)} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className="btn-secondary text-sm" onClick={() => { save.reset(); setEdited(null); }}>Cancel</button>
            </div>
          )}
          {save.isError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(save.error)}</p>}
        </div>
      )}
      {was && <MonitorStatus subject={subject} />}
    </div>
  );
}
