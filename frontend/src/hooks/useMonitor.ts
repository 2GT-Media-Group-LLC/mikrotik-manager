import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { monitorsApi, type MonitorRange, type MonitorSubject } from '../services/api';

export const monitorKey = (s: MonitorSubject, range: MonitorRange) => ['monitors', 'node' in s ? `node:${s.node}` : `client:${s.client.toLowerCase()}`, range];

/** One target's monitoring, kept up to date while it's on screen (#708). */
export function useMonitor(subject: MonitorSubject, range: MonitorRange) {
  return useQuery({
    queryKey: monitorKey(subject, range),
    queryFn: () => monitorsApi.get(subject, range).then((r) => r.data),
    refetchInterval: (q) => (q.state.data?.monitor?.enabled ? (q.state.data.monitor.last_checked_at ? 30_000 : 5_000) : false),
    placeholderData: keepPreviousData,
  });
}
