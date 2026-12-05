import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Radio, Signal, Activity, ShieldCheck, AlertTriangle, Info } from 'lucide-react';
import clsx from 'clsx';
import { wirelessApi, networkServicesApi } from '../../services/api';
import type { RfChannelRow, RfSignalRow, RfTxQualityRow } from '../../types';
import {
  BAND_LABEL, RfBand,
  RSSI_ZONES, rssiColor, RETRY_BUCKETS, retryBucketIndex, retryColor,
} from '../../utils/wifiChannels';
import { bandOfFreq, coveredChannels, isDfs, planChannels, type PlanBand } from '../../utils/channelPlan';
import { textOn } from '../../theme/palette';

const ALL_BANDS: RfBand[] = ['2.4', '5', '6'];

// ─── Channel Usage ────────────────────────────────────────────────────────────
//
// Each AP's channels in a table (as Meraki shows them) and the site's channel
// plan as a grid of channels by width (as UniFi does). Overlap is computed
// server-side (backend/src/utils/rfSpectrum.ts) and told in plain words, not
// in red: neighbouring APs at wide channels can't help overlapping, so it isn't
// a fault (Rich, 2026-12-05).

const PLAN_BANDS: PlanBand[] = ['2.4', '5', '6'];
const PLAN_LABEL: Record<PlanBand, string> = { '2.4': '2.4 GHz', '5': '5 GHz', '6': '6 GHz' };
const radioKey = (r: RfChannelRow) => `${r.device_id}:${r.name}`;
const shortName = (name: string) => name.replace(/^[A-Za-z0-9]+-NW-/, '');

/** A cell's fill by how many radios use it: one shade of blue, darker as they stack. */
function cellFill(count: number): string | undefined {
  if (count === 0) return undefined;
  return count === 1 ? 'rgba(59,130,246,0.55)' : count === 2 ? 'rgba(37,99,235,0.8)' : 'rgba(29,78,216,1)';
}

const DFS_HATCH = 'repeating-linear-gradient(135deg, transparent 0 3px, rgba(100,116,139,0.28) 3px 4px)';

/** The narrowest a band's grid gets before it wraps (or, alone, scrolls): the width label and 20 px a channel. */
const planGridMinWidth = (channels: number) => channels * 20 + 56;
/** And the widest, alone on its row, before its cells turn into long bars. */
const planGridMaxWidth = (channels: number) => channels * 48 + 56;

