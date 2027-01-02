import { logSafe } from '../utils/logSafe';
import { newlyDiscovered } from './discoveredAlerts';
import { Queue, Worker, Job } from 'bullmq';
import { hasRadios } from './mikrotik/capsman';
import { promoteToApi, readSshInfo, refreshOverSsh, type SshOnlyDevice } from './sshOnly';
import { checkApi, recordApiCheck, resolveUnspecifiedApiPort } from './apiCheck';
import { resolveUnknownDeviceSerial } from './unknownDeviceSerial';
import { apiCheckIntervalMs } from '../utils/sshOnly';
import { cleanOverrides, effectiveValues } from '../utils/pollOverrides';
import { createRedisConnection, onQueueError, redis } from '../config/redis';
import { query, queryOne } from '../config/database';
import { dropSessions, pooledSessionCount } from './mikrotik/sessionPool';
import { readLoad, type LoadReading } from './processLoad';
import { DeviceCollector, DeviceRow } from './mikrotik/DeviceCollector';
import { writeClientCounts } from './clientCounts';
import { Server as SocketServer } from 'socket.io';
import { getWriteApi } from '../config/influxdb';
import { Point } from '@influxdata/influxdb-client';
import { alertService } from './AlertService';
import { logAlertCandidates } from '../utils/logAlerts';
import { firewallPacketLogSql } from '../utils/firewallEventSql';
import { runConfigHealth } from './changeGuard/configHealth';
import { liftExpiredBlocks } from './clientBlock';
import { sweepRemoteSites } from './remoteSiteExpiry';
import { runAllSources } from './clientIpSources';
import { runAllConsoles } from './unifi';
import { snapshotDue, CONFIG_CHANGE_LINE_SQL, type SnapshotReason } from '../utils/snapshotGate';
import type { GuardDevice } from './changeGuard/ChangeGuard';
import { cronMatches } from '../utils/cron';
import { reconcileProxyUsage } from './ProxyUsageService';
import { checkInterfaceErrors, purgeInterfaceErrorEvents } from './interfaceErrors';
import { checkOptics, purgeOpticReadings } from './opticLevels';
import { checkLinkSpeeds } from './linkSpeed';
import { checkWireGuardStale } from './wireguardStale';
import { checkRoutingPeers } from './routingPeerAlerts';
import { checkTunnels } from './tunnelAlerts';
import { checkMlag } from './mlag';
import { isRestoring, scheduleTick as platformBackupTick } from './platformBackup/service';
import { MONITOR_SAMPLE_DAYS, MONITORED_CLIENT } from '../utils/monitorTargets';
import { renewalTick as deviceCertRenewalTick } from './deviceCa';
import { proxyRenewalTick } from './proxyCerts';
import { resolveModules, describeDisabled } from '../utils/pollModules';
import { updateAvailable } from '../utils/rosVersion';
import { withMirrorUpdate } from '../utils/firmwareMirror';
import { mirrorVersions, flagMirrorUpdates } from './firmwareMirror';
import { certExpiryState, needsAttention, describeCert } from '../utils/certExpiry';
import { offlineAction, recoveryAlert, describeDuration } from '../utils/intermittent';
import {
  failedPollsBeforeOffline, shouldMarkOffline, siteOutageMessage, SAME_MISS_SEC,
  recoveryKind, siteRecoveryMessage, inStartupGrace, type OfflineAlert,
} from '../utils/pollFailures';
import { plannedOutages, siteGoingQuiet } from './offlineAlerts';
import { CLOSE_PLANNED_SQL, extendPlannedOutage, openOutage } from './plannedDowntime';
import { considerLoginFailures } from './loginBans';
import { upstreamChain, dependencyVerdict, devicesBehind, behindMessage, refreshUpstreams } from './alertDependencies';
import { runHealthCheck } from './healthCheck';
import { checkWanFailover } from './wanFailover';
import { gateTtlSeconds, firstPollDelayMs, type PollLane } from '../utils/schedulerGate';
import { runPollJob, pollJobAborted } from '../utils/pollJobContext';
import { readMissingReleaseNotes, refreshCveFeed } from './cveFeed';
import { checkCveAlerts } from './cveAlerts';
import { checkDiskSpace } from './diskAlert';
import { maintainSessions, sessionTablesToPrune } from './netflow/sessionPartitions';
import { POLLER_ROLE, PROCESS_ID, EMIT_CHANNEL, HEARTBEAT_PREFIX } from './pollerRole';

// ─── Tuning ───────────────────────────────────────────────────────────────────

/** How long finished jobs are kept, and how many, per queue. */
const JOB_RETENTION_SEC = Number(process.env.POLLER_JOB_RETENTION_SEC || 3600);
const JOB_RETENTION_COUNT = Number(process.env.POLLER_JOB_RETENTION_COUNT || 5000);
const CLEANUP_BATCH = 5000;
const CLEANUP_MAX_PASSES = 400;

/**
 * How long a *pending* poll may wait before it is worthless.
 *
 * A periodic job that has waited longer than its own cadence has already been
 * superseded: running it produces a reading the next cycle would have taken
 * anyway, while occupying a worker the fleet needs. Retention limits do not
 * touch pending work, so a backlog accumulated before those limits existed sat
 * untouched — one reporter upgraded and still had 752,318 jobs queued, roughly
 * nine days of draining (#114).
 */
const STALE_WAIT_MS: Record<string, number> = {
  'poll-fast': 120_000,
  'poll-logs': 240_000,
  'poll-slow': 900_000,
};

/**
 * Worker concurrency, per queue.
 *
 * Was hardcoded at 3. Measured against a live fleet a fast poll takes ~1s at the
 * median but 13s at p90, so three workers sustain roughly 0.9 jobs/sec — while
 * sixty devices on a 30-second cadence arrive at 2.0/sec. Any fleet past about
 * twenty-five devices outruns the workers permanently, and the backlog is what
 * makes devices appear to stop reporting (#114).
 */
const POLL_CONCURRENCY = Math.max(1, Number(process.env.POLLER_CONCURRENCY || 12));

/** Scheduler tick — one fast poll per device per interval. */
// How often the scheduler looks at what's due. Each device's fast, slow and
// log polls have their own intervals (Settings, overridable per site and per
// device, #261), so this only needs to be as short as the shortest of them.
const POLL_INTERVAL_MS = Math.max(10_000, Number(process.env.POLLER_INTERVAL_MS || 10_000));

/**
 * Hard ceiling on a single poll.
 *
 * Without one, an unreachable device holds a worker for as long as its sockets
 * take to give up, and a handful of them starve every other device in the fleet.
 */
const JOB_TIMEOUT_MS = Math.max(5_000, Number(process.env.POLLER_JOB_TIMEOUT_MS || 45_000));

/**
 * Fails the job rather than letting it occupy a worker indefinitely, and
 * cancels its device sessions when it does (onTimeout). Without that the work
 * carried on after the job had already been counted as failed.
 */
function withTimeout<T>(work: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { onTimeout?.(); } catch { /* cancelling is best effort */ }
        reject(new Error(`${label} exceeded ${ms}ms`));
      }, ms);
    }),
  ]);
}


interface PollJob {
  deviceId: number;
  type: 'fast' | 'slow' | 'logs' | 'full' | 'macscan' | 'spectral' | 'apscan' | 'configsnap' | 'confighealth' | 'sshcheck';
}

/** Keep API sessions open between polls (#301); on unless switched off in Settings → Polling. */
/**
 * Sessions kept open between polls (#301) are opt-in: a long-lived session
 * to every device is a change in how the manager behaves on the network, so
 * it's switched on deliberately (Settings → Polling), not by upgrading.
 */
function persistentSessions(appSettings: Record<string, unknown>): boolean {
  return appSettings['poller_persistent_sessions'] === true;
}

/** Job types recorded under their own kind in device_poll_stats rather than their queue's. */
const OWN_STATS_ROW = new Set(['full', 'macscan', 'configsnap', 'confighealth', 'spectral', 'apscan']);

export class PollerService {
  private fastQueue: Queue;
  private slowQueue: Queue;
  private logsQueue: Queue;
  private fastWorker: Worker | null = null;
  private slowWorker: Worker | null = null;
  private logsWorker: Worker | null = null;
  private schedulerInterval: ReturnType<typeof setInterval> | null = null;
  private io: SocketServer | null = null;

  constructor() {
    const conn1 = createRedisConnection();
    const conn2 = createRedisConnection();
    const conn3 = createRedisConnection();

    // Retention is not optional. BullMQ keeps every finished job unless told
    // otherwise, and a poller enqueues forever — a four-device fleet had
    // accumulated 1.4M completed and 231k failed jobs, 2.5M Redis keys and
    // 1.16 GB, against a Redis with no maxmemory. Left alone it grows until the
    // host dies, and multi-million-element sorted sets slow every queue
    // operation long before that, which starves the very polling this serves.
    const defaultJobOptions = {
      removeOnComplete: { age: JOB_RETENTION_SEC, count: JOB_RETENTION_COUNT },
      removeOnFail:     { age: JOB_RETENTION_SEC, count: JOB_RETENTION_COUNT },
    };

    this.fastQueue = onQueueError(new Queue('poll-fast', { connection: conn1, defaultJobOptions }), 'poll-fast');
    this.slowQueue = onQueueError(new Queue('poll-slow', { connection: conn2, defaultJobOptions }), 'poll-slow');
    this.logsQueue = onQueueError(new Queue('poll-logs', { connection: conn3, defaultJobOptions }), 'poll-logs');
  }

  /** Queues in one place, so health reporting and cleanup cannot drift apart. */
  private get queues(): { name: string; queue: Queue }[] {
    return [
      { name: 'poll-fast', queue: this.fastQueue },
      { name: 'poll-slow', queue: this.slowQueue },
      { name: 'poll-logs', queue: this.logsQueue },
    ];
  }

  /**
   * Trim finished jobs left over from before retention existed.
   *
   * `defaultJobOptions` only governs jobs added from now on, so an installation
   * that has been running for weeks keeps its entire backlog until something
   * removes it. Bounded per pass and run in the background: cleaning millions of
   * keys in one call would block Redis for everything else.
   */
  async cleanupJobHistory(): Promise<void> {
    for (const { name, queue } of this.queues) {
      for (const state of ['completed', 'failed'] as const) {
        let removed = 0;
        try {
          for (let pass = 0; pass < CLEANUP_MAX_PASSES; pass++) {
            const ids = await queue.clean(JOB_RETENTION_SEC * 1000, CLEANUP_BATCH, state);
            removed += ids.length;
            if (ids.length < CLEANUP_BATCH) break;
          }
        } catch (e) {
          console.error(`[Poller] History cleanup failed for ${name}/${state}:`, (e as Error).message);
        }
        if (removed > 0) console.log(`[Poller] Trimmed ${removed} ${state} jobs from ${name}`);
      }
    }
  }

  /** Device id → site, for routing live updates; refreshed after a minute. */
  private deviceSite = new Map<number, { site: number | null; at: number }>();

  /**
   * Send a device's live update only to accounts that can see it: fleet-wide
   * ones ('fleet' room) and those with access to its site (P1-7).
   */
  private async emitForDevice(event: string, payload: Record<string, unknown>, deviceId: number): Promise<void> {
    if (!this.io) {
      // A worker process has no browsers: the API process sends it on (#301).
      if (POLLER_ROLE === 'worker') {
        void redis.publish(EMIT_CHANNEL, JSON.stringify({ event, payload, deviceId })).catch(() => {});
      }
      return;
    }
    let hit = this.deviceSite.get(deviceId);
    if (!hit || Date.now() - hit.at > 60_000) {
      const row = await queryOne<{ site_id: number | null }>(`SELECT site_id FROM devices WHERE id = $1`, [deviceId]).catch(() => null);
      hit = { site: row?.site_id ?? null, at: Date.now() };
      this.deviceSite.set(deviceId, hit);
    }
    let target = this.io.to('fleet');
    if (hit.site !== null) target = target.to(`site:${hit.site}`);
    target.emit(event, payload);
  }

  setSocketServer(io: SocketServer): void {
    this.io = io;
  }

  async start(): Promise<void> {
    this.startedAt = Date.now();
    const disabled = describeDisabled(resolveModules(await this.getAppSettings()));
    if (disabled) console.log(`[Poller] Collectors disabled by settings: ${disabled}`);
    // Worker containers (#301): POLLER_ROLE decides what runs here.
    if (POLLER_ROLE !== 'api') {
      this.startWorkers();
      this.startHeartbeat();
    }
    if (POLLER_ROLE !== 'worker') {
      this.startScheduler();
      this.startEmitRelay();
    }
    console.log(`PollerService started (role: ${POLLER_ROLE})`);
  }

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** A run of liftExpiredBlocks is in progress. */
  private liftingBlocks = false;
  /** A run of sweepRemoteSites is in progress. */
  private sweepingRemoteSites = false;
  /** A run of runAllSources is in progress. */
  private readingIpSources = false;
  private pruningHistory = false;
  /** A run of refreshUpstreams is in progress. */
  private refreshingUpstreams = false;
  /** The minute (ms since epoch / 60 000) this process last started scheduled backups. */
  private backupMinute = -1;
  /** When start() ran: missed polls just after aren't counted (D507). */
  private startedAt: number | null = null;
  private relay: ReturnType<typeof createRedisConnection> | null = null;

  /**
   * Tell poller health this process is here, with its workers and open
   * sessions (#301). Expires on its own if the process goes away.
   */
  private startHeartbeat(): void {
    const beat = () => {
      void redis.set(`${HEARTBEAT_PREFIX}${PROCESS_ID}`, JSON.stringify({
        role: POLLER_ROLE, concurrency: POLL_CONCURRENCY, sessions: pooledSessionCount(), at: Date.now(),
        load: readLoad(),
      }), 'EX', 45).catch(() => { /* health just won't count it this time */ });
    };
    beat();
    this.heartbeatTimer = setInterval(beat, 15_000);
    this.heartbeatTimer.unref();
  }

