import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck, Radio, ChevronDown, ChevronRight } from 'lucide-react';
import clsx from 'clsx';
import { wirelessApi } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import type { RogueAp } from '../../types';
import { formatDistanceToNow } from 'date-fns';

function signalCls(dbm: number): string {
  if (dbm >= -55) return 'text-green-600 dark:text-green-400';
  if (dbm >= -70) return 'text-yellow-600 dark:text-yellow-400';
  return 'text-gray-400 dark:text-slate-500';
}

/** Rows grouped by site and SSID: one AP often broadcasts an SSID from several BSSIDs. */
function bySsid(aps: RogueAp[]): { key: string; siteId: number | null; ssid: string; aps: RogueAp[] }[] {
  const groups = new Map<string, { key: string; siteId: number | null; ssid: string; aps: RogueAp[] }>();
  for (const ap of aps) {
    const key = `${ap.siteId ?? ''}|${ap.ssid}`;
    const g = groups.get(key) ?? { key, siteId: ap.siteId ?? null, ssid: ap.ssid, aps: [] };
    g.aps.push(ap);
    groups.set(key, g);
  }
  return [...groups.values()];
}

function ApLine({ ap }: { ap: RogueAp }) {
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="font-mono text-gray-500 dark:text-slate-400 min-w-0 truncate">
        {ap.bssid}{ap.vendor ? ` (${ap.vendor})` : ''} · {ap.band} · seen by {ap.seenBy}
      </span>
      <span className={clsx('ml-auto font-mono flex-shrink-0', signalCls(ap.signal))}>{ap.signal} dBm</span>
    </div>
  );
}

