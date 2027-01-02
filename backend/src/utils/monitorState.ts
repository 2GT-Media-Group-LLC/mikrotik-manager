/**
 * What a monitored target's pings add up to (#708). Nothing here reads the
 * network or the database: services/PingMonitor.ts feeds it.
 *
 * "Offline" means no more than "doesn't answer ping". "Unknown" is anything
 * that says nothing about the target: not checked yet, no address, MikroMan
 * couldn't ping, or something the target is behind is down.
 */
export type MonitorStatus = 'online' | 'offline' | 'unknown';

/** Why a target is Unknown, or Offline without an alert. The words are the frontend's. */
export type MonitorReason =
  | 'no_address'      // the node has none, or no device knows the client's
  | 'not_resolved'    // the node's name has no usable address
  | 'address_moved'   // another client has the client's last address now
  | 'cannot_ping'     // pinging isn't possible from here, or there is no route
  | 'no_permission'   // the router's account may not ping
  | 'behind'          // something it is behind is down
  | 'site_down'       // its site went quiet, or is offline
  | 'own_network'     // nothing answers MikroMan at all
  | 'not_running'     // MikroMan was stopped
  | 'never_answered'; // offline, and has never answered: may not answer ping at all

export type Via = 'self' | 'router';

export type Probe =
  | { result: 'ok'; latencyMs: number | null; via: Via; viaDeviceId: number | null }
  | { result: 'fail' }
  | { result: 'unknown'; reason: MonitorReason };

export type AlertState = null | 'deferred' | 'sent';

export interface TargetState {
  state: MonitorStatus;
  reason: MonitorReason | null;
  behindDeviceId: number | null;
  address: string | null;
  lastCheckedAt: Date | null;
  lastOkAt: Date | null;
  latencyMs: number | null;
  failures: number;
  failingSince: Date | null;
  via: Via | null;
  viaDeviceId: number | null;
  alertState: AlertState;
}

export const NEW_STATE: TargetState = {
  state: 'unknown', reason: null, behindDeviceId: null, address: null, lastCheckedAt: null, lastOkAt: null,
  latencyMs: null, failures: 0, failingSince: null, via: null, viaDeviceId: null, alertState: null,
};

/** A period of history that starts: the one before it ends at the same moment. */
export interface PeriodStart { state: MonitorStatus; reason: MonitorReason | null; at: Date }

export interface Step {
  next: TargetState;
  periods: PeriodStart[];
  /** Enough pings missed: look at what the target is behind, then settle(). */
  settle: boolean;
  /** Answers again after an outage that was alerted. */
  recovered: boolean;
}

export interface StepOptions { now: Date; intervalSec: number; failThreshold: number; address: string | null }

/** A check this late means MikroMan wasn't running, so what happened meanwhile isn't known. */
export const gapAfterMs = (intervalSec: number) => Math.max(3 * intervalSec, 300) * 1000;

/** Unknown because of something else than the target, which may have passed since. */
const OUTSIDE: ReadonlySet<MonitorReason | null> = new Set<MonitorReason | null>(['behind', 'site_down', 'own_network']);

