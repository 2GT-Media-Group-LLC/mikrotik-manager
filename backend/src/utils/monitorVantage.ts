/**
 * Where a monitored address is pinged from (#708).
 *
 * MikroMan itself, as a rule: one process, no session to a router. But a ping
 * can't go through a jump host (SSH carries TCP), and where two sites use the
 * same LAN range MikroMan's own route leads to one of them at most, perhaps
 * the wrong one. There the site's own router, one with the address in a
 * network it is on, is asked to ping instead. Everywhere else the router is
 * the second opinion when MikroMan gets no answer, as it is on the target's
 * own network: a firewall between MikroMan and the target isn't an outage.
 */
import { inSubnets } from './siteSubnets';
import type { PingResult } from './pingOutput';
import type { Probe, Via } from './monitorState';

export interface NetDevice {
  id: number;
  siteId: number | null;
  type: string | null;
  online: boolean;
  /** Over SSH only (#174): no API to ask. */
  sshOnly: boolean;
  /** Reached through a jump host, its own or its site's. */
  jumped: boolean;
  /** Its own addresses with their prefix, "192.0.2.1/24". */
  networks: string[];
}

export interface Vantage {
  /** MikroMan's own ping says something about this target. */
  self: boolean;
  /** The router to ask, when one can be. */
  routerId: number | null;
  /** The router on the target's network, askable or not: what the target is behind. */
  gatewayId: number | null;
}

export function pickVantage(address: string, siteId: number | null, siteJumped: boolean, devices: readonly NetDevice[]): Vantage {
  const on = (d: NetDevice) => inSubnets(address, d.networks.filter((n) => !n.endsWith('/32')));
  const order = (a: NetDevice, b: NetDevice) =>
    Number(b.type === 'router') - Number(a.type === 'router') || a.id - b.id;
  const inSite = devices.filter((d) => d.siteId === siteId);
  const connected = inSite.filter(on).sort(order);
  const askable = (list: NetDevice[]) => list.find((d) => d.online && !d.sshOnly) ?? null;

  const gateway = connected[0] ?? null;
  const overlap = gateway !== null && devices.some((d) => d.siteId !== siteId && on(d));
  const jumped = gateway ? gateway.jumped : siteJumped;
  // A site behind a jump host with no router on that network: its router is still nearer than MikroMan.
  const router = askable(connected) ?? (jumped ? askable(inSite.filter((d) => d.type === 'router').sort(order)) : null);
  return { self: !jumped && !overlap, routerId: router?.id ?? null, gatewayId: gateway?.id ?? null };
}

/** One answer from up to two. Any answer wins; silence counts only from where the target can be heard. */
export function combineProbes(
  self: PingResult | undefined, router: PingResult | undefined, routerId: number | null, lastVia: Via | null,
): Probe | null {
  if (self?.result === 'ok') return { ...self, via: 'self', viaDeviceId: null };
  if (router?.result === 'ok') return { ...router, via: 'router', viaDeviceId: routerId };
  if (!self && !router) return null;
  // The target answers the router and not MikroMan, and the router couldn't say.
  if (router?.result === 'unknown' && (lastVia === 'router' || self?.result !== 'fail')) return { result: 'unknown', reason: router.reason };
  if (router?.result === 'fail' || self?.result === 'fail') return { result: 'fail' };
  return { result: 'unknown', reason: self?.result === 'unknown' ? self.reason : 'cannot_ping' };
}
