// In-memory flow aggregation between flushes (60s windows), per (client,
// direction, app).
//
// A flow that crosses two managed devices is exported twice; the collector
// counts it once, from the first device to report it (FlowOwners, #671), so
// every sample here is already traffic to count. Before 1.2.0-beta.69 the
// samples were kept per exporter and only the exporter that saw the most of
// each client's bytes was kept at drain time, which lost traffic that only
// another device saw.
//
// A client is identified by its site as well as its key (outside review J4):
// the same MAC, or the 'unknown' bucket, at two sites is two clients, never one.

export type Direction = 'upload' | 'download';

// Pseudo-client keys (not real MACs, but stored in the same mac slot)
export const CLIENT_UNKNOWN = 'unknown';
export const CLIENT_OTHER = 'other';
/**
 * Streams to multicast groups from outside the site, e.g. IPTV (#664): a group
 * isn't a client. One bucket per site. A stream that several routers export is
 * one flow, so it is counted once, from the first router to report it (#671).
 */
export const CLIENT_MULTICAST = 'multicast';

export interface FlowSample {
  siteId: number | null; // site the client was matched in; null if none could be determined
  clientKey: string; // client MAC address, or CLIENT_UNKNOWN
  direction: Direction;
  app: string;
  bytes: number;
  packets: number;
}

export interface AggregatedRow {
  siteId: number | null;
  clientKey: string;
  direction: Direction;
  app: string;
  bytes: number;
  packets: number;
}

/** A client within its site. */
const clientId = (b: { siteId: number | null; clientKey: string }): string => `${b.siteId ?? ''}|${b.clientKey}`;

export class FlowAggregator {
  private buckets = new Map<string, AggregatedRow>();

  add(sample: FlowSample): void {
    if (sample.bytes <= 0 && sample.packets <= 0) return;
    const key = `${clientId(sample)}|${sample.direction}|${sample.app}`;
    const existing = this.buckets.get(key);
    if (existing) {
      existing.bytes += sample.bytes;
      existing.packets += sample.packets;
    } else {
      this.buckets.set(key, {
        siteId: sample.siteId, clientKey: sample.clientKey, direction: sample.direction,
        app: sample.app, bytes: sample.bytes, packets: sample.packets,
      });
    }
  }

  get size(): number {
    return this.buckets.size;
  }

  // Drain the window, folding clients beyond the top-N (by total bytes) into
  // CLIENT_OTHER to bound series cardinality. Pseudo-clients (unknown,
  // multicast) are never folded: they're already aggregates.
  drain(topN: number): AggregatedRow[] {
    const merged = Array.from(this.buckets.values());
    this.buckets.clear();
    if (merged.length === 0) return [];

    const clientBytes = new Map<string, number>();
    for (const row of merged) clientBytes.set(clientId(row), (clientBytes.get(clientId(row)) || 0) + row.bytes);

    // Top-N fold
    const realClients = Array.from(clientBytes.keys()).filter((c) => !c.endsWith(`|${CLIENT_UNKNOWN}`) && !c.endsWith(`|${CLIENT_MULTICAST}`));
    const keep = new Set(
      realClients
        .sort((a, c) => (clientBytes.get(c) || 0) - (clientBytes.get(a) || 0))
        .slice(0, topN)
    );

    const result = new Map<string, AggregatedRow>();
    for (const row of merged) {
      // Folded clients go to their own site's 'other' bucket.
      const clientKey =
        row.clientKey === CLIENT_UNKNOWN || row.clientKey === CLIENT_MULTICAST || keep.has(clientId(row))
          ? row.clientKey
          : CLIENT_OTHER;
      const key = `${row.siteId ?? ''}|${clientKey}|${row.direction}|${row.app}`;
      const out = result.get(key);
      if (out) {
        out.bytes += row.bytes;
        out.packets += row.packets;
      } else {
        result.set(key, { ...row, clientKey });
      }
    }
    return Array.from(result.values());
  }
}
