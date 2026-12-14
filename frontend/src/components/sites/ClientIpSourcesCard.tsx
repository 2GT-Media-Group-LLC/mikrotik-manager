import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Network, Plus } from 'lucide-react';
import { clientIpSourcesApi } from '../../services/api';
import type { Site } from '../../store/siteStore';
import { useAdminIn } from '../../hooks/useCanWrite';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { roleLabel, readsArp } from '../../utils/snmpDevices';

/**
 * Client IPs from devices that aren't MikroTiks: a gateway's (or layer 3
 * switch's) ARP table over SNMP fills in the addresses of a site's clients
 * that no MikroTik reports. The devices themselves are SNMP devices, added
 * and changed on the Devices page (#607); this lists the ones that do it.
 */
export default function ClientIpSourcesCard({ sites }: { sites: Site[] }) {
  const adminIn = useAdminIn();
  const { formatDateTime } = useDateTimeFormat();
  const { data: rows = [] } = useQuery({ queryKey: ['client-ip-sources'], queryFn: () => clientIpSourcesApi.list().then((r) => r.data) });

  // Opened from the Clients page's hint: bring the card into view.
  useEffect(() => {
    if (window.location.hash === '#client-ip-sources') document.getElementById('client-ip-sources')?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const canAdd = sites.some((s) => adminIn(s.id));
  const sources = rows.filter((r) => readsArp(r.role));
  if (!canAdd && sources.length === 0) return null;
  const siteName = (id: number) => sites.find((s) => s.id === id)?.name ?? `Site ${id}`;

  return (
    <div className="card p-5" id="client-ip-sources">
      <div className="flex items-start justify-between gap-3 mb-1">
        <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><Network className="w-4 h-4" /> Client IP Sources</h3>
        {canAdd && (
          <Link to="/devices?add=snmp" className="btn-secondary text-sm inline-flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add SNMP device</Link>
        )}
      </div>
      <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
        When a firewall or router that isn&apos;t a MikroTik routes a site&apos;s VLANs, no MikroTik sees those clients&apos;
        addresses. Add it as an SNMP device with the Gateway role (or Switch, for a layer 3 switch): every five minutes its
        ARP table is read over SNMP (read-only) and fills in the addresses of the site&apos;s clients that have none. An
        address a MikroTik reports always wins.
      </p>
      {sources.length === 0 ? (
        <p className="text-sm text-ink-3">None yet.</p>
      ) : (
        <div className="divide-y divide-gray-100 dark:divide-slate-700 border border-gray-200 dark:border-slate-700 rounded-lg">
          {sources.map((r) => (
            <Link key={r.id} to={`/snmp-devices/${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-[var(--surface-2)]">
              <div className="min-w-0 flex-1">
                <div className="text-gray-900 dark:text-white">
                  {r.name || r.address} <span className="text-xs text-gray-500 dark:text-slate-400">{roleLabel(r.role)} · {siteName(r.site_id)} · {r.address}{r.enabled ? '' : ' · off'}</span>
                </div>
                <div className={r.last_error ? 'text-xs text-red-600 dark:text-red-400' : 'text-xs text-gray-500 dark:text-slate-400'}>
                  {r.last_error ? `Last read failed: ${r.last_error}`
                    : r.last_run_at ? `Last read ${formatDateTime(r.last_run_at)}: ${r.last_found ?? 0} ARP entries, ${r.last_filled ?? 0} filled` : 'Not read yet'}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
