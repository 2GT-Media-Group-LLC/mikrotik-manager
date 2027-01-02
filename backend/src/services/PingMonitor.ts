/**
 * Ping monitoring (#708): nodes on the map and clients, pinged now and then.
 *
 * One timer, one round at a time. A round takes the targets that are due,
 * longest waiting first and no more than ROUND_MAX, pings them from MikroMan
 * a few at a time, asks a site's router about those MikroMan can't speak for
 * (utils/monitorVantage.ts), and stores what came of it in one go. What it
 * doesn't get to stays due. Runs in the one process that runs schedules, so
 * poll workers never double it.
 */
import * as dns from 'dns';
import { isIP } from 'net';
import { isInternalOnlyAddress, STACK_SERVICE_NAMES } from '../utils/alertTarget';
import { mapWithConcurrency } from '../utils/concurrency';
import { normalizeDeviceAddress } from '../utils/deviceAddress';
import { settle, step, type MonitorReason, type Probe, type TargetState } from '../utils/monitorState';
import { combineProbes, pickVantage, type Vantage } from '../utils/monitorVantage';
import type { PingResult } from '../utils/pingOutput';
import { inStartupGrace } from '../utils/pollFailures';
import { alertRecovered, alertUnreachable } from './monitorAlerts';
import { clientAddresses, loadNetDevices, loadTargets, saveRound, type ClientAddress, type MonitorTarget, type RoundResult } from './monitorStore';
import { verdicts, type Missing } from './monitorVerdict';
import { pingAddress, pingFromRouter } from './pingRunner';
import { isRestoring } from './platformBackup/service';
import { pollerService } from './pollerRef';

const TICK_MS = 5_000;
/** Targets in one round. */
export const ROUND_MAX = 100;
/** Pings from MikroMan at once. */
export const PING_CONCURRENCY = 20;
/** Routers asked at once, and how long one may take over its targets. */
export const ROUTER_CONCURRENCY = 5;
export const ROUTER_BUDGET_MS = 15_000;
/** Client addresses change slowly, and finding who has one reads the whole client table. */
const ADDRESS_CACHE_MS = 30_000;
const DNS_CACHE_MS = 5 * 60_000;
/** Waiting for the device above to be checked: how often, and for how long at most. */
const WAIT_RECHECK_MS = 20_000;
const WAIT_MAX_MS = 3 * 60_000;

/** The targets due now, longest waiting first. */
export function pickDue<T extends { id: number; intervalSec: number }>(
  targets: readonly T[], lastRun: ReadonlyMap<number, number>, recheckAt: ReadonlyMap<number, number>, now: number, max = ROUND_MAX,
): T[] {
  const due = (t: T) => recheckAt.get(t.id) ?? (lastRun.get(t.id) ?? -Infinity) + t.intervalSec * 1000;
  return targets.filter((t) => due(t) <= now + TICK_MS / 2).sort((a, b) => due(a) - due(b) || a.id - b.id).slice(0, max);
}

export interface PingDeps {
  ping: (address: string) => Promise<PingResult>;
  pingFromRouter: (deviceId: number, addresses: readonly string[], deadline: number) => Promise<Map<string, PingResult>>;
}

export interface Ask { id: number; address: string; vantage: Vantage; state: TargetState }

/** One router or address that goes wrong is that target's Unknown, never the whole round's end. */
const CANNOT: PingResult = { result: 'unknown', reason: 'cannot_ping' };

/** Ping each address from where it should be. A target a router ran out of time for has no result. */
export async function probeAll(asks: readonly Ask[], deps: PingDeps): Promise<Map<number, Probe>> {
  const own = new Map<number, PingResult>();
  const routed = new Map<number, PingResult>();
  const same = (a: Ask) => a.state.address === a.address;
  const viaRouter = (a: Ask) => a.vantage.routerId !== null && (!a.vantage.self || (same(a) && a.state.via === 'router'));

  const fromSelf = async (list: readonly Ask[]) => {
    await mapWithConcurrency([...list], PING_CONCURRENCY, async (a) => { own.set(a.id, await deps.ping(a.address).catch(() => CANNOT)); });
  };
  const fromRouters = async (list: readonly Ask[]) => {
    const groups = new Map<number, Ask[]>();
    for (const a of list) groups.set(a.vantage.routerId!, [...(groups.get(a.vantage.routerId!) ?? []), a]);
    await mapWithConcurrency([...groups], ROUTER_CONCURRENCY, async ([routerId, group]) => {
      const got = await deps.pingFromRouter(routerId, [...new Set(group.map((a) => a.address))], Date.now() + ROUTER_BUDGET_MS)
        .catch(() => new Map(group.map((a) => [a.address, CANNOT])));
      for (const a of group) { const r = got.get(a.address); if (r) routed.set(a.id, r); }
    });
  };

  await fromSelf(asks.filter((a) => a.vantage.self && !viaRouter(a)));
  // A target that has answered MikroMan itself needs no second opinion.
  await fromRouters(asks.filter((a) => viaRouter(a)
    || (a.vantage.routerId !== null && own.get(a.id)?.result !== 'ok' && !(same(a) && a.state.via === 'self'))));
  // The router that used to ask for it can't now: MikroMan tries.
  await fromSelf(asks.filter((a) => a.vantage.self && viaRouter(a) && routed.get(a.id)?.result !== 'ok'));

  const out = new Map<number, Probe>();
  for (const a of asks) {
    if (!a.vantage.self && a.vantage.routerId === null) { out.set(a.id, { result: 'unknown', reason: 'cannot_ping' }); continue; }
    const r = combineProbes(own.get(a.id), routed.get(a.id), a.vantage.routerId, same(a) ? a.state.via : null);
    if (r) out.set(a.id, r);
  }
  return out;
}

