import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Info, X } from 'lucide-react';
import { clientIpSourcesApi, sitesApi } from '../../services/api';
import { useAdminIn } from '../../hooks/useCanWrite';

const KEY = 'clients:missing-ip-hint-dismissed';

function dismissed(): number[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]') as number[]; } catch { return []; }
}

/**
 * When many of a site's clients have no IP address and the site has no client
 * IP source, say where one can be added. Dismissed per site, in this browser.
 */
export default function MissingIpHint() {
  const adminIn = useAdminIn();
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 300_000 });
  const [hidden, setHidden] = useState<number[]>(dismissed);
  const { data = [] } = useQuery({
    queryKey: ['client-ip-missing'],
    queryFn: () => clientIpSourcesApi.missing().then((r) => r.data),
    staleTime: 5 * 60_000,
  });
  const site = data.find((s) => s.sources === 0 && s.missing >= 5 && s.missing / Math.max(1, s.total) >= 0.2
    && adminIn(s.site_id) && !hidden.includes(s.site_id));
  if (!site) return null;
  const name = sites.find((s) => s.id === site.site_id)?.name ?? `site ${site.site_id}`;
  const dismiss = () => {
    const next = [...hidden, site.site_id];
    setHidden(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private window */ }
  };
  return (
    <div className="flex items-start gap-2 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-900/10 px-3 py-2 text-xs text-blue-800 dark:text-blue-300">
      <Info className="w-4 h-4 flex-shrink-0" />
      <span className="flex-1">
        {site.missing} of {site.total} online clients in {name} have no IP address. If a firewall or router that isn&apos;t a
        MikroTik routes them, <Link to="/devices?add=snmp" className="underline">add it as an SNMP device</Link> with the Gateway
        role and its ARP table fills them in.
      </span>
      <button onClick={dismiss} title="Don’t show this for this site" className="text-blue-500 hover:text-blue-700"><X className="w-3.5 h-3.5" /></button>
    </div>
  );
}
