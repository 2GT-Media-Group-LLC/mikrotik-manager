import { useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Power, RotateCw, X } from 'lucide-react';
import { unifiApi, type UnifiDeviceDetail, type UnifiPort } from '../services/api';
import UnifiFaceplate from '../components/unifi/UnifiFaceplate';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { ROLE_ICON } from '../components/snmp/SnmpDeviceDetails';
import { uptime } from '../components/snmp/SnmpDeviceGroup';
import { apiErrorMessage } from '../utils/apiError';
import { ROLE_TYPE, roleLabel } from '../utils/snmpDevices';
import { bandLabel, rateLabel, stateLabel } from '../utils/unifiDevices';
import { docsUrl } from '../version';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5 text-sm" style={{ borderBottom: '1px solid var(--line-soft)' }}>
      <span className="w-36 flex-shrink-0 text-ink-3">{label}</span>
      <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}

/** Restart, or power-cycle a port: asked first, with "Review changes". */
function ActionDialog({ d, port, onClose }: { d: UnifiDeviceDetail; port: UnifiPort | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const request = () => (port ? unifiApi.powerCycle(d.id, port.idx) : unifiApi.restart(d.id));
  const apply = async () => {
    setBusy(true); setError('');
    try {
      setDone((await request()).data.message);
      qc.invalidateQueries({ queryKey: ['unifi-device', d.id] });
    } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(false); }
  };
  const what = port ? `Power-cycle PoE on port ${port.idx}` : `Restart ${d.name}`;
  const warning = port
    ? 'Its PoE output goes off for a few seconds and comes back on. Whatever it powers restarts.'
    : `${d.name} restarts now. ${d.role === 'gateway' ? 'The site loses its way out until it\'s back' : d.role === 'ap' ? 'Its Wi-Fi clients drop until it\'s back' : 'What hangs off it drops until it\'s back'}, usually a minute or two.`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={what}>
      <div className="card w-full max-w-md mx-4 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-ink">{what}?</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 rounded text-ink-3 hover:text-ink"><X className="w-5 h-5" /></button>
        </div>
        {done ? <p className="text-sm text-green-700 dark:text-green-400">{done}</p> : <p className="text-sm text-ink-2">{warning}</p>}
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
          {!done && (
            <>
              <ReviewChangesButton request={request} onApply={() => void apply()} applyLabel={port ? 'Power-cycle' : 'Restart'} deviceName={d.name} disabled={busy} />
              <button type="button" className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={busy} onClick={() => void apply()}>
                {port ? <Power className="w-3.5 h-3.5" /> : <RotateCw className="w-3.5 h-3.5" />} {busy ? 'Sending…' : port ? 'Power-cycle' : 'Restart'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A UniFi device's page (1.2): what its console reports about it, where it
 * hangs, its ports and radios, its clients, and for a site's admin or
 * operator, restarting it or power-cycling a PoE port.
 */
export default function UnifiDevicePage() {
  const id = Number(useParams().id);
  const [action, setAction] = useState<{ port: UnifiPort | null } | null>(null);
  const { data: d, isLoading, error } = useQuery({
    queryKey: ['unifi-device', id], queryFn: () => unifiApi.device(id).then((r) => r.data), refetchInterval: 60_000, enabled: Number.isFinite(id),
  });
  if (isLoading) return <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>;
  if (error || !d) {
    return (
      <div className="card p-6 text-sm text-ink-3 space-y-2">
        <p>{error && (error as { response?: { status?: number } }).response?.status !== 404 ? apiErrorMessage(error) : 'This UniFi device isn’t here: its console no longer has it, or it’s in a site you can’t see.'}</p>
        <Link to="/devices" className="underline">Back to Devices</Link>
      </div>
    );
  }
  const type = ROLE_TYPE[d.role];
  const back = type ? `/devices?type=${type}` : '/devices';
  const Icon = ROLE_ICON[d.role];
  const s = d.stats;
  const poePorts = d.ports.filter((p) => p.poe?.enabled);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={back} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink"><ArrowLeft className="w-3.5 h-3.5" /> Devices</Link>
          <h1 className="text-2xl font-bold text-ink mt-1 [overflow-wrap:anywhere] flex items-center gap-2"><Icon className="w-6 h-6 text-ink-3" />{d.name}</h1>
          <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
            <span className="px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2 font-medium">{roleLabel(d.role)}</span>
            <Link to={`/unifi-consoles/${d.console_id}`} className="px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2 hover:text-ink">UniFi · {d.console_name}</Link>
            <span className={d.online ? 'text-[var(--good)]' : d.quiet ? 'text-ink-3' : 'text-[var(--bad)]'}>
              {stateLabel(d.state)}{!d.online && d.quiet ? ' since it was added (no alerts until it’s been online)' : ''}
            </span>
          </div>
        </div>
        {d.can_act && d.online && (
          <button className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={() => setAction({ port: null })}>
            <RotateCw className="w-3.5 h-3.5" /> Restart
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card p-4">
          <h2 className="font-semibold text-ink mb-2">Device</h2>
          <Row label="Model">{d.model ?? '—'}</Row>
          <Row label="IP address"><span className="mono">{d.ip ?? '—'}</span></Row>
          <Row label="MAC address"><span className="mono">{d.mac ?? '—'}</span></Row>
          <Row label="Firmware">{d.firmware ?? '—'}{d.firmware_updatable && <span className="ml-2 text-xs text-accent">update available (update it from the console)</span>}</Row>
          <Row label="Site">{d.site_name ?? `#${d.site_id}`}</Row>
          {d.snmp_source_id != null && <Row label="Over SNMP too"><Link to={`/snmp-devices/${d.snmp_source_id}`} className="underline">Interfaces, sensors and graphs</Link></Row>}
        </div>
        <div className="card p-4">
          <h2 className="font-semibold text-ink mb-2">Now</h2>
          <Row label="Uptime">{d.online ? uptime(s?.uptimeSec) : '—'}</Row>
          <Row label="CPU">{pct(s?.cpuPct)}</Row>
          <Row label="Memory">{pct(s?.memPct)}</Row>
          {s?.load1 != null && <Row label="Load">{s.load1.toFixed(2)}</Row>}
          {/* Consoles report 0/0 for every uplink but the gateway's, busy or not. */}
          {s && (d.role === 'gateway' || s.uplinkRxBps || s.uplinkTxBps) ? (
            <Row label="Uplink">{`${rateLabel(s.uplinkRxBps)} in · ${rateLabel(s.uplinkTxBps)} out`}</Row>
          ) : null}
          <Row label="Clients">{d.online ? d.connected_clients.length : '—'}</Row>
        </div>
      </div>

      <div className="card p-4">
        <h2 className="font-semibold text-ink mb-2">Where It Connects</h2>
        <Row label="Uplink to">
          {d.parent ? <Link to={`/unifi-devices/${d.parent.id}`} className="underline">{d.parent.name}</Link> : d.seen_by.length ? null : <span className="text-ink-3">Not another UniFi device</span>}
          {d.seen_by.map((m) => (
            <span key={m.device_id} className="block">
              <Link to={`/devices/${m.device_id}`} className="underline">{m.device_name}</Link>{m.port ? <span className="text-ink-3"> port {m.port}</span> : null}
              <span className="text-ink-3 text-xs"> (heard as a neighbour)</span>
            </span>
          ))}
        </Row>
        {d.children.length > 0 && (
          <Row label="Connected to it">
            {d.children.map((c, i) => <span key={c.id}>{i > 0 && ', '}<Link to={`/unifi-devices/${c.id}`} className="underline">{c.name}</Link></span>)}
          </Row>
        )}
      </div>

      {d.ports.length > 0 && (
        <div className="card p-4 space-y-2">
          <h2 className="font-semibold text-ink">Ports</h2>
          <UnifiFaceplate ports={d.ports} lags={d.lags} onPort={d.can_act && d.online ? (p) => setAction({ port: p }) : undefined} />
          <p className="text-xs text-ink-3">
            {d.online ? 'As its console last reported them.' : 'As last read: it’s offline now.'}
            {d.can_act && d.online && poePorts.length > 0 && ' Click a port with a bolt to power-cycle its PoE.'}
            {d.lags.length > 0 && ` LAGs: ${d.lags.map((l) => l.join('+')).join(', ')}.`}
          </p>
        </div>
      )}

      {d.radios.length > 0 && (
        <div className="card p-4">
          <h2 className="font-semibold text-ink mb-2">Radios</h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-ink-3 text-xs"><th className="py-1">Band</th><th>Standard</th><th>Channel</th><th>Width</th><th>Power</th><th>Retries</th></tr></thead>
            <tbody>
              {d.radios.map((r) => (
                <tr key={r.ghz} style={{ borderTop: '1px solid var(--line-soft)' }}>
                  <td className="py-1.5">{bandLabel(r.ghz)}</td>
                  <td>{r.standard ?? '—'}</td>
                  <td className="mono">{r.channel ?? '—'}</td>
                  <td>{r.widthMhz ? `${r.widthMhz} MHz` : '—'}</td>
                  <td>{r.txPower ? stateLabel(r.txPower) : '—'}</td>
                  <td>{pct(s?.radioRetries.find((x) => x.ghz === r.ghz)?.pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {d.connected_clients.length > 0 && (
        <div className="card p-4">
          <h2 className="font-semibold text-ink mb-2">Clients <span className="text-ink-3 font-normal text-sm">{d.connected_clients.length}</span></h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-ink-3 text-xs"><th className="py-1">Name</th><th>IP</th><th>MAC</th><th>Connection</th><th>Since</th></tr></thead>
              <tbody>
                {d.connected_clients.map((c) => (
                  <tr key={c.mac} style={{ borderTop: '1px solid var(--line-soft)' }}>
                    <td className="py-1.5">{c.client_id != null ? <Link to={`/clients/${c.mac}`} className="underline">{c.custom_name || c.name || c.mac}</Link> : (c.name || c.mac)}</td>
                    <td className="mono">{c.ip ?? '—'}</td>
                    <td className="mono text-ink-2">{c.mac}</td>
                    <td>{c.wired ? 'Wired' : 'Wi-Fi'}</td>
                    <td className="text-ink-3">{c.connected_at ? new Date(c.connected_at).toLocaleString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="text-xs text-ink-3 max-w-3xl">
        Read from its UniFi console every minute.{' '}
        <a href={docsUrl('unifi/')} target="_blank" rel="noreferrer" className="underline">About UniFi consoles</a>
      </p>

      {action && <ActionDialog d={d} port={action.port} onClose={() => setAction(null)} />}
    </div>
  );
}
