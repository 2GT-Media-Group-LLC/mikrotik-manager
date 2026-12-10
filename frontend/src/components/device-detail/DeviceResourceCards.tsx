import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Cpu, MemoryStick, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import ResourceTrend from '../common/ResourceTrend';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useElementWidth } from '../../hooks/useElementWidth';
import { metricsApi } from '../../services/api';
import { lastHourResourcePeaks, type ResourceHistoryPoint } from '../../utils/resourceHistory';

const formatMB = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

const graphLinkStyle = 'rounded-sm text-ink-2 underline decoration-[var(--ink-3)] underline-offset-2 hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]';

function ResourceUsageCard({ label, graph, icon: Icon, current, detail, history, warningAt, fallback }: {
  label: string;
  graph: 'cpu' | 'memory';
  icon: LucideIcon;
  current: number | null;
  detail?: string;
  history: ResourceHistoryPoint[];
  warningAt?: number;
  fallback?: ReactNode;
}) {
  const graphLink = `?tab=graphs&graph=${graph}`;
  const [chartRef, chartWidth] = useElementWidth<HTMLDivElement>();
  const { formatTime } = useDateTimeFormat();
  const [activeWindowEnd, setActiveWindowEnd] = useState<number>();
  const points = history.map((point) => point.percent);
  const hasTrend = points.some((point, index) => point !== null && points[index - 1] != null);
  const peak = Math.max(0, ...points.map((point) => point ?? 0));
  const activeIndex = history.findIndex((point) => point.windowEnd === activeWindowEnd);
  const lastIndex = points.reduce<number>((last, point, index) => point === null ? last : index, -1);
  const selected = history[activeIndex];
  const sliderPoint = selected ?? history[lastIndex];
  const select = (index: number) => setActiveWindowEnd(history[index]?.windowEnd);
  const selectAtX = (clientX: number, input: HTMLInputElement) => {
    const { left, width } = input.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (clientX - left - 1) / Math.max(1, width - 2)));
    select(Math.round(fraction * (points.length - 1)));
  };
  const reading = (point: ResourceHistoryPoint) => {
    if (point.percent === null) return 'No sample';
    const percent = `${Math.round(point.percent)}%`;
    return point.memory ? `${formatMB(point.memory.used)} · ${percent}` : `${percent} peak`;
  };
  const sliderReading = sliderPoint?.memory
    ? `${reading(sliderPoint)} used, ${formatMB(sliderPoint.memory.total)} total`
    : sliderPoint && reading(sliderPoint);

  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="w-4 h-4 shrink-0 text-blue-500" aria-hidden="true" />
        <Link to={graphLink} aria-label={`${label} graph`}
          className={clsx(graphLinkStyle, 'text-xs font-medium')}>
          {label}
        </Link>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <div className="text-2xl font-bold text-ink num-tab">
          {current == null ? '—' : `${current}%`}
        </div>
        {hasTrend && <span className="text-[11px] text-ink-3">Last hour</span>}
      </div>
      {hasTrend && sliderPoint ? (
        <div className="mt-1"
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse' && !event.currentTarget.contains(document.activeElement)) {
              setActiveWindowEnd(undefined);
            }
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setActiveWindowEnd(undefined);
          }}>
          <div ref={chartRef} className="relative rounded-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent)]">
            <ResourceTrend points={points} w={chartWidth || 120} h={52} warningAt={warningAt}
              activeIndex={selected ? activeIndex : undefined}
              label={`${label} over the last hour, five-minute peaks. Highest ${Math.round(peak)} percent.`} />
            <input type="range" min={0} max={points.length - 1} value={selected ? activeIndex : lastIndex}
              className="absolute inset-0 m-0 h-full w-full cursor-crosshair appearance-none border-0 p-0 opacity-0 [&::-moz-range-thumb]:w-0.5 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:w-0.5 [&::-webkit-slider-thumb]:appearance-none"
              aria-label={`${label} history`}
              aria-valuetext={`Window ending ${formatTime(sliderPoint.time)}. ${sliderReading}`}
              onFocus={() => select(selected ? activeIndex : lastIndex)}
              onKeyDown={(event) => { if (event.key === 'Escape') setActiveWindowEnd(undefined); }}
              onChange={(event) => select(event.currentTarget.valueAsNumber)}
              onPointerUp={(event) => selectAtX(event.clientX, event.currentTarget)}
              onPointerMove={(event) => {
                if (event.pointerType === 'mouse' && event.buttons === 0) selectAtX(event.clientX, event.currentTarget);
              }} />
          </div>
          <div className="mt-1 min-h-4 text-xs num-tab text-ink-3">
            {selected ? (
              <Link to={`${graphLink}&graphAt=${selected.time}`}
                aria-label={`Open ${label} graph at ${formatTime(selected.time)}. ${reading(selected)}`}
                className={clsx(graphLinkStyle, 'inline-flex flex-wrap items-baseline gap-x-1.5 font-medium')}>
                <time dateTime={new Date(selected.time).toISOString()}>{formatTime(selected.time)}</time>
                <span>{reading(selected)}</span>
              </Link>
            ) : detail}
          </div>
        </div>
      ) : (
        <>
          {fallback}
          {detail && <div className="mt-1 text-xs text-ink-3">{detail}</div>}
        </>
      )}
    </div>
  );
}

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
      <ResourceUsageCard key={`cpu-${deviceId}`} label="CPU Load" graph="cpu" icon={Cpu} current={cpuLoad} history={points?.cpu ?? []} warningAt={75}
        fallback={cpuLoad != null && (
          <div className="mt-2 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full">
            <div className={clsx('h-full rounded-full transition-all',
              cpuLoad > 80 ? 'bg-red-500' : cpuLoad > 50 ? 'bg-yellow-500' : 'bg-green-500',
            )} style={{ width: `${cpuLoad}%` }} />
          </div>
        )} />
      <ResourceUsageCard key={`memory-${deviceId}`} label="Memory" graph="memory" icon={MemoryStick}
        current={hasMemory ? Math.round(100 * used / total) : null}
        detail={hasMemory ? `${formatMB(used)} / ${formatMB(total)}` : undefined}
        history={points?.memory ?? []} />
    </>
  );
}
