import { useMemo, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { unifiApi, type UnifiConsoleDetail, type UnifiSiteConfig } from '../services/api';
import UnifiDeviceGroup from '../components/unifi/UnifiDeviceGroup';
import UnifiConsoleForm from '../components/unifi/UnifiConsoleForm';
import { useSnmpSites } from '../components/snmp/SnmpDeviceForm';
import { apiErrorMessage } from '../utils/apiError';
import { bandLabel, securityLabel, stateLabel } from '../utils/unifiDevices';
import { formatDistanceToNow } from 'date-fns';
import { docsUrl } from '../version';

type Tab = 'devices' | 'clients' | 'networks' | 'wifi' | 'firewall';

const th = 'py-1.5 pr-3 text-left text-xs font-medium text-ink-3';
const td = 'py-1.5 pr-3';
const rowStyle = { borderTop: '1px solid var(--line-soft)' };

function Clients({ c }: { c: UnifiConsoleDetail }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? c.clients.filter((x) => [x.name, x.ip, x.mac, x.device_name].some((v) => v && v.toLowerCase().includes(s))) : c.clients;
  }, [c.clients, q]);
  return (
    <div className="space-y-2">
      <input className="input max-w-xs" placeholder="Search name, IP, MAC or device" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search clients" />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th className={th}>Name</th><th className={th}>IP</th><th className={th}>MAC</th><th className={th}>On</th><th className={th}>Connection</th></tr></thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.mac} style={rowStyle}>
                <td className={td}>{x.client_id != null ? <Link to={`/clients/${x.mac}`} className="underline">{x.name || x.mac}</Link> : (x.name || x.mac)}</td>
                <td className={`${td} mono`}>{x.ip ?? '—'}</td>
                <td className={`${td} mono text-ink-2`}>{x.mac}</td>
                <td className={td}>{x.device_id != null ? <Link to={`/unifi-devices/${x.device_id}`} className="underline">{x.device_name}</Link> : '—'}</td>
                <td className={td}>{x.wired ? 'Wired' : 'Wi-Fi'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <p className="text-sm text-ink-3 py-2">No clients{q ? ' match' : ''}.</p>}
      </div>
      <p className="text-xs text-ink-3">A name links to the client’s page where a MikroTik device sees it too.</p>
    </div>
  );
}

