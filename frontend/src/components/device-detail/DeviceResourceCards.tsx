import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Cpu, MemoryStick, type LucideIcon } from 'lucide-react';
import ResourceTrend from '../common/ResourceTrend';
import { useElementWidth } from '../../hooks/useElementWidth';
import { metricsApi } from '../../services/api';
import { lastHourResourcePeaks } from '../../utils/resourceHistory';

function ResourceUsageCard({ label, icon: Icon, current, detail, points, warningAt, fallback }: {
  label: string;
  icon: LucideIcon;
  current: number | null;
  detail?: string;
  points: (number | null)[];
  warningAt?: number;
  fallback?: ReactNode;
}) {
  const [chartRef, chartWidth] = useElementWidth<HTMLDivElement>();
  const hasTrend = points.some((point, index) => point !== null && points[index - 1] != null);
  const peak = Math.max(0, ...points.map((point) => point ?? 0));

  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="w-4 h-4 shrink-0 text-blue-500" aria-hidden="true" />
        <span className="text-xs font-medium text-gray-500 dark:text-slate-400">{label}</span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <div className="text-2xl font-bold text-ink num-tab">
          {current == null ? '—' : `${current}%`}
        </div>
        {hasTrend && <span className="text-[11px] text-ink-3">Last hour</span>}
      </div>
      {hasTrend ? (
        <div ref={chartRef} className="mt-1">
          <ResourceTrend points={points} w={chartWidth || 120} h={52} warningAt={warningAt}
            label={`${label} over the last hour, five-minute peaks. Highest ${Math.round(peak)} percent.`} />
        </div>
      ) : fallback}
      {detail && <div className="mt-1 text-xs text-ink-3">{detail}</div>}
    </div>
  );
}

const formatMB = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

export default function DeviceResourceCards({ deviceId, resources }: { deviceId: number; resources?: Record<string, string> }) {
  const history = useQuery({
    queryKey: ['device-graphs', deviceId, 'resources', '1h'],
    queryFn: () => metricsApi.deviceResources(deviceId, '1h').then((r) => r.data),
    refetchInterval: 60_000,
  });
  const points = history.isSuccess ? lastHourResourcePeaks(history.data, history.dataUpdatedAt) : null;

  const cpu = Number.parseInt(resources?.['cpu-load'] ?? '', 10);
  const cpuLoad = cpu >= 0 && cpu <= 100 ? cpu : null;
  const total = Number.parseInt(resources?.['total-memory'] ?? '', 10);
  const free = Number.parseInt(resources?.['free-memory'] ?? '', 10);
  const used = total - free;
  const hasMemory = total > 0 && free >= 0 && free <= total;

  return (
    <>
      <ResourceUsageCard label="CPU Load" icon={Cpu} current={cpuLoad} points={points?.cpu ?? []} warningAt={75}
        fallback={cpuLoad != null && (
          <div className="mt-2 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full">
            <div className={clsx('h-full rounded-full transition-all',
              cpuLoad > 80 ? 'bg-red-500' : cpuLoad > 50 ? 'bg-yellow-500' : 'bg-green-500',
            )} style={{ width: `${cpuLoad}%` }} />
          </div>
        )} />
      <ResourceUsageCard label="Memory" icon={MemoryStick}
        current={hasMemory ? Math.round(100 * used / total) : null}
        detail={hasMemory ? `${formatMB(used)} / ${formatMB(total)}` : undefined}
        points={points?.memory ?? []} />
    </>
  );
}
