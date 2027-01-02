// NetFlow/IPFIX collector — receives Traffic Flow exports from managed
// RouterOS devices on a UDP socket, attributes flows to known clients
// (IP → MAC via the clients table), classifies them by protocol/port, and
// aggregates into 60-second windows written to InfluxDB (time series) and
// Postgres (daily per-client rollups).

import { managerAddressesFor } from '../../utils/managerAddresses';
import * as dgram from 'dgram';
import { Point } from '@influxdata/influxdb-client';
import { query } from '../../config/database';
import { getWriteApi } from '../../config/influxdb';
import { decodePacket, pruneTemplateCache, TemplateCache } from './decoder';
import { classifyApp, APP_LAN, APP_MULTICAST, setSavedPortNames } from './appCategories';
import { FlowAggregator, CLIENT_UNKNOWN, CLIENT_MULTICAST, Direction } from './FlowAggregator';
import { DestinationAggregator } from './DestinationAggregator';
import { FlowOwners, flowKey, flowOwnerTtl } from './flowOwners';
import { writeDestinations } from './destinationStore';
import { recordingPaused } from '../diskSpace';
import { PacketRateLimiter } from './rateLimiter';
import { SessionTracker } from './sessions';
import { writeSessions } from './sessionStore';
import { rosDurationSeconds } from '../../utils/rosDuration';
import {
  AMBIGUOUS, attributionDestination, attributionDestinationPort, buildAttributionMaps, exporterByBoot, isDeviceAddress, isExporterAddress, isLocalAddress, isMulticastAddress, matchClient,
  type AttributionMaps, type ClientRow, type DeviceRow, type ExporterInfo,
  canonicalIp,
} from './attribution';

const FLUSH_INTERVAL_MS = 60_000;
const MAP_REFRESH_MS = 60_000;
const SETTINGS_RECONCILE_MS = 60_000;
/** Sessions are handed to the database this often, at most this many at a time. */
const SESSION_FLUSH_MS = 5_000;
const MAX_SESSION_WRITES = 5_000;

// Smallest packet that could carry a usable header (v9 needs 20, IPFIX 16).
const MIN_PACKET_BYTES = 16;

// Templates unused for this long are dropped, and the cache is hard-capped, so a
// hostile or churning sender can't grow it without bound.
const TEMPLATE_TTL_MS = 30 * 60_000;
const MAX_TEMPLATES = 10_000;

// Bounds on per-source bookkeeping for senders we can't match to a device.
const MAX_UNKNOWN_EXPORTERS = 500;
const OVERFLOW_EXPORTER_ID = -999_999;

// Generous for real exporters (a busy RouterOS device sends far less), tight
// enough that a flood can't monopolise the event loop.
const RATE_LIMIT = { windowMs: 1_000, maxPerSource: 2_000, maxSources: 1_000 };

// Sources whose packets were refused, kept so the NetFlow page can say why
// traffic is missing instead of it vanishing silently.
const MAX_REJECTED_SOURCES = 50;

export type RejectReason = 'unknown_exporter' | 'public_address';

export interface RejectedSource {
  address: string;
  reason: RejectReason;
  packets: number;
  lastSeen: string;
}

/** How far an exporter's clock may be off before MikroMan's clock is used for its flows. */
export const CLOCK_SKEW_MS = 2 * 60_000;

/**
 * The exporter's clock less MikroMan's, ms, from a packet's export time and
 * when it arrived; 0 within CLOCK_SKEW_MS (a little drift, or the packet's
 * time on the wire) or without an export time.
 */
export function clockOffsetMs(exportMs: number | undefined, receivedMs: number): number {
  if (!exportMs) return 0;
  const offset = exportMs - receivedMs;
  return Math.abs(offset) > CLOCK_SKEW_MS ? offset : 0;
}

