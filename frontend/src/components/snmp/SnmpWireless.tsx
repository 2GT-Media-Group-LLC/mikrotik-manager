import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Wifi } from 'lucide-react';
import { Link } from 'react-router-dom';
import { uptime } from './SnmpDeviceGroup';
import type { SnmpWirelessView, WifiBand } from '../../services/api';

const BANDS: WifiBand[] = ['2.4 GHz', '5 GHz', '6 GHz'];

/**
 * How busy a radio's channel is: its own traffic, other networks', and the
 * rest (noise, other devices) as one bar.
 */
function ChannelUse({ busy, own, other }: { busy: number | null; own: number | null; other: number | null }) {
  if (busy == null) return <span className="text-ink-3">—</span>;
  const o = Math.min(own ?? 0, busy);
  const n = Math.min(other ?? 0, busy - o);
  const rest = Math.max(0, busy - o - n);
  const title = `Busy ${busy}% of the time: ${o}% this radio's own traffic, ${n}% other networks on the channel, ${rest}% other interference`;
  return (
    <div className="flex items-center gap-2" title={title}>
      <div className="h-1.5 w-28 rounded-full bg-[var(--surface-3)] overflow-hidden flex" aria-hidden>
        <div style={{ width: `${o}%`, background: 'var(--accent)' }} />
        <div style={{ width: `${n}%`, background: 'var(--warn)' }} />
        <div style={{ width: `${rest}%`, background: 'var(--ink-4)' }} />
      </div>
      <span className="font-mono text-xs">{busy}%</span>
    </div>
  );
}

/**
 * An access point's radios and SSIDs, read from its maker's MIB (UniFi and
 * Grandstream so far): clients on each band and SSID, channels, and how busy
 * each channel is where the MIB says. Grandstream lists the clients
 * themselves (#607). Its client count over time comes with the device's history.
 */
export default function SnmpWireless({ w, history, tick, label }: {
  w: SnmpWirelessView;
  history: { time: string; clients?: number | null }[];
  tick: (t: string) => string;
  label: (t: string) => string;
}) {
  const bands = BANDS.filter((b) => w.radios.some((r) => r.band === b));
  const points = history.filter((h) => h.clients != null);
  const head = 'table-header px-3 py-2';
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
        <Wifi className="w-4 h-4" /> Wireless
        <span className="text-xs font-normal text-ink-3">{w.clients} {w.clients === 1 ? 'client' : 'clients'}</span>
      </h3>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left border-b border-[var(--line)] bg-[var(--surface-2)]">
                <th className={head}>Radio</th>
                <th className={head}>Channel</th>
                <th className={`${head} text-right`}>Power</th>
                <th className={`${head} text-right`}>Clients</th>
                <th className={head}>Channel use</th>
              </tr>
            </thead>
            <tbody>
              {w.radios.map((r) => (
                <tr key={r.name} className="border-b border-[var(--line)] last:border-0">
                  <td className="px-3 py-1.5">{r.band ?? 'Radio'} <span className="font-mono text-xs text-ink-3 ml-1">{r.name}</span></td>
                  <td className="px-3 py-1.5 font-mono text-xs">{r.channel ?? '—'}</td>
                  <td className="px-3 py-1.5 text-right font-mono text-xs">{r.txPowerDbm != null ? `${r.txPowerDbm} dBm` : '—'}</td>
                  <td className="px-3 py-1.5 text-right font-mono text-xs">{r.clients}</td>
                  <td className="px-3 py-1.5"><ChannelUse busy={r.busyPct} own={r.ownPct} other={r.otherPct} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left border-b border-[var(--line)] bg-[var(--surface-2)]">
                <th className={head}>SSID</th>
                <th className={`${head} text-right`}>Clients</th>
                {bands.map((b) => <th key={b} className={`${head} text-right`}>{b}</th>)}
              </tr>
            </thead>
            <tbody>
              {w.ssids.map((s) => (
                <tr key={s.ssid} className="border-b border-[var(--line)] last:border-0">
                  <td className="px-3 py-1.5 [overflow-wrap:anywhere]">{s.ssid}</td>
                  <td className="px-3 py-1.5 text-right font-mono text-xs">{s.clients}</td>
                  {bands.map((b) => {
                    const on = s.bands.filter((x) => x.band === b);
                    const down = on.length > 0 && on.every((x) => !x.up);
                    return (
                      <td key={b} className={`px-3 py-1.5 text-right font-mono text-xs ${on.length ? '' : 'text-ink-4'}`} title={down ? 'Down' : undefined}>
                        {on.length ? (down ? 'down' : on.reduce((a, x) => a + x.clients, 0)) : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {w.ssids.length === 0 && <tr><td colSpan={2 + bands.length} className="px-3 py-2 text-xs text-ink-3">No SSIDs.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div>
        <h4 className="text-xs font-semibold text-ink-3 mb-1">Clients</h4>
        <div className="h-36">
          {points.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
                <XAxis dataKey="time" tickFormatter={tick} tick={{ fontSize: 11 }} minTickGap={40} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={45} />
                <Tooltip labelFormatter={(t) => label(String(t))} formatter={(v) => Math.round(Number(v))} />
                <Line dataKey="clients" name="Clients" stroke="var(--info)" dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          ) : <p className="text-sm text-ink-3 pt-6 text-center">The graph fills in as the access point is read, every five minutes.</p>}
        </div>
      </div>
      {w.clientList ? (
        <div>
          <h4 className="text-xs font-semibold text-ink-3 mb-1">Connected Clients</h4>
          <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-[var(--line)] bg-[var(--surface-2)]">
                  <th className={head}>Client</th>
                  <th className={head}>IP</th>
                  <th className={head}>SSID</th>
                  <th className={head}>Band</th>
                  <th className={`${head} text-right`}>Signal</th>
                  <th className={`${head} text-right`}>Rate (tx / rx)</th>
                  <th className={`${head} text-right`}>Connected</th>
                </tr>
              </thead>
              <tbody>
                {w.clientList.map((c) => (
                  <tr key={c.mac} className="border-b border-[var(--line)] last:border-0">
                    <td className="px-3 py-1.5">
                      <Link to={`/clients/${encodeURIComponent(c.mac)}`} className="hover:underline">{c.hostname || <span className="font-mono text-xs">{c.mac}</span>}</Link>
                      {c.hostname && <span className="font-mono text-xs text-ink-3 ml-2">{c.mac}</span>}
                      {c.os && <span className="text-xs text-ink-3 ml-2">{c.os}</span>}
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs">{c.ip ?? '—'}</td>
                    <td className="px-3 py-1.5 [overflow-wrap:anywhere]">{c.ssid || '—'}</td>
                    <td className="px-3 py-1.5 text-xs">{c.band ?? '—'}</td>
                    <td className="px-3 py-1.5 text-right font-mono text-xs">{c.signalDbm != null ? `${c.signalDbm} dBm` : '—'}</td>
                    <td className="px-3 py-1.5 text-right font-mono text-xs">{c.txRateMbps ?? '—'} / {c.rxRateMbps ?? '—'} Mbit/s</td>
                    <td className="px-3 py-1.5 text-right font-mono text-xs">{uptime(c.connectedSec)}</td>
                  </tr>
                ))}
                {w.clientList.length === 0 && <tr><td colSpan={7} className="px-3 py-2 text-xs text-ink-3">No clients connected.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="text-xs text-ink-3">
          Over SNMP the access point gives how many clients are on each SSID and band, not which ones.
        </p>
      )}
    </div>
  );
}
