import { useQuery } from '@tanstack/react-query';
import { Box, Server } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { settingsApi } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { apiErrorMessage } from '../../utils/apiError';
import { formatBytes } from '../../utils/formatBytes';
import { backendFigures, machineFigures, MACHINE, type HealthFigure } from '../../utils/serverHealth';
import { chartTooltip } from '../common/chartTooltip';

const HOUR = 60 * 60_000;

function Figure({ f, until }: { f: HealthFigure; until: number }) {
  const { formatTime } = useDateTimeFormat();
  const show = (v: number) => (f.unit === 'bytes' ? formatBytes(v) : `${v.toFixed(v < 10 ? 1 : 0)}%`);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h4 className="text-sm font-medium text-ink-2">{f.title}</h4>
        <span className="text-xs text-ink-3">{f.detail}</span>
      </div>
      <div className="text-lg font-semibold tabular-nums text-ink">{f.now}</div>
      {f.points.some((p) => p.value !== null) && (
        <div className="h-28 mt-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={f.points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
              {/* Always the hour, so a line that just started isn't stretched over it. */}
              <XAxis dataKey="at" type="number" domain={[until - HOUR, until]} tickFormatter={(t: number) => formatTime(new Date(t))} tick={{ fontSize: 10 }} minTickGap={40} />
              <YAxis domain={f.unit === 'percent' ? [0, 100] : [0, 'auto']} tickFormatter={(v: number) => (f.unit === 'percent' ? `${v}%` : `${Math.round(v / 1024 ** 2)}\u00a0MB`)} tick={{ fontSize: 10 }} width={f.unit === 'percent' ? 38 : 56} tickCount={3} />
              <Tooltip {...chartTooltip} labelFormatter={(t) => formatTime(new Date(Number(t)))} formatter={(v) => [show(Number(v)), f.title]} />
              <Area type="monotone" dataKey="value" stroke="var(--info)" strokeWidth={2} fill="var(--info)" fillOpacity={0.12} dot={false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/**
 * CPU, memory, swap and disk over the last hour (#771). Inside a container the
 * system's figures are the whole machine's, so those and the backend's own are
 * kept apart, and each says what it is of.
 */
export default function ServerHealthCard() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['server-health'], queryFn: () => settingsApi.serverHealth().then((r) => r.data), refetchInterval: 30_000,
  });
  const { formatTime } = useDateTimeFormat();
  if (isLoading) return <div className="settings-section"><p className="text-sm text-ink-3">Loading…</p></div>;
  if (error || !data) return <div className="settings-section"><p className="text-sm text-bad" role="alert">{apiErrorMessage(error, 'Couldn’t read the server’s health')}</p></div>;
  const machine = MACHINE[data.machine];
  const first = data.samples[0]?.at;
  const until = data.samples[data.samples.length - 1]?.at ?? 0;
  return (
    <div className="settings-group">
      <section className="settings-section">
        <div className="flex items-center gap-2 mb-1">
          <Server className="w-4 h-4 text-blue-500" />
          <h3 className="font-semibold text-ink">{machine.title}</h3>
        </div>
        <p className="text-xs text-ink-3 mb-4">{machine.about}</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
          {machineFigures(data).map((f) => <Figure key={f.title} f={f} until={until} />)}
        </div>
        <p className="text-xs text-ink-3 mt-4">
          <Link to="/settings?tab=retention" className="text-blue-600 dark:text-blue-400 hover:underline">Data Retention</Link> shows what takes the disk space.
        </p>
      </section>
      <section className="settings-section">
        <div className="flex items-center gap-2 mb-1">
          <Box className="w-4 h-4 text-blue-500" />
          <h3 className="font-semibold text-ink">MikroMan’s Backend</h3>
        </div>
        <p className="text-xs text-ink-3 mb-4">
          Only the container that polls devices and serves this page. The databases and the web server run in containers
          of their own, which MikroMan can’t see into; <code className="font-mono">docker stats</code> on the server lists them all.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
          {backendFigures(data).map((f) => <Figure key={f.title} f={f} until={until} />)}
        </div>
      </section>
      <p className="settings-section text-xs text-ink-3">
        Read every 30 seconds and kept for an hour, in memory only.
        {first !== undefined && until - first < HOUR - 120_000 && ` These start at ${formatTime(new Date(first))}, when MikroMan last started.`}
      </p>
    </div>
  );
}