/** Move flows' start and end by `byMs`. */
export function shiftFlowTimes(flows: { startMs?: number; endMs?: number }[], byMs: number): void {
  for (const f of flows) {
    if (f.startMs !== undefined) f.startMs += byMs;
    if (f.endMs !== undefined) f.endMs += byMs;
  }
}

export interface ExporterStats {
  deviceId: number;
  deviceName: string;
  packets: number;
  flows: number;
  lastSeen: string | null;
  /**
   * How far the exporter's clock is from MikroMan's, seconds (+ ahead), when
   * it's off by more than CLOCK_SKEW_MS; session times then follow MikroMan's
   * clock (#671).
   */
  clockOffsetSec?: number | null;
}

export interface CollectorStats {
  listening: boolean;
  port: number;
  packetsReceived: number;
  flowsDecoded: number;
  flowsAttributed: number;
  /** Records left out as another device's copy of a flow already counted (#671). */
  flowsDuplicate: number;
  packetsFromUnknownExporter: number;
  recordsWithoutTemplate: number;
  packetsDropped: number;
  templatesCached: number;
  exporters: ExporterStats[];
  acceptUnknown: boolean;
  rejectedSources: RejectedSource[];
  /** Session log (#415): open in memory, written, and dropped for being over a bound. */
  sessions: { open: number; written: number; dropped: number };
}

interface NetflowSettings {
  enabled: boolean;
  port: number;
  topN: number;
  acceptUnknown: boolean;
  /** Keep sessions from routers that can't be identified (#415). */
  sessionsUnidentified: boolean;
  activeTimeoutMs: number;
}

export class NetflowCollector {
  private socket: dgram.Socket | null = null;
  private templates: TemplateCache = new Map();
  private aggregator = new FlowAggregator();

  private maps: AttributionMaps = buildAttributionMaps([], []);

  private settings: NetflowSettings = {
    enabled: false, port: 2055, topN: 50, acceptUnknown: false, sessionsUnidentified: false, activeTimeoutMs: 60_000,
  };
  /** Where clients' traffic goes (#366 step 2), written with each flush. */
  private destinations = new DestinationAggregator();
  /** The exporter each flow is counted from, so a flow two devices export counts once (#671). */
  private flowOwners = new FlowOwners();
  private sessions = new SessionTracker();
  private sessionTimer: ReturnType<typeof setInterval> | null = null;
  private sessionWriting = false;
  private sessionsWritten = 0;
  private sessionsDropped = 0;
  private listening = false;

  // Pseudo-exporter ids for sources that don't match a managed device (e.g.
  // routers exporting from behind NAT). Negative so they can never collide
  // with real device ids. Capped at MAX_UNKNOWN_EXPORTERS; sources beyond that
  // share OVERFLOW_EXPORTER_ID (client attribution doesn't depend on exporter
  // identity, so this only coarsens per-exporter stats).
  private unknownExporterIds = new Map<string, number>();
  private nextPseudoId = -1;
  private rejected = new Map<string, RejectedSource>();
  /** Daily rollups that failed to write, retried at the next flush (J5). */
  private pendingRollups: Array<{ day: string; mac: string; siteId: number; upload: number; download: number; apps: Record<string, number> }> = [];

  private rateLimiter = new PacketRateLimiter(RATE_LIMIT);
  private packetsDropped = 0;

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private mapTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;

  // Stats (since process start)
  private packetsReceived = 0;
  private flowsDecoded = 0;
  private flowsAttributed = 0;
  private flowsDuplicate = 0;
  private packetsFromUnknownExporter = 0;
  private recordsWithoutTemplate = 0;
  private exporterStats = new Map<number, ExporterStats>();

