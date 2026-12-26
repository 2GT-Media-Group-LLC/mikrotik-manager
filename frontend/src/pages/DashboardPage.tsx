import { useState, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { metricsApi, devicesApi } from '../services/api';
import AppUpdateLink from '../components/dashboard/AppUpdateLink';
import OperationsView from '../components/dashboard/OperationsView';
import SegmentedControl from '../components/dashboard/SegmentedControl';
import SummaryView from '../components/dashboard/SummaryView';
import UpdatesBanner from '../components/dashboard/UpdatesBanner';
import { useSocket } from '../hooks/useSocket';

type DashView = 'summary' | 'operations';
const VIEWS: { value: DashView; label: string }[] = [
  { value: 'summary', label: 'Summary' },
  { value: 'operations', label: 'Operations' },
];

export default function DashboardPage() {
  const queryClient = useQueryClient();
  const deviceRefreshTimer = useRef<number | null>(null);

  const [dashView, setDashView] = useState<DashView>(() =>
    localStorage.getItem('dashboard:view') === 'operations' ? 'operations' : 'summary'
  );

  const { data: summary } = useQuery({
    queryKey: ['metrics-summary'],
    queryFn: () => metricsApi.summary().then(r => r.data),
    refetchInterval: 30_000,
  });

  const { data: devices = [] } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
    refetchInterval: 30_000,
  });

  useEffect(() => () => {
    if (deviceRefreshTimer.current !== null) window.clearTimeout(deviceRefreshTimer.current);
  }, []);

  // Only the cheap device list follows live updates. Every poll of every device
  // sends clients:updated and events:updated, and refetching the summary, top
  // clients and client list on each one kept the database busy without pause on
  // a large fleet; those refresh on their own interval above, the poll cadence.
  useSocket({
    'device:updated': () => {
      if (deviceRefreshTimer.current !== null) return;
      deviceRefreshTimer.current = window.setTimeout(() => {
        deviceRefreshTimer.current = null;
        void queryClient.invalidateQueries({ queryKey: ['devices'] });
      }, 1_000);
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <h1 className="text-[28px] font-semibold leading-none text-ink" style={{ letterSpacing: '-0.01em' }}>Dashboard</h1>
          <AppUpdateLink />
        </div>
        <SegmentedControl
          label="Dashboard view"
          options={VIEWS}
          value={dashView}
          onChange={(v) => { setDashView(v); localStorage.setItem('dashboard:view', v); }}
        />
      </div>

      <UpdatesBanner devices={devices} />

      {dashView === 'summary' ? (
        <SummaryView summary={summary} devices={devices} />
      ) : (
        <OperationsView summary={summary} devices={devices} />
      )}
    </div>
  );
}
