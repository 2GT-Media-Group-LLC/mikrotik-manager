/**
 * Reading what ping says (#708): the ping in MikroMan's own image (BusyBox;
 * the iputils one reads the same), and RouterOS's /ping over the API.
 *
 * The exit code alone isn't enough: BusyBox exits 1 both when nobody answered
 * and when the container may not ping at all (net.ipv4.ping_group_range closed
 * and no raw sockets), and the second says nothing about the target.
 */
import { isIPv4, isIPv6 } from 'net';

export type PingResult =
  | { result: 'ok'; latencyMs: number | null }
  | { result: 'fail' }
  | { result: 'unknown'; reason: 'cannot_ping' | 'no_permission' };

/** ping's arguments for one echo with a two-second wait; null for anything but an IP address. */
export function pingArgs(address: string): string[] | null {
  if (isIPv4(address)) return ['-4', '-c', '1', '-W', '2', address];
  // A zone ("fe80::1%eth0") is a link-local address, which is refused before this.
  if (isIPv6(address) && !address.includes('%')) return ['-6', '-c', '1', '-W', '2', address];
  return null;
}

export function readPing(out: { code: number | null; stdout: string; stderr: string }): PingResult {
  const time = /\btime[=<]\s*([\d.]+)\s*ms/i.exec(out.stdout);
  if (out.code === 0) return { result: 'ok', latencyMs: time ? Number(time[1]) : null };
  // The machine isn't on MikroMan's own network segment: nobody answered for it.
  if (/host is unreachable/i.test(out.stderr)) return { result: 'fail' };
  // Its own summary says it sent one and nobody answered.
  if (/\b0 (packets )?received\b|100% packet loss/i.test(out.stdout) && !/permission|not permitted|network.*unreachable/i.test(out.stderr)) {
    return { result: 'fail' };
  }
  return { result: 'unknown', reason: 'cannot_ping' };
}

/** "3ms456us", "12ms", "1s20ms" and "450us" in milliseconds; null for anything else. */
export function routerOsMs(text: string | undefined): number | null {
  if (!text) return null;
  const m = /^(?:(\d+)s)?(?:(\d+)ms)?(?:(\d+)us)?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0) + Number(m[3] ?? 0) / 1000;
}

/** The rows of a RouterOS /ping with count=1. */
export function readRouterPing(rows: Record<string, string>[]): PingResult {
  const answer = rows.find((r) => r.time !== undefined && !r.status);
  if (answer) return { result: 'ok', latencyMs: routerOsMs(answer.time) };
  if (rows.some((r) => Number(r.received) > 0)) return { result: 'ok', latencyMs: routerOsMs(rows[rows.length - 1]['avg-rtt']) };
  // "timeout", "host unreachable", "packet rejected": asked, and not answered.
  // "no route to host" and the like: never asked.
  const status = rows.map((r) => r.status ?? '').find(Boolean) ?? '';
  if (/no route|network unreachable|no buffer/i.test(status)) return { result: 'unknown', reason: 'cannot_ping' };
  if (status || rows.some((r) => Number(r.sent) > 0)) return { result: 'fail' };
  return { result: 'unknown', reason: 'cannot_ping' };
}