export default function RogueApsCard() {
  const qc = useQueryClient();
  const [showNeighbors, setShowNeighbors] = useState(false);
  const [showTrusted, setShowTrusted] = useState(false);
  // The SSID group whose Trust is waiting for a second click.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['rogue-aps'],
    queryFn: () => wirelessApi.getRogueAps().then(r => r.data),
    refetchInterval: 5 * 60_000,
  });
  const done = () => { setConfirming(null); setError(null); qc.invalidateQueries({ queryKey: ['rogue-aps'] }); };
  const fail = (err: unknown) => setError(apiErrorMessage(err, "Couldn't save that"));
  const trustMut = useMutation({
    mutationFn: (g: { siteId: number; ssid: string }) => wirelessApi.trustRogueSsid(g.siteId, g.ssid),
    onSuccess: done, onError: fail,
  });
  const untrustMut = useMutation({
    mutationFn: (g: { siteId: number; ssid: string }) => wirelessApi.untrustRogueSsid(g.siteId, g.ssid),
    onSuccess: done, onError: fail,
  });

  const rogues = data?.rogues ?? [];
  const neighbors = data?.neighbors ?? [];
  const trusted = data?.trusted ?? [];
  const trustedSsids = data?.trustedSsids ?? [];
  const canTrust = new Set(data?.canTrust ?? []);
  const hasScans = (data?.scannedDevices ?? 0) > 0;
  // A copy of our own BSSID is never trusted away: only foreign APs on our SSIDs group.
  const spoofs = rogues.filter(r => r.reason === 'bssid');
  const foreignGroups = bySsid(rogues.filter(r => r.reason !== 'bssid'));
  const trustedGroups = trustedSsids.map(t => ({
    ...t, aps: trusted.filter(ap => ap.siteId === t.site_id && ap.ssid === t.ssid),
  }));

  return (
    <div className="card overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200 dark:border-slate-700 flex items-center gap-2">
        <ShieldAlert className={clsx('w-4 h-4', rogues.length > 0 ? 'text-red-500' : 'text-emerald-500')} />
        <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">Rogue &amp; Neighbor APs</h2>
        <span className="ml-auto text-[11px] text-gray-400 dark:text-slate-500">
          {data?.lastScanAt
            ? `last scan ${formatDistanceToNow(new Date(data.lastScanAt))} ago · ${data.scannedDevices} AP${data.scannedDevices !== 1 ? 's' : ''}`
            : 'no scans yet'}
        </span>
      </div>

      {!hasScans ? (
        <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">
          No AP scan data yet. Run a <strong>Nearby Access Points</strong> scan from a device&apos;s Radios tab
          (or enable scheduled scans in Wireless Settings) to detect evil twins and map neighboring networks.
        </div>
      ) : (
        <div>
          {error && (
            <div className="px-5 py-2 text-xs text-red-600 dark:text-red-400 border-b border-gray-100 dark:border-slate-700/60">{error}</div>
          )}
          {/* Rogues */}
          {rogues.length === 0 ? (
            <div className="px-5 py-3 flex items-center gap-2 text-sm text-emerald-600 dark:text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              No rogue APs — nothing is spoofing your SSIDs.
            </div>
          ) : (
            <div className="divide-y divide-red-100 dark:divide-red-900/30">
              {spoofs.map(r => (
                <div key={r.bssid} className="px-5 py-3 bg-red-50/60 dark:bg-red-900/10 flex items-start gap-3">
                  <ShieldAlert className="w-4 h-4 text-red-500 mt-0.5 flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-red-700 dark:text-red-400">
                      A copy of your own AP&apos;s address on another channel, broadcasting &quot;{r.ssid}&quot;
                    </div>
                    <div className="mt-0.5"><ApLine ap={r} /></div>
                  </div>
                </div>
              ))}
              {foreignGroups.map(g => {
                const may = g.siteId != null && canTrust.has(g.siteId);
                const asking = confirming === g.key;
                return (
                  <div key={g.key} className="px-5 py-3 bg-red-50/60 dark:bg-red-900/10 flex items-start gap-3">
                    <ShieldAlert className="w-4 h-4 text-red-500 mt-0.5 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="text-sm font-medium text-red-700 dark:text-red-400">
                          {g.aps.length === 1 ? 'A foreign AP is' : `${g.aps.length} foreign APs are`} broadcasting &quot;{g.ssid}&quot;: possible evil twin
                        </div>
                        {may && !asking && (
                          <button type="button" className="ml-auto btn-secondary text-xs px-2 py-1"
                            onClick={() => { setConfirming(g.key); setError(null); }}>
                            Trust SSID
                          </button>
                        )}
                      </div>
                      {asking && g.siteId != null && (
                        <div className="mt-2 rounded border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 p-2.5 text-xs text-gray-600 dark:text-slate-300">
                          Are these your own APs (another make next to your MikroTiks)? Trusting &quot;{g.ssid}&quot;
                          lists every non-MikroTik AP on it in this site as trusted, so a real evil twin on it
                          won&apos;t be flagged either. A copy of a MikroTik AP&apos;s own address still will be.
                          <div className="mt-2 flex gap-2">
                            <button type="button" className="btn-primary text-xs px-2 py-1" disabled={trustMut.isPending}
                              onClick={() => trustMut.mutate({ siteId: g.siteId!, ssid: g.ssid })}>
                              {trustMut.isPending ? 'Trusting…' : `Trust "${g.ssid}"`}
                            </button>
                            <button type="button" className="btn-secondary text-xs px-2 py-1" onClick={() => setConfirming(null)}>Cancel</button>
                          </div>
                        </div>
                      )}
                      <div className="mt-1.5 space-y-0.5">
                        {g.aps.map(ap => <ApLine key={ap.bssid} ap={ap} />)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Trusted (collapsed) */}
          {trustedGroups.length > 0 && (
            <>
              <button onClick={() => setShowTrusted(v => !v)}
                className="w-full px-5 py-2.5 flex items-center gap-2 text-xs text-gray-500 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-700/40 transition-colors border-t border-gray-100 dark:border-slate-700/60">
                {showTrusted ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                <ShieldCheck className="w-3.5 h-3.5" />
                {trustedGroups.length} trusted SSID{trustedGroups.length !== 1 ? 's' : ''} · {trusted.length} AP{trusted.length !== 1 ? 's' : ''}
              </button>
              {showTrusted && (
                <div className="divide-y divide-gray-100 dark:divide-slate-700/50 border-t border-gray-100 dark:border-slate-700/60">
                  {trustedGroups.map(t => (
                    <div key={`${t.site_id}|${t.ssid}`} className="px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                        <span className="text-sm text-gray-800 dark:text-slate-200">&quot;{t.ssid}&quot;</span>
                        <span className="text-[11px] text-gray-400 dark:text-slate-500">
                          trusted{t.trusted_by ? ` by ${t.trusted_by}` : ''} {formatDistanceToNow(new Date(t.trusted_at))} ago
                        </span>
                        {canTrust.has(t.site_id) && (
                          <button type="button" className="ml-auto btn-secondary text-xs px-2 py-1" disabled={untrustMut.isPending}
                            onClick={() => untrustMut.mutate({ siteId: t.site_id, ssid: t.ssid })}>
                            Untrust
                          </button>
                        )}
                      </div>
                      <div className="mt-1.5 pl-6 space-y-0.5">
                        {t.aps.length ? t.aps.map(ap => <ApLine key={ap.bssid} ap={ap} />)
                          : <div className="text-xs text-gray-400 dark:text-slate-500">Not heard in the latest scans.</div>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Neighbors (collapsed) */}
          <button onClick={() => setShowNeighbors(v => !v)}
            className="w-full px-5 py-2.5 flex items-center gap-2 text-xs text-gray-500 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-700/40 transition-colors border-t border-gray-100 dark:border-slate-700/60">
            {showNeighbors ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Radio className="w-3.5 h-3.5" />
            {neighbors.length} neighboring network{neighbors.length !== 1 ? 's' : ''} detected
          </button>
          {showNeighbors && neighbors.length > 0 && (
            <div className="overflow-x-auto border-t border-gray-100 dark:border-slate-700/60">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 dark:bg-slate-800/40">
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">SSID</th>
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">BSSID / Vendor</th>
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">Band</th>
                    <th className="px-4 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">Security</th>
                    <th className="px-4 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">Signal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-700/50">
                  {neighbors.slice(0, 25).map((n, i) => (
                    <tr key={n.bssid} className={clsx(i % 2 === 0 ? 'bg-white dark:bg-slate-900/20' : 'bg-gray-50 dark:bg-slate-800/40')}>
                      <td className="px-4 py-2 text-gray-800 dark:text-slate-200">{n.ssid}</td>
                      <td className="px-4 py-2 font-mono text-xs text-gray-500 dark:text-slate-400">{n.bssid}{n.vendor ? ` (${n.vendor})` : ''}</td>
                      <td className="px-4 py-2 text-xs text-gray-500 dark:text-slate-400">{n.band}</td>
                      <td className="px-4 py-2 text-xs text-gray-500 dark:text-slate-400">{n.security || '—'}</td>
                      <td className={clsx('px-4 py-2 text-right font-mono text-xs', signalCls(n.signal))}>{n.signal} dBm</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