function Networks({ cfg }: { cfg: UnifiSiteConfig }) {
  return (
    <div className="space-y-4">
      <table className="w-full text-sm">
        <thead><tr><th className={th}>Network</th><th className={th}>VLAN</th><th className={th}>Handled by</th><th className={th}>On</th></tr></thead>
        <tbody>
          {[...cfg.networks].sort((a, b) => (a.vlanId ?? 0) - (b.vlanId ?? 0)).map((n) => (
            <tr key={n.id} style={rowStyle}>
              <td className={td}>{n.name}{n.isDefault && <span className="ml-1.5 text-xs text-ink-3">default</span>}</td>
              <td className={`${td} mono`}>{n.vlanId ?? '—'}</td>
              <td className={td}>{n.management ? stateLabel(n.management) : '—'}</td>
              <td className={td}>{n.enabled ? 'Yes' : 'No'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <h3 className="text-sm font-semibold text-ink mb-1">WANs</h3>
          {cfg.wans.length ? <ul className="text-sm text-ink-2 list-disc pl-5">{cfg.wans.map((w) => <li key={w.id}>{w.name}</li>)}</ul> : <p className="text-sm text-ink-3">None reported.</p>}
        </div>
        <div>
          <h3 className="text-sm font-semibold text-ink mb-1">VPN Servers</h3>
          {cfg.vpnServers.length
            ? <ul className="text-sm text-ink-2 list-disc pl-5">{cfg.vpnServers.map((v) => <li key={v.id}>{v.name}{v.type ? ` (${stateLabel(v.type)})` : ''}{v.enabled === false ? ', off' : ''}</li>)}</ul>
            : <p className="text-sm text-ink-3">None.</p>}
        </div>
      </div>
    </div>
  );
}

function Wifi({ cfg }: { cfg: UnifiSiteConfig }) {
  const net = new Map(cfg.networks.map((n) => [n.id, n]));
  return (
    <table className="w-full text-sm">
      <thead><tr><th className={th}>SSID</th><th className={th}>Security</th><th className={th}>Network</th><th className={th}>Bands</th><th className={th}>On</th></tr></thead>
      <tbody>
        {cfg.wifi.map((w) => {
          const n = w.networkId ? net.get(w.networkId) : null;
          return (
            <tr key={w.id} style={rowStyle}>
              <td className={td}>{w.name}{w.hidden && <span className="ml-1.5 text-xs text-ink-3">hidden</span>}</td>
              <td className={td}>{securityLabel(w.security)}</td>
              <td className={td}>{n ? `${n.name}${n.vlanId ? ` (VLAN ${n.vlanId})` : ''}` : 'Default'}</td>
              <td className={td}>{w.bands.map(bandLabel).join(', ') || '—'}</td>
              <td className={td}>{w.enabled ? 'Yes' : 'No'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Firewall({ cfg }: { cfg: UnifiSiteConfig }) {
  const [all, setAll] = useState(false);
  const zone = new Map(cfg.zones.map((z) => [z.id, z.name]));
  // A zone holds networks, and the External and VPN zones hold WANs and VPN servers.
  const net = new Map([...cfg.networks, ...cfg.wans, ...cfg.vpnServers].map((n) => [n.id, n.name]));
  const policies = [...cfg.policies].filter((p) => all || !p.system).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-ink mb-1">Zones</h3>
        <table className="w-full text-sm">
          <thead><tr><th className={th}>Zone</th><th className={th}>Networks</th></tr></thead>
          <tbody>
            {cfg.zones.map((z) => (
              <tr key={z.id} style={rowStyle}>
                <td className={td}>{z.name}{z.system && <span className="ml-1.5 text-xs text-ink-3">built in</span>}</td>
                <td className={td}>{z.networkIds.map((id) => net.get(id) ?? id).join(', ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
          <h3 className="text-sm font-semibold text-ink">Policies <span className="text-ink-3 font-normal">{policies.length}</span></h3>
          <label className="text-xs text-ink-2 inline-flex items-center gap-1.5">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show built-in policies
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr><th className={th}>Name</th><th className={th}>From</th><th className={th}>To</th><th className={th}>Action</th><th className={th}>Log</th><th className={th}>On</th></tr></thead>
            <tbody>
              {policies.map((p) => (
                <tr key={p.id} style={rowStyle} className={clsx(!p.enabled && 'opacity-60')}>
                  <td className={td}>{p.name}</td>
                  <td className={td}>{(p.fromZoneId && zone.get(p.fromZoneId)) || '—'}</td>
                  <td className={td}>{(p.toZoneId && zone.get(p.toZoneId)) || '—'}</td>
                  <td className={clsx(td, p.action === 'ALLOW' ? 'text-[var(--good)]' : p.action ? 'text-[var(--bad)]' : '')}>{p.action ? stateLabel(p.action) : '—'}</td>
                  <td className={td}>{p.logging ? 'Yes' : ''}</td>
                  <td className={td}>{p.enabled ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-ink-3">Read only. Change them on the console.</p>
      </div>
    </div>
  );
}

/**
 * A UniFi console's page (1.2): its devices and clients, and what it says
 * about its site (networks, Wi-Fi, WANs, VPN servers, firewall), read only.
 * A site's admin changes or removes it.
 */
export default function UnifiConsolePage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const sites = useSnmpSites();
  const [tab, setTab] = useState<Tab>('devices');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { data: c, isLoading, error } = useQuery({
    queryKey: ['unifi-console', id], queryFn: () => unifiApi.console(id).then((r) => r.data), refetchInterval: 60_000, enabled: Number.isFinite(id),
  });
  if (isLoading) return <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>;
  if (error || !c) {
    return (
      <div className="card p-6 text-sm text-ink-3 space-y-2">
        <p>{error && (error as { response?: { status?: number } }).response?.status !== 404 ? apiErrorMessage(error) : 'This UniFi console isn’t here: it was removed, or it’s in a site you can’t see.'}</p>
        <Link to="/devices" className="underline">Back to Devices</Link>
      </div>
    );
  }
  const name = c.name || c.url.replace(/^https:\/\//, '');
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setNote('');
    try { await fn(); } catch (e) { setNote(apiErrorMessage(e)); } finally { setBusy(null); }
  };
  const readNow = () => run('read', async () => {
    const r = (await unifiApi.read(c.id)).data;
    setNote(r.error ? `The read failed: ${r.error}` : `Read just now: ${r.devices} devices, ${r.clients} clients.`);
    for (const k of ['unifi-console', 'unifi-devices', 'unifi-consoles']) qc.invalidateQueries({ queryKey: [k] });
  });
  const remove = () => run('remove', async () => {
    if (!window.confirm(`Remove the UniFi console ${name}? Its ${c.devices.length} devices leave MikroTik Manager; nothing changes on the console.`)) return;
    await unifiApi.remove(c.id);
    for (const k of ['unifi-consoles', 'unifi-devices', 'topology', 'clients']) qc.invalidateQueries({ queryKey: [k] });
    navigate('/devices');
  });
  const tabs: [Tab, string, number | null][] = [
    ['devices', 'Devices', c.devices.length], ['clients', 'Clients', c.clients.length],
    ['networks', 'Networks', c.config?.networks.length ?? null], ['wifi', 'Wi-Fi', c.config?.wifi.length ?? null],
    ['firewall', 'Firewall', c.config ? c.config.policies.filter((p) => !p.system).length : null],
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to="/devices" className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink"><ArrowLeft className="w-3.5 h-3.5" /> Devices</Link>
          <h1 className="text-2xl font-bold text-ink mt-1 [overflow-wrap:anywhere]">{name}</h1>
          <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
            <span className="px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2 font-medium">UniFi console</span>
            {c.app_version && <span className="text-ink-3">UniFi Network {c.app_version}</span>}
            <span className="text-ink-3">· site “{c.unifi_site_name ?? c.unifi_site_id}” · {c.site_name ?? `#${c.site_id}`}</span>
            <span className={c.last_error ? 'text-[var(--bad)]' : 'text-ink-3'}>
              · {!c.enabled ? 'Not read (turned off)' : c.last_error ? `Not answering: ${c.last_error}` : c.last_read_at ? `Read ${formatDistanceToNow(new Date(c.last_read_at), { addSuffix: true })}` : 'Not read yet'}
            </span>
          </div>
        </div>
        {!editing && (c.can_read || c.can_edit) && (
          <div className="flex flex-wrap gap-2">
            {c.can_read && (
              <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => void readNow()}>
                <RefreshCw className={busy === 'read' ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} /> Read now
              </button>
            )}
            {c.can_edit && (
              <>
                <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => setEditing(true)}><Pencil className="w-3.5 h-3.5" /> Edit</button>
                <button className="btn-secondary text-sm inline-flex items-center gap-1.5" disabled={!!busy} onClick={() => void remove()}><Trash2 className="w-3.5 h-3.5" /> Remove</button>
              </>
            )}
          </div>
        )}
      </div>
      {note && <p className="text-sm text-ink-2">{note}</p>}

      {editing && (
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-ink">Edit {name}</h2>
          <UnifiConsoleForm sites={sites} stored={{ ...c, devices: c.devices.length, clients: c.clients.length }} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />
        </div>
      )}

      <div role="tablist" aria-label="Console" className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map(([k, label, n]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={clsx('px-3 py-2 text-sm -mb-px border-b-2', tab === k ? 'border-accent text-ink font-medium' : 'border-transparent text-ink-3 hover:text-ink')}>
            {label}{n != null && <span className="ml-1.5 text-xs text-ink-4">{n}</span>}
          </button>
        ))}
      </div>

      {tab === 'devices' && (
        <div className="card overflow-hidden">
          {c.devices.length ? <UnifiDeviceGroup devices={c.devices} topBorder={false} /> : <p className="p-4 text-sm text-ink-3">No adopted devices yet.</p>}
        </div>
      )}
      {tab === 'clients' && <div className="card p-4"><Clients c={c} /></div>}
      {tab !== 'devices' && tab !== 'clients' && (
        <div className="card p-4">
          {!c.config ? <p className="text-sm text-ink-3">Not read yet.</p>
            : tab === 'networks' ? <Networks cfg={c.config} />
              : tab === 'wifi' ? <Wifi cfg={c.config} />
                : <Firewall cfg={c.config} />}
        </div>
      )}

      <p className="text-xs text-ink-3 max-w-3xl">
        Devices and clients are read every minute; the site’s networks, Wi-Fi and firewall every five.{' '}
        <a href={docsUrl('unifi/')} target="_blank" rel="noreferrer" className="underline">About UniFi consoles</a>
      </p>
    </div>
  );
}