/** Take in one round's result. */
export function step(prev: TargetState, probe: Probe, o: StepOptions): Step {
  const periods: PeriodStart[] = [];
  const next: TargetState = { ...prev, lastCheckedAt: o.now, address: o.address ?? prev.address };

  const gap = prev.lastCheckedAt !== null && o.now.getTime() - prev.lastCheckedAt.getTime() > gapAfterMs(o.intervalSec);
  if (gap) {
    periods.push({ state: 'unknown', reason: 'not_running', at: prev.lastCheckedAt! });
    next.failures = 0;
    // An outage from before keeps its start, for the recovery to say how long it was.
    if (prev.state !== 'offline') next.failingSince = null;
  }
  // A new address is a new question: misses at the old one don't count towards it.
  if (prev.address !== o.address && o.address !== null) {
    next.failures = 0;
    if (prev.state !== 'offline') next.failingSince = null;
    next.via = null;
    next.viaDeviceId = null;
  }

  const become = (state: MonitorStatus, reason: MonitorReason | null, at: Date) => {
    const changed = gap || prev.lastCheckedAt === null || prev.state !== state || prev.reason !== reason;
    next.state = state;
    next.reason = reason;
    if (changed) periods.push({ state, reason, at });
  };

  if (probe.result === 'ok') {
    Object.assign(next, {
      lastOkAt: o.now, latencyMs: probe.latencyMs, failures: 0, failingSince: null, behindDeviceId: null,
      via: probe.via, viaDeviceId: probe.viaDeviceId, alertState: null,
    });
    become('online', null, o.now);
    return { next, periods, settle: false, recovered: prev.alertState === 'sent' };
  }

  if (probe.result === 'unknown') {
    Object.assign(next, { latencyMs: null, failures: 0, failingSince: null, behindDeviceId: null });
    // An outage that was alerted stays open until the target answers, so its
    // recovery is still told; one that wasn't is forgotten.
    if (next.alertState === 'deferred') next.alertState = null;
    become('unknown', probe.reason, o.now);
    return { next, periods, settle: false, recovered: false };
  }

  next.failures += 1;
  next.failingSince ??= o.now;
  next.latencyMs = null;
  if (prev.state === 'offline') {
    // Still offline. After a gap the outage goes on from now.
    become('offline', prev.reason, o.now);
    return { next, periods, settle: prev.alertState === 'deferred', recovered: false };
  }
  // Below the threshold what was known stands, except over a gap.
  if (gap) become('unknown', 'not_running', o.now);
  const settle = next.failures >= o.failThreshold || OUTSIDE.has(prev.reason);
  return { next, periods: gap ? periods.slice(0, 1) : periods, settle, recovered: false };
}

/** What the missed pings mean, from what the target is behind. */
export type Verdict =
  /** Something else explains it. */
  | { kind: 'outside'; reason: 'behind' | 'site_down' | 'own_network'; deviceId: number | null }
  /** The device above it hasn't been checked since: wait for that. */
  | { kind: 'wait' }
  /** The target itself. planned: maintenance, so the alert waits. */
  | { kind: 'alone'; planned: boolean };

export interface Settled { next: TargetState; periods: PeriodStart[]; alert: boolean }

/** Decide after step() asked for it. */
export function settle(cur: TargetState, verdict: Verdict, o: StepOptions): Settled {
  const next = { ...cur };
  if (verdict.kind === 'wait') return { next, periods: [], alert: false };

  if (verdict.kind === 'outside') {
    // Offline already, before this: it stays so. Its alert keeps waiting.
    if (cur.state === 'offline') return { next, periods: [], alert: false };
    const at = cur.failingSince ?? o.now;
    const changed = cur.state !== 'unknown' || cur.reason !== verdict.reason;
    Object.assign(next, {
      state: 'unknown', reason: verdict.reason, behindDeviceId: verdict.deviceId, failures: 0, failingSince: null,
    });
    return { next, periods: changed ? [{ state: 'unknown', reason: verdict.reason, at }] : [], alert: false };
  }

  // What was in the way has passed, or never was: now the target's own misses count.
  if (cur.failures < o.failThreshold && cur.state !== 'offline') return { next, periods: [], alert: false };

  const answeredBefore = cur.lastOkAt !== null;
  const reason: MonitorReason | null = answeredBefore ? null : 'never_answered';
  const periods: PeriodStart[] = cur.state === 'offline' ? [] : [{ state: 'offline', reason, at: cur.failingSince ?? o.now }];
  next.state = 'offline';
  next.reason = reason;
  next.behindDeviceId = null;
  // One that never answered may just not answer ping: shown, not alerted.
  const wanted = answeredBefore && cur.alertState !== 'sent';
  next.alertState = !wanted ? cur.alertState : verdict.planned ? 'deferred' : 'sent';
  return { next, periods, alert: wanted && !verdict.planned };
}

/** Uptime over a span, as a percentage; null while nothing is known. Unknown time isn't counted. */
export function uptimePercent(onlineSec: number, offlineSec: number): number | null {
  const known = onlineSec + offlineSec;
  return known > 0 ? Math.round((onlineSec / known) * 10_000) / 100 : null;
}