  /** Live updates published by worker processes, sent on to the browsers connected here. */
  private startEmitRelay(): void {
    const sub = createRedisConnection();
    this.relay = sub;
    sub.on('message', (_channel: string, raw: string) => {
      try {
        const m = JSON.parse(raw) as { event: string; payload: Record<string, unknown>; deviceId: number | null };
        if (typeof m.event !== 'string') return;
        if (m.deviceId == null) this.io?.emit(m.event, m.payload ?? {});
        else void this.emitForDevice(m.event, m.payload ?? {}, m.deviceId);
      } catch { /* not ours */ }
    });
    sub.on('error', () => { /* ioredis reconnects by itself */ });
    void sub.connect().then(() => sub.subscribe(EMIT_CHANNEL)).catch((e: Error) =>
      console.warn('[Poller] live-update relay not started:', e.message));
  }

  /**
   * The slowest fast polls, each split into connecting, waiting on the device
   * and the rest (database, processing, queue bookkeeping), so a slow site's
   * time can be pinned on its link, its router or the manager (#301).
   */
  private async slowestPolls(limit = 15): Promise<Record<string, unknown>[]> {
    const rows = await query<{
      id: number; name: string; site: string | null; duration: number; connect: number | null; collect: number | null;
      device: number | null; reused: boolean | null; error: string | null; at: string | null;
    }>(
      `SELECT d.id, d.name, s.name AS site, p.last_duration_ms AS duration, p.last_connect_ms AS connect,
              p.last_collect_ms AS collect, p.last_device_ms AS device, p.last_session_reused AS reused,
              p.last_error AS error, p.last_attempt_at AS at
         FROM device_poll_stats p
         JOIN devices d ON d.id = p.device_id
         LEFT JOIN sites s ON s.id = d.site_id
        WHERE p.kind = 'fast' AND p.last_duration_ms IS NOT NULL AND d.status != 'disabled'
        ORDER BY p.last_duration_ms DESC
        LIMIT $1`, [limit]).catch(() => []);
    return rows.map((r) => ({
      id: r.id, name: r.name, site: r.site, total_ms: r.duration,
      connect_ms: r.connect, device_ms: r.device,
      // Everything not spent connecting or waiting on the device.
      other_ms: r.connect == null || r.device == null ? null : Math.max(0, r.duration - r.connect - r.device),
      reused: r.reused, error: r.error, at: r.at,
    }));
  }

  /** Every process running poll workers, from their heartbeats. */
  private async pollerProcesses(): Promise<{ id: string; role: string; concurrency: number; sessions: number; load: LoadReading | null }[]> {
    try {
      const keys = await redis.keys(`${HEARTBEAT_PREFIX}*`);
      if (!keys.length) return [];
      const vals = await redis.mget(...keys);
      return keys.flatMap((k, i) => {
        try {
          const v = JSON.parse(vals[i] ?? '') as { role: string; concurrency: number; sessions: number; load?: LoadReading };
          return [{ id: k.slice(HEARTBEAT_PREFIX.length), role: v.role, concurrency: Number(v.concurrency) || 0, sessions: Number(v.sessions) || 0, load: v.load ?? null }];
        } catch { return []; }
      });
    } catch { return []; }
  }

  /** A live update for every browser (no device to scope it by). */
  private broadcast(event: string, payload: Record<string, unknown>): void {
    if (this.io) { this.io.emit(event, payload); return; }
    if (POLLER_ROLE === 'worker') {
      void redis.publish(EMIT_CHANNEL, JSON.stringify({ event, payload, deviceId: null })).catch(() => {});
    }
  }

  async stop(): Promise<void> {
    if (this.schedulerInterval) {
      clearInterval(this.schedulerInterval);
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    await redis.del(`${HEARTBEAT_PREFIX}${PROCESS_ID}`).catch(() => {});
    this.relay?.disconnect();
    await this.fastWorker?.close();
    await this.slowWorker?.close();
    await this.logsWorker?.close();
    await this.fastQueue.close();
    await this.slowQueue.close();
    await this.logsQueue.close();
  }

  async scheduleDeviceSync(deviceId: number, type: PollJob['type'] = 'full'): Promise<void> {
    const jobData: PollJob = { deviceId, type };

    /**
     * Deduplication is delegated to BullMQ rather than guarded by a lock.
     *
     * The previous attempt used a Redis key with a TTL, which fails in exactly
     * the situation it exists for: with a large backlog a job waits hours, the
     * TTL lapses long before it runs, and the scheduler enqueues another every
     * cycle. A deterministic job id cannot lapse — while a job for this device
     * and kind exists in any state, adding it again is a no-op.
     *
     * That requires finished jobs to be removed immediately, or the id would
     * stay taken and the device would never be polled again. Losing that history
     * costs nothing now: device_poll_stats records every attempt, its duration
     * and its error, which is more useful than the job payload ever was.
     */
    const periodic = {
      // Hyphens, not colons: BullMQ reserves ':' for its own key structure and
      // rejects a custom id containing one. Getting this wrong throws on every
      // enqueue, which stops the scheduler dead — caught only by exercising the
      // id directly rather than trusting the format.
      jobId: `poll-${type}-${deviceId}`,
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 1,
    };

    if (type === 'full') {
      await this.fastQueue.add('device-full-sync', jobData, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      });
    // Periodic polls are not retried in-job: the schedule is the retry. A device
    // that just failed to answer is unlikely to answer a second later, and each
    // extra attempt occupies a worker for up to the job timeout. On a fleet with
    // several devices down that doubles the capacity they waste, which is exactly
    // the capacity the rest of the fleet is short of (#114). Historically this
    // also doubled the recorded failure count: 231k failed jobs on a four-device
    // fleet turned out to be ~1,000 hours of genuine downtime, counted twice.
    } else if (type === 'fast') {
      await this.fastQueue.add('device-fast-poll', jobData, periodic);
    } else if (type === 'slow') {
      await this.slowQueue.add('device-slow-poll', jobData, periodic);
    } else if (type === 'logs') {
      await this.logsQueue.add('device-logs-poll', jobData, periodic);
    } else if (type === 'macscan') {
      await this.fastQueue.add('device-macscan', jobData, periodic);
    } else if (type === 'sshcheck') {
      await this.fastQueue.add('device-sshcheck', jobData, periodic);
    } else if (type === 'spectral') {
      await this.slowQueue.add('device-spectral', jobData, periodic);
    } else if (type === 'apscan') {
      await this.slowQueue.add('device-apscan', jobData, periodic);
    } else if (type === 'configsnap') {
      await this.slowQueue.add('device-configsnap', jobData, periodic);
    } else if (type === 'confighealth') {
      await this.slowQueue.add('device-confighealth', jobData, periodic);
    }
  }

  private startScheduler(): void {
    this.schedulerInterval = setInterval(() => { void this.guardedCycle(); }, POLL_INTERVAL_MS);

    // Also run immediately
    setTimeout(() => { void this.guardedCycle(); }, 5000);
  }

  /** True while a scheduling cycle is running (J10). */
  private cycleRunning = false;

  /**
   * One cycle at a time. During a Redis outage each cycle blocks on its queue
   * calls; without this, every tick started another, and when Redis came back
   * dozens of stacked cycles fired at once (outside review J10). A tick that
   * finds the previous cycle still running is skipped.
   */
  private async guardedCycle(): Promise<void> {
    // A platform restore is replacing the data; the restart that follows resumes polling.
    if (this.cycleRunning || isRestoring()) return;
    this.cycleRunning = true;
    try {
      await this.schedulePollCycle();
    } finally {
      this.cycleRunning = false;
    }
  }

