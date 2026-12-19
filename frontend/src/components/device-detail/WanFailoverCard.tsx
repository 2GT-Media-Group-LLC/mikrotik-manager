import { useQuery } from '@tanstack/react-query';
import { Signal } from 'lucide-react';
import { wanFailoverApi } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { uplinkLabel } from '../../utils/wanFailover';
import { UplinkBadge } from './WanFailoverSubTab';

/**
 * Which uplink a router with WAN failover is on (#654), and its last
 * switchovers. Nothing at all on a router without failover.
 */
export default function WanFailoverCard({ deviceId, onOpen }: { deviceId: number; onOpen: () => void }) {
  const { formatDateTime } = useDateTimeFormat();
  const { data } = useQuery({
    queryKey: ['wan-failover', deviceId],
    queryFn: () => wanFailoverApi.get(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });
  if (!data?.config) return null;
  const history = (data.history ?? []).slice(0, 5);
  return (
    <div className="card p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Signal className="w-4 h-4 text-blue-500" />
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white flex-1">WAN Failover</h3>
        <button onClick={onOpen} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">Settings</button>
      </div>
      <UplinkBadge status={data} />
      <p className="text-xs text-gray-500 dark:text-slate-400">
        Main <span className="font-mono">{data.config.mainInterface}</span>, backup <span className="font-mono">{data.config.backupInterface}</span>,
        probing <span className="font-mono">{data.config.probes.join(', ')}</span>.
      </p>
      {history.length > 0 && (
        <ul className="text-xs space-y-0.5">
          {history.map((h) => (
            <li key={h.at + h.state} className="flex gap-3">
              <span className="text-gray-500 dark:text-slate-400 w-36">{formatDateTime(h.at)}</span>
              <span>{uplinkLabel(h.state, null, () => '')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
