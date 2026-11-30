/**
 * Link speed drops (D85): a port that negotiated below its usual speed, a 1G
 * uplink at 100M, or fell to half duplex. Both usually mean a bad cable,
 * connector or PoE injector, and the link stays up, so nothing else notices.
 *
 * A port's usual speed is the fastest it has linked at. Linking at that speed
 * again renews it; a port that stays slower for USUAL_RESET_DAYS takes the
 * slower speed as its usual one, so a port deliberately moved to a slower
 * device stops alerting on its own.
 */
import { linkSpeedBps } from './deviceGraphs';

export const USUAL_RESET_DAYS = 30;

/** RouterOS's negotiated rate ("1Gbps", "100Mbps", "2.5Gbps") in Mbps, or null. */
export function rateMbps(rate: string | null | undefined): number | null {
  const bps = linkSpeedBps(rate);
  return bps == null ? null : Math.round(bps / 1e6);
}

/** "100 Mbps", "1 Gbps", "2.5 Gbps". */
export function rateLabel(mbps: number): string {
  return mbps >= 1000 ? `${Number((mbps / 1000).toFixed(1))} Gbps` : `${mbps} Mbps`;
}

export interface LinkSpeedPort {
  rateMbps: number | null;
  usualMbps: number | null;
  /** From monitor's full-duplex; null where the port didn't say. */
  fullDuplex: boolean | null;
}

/** What's wrong with a running port's link, or null when nothing is. */
export function linkSpeedProblem(p: LinkSpeedPort): string | null {
  const slow = p.rateMbps != null && p.usualMbps != null && p.rateMbps < p.usualMbps;
  const half = p.fullDuplex === false;
  if (!slow && !half) return null;
  const parts: string[] = [];
  if (slow) parts.push(`linked at ${rateLabel(p.rateMbps!)}, below its usual ${rateLabel(p.usualMbps!)}`);
  if (half) parts.push(slow ? 'and at half duplex' : 'running at half duplex');
  return parts.join(' ');
}