  private async schedulePollCycle(): Promise<void> {
    try {
      const appSettings = await this.getAppSettings();
      const reverseDnsEnabled = appSettings['reverse_dns_enabled'] === true;
      const spectralEnabled       = appSettings['spectral_scan_enabled'] === true;
      const spectralIntervalHours = (appSettings['spectral_scan_interval_hours'] as number) || 24;
      const apScanEnabled         = appSettings['ap_scan_enabled'] === true;
      const apScanIntervalHours   = (appSettings['ap_scan_interval_hours'] as number) || 24;
      const backupScheduleEnabled = appSettings['backup_schedule_enabled'] === true;
      const backupScheduleCron    = (appSettings['backup_schedule_cron'] as string) || '0 2 * * *';
      // Schedules are the operator's local time, not the container's (#117).
      const appTimezone           = (appSettings['app_timezone'] as string) || 'UTC';
      const configHealthEnabled     = appSettings['config_health_enabled'] !== false;
      const configHealthIntervalMin = (appSettings['config_health_interval_min'] as number) || 60;

      const devices = await query<DeviceRow & { poll_overrides?: unknown; site_id?: number | null }>(
        `SELECT * FROM devices WHERE status != 'disabled'`
      );
      // Per-site and per-device overrides (#261). The global intervals in
      // Settings used to be saved and never read: polls ran every 30 s, 5 min
      // and 1 min whatever they said.
      const siteRows = await query<{ id: number; poll_overrides: unknown }>(`SELECT id, poll_overrides FROM sites`).catch(() => []);
      const siteOverrides = new Map(siteRows.map((r) => [r.id, cleanOverrides(r.poll_overrides)]));
      const slowWindows = new Map<number, number>();

      const now = Date.now();
      for (const device of devices) {
        const eff = effectiveValues(appSettings, siteOverrides.get(device.site_id ?? -1) ?? null, cleanOverrides(device.poll_overrides));
        const configSnapEnabled = eff.configSnapEnabled;
        const configSnapIntervalMin = eff.configSnapMin;
        slowWindows.set(device.id, eff.slowSec);
        if (device.force_add_pending) {
          const type = device.ssh_only ? 'sshcheck' : 'fast';
          const interval = device.ssh_only ? 60_000 : eff.fastSec * 1000;
          const key = `poll:${type}:${device.id}`;
          if (now - (await this.getTimestamp(key)) > interval - POLL_INTERVAL_MS / 2) {
            await this.scheduleDeviceSync(device.id, type);
            await this.setTimestamp(key, now, interval);
          }
          continue;
        }
        // Added over SSH only (#174): no API polling. A check every minute reads
        // the basics over SSH and retries the API; config history still works,
        // since it is an SSH export.
        if (device.ssh_only) {
          const sshKey = `poll:sshcheck:${device.id}`;
          if (now - (await this.getTimestamp(sshKey)) > 60_000) {
            await this.scheduleDeviceSync(device.id, 'sshcheck');
            await this.setTimestamp(sshKey, now, 60_000);
          }
          if (configSnapEnabled) {
            const configKey = `poll:configsnap:${device.id}`;
            if (now - (await this.getTimestamp(configKey)) > configSnapIntervalMin * 60_000) {
              await this.scheduleDeviceSync(device.id, 'configsnap');
              await this.setTimestamp(configKey, now, configSnapIntervalMin * 60_000);
            }
          }
          continue;
        }

        // Fast, slow and log polls, each at the device's own interval. A small
        // allowance absorbs scheduler jitter, so a 30 s poll doesn't slip to 40.
        const due = async (lane: PollLane, ms: number): Promise<boolean> => {
          const key = `poll:${lane}:${device.id}`;
          const last = await this.readGate(key);
          // Nothing recorded (down longer than an interval, Redis lost its
          // keys, or a new device): the lanes start staggered, not all at once (D507).
          if (last === null) {
            const delay = firstPollDelayMs(lane, device.id, ms);
            if (delay > POLL_INTERVAL_MS / 2) {
              await this.setTimestamp(key, now - ms + delay, ms);
              return false;
            }
          } else if (now - last <= ms - POLL_INTERVAL_MS / 2) return false;
          await this.setTimestamp(key, now, ms);
          return true;
        };
        if (await due('fast', eff.fastSec * 1000)) await this.scheduleDeviceSync(device.id, 'fast');
        if (await due('slow', eff.slowSec * 1000)) await this.scheduleDeviceSync(device.id, 'slow');
        if (await due('logs', eff.logsSec * 1000)) await this.scheduleDeviceSync(device.id, 'logs');

        // MAC scan — switches only
        if (eff.macScanEnabled && device.device_type === 'switch') {
          if (await due('macscan', eff.macScanSec * 1000)) await this.scheduleDeviceSync(device.id, 'macscan');
        }

        // Spectral scan — devices with radios (an all-in-one router too), user-configured interval (default 24h)
        if (spectralEnabled && hasRadios(device as DeviceRow & { wifi_role?: string | null })) {
          const spectralKey = `poll:spectral:${device.id}`;
          const lastSpectral = await this.getTimestamp(spectralKey);
          if (now - lastSpectral > spectralIntervalHours * 3_600_000) {
            await this.scheduleDeviceSync(device.id, 'spectral');
            await this.setTimestamp(spectralKey, now, spectralIntervalHours * 3_600_000);
          }
        }

        // AP scan — devices with radios, user-configured interval (default 24h)
        if (apScanEnabled && hasRadios(device as DeviceRow & { wifi_role?: string | null })) {
          const apScanKey = `poll:apscan:${device.id}`;
          const lastApScan = await this.getTimestamp(apScanKey);
          if (now - lastApScan > apScanIntervalHours * 3_600_000) {
            await this.scheduleDeviceSync(device.id, 'apscan');
            await this.setTimestamp(apScanKey, now, apScanIntervalHours * 3_600_000);
          }
        }

        // Config snapshot — capture config history & detect drift, user-configured
        // interval (default 60min). The snapshot itself dedups by content hash, so
        // this only stores a new row when the device config actually changed.
        if (configSnapEnabled) {
          const configKey = `poll:configsnap:${device.id}`;
          const lastConfig = await this.getTimestamp(configKey);
          if (now - lastConfig > configSnapIntervalMin * 60_000) {
            await this.scheduleDeviceSync(device.id, 'configsnap');
            // Keep the gate key alive for the full interval (+ buffer) so the
            // snapshot honours the configured cadence rather than the default TTL.
            await this.setTimestamp(configKey, now, configSnapIntervalMin * 60_000);
          }
        }

        // Config Health — audit for configurations RouterOS accepted but that do
        // not work. Own cadence (default 60min) because it costs a full state read.
        if (configHealthEnabled) {
          const healthKey = `poll:confighealth:${device.id}`;
          const lastHealth = await this.getTimestamp(healthKey);
          if (now - lastHealth > configHealthIntervalMin * 60_000) {
            await this.scheduleDeviceSync(device.id, 'confighealth');
            await this.setTimestamp(healthKey, now, configHealthIntervalMin * 60_000);
          }
        }
      }

      // Reverse DNS enrichment — global, runs every 5 minutes when enabled
      if (reverseDnsEnabled) {
        const rdnsKey = 'task:reverse_dns';
        const lastRdns = await this.getTimestamp(rdnsKey);
        if (now - lastRdns > 300_000) {
          await this.setTimestamp(rdnsKey, now, 300_000);
          this.resolveClientHostnames().catch((e) =>
            console.error('[Poller] Reverse DNS error:', e)
          );
        }
      }

      // Stale topology-link cleanup — runs every 15 minutes.
      // Removes neighbor rows whose reporting device missed enough slow polls
      // (slow poll = 5 min; 20-min window = 4 missed polls) without being
      // explicitly marked offline, e.g. after a crash.
      const staleLinksKey = 'task:stale_topology_links';
      const lastStaleLinks = await this.getTimestamp(staleLinksKey);
      if (now - lastStaleLinks > 900_000) {
        await this.setTimestamp(staleLinksKey, now, 900_000);
        // Four missed slow polls, at each device's own slow interval (at least
        // 20 minutes): a site polled every 30 minutes keeps its links (#261).
        const ids = [...slowWindows.keys()];
        query(
          `DELETE FROM topology_links tl
            USING (SELECT unnest($1::int[]) AS id, unnest($2::int[]) AS secs) w
            WHERE tl.from_device_id = w.id
              AND tl.discovered_at < NOW() - make_interval(secs => GREATEST(1200, w.secs * 4))`,
          [ids, ids.map((id) => slowWindows.get(id)!)])
          .then(() => query(
            `DELETE FROM topology_links WHERE discovered_at < NOW() - INTERVAL '20 minutes'
               AND NOT (from_device_id = ANY($1::int[]))`, [ids]))
          .catch((e) => console.error('[Poller] Stale topology-link cleanup error:', e));
      }

      // Certificate expiry — hourly (#143).
      //
      // The cert_expiry alert has been declared, styled, routed to webhooks and
      // given a default rule of "14 days, once a day" since long before
      // anything read a certificate. Nothing ever dispatched it, so an operator
      // could enable the rule and wait indefinitely. This is the producer.
      //
      // Hourly is frequent enough for a threshold measured in days, and the
      // rule's own cooldown decides how often anyone is actually told.
      const certKey = 'task:cert_expiry';
      const lastCert = await this.getTimestamp(certKey);
      if (now - lastCert > 3_600_000) {
        await this.setTimestamp(certKey, now, 3_600_000);
        this.checkCertificateExpiry()
          .catch((e) => console.error('[Poller] Certificate expiry check failed:', e));
      }

      // Stale WireGuard peers (#208) — every 5 minutes, after slow polls have
      // refreshed the handshakes. Does nothing while the rule is off.
      const wgKey = 'task:wireguard_stale';
      const lastWg = await this.getTimestamp(wgKey);
      if (now - lastWg > 300_000) {
        await this.setTimestamp(wgKey, now, 300_000);
        checkWireGuardStale().catch((e) => console.error('[Poller] WireGuard stale check failed:', e));
      }

      // BGP sessions and OSPF neighbours down (#279) — every minute, from what
      // the slow polls stored. Does nothing while the rule is off.
      const rpKey = 'task:routing_peer_down';
      const lastRp = await this.getTimestamp(rpKey);
      if (now - lastRp > 60_000) {
        await this.setTimestamp(rpKey, now, 60_000);
        checkRoutingPeers().catch((e) => console.error('[Poller] Routing peer check failed:', e));
      }

      // IPsec peers, EoIP/GRE/IPIP tunnels and PPPoE clients down (#310) —
      // every minute, from what the slow polls stored. Nothing while the rule is off.
      const tnKey = 'task:tunnel_down';
      const lastTn = await this.getTimestamp(tnKey);
      if (now - lastTn > 60_000) {
        await this.setTimestamp(tnKey, now, 60_000);
        checkTunnels().catch((e) => console.error('[Poller] Tunnel check failed:', e));
      }

      // MLAG degraded (#376) — every minute, from what the slow polls stored
      // and the MLAG log events. Nothing while the rule is off or without MLAG.
      const mlKey = 'task:mlag_degraded';
      const lastMl = await this.getTimestamp(mlKey);
      if (now - lastMl > 60_000) {
        await this.setTimestamp(mlKey, now, 60_000);
        checkMlag().catch((e) => console.error('[Poller] MLAG check failed:', e));
      }

      // Interface errors and flapping (#249) — every minute, from what the
      // fast polls recorded. Does nothing while both rules are off. The week-old
      // rows are cleared once an hour.
      const ifErrKey = 'task:interface_errors';
      const lastIfErr = await this.getTimestamp(ifErrKey);
      if (now - lastIfErr > 60_000) {
        await this.setTimestamp(ifErrKey, now, 60_000);
        checkInterfaceErrors().catch((e) => console.error('[Poller] Interface error check failed:', e));
      }
      const ifErrPurgeKey = 'task:interface_errors_purge';
      const lastIfErrPurge = await this.getTimestamp(ifErrPurgeKey);
      if (now - lastIfErrPurge > 3_600_000) {
        await this.setTimestamp(ifErrPurgeKey, now, 3_600_000);
        purgeInterfaceErrorEvents().catch((e) => console.error('[Poller] Interface error purge failed:', e));
        purgeOpticReadings().catch((e) => console.error('[Poller] Optic reading purge failed:', e));
      }

      // Optic light levels — every 5 minutes, after slow polls have read them.
      // Does nothing while the rule is off.
      const opticKey = 'task:optic_degraded';
      const lastOptic = await this.getTimestamp(opticKey);
      if (now - lastOptic > 300_000) {
        await this.setTimestamp(opticKey, now, 300_000);
        checkOptics().catch((e) => console.error('[Poller] Optic check failed:', e));
      }

      // Link speed drops (D85) — every 5 minutes, after slow polls have read
      // each port's rate and duplex. Does nothing while the rule is off.
      const linkKey = 'task:link_speed_drop';
      if (now - (await this.getTimestamp(linkKey)) > 300_000) {
        await this.setTimestamp(linkKey, now, 300_000);
        checkLinkSpeeds().catch((e) => console.error('[Poller] Link speed check failed:', e));
      }

      // Stale pending sweep — every 5 minutes. Cheap when there is nothing to do,
      // and it means a backlog from any cause self-heals rather than requiring
      // an operator to notice it.
      const staleKey = 'task:stale_pending';
      const lastStale = await this.getTimestamp(staleKey);
      if (now - lastStale > 300_000) {
        await this.setTimestamp(staleKey, now, 300_000);
        this.dropStalePending().catch((e) =>
          console.error('[Poller] Stale-pending sweep error:', e));
      }

      // Firmware update check — runs once per day
      const firmwareKey = 'task:firmware_check';
      const lastFirmware = await this.getTimestamp(firmwareKey);
      // Local-Only Mode: each device contacts MikroTik itself for this, so on an
      // isolated network it can only fail, once a day, on every device.
      if (appSettings['device_update_check_enabled'] !== false && now - lastFirmware > 86_400_000) {
        await this.setTimestamp(firmwareKey, now, 86_400_000);
        // Over the API; an SSH-only device (#174) has none yet.
        this.checkAllDevicesFirmware(devices.filter((d) => !d.ssh_only)).catch((e) =>
          console.error('[Poller] Firmware check error:', e)
        );
      }

      // Devices on a package mirror (#482): flag the ones it holds a newer
      // version for. Database only, no device is contacted, so it runs in Dark
      // Site Mode too, where the daily check above never does, and soon after
      // a sync or a device joining the mirror.
      const mirrorKey = 'task:mirror_updates';
      if (now - await this.getTimestamp(mirrorKey) > 10 * 60_000) {
        await this.setTimestamp(mirrorKey, now, 10 * 60_000);
        this.flagMirrorUpdates().catch((e) =>
          console.error('[Poller] Mirror update check error:', e));
      }

      // RouterOS vulnerability list (#175) — once a day, unless Local-Only Mode
      // turned it off. One request to NVD and one to CISA for the whole fleet.
      const cveKey = 'task:cve_feed';
      const lastCve = await this.getTimestamp(cveKey);
      if (appSettings['cve_feed_enabled'] !== false && now - lastCve > 86_400_000) {
        await this.setTimestamp(cveKey, now, 86_400_000);
        refreshCveFeed().catch((e) =>
          console.warn('[Poller] RouterOS vulnerability list not refreshed:', (e as Error).message))
          // Then any new serious CVE affecting the fleet (#224), against the
          // stored list even when the refresh failed (offline, say).
          .finally(() => checkCveAlerts().catch((e) =>
            console.warn('[Poller] CVE alert check failed:', (e as Error).message)));
      } else if (appSettings['cve_feed_enabled'] !== false) {
        // A release the fleet has only just moved to, or an update that reads
        // more notes, shouldn't show fixed CVEs as open for up to a day (PR #769).
        const notesKey = 'task:release_notes';
        if (now - await this.getTimestamp(notesKey) > 3_600_000) {
          await this.setTimestamp(notesKey, now, 3_600_000);
          readMissingReleaseNotes().catch((e) =>
            console.warn('[Poller] Release notes not read:', (e as Error).message));
        }
      }

      // NetFlow data retention — runs once per day. Purges old client_traffic
      // points from InfluxDB and old daily rollups from Postgres.
      const netflowPruneKey = 'task:netflow_retention';
      const lastNetflowPrune = await this.getTimestamp(netflowPruneKey);
      if (now - lastNetflowPrune > 86_400_000) {
        await this.setTimestamp(netflowPruneKey, now, 86_400_000);
        this.purgeNetflowData().catch((e) =>
          console.error('[Poller] NetFlow retention error:', e)
        );
      }

      // Stale client pruning — runs once per hour
      // Deletes inactive client records not seen for longer than retention_clients_days.
      const pruneKey = 'task:prune_clients';
      const lastPrune = await this.getTimestamp(pruneKey);
      if (now - lastPrune > 3_600_000) {
        await this.setTimestamp(pruneKey, now, 3_600_000);
        this.pruneStaleClients(appSettings).catch((e) =>
          console.error('[Poller] Client prune error:', e)
        );
      }

      // Event pruning — runs once per hour.
      //
      // retention_events_days has existed as a setting since the table did, was
      // seeded by the migration, and was read by nothing. Meanwhile events grew
      // to 95% of the database on a five-device fleet. A retention control that
      // does not retain is worse than none, because it is believed.
      const eventPruneKey = 'task:prune_events';
      const lastEventPrune = await this.getTimestamp(eventPruneKey);
      if (now - lastEventPrune > 3_600_000) {
        await this.setTimestamp(eventPruneKey, now, 3_600_000);
        this.pruneOldEvents(appSettings).catch((e) =>
          console.error('[Poller] Event prune error:', e)
        );
        this.pruneProxyConnections(appSettings).catch((e) =>
          console.error('[Poller] Proxy prune error:', e)
        );
        // Once a day, recompute the last 48 hours of the proxy usage rollup from the raw
        // rows, so a crash or a rolling deploy cannot leave it drifting.
        const reconcileKey = 'task:proxy_usage_reconcile';
        if (now - await this.getTimestamp(reconcileKey) > 86_400_000) {
          await this.setTimestamp(reconcileKey, now, 86_400_000);
          reconcileProxyUsage().catch((e) =>
            console.error('[Poller] Proxy usage reconcile error:', e)
          );
        }
        void maintainSessions();
        // A long one (a retention just lowered, on a big table) may still be going.
        if (!this.pruningHistory) {
          this.pruningHistory = true;
          this.pruneHistoryTables(appSettings)
            .catch((e) => console.error('[Poller] History prune error:', e))
            .finally(() => { this.pruningHistory = false; });
        }
      }

      // The disk MikroMan is on, every five minutes (#771).
      const diskKey = 'task:disk_space';
      if (now - await this.getTimestamp(diskKey) > 300_000) {
        await this.setTimestamp(diskKey, now, 300_000);
        checkDiskSpace().catch((e) => console.error('[Poller] Disk space check error:', e));
      }

      // Platform backups of MikroMan itself — checked every minute; the
      // schedule's own last-run time stops a double run.
      platformBackupTick(appTimezone).catch((e) => console.error('[Poller] Platform backup schedule error:', e));
      deviceCertRenewalTick().catch((e) => console.error('[Poller] Device certificate renewal error:', e));
      proxyRenewalTick().catch((e) => console.error('[Poller] Reverse proxy certificate renewal error:', e));

      // Client IPs from gateways that aren't MikroTiks, every five minutes.
      const ipSourcesKey = 'task:client_ip_sources';
      if (!this.readingIpSources && now - await this.getTimestamp(ipSourcesKey) > 295_000) {
        await this.setTimestamp(ipSourcesKey, now, 600_000);
        this.readingIpSources = true;
        runAllSources()
          .catch((e) => console.error('[Poller] Client IP sources error:', e))
          .finally(() => { this.readingIpSources = false; });
      }

      // UniFi consoles' devices and clients, every minute (runAllConsoles
      // skips a run while the last is still going).
      const unifiKey = 'task:unifi_consoles';
      if (now - await this.getTimestamp(unifiKey) > 55_000) {
        await this.setTimestamp(unifiKey, now, 300_000);
        runAllConsoles().catch((e) => console.error('[Poller] UniFi consoles error:', e));
      }

      // Each online device's way up, for alert dependencies (D507).
      const upstreamKey = 'task:upstream_refresh';
      if (!this.refreshingUpstreams && now - await this.getTimestamp(upstreamKey) > 295_000) {
        await this.setTimestamp(upstreamKey, now, 600_000);
        this.refreshingUpstreams = true;
        refreshUpstreams()
          .catch((e) => console.error('[Poller] Upstream refresh error:', e))
          .finally(() => { this.refreshingUpstreams = false; });
      }

      // Timed client blocks that have run out: the devices can't lift them themselves.
      const blockKey = 'task:client_block_expiry';
      if (!this.liftingBlocks && now - await this.getTimestamp(blockKey) > 55_000) {
        await this.setTimestamp(blockKey, now, 120_000);
        this.liftingBlocks = true;
        liftExpiredBlocks()
          .catch((e) => console.error('[Poller] Client block expiry error:', e))
          .finally(() => { this.liftingBlocks = false; });
      }

      // Remote sites (#567): first connections recorded, and a site that never
      // connected in time has its hub peer removed through Change Guard.
      const remoteSitesKey = 'task:remote_site_expiry';
      if (!this.sweepingRemoteSites && now - await this.getTimestamp(remoteSitesKey) > 55_000) {
        await this.setTimestamp(remoteSitesKey, now, 120_000);
        this.sweepingRemoteSites = true;
        sweepRemoteSites()
          .catch((e) => console.error('[Poller] Remote site expiry error:', e))
          .finally(() => { this.sweepingRemoteSites = false; });
      }

      // Scheduled backups: once in each minute the cron expression matches. The
      // scheduler ticks every 10 s, so the minute is claimed, in this process and
      // in Redis for a second one. It used to be "not within an hour of the last
      // run", which silently skipped a run whose time was moved to a few minutes
      // ahead within an hour of the previous one, even across a restart (#641).
      const tickDate = new Date(now);
      const minute = Math.floor(now / 60_000);
      if (backupScheduleEnabled && minute !== this.backupMinute && cronMatches(backupScheduleCron, tickDate, appTimezone)) {
        this.backupMinute = minute;
        if (await this.claimBackupMinute(minute)) {
          // A few at a time, a run can outlast a frequent schedule: never two at once.
          if (this.scheduledBackupsRunning) {
            console.warn('[Poller] Scheduled backup skipped: the previous one is still running');
          } else {
            this.scheduledBackupsRunning = true;
            this.runScheduledBackups()
              .catch((e) => console.error('[Poller] Scheduled backup error:', e))
              .finally(() => { this.scheduledBackupsRunning = false; });
          }
        }
      }
    } catch (err) {
      console.error('Scheduler error:', err);
    }
  }

