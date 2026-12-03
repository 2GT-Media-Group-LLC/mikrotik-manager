import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Ban } from 'lucide-react';
import { clientsApi } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';

/** The clients blocked now, each opening its page (where Unblock is). Nothing when none are. */
export default function BlockedClientsStrip() {
  const { formatDateTime } = useDateTimeFormat();
  const { data = [] } = useQuery({
    queryKey: ['clients-blocked'],
    queryFn: () => clientsApi.blocked().then((r) => r.data),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  if (data.length === 0) return null;
  return (
    <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-900/10 px-3 py-2 text-xs">
      <div className="flex items-center gap-1.5 font-medium text-red-700 dark:text-red-300 mb-1">
        <Ban className="w-3.5 h-3.5" /> Blocked ({data.length})
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {data.map((b) => (
          <li key={b.id}>
            <Link to={`/clients/${encodeURIComponent(b.mac)}`} className="text-red-700 dark:text-red-300 hover:underline">
              {b.name || b.mac}
            </Link>
            <span className="text-gray-500 dark:text-slate-400">
              {' '}{b.until ? `until ${formatDateTime(b.until)}` : 'until unblocked'}{b.reason ? ` · ${b.reason}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
