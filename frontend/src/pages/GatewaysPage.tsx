import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Cpu, Download, Fan, Loader2, Router, Thermometer } from 'lucide-react';
import { Link } from 'react-router-dom';
import { gatewaysApi, type GatewayView } from '../services/api';
import { formatBitRate } from '../utils/trafficUnits';
import { useDateTimeFormat } from '../hooks/useDateTimeFormat';
import { useCanWrite } from '../hooks/useCanWrite';
import { apiErrorMessage } from '../utils/apiError';
import { docsUrl } from '../version';

/**
 * SNMP gateways (Devices → Gateways): routers and firewalls of any brand
 * set up as client IP sources, with what their standard SNMP says about
 * them: system information, interfaces and traffic, CPU and memory.
 */

const RANGES = ['2h', '24h', '7d'] as const;
const PSEUDO = /^(ifb|lo$|dummy|imq|teql|gre0|gretap0|erspan0|sit0|ip6tnl0|ip6gre0|tunl0|ip_vti0|ip6_vti0|bond0$)/i;

function uptime(sec: number | null): string {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86_400); const h = Math.floor((sec % 86_400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function Bar({ label, pct }: { label: string; pct: number | null }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-ink-3"><span>{label}</span><span>{pct == null ? '—' : `${pct}%`}</span></div>
      <div className="h-1.5 rounded-full bg-[var(--surface-3)] mt-1 overflow-hidden">
        {pct != null && <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct >= 90 ? 'var(--bad)' : pct >= 75 ? 'var(--warn)' : 'var(--ok)' }} />}
      </div>
    </div>
  );
}

/** An error from a blob request arrives as a Blob too. */
async function blobError(err: unknown): Promise<string> {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) {
    try { const j = JSON.parse(await data.text()) as { error?: string }; if (j.error) return j.error; } catch { /* not JSON */ }
  }
  return apiErrorMessage(err, 'The walk failed.');
}

/**
 * Save SNMP walk: everything the gateway publishes, masked, as a file to
 * attach to a GitHub issue so its make and model can get deeper support.
 */
function SaveWalk({ id }: { id: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try {
      const r = await gatewaysApi.walk(id);
      const name = /filename="([^"]+)"/.exec(String(r.headers['content-disposition'] ?? ''))?.[1] ?? 'snmp-walk.txt';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(r.data);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      setError(await blobError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-right">
      <button type="button" className="btn-secondary text-xs flex items-center gap-1.5 ml-auto" onClick={() => void save()} disabled={busy}
        title="Everything this gateway publishes over SNMP, with addresses and names masked, to attach to a GitHub issue asking for deeper support for its make and model.">
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}{busy ? 'Reading the gateway…' : 'Save SNMP walk'}
      </button>
      {error && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{error}</p>}
    </div>
  );
}