  private async getAppSettings(): Promise<Record<string, unknown>> {
    try {
      // Every setting, not a list of keys. A list drifted: Config Health's
      // on/off switch and interval were read here but never selected, so
      // turning it off did nothing and it always ran hourly.
      const rows = await query<{ key: string; value: unknown }>(
        `SELECT key, value FROM app_settings`
      );
      const map: Record<string, unknown> = {};
      for (const row of rows) map[row.key] = row.value;
      return map;
    } catch {
      return {};
    }
  }


  private scheduledBackupsRunning = false;

  private async runScheduledBackups(): Promise<void> {
    const { BackupService } = await import('./BackupService');
    const { backupFleet } = await import('./fleetBackup');
    const backupService = new BackupService();
    const devices = await query<{
      id: number; name: string; ip_address: string; ssh_port: number;
      ssh_username: string; ssh_password_encrypted: string;
      api_username: string; api_password_encrypted: string; jump_host_id: number | null;
    }>(`SELECT id, name, ip_address, ssh_port, ssh_username, ssh_password_encrypted,
               api_username, api_password_encrypted, jump_host_id
        FROM devices WHERE status = 'online'`);
    console.log(`[Poller] Starting scheduled backup for ${devices.length} online device(s)`);
    // A few at a time, not every device at once (fleetBackup.ts).
    const results = await backupFleet(devices, (d) => backupService.createBackup(d, 'Scheduled backup', 'scheduled'));
    for (const r of results) {
      if (!r.ok) console.error(`[Poller] Scheduled backup of ${r.name} (id ${r.id}) failed: ${r.error}`);
    }
    const succeeded = results.filter((r) => r.ok).length;
    console.log(`[Poller] Scheduled backup complete: ${succeeded}/${devices.length} succeeded`);
  }

  /**
   * Claims a minute for scheduled backups across processes. True if this
   * process got it, or if Redis can't be reached (the in-process minute still
   * stops a repeat on the next tick).
   */
  private async claimBackupMinute(minute: number): Promise<boolean> {
    try {
      const { redis } = await import('../config/redis');
      return (await redis.set(`task:scheduled_backup:${minute}`, String(Date.now()), 'EX', 180, 'NX')) === 'OK';
    } catch {
      return true;
    }
  }

  /**
   * Addresses reverse DNS had no name for, and when to ask again (D486). Without
   * it every run asked the same first 50 addresses, and when those had no
   * record the rest were never asked at all.
   */
  private rdnsMisses = new Map<string, number>();

