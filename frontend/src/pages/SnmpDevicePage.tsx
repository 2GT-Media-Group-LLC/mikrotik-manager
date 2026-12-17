import { useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { gatewaysApi, clientIpSourcesApi } from '../services/api';
import { SnmpDeviceDetails } from '../components/snmp/SnmpDeviceDetails';
import SnmpDeviceForm, { useSnmpSites } from '../components/snmp/SnmpDeviceForm';
import FirewallApiCard from '../components/snmp/FirewallApiCard';
import { useAdminIn } from '../hooks/useCanWrite';
import { apiErrorMessage } from '../utils/apiError';
import { ROLE_TYPE, roleLabel, displayName, snmpStatus } from '../utils/snmpDevices';
import { docsUrl } from '../version';

const STATUS_TEXT = { online: 'Answering', offline: 'Not answering', paused: 'Not read (turned off)', unknown: 'Not read yet' } as const;

/**
 * An SNMP device's page (#607): what it says about itself, and for a site's
 * admin, changing or removing it. Opened by any of its sources' ids (one per
 * site it's in).
 */
export default function SnmpDevicePage() {
  // A source id, or the device's address (a floor-plan pin or the client's path knows only that).
  const param = useParams().id ?? '';
  const id = /^\d+$/.test(param) ? Number(param) : NaN;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const adminIn = useAdminIn();
  const sites = useSnmpSites();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { data: list = [], isLoading, error } = useQuery({
    queryKey: ['gateways'], queryFn: () => gatewaysApi.list().then((r) => r.data), refetchInterval: 60_000,
  });
  const { data: sources = [] } = useQuery({ queryKey: ['client-ip-sources'], queryFn: () => clientIpSourcesApi.list().then((r) => r.data) });
  const g = list.find((x) => x.id === id || x.source_ids?.includes(id) || x.address.toLowerCase() === param.toLowerCase());
  // Its sources this account can change: one per site.
  const mine = sources.filter((s) => g?.source_ids?.includes(s.id) && adminIn(s.site_id));

  if (isLoading) return <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>;
  if (error) return <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>;
  if (!g) {
    return (
      <div className="card p-6 text-sm text-ink-3 space-y-2">
        <p>This SNMP device isn’t here: it was removed, or it’s in a site you can’t see.</p>
        <Link to="/devices" className="underline">Back to Devices</Link>
      </div>
    );
  }
  const type = ROLE_TYPE[g.role ?? 'gateway'];
  const back = type ? `/devices?type=${type}` : '/devices';
  const st = snmpStatus(g);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setNote('');
    try { await fn(); } catch (e) { setNote(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  const readNow = () => run('read', async () => {
    const outs = await Promise.all(mine.map((s) => clientIpSourcesApi.run(s.id).then((r) => r.data).catch((e) => ({ found: 0, filled: 0, error: apiErrorMessage(e) }))));
    const failed = outs.find((o) => o.error);
    setNote(failed ? `The read failed: ${failed.error}` : 'Read just now.');
    for (const key of ['gateways', 'client-ip-sources']) qc.invalidateQueries({ queryKey: [key] });
  });
  const remove = () => run('remove', async () => {
    const where = g.sites.length > 1 ? ` from ${mine.length === g.sites.length ? 'all its sites' : 'the sites you manage'}` : '';
    if (!window.confirm(`Remove ${displayName(g)}${where}? It's no longer read; client addresses it already filled in stay.`)) return;
    for (const s of mine) await clientIpSourcesApi.remove(s.id);
    for (const key of ['gateways', 'client-ip-sources', 'topology']) qc.invalidateQueries({ queryKey: [key] });
    navigate(back);
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={back} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink"><ArrowLeft className="w-3.5 h-3.5" /> Devices</Link>
          <h1 className="text-2xl font-bold text-ink mt-1 [overflow-wrap:anywhere]">{displayName(g)}</h1>
          <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
            <span className="px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2 font-medium">{roleLabel(g.role)}</span>
            <span className="px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2">SNMP-connected</span>
            <span className={st === 'online' ? 'text-[var(--good)]' : st === 'offline' ? 'text-[var(--bad)]' : 'text-ink-3'}>{STATUS_TEXT[st]}</span>
          </div>
        </div>
        {mine.length > 0 && !editing && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => void readNow()}>
              <RefreshCw className={busy === 'read' ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} /> Read now
            </button>
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => setEditing(true)}>
              <Pencil className="w-3.5 h-3.5" /> Edit
            </button>
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => void remove()}>
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </button>
          </div>
        )}
      </div>
      {note && <p className="text-sm text-ink-2">{note}</p>}

      {editing && mine[0] && (
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-ink">Edit {displayName(g)}</h2>
          {g.sites.length > 1 && (
            <p className="text-xs text-ink-3">
              It’s in {g.sites.length} sites. This changes it in {sites.find((s) => s.id === mine[0].site_id)?.name ?? 'its first site'}; its role applies in all of them.
            </p>
          )}
          <SnmpDeviceForm sites={sites} stored={mine[0]} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />
        </div>
      )}

      <SnmpDeviceDetails g={g} />

      {/* A gateway's own API, OPNsense or pfSense (#595), per site it's a source in. */}
      {(g.role ?? 'gateway') === 'gateway' && mine.map((s) => (
        <FirewallApiCard key={s.id} source={s} siteName={mine.length > 1 ? sites.find((x) => x.id === s.site_id)?.name : undefined} />
      ))}

      <p className="text-xs text-ink-3 max-w-3xl">
        Read over SNMP (read-only) every five minutes. Want more from this make and model, like sessions, VPN tunnels or HA
        state? Save an SNMP walk and attach it to a GitHub issue
        (<a href={docsUrl('gateways/#deeper-support-for-your-make-and-model')} target="_blank" rel="noreferrer" className="underline">how</a>).
      </p>
    </div>
  );
}