function PlanGrid({ band, radios, focus }: { band: PlanBand; radios: RfChannelRow[]; focus: string | null }) {
  const channels = planChannels(band, radios.map((r) => ({ low: r.low_mhz, high: r.high_mhz })));
  const widths = [...new Set([20, ...radios.map((r) => r.width_mhz)])].sort((a, b) => a - b);
  const cover = new Map(radios.map((r) => [radioKey(r), new Set(coveredChannels(band, channels, r.low_mhz, r.high_mhz))]));
  return (
    <div>
      <div className="text-xs font-medium text-gray-500 dark:text-slate-400 mb-1">
        {PLAN_LABEL[band]} <span className="font-normal text-gray-400">· {radios.length} radio{radios.length !== 1 ? 's' : ''}</span>
      </div>
      <div className="overflow-x-auto">
        {/* Cells stretch to the card; below a usable size the grid scrolls instead. */}
        <table className="w-full table-fixed border-separate" style={{ borderSpacing: 3, minWidth: planGridMinWidth(channels.length) }}>
          <colgroup><col style={{ width: 52 }} />{channels.map((c) => <col key={c} />)}</colgroup>
          <thead>
            <tr>
              <th className="pr-1 text-left text-[10px] font-normal text-gray-400">Channel</th>
              {channels.map((c) => <th key={c} className="text-[10px] font-normal text-gray-400 dark:text-slate-500">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {widths.map((w) => {
              const here = radios.filter((r) => r.width_mhz === w);
              return (
                <tr key={w}>
                  <td className="pr-1 text-[10px] text-gray-400 dark:text-slate-500 whitespace-nowrap">{w} MHz</td>
                  {channels.map((c) => {
                    const on = here.filter((r) => cover.get(radioKey(r))!.has(c));
                    const focused = focus != null && on.some((r) => radioKey(r) === focus || String(r.device_id) === focus);
                    return (
                      <td key={c}
                        title={on.length ? on.map((r) => `${r.device_name} ${r.name}: ch ${r.channel ?? '?'}, ${r.width_mhz} MHz`).join('\n') : `ch ${c}${isDfs(band, c) ? ' (DFS)' : ''}`}
                        className={clsx('h-6 rounded border border-gray-200 dark:border-slate-700 text-center text-[10px] font-semibold text-white',
                          focused && 'ring-2 ring-offset-1 ring-blue-400 dark:ring-offset-slate-800')}
                        style={{ background: cellFill(on.length) ?? (isDfs(band, c) ? DFS_HATCH : undefined) }}>
                        {on.length > 1 ? on.length : ''}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RadioCell({ radios }: { radios: RfChannelRow[] }) {
  if (radios.length === 0) return <span className="text-gray-300 dark:text-slate-600">—</span>;
  return (
    <div className="space-y-1">
      {radios.map((r) => (
        <div key={radioKey(r)}>
          <span className="font-medium text-gray-800 dark:text-slate-200">{r.channel ?? '?'}</span>
          <span className="text-gray-500 dark:text-slate-400"> ({r.width_mhz} MHz)</span>
          <span className="text-gray-400 dark:text-slate-500"> · {r.registered_clients ?? 0} client{r.registered_clients === 1 ? '' : 's'}</span>
          {r.clashes.length > 0 && (
            <div className="text-[11px] text-gray-500 dark:text-slate-400">
              {r.clashes.map((c) => `${c.kind === 'partial' ? 'overlaps' : 'shares with'} ${shortName(c.device_name ?? "another AP")} ch ${c.channel}`).join(', ')}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function ChannelMap({ deviceId }: { deviceId?: number }) {
  const { data } = useQuery({
    queryKey: ['rf-channels', deviceId],
    queryFn: () => wirelessApi.getChannelUsage(deviceId).then(r => r.data),
    refetchInterval: 60_000,
  });

  const locations = data?.locations ?? [];
  const [location, setLocation] = useState<string>('all');
  const [focus, setFocus] = useState<string | null>(null);

  const radios = (data?.radios ?? []).filter(
    r => location === 'all' || r.location_key === location
  );
  const byBand = (b: PlanBand) => radios.filter((r) => bandOfFreq(r.frequency || r.low_mhz) === b);
  const bands = PLAN_BANDS.filter((b) => b !== '6' || byBand('6').length > 0);
  const aps = [...new Map(radios.map((r) => [r.device_id, r.device_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const wide24 = byBand('2.4').filter((r) => r.width_mhz > 20 && r.clashes.length > 0).length;

  return (
    <div className="card p-4">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <div className="flex items-center gap-2">
          <Radio className="w-4 h-4 text-blue-500" />
          <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">Channel Usage</h2>
        </div>
        {/* Channel planning is per physical location — two APs on channel 6 in
            different buildings are not a conflict (issue #97). */}
        {locations.length > 1 && (
          <select value={location} onChange={(e) => setLocation(e.target.value)}
                  className="input text-xs py-1 max-w-[220px]">
            <option value="all">All locations</option>
            {locations.map(l => (
              <option key={l.key} value={l.key}>{l.name} ({l.radios})</option>
            ))}
          </select>
        )}
      </div>

      {radios.length === 0 ? (
        <div className="py-6 text-center text-xs text-gray-400">No active radios reporting a channel.</div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-gray-500 dark:text-slate-400 border-b border-gray-100 dark:border-slate-700">
                  <th className="py-1.5 pr-3 font-medium">Access point</th>
                  {bands.map((b) => <th key={b} className="py-1.5 pr-3 font-medium">{PLAN_LABEL[b]}</th>)}
                </tr>
              </thead>
              <tbody>
                {aps.map(([id, name]) => (
                  <tr key={id} className="border-b border-gray-50 dark:border-slate-700/40 last:border-0 align-top"
                      onMouseEnter={() => setFocus(String(id))} onMouseLeave={() => setFocus(null)}>
                    <td className="py-1.5 pr-3 font-medium text-gray-800 dark:text-slate-200 whitespace-nowrap">{name}</td>
                    {bands.map((b) => <td key={b} className="py-1.5 pr-3"><RadioCell radios={byBand(b).filter((r) => r.device_id === id)} /></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Side by side while both fit, each band growing by its channel count so
              a cell is the same size in both; narrower, the 5 GHz grid wraps below. */}
          <div className="flex flex-wrap gap-x-6 gap-y-4">
            {bands.map((b) => {
              const n = planChannels(b, byBand(b).map((r) => ({ low: r.low_mhz, high: r.high_mhz }))).length;
              return (
                <div key={b} className="min-w-0" style={{ flex: `${n} 0 ${planGridMinWidth(n)}px`, maxWidth: `min(100%, ${planGridMaxWidth(n)}px)` }}>
                  <PlanGrid band={b} radios={byBand(b)} focus={focus} />
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-4 flex-wrap text-[11px] text-gray-500 dark:text-slate-400">
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm" style={{ background: cellFill(1) }} />One radio</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm" style={{ background: cellFill(2) }} />More (the number says how many)</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm border border-gray-200 dark:border-slate-700" style={{ background: DFS_HATCH }} />DFS (radar) channel</span>
          </div>
          {wide24 > 0 && (
            <p className="text-[11px] text-gray-500 dark:text-slate-400 flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0 mt-px text-blue-500" />
              On 2.4 GHz a 40 MHz channel takes most of the band, so neighbouring APs at 40 MHz always overlap. At 20 MHz,
              channels 1, 6 and 11 don&rsquo;t.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── RSSI Density ──────────────────────────────────────────────────────────────

const RSSI_MIN = -90;
const RSSI_MAX = -30;
const RSSI_TICKS = [-90, -80, -70, -60, -50, -40, -30];

export function RssiDensity({ deviceId }: { deviceId?: number }) {
  const navigate = useNavigate();
  const { data: signals = [] } = useQuery({
    queryKey: ['rf-signals', deviceId],
    queryFn: () => wirelessApi.getClientSignals(deviceId).then(r => r.data),
    refetchInterval: 30_000,
  });

  const clamped = (dbm: number) => Math.max(RSSI_MIN, Math.min(RSSI_MAX, dbm));
  const pos = (dbm: number) => ((clamped(dbm) - RSSI_MIN) / (RSSI_MAX - RSSI_MIN)) * 100;

  // Bin clients into 2 dB bins so co-located clients form a sized bubble.
  const bins = new Map<number, RfSignalRow[]>();
  for (const s of signals) {
    const bin = Math.round(clamped(s.signal_strength) / 2) * 2;
    if (!bins.has(bin)) bins.set(bin, []);
    bins.get(bin)!.push(s);
  }

  const weak = signals.filter(s => s.signal_strength < -75).length;
  const weakRatio = signals.length ? weak / signals.length : 0;
  const needsImprovement = signals.length >= 3 && weakRatio > 0.3;

  return (
    <div className="card p-5">
      <div className="flex items-center gap-2 mb-4">
        <Signal className="w-4 h-4 text-emerald-500" />
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">AP Deployment Density</h2>
        <span className="ml-auto text-[11px] text-gray-400 dark:text-slate-500">
          {signals.length} client{signals.length !== 1 ? 's' : ''} by signal (dBm)
        </span>
      </div>

      {signals.length === 0 ? (
        <div className="py-6 text-center text-sm text-gray-400 dark:text-slate-500">
          No connected wireless clients to plot.
        </div>
      ) : (
        <>
          {needsImprovement && (
            <div className="flex items-start gap-2 mb-3 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
              <span>AP deployment density may need improvement — {weak} of {signals.length} clients are connecting below −75 dBm, which suggests coverage gaps.</span>
            </div>
          )}

          {/* Density track */}
          <div className="relative h-16">
            {/* gradient zone background */}
            <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full overflow-hidden flex">
              {RSSI_ZONES.map(z => (
                <div key={z.label} style={{
                  width: `${((Math.min(z.max, RSSI_MAX) - Math.max(z.min, RSSI_MIN)) / (RSSI_MAX - RSSI_MIN)) * 100}%`,
                  backgroundColor: z.color, opacity: 0.25,
                }} />
              ))}
            </div>
            {/* client bubbles */}
            {Array.from(bins.entries()).map(([bin, rows]) => {
              const size = Math.min(34, 12 + (rows.length - 1) * 4);
              // Clicking a bubble opens the Clients page filtered to wireless clients
              // in the signal zone that bubble sits in (#99). The zone rather than the
              // 2 dB bin, because the bin is a drawing detail and the zone is the thing
              // an operator is actually asking about.
              const zone = RSSI_ZONES.find(z => bin >= z.min && bin < z.max) ?? RSSI_ZONES[0];
              return (
                <button key={bin}
                  onClick={() => navigate(`/clients?type=wireless&smin=${zone.min}&smax=${zone.max}`)}
                  title={[
                    ...rows.map(r => `${r.custom_name || r.hostname || r.mac_address} (${r.signal_strength} dBm, ${r.device_name})`),
                    '',
                    `Click to list ${zone.label.toLowerCase()}-signal clients`,
                  ].join('\n')}
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full flex items-center justify-center text-[10px] font-semibold shadow ring-2 ring-white dark:ring-slate-800 hover:ring-blue-400 transition-shadow cursor-pointer"
                  style={{ left: `${pos(bin)}%`, width: size, height: size, backgroundColor: rssiColor(bin), color: textOn(rssiColor(bin)) }}>
                  {rows.length > 1 ? rows.length : ''}
                </button>
              );
            })}
          </div>
          {/* axis */}
          <div className="relative h-4 mt-1">
            {RSSI_TICKS.map(t => (
              <span key={t} className="absolute -translate-x-1/2 text-[10px] text-gray-400 dark:text-slate-500"
                style={{ left: `${pos(t)}%` }}>{t}</span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── TX Retries histogram ───────────────────────────────────────────────────────

const TX_BAND_KEY = 'rf:tx-retries-band';

export function TxRetries({ deviceId }: { deviceId?: number }) {
  // The band you picked last, in this browser (#410), like the charts' ranges.
  const [band, setBandState] = useState<RfBand>(() => {
    try {
      const stored = localStorage.getItem(TX_BAND_KEY);
      if (stored && (ALL_BANDS as string[]).includes(stored)) return stored as RfBand;
    } catch { /* private mode */ }
    return '5';
  });
  const setBand = (b: RfBand) => {
    setBandState(b);
    try { localStorage.setItem(TX_BAND_KEY, b); } catch { /* private mode */ }
  };
  const { data: radios = [] } = useQuery({
    queryKey: ['rf-tx-quality', deviceId],
    queryFn: () => wirelessApi.getTxQuality(deviceId, '6h').then(r => r.data),
    refetchInterval: 60_000,
  });

  const inBand = radios.filter((r: RfTxQualityRow) => r.band === band);
  const counts = RETRY_BUCKETS.map(() => 0);
  for (const r of inBand) counts[retryBucketIndex(r.tx_retry_pct)]++;
  // UniFi orders worst → best (35%+ … 0%)
  const ordered = RETRY_BUCKETS.map((b, i) => ({ ...b, count: counts[i] })).reverse();

  return (
    <div className="card p-5">
      <div className="flex items-center gap-2 mb-4">
        <Activity className="w-4 h-4 text-violet-500" />
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">AP Radio TX Retries</h2>
        <div className="ml-auto flex gap-1">
          {ALL_BANDS.map(b => (
            <button key={b} onClick={() => setBand(b)}
              className={clsx('px-2 py-0.5 rounded-md text-xs font-medium transition-colors',
                band === b ? 'bg-blue-600 text-white' : 'text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700')}>
              {BAND_LABEL[b]}
            </button>
          ))}
        </div>
      </div>

      {radios.length === 0 ? (
        <div className="py-6 text-center text-sm text-gray-400 dark:text-slate-500">
          No TX-retry data. It comes from per-client CCQ, which only a legacy
          <span className="font-mono"> wireless</span> radio reports, in its own registration table.
          Wi-Fi 6/7 (<span className="font-mono">wifi</span>) radios don&apos;t report it, and neither do legacy
          radios managed by CAPsMAN: their clients show on the controller, which has no CCQ.
        </div>
      ) : (
        <>
          <div className="flex gap-1">
            {ordered.map(b => {
              const bg = retryColor((b.min + Math.min(b.max, 40)) / 2);
              return (
                <div key={b.label} className="flex-1 text-center">
                  {/* Dark or white text, whichever reads on the tile's colour; an empty tile is the surface. */}
                  <div className="h-9 rounded-md flex items-center justify-center text-sm font-bold"
                    style={b.count > 0 ? { backgroundColor: bg, color: textOn(bg) } : { backgroundColor: 'var(--surface-3)' }}>
                    {b.count || ''}
                  </div>
                  <div className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">{b.label}</div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-gray-400 dark:text-slate-500 mt-3">
            Radios bucketed by transmit-retry rate over the last 6h ({inBand.length} on {BAND_LABEL[band]}). Lower is better.
          </p>
        </>
      )}
    </div>
  );
}

// ─── DHCP pool usage (#156) ───────────────────────────────────────────────────
// Replaced the log-derived "WiFi Connectivity Success" funnel, which counted
// ordinary disconnects as failures. A full pool is the quiet failure: clients
// connect and get no address.

export function DhcpPoolUsage() {
  const { data: pools = [], isLoading } = useQuery({
    queryKey: ['dhcp-pool-usage'],
    queryFn: () => networkServicesApi.poolUsage().then((r) => r.data),
    refetchInterval: 300_000,
  });
  return (
    <div className="card p-5">
      <div className="flex items-center gap-2 mb-1">
        <ShieldCheck className="w-4 h-4 text-green-500" />
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">DHCP Pool Usage</h2>
      </div>
      <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
        How full each address pool is. When one runs out, clients connect but get no address. Yellow from 80%, red from 95%;
        read every 5 minutes.
      </p>
      {isLoading ? null : pools.length === 0 ? (
        <p className="py-4 text-center text-sm text-gray-400 dark:text-slate-500">No address pools on the devices in view.</p>
      ) : (
        <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
          {pools.map((p) => {
            const pct = p.size ? Math.min(100, Math.round((p.used / p.size) * 100)) : null;
            const color = p.state === 'full' ? '#ef4444' : p.state === 'warn' ? '#f59e0b' : '#22c55e';
            return (
              <div key={`${p.device_id}-${p.name}`}>
                <div className="flex items-center justify-between gap-3 text-xs mb-1">
                  <span className="truncate">
                    <span className="font-medium text-gray-800 dark:text-slate-200">{p.name}</span>
                    <span className="text-gray-400 dark:text-slate-500"> · {p.device_name}{p.ranges ? ` · ${p.ranges}` : ''}</span>
                  </span>
                  <span className="mono flex-shrink-0" style={{ color: p.state ? color : undefined }}>
                    {p.used}{p.size ? ` / ${p.size}` : ''}{pct !== null ? ` (${pct}%)` : ''}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${pct ?? 0}%`, background: color }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Combined section ─────────────────────────────────────────────────────────

export default function RfHealth({ deviceId }: { deviceId?: number }) {
  // TX retries come from CCQ, which only the legacy `wireless` driver reports. On
  // an all-RouterOS-7 fleet the panel can never fill, so it is dropped and the
  // density chart takes the full width rather than sitting beside an empty box
  // (issue #96).
  const { data: caps } = useQuery({
    queryKey: ['rf-capabilities'],
    queryFn: () => wirelessApi.getRfCapabilities().then(r => r.data),
    staleTime: 300_000,
  });
  const showRetries = caps?.txRetriesAvailable ?? true;

  return (
    <div className="space-y-6">
      <ChannelMap deviceId={deviceId} />
      {showRetries ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <RssiDensity deviceId={deviceId} />
          <TxRetries deviceId={deviceId} />
        </div>
      ) : (
        <RssiDensity deviceId={deviceId} />
      )}
      <DhcpPoolUsage />
    </div>
  );
}
