// Rogue / neighbor AP classification over stored AP-scan results.
//
// A scanned BSSID falls into one of three buckets:
//  - ours:     the BSSID belongs to a managed radio → ignored
//  - ROGUE:    broadcasts one of OUR SSIDs from a BSSID we don't own — an evil
//              twin / SSID spoof, the classic WiFi attack Mist/UniFi alert on
//  - neighbor: any other foreign AP — inventory, ranked by signal

export interface ScannedEntry {
  bssid: string; vendor?: string; signal: number; freq?: number;
  band?: string; channel_width?: string;
}
export interface ScannedNetwork {
  ssid: string; security?: string; hidden?: boolean; entries: ScannedEntry[];
}
export interface ScanRecord {
  deviceName: string;
  /** Site of the scanning device, for per-site SSID matching (J7). */
  siteId?: number | null;
  scannedAt: string;
  networks: ScannedNetwork[];
}

export interface RogueAp {
  ssid: string; bssid: string; vendor: string; signal: number; band: string;
  seenBy: string; scannedAt: string;
  /** Site of the AP that heard it: where the SSID is trusted or not. */
  siteId?: number | null;
  /**
   * 'ssid': a foreign BSSID broadcasting one of the site's SSIDs.
   * 'bssid': one of our own BSSIDs heard on a channel that radio isn't on, so
   * a spoofed copy of our hardware address (J7).
   */
  reason?: 'ssid' | 'bssid';
}
export interface NeighborAp {
  ssid: string; bssid: string; vendor: string; signal: number; band: string;
  security: string; seenBy: string; scannedAt: string;
}

/** Where one of our radios is, and when that was read. */
export interface OwnRadioChannel { freq: number; at: string }

/** How far apart a scan and a radio's channel reading may be to compare them. */
export const CHANNEL_COMPARE_WINDOW_MS = 15 * 60_000;

function sameMoment(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= CHANNEL_COMPARE_WINDOW_MS;
}

export function classifyScans(
  scans: ScanRecord[],
  // SSIDs our managed radios broadcast: one set for everything, or one per
  // site (J7), so a neighbour at one customer isn't a rogue because another
  // customer happens to use the same name.
  ownSsids: Set<string> | Map<number | null, Set<string>>,
  ownBssids: Set<string>,  // every MAC we own (radio + interface MACs, lowercase)
  // Where each of our radios operates (MHz), by BSSID, and when that was
  // read. Our own BSSID heard elsewhere at about the same time is a spoofed
  // copy, not our radio (J7).
  ownRadioFreqs: Map<string, OwnRadioChannel> = new Map(),
  // SSIDs a site also broadcasts from APs MTM doesn't manage: a foreign AP on
  // one is listed as trusted instead of rogue. A copy of our own BSSID is
  // still a rogue: trusting a name doesn't trust a spoofed address.
  trustedSsids: Map<number | null, Set<string>> = new Map(),
): { rogues: RogueAp[]; neighbors: NeighborAp[]; trusted: RogueAp[] } {
  const rogueByBssid = new Map<string, RogueAp>();
  const trustedByBssid = new Map<string, RogueAp>();
  const neighborByBssid = new Map<string, NeighborAp>();

  for (const scan of scans) {
    const siteSsids = ownSsids instanceof Map ? (ownSsids.get(scan.siteId ?? null) ?? new Set<string>()) : ownSsids;
    for (const net of scan.networks) {
      for (const e of net.entries) {
        const bssid = (e.bssid || '').toLowerCase();
        if (!bssid) continue;
        if (ownBssids.has(bssid)) {
          const ours = ownRadioFreqs.get(bssid);
          // More than 20 MHz from where our radio is: a different channel. But
          // only when the scan and the radio's channel were read at about the
          // same time: radios on auto change channel, and an old scan heard
          // our own AP where it was then (Rich, 2026-12-04).
          if (ours && e.freq && Math.abs(e.freq - ours.freq) > 20 && sameMoment(scan.scannedAt, ours.at)) {
            const prev = rogueByBssid.get(bssid);
            if (!prev || e.signal > prev.signal) {
              rogueByBssid.set(bssid, {
                ssid: net.ssid || '(hidden)', bssid, vendor: e.vendor || '', signal: e.signal,
                band: e.band || '', seenBy: scan.deviceName, scannedAt: scan.scannedAt, reason: 'bssid',
                siteId: scan.siteId ?? null,
              });
            }
          }
          continue; // our own radio, where it should be
        }

        if (net.ssid && siteSsids.has(net.ssid)) {
          const into = trustedSsids.get(scan.siteId ?? null)?.has(net.ssid) ? trustedByBssid : rogueByBssid;
          const prev = into.get(bssid);
          if (!prev || e.signal > prev.signal) {
            into.set(bssid, {
              ssid: net.ssid, bssid, vendor: e.vendor || '', signal: e.signal,
              band: e.band || '', seenBy: scan.deviceName, scannedAt: scan.scannedAt, reason: 'ssid',
              siteId: scan.siteId ?? null,
            });
          }
        } else {
          const prev = neighborByBssid.get(bssid);
          if (!prev || e.signal > prev.signal) {
            neighborByBssid.set(bssid, {
              ssid: net.ssid || '(hidden)', bssid, vendor: e.vendor || '', signal: e.signal,
              band: e.band || '', security: net.security || '',
              seenBy: scan.deviceName, scannedAt: scan.scannedAt,
            });
          }
        }
      }
    }
  }

  // A BSSID heard both on a trusted SSID and as a spoof stays a rogue.
  for (const bssid of rogueByBssid.keys()) trustedByBssid.delete(bssid);
  return {
    rogues: [...rogueByBssid.values()].sort((a, b) => b.signal - a.signal),
    trusted: [...trustedByBssid.values()].sort((a, b) => a.ssid.localeCompare(b.ssid) || b.signal - a.signal),
    neighbors: [...neighborByBssid.values()].sort((a, b) => b.signal - a.signal),
  };
}