function Gateway({ g }: { g: GatewayView }) {
  const { formatTime, formatDateTime } = useDateTimeFormat();
  const canWrite = useCanWrite();
  const s = g.status;
  const idn = s?.identity;
  const maker = [idn?.vendor, idn?.product ?? idn?.model].filter(Boolean).join(' ');
  const hardware = [idn?.product && idn.model ? `Model ${idn.model}` : null, idn?.serial ? `Serial ${idn.serial}` : null, idn?.firmware ? `Software ${idn.firmware}` : null].filter(Boolean);
  const temps = [...(s?.temperatures ?? [])].sort((a, b) => b.celsius - a.celsius).slice(0, 3);
  // The busiest real port by default: not a shaping (ifb), loopback, dummy or tunnel pseudo-interface.
  const busiest = s?.interfaces.filter((i) => i.up && !i.disabled && !PSEUDO.test(i.name)).sort((a, b) => ((b.rxBps ?? 0) + (b.txBps ?? 0)) - ((a.rxBps ?? 0) + (a.txBps ?? 0)))[0];
  const [iface, setIface] = useState<string | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h');
  const chosen = iface ?? busiest?.name ?? '';
  const history = useQuery({
    queryKey: ['gateways', g.id, 'history', range, chosen],
    queryFn: () => gatewaysApi.history(g.id, range, chosen).then((r) => r.data),
    enabled: !!s,
    refetchInterval: 300_000,
  });
  const tick = (t: string) => (range === '7d' ? formatDateTime(t, { year: undefined, hour: undefined, minute: undefined }) : formatTime(t));

  return (
    <div className="card p-4 space-y-4">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <h2 className="font-semibold text-ink flex items-center gap-2 flex-wrap">
            <Router className="w-4 h-4" />{s?.system.name || g.name || g.address}
            {maker && <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-[var(--surface-2)] text-ink-2">{maker}</span>}
          </h2>
          <p className="text-sm text-ink-3">{s?.system.description ?? 'No status read yet.'}</p>
          {hardware.length > 0 && <p className="text-xs text-ink-3">{hardware.join(' · ')}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3 mt-1">
            <span className="font-mono">{g.address}</span>
            {g.sites.length > 0 && <span>{g.sites.length === 1 ? 'Site' : 'Sites'} {g.sites.map((x) => x.name ?? `#${x.id}`).join(', ')}</span>}
            {s?.system.location && <span>{s.system.location}</span>}
            {s?.system.contact && <span>{s.system.contact}</span>}
            <span>Up {uptime(s?.system.uptimeSec ?? null)}</span>
            {g.read_at && <span>Read {formatDateTime(g.read_at)}</span>}
          </div>
          {g.last_error && <p className="text-xs text-red-600 dark:text-red-400 mt-1 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />{g.last_error}</p>}
        </div>
        {s && (s.cpuPct != null || s.memPct != null) && (
          <div className="w-56 space-y-2">
            <Bar label="CPU" pct={s.cpuPct} />
            <Bar label={`Memory${s.memTotalKb ? ` of ${Math.round(s.memTotalKb / 1_048_576)} GB` : ''}`} pct={s.memPct} />
            {s.load && <div className="text-xs text-ink-3 flex items-center gap-1"><Cpu className="w-3.5 h-3.5" />Load {s.load.map((l) => l.toFixed(2)).join(' · ')}</div>}
            {temps.length > 0 && (
              <div className="text-xs text-ink-3 flex items-start gap-1" title={(s.temperatures ?? []).map((t) => `${t.name}: ${t.celsius} °C`).join('\n')}>
                <Thermometer className="w-3.5 h-3.5 shrink-0" />{temps.map((t) => `${t.name.replace(/^temp-/i, '')} ${Math.round(t.celsius)}\u00a0°C`).join(' · ')}
              </div>
            )}
            {(s.fans?.length ?? 0) > 0 && (
              <div className="text-xs text-ink-3 flex items-center gap-1" title={s.fans!.map((f) => `${f.name}: ${f.rpm} rpm`).join('\n')}>
                <Fan className="w-3.5 h-3.5" />{s.fans!.length === 1 ? 'Fan' : 'Fans'} {s.fans!.map((f) => f.rpm.toLocaleString()).join(' · ')} rpm
              </div>
            )}
          </div>
        )}
        {s && canWrite && <SaveWalk id={g.id} />}
      </div>

      {s && (
        <>
          <div className="flex items-center gap-2 flex-wrap">
            <select className="input w-auto text-sm" value={chosen} onChange={(e) => setIface(e.target.value)} aria-label="Interface">
              {s.interfaces.map((i) => <option key={i.index} value={i.name}>{i.name}{i.alias && i.alias !== i.name ? ` (${i.alias})` : ''}</option>)}
            </select>
            <div className="inline-flex bg-[var(--surface-2)] p-1 rounded-lg" role="radiogroup" aria-label="Range">
              {RANGES.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}
                  className={`px-2.5 py-0.5 text-xs rounded-md ${range === r ? 'bg-[var(--surface)] shadow-sm text-ink font-medium' : 'text-ink-3'}`}>{r}</button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <h3 className="text-xs font-semibold text-ink-3 mb-1">Traffic on {chosen}</h3>
              <div className="h-48">
                {history.data?.traffic.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history.data.traffic}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                      <XAxis dataKey="time" tickFormatter={tick} tick={{ fontSize: 11 }} minTickGap={40} />
                      <YAxis tickFormatter={(v: number) => formatBitRate(v)} tick={{ fontSize: 11 }} width={84} />
                      <Tooltip labelFormatter={(t) => formatDateTime(String(t))} formatter={(v) => formatBitRate(Number(v))} />
                      <Legend />
                      <Line dataKey="rx" name="In" stroke="var(--info)" dot={false} isAnimationActive={false} />
                      <Line dataKey="tx" name="Out" stroke="var(--violet)" dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : <p className="text-sm text-ink-3 pt-8 text-center">{history.isLoading ? 'Loading…' : 'Graphs fill in as the gateway is read, every five minutes.'}</p>}
              </div>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-ink-3 mb-1">CPU and memory</h3>
              <div className="h-48">
                {history.data?.health.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history.data.health}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                      <XAxis dataKey="time" tickFormatter={tick} tick={{ fontSize: 11 }} minTickGap={40} />
                      <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} width={45} />
                      <Tooltip labelFormatter={(t) => formatDateTime(String(t))} formatter={(v) => `${Math.round(Number(v))}%`} />
                      <Legend />
                      <Line dataKey="cpu" name="CPU" stroke="var(--info)" dot={false} isAnimationActive={false} />
                      <Line dataKey="mem" name="Memory" stroke="var(--violet)" dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : <p className="text-sm text-ink-3 pt-8 text-center">{history.isLoading ? 'Loading…' : 'No CPU or memory figures yet.'}</p>}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-[var(--line)] bg-[var(--surface-2)]">
                  <th className="table-header px-3 py-2">Interface</th>
                  <th className="table-header px-3 py-2">Status</th>
                  <th className="table-header px-3 py-2">Speed</th>
                  <th className="table-header px-3 py-2 text-right">In</th>
                  <th className="table-header px-3 py-2 text-right">Out</th>
                  <th className="table-header px-3 py-2 text-right">Errors</th>
                </tr>
              </thead>
              <tbody>
                {s.interfaces.map((i) => (
                  <tr key={i.index} className={`border-b border-[var(--line)] last:border-0 cursor-pointer hover:bg-[var(--surface-2)] ${i.name === chosen ? 'bg-[var(--surface-2)]' : ''}`}
                    onClick={() => setIface(i.name)}>
                    <td className="px-3 py-1.5 font-mono">{i.name}{i.alias && i.alias !== i.name && <span className="font-sans text-ink-3 ml-2">{i.alias}</span>}</td>
                    <td className="px-3 py-1.5">
                      <span className={`inline-flex items-center gap-1.5 text-xs ${i.disabled ? 'text-ink-3' : i.up ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'currentColor' }} />{i.disabled ? 'Off' : i.up ? 'Up' : 'Down'}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-xs text-ink-3">{i.speedMbps ? (i.speedMbps >= 1000 ? `${i.speedMbps / 1000} Gb/s` : `${i.speedMbps} Mb/s`) : '—'}</td>
                    <td className="px-3 py-1.5 text-right font-mono text-xs">{i.rxBps != null ? formatBitRate(i.rxBps) : '—'}</td>
                    <td className="px-3 py-1.5 text-right font-mono text-xs">{i.txBps != null ? formatBitRate(i.txBps) : '—'}</td>
                    <td className="px-3 py-1.5 text-right text-xs text-ink-3">{(i.inErrors ?? 0) + (i.outErrors ?? 0) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export default function GatewaysPage() {
  const { data = [], isLoading, error } = useQuery({
    queryKey: ['gateways'],
    queryFn: () => gatewaysApi.list().then((r) => r.data),
    refetchInterval: 60_000,
  });
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Router className="w-6 h-6" />Gateways</h1>
        <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Routers and firewalls MikroTik Manager reads over SNMP, any brand: what they say about themselves, their interfaces
          and traffic, and CPU and memory. Read every five minutes. Add one as a client IP source on its site
          (<Link to="/sites" className="underline">Sites</Link> → edit → Client IP sources).
        </p>
        <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Want more from your make and model, like sessions, VPN tunnels or HA state? Save an SNMP walk and attach it to a
          GitHub issue (<a href={docsUrl('gateways/#deeper-support-for-your-make-and-model')} target="_blank" rel="noreferrer" className="underline">how</a>).
        </p>
      </div>
      {isLoading && <p className="text-sm text-ink-3"><Loader2 className="w-4 h-4 animate-spin inline mr-1" />Loading…</p>}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(error)}</p>}
      {!isLoading && !data.length && <div className="card p-6 text-sm text-ink-3">No SNMP gateways here yet.</div>}
      {data.map((g) => <Gateway key={g.id} g={g} />)}
    </div>
  );
}