  async start(): Promise<void> {
    await this.refreshMaps().catch(() => {});
    await this.reconcile();
    this.flushTimer = setInterval(() => {
      this.flush().catch((e) => console.error('[NetFlow] Flush error:', e));
    }, FLUSH_INTERVAL_MS);
    this.mapTimer = setInterval(() => {
      this.refreshMaps().catch(() => {});
      // Expire idle templates and cap the cache on the same cadence, and
      // forget flows their owner has stopped reporting.
      pruneTemplateCache(this.templates, TEMPLATE_TTL_MS, MAX_TEMPLATES);
      this.flowOwners.sweep(Date.now());
    }, MAP_REFRESH_MS);
    this.reconcileTimer = setInterval(() => {
      this.reconcile().catch(() => {});
    }, SETTINGS_RECONCILE_MS);
    this.sessionTimer = setInterval(() => { void this.flushSessions(); }, SESSION_FLUSH_MS);
  }

  async stop(): Promise<void> {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.mapTimer) clearInterval(this.mapTimer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    if (this.sessionTimer) clearInterval(this.sessionTimer);
    this.closeSocket();
    await this.flush().catch(() => {});
    await this.flushSessions(true);
  }

  // Re-read settings and (re)bind or close the socket as needed. Called on an
  // interval and directly by the settings route when netflow_* keys change.
  async reconcile(): Promise<void> {
    const next = await this.readSettings();
    this.sessions.setActiveTimeout(next.activeTimeoutMs);
    this.flowOwners.setTtl(flowOwnerTtl(next.activeTimeoutMs));
    // Also when it should be listening and isn't: a port busy at start, or a
    // socket error, used to stop the collector until a restart (J5).
    const needsRebind =
      next.enabled !== this.settings.enabled ||
      (next.enabled && next.port !== this.settings.port) ||
      (next.enabled && !this.socket);
    this.settings = next;
    if (!needsRebind) return;

    this.closeSocket();
    if (next.enabled) {
      this.bindSocket(next.port);
    }
  }

  getStats(): CollectorStats {
    return {
      listening: this.listening,
      port: this.settings.port,
      packetsReceived: this.packetsReceived,
      flowsDecoded: this.flowsDecoded,
      flowsAttributed: this.flowsAttributed,
      flowsDuplicate: this.flowsDuplicate,
      packetsFromUnknownExporter: this.packetsFromUnknownExporter,
      recordsWithoutTemplate: this.recordsWithoutTemplate,
      // packetsDropped already counts both undersized and rate-limited drops.
      packetsDropped: this.packetsDropped,
      templatesCached: this.templates.size,
      exporters: Array.from(this.exporterStats.values()),
      acceptUnknown: this.settings.acceptUnknown,
      rejectedSources: Array.from(this.rejected.values()),
      sessions: {
        open: this.sessions.stats().open,
        written: this.sessionsWritten,
        dropped: this.sessionsDropped + this.sessions.stats().dropped,
      },
    };
  }

  private async readSettings(): Promise<NetflowSettings> {
    try {
      const rows = await query<{ key: string; value: unknown }>(
        `SELECT key, value FROM app_settings
         WHERE key IN ('netflow_enabled', 'netflow_collector_port', 'netflow_topn_clients',
                       'netflow_accept_unknown', 'netflow_sessions_unidentified', 'netflow_active_timeout',
                       'firewall_log_services')`
      );
      const map: Record<string, unknown> = {};
      for (const row of rows) map[row.key] = row.value;
      // Port names from Settings → Firewall Logs also name applications here,
      // for ports the built-in table leaves as Other.
      setSavedPortNames(map['firewall_log_services']);
      return {
        enabled: map['netflow_enabled'] === true,
        // In Docker the container always binds 2055 (NETFLOW_BIND_PORT) and the
        // host port is remapped via compose; netflow_collector_port is the
        // externally reachable port pushed to devices as the export target.
        port: Number(process.env.NETFLOW_BIND_PORT) || Number(map['netflow_collector_port']) || 2055,
        topN: Number(map['netflow_topn_clients']) || 50,
        // Off unless turned on (outside review P2-23). Installs from before
        // keep the stored value they had.
        acceptUnknown: map['netflow_accept_unknown'] === true,
        sessionsUnidentified: map['netflow_sessions_unidentified'] === true,
        activeTimeoutMs: (rosDurationSeconds(String(map['netflow_active_timeout'] ?? '1m')) ?? 60) * 1000,
      };
    } catch {
      return this.settings;
    }
  }

