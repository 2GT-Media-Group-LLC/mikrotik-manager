import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { timeFormatQueryKey, useTimeFormatPreferences } from '../../hooks/useTimeFormatPreferences';
import { useIsFleetAdmin } from '../../hooks/useCanWrite';
import { authApi, settingsApi } from '../../services/api';
import { isTimeFormat, resolveTimeFormat, type TimeFormat } from '../../utils/dateTimeFormat';
import type { TimeFormatPreference } from '../../types/timeFormat';

export default function TimeFormatSetting({ system = false }: { system?: boolean }) {
  const { formatTime } = useDateTimeFormat();
  const { preference, systemDefault, userId, isPending, isError } = useTimeFormatPreferences();
  const isAdmin = useIsFleetAdmin();
  const queryClient = useQueryClient();
  const [systemChoice, setSystemChoice] = useState<TimeFormat | null>(null);
  const browserFormat = resolveTimeFormat('browser') === '12h' ? '12-hour' : '24-hour';
  const formatName = (value: TimeFormat) => value === 'browser' ? `Browser default (${browserFormat})`
    : value === '12h' ? '12-hour (AM/PM)' : '24-hour';

  const personalMutation = useMutation({
    mutationFn: ({ preference: value }: { userId: number; preference: TimeFormatPreference }) => authApi.setTimeFormat(value),
    onSuccess: (response, variables) => queryClient.setQueryData(timeFormatQueryKey(variables.userId), response.data),
  });
  const systemMutation = useMutation({
    mutationFn: (value: TimeFormat) => settingsApi.update({ time_format_default: value }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
        queryClient.invalidateQueries({ queryKey: ['time-format-preference'] }),
      ]);
      setSystemChoice(null);
    },
  });

  return (
    <section className="settings-section space-y-3">
      {system ? (
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
          <div className="max-w-md">
            <h3 className="font-semibold text-ink"><label htmlFor="system-time-format">Default Time Format</label></h3>
            <p id="system-time-format-hint" className="mt-1 text-sm text-ink-3">Used by accounts that follow the system default. Personal choices are preserved.</p>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <select id="system-time-format" className="input w-auto max-w-full text-sm" value={systemChoice ?? systemDefault}
              aria-describedby="system-time-format-hint" disabled={!isAdmin || isPending || isError || systemMutation.isPending}
              onChange={e => { if (isTimeFormat(e.target.value)) setSystemChoice(e.target.value); }}>
              <option value="browser">Browser default</option>
              <option value="12h">12-hour (AM/PM)</option>
              <option value="24h">24-hour</option>
            </select>
            {isAdmin && (
              <button type="button" className="btn-primary text-sm" disabled={isPending || isError || systemChoice === null || systemMutation.isPending}
                onClick={() => { if (systemChoice) systemMutation.mutate(systemChoice); }}>
                {systemMutation.isPending ? 'Saving…' : 'Save default'}
              </button>
            )}
            {systemMutation.isSuccess && systemChoice === null && <span role="status" className="text-sm text-ink-2">Saved.</span>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
          <div className="max-w-md">
            <h3 className="font-semibold text-ink"><label htmlFor="time-format">My Time Format</label></h3>
            <p id="time-format-hint" className="mt-1 text-sm text-ink-3">Your choice follows your account across browsers.</p>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
            <select id="time-format" className="input w-auto max-w-full text-sm" value={preference}
              aria-describedby="time-format-hint" disabled={isPending || isError || personalMutation.isPending}
              onChange={e => {
                const value = e.target.value;
                if (userId !== undefined && (value === 'system' || isTimeFormat(value))) personalMutation.mutate({ userId, preference: value });
              }}>
              <option value="system">System default ({formatName(systemDefault)})</option>
              <option value="browser">Browser default ({browserFormat})</option>
              <option value="12h">12-hour (AM/PM)</option>
              <option value="24h">24-hour</option>
            </select>
            <span className="whitespace-nowrap font-mono text-xs text-ink-3" aria-live="polite">
              {formatTime(new Date(2000, 0, 1, 14, 30))}
            </span>
            {personalMutation.isPending && <span role="status" className="text-sm text-ink-2">Saving…</span>}
            {personalMutation.isSuccess && <span role="status" className="text-sm text-ink-2">Saved.</span>}
          </div>
        </div>
      )}
      {(isError || personalMutation.isError || systemMutation.isError) &&
        <p role="alert" className="text-sm text-bad">Could not load or save the time format. Please try again.</p>}
    </section>
  );
}
