// Which exporter a flow is counted from (#671).
//
// A flow that crosses two managed devices (an inside switch and the gateway,
// say) is exported by both. It must be counted once, and a flow only one
// device saw must always be counted. So each flow has an owner: the first
// exporter to report it. Its records are counted; another exporter's records
// of the same flow are duplicates, dropped while the owner is still reporting
// it. Every record from the owner keeps the claim fresh; once the owner has
// been quiet for the TTL, the next exporter to report the flow takes it over
// (the owner stopped seeing it: a route changed, or the device went away).
//
// Before 1.2.0-beta.69 this was done per client instead: in each minute only
// the exporter that saw the most of a client's bytes was kept, which dropped
// traffic that only another exporter saw (#671).
//
// The map is kept in least recently refreshed order (a claim is re-inserted on
// every refresh), so expired claims are swept from the front and, when the
// cap is reached, the claim that has gone longest without a record is the one
// evicted. Memory is bounded by the cap whatever arrives.

/**
 * How long a claim outlives the owner's last record. A long flow is exported
 * once per active-flow-timeout (and a finished one within inactive-flow-timeout,
 * 15 s by default), so the claim has to outlast the longest gap between one
 * exporter's records of a flow; otherwise ownership would hop between exporters
 * mid-flow and both copies would be counted. MikroMan sets the active timeout
 * it is configured with (1 minute by default) on the devices it sets up, but a
 * device set up by hand keeps RouterOS's default of 30 minutes, and so may
 * another exporter. So the TTL covers whichever is longer, plus 2 minutes for
 * export delay. A finished flow's claim lingers for that long, which is what
 * the cap is for.
 */
export const ROUTEROS_DEFAULT_ACTIVE_TIMEOUT_MS = 30 * 60_000;
export const FLOW_OWNER_SLACK_MS = 2 * 60_000;
export function flowOwnerTtl(activeTimeoutMs: number): number {
  const active = Number.isFinite(activeTimeoutMs) && activeTimeoutMs > 0 ? activeTimeoutMs : 0;
  return Math.max(active, ROUTEROS_DEFAULT_ACTIVE_TIMEOUT_MS) + FLOW_OWNER_SLACK_MS;
}

/**
 * Claims kept at once, about 150 bytes each (some 30 MB when full). A busy
 * site opening 100 flows a second holds around 200,000 over a 32-minute TTL.
 * Past the cap the stalest claim goes first: usually a flow that has already
 * ended. A live flow refreshed every minute is never the stalest.
 */
export const MAX_FLOW_OWNERS = 250_000;

const ICMP = new Set([1, 58]);

/**
 * A flow's identity across exporters: protocol, site, and both ends as
 * attribution sees them. `dstAddr`/`dstPort` must already be the post-NAT
 * destination where attribution uses it (attributionDestination), so the
 * gateway's record of a download, taken before NAT is reversed, matches the
 * inside switch's record of it. The source is the address as exported, not
 * the post-NAT one: a device records a flow where it comes in, so the
 * gateway's record of an upload has the client's own address, as the switch's
 * does; its post-NAT source exists only at the gateway. ICMP ports are left
 * out, since NAT may rewrite the ICMP id they carry. The site keeps two sites
 * on the same private range apart.
 */
export function flowKey(protocol: number, siteId: number | null, srcAddr: string, srcPort: number, dstAddr: string, dstPort: number): string {
  const icmp = ICMP.has(protocol);
  return `${protocol}|${siteId ?? ''}|${srcAddr}|${icmp ? 0 : srcPort}|${dstAddr}|${icmp ? 0 : dstPort}`;
}

interface Claim {
  exporterId: number;
  lastSeen: number;
}

export class FlowOwners {
  private claims = new Map<string, Claim>();
  private ttlMs: number;
  private evictedCount = 0;

  constructor(ttlMs = flowOwnerTtl(0), private readonly maxEntries = MAX_FLOW_OWNERS) {
    this.ttlMs = ttlMs;
  }

  setTtl(ms: number): void {
    if (Number.isFinite(ms) && ms > 0) this.ttlMs = ms;
  }

  get ttl(): number { return this.ttlMs; }
  get size(): number { return this.claims.size; }
  /** Claims dropped for the cap before they expired, since start. */
  get evicted(): number { return this.evictedCount; }

  /**
   * Whether a record of `key` from `exporterId` should be counted: true for
   * the flow's owner, or a flow nobody owns (it becomes this exporter's);
   * false for another exporter's copy of a flow already being counted.
   */
  claim(key: string, exporterId: number, now: number): boolean {
    const held = this.claims.get(key);
    if (held && now - held.lastSeen <= this.ttlMs) {
      if (held.exporterId !== exporterId) return false;
      // Refresh, and move it to the back: the map stays in refresh order.
      this.claims.delete(key);
      held.lastSeen = now;
      this.claims.set(key, held);
      return true;
    }
    if (held) {
      this.claims.delete(key);
    } else if (this.claims.size >= this.maxEntries) {
      const stalest = this.claims.keys().next().value;
      if (stalest !== undefined) { this.claims.delete(stalest); this.evictedCount++; }
    }
    this.claims.set(key, { exporterId, lastSeen: now });
    return true;
  }

  /** Drop expired claims; returns how many. Stops at the first fresh one. */
  sweep(now: number): number {
    let n = 0;
    for (const [key, c] of this.claims) {
      if (now - c.lastSeen <= this.ttlMs) break;
      this.claims.delete(key);
      n++;
    }
    return n;
  }
}