  /**
   * IPv4 and IPv6 on one socket where the kernel has IPv6 (#233); IPv4 only
   * where it doesn't, so a host booted without IPv6 still collects.
   */
  private bindSocket(port: number, type: 'udp6' | 'udp4' = 'udp6'): void {
    const socket = dgram.createSocket({ type, ipv6Only: false });
    socket.on('message', (msg, rinfo) => this.onMessage(msg, rinfo));
    socket.on('error', (err: NodeJS.ErrnoException) => {
      const v6Unavailable = type === 'udp6' && !this.listening
        && ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL', 'EPROTONOSUPPORT'].includes(err.code ?? '');
      this.closeSocket();
      if (v6Unavailable) {
        console.log(`[NetFlow] IPv6 isn't available (${err.code}); listening on IPv4 only`);
        this.bindSocket(port, 'udp4');
        return;
      }
      console.error(`[NetFlow] Socket error: ${err.message}`);
    });
    socket.bind(port, () => {
      this.listening = true;
      console.log(`[NetFlow] Collector listening on udp/${port} (${type === 'udp6' ? 'IPv4 and IPv6' : 'IPv4'})`);
    });
    this.socket = socket;
  }

  private closeSocket(): void {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        /* already closed */
      }
      this.socket = null;
    }
    if (this.listening) console.log('[NetFlow] Collector stopped');
    this.listening = false;
  }

  private onMessage(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    this.packetsReceived++;
    // ::ffff:a.b.c.d from the dual-stack socket becomes a.b.c.d, and IPv6 is
    // written one way, so it matches device addresses (#233).
    const source = canonicalIp(rinfo.address);

    // Cheap guards before any parsing work: undersized datagrams can't carry a
    // usable header, and a single source must not be able to monopolise the
    // event loop (the socket is unauthenticated by protocol design).
    if (msg.length < MIN_PACKET_BYTES) {
      this.packetsDropped++;
      return;
    }
    if (this.rateLimiter.shouldDrop(source)) {
      this.packetsDropped++;
      return;
    }

    // Who sent this? A managed device's address identifies the exporter and so
    // the site its clients are matched in. An address shared by devices in two
    // sites is a managed device, but not one site's, so its clients are matched
    // as for an unidentified exporter.
    const found = this.maps.exporterByIp.get(source);
    let identified: ExporterInfo | null = null;
    if (found && found !== AMBIGUOUS) {
      identified = found;
    } else if (!found) {
      // Doesn't match any managed device. Usually NAT between the routers
      // and the collector, so every packet arrives from the NAT gateway. But
      // NetFlow is unauthenticated, so anyone who can reach the port could
      // send forged flows naming real clients (outside review P2-23). These
      // are taken only when the admin has turned that on, and never from a
      // public address: a NAT gateway in front of the collector is local.
      this.packetsFromUnknownExporter++;
      if (!this.settings.acceptUnknown) { this.reject(source, 'unknown_exporter'); return; }
      if (!isLocalAddress(source)) { this.reject(source, 'public_address'); return; }
    }

    const result = decodePacket(msg, source, this.templates);
    this.flowsDecoded += result.flows.length;
    this.recordsWithoutTemplate += result.recordsWithoutTemplate;

    // An exporter's clock that's off (no NTP, no battery clock) puts its
    // flows, and so its sessions, at the wrong time, out of the Sessions
    // page's range, and its boot time too, so behind NAT it couldn't be told
    // apart by boot time (#671). Both then follow MikroMan's clock, which is
    // what polling measured the boot time by.
    const offset = clockOffsetMs(result.exportMs, Date.now());
    if (offset !== 0) {
      shiftFlowTimes(result.flows, -offset);
      if (result.bootMs !== undefined) result.bootMs -= offset;
    }

    // Behind NAT every router has the same source address; the boot time its
    // packets carry (v9 export time less uptime, or IPFIX's) tells them apart, matched against
    // when polling saw each device boot. Only for packets already let in as
    // from an unidentified exporter, so it lets nothing new in.
    if (!identified && result.bootMs !== undefined) {
      identified = exporterByBoot(this.maps, result.bootMs);
    }
    let statsId: number;
    let statsName: string;
    if (identified) {
      statsId = identified.deviceId;
      statsName = identified.deviceName;
    } else {
      const pseudo = this.pseudoExporter(source, found === AMBIGUOUS);
      statsId = pseudo.id;
      statsName = pseudo.name;
    }

    let stats = this.exporterStats.get(statsId);
    if (!stats) {
      stats = { deviceId: statsId, deviceName: statsName, packets: 0, flows: 0, lastSeen: null };
      this.exporterStats.set(statsId, stats);
    }
    stats.packets++;
    stats.flows += result.flows.length;
    stats.clockOffsetSec = offset === 0 ? null : Math.round(offset / 1000);
    stats.deviceName = statsName;
    if (result.flows.length > 0) stats.lastSeen = new Date().toISOString();

    // The manager's own traffic with this exporter (polling, backups, an SSTP
    // or VPN path to it) isn't a client's (#345).
    const manager = identified ? managerAddressesFor(statsId) : null;
    this.trackSessions(source, identified, result);
    for (const flow of result.flows) {
      const dstAddr = attributionDestination(flow);
      if (manager && (manager.has(flow.srcAddr) || manager.has(dstAddr))) continue;
      this.attribute(statsId, identified, flow.srcAddr, dstAddr, flow.srcPort, attributionDestinationPort(flow), flow.protocol, flow.bytes, flow.packets);
    }
  }

  /**
   * Hand a packet's flows to the session tracker, for a device with the
   * session log on, or an unidentified router when that is allowed (#415).
   */
  private trackSessions(source: string, exporter: ExporterInfo | null, result: ReturnType<typeof decodePacket>): void {
    if (result.flows.length === 0) return;
    const on = exporter ? this.maps.sessionDevices.has(exporter.deviceId) : this.settings.sessionsUnidentified;
    if (!on) return;
    let key: string;
    if (exporter) key = `d${exporter.deviceId}`;
    else {
      // Routers behind one NAT address: their boot time, to ten seconds, keeps
      // one router's flows from merging into another's sessions.
      const boot = result.bootMs !== undefined ? Math.round(result.bootMs / 10_000) : 0;
      key = `${source}/${result.sourceId ?? 0}/${boot}`;
    }
    const now = Date.now();
    for (const flow of result.flows) this.sessions.add(key, exporter, exporter ? null : source, flow, now);
  }

  /** Write sessions that have gone quiet; everything with `all` (shutting down). */
  private async flushSessions(all = false): Promise<void> {
    if (this.sessionWriting) return;
    this.sessionWriting = true;
    try {
      const now = Date.now();
      let recs = this.sessions.drain(now, all);
      if (recs.length === 0) return;
      if (await recordingPaused()) {
        this.sessionsDropped += recs.length;
        return;
      }
      if (recs.length > MAX_SESSION_WRITES) {
        // More than the database is asked to take at once: the rest are
        // counted, not kept, so memory stays bounded.
        this.sessionsDropped += recs.length - MAX_SESSION_WRITES;
        recs = recs.slice(0, MAX_SESSION_WRITES);
      }
      const items = recs.map((rec) => ({
        rec,
        deviceId: rec.exporter?.deviceId ?? null,
        clientMac: matchClient(this.maps, rec.exporter, rec.client.addr).mac ?? null,
      }));
      const ids = await writeSessions(items);
      this.sessionsWritten += recs.filter((r) => r.rowId === undefined).length;
      recs.forEach((rec, i) => { const id = ids[i]; if (id !== undefined) this.sessions.stored(rec, id, now); });
    } catch (e) {
      console.error('[NetFlow] Session write error:', (e as Error).message);
    } finally {
      this.sessionWriting = false;
    }
  }

  private reject(address: string, reason: RejectReason): void {
    const now = new Date().toISOString();
    const seen = this.rejected.get(address);
    if (seen) { seen.packets++; seen.lastSeen = now; seen.reason = reason; return; }
    if (this.rejected.size >= MAX_REJECTED_SOURCES) return;
    this.rejected.set(address, { address, reason, packets: 1, lastSeen: now });
    console.log(`[NetFlow] Refusing flows from ${address}: ${reason === 'public_address'
      ? 'not a managed device, and a public address'
      : 'not a managed device (turn on accepting unidentified exporters if NAT is in the path)'}`);
  }

  // Pseudo-exporter ids for sources that don't identify one managed device.
  private pseudoExporter(address: string, shared: boolean): { id: number; name: string } {
    let id = this.unknownExporterIds.get(address);
    if (id === undefined) {
      if (this.unknownExporterIds.size >= MAX_UNKNOWN_EXPORTERS) {
        // Too many distinct sources to track individually; fold them into one
        // bucket so the maps stay bounded.
        return { id: OVERFLOW_EXPORTER_ID, name: 'Unidentified (many sources)' };
      }
      id = this.nextPseudoId--;
      this.unknownExporterIds.set(address, id);
      if (!shared) console.log(`[NetFlow] Accepting flows from unidentified exporter ${address} (NAT in path?)`);
    }
    return { id, name: shared ? `Shared address (${address})` : `Unidentified (${address})` };
  }

  // Attribution rules:
  //  - exactly one endpoint is a known client → that client's traffic
  //    (client = source → upload, client = destination → download)
  //  - both endpoints known clients → LAN traffic, attributed to both
  //  - a local/private endpoint we can't map to a client → "unknown" bucket
  //  - a remote source sending to a multicast group (IPTV, #664) → the
  //    site's multicast bucket
  //  - neither endpoint local (e.g. post-NAT duplicate record where the
  //    source is the router's WAN address) → dropped
  //  - a managed device's own address and a remote one → dropped too: the
  //    router's own traffic (its VPN server, tunnels), not a client's. With a
  //    public WAN address that was already the rule above; behind an ISP modem
  //    the WAN address is private, looked local, and the router's VPN and
  //    tunnel packets were counted again in "unknown" (Discussion #486)
  //  - a flow another device already reported, and still reports → left
  //    out, so a flow two devices export counts once (#671)
  // `dstAddr` and `dstPort` are the post-NAT destination where attribution
  // uses it (attributionDestination, attributionDestinationPort).
  private attribute(
    exporterId: number,
    exporter: ExporterInfo | null,
    srcAddr: string,
    dstAddr: string,
    srcPort: number,
    dstPort: number,
    protocol: number,
    bytes: number,
    packets: number
  ): void {
    // Clients are matched in the exporter's site (outside review J4).
    const src = matchClient(this.maps, exporter, srcAddr);
    const dst = matchClient(this.maps, exporter, dstAddr);
    const srcMac = src.mac;
    const dstMac = dst.mac;
    const srcLocal = srcMac !== undefined || isLocalAddress(srcAddr);
    const dstLocal = dstMac !== undefined || isLocalAddress(dstAddr);
    // A subscriber's session address held by a managed CPE is matched to the
    // subscriber, so it isn't the device's own traffic (Discussion #507),
    // unless that CPE is the exporter.
    const srcDevice = (srcMac === undefined && isDeviceAddress(this.maps, exporter, srcAddr)) || isExporterAddress(this.maps, exporter, srcAddr);
    const dstDevice = (dstMac === undefined && isDeviceAddress(this.maps, exporter, dstAddr)) || isExporterAddress(this.maps, exporter, dstAddr);
    if ((srcDevice && !dstLocal) || (dstDevice && !srcLocal)) return;
    // Neither endpoint local, and not a stream to a multicast group: transit,
    // or a post-NAT duplicate record; dropped.
    if (!srcLocal && !dstLocal && !isMulticastAddress(dstAddr)) return;

    // Counted once however many devices export it (#671): the first exporter
    // to report a flow owns it, and the others' records of it are left out.
    // Only a record that would be counted claims a flow, so one a device
    // drops above can't keep another device's copy out.
    const keySite = exporter ? exporter.siteId : (srcMac !== undefined ? src.siteId : dst.siteId);
    if (!this.flowOwners.claim(flowKey(protocol, keySite, srcAddr, srcPort, dstAddr, dstPort), exporterId, Date.now())) {
      this.flowsDuplicate++;
      return;
    }

    const add = (side: { mac?: string; siteId: number | null }, direction: Direction, app: string) => {
      this.aggregator.add({ siteId: side.siteId, clientKey: side.mac || CLIENT_UNKNOWN, direction, app, bytes, packets });
      this.flowsAttributed++;
    };

    // Counted for the client, and kept as where its traffic goes (#366): the
    // other end, on the internet or, as "LAN", on the local network (#649).
    const toward = (side: { mac?: string; siteId: number | null }, direction: Direction, app: string, remote: string) => {
      add(side, direction, app);
      this.destinations.add({ siteId: side.siteId, clientKey: side.mac || CLIENT_UNKNOWN, app, remote, direction, bytes, packets });
    };

    if (srcMac && dstMac) {
      // Client-to-client on the local network
      toward(src, 'upload', APP_LAN, dstAddr);
      toward(dst, 'download', APP_LAN, srcAddr);
      return;
    }
    if (srcLocal && dstLocal) {
      // Local flow we can't fully attribute (e.g. printer ↔ unknown host)
      if (srcMac) toward(src, 'upload', APP_LAN, dstAddr);
      else toward(dst, 'download', APP_LAN, srcAddr);
      return;
    }
    if (srcLocal && !dstLocal) {
      toward(src, 'upload', classifyApp(protocol, srcPort, dstPort), dstAddr);
      return;
    }
    if (!srcLocal && dstLocal) {
      toward(dst, 'download', classifyApp(protocol, dstPort, srcPort), srcAddr);
      return;
    }
    // A stream to a multicast group from outside, e.g. IPTV from the ISP
    // (#664): no local end, but it's the site's traffic. Counted in the site's
    // multicast bucket, with the group as where it went.
    const site = { siteId: exporter ? exporter.siteId : this.maps.soleSite, mac: CLIENT_MULTICAST };
    toward(site, 'download', APP_MULTICAST, dstAddr);
  }

  /** Re-read devices now, after a setting that changes what the collector does with them. */
  refreshDevices(): void {
    this.refreshMaps().catch(() => {});
  }

  private async refreshMaps(): Promise<void> {
    // Exporters: management IP + every cached /ip/address, with their site.
    const devices = await query<DeviceRow>(
      `SELECT id, name, site_id, ip_address, ip_addresses_jsonb, boot_at, netflow_sessions FROM devices`
    );
    // Clients, with the site of the device that saw them; newest holder of an
    // address in a site first (DHCP reuse).
    const clients = await query<ClientRow>(
      `SELECT DISTINCT ON (d.site_id, c.ip_address) d.site_id, c.ip_address, c.mac_address
         FROM clients c
         JOIN devices d ON d.id = c.device_id
        WHERE c.ip_address IS NOT NULL AND c.ip_address != ''
        ORDER BY d.site_id, c.ip_address, c.last_seen DESC NULLS LAST`
    );
    this.maps = buildAttributionMaps(devices, clients);
  }

  private async flush(): Promise<void> {
    const destinations = this.destinations.drain();
    if (destinations.length > 0 && !(await recordingPaused())) {
      // Lost rather than retried: a missed minute of destinations is a small gap,
      // and holding them would grow memory while the database is down.
      await writeDestinations(destinations, new Date())
        .catch((e) => console.error('[NetFlow] Destinations write error:', (e as Error).message));
    }
    const rows = this.aggregator.drain(this.settings.topN);
    if (rows.length === 0 && this.pendingRollups.length === 0) return;

    const writeApi = getWriteApi();
    const now = new Date();
    for (const row of rows) {
      writeApi.writePoint(
        new Point('client_traffic')
          .tag('mac', row.clientKey)
          .tag('site_id', row.siteId === null ? '' : String(row.siteId))
          .tag('direction', row.direction)
          .tag('app', row.app)
          .intField('bytes', row.bytes)
          .intField('packets', row.packets)
          .timestamp(now)
      );
    }
    await writeApi.flush().catch((e) => console.error('[NetFlow] Influx write error:', e));

    // Daily rollups: totals per mac + per-app byte breakdown
    // Kept per site: the same MAC at two sites is two clients (J4).
    const perClient = new Map<string, { mac: string; siteId: number; upload: number; download: number; apps: Map<string, number> }>();
    for (const row of rows) {
      const key = `${row.siteId ?? 0}|${row.clientKey}`;
      let entry = perClient.get(key);
      if (!entry) {
        entry = { mac: row.clientKey, siteId: row.siteId ?? 0, upload: 0, download: 0, apps: new Map() };
        perClient.set(key, entry);
      }
      if (row.direction === 'upload') entry.upload += row.bytes;
      else entry.download += row.bytes;
      entry.apps.set(row.app, (entry.apps.get(row.app) || 0) + row.bytes);
    }

    // The day is fixed here, so a rollup retried after midnight still lands
    // on the day its traffic happened.
    const today = (await query<{ d: string }>(`SELECT CURRENT_DATE::text AS d`).catch(() => []))[0]?.d
      ?? new Date().toISOString().slice(0, 10);
    const batch = [
      ...this.pendingRollups.splice(0),
      ...[...perClient.values()].map((e) => ({
        day: today, mac: e.mac, siteId: e.siteId, upload: e.upload, download: e.download, apps: Object.fromEntries(e.apps),
      })),
    ];
    for (const entry of batch) {
      try {
        await this.writeRollup(entry);
      } catch (e) {
        // Kept for the next flush rather than lost (J5), within a bound.
        if (this.pendingRollups.length < 20_000) this.pendingRollups.push(entry);
        console.error('[NetFlow] Daily rollup error (will retry):', (e as Error).message);
      }
    }
  }

  private async writeRollup(entry: { day: string; mac: string; siteId: number; upload: number; download: number; apps: Record<string, number> }): Promise<void> {
    await query(
      `INSERT INTO client_traffic_daily (mac_address, day, site_id, upload_bytes, download_bytes, app_breakdown)
       VALUES ($1, $6::date, $5, $2, $3, $4::jsonb)
       ON CONFLICT (mac_address, day, site_id) DO UPDATE SET
         upload_bytes   = client_traffic_daily.upload_bytes + EXCLUDED.upload_bytes,
         download_bytes = client_traffic_daily.download_bytes + EXCLUDED.download_bytes,
         app_breakdown  = (
           SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
           FROM (
             SELECT COALESCE(a.key, b.key) AS k,
                    to_jsonb(COALESCE((a.value)::bigint, 0) + COALESCE((b.value)::bigint, 0)) AS v
             FROM jsonb_each_text(client_traffic_daily.app_breakdown) a
             FULL OUTER JOIN jsonb_each_text(EXCLUDED.app_breakdown) b ON a.key = b.key
           ) merged
         )`,
      [entry.mac, entry.upload, entry.download, JSON.stringify(entry.apps), entry.siteId, entry.day]
    );
  }
}

export const netflowCollector = new NetflowCollector();