/**
 * The IP address to ping for a node's address, which may be a name. Nothing
 * inside MikroMan's own stack: its services, loopback, link-local, multicast.
 */
export async function resolveNodeAddress(text: string, lookup: (host: string) => Promise<string[]>): Promise<string | null> {
  const n = normalizeDeviceAddress(text);
  if (!n.ok || n.address.includes('%')) return null;
  if (isIP(n.address)) return isInternalOnlyAddress(n.address) ? null : n.address;
  if (STACK_SERVICE_NAMES.has(n.address) || n.address.endsWith('.localhost')) return null;
  const found = await lookup(n.address).catch(() => []);
  return found.length === 0 || found.some(isInternalOnlyAddress) ? null : found[0];
}

const systemLookup = async (host: string) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address);

export class PingMonitor {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private startedAt = Date.now();
  private lastRun = new Map<number, number>();
  private recheckAt = new Map<number, number>();
  private waitingSince = new Map<number, number>();
  private versions = new Map<number, string>();
  private addresses: { at: number; map: Map<number, ClientAddress> } | null = null;
  private names = new Map<string, { at: number; address: string | null }>();

  constructor(
    private deps: PingDeps & { lookup?: (host: string) => Promise<string[]>; poke?: (deviceId: number) => void; skipGrace?: boolean } = { ping: pingAddress, pingFromRouter },
  ) {}

