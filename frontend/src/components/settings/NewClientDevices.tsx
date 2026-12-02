import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { alertsApi, devicesApi, type AlertRule } from '../../services/api';
import DevicePicker from '../devices/DevicePicker';

/**
 * Which devices report the New client alert (#549). None chosen is every
 * device. Kept here until Save, so ticking ten devices isn't ten saves.
 */
export default function NewClientDevices({ rule, isAdmin }: { rule: AlertRule; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const saved = rule.device_ids ?? [];
  const [picked, setPicked] = useState<number[] | null>(null);
  const ids = picked ?? saved;
  const changed = picked !== null && (picked.length !== saved.length || picked.some((id) => !saved.includes(id)));

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then((r) => r.data),
  });

  const save = useMutation({
    mutationFn: () => alertsApi.updateRule('client_new', {
      enabled: rule.enabled, threshold: rule.threshold, cooldown_min: rule.cooldown_min, device_ids: ids,
    }),
    onSuccess: () => {
      setPicked(null);
      queryClient.invalidateQueries({ queryKey: ['alert-rules'] });
    },
  });

  return (
    <div className="mt-4 pt-4 border-t border-gray-100 dark:border-slate-700 text-sm">
      <p className="font-medium text-gray-900 dark:text-white">New client: which devices report it</p>
      <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 mb-2">
        A client is new the first time it turns up in its site, and is reported once, by the first of these devices
        to see it within an hour. Choose none for all devices. A site&apos;s router sees every client that gets an
        address, so it&apos;s usually the one to pick; an access point only sees its own.
      </p>
      <details className="rounded border border-gray-200 dark:border-slate-700">
        <summary className="cursor-pointer px-3 py-2 text-gray-700 dark:text-slate-300">
          Devices: {ids.length === 0 ? <strong>All devices</strong> : <strong>{ids.length} selected</strong>}
        </summary>
        <fieldset disabled={!isAdmin} className="px-3 pb-3 pt-1 space-y-1.5 min-w-0">
          <DevicePicker devices={devices} selected={ids} onChange={setPicked} maxHeight="max-h-56" />
          {ids.length > 0 && (
            <button type="button" className="text-xs text-blue-600 dark:text-blue-400 text-left" onClick={() => setPicked([])}>
              Clear, to use all devices
            </button>
          )}
        </fieldset>
      </details>
      {isAdmin && changed && (
        <div className="flex items-center gap-2 mt-2">
          <button onClick={() => save.mutate()} disabled={save.isPending} className="btn-primary text-xs py-1">
            {save.isPending ? 'Saving…' : 'Save devices'}
          </button>
          <button onClick={() => setPicked(null)} className="btn-secondary text-xs py-1">Cancel</button>
          {save.isError && <span className="text-xs text-red-600 dark:text-red-400">Could not save the devices.</span>}
        </div>
      )}
    </div>
  );
}