  private async resolveClientHostnames(): Promise<void> {
    const { reverse } = await import('dns/promises');

    const now = Date.now();
    for (const [ip, until] of this.rdnsMisses) if (until <= now) this.rdnsMisses.delete(ip);
    const candidates = await query<{ mac_address: string; ip_address: string }>(
      `SELECT DISTINCT ON (ip_address) mac_address, ip_address
       FROM clients
       WHERE ip_address IS NOT NULL AND ip_address != ''
         AND (hostname IS NULL OR hostname = '')
       ORDER BY ip_address, last_seen DESC
       LIMIT 2000`
    );
    // 50 a run, skipping addresses that had no name in the last six hours.
    const clients = candidates.filter((c) => !this.rdnsMisses.has(c.ip_address)).slice(0, 50);
    if (clients.length === 0) return;

    const results = await Promise.allSettled(
      clients.map(async (c) => {
        const names = await reverse(c.ip_address);
        return { mac: c.mac_address, ip: c.ip_address, hostname: names[0] };
      })
    );

    let updated = 0;
    results.forEach((r, i) => {
      if (r.status === 'rejected' || !r.value.hostname) this.rdnsMisses.set(clients[i].ip_address, now + 6 * 3_600_000);
    });
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.hostname) {
        // Only the records holding the address that was looked up. The name
        // comes from the manager's own resolver; written to every record of the
        // MAC it landed on other sites' clients too (outside review P2-19).
        await query(
          `UPDATE clients SET hostname = $1
           WHERE mac_address = $2 AND ip_address = $3 AND (hostname IS NULL OR hostname = '')`,
          [r.value.hostname, r.value.mac, r.value.ip]
        );
        updated++;
      }
    }

    if (updated > 0) {
      console.log(`[Poller] Reverse DNS enriched ${updated} client hostname(s)`);
      this.broadcast('clients:updated', {});
    }
  }

  private async purgeNetflowData(): Promise<void> {
    const rows = await query<{ key: string; value: unknown }>(
      `SELECT key, value FROM app_settings
       WHERE key IN ('netflow_retention_days', 'netflow_daily_retention_days')`
    );
    const map: Record<string, unknown> = {};
    for (const row of rows) map[row.key] = row.value;
    const detailDays = Number(map['netflow_retention_days']) || 30;
    const dailyDays = Number(map['netflow_daily_retention_days']) || 365;

    // InfluxDB: delete client_traffic points older than the detail retention
    const { DeleteAPI } = await import('@influxdata/influxdb-client-apis');
    const { getInfluxClient, org, bucket } = await import('../config/influxdb');
    const stop = new Date(Date.now() - detailDays * 86_400_000).toISOString();
    await new DeleteAPI(getInfluxClient())
      .postDelete({
        org,
        bucket,
        body: {
          start: '1970-01-01T00:00:00Z',
          stop,
          predicate: '_measurement="client_traffic"',
        },
      })
      .catch((e) => console.error('[Poller] NetFlow Influx purge error:', (e as Error).message));

    // Postgres: delete daily rollups older than the rollup retention
    const result = await query<{ count: string }>(
      `WITH deleted AS (
         DELETE FROM client_traffic_daily
         WHERE day < CURRENT_DATE - ($1 || ' days')::interval
         RETURNING 1
       )
       SELECT COUNT(*) AS count FROM deleted`,
      [dailyDays]
    );
    const count = parseInt(result[0]?.count || '0', 10);
    if (count > 0) {
      console.log(`[Poller] NetFlow retention pruned ${count} daily rollup row(s) (> ${dailyDays} days)`);
    }
  }

  /**
   * Delete ordinary events and firewall packet logs using separate retention.
   *
   * Both are deleted in bounded batches so a busy or long-unpruned install
   * does not hold locks or generate excessive WAL in one statement.
   */
  private async pruneOldEvents(settings: Record<string, unknown>): Promise<void> {
    const eventDays = Number(settings['retention_events_days']);
    const firewallDays = Number(
      settings['retention_firewall_events_days'] ?? 7
    );

    const BATCH = 20_000;
    const MAX_BATCHES = 50; // ~1M rows per class/run; hourly runs continue

    const prune = async (
      label: string,
      days: number,
      predicate: string
    ): Promise<void> => {
      if (!Number.isFinite(days) || days <= 0) return;

      let total = 0;

      for (let i = 0; i < MAX_BATCHES; i++) {
        const deleted = await query<{ id: number }>(
          `DELETE FROM events
            WHERE id IN (
              SELECT id FROM events
               WHERE ${predicate}
                 AND event_time < NOW() - ($1 || ' days')::interval
               LIMIT $2
            )
           RETURNING id`,
          [String(days), BATCH]
        );

        total += deleted.length;
        if (deleted.length < BATCH) break;
      }

      if (total > 0) {
        console.log(
          `[Poller] Pruned ${total} ${label} older than ${days} days`
        );
      }
    };

    await prune(
      'non-firewall events',
      eventDays,
      `NOT ${firewallPacketLogSql()}`
    );

    await prune(
      'firewall events',
      firewallDays,
      firewallPacketLogSql()
    );
  }

  /**
   * Retention for history tables that used to grow without limit (outside
   * review J11): scan results, LTE cell history, alert history, the audit log
   * and ended outages. Batched like the event prune. An outage still in
   * progress is never deleted.
   */
  private async pruneHistoryTables(settings: Record<string, unknown>): Promise<void> {
    const tables: Array<{ table: string; where: string; setting: string; fallback: number; minutes?: number; maxDays?: number }> = [
      { table: 'spectral_scan_data', where: 'scanned_at < $1', setting: 'retention_scan_days', fallback: 30 },
      { table: 'ap_scan_data', where: 'scanned_at < $1', setting: 'retention_scan_days', fallback: 30 },
      { table: 'lte_cell_history', where: 'at < $1', setting: 'retention_lte_history_days', fallback: 90 },
      { table: 'alert_history', where: 'sent_at < $1', setting: 'retention_alert_history_days', fallback: 180 },
      { table: 'audit_log', where: 'created_at < $1', setting: 'retention_audit_days', fallback: 365 },
      { table: 'device_availability', where: 'came_back_online_at IS NOT NULL AND came_back_online_at < $1', setting: 'retention_availability_days', fallback: 400 },
      // Ping monitoring (#708): changes of state as long as outages; latency for the longest range shown.
      { table: 'monitor_periods', where: 'ended_at < $1', setting: 'retention_availability_days', fallback: 400 },
      { table: 'monitor_samples', where: 'bucket < $1', setting: 'retention_availability_days', fallback: 400, maxDays: MONITOR_SAMPLE_DAYS },
      // A busy router can write a session every few milliseconds, so these go
      // by time instead of a number of batches (#415): at a fixed number, a
      // lowered retention took weeks to catch up on a big table (#771).
      // Sessions kept by day are dropped by day instead (maintainSessions).
      ...(await sessionTablesToPrune()).map((table) => ({ table, where: 'ended_at < $1', setting: 'retention_sessions_days', fallback: 3, minutes: 10 })),
      // Traffic destinations (#366): a row per client, application and remote address each hour.
      { table: 'client_destinations', where: 'hour < $1', setting: 'retention_destinations_days', fallback: 7, minutes: 10 },
      // DNS lookups from AdGuard Home (#366 step 3).
      { table: 'dns_name_counts', where: 'hour < $1', setting: 'retention_dns_days', fallback: 7, minutes: 10 },
      { table: 'dns_answers', where: 'last_seen < $1', setting: 'retention_dns_days', fallback: 7, minutes: 10 },
      { table: 'dns_cache_names', where: 'last_seen < $1', setting: 'retention_dns_days', fallback: 7, minutes: 10 },
    ];
    const BATCH = 20_000;
    const settingMap = new Map(Object.entries(settings));
    for (const t of tables) {
      let days = Number(settingMap.get(t.setting) ?? t.fallback);
      // 0 keeps history for good, which the coarse samples never are.
      if (t.maxDays && !(days > 0 && days < t.maxDays)) days = t.maxDays;
      if (!Number.isFinite(days) || days <= 0) continue;
      const cutoff = new Date(Date.now() - days * 86_400_000);
      let total = 0;
      const until = Date.now() + (t.minutes ?? 0) * 60_000;
      for (let i = 0; i < 50 || Date.now() < until; i++) {
        // Table names and conditions come from the fixed list above.
        const deleted = await query<{ n: number }>(
          `WITH gone AS (
             DELETE FROM ${t.table} WHERE ctid IN (SELECT ctid FROM ${t.table} WHERE ${t.where} LIMIT ${BATCH})
             RETURNING 1
           ) SELECT COUNT(*)::int AS n FROM gone`, [cutoff]);
        const n = deleted[0]?.n ?? 0;
        total += n;
        if (n < BATCH) break;
      }
      if (total > 0) console.log(`[Poller] Pruned ${total} ${t.table} row(s) older than ${days} days`);
    }
  }

  /** Delete parsed proxy connections older than retention_proxy_days (default 30). */
  private async pruneProxyConnections(settings: Record<string, unknown>): Promise<void> {
    const days = Number(settings['retention_proxy_days'] ?? 30);
    if (!Number.isFinite(days) || days <= 0) return;
    const deleted = await query<{ id: number }>(
      `DELETE FROM proxy_connections WHERE event_time < NOW() - ($1 || ' days')::interval RETURNING id`,
      [String(days)]
    );
    if (deleted.length > 0) {
      console.log(`[Poller] Pruned ${deleted.length} proxy connections older than ${days} days`);
    }
    await query(`DELETE FROM proxy_sources WHERE last_seen < NOW() - ($1 || ' days')::interval`, [String(days)]);
    await query(`DELETE FROM proxy_usage_hourly WHERE bucket < NOW() - ($1 || ' days')::interval`, [String(days)]);
  }

  private async pruneStaleClients(settings: Record<string, unknown>): Promise<void> {
    // Delete inactive clients not seen for longer than the configured retention period.
    // Default: 7 days. Preserves any client that was active within the window so
    // short-lived or intermittent devices aren't wiped prematurely.
    const retentionDays = (settings['retention_clients_days'] as number) || 7;
    const result = await query<{ count: string }>(
      `WITH deleted AS (
         DELETE FROM clients
         WHERE active = FALSE
           AND last_seen < NOW() - ($1 || ' days')::interval
           AND NOT EXISTS (${MONITORED_CLIENT})
         RETURNING 1
       )
       SELECT COUNT(*) AS count FROM deleted`,
      [retentionDays]
    );
    const count = parseInt(result[0]?.count || '0', 10);
    if (count > 0) {
      console.log(`[Poller] Pruned ${count} stale client record(s) (inactive > ${retentionDays} days)`);
      this.broadcast('clients:updated', {});
    }
  }

  async pruneStaleClientsNow(): Promise<number> {
    const rows = await query<{ value: unknown }>(
      `SELECT value FROM app_settings WHERE key = 'retention_clients_days'`
    );
    const retentionDays = (rows[0]?.value as number) || 7;
    const result = await query<{ count: string }>(
      `WITH deleted AS (
         DELETE FROM clients
         WHERE active = FALSE
           AND last_seen < NOW() - ($1 || ' days')::interval
           AND NOT EXISTS (${MONITORED_CLIENT})
         RETURNING 1
       )
       SELECT COUNT(*) AS count FROM deleted`,
      [retentionDays]
    );
    return parseInt(result[0]?.count || '0', 10);
  }

  /**
   * A gate key's time, or null when there is none. A Redis error reads as
   * "ran long ago" (0), so the poll goes ahead as it always did rather than
   * waiting on a key that can't be written.
   */
  private async readGate(key: string): Promise<number | null> {
    try {
      const { redis } = await import('../config/redis');
      const val = await redis.get(key);
      return val ? parseInt(val, 10) : null;
    } catch {
      return 0;
    }
  }

  private async getTimestamp(key: string): Promise<number> {
    try {
      const { redis } = await import('../config/redis');
      const val = await redis.get(key);
      return val ? parseInt(val, 10) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Discard pending polls that have waited longer than their own cadence.
   *
   * Retention limits govern finished jobs only, so an installation that built a
   * backlog before those limits existed keeps every queued job — and each one,
   * when it finally runs, produces a reading that the next cycle would have
   * taken anyway. Executing them is worse than dropping them: they occupy the
   * workers the live fleet is waiting on.
   *
   * Dropping queued work is safe precisely because it is periodic. The schedule
   * re-enqueues within one cycle, so the cost of discarding a stale poll is at
   * most one interval of freshness, against hours of backlog otherwise.
   */
  async dropStalePending(): Promise<number> {
    let total = 0;
    for (const { name, queue } of this.queues) {
      const maxAge = STALE_WAIT_MS[name] ?? 300_000;
      try {
        for (let pass = 0; pass < CLEANUP_MAX_PASSES; pass++) {
          const ids = await queue.clean(maxAge, CLEANUP_BATCH, 'wait');
          total += ids.length;
          if (ids.length < CLEANUP_BATCH) break;
        }
      } catch (e) {
        console.error(`[Poller] Stale-pending sweep failed for ${name}:`, (e as Error).message);
      }
    }
    if (total > 0) console.log(`[Poller] Dropped ${total} stale pending job(s)`);
    return total;
  }

  /**
   * Remove every queued poll immediately, on request.
   *
   * The automatic sweep only drops jobs past their cadence, which still leaves an
   * operator staring at a backlog that takes hours to clear. This is the "clear
   * it now" they actually want; nothing is lost because the next scheduler tick
   * re-enqueues whatever is still due.
   */
  async drainQueues(): Promise<Record<string, number>> {
    const drained: Record<string, number> = {};
    for (const { name, queue } of this.queues) {
      const before = await queue.getJobCounts('waiting', 'delayed');
      await queue.drain(true);
      drained[name] = (before.waiting || 0) + (before.delayed || 0);
    }
    console.log('[Poller] Queues drained on request:', drained);
    return drained;
  }

  /**
   * Record what happened on a poll, per device and kind.
   *
   * The gap this closes is the one the reporter named: there was no way to tell
   * whether a device was missed, unreachable, or simply slow. Attempt and
   * success are stored separately so their difference is the answer, and the
   * duration makes it possible to choose a polling interval from evidence
   * instead of guesswork (#114).
   */
  private async recordPollOutcome(
    deviceId: number, kind: string, durationMs: number, error: string | null,
  ): Promise<void> {
    const ph = this.phases.get(`${deviceId}:${kind}`);
    this.phases.delete(`${deviceId}:${kind}`);
    try {
      await query(
        `INSERT INTO device_poll_stats (device_id, kind, last_attempt_at, last_success_at,
                                        last_duration_ms, last_error, attempts, failures)
         VALUES ($1, $2, NOW(), CASE WHEN $4::text IS NULL THEN NOW() END, $3, $4, 1,
                 CASE WHEN $4::text IS NULL THEN 0 ELSE 1 END)
         ON CONFLICT (device_id, kind) DO UPDATE SET
           last_attempt_at  = NOW(),
           last_success_at  = CASE WHEN $4::text IS NULL THEN NOW()
                                   ELSE device_poll_stats.last_success_at END,
           last_duration_ms = $3,
           last_error       = $4,
           attempts         = device_poll_stats.attempts + 1,
           failures         = device_poll_stats.failures + CASE WHEN $4::text IS NULL THEN 0 ELSE 1 END`,
        [deviceId, kind, durationMs, error]
      );
      // Where the time went (#301): opening or reusing the session, and the work.
      if (ph && !error) {
        await query(
          `UPDATE device_poll_stats SET last_connect_ms = $3, last_collect_ms = $4, last_session_reused = $5, last_device_ms = $6
            WHERE device_id = $1 AND kind = $2`, [deviceId, kind, ph.connectMs, ph.collectMs, ph.reused, ph.deviceMs]);
      }
    } catch { /* never let bookkeeping break a poll */ }
  }

  /**
   * Queue depth, worker settings and per-device freshness in one place.
   *
   * Exposed because a fleet outrunning its workers is invisible from the outside
   * — the symptom is stale data, which looks like a device problem rather than a
   * capacity problem. The headroom figure states plainly whether the configured
   * cadence is achievable at the current fleet size.
   */
  async getPollerHealth(): Promise<Record<string, unknown>> {
    const queues: Record<string, unknown>[] = [];
    for (const { name, queue } of this.queues) {
      try {
        const c = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
        queues.push({ name, ...c });
      } catch (e) {
        queues.push({ name, error: (e as Error).message });
      }
    }

    // Each read is independently guarded. This endpoint is what an operator opens
    // when monitoring already looks broken, so it must degrade to partial numbers
    // rather than fail whole — a 500 here reads as "the tool is dead too".
    let deviceCount = 0;
    try {
      const [row] = await query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM devices WHERE status != 'disabled'`
      );
      deviceCount = row?.count ?? 0;
    } catch (e) {
      console.error('[Poller] Health: device count failed:', (e as Error).message);
    }

    let timing: { avg_ms: number | null; p90_ms: number | null } | undefined;
    try {
      [timing] = await query<{ avg_ms: number | null; p90_ms: number | null }>(
        `SELECT AVG(last_duration_ms)::int AS avg_ms,
                (PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY last_duration_ms))::int AS p90_ms
           FROM device_poll_stats WHERE kind = 'fast' AND last_duration_ms IS NOT NULL`
      );
    } catch (e) {
      console.error('[Poller] Health: timing query failed:', (e as Error).message);
    }

    // Can the workers keep up? Arrival is each device's fast poll at its own
    // interval (#261): the global one, or its site's or its own override.
    const avgSec = (timing?.avg_ms || 0) / 1000;
    const appSettings = await this.getAppSettings();
    const globalFastSec = effectiveValues(appSettings, null, null).fastSec;
    let arrivalPerSec = deviceCount / globalFastSec;
    try {
      const rows = await query<{ dev: unknown; site: unknown }>(
        `SELECT d.poll_overrides AS dev, s.poll_overrides AS site
           FROM devices d LEFT JOIN sites s ON s.id = d.site_id WHERE d.status != 'disabled'`);
      if (rows.length) {
        arrivalPerSec = rows.reduce((sum, r) =>
          sum + 1 / effectiveValues(appSettings, cleanOverrides(r.site), cleanOverrides(r.dev)).fastSec, 0);
      }
    } catch { /* fall back to the global interval for every device */ }
    // Workers in every process (#301), or this one's before any heartbeat.
    const procs = await this.pollerProcesses();
    const totalConcurrency = procs.length ? procs.reduce((n, p) => n + p.concurrency, 0) : POLL_CONCURRENCY;
    const servicePerSec = avgSec > 0 ? totalConcurrency / avgSec : null;

    const headroom = servicePerSec == null || arrivalPerSec === 0
      ? null
      : Math.round((servicePerSec / arrivalPerSec) * 100) / 100;

    // Backlog is reported alongside headroom because headroom alone lies.
    // It describes flow — whether the workers can keep up from here — and says
    // nothing about work already queued. An earlier version of this endpoint
    // reported a comfortable 1.59 to an operator with 752,318 jobs waiting and
    // nine stale devices, which is worse than no number at all (#114).
    const backlog = queues.reduce((n, q) => n + (Number(q.waiting) || 0), 0);
    const netDrainPerSec = servicePerSec == null ? null : servicePerSec - arrivalPerSec;
    const drainEtaSec = backlog === 0 ? 0
      : netDrainPerSec == null || netDrainPerSec <= 0 ? null
      : Math.round(backlog / netDrainPerSec);

    // A single verdict, so nobody has to interpret three numbers correctly.
    const status =
      headroom != null && headroom < 1 ? 'saturated'
      : backlog > deviceCount * 3      ? 'draining'
      : 'ok';

    // Where poll time goes (#301): session setup (new vs reused) and the work.
    let phases: Record<string, unknown> | null = null;
    try {
      const [p] = await query<{ new_connect: number | null; reused_connect: number | null; collect: number | null; device: number | null; reused_pct: number | null; n: number }>(
        `SELECT AVG(last_connect_ms) FILTER (WHERE NOT last_session_reused)::int AS new_connect,
                AVG(last_connect_ms) FILTER (WHERE last_session_reused)::int AS reused_connect,
                AVG(last_collect_ms)::int AS collect,
                AVG(last_device_ms)::int AS device,
                (100.0 * COUNT(*) FILTER (WHERE last_session_reused) / NULLIF(COUNT(*), 0))::int AS reused_pct,
                COUNT(*)::int AS n
           FROM device_poll_stats WHERE kind = 'fast' AND last_connect_ms IS NOT NULL`);
      phases = {
        persistent_sessions: persistentSessions(appSettings),
        pipelined_reads: appSettings['poller_pipelined_reads'] !== false,
        open_sessions: procs.length ? procs.reduce((n, p) => n + p.sessions, 0) : pooledSessionCount(),
        avg_connect_new_ms: p?.new_connect ?? null,
        avg_connect_reused_ms: p?.reused_connect ?? null,
        avg_collect_ms: p?.collect ?? null,
        // Of the collecting, waiting on the device; the rest is the database and processing.
        avg_device_ms: p?.device ?? null,
        reused_pct: p?.reused_pct ?? null,
        devices_measured: p?.n ?? 0,
        slowest: await this.slowestPolls(),
      };
    } catch (e) {
      console.error('[Poller] Health: phase query failed:', (e as Error).message);
    }

    return {
      status,
      queues,
      phases,
      workers: {
        // Every process's workers (#301); `processes` lists them when there are worker containers.
        concurrency: totalConcurrency,
        // The last 15 s of each (#442): event-loop blocks and queries waiting for the database.
        processes: procs.map((p) => ({ role: p.role, concurrency: p.concurrency, sessions: p.sessions, load: p.load })),
        job_timeout_ms: JOB_TIMEOUT_MS,
        poll_interval_ms: POLL_INTERVAL_MS,
        /** The global fast-poll interval; sites and devices may override it (#261). */
        fast_interval_sec: globalFastSec,
      },
      capacity: {
        devices: deviceCount,
        avg_fast_poll_ms: timing?.avg_ms ?? null,
        p90_fast_poll_ms: timing?.p90_ms ?? null,
        arrival_per_sec: Math.round(arrivalPerSec * 100) / 100,
        service_per_sec: servicePerSec == null ? null : Math.round(servicePerSec * 100) / 100,
        // Below 1.0 the backlog grows every cycle and devices go stale.
        headroom,
        backlog,
        // null means the backlog is not shrinking at the current rate.
        drain_eta_sec: drainEtaSec,
      },
      retention: {
        max_age_sec: JOB_RETENTION_SEC,
        max_count: JOB_RETENTION_COUNT,
        stale_pending_ms: STALE_WAIT_MS,
      },
    };
  }

  /**
   * Record when a gated task last ran. The key must outlive the task's own
   * interval: a missing key reads as "never ran". It used to expire after a
   * fixed 10 minutes, so every "daily" or "hourly" task (the firmware check,
   * certificate check, spectral and AP scans) ran about every 10 minutes.
   */
  private async setTimestamp(key: string, ts: number, intervalMs: number): Promise<void> {
    try {
      const { redis } = await import('../config/redis');
      await redis.set(key, String(ts), 'EX', gateTtlSeconds(intervalMs));
    } catch { /* redis unavailable — timestamp not cached */ }
  }

  private startWorkers(): void {
    const workerOptions = {
      connection: createRedisConnection(),
      concurrency: POLL_CONCURRENCY,
    };

    /**
     * Every job runs under a timeout, records how long it took, and releases its
     * claim — whatever the outcome. Recording the attempt separately from the
     * success is what makes "we never polled it" distinguishable from "we polled
     * it and it did not answer", which was previously impossible to tell apart.
     */
    const run = (kind: string, fn: (data: PollJob) => Promise<void>) =>
      async (job: Job<PollJob>) => {
        const started = Date.now();
        // Full syncs and MAC scans ride the fast queue; each keeps its own stats
        // row so a slow full sync doesn't overwrite the fast poll's (J1). The
        // same for the jobs sharing the slow queue (config snapshots and health,
        // AP and spectral scans), which were counted as slow polls and replaced
        // the slow poll's duration and last success with their own (#301).
        const type = (job.data as { type?: string }).type;
        const statKind = type && OWN_STATS_ROW.has(type) ? type : kind;
        try {
          const { promise, abortJob } = runPollJob(() => fn(job.data));
          // A cancelled job's own rejection arrives after the timeout's; it has
          // nowhere to go, so it is handled here rather than left unhandled.
          promise.catch(() => {});
          await withTimeout(promise, JOB_TIMEOUT_MS, `${kind} poll`, abortJob);
          await this.recordPollOutcome(job.data.deviceId, statKind, Date.now() - started, null);
        } catch (err) {
          await this.recordPollOutcome(job.data.deviceId, statKind, Date.now() - started, (err as Error).message);
          throw err;
        }
      };

    this.fastWorker = onQueueError(new Worker('poll-fast', run('fast', (d) => this.processPollJob(d)), workerOptions), 'poll-fast');

    this.slowWorker = onQueueError(new Worker(
      'poll-slow',
      run('slow', (d) => this.processSlowJob(d)),
      { ...workerOptions, connection: createRedisConnection() }
    ), 'poll-slow');

    this.logsWorker = onQueueError(new Worker(
      'poll-logs',
      run('logs', (d) => this.processLogsJob(d)),
      { ...workerOptions, connection: createRedisConnection() }
    ), 'poll-logs');

    // The one place a failed fast poll is handled (the job itself only throws).
    // Caught: this is an event listener, and a rejection here (the database
    // restarting, say) used to be unhandled, which ends a Node process.
    this.fastWorker.on('failed', (job, err) => {
      if (job) {
        this.handleDeviceFailure(job.data.deviceId, err.message).catch((e) =>
          console.error(`[Poller] Could not record device ${job.data.deviceId} as failed:`, (e as Error).message));
      }
    });
  }

  private async processPollJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device || device.status === 'disabled') return;
    // Whatever was asked for (a full sync after adding, say), a device without
    // its API yet gets the SSH check (#174).
    if (device.ssh_only) {
      await this.processSshOnlyJob(device);
      return;
    }
    if (device.api_port === 0) {
      device.api_port = await resolveUnspecifiedApiPort(device);
    }
    const appSettings = await this.getAppSettings();
    const pollModules = resolveModules(appSettings);

    const prevStatus = device.status; // capture before poll
    const collector = new DeviceCollector(device);
    collector.modules = pollModules;
    // A fast poll's reads sent together (#301), unless switched off.
    collector.pipelineReads = appSettings['poller_pipelined_reads'] !== false;
    // Sessions kept open between polls (#301): fast polls on the fast lane, a
    // full sync on the slow one; a MAC scan keeps its own connection.
    const pooling = persistentSessions(appSettings) && !device.force_add_pending;
    let ok = false;
    try {
      // A MAC scan connects on its own and leaves the kept sessions alone.
      // It used to go through connectPooled with pooling off, which closes
      // every session the device has (that's for kept sessions being switched
      // off): every 5 minutes each switch logged in again on all three lanes (#461).
      if (data.type === 'macscan') await collector.connectOwn();
      else await collector.connectPooled(data.type === 'full' ? 'slow' : 'fast', pooling);
      if (device.force_add_pending && await this.reconcileUnknownDevice(device, collector.reportedSerial)) return;
      const collectStarted = Date.now();

      if (data.type === 'full') {
        await collector.collectAll();
        await this.checkHealth(collector, device);
      } else if (data.type === 'macscan') {
        await collector.runMacScan();
        ok = true;
        void this.emitForDevice('clients:updated', { deviceId: device.id }, device.id);
        return;
      } else {
        await collector.collectFast();
      }
      ok = true;
      // Which uplink a router with WAN failover is on (#654); nothing for the rest.
      // A router on its backup is still reached, and stays online like any other.
      await checkWanFailover(collector, device);
      this.notePhases(device.id, data.type === 'full' ? 'full' : 'fast', collector.timings, Date.now() - collectStarted, collector.deviceTime());

      this.recordPollSuccess(device, prevStatus);

      void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
      void this.emitForDevice('clients:updated', { deviceId: device.id }, device.id);
    } finally {
      // A failure is recorded by the worker's 'failed' listener, which also
      // sees timeouts. Recording it here as well counted every failure twice.
      // A pooled session is kept only when the poll succeeded.
      collector.release(ok);
    }
  }

  /** Phase timings of the poll that just ran, picked up by recordPollOutcome (#301). */
  private phases = new Map<string, { connectMs: number; collectMs: number; deviceMs: number; reused: boolean }>();
  private notePhases(deviceId: number, kind: string, t: { connectMs: number; reused: boolean }, collectMs: number, deviceMs: number): void {
    this.phases.set(`${deviceId}:${kind}`, { connectMs: t.connectMs, collectMs, deviceMs: Math.min(deviceMs, collectMs), reused: t.reused });
  }

  /** A poll reached the device: close any open outage, and announce a recovery. */
  private recordPollSuccess(device: DeviceRow, prevStatus: string): void {
    // A poll that reaches the device ends any run of failures.
    query(`UPDATE devices SET poll_failures = 0 WHERE id = $1 AND poll_failures <> 0`, [device.id]).catch(() => {});
    // Any open outage ends with a successful poll, whatever the status said
    // before it. Keyed on the pre-poll status, an outage opened while this
    // poll was running (a timeout) was never closed, and the device's uptime
    // kept falling while it was up.
    query(
      `UPDATE device_availability
       SET came_back_online_at = NOW(),
           duration_seconds = EXTRACT(EPOCH FROM (NOW() - went_offline_at))::INTEGER,
           ${CLOSE_PLANNED_SQL}
       WHERE device_id = $1 AND came_back_online_at IS NULL`,
      [device.id]
    ).catch(() => {});

    // Device came online (first poll after add, or recovery from offline)
    if (prevStatus !== 'online') {
      // Intermittent devices (#168) only announce recovery if their
      // long-offline alert went out; otherwise they came and went quietly.
      // Others announce it the way their going offline was (#442): not at
      // all when it wasn't, once for the site when the site was.
      const d = device as DeviceRow & {
        intermittent?: boolean; intermittent_alerted_at?: string | null; offline_alert?: string | null; site_id?: number | null;
      };
      const kind = d.intermittent ? (recoveryAlert(true, !!d.intermittent_alerted_at) ? 'device' : 'none') : recoveryKind(d.offline_alert);
      if (kind === 'device') {
        alertService.dispatch('device_online', `${device.name} is back online`, {
          deviceId: device.id,
          deviceName: device.name,
        }).catch(() => {});
      } else if (kind === 'site') {
        queryOne<{ name: string }>(`SELECT name FROM sites WHERE id = $1`, [d.site_id ?? null])
          .catch(() => null)
          .then((site) => alertService.dispatch('device_online', siteRecoveryMessage(site?.name ?? null), {
            cooldownKey: `device_online:site:${d.site_id ?? 'none'}`,
            siteId: d.site_id ?? null,
          }))
          .catch(() => {});
      }
      if (d.intermittent_alerted_at || d.offline_alert) {
        query(`UPDATE devices SET intermittent_alerted_at = NULL, offline_alert = NULL WHERE id = $1`, [device.id]).catch(() => {});
      }
    }
  }

  /**
   * A device added over SSH only (#174). Tries the API when it is due (every
   * minute, every 15 after a refused login) and, when it answers, makes the
   * device an ordinary one and starts a full sync. An unverified device gets
   * its first check over SSH before API retries begin.
   */
  private async processSshOnlyJob(device: DeviceRow): Promise<void> {
    const dev = device as unknown as SshOnlyDevice;
    const prevStatus = device.status;
    const now = Date.now();
    const gate = `poll:apicheck:${device.id}`;
    const checkedInfo = device.force_add_pending ? await readSshInfo(dev) : undefined;
    if (checkedInfo && await this.reconcileUnknownDevice(device, checkedInfo.serial)) return;
    if (!checkedInfo && !device.force_add_pending && now >= (await this.getTimestamp(gate))) {
      const check = await checkApi(dev);
      if (check.ok) {
        await promoteToApi(dev, check);
        await this.scheduleDeviceSync(device.id, 'full');
        void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
        return;
      }
      await recordApiCheck(device.id, check.message);
      const wait = apiCheckIntervalMs(check.kind);
      await this.setTimestamp(gate, now + wait, wait);
    }
    if (checkedInfo) await refreshOverSsh(dev, checkedInfo);
    else await refreshOverSsh(dev);
    this.recordPollSuccess(device, prevStatus);
    void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
  }

  private async reconcileUnknownDevice(device: DeviceRow, serial: string | null): Promise<boolean> {
    const result = await resolveUnknownDeviceSerial(device, serial);
    if (result.action === 'continue') return false;
    if (result.action === 'flagged') {
      void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
    } else if (result.action === 'merged' || result.action === 'removed') {
      dropSessions(result.deviceId);
      void this.emitForDevice('device:updated', { deviceId: result.deviceId }, result.deviceId);
      if (result.action === 'merged' && !result.disabled) await this.scheduleDeviceSync(result.deviceId, 'full');
    }
    return true;
  }

  private static aggregateSpectralRows(
    rows: Record<string, string>[]
  ): { freq: number; magn: number; peak: number }[] {
    const map = new Map<number, { sum: number; count: number; peak: number }>();
    for (const row of rows) {
      const freq = parseFloat(row['freq'] || '0');
      const magn = parseInt(row['magn'] || '-120', 10);
      const peak = parseInt(row['peak'] || magn.toString(), 10);
      if (freq <= 0) continue;
      const existing = map.get(freq);
      if (existing) {
        existing.sum   += magn;
        existing.count += 1;
        existing.peak   = Math.max(existing.peak, peak);
      } else {
        map.set(freq, { sum: magn, count: 1, peak });
      }
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a - b)
      .map(([freq, { sum, count, peak }]) => ({
        freq,
        magn: Math.round(sum / count),
        peak,
      }));
  }

  private async processSpectralJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device || device.force_add_pending || device.status === 'disabled') return;

    // Fetch wireless interfaces for this device so we know which radios to scan
    const ifaces = await query<{ name: string }>(
      `SELECT name FROM wireless_interfaces WHERE device_id = $1 AND disabled = FALSE`,
      [device.id]
    );
    if (ifaces.length === 0) return;

    const collector = new DeviceCollector(device);
    try {
      await collector.connect();
      for (const iface of ifaces) {
        const rows = await collector.collectSpectralScan(iface.name);
        if (rows.length === 0) continue;
        const aggregated = PollerService.aggregateSpectralRows(rows);
        await query(
          `INSERT INTO spectral_scan_data (device_id, interface_name, data, scan_type)
           VALUES ($1, $2, $3, 'scheduled')`,
          [device.id, iface.name, JSON.stringify(aggregated)]
        );
        console.log(`[Poller] Spectral scan saved for ${device.name}/${iface.name} (${aggregated.length} freq points)`);
      }
    } catch (err) {
      console.error(`[Poller] Spectral scan failed for ${device.name}:`, (err as Error).message);
    } finally {
      collector.disconnect();
    }
  }

  private async processApScanJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device || device.force_add_pending || device.status === 'disabled') return;

    const ifaces = await query<{ name: string }>(
      `SELECT name FROM wireless_interfaces WHERE device_id = $1 AND disabled = FALSE`,
      [device.id]
    );
    if (ifaces.length === 0) {
      // Said once per run, so a scan that never happens shows in the log (#295).
      console.log(`[ap-scan] ${logSafe(device.name)}: no enabled wireless interfaces on record, nothing to scan`);
      return;
    }

    const { lookupVendor } = await import('../utils/oui');
    const collector = new DeviceCollector(device);
    try {
      await collector.connect();
      const allRows: { iface: string; rows: Record<string, string>[] }[] = [];
      for (const iface of ifaces) {
        const rows = await collector.scanWireless(iface.name).catch(() => [] as Record<string, string>[]);
        if (rows.length > 0) allRows.push({ iface: iface.name, rows });
      }
      if (allRows.length === 0) return;

      const { aggregateAPScanRows } = await import('../utils/apScan');
      const aggregated = aggregateAPScanRows(allRows, lookupVendor);
      await query(
        `INSERT INTO ap_scan_data (device_id, data, scan_type) VALUES ($1, $2, 'scheduled')`,
        [device.id, JSON.stringify(aggregated)]
      );
      console.log(`[Poller] AP scan saved for ${device.name} (${aggregated.length} networks)`);
    } catch (err) {
      console.error(`[Poller] AP scan failed for ${device.name}:`, (err as Error).message);
    } finally {
      collector.disconnect();
    }
  }

  private async processConfigSnapJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device || device.force_add_pending || device.status === 'disabled') return;

    // Config snapshots capture `/export` over SSH. Only attempt this automatically
    // when SSH credentials are actually configured — otherwise we'd repeatedly try
    // (and fail) SSH auth using the API credentials, flooding the device logs on
    // devices where SSH was never set up. Manual "Capture snapshot" is unaffected.
    if (!device.ssh_username || !device.ssh_password_encrypted) return;

    // Only after the device logged a change, and at least daily (#461): the
    // export's SSH login otherwise shows in the device's log every interval.
    const settings = await this.getAppSettings();
    const gate = await this.snapshotGate(device.id, settings['config_snapshot_on_change'] !== false);
    if (!gate.due) return;
    // The newest stored log line now: a change logged after it is new.
    const mark = await queryOne<{ m: string | null }>(`SELECT MAX(id) AS m FROM events`).catch(() => null);

    const collector = new DeviceCollector(device);
    let ok = false;
    try {
      // The snapshot is an SSH export; only an ordinary device opens the API
      // session too, on the slow lane's kept session when sessions are kept (#461).
      if (!device.ssh_only) await collector.connectPooled('slow', persistentSessions(settings));
      const result = await collector.snapshotConfig('scheduled');
      if (result.status !== 'failed' && mark) {
        await query(`UPDATE devices SET config_log_mark = $2 WHERE id = $1`, [device.id, mark.m ?? 0]);
      }
      ok = true;
    } catch (err) {
      console.error(`[Poller] Config snapshot failed for ${device.name}:`, (err as Error).message);
    } finally {
      if (device.ssh_only) collector.disconnect(); else collector.release(ok);
    }
  }

  /** Whether a scheduled snapshot needs to export (#461); see utils/snapshotGate. */
  private async snapshotGate(deviceId: number, onChange: boolean): Promise<{ due: boolean; reason: SnapshotReason }> {
    if (!onChange) return { due: true, reason: 'setting-off' };
    try {
      const row = await queryOne<{ last_export: Date | null; logs_read_at: Date | null; config_log_mark: string | null }>(
        `SELECT GREATEST(d.config_checked_at,
                         (SELECT MAX(collected_at) FROM device_configs WHERE device_id = d.id)) AS last_export,
                d.logs_read_at, d.config_log_mark
           FROM devices d WHERE d.id = $1`, [deviceId]);
      const logMark = row?.config_log_mark != null ? Number(row.config_log_mark) : null;
      const changed = logMark === null ? null : await queryOne(
        `SELECT 1 FROM events WHERE id > $2 AND device_id = $1 AND ${CONFIG_CHANGE_LINE_SQL} LIMIT 1`,
        [deviceId, logMark]);
      return snapshotDue({
        onChange,
        lastExportAt: row?.last_export ? new Date(row.last_export) : null,
        logsReadAt: row?.logs_read_at ? new Date(row.logs_read_at) : null,
        logMark,
        changeLogged: !!changed,
        now: new Date(),
      });
    } catch {
      // Can't tell: export, as before.
      return { due: true, reason: 'first' };
    }
  }

  /**
   * Audit the device for configurations RouterOS accepted but that do not work.
   * Read-only over the API, and failures are non-fatal: a device we cannot read is
   * left with its previous findings rather than being wrongly reported as clean.
   */
  private async processConfigHealthJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device || device.force_add_pending || device.status === 'disabled') return;
    // With sessions kept open (#461), the audit reads over the slow lane's
    // session instead of logging in for itself every hour.
    const pooled = persistentSessions(await this.getAppSettings());
    const collector = pooled ? new DeviceCollector(device) : null;
    let ok = false;
    try {
      if (collector) await collector.connectPooled('slow', true);
      const { findings } = await runConfigHealth(device as unknown as GuardDevice, collector?.session());
      ok = true;
      const critical = findings.filter((f) => f.severity === 'critical').length;
      if (critical > 0) {
        void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
      }
    } catch (err) {
      console.error(`[Poller] Config health audit failed for ${device.name}:`, (err as Error).message);
    } finally {
      // Kept for the next poll when the audit read cleanly, closed otherwise.
      collector?.release(ok);
    }
  }


  /**
   * Warn about certificates at or past their expiry (#143).
   *
   * The window comes from the alert rule's threshold, so the operator's setting
   * decides it. Each certificate gets its own cooldown key: a device with an
   * expiring CA and an expiring client certificate has two problems, and
   * collapsing them into one alert hides the second.
   */
  private async checkCertificateExpiry(): Promise<void> {
    const rule = await alertService.getRule('cert_expiry');
    if (!rule?.enabled) return;

    const warnDays = rule.threshold ?? 14;
    const rows = await query<{
      device_id: number; device_name: string; name: string;
      common_name: string | null; is_authority: boolean;
      invalid_after: string | null; invalid_before: string | null;
      revoked: boolean;
    }>(
      `SELECT c.device_id, d.name AS device_name, c.name, c.common_name,
              c.is_authority, c.invalid_after, c.invalid_before, c.revoked
         FROM device_certificates c
         JOIN devices d ON d.id = c.device_id
        WHERE c.invalid_after IS NOT NULL`
    );

    const now = new Date();
    let flagged = 0;
    for (const r of rows) {
      // Revoked certificates resolve to their own state, which needsAttention()
      // excludes on purpose — see certExpiry.ts.
      const verdict = certExpiryState(r.invalid_after, now, warnDays, r.invalid_before, {
        revoked: r.revoked,
      });
      if (!needsAttention(verdict)) continue;
      flagged++;

      const what = describeCert(
        { name: r.name, common_name: r.common_name, is_authority: r.is_authority },
        verdict
      );
      await alertService.dispatch('cert_expiry', `${r.device_name}: ${what}`, {
        deviceId: r.device_id,
        deviceName: r.device_name,
        // Per certificate, not per device — two expiring certificates are two
        // things to fix.
        cooldownKey: `cert_expiry:${r.device_id}:${r.name}`,
        details: r.invalid_after
          ? `Expires ${new Date(r.invalid_after).toISOString().slice(0, 10)}`
          : undefined,
      }).catch(() => {});

      // Logged as well as dispatched. AlertService records history only when a
      // channel actually delivers, so on an install with no channels configured
      // there is otherwise no trace that anything was found — which is the same
      // silence this feature exists to break.
      console.log(`[Certs] ${r.device_name}: ${what}`);
    }

    if (flagged > 0) {
      console.log(`[Certs] ${flagged} certificate(s) need attention (warning at ${warnDays} days)`);
    }
  }

  private async processSlowJob(data: PollJob): Promise<void> {
    if (data.type === 'spectral') {
      return this.processSpectralJob(data);
    }
    if (data.type === 'apscan') {
      return this.processApScanJob(data);
    }
    if (data.type === 'configsnap') {
      return this.processConfigSnapJob(data);
    }
    if (data.type === 'confighealth') {
      return this.processConfigHealthJob(data);
    }

    const device = await this.getDevice(data.deviceId);
    if (!device) return;

    // The fast poll resolves an unspecified API port before other lanes use it.
    if (device.api_port === 0 || device.force_add_pending || device.status === 'disabled') return;
    const modules = resolveModules(await this.getAppSettings());
    const collector = new DeviceCollector(device);
    collector.modules = modules;
    let ok = false;
    try {
      await collector.connectPooled('slow', persistentSessions(await this.getAppSettings()));
      const collectStarted = Date.now();
      await collector.collectSlow();
      await this.checkHealth(collector, device);
      // Neighbour discovery is a round trip per device per cycle and the only
      // thing that feeds topology, so a fleet not using the map can switch it
      // off entirely.
      if (modules.neighbors) await collector.collectNeighbors();
      // (STP is read inside collectSlow.)
      void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);

      // Fire device_discovered once for each neighbour not matched to a managed
      // device: newlyDiscovered records it, so it isn't reported again when the
      // rule's cooldown runs out or the backend restarts (#521).
      const siteId = (device as { site_id?: number | null }).site_id ?? 0;
      const unresolved = await newlyDiscovered(device.id, siteId);
      for (const nb of unresolved) {
        alertService.dispatch('device_discovered',
          `Unmanaged device discovered: ${nb.neighbor_identity || nb.neighbor_address} (${nb.neighbor_address})`,
          {
            details: nb.neighbor_identity || undefined,
            // Per site: the same address at two customers is two devices (P2-19).
            cooldownKey: `device_discovered:${siteId}:${nb.neighbor_address}`,
            siteId: siteId || null,
          }
        ).catch(() => {});
      }
      ok = true;
      this.notePhases(device.id, 'slow', collector.timings, Date.now() - collectStarted, collector.deviceTime());
    } catch (err) {
      // A slow poll that ran out of time was cancelled, which says nothing
      // about whether the device is up; the fast poll decides that. Marking it
      // offline here would raise a false outage on every large, slow device.
      if (pollJobAborted()) return;
      await this.handleDeviceFailure(device.id, (err as Error).message);
      // Rethrown so the job is recorded as failed, not as a successful poll
      // (outside review J1).
      throw err;
    } finally {
      collector.release(ok);
    }
  }

  private async processLogsJob(data: PollJob): Promise<void> {
    const device = await this.getDevice(data.deviceId);
    if (!device) return;
    if (device.api_port === 0 || device.force_add_pending || device.status === 'disabled') return;
    // Skipped before connecting: with logs off there is nothing to fetch, so
    // the session itself is the waste.
    const appSettings = await this.getAppSettings();
    if (!resolveModules(appSettings).logs) return;

    const collector = new DeviceCollector(device);
    let ok = false;
    try {
      // Its own pooled session (#301): no new connection every minute.
      await collector.connectPooled('logs', persistentSessions(appSettings));
      const collectStarted = Date.now();
      const stored = await collector.collectLogs();
      ok = true;
      this.notePhases(device.id, 'logs', collector.timings, Date.now() - collectStarted, collector.deviceTime());
      void this.emitForDevice('events:updated', { deviceId: device.id }, device.id);

      // Alert on the lines this poll actually stored, not on whatever looks
      // recent by timestamp: a line dated a day ahead re-alerted every cycle,
      // and one dated behind never alerted (P2-18). The newest error and the
      // newest warning each raise one alert; the alert cooldown does the rest.
      // Failed logins (#405): enough from one address bans it, when that's turned on.
      considerLoginFailures({ id: device.id, name: device.name, site_id: (device as { site_id?: number | null }).site_id ?? null }, stored).catch((e) => console.warn('[login-ban]', (e as Error).message));

      const recent = logAlertCandidates(stored);
      for (const ev of recent) {
        if (ev.severity === 'error') {
          alertService.dispatch('log_error', ev.message, {
            deviceId: device.id,
            deviceName: device.name,
          }).catch(() => {});
        } else if (ev.severity === 'warning') {
          alertService.dispatch('log_warning', ev.message, {
            deviceId: device.id,
            deviceName: device.name,
          }).catch(() => {});
        }
      }
    } catch (err) {
      console.error(`[PollerService] Log collection failed for device ${device.id} (${device.name}):`, (err as Error).message);
      throw err; // recorded as a failed log poll (J1)
    } finally {
      collector.release(ok);
    }
  }

  /** Hardware health (#168); the logic lives in services/healthCheck.ts. */
  private async checkHealth(collector: DeviceCollector, device: DeviceRow): Promise<void> {
    const changed = await runHealthCheck(collector, device);
    if (changed) void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
  }

  private async handleDeviceFailure(deviceId: number, message: string): Promise<void> {
    try {
      await this.recordDeviceFailure(deviceId, message);
    } catch (err) {
      console.error(`[Poller] Failed to record device ${deviceId} as offline:`, (err as Error).message);
    }
  }

  private async recordDeviceFailure(deviceId: number, message: string): Promise<void> {
    const device = await this.getDevice(deviceId);
    // Keep an unverified device eligible for first-poll serial reconciliation.
    // The failed attempt and its error are already recorded in device_poll_stats.
    if (!device || device.force_add_pending || device.status === 'disabled') return;
    const prevStatus = device.status;

    // Just started: tunnels and routes on the manager's host may not be up yet,
    // so a miss now says nothing about the device (D507). Not counted.
    if (prevStatus === 'online' && this.startedAt != null && inStartupGrace((Date.now() - this.startedAt) / 1000)) {
      console.log(`[Poller] ${device.name} missed a poll while the manager is starting; not counted: ${message}`);
      return;
    }

    // Count the failure, then decide. An online device stays online until
    // offline_after_failed_polls polls in a row have failed: one failure is
    // too often the manager or the path, not the device (utils/pollFailures).
    // The fast and slow polls failing in the same few seconds are one missed
    // poll, not two: counted twice, a device went offline on its first.
    const [counted] = await query<{ poll_failures: number }>(
      `UPDATE devices SET poll_failures = poll_failures + CASE
           WHEN poll_failures > 0 AND last_poll_failure_at > NOW() - make_interval(secs => $2) THEN 0 ELSE 1 END,
         last_poll_failure_at = NOW()
        WHERE id = $1 RETURNING poll_failures`, [deviceId, SAME_MISS_SEC]);
    const needed = failedPollsBeforeOffline((await queryOne<{ value: unknown }>(
      `SELECT value FROM app_settings WHERE key = 'offline_after_failed_polls'`).catch(() => null))?.value);
    if (!shouldMarkOffline(prevStatus, counted?.poll_failures ?? needed, needed)) {
      console.log(`[Poller] ${device?.name ?? `Device #${deviceId}`} missed a poll ` +
        `(${counted?.poll_failures}/${needed} before offline): ${message}`);
      return;
    }

    const updated = await query(
      `UPDATE devices SET status = 'offline', updated_at = NOW()
       WHERE id = $1 AND NOT force_add_pending AND status <> 'disabled' RETURNING id`, [deviceId],
    );
    if (!updated.length) return;
    await this.announceOffline(deviceId, device, prevStatus, message);

    // Once, when it goes offline. Clearing its clients and links (and
    // recounting every active client) on each failed poll after that was
    // database load for as long as a device stayed down (#442).
    if (prevStatus !== 'offline') {
      // Open a new availability outage row, planned when it began in a
      // maintenance window or a reboot or upgrade MikroMan ran (#674).
      await openOutage(deviceId).catch(() => {});
      // Mark all clients for this device inactive — updateClients() never ran because connect() failed.
      await query(`UPDATE clients SET active = FALSE WHERE device_id = $1`, [deviceId]);
      // Clear stale neighbor links — the device can't re-sync to clean them up itself.
      await query(`DELETE FROM topology_links WHERE from_device_id = $1`, [deviceId]);
      // Write updated global deduped count and a per-device zero so history is continuous.
      if (device) {
        const writeApi = getWriteApi();
        writeApi.writePoint(
          new Point('client_counts')
            .tag('device_id', String(deviceId))
            .tag('device_name', device.name)
            .intField('total_clients', 0)
            .intField('wireless_clients', 0)
            .intField('wired_clients', 0)
            .timestamp(new Date())
        );
        await writeApi.flush().catch(() => {});
        // The fleet and site totals, now without this device's clients.
        await writeClientCounts();
      }
    } else {
      // Still down: a planned outage stays planned while its reason lasts.
      extendPlannedOutage(deviceId).catch(() => {});
    }
    void this.emitForDevice('device:status', { deviceId, status: 'offline', message }, deviceId);
    void this.emitForDevice('clients:updated', { deviceId }, deviceId);
  }

  /**
   * Who hears about a device going offline (#442). A device down on purpose
   * (a reboot the manager sent, a firmware rollout, a maintenance window)
   * isn't announced, and is announced later if it is still down once that
   * has passed. Most of a site going quiet together is one alert for the
   * site. Intermittent devices (#168) alert only once they have been gone
   * longer than their limit.
   */
  private async announceOffline(deviceId: number, device: DeviceRow | null, prevStatus: string | undefined, message: string): Promise<void> {
    const d = device as (DeviceRow & {
      intermittent?: boolean; intermittent_alert_after_min?: number; intermittent_alerted_at?: string | null;
      site_id?: number | null; offline_alert?: string | null;
    }) | null;
    const name = device?.name ?? `Device #${deviceId}`;
    const setAlert = (v: OfflineAlert | null) =>
      query(`UPDATE devices SET offline_alert = $2 WHERE id = $1`, [deviceId, v]).catch(() => {});

    if (!d?.intermittent) {
      const plannedNow = async () => (await plannedOutages([deviceId])).get(deviceId);
      if (prevStatus !== 'offline') {
        const planned = await plannedNow();
        if (planned) {
          console.log(`[Poller] ${name} is offline during ${planned}; not alerting unless it stays down`);
          await setAlert('deferred');
          return;
        }
        const site = await siteGoingQuiet(d?.site_id ?? null);
        if (site) {
          await setAlert('site');
          alertService.dispatch('device_offline', siteOutageMessage(site.name, site.failing, site.total), {
            cooldownKey: `device_offline:site:${d?.site_id ?? 'none'}`,
            siteId: d?.site_id ?? null,
          }).catch(() => {});
          return;
        }
        // Behind a device that's down (D507): that one's alert covers it.
        const verdict = dependencyVerdict(await upstreamChain(deviceId));
        if (verdict.kind === 'behind') {
          await setAlert('behind');
          console.log(`[Poller] ${behindMessage(name, verdict.via)}`);
          return;
        }
        if (verdict.kind === 'check') {
          // The device above looks fine, but may not have been polled since.
          // Ask it now; this device's next missed poll decides.
          await setAlert('checking');
          this.scheduleDeviceSync(verdict.nearest.id, 'fast').catch(() => {});
          console.log(`[Poller] ${name} is offline; checking ${verdict.nearest.name} above it before alerting`);
          return;
        }
        await this.alertDeviceOffline(deviceId, device, name, message);
        return;
      }
      // Was waiting on the device above it, or was behind one that was down.
      if (d?.offline_alert === 'checking' || d?.offline_alert === 'behind') {
        const verdict = dependencyVerdict(await upstreamChain(deviceId));
        if (verdict.kind === 'behind') {
          if (d.offline_alert === 'checking') {
            await setAlert('behind');
            console.log(`[Poller] ${behindMessage(name, verdict.via)}`);
          }
          return;
        }
        await this.alertDeviceOffline(deviceId, device, name, d.offline_alert === 'behind'
          ? `${message} (the device it's behind is answering again)` : message);
        return;
      }
      // Still down once the reboot, rollout or maintenance window is over.
      if (d?.offline_alert === 'deferred' && !(await plannedNow())) {
        // Behind a device that's still down (D507), such as a switch whose
        // upgrade failed (#674): that one's alert covers it.
        const verdict = dependencyVerdict(await upstreamChain(deviceId));
        if (verdict.kind === 'behind') {
          await setAlert('behind');
          console.log(`[Poller] ${behindMessage(name, verdict.via)}`);
          return;
        }
        await setAlert('device');
        alertService.dispatch('device_offline',
          `${name} is still offline after a reboot, firmware upgrade or maintenance window: ${message}`,
          { deviceId, deviceName: device?.name }).catch(() => {});
      }
      return;
    }

    let offlineSince: Date | null = null;
    if (prevStatus === 'offline') {
      const [open] = await query<{ went_offline_at: string }>(
        `SELECT went_offline_at FROM device_availability
          WHERE device_id = $1 AND came_back_online_at IS NULL
          ORDER BY went_offline_at DESC LIMIT 1`, [deviceId]
      ).catch(() => []);
      offlineSince = open ? new Date(open.went_offline_at) : null;
    }
    const action = offlineAction({
      intermittent: true,
      alertAfterMin: d.intermittent_alert_after_min,
      wasOffline: prevStatus === 'offline',
      offlineSince,
      alreadyAlerted: !!d.intermittent_alerted_at,
      now: new Date(),
    });
    if (action === 'alert-long-offline' && offlineSince) {
      const mins = (Date.now() - offlineSince.getTime()) / 60000;
      alertService.dispatch('device_offline',
        `${name} has been offline for ${describeDuration(mins)}. ` +
        'It is marked as expected to drop out, but not for this long.', {
          deviceId,
          deviceName: device?.name,
        }).catch(() => {});
      await query(`UPDATE devices SET intermittent_alerted_at = NOW() WHERE id = $1`, [deviceId]).catch(() => {});
    }
  }

  /** A device's own offline alert, saying how many devices are behind it (D507). */
  private async alertDeviceOffline(deviceId: number, device: DeviceRow | null, name: string, message: string): Promise<void> {
    await query(`UPDATE devices SET offline_alert = 'device' WHERE id = $1`, [deviceId]).catch(() => {});
    const behind = await devicesBehind(deviceId);
    const tail = behind > 0
      ? ` ${behind} device${behind === 1 ? ' is' : 's are'} behind it and won't be alerted separately.` : '';
    alertService.dispatch('device_offline', `${name} is offline: ${message}.${tail}`.replace(/\.\./g, '.'),
      { deviceId, deviceName: device?.name }).catch(() => {});
  }

  private async flagMirrorUpdates(): Promise<void> {
    for (const d of await flagMirrorUpdates()) {
      void this.emitForDevice('device:updated', { deviceId: d.id }, d.id);
      if (!d.newly) continue;
      // The same alert the daily check sends on first discovery.
      alertService.dispatch('firmware_update_available', `${d.name} has a firmware update available: ${d.latest}`, {
        deviceId: d.id,
        deviceName: d.name,
        details: `Current: ${d.installed ?? 'unknown'}  →  On the package mirror: ${d.latest}`,
      }).catch(() => {});
      console.log(`[Poller] Firmware update on the package mirror for ${logSafe(d.name)}: ${logSafe(d.installed ?? '?')} → ${logSafe(d.latest)}`);
    }
  }

  private async checkAllDevicesFirmware(devices: DeviceRow[]): Promise<void> {
    // Only check devices that are currently online to avoid long timeouts
    const onlineDevices = devices.filter((d) => d.status === 'online');
    console.log(`[Poller] Starting firmware check for ${onlineDevices.length} online device(s)`);
    const mirrored = await mirrorVersions().catch(() => new Map<number, string>());

    for (const device of onlineDevices) {
      const collector = new DeviceCollector(device);
      try {
        await collector.connect();
        const updateInfo = await collector.checkForUpdates();

        const ownLatest = (updateInfo['latest-version'] ?? '').trim();
        const installedVersion = (updateInfo['installed-version'] ?? '').trim();
        const statusText = (updateInfo['status'] ?? '').toLowerCase();

        // A device on a package mirror often has no internet, so its own check
        // finds nothing; what the mirror holds counts as well (#482).
        const merged = withMirrorUpdate(installedVersion || device.ros_version, {
          available: Boolean(updateAvailable({ installed: installedVersion, latest: ownLatest, status: statusText })),
          latest: ownLatest || null,
        }, mirrored.get(device.id));
        const hasUpdate = merged.available;
        const latestVersion = merged.latest ?? '';

        // Read current flag before updating so we can detect first-discovery
        const current = await query<{ firmware_update_available: boolean }>(
          `SELECT firmware_update_available FROM devices WHERE id = $1`,
          [device.id]
        );
        const wasAvailable = current[0]?.firmware_update_available ?? false;

        await query(
          `UPDATE devices
           SET firmware_update_available = $1,
               latest_ros_version = $2,
               updated_at = NOW()
           WHERE id = $3`,
          [hasUpdate, latestVersion || null, device.id]
        );

        if (hasUpdate) {
          void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
          // Alert only on first discovery (not on every daily check)
          if (!wasAvailable) {
            const msg = latestVersion
              ? `${device.name} has a firmware update available: ${latestVersion}`
              : `${device.name} has a firmware update available`;
            alertService.dispatch('firmware_update_available', msg, {
              deviceId: device.id,
              deviceName: device.name,
              details: latestVersion ? `Current: ${installedVersion}  →  Latest: ${latestVersion}` : undefined,
            }).catch(() => {});
            console.log(`[Poller] Firmware update detected for ${device.name}: ${installedVersion} → ${latestVersion}`);
          }
        } else if (wasAvailable) {
          // Update was installed — clear the flag and notify the UI
          void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
        }

        // RouterBOOT check — reuse the existing connection
        const rbInfo = await collector.checkRouterboardUpgrade().catch(() => ({ upgradeAvailable: false, upgradeFirmware: '', currentFirmware: '' }));
        const rbCurrentRows = await query<{ routerboard_upgrade_available: boolean }>(
          `SELECT routerboard_upgrade_available FROM devices WHERE id = $1`,
          [device.id]
        );
        const rbWasAvailable = rbCurrentRows[0]?.routerboard_upgrade_available ?? false;
        await query(
          `UPDATE devices SET routerboard_upgrade_available = $1, upgrade_firmware_version = $2, updated_at = NOW() WHERE id = $3`,
          [rbInfo.upgradeAvailable, rbInfo.upgradeFirmware || null, device.id]
        );
        if (rbInfo.upgradeAvailable) {
          void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
          if (!rbWasAvailable) {
            const rbMsg = rbInfo.upgradeFirmware
              ? `${device.name} has a RouterBOOT upgrade available: ${rbInfo.upgradeFirmware}`
              : `${device.name} has a RouterBOOT upgrade available`;
            alertService.dispatch('firmware_update_available', rbMsg, {
              deviceId: device.id,
              deviceName: device.name,
              details: rbInfo.upgradeFirmware ? `Current: ${rbInfo.currentFirmware}  →  Upgrade: ${rbInfo.upgradeFirmware}` : undefined,
            }).catch(() => {});
            console.log(`[Poller] RouterBOOT upgrade detected for ${device.name}: ${rbInfo.currentFirmware} → ${rbInfo.upgradeFirmware}`);
          }
        } else if (rbWasAvailable) {
          void this.emitForDevice('device:updated', { deviceId: device.id }, device.id);
        }
      } catch (err) {
        console.error(`[Poller] Firmware check failed for ${device.name}:`, (err as Error).message);
      } finally {
        collector.disconnect();
      }
    }
    console.log(`[Poller] Firmware check complete`);
  }

  private async getDevice(deviceId: number): Promise<DeviceRow | null> {
    const rows = await query<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
    return rows[0] || null;
  }
}