  start(): void {
    if (this.timer) return;
    this.startedAt = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  private tick(): void {
    if (this.running || isRestoring()) return;
    this.running = this.round()
      .catch((e) => console.error('[Monitor] round failed:', (e as Error).message))
      .finally(() => { this.running = null; });
  }

  private async addressOf(t: MonitorTarget, now: number): Promise<{ address: string } | { reason: MonitorReason }> {
    if (t.clientMac) {
      if (!this.addresses || now - this.addresses.at > ADDRESS_CACHE_MS || !this.addresses.map.has(t.id)) {
        this.addresses = { at: now, map: await clientAddresses() };
      }
      const c = this.addresses.map.get(t.id);
      if (c) t.name = c.name;
      if (!c?.address) return { reason: 'no_address' };
      if (c.taken) return { reason: 'address_moved' };
      return isIP(c.address) && !isInternalOnlyAddress(c.address) ? { address: c.address } : { reason: 'no_address' };
    }
    if (!t.nodeAddress) return { reason: 'no_address' };
    const known = this.names.get(t.nodeAddress);
    const address = known && now - known.at < DNS_CACHE_MS ? known.address : await resolveNodeAddress(t.nodeAddress, this.deps.lookup ?? systemLookup);
    if (address === null) { this.names.delete(t.nodeAddress); return { reason: 'not_resolved' }; }
    if (!known || known.address !== address || now - known.at >= DNS_CACHE_MS) this.names.set(t.nodeAddress, { at: now, address });
    return { address };
  }

  /** One round. Public for tests; `at` stands in for the clock there. */
  async round(at: Date = new Date()): Promise<void> {
    const all = await loadTargets();
    const ids = new Set(all.map((t) => t.id));
    for (const m of [this.lastRun, this.recheckAt, this.waitingSince, this.versions]) for (const id of m.keys()) if (!ids.has(id)) m.delete(id);
    for (const t of all) {
      const known = this.versions.get(t.id);
      if (known === t.version) continue;
      this.versions.set(t.id, t.version);
      this.recheckAt.delete(t.id);
      this.waitingSince.delete(t.id);
      // New settings or a new address: looked at now, not in up to an interval.
      // After a restart a target carries on from its last check.
      if (known !== undefined || !t.state.lastCheckedAt) this.lastRun.delete(t.id);
      else this.lastRun.set(t.id, t.state.lastCheckedAt.getTime());
    }
    const due = pickDue(all, this.lastRun, this.recheckAt, at.getTime());
    if (due.length === 0) return;

    const devices = await loadNetDevices();
    const probes = new Map<number, Probe>();
    const gateways = new Map<number, number | null>();
    const asks: Ask[] = [];
    const addresses = new Map<number, string | null>();
    // Names are looked up a few at a time; the client addresses are one query, made by the first that needs it.
    const first = due.find((t) => t.clientMac);
    if (first) await this.addressOf(first, at.getTime());
    await mapWithConcurrency(due, PING_CONCURRENCY, async (t) => {
      const a = await this.addressOf(t, at.getTime());
      if ('reason' in a) { addresses.set(t.id, null); probes.set(t.id, { result: 'unknown', reason: a.reason }); return; }
      const vantage = pickVantage(a.address, t.siteId, t.siteJumped, devices);
      addresses.set(t.id, a.address);
      gateways.set(t.id, vantage.gatewayId);
      asks.push({ id: t.id, address: a.address, vantage, state: t.state });
    });
    for (const [id, p] of await probeAll(asks, this.deps)) probes.set(id, p);

    const now = at;
    const grace = !this.deps.skipGrace && inStartupGrace((Date.now() - this.startedAt) / 1000);
    const results: (RoundResult & { target: MonitorTarget; prev: TargetState; recovered: boolean; alert: boolean })[] = [];
    const missing: (Missing & { index: number })[] = [];
    for (const t of due) {
      const probe = probes.get(t.id);
      // Not got to: stays due.
      if (!probe) continue;
      this.recheckAt.delete(t.id);
      this.lastRun.set(t.id, now.getTime());
      // Just started: tunnels and routes may still be coming up, as for devices (D507).
      if (grace && probe.result !== 'ok') continue;
      const prev = t.state;
      const s = step(prev, probe, { now, intervalSec: t.intervalSec, failThreshold: t.failThreshold, address: addresses.get(t.id) ?? null });
      t.state = s.next;
      if (s.settle) {
        const waiting = this.waitingSince.get(t.id);
        missing.push({
          index: results.length, target: t, failingSince: s.next.failingSince ?? now, gatewayId: gateways.get(t.id) ?? null,
          waited: waiting !== undefined && now.getTime() - waiting >= WAIT_MAX_MS,
        });
      } else this.waitingSince.delete(t.id);
      results.push({
        id: t.id, target: t, prev, next: s.next, periods: s.periods, recovered: s.recovered, alert: false,
        sample: probe.result === 'unknown' ? null : { answered: probe.result === 'ok', latencyMs: probe.result === 'ok' ? probe.latencyMs : null },
      });
    }

    const judged = await verdicts(missing, all, this.deps.poke ?? ((id) => { void pollerService?.scheduleDeviceSync(id, 'fast').catch(() => {}); }));
    for (const m of missing) {
      const r = results[m.index];
      const verdict = judged.get(r.id)!;
      const done = settle(r.next, verdict, { now, intervalSec: r.target.intervalSec, failThreshold: r.target.failThreshold, address: r.next.address });
      if (verdict.kind === 'wait') {
        if (!this.waitingSince.has(r.id)) this.waitingSince.set(r.id, now.getTime());
        this.recheckAt.set(r.id, now.getTime() + Math.min(WAIT_RECHECK_MS, r.target.intervalSec * 1000));
      } else this.waitingSince.delete(r.id);
      r.next = done.next;
      r.periods = [...r.periods, ...done.periods];
      r.alert = done.alert;
      // Silence that something else explains says nothing about the target.
      if (r.next.state === 'unknown') r.sample = null;
    }

    // A restore that started meanwhile has the database to itself.
    if (isRestoring()) return;
    const saved = await saveRound(results, now);
    for (const r of results) {
      if (!saved.has(r.id)) continue;
      const who = { id: r.id, name: r.target.name, address: r.next.address ?? r.prev.address, siteId: r.target.siteId };
      const downMs = r.prev.failingSince ? now.getTime() - r.prev.failingSince.getTime() : null;
      if (r.alert) await alertUnreachable(who, now.getTime() - (r.next.failingSince ?? now).getTime());
      else if (r.recovered) await alertRecovered(who, downMs);
    }
  }
}

export const pingMonitor = new PingMonitor();
