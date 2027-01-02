import { neighbourProtocol } from '../../utils/neighbourProtocol';
import { isImpossibleSignal } from '../../utils/signalReadings';
import { neighbourPort, needsHostTable, learnedKey, type PortContext } from '../../utils/neighbourPort';
import { ZONE_HOST_COMMENT } from '../../utils/zoneFirewall';
import { compareRosVersions } from '../../utils/rosVersion';
import { bgpOptionParams, type BgpConnectionInput, type BgpInstanceInput } from '../../utils/bgpConnection';
import { routingPeersFrom } from '../../utils/routingPeers';
import { isisLspsFrom, type IsisLsp } from '../../utils/isisLsp';
import { tunnelsFrom } from '../../utils/tunnels';
import { rulesFrom, serviceFrom } from '../../utils/reverseProxy';
import { unifiedDiff, capText, normalizeExport } from '../../utils/configDiff';
import {
  conntrackActive, conntrackFields, dropRules, dropRates, chainField, coreLoads, temperatures, CONNTRACK_SPLIT_LIMIT, NEW_CONN_COMMENT,
  type DropSample,
} from '../../utils/deviceGraphs';
import { isAmbiguousWriteError, PartialApplyError, stepFailure } from '../changeGuard/partialApply';
import { createHash } from 'crypto';
import { ApiNotEnabledError } from '../../utils/sshOnly';
import { lease, dropSessions, type Lease, type SessionLane } from './sessionPool';
import { RouterOSClient, RouterOSTrapError, isNoSuchCommand, type ReadSpec } from './RouterOSClient';
import { usesApiTls } from '../../utils/apiTls';
import { query, queryOne } from '../../config/database';
import { expectReboot, PLANNED_REBOOT_MIN } from '../offlineAlerts';
import { bootChange } from '../../utils/bootTime';
import { logSafe } from '../../utils/logSafe';
import { legacyScanScript, parseLegacyScanOutput } from '../../utils/apScan';
import { resolveNeighbourDevices } from '../topology/resolveNeighbours';
import { getWriteApi } from '../../config/influxdb';
import { Point } from '@influxdata/influxdb-client';
import { AntennaAlignmentReader } from './antennaAlignment';
import { verifyDeviceSerial, IdentityMismatchError } from '../identityPins';
import { fit, normalizeMac } from '../../utils/fit';
import { rosDurationSeconds } from '../../utils/rosDuration';
import { guestSsidTag, legacyAuthTypes, legacyProfileName, legacyProfileParams } from './legacySecurity';
import { planPppoePassive, PPPOE_WRITE_COMMANDS } from '../../utils/ospfPppoe';
import { mlagBondConfigs } from '../../utils/mlagConfig';
import { decrypt } from '../../utils/crypto';
import { lookupVendor, ouiLoaded } from '../../utils/oui';
import { buildServerArpMap } from '../../utils/serverArp';
import { aggregateBridgeVlans, portVlanMembership, expandVlanIds, rosList } from '../../utils/vlan';
import { planDot1xPvidFollow, dot1xPortVlans, dot1xPortPvids, type Dot1xFollow, type Dot1xPortPvid } from '../../utils/dot1xEdit';
import { peerPortMissingVlans } from '../../utils/mlag';
import {
  classifyWifiRole, isCapsmanManaged, parseCapsmanStatus, parseCapStatus,
  normalizeRadios, macIndexKeys, parseRadioMonitor, resolveDatapath,
  clientsPerRadio, buildMacIndex, matchRadiosToDevices, matchLegacyRadio,
  legacyManagerEnabled, legacyCapInterfaces, legacyRadios, hasRadios, chooseWifiPackage,
  radioClientCount,
  type WifiRole,
} from './capsman';

/**
 * How each device's legacy wireless scan is read (#295), learned on the first
 * scan: 'script' when its API reply leaves out the privacy flag and the
 * script form has it, 'api' when the script form didn't help either.
 */
const legacyScanMode = new Map<number, 'script' | 'api'>();

/**
 * Version of the wireless role check. Devices classified by an older version
 * are probed once more; 2 added legacy CAPsMAN (#250).
 */
// 3: the legacy wireless package counts as radios only when it lists some, so an
// all-in-one router (hAP ac²) is standalone and a router without radios isn't.
// 4: the package is the one whose menu lists radios; the wifi menu answers on
// every RouterOS 7.13+ device, which hid a hAP ac²'s legacy radios.
const WIFI_ROLE_PROBE = 4;
/** The menus the CAPsMAN quick set reads and writes (#438). */
const CAPSMAN_MENU = /^\/(interface\/wifi\/(configuration|provisioning|capsman|cap|radio)|caps-man\/(configuration|provisioning|manager|radio)|interface\/wireless(\/cap)?)$/;

/**
 * How often a device found to have no wireless role is checked again. CAPsMAN
 * can be switched on after a router was added, and a 'none' was never looked
 * at again, so the controller's CAPs and clients were never read (#365).
 */
const WIFI_ROLE_RECHECK_MS = 24 * 60 * 60 * 1000;

/**
 * A role seen once that would replace a device's recorded one, by device id.
 * A recorded role is only changed when two checks in a row agree: one bad read
 * after a restart turned working controllers into 'none' and cleared their CAP
 * inventory (#365). Kept in memory, so the first check after a restart can't
 * change a role on its own.
 */
const pendingWifiRole = new Map<number, WifiRole>();

/**
 * Each device's host table entries at its previous client poll, per MAC, so a
 * MAC listed in two VLANs goes with the entry that has just appeared (#646).
 */
const lastHostEntries = new Map<number, Map<string, Set<string>>>();

/**
 * What one CAPsMAN reported, by key, for removing what's gone afterwards; null
 * where the read failed.
 */
interface CapsmanInventory {
  radios: string[] | null;
  configurations: string[] | null;
  provisioning: string[] | null;
}
import {
  parseLteMonitor, overallQuality, detectChanges, type LteStatus,
} from '../../utils/lte';
import { bytesSince, periodKey, shouldSend } from '../../utils/dataCap';
import { parseDeviceLogTime } from '../../utils/deviceTime';
import { BackupService } from '../BackupService';
import { apiExport } from '../apiExport';
import { storeProxyConnections } from '../ProxyLogService';
import { writeClientCounts } from '../clientCounts';

/** RouterOS update commands reach out to MikroTik's servers and are slow by nature. */
const UPDATE_CHECK_TIMEOUT_MS = 90_000;
/** How long to keep reading the result of an update check before taking what's there (#586). */
const UPDATE_SETTLE_MS = 20_000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/**
 * `/log/print` returns the device's entire ring buffer -- a thousand sentences
 * is normal -- and measured against real hardware it routinely outruns the 30s
 * default. Timing it out cost the device's whole log *and*, before the client
 * learned to abandon a timed-out connection, desynchronised the session (#137).
 */
const LOG_READ_TIMEOUT_MS = 120_000;
import { rememberManagerAddress } from '../../utils/managerAddresses';
import { selectNewLogLines, highestStoredId, surrogateLogId, storedLogId, resumePoint, bufferMark, type RawLogLine } from '../../utils/logDedup';
import {
  parseUpdateStatus, latestFromStream, peakPercent, updateCheckSettled, type UpdateStatus,
} from '../../utils/updateStatus';

/** What `/system/package/update/download` reported while it ran. */
export interface DownloadResult {
  status: UpdateStatus;
  /** Furthest percentage seen, so a partial download can say how far it got. */
  peakPercent: number | null;
  /** Number of progress rows streamed; zero means the device said nothing. */
  rows: number;
}
import { alertService } from '../AlertService';
import { readRevocation } from '../../utils/certRecord';
import { managerAddressFromActive, stripOwnSessionNoise } from '../../utils/logNoise';
import { ALL_MODULES, type PollModules } from '../../utils/pollModules';
import { planVlanWrite, frameTypesFor, planTaggedRemovals, planAccessRemovals } from '../../utils/bridgeVlanPlan';
import { arpSighting, isLeaseEntry, overdueLeases, unheardLeaseEntries, ARP_STALE_GRACE_MINUTES } from '../../utils/arpPresence';
import { pickArp, pickLeases, pickHostEntry, hostEntryKey, type HostEntry } from '../../utils/clientEntryPick';
import { planBridgePortMove, bridgeDeleteRefusal } from '../../utils/bridgePortMove';
import { normalizeHealth, evaluateHealth, type HealthVerdict, type HealthIssue } from '../../utils/deviceHealth';
import { resolveChannel } from '../../utils/updateChannel';
import { registerPollSession } from '../../utils/pollJobContext';
import { translateToWifiParams, wifiInterfaceChange, legacyInterfaceChange, radioRefuses } from './wifiParams';
import { toV7FilterRule } from './routeFilter';
import { usesRemoteLogFormat, toSyslogActionParams } from './syslogAction';
import { configuredServices } from '../../utils/ipServices';
import { isClockChangeLine } from '../../utils/clockLogLines';
import { planNtpWrites, isLegacyClient, legacyServerList, type NtpForm } from './ntpSettings';
import { recordInterfaceCounters } from '../interfaceErrors';
import { parseRateBps } from '../../utils/wifiRate';
import { probeUserManager, USER_MANAGER_RECHECK_MS } from '../userManager';
import { cachePairs, due as dnsPairsDue, writeCachePairs } from '../dns/dnsCacheStore';
import { poolSize, usedPerPool } from '../../utils/dhcpPools';
import { recordOptics } from '../opticLevels';
import { sfpConnector } from '../../utils/sfpModule';
import { recordLinkRate } from '../linkSpeed';
import { routeOf } from '../jumpHosts';
import { firewallMenu, type FirewallFamily } from '../../utils/firewallFamily';
import { smsMessages, messagesFrom, SMS_ID, type SmsMessage } from '../../utils/lteSms';
import { portMonitorDesignated, bridgeIdOf } from '../../utils/stpUpstream';
import { inheritClientOverrides } from '../../utils/clientOverrides';
import { vpnClientsFrom, type WireguardPeerRow } from '../../utils/vpnClients';
import { syncDhcpReservations, storeNeighbors6 } from '../ipam';
import { alertNewClients } from '../newClientAlerts';
import { IPSEC_WRITE_PATHS, tunnelBase, tunnelComment, type IpsecLive } from '../../utils/ipsecSetup';
import { WG_WRITE_PATHS, wgComment, type WgLive } from '../../utils/wireguardSetup';
import { ZT_WRITE_COMMANDS, type ZtLive } from '../../utils/zerotierSetup';
import { noteRosVersion } from '../rosChanges';
import { WF_WRITE_COMMANDS, WF_COMMENT, type WfLive } from '../../utils/wanFailover';
import { SITE_WIFI_WRITE_COMMANDS, type SiteWifiLive } from '../../utils/siteWifi';
import { SITE_VLAN_WRITE_COMMANDS, type SiteVlanLive } from '../../utils/siteVlans';
import { PORTAL_WRITE_COMMANDS } from '../../utils/hotspotPortal';

/** The device tables the bridge-port checks read (#258). */
export interface BridgeState {
  bridgePorts: Record<string, string>[]; interfaces: Record<string, string>[];
  bridgeVlans: Record<string, string>[]; addresses: Record<string, string>[];
  dhcpClients: Record<string, string>[]; vlanInterfaces: Record<string, string>[];
  dhcpServers: Record<string, string>[];
}

/** How long to look for the hardware-offload flag where it is expected after a bridge move. */
const OFFLOAD_WAIT_MS = 12_000;

/** A RouterOS property name: lower-case words joined by '-' or '.', never '.id'. */
const ROS_PROPERTY = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/;

/** DB column limits for topology_links (see migrate.ts); reject oversize rows instead of silent truncation. */
const TOPOLOGY_LINK_LIMITS = {
  from_interface: 512,
  to_interface: 512,
  neighbor_address: 45,
  neighbor_identity: 255,
  neighbor_platform: 255,
  neighbor_mac: 17,
  neighbor_caps: 255,
  discovered_by: 512,
} as const;

function topologyNeighborOversized(
  field: keyof typeof TOPOLOGY_LINK_LIMITS,
  value: string | null | undefined
): { limit: number; len: number } | null {
  if (value == null || value === '') return null;
  const limit = TOPOLOGY_LINK_LIMITS[field];
  return value.length > limit ? { limit, len: value.length } : null;
}

/** Normalise a RouterOS band string + frequency (MHz) to a coarse RF band tag. */
function rfBand(band: string | undefined, frequency: number): '2.4' | '5' | '6' | 'unknown' {
  const b = (band || '').toLowerCase();
  if (b.includes('6ghz') || (frequency >= 5925 && frequency <= 7125)) return '6';
  if (b.includes('5ghz') || (frequency >= 4900 && frequency < 5925)) return '5';
  if (b.includes('2ghz') || (frequency >= 2400 && frequency < 2500)) return '2.4';
  return 'unknown';
}

/** A coarse RF band tag → the RouterOS-style band prefix we store for display. */
function bandPrefix(frequency: number): string | null {
  const b = rfBand(undefined, frequency);
  return b === '2.4' ? '2ghz' : b === '5' ? '5ghz' : b === '6' ? '6ghz' : null;
}

/**
 * Parse the new wifi package's monitor "channel" string into frequency + width.
 * Format: "<freq>/<phy>[/<control-positions>]" e.g. "2412/ax/Ce", "5180/ax/Ceee".
 * The control-position letters encode width: 1→20, 2→40, 4→80, 8→160 MHz.
 */
function parseWifiMonitorChannel(channel: string): { frequency: number; width: string } | null {
  if (!channel) return null;
  const segs = channel.split('/');
  const frequency = parseInt(segs[0], 10);
  if (!frequency || isNaN(frequency)) return null;
  const letters = (segs[2] || '').replace(/[^a-zA-Z]/g, '').length;
  const width = letters >= 8 ? '160mhz' : letters >= 4 ? '80mhz' : letters >= 2 ? '40mhz' : '20mhz';
  return { frequency, width };
}

/**
 * The legacy package's monitor "channel": "<freq>/<width>[-<extension>]/<phy>(<power>)",
 * e.g. "2412/20-Ce/gn(17dBm)", "5180/20-Ceee/ac(28dBm)", "5180/20/an". The width is
 * that of the control channel; each letter of the extension is another 20 MHz.
 */
export function parseLegacyMonitorChannel(channel: string): { frequency: number; width: string } | null {
  const m = /^(\d{4})(?:\.\d+)?(?:\/(\d+)(?:-([A-Za-z]+))?)?/.exec(channel.trim());
  if (!m) return null;
  const base = Number(m[2] || 20);
  const letters = m[3]?.length ?? 0;
  const width = letters >= 8 ? 160 : letters >= 4 ? 80 : letters >= 2 ? 40 : base;
  return { frequency: Number(m[1]), width: `${width}mhz` };
}

export interface DeviceRow {
  id: number;
  name: string;
  /**
   * True once an operator has deliberately named this device (Add Device with
   * a name unlike the router's own identity, or a rename in Edit Device) —
   * collectSystemInfo() then leaves `name` alone instead of following
   * /system/identity on every poll. Optional/falsy on a DeviceRow built by
   * hand for a single narrow action (never poured through collectSystemInfo),
   * so `undefined` safely means "not locked" rather than requiring every call
   * site to know about it.
   */
  name_locked?: boolean;
  ip_address: string;
  api_port: number;
  api_tls?: boolean | null;
  ssh_port?: number;
  api_username: string;
  api_password_encrypted: string;
  ssh_username?: string;
  ssh_password_encrypted?: string;
  model?: string;
  ros_version?: string;
  device_type: string;
  status: string;
  /** Force-added without a successful first poll. */
  force_add_pending?: boolean;
  /** Added over SSH only; the API isn't enabled yet (#174). */
  ssh_only?: boolean;
  /** The jump host it's reached through; null for direct. */
  jump_host_id: number | null;
}

/** Physical ethernet names, which is all `monitor` will accept. */
function allEthernetNames(
  ifaces: Record<string, string>[],
  bridgeNames: Set<string>,
  bondNames: Set<string>
): string[] {
  return ifaces
    .filter((i) => (i['type'] || '') === 'ether')
    .map((i) => i['name'])
    .filter((n): n is string => !!n && !bridgeNames.has(n) && !bondNames.has(n));
}

/** A log line this poll stored. */
export interface NewLogEvent { id: number; event_time: Date; severity: string; message: string }

/** The IPsec setup's read: long address lists and routing tables take a while to walk. */
const IPSEC_READ_TIMEOUT_MS = 120_000;
/** What the IPsec plan needs of a route that isn't its own (#605). */
const ROUTE_PROPS = '.id,dst-address,gateway,immediate-gw,routing-table,distance,active,dynamic,static,connect,disabled,comment';

/** Longest log message kept; RouterOS's own are a few hundred characters at most. */
const MAX_LOG_MESSAGE = 4096;

/**
 * One client sighting: mac, hostname, ip, interface, vlan, tx, rx, signal,
 * type, tx rate, rx rate.
 */
type ClientRow = [string, string | null, string | null, string | null, number | null,
  number, number, number | null, string, number | null, number | null];
const CLIENT_BATCH = 500;

const CLIENT_UPSERT_SET = `
  ON CONFLICT (device_id, mac_address) DO UPDATE SET
    hostname=COALESCE(EXCLUDED.hostname, clients.hostname),
    ip_address=COALESCE(NULLIF(EXCLUDED.ip_address,''), clients.ip_address),
    ip_source=CASE WHEN NULLIF(EXCLUDED.ip_address,'') IS NOT NULL THEN NULL ELSE clients.ip_source END,
    ip_seen_at=CASE WHEN NULLIF(EXCLUDED.ip_address,'') IS NOT NULL THEN NOW() ELSE clients.ip_seen_at END,
    interface_name=COALESCE(EXCLUDED.interface_name, clients.interface_name),
    -- The VLAN of this sighting, not one kept from an earlier sighting on
    -- another port: a client seen by ARP on vrrp20 kept VLAN 98 from the
    -- bridge (#363). Kept only when the port isn't known either.
    vlan_id=CASE WHEN EXCLUDED.interface_name IS NULL THEN clients.vlan_id ELSE EXCLUDED.vlan_id END,
    tx_bytes=EXCLUDED.tx_bytes,
    rx_bytes=EXCLUDED.rx_bytes,
    signal_strength=EXCLUDED.signal_strength,
    client_type=EXCLUDED.client_type,
    -- Kept when a bridge or ARP entry outlives the registration, which makes the
    -- row "wired" just before the client goes offline (#712).
    wifi_seen_at=CASE WHEN EXCLUDED.client_type = 'wireless' THEN NOW() ELSE clients.wifi_seen_at END,
    tx_rate_bps=EXCLUDED.tx_rate_bps,
    rx_rate_bps=EXCLUDED.rx_rate_bps,
    active=TRUE,
    last_seen=NOW(),
    first_seen=COALESCE(clients.first_seen, NOW())`;

/**
 * Store a device's clients, 500 to a statement (#442). One statement per
 * client was thousands of round trips a fast poll on a campus switch, whose
 * bridge sees every MAC on the network, and the polls queued for the database
 * pool behind each other until some ran past their time limit. A batch that
 * fails is retried one row at a time, so one bad row still costs only itself
 * (P2-20). Returns the MACs stored.
 */
/**
 * A client this device sees for the first time gets the name and category it
 * already has from the site's other devices (utils/clientOverrides). Rows
 * that were only updated (xmax <> 0) already have theirs. A failure costs
 * only the inherited name, so it is logged and the poll goes on.
 */
async function inheritNew(deviceId: number, deviceName: string, rows: Array<{ mac_address: string; inserted: boolean }>): Promise<void> {
  const fresh = (rows ?? []).filter((r) => r.inserted).map((r) => r.mac_address);
  if (fresh.length === 0) return;
  try {
    await inheritClientOverrides(deviceId, fresh);
  } catch (err) {
    console.warn(`[${logSafe(deviceName)}] Could not give ${fresh.length} new client row(s) their saved names: ${logSafe((err as Error).message)}`);
  }
}

export async function upsertClients(deviceId: number, deviceName: string, rows: ClientRow[]): Promise<string[]> {
  const stored: string[] = [];
  const inserted: string[] = [];
  let updated = 0;
  const note = (res: Array<{ mac_address: string; inserted: boolean }>) => {
    for (const r of res ?? []) if (r.inserted) inserted.push(r.mac_address); else updated++;
  };
  for (let i = 0; i < rows.length; i += CLIENT_BATCH) {
    const batch = rows.slice(i, i + CLIENT_BATCH);
    const col = (n: number) => batch.map((r) => r[n]);
    try {
      const res = await query<{ mac_address: string; inserted: boolean }>(
        `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, vlan_id, tx_bytes, rx_bytes,
                              signal_strength, client_type, tx_rate_bps, rx_rate_bps, active, last_seen, first_seen, ip_seen_at, wifi_seen_at)
         SELECT $1, u.*, TRUE, NOW(), NOW(), CASE WHEN NULLIF(u.ip, '') IS NOT NULL THEN NOW() END,
                CASE WHEN u.kind = 'wireless' THEN NOW() END
           FROM unnest($2::varchar[], $3::varchar[], $4::varchar[], $5::varchar[], $6::int[], $7::bigint[], $8::bigint[],
                       $9::int[], $10::varchar[], $11::bigint[], $12::bigint[])
                AS u(mac, hostname, ip, iface, vlan, tx, rx, signal, kind, tx_rate, rx_rate)
        ${CLIENT_UPSERT_SET}
         RETURNING mac_address, (xmax = 0) AS inserted`,
        [deviceId, col(0), col(1), col(2), col(3), col(4), col(5), col(6), col(7), col(8), col(9), col(10)],
      );
      stored.push(...batch.map((r) => r[0]));
      note(res);
      await inheritNew(deviceId, deviceName, res);
    } catch (batchErr) {
      // Said once a batch, so a batch that always fails shows in the log: the
      // statement once lost its alias and every poll fell back unnoticed.
      console.warn(`[${logSafe(deviceName)}] Storing ${batch.length} clients one at a time; the batch failed: ${logSafe((batchErr as Error).message)}`);
      for (const row of batch) {
        try {
          const one = await query<{ mac_address: string; inserted: boolean }>(
            `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, vlan_id, tx_bytes, rx_bytes,
                                  signal_strength, client_type, tx_rate_bps, rx_rate_bps, active, last_seen, first_seen, ip_seen_at, wifi_seen_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE,NOW(),NOW(),CASE WHEN NULLIF($4::varchar, '') IS NOT NULL THEN NOW() END,
                     CASE WHEN $10::varchar = 'wireless' THEN NOW() END)
            ${CLIENT_UPSERT_SET}
             RETURNING mac_address, (xmax = 0) AS inserted`,
            [deviceId, ...row],
          );
          stored.push(row[0]);
          note(one);
          await inheritNew(deviceId, deviceName, one);
        } catch (err) {
          console.error(`[${deviceName}] Skipped client ${row[0]}:`, (err as Error).message);
        }
      }
    }
  }
  // New clients (#549). A device's first poll of clients, with nothing stored
  // for it before, is where everything it sees is new to it but not to the
  // site, so it's recorded without an alert.
  if (inserted.length > 0) {
    const firstPoll = updated === 0 && !(await query<{ any: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM clients WHERE device_id = $1 AND NOT (mac_address = ANY($2::text[]))) AS any`,
      [deviceId, inserted],
    ).then((r) => r[0]?.any).catch(() => false));
    await alertNewClients(deviceId, deviceName, inserted, firstPoll);
  }
  return stored;
}

export class DeviceCollector {
  private client: RouterOSClient;
  reportedSerial: string | null = null;

  constructor(private device: DeviceRow, timeouts: { connectTimeoutMs?: number; readTimeoutMs?: number } = {}) {
    this.client = new RouterOSClient(
      device.ip_address,
      device.api_port,
      device.api_username,
      decrypt(device.api_password_encrypted),
      timeouts.connectTimeoutMs ?? 15000,
      timeouts.readTimeoutMs ?? 30000,
      usesApiTls(device),
      routeOf(device),
    );
    // Lets the poller cancel this session if its job runs out of time.
    registerPollSession(this);
  }

  /** A plain API call, for menus the collector has no method for (timed changes, #580). */
  async exec(path: string, params: Record<string, string> = {}, queries: string[] = []): Promise<Record<string, string>[]> {
    return this.client.execute(path, params, queries);
  }

  /** Set once the poller gave up on this job; see abort(). */
  private aborted = false;

  /** Phase timings of this session, for Settings → Polling (#301). */
  timings: { connectMs: number; reused: boolean } = { connectMs: 0, reused: false };

  /**
   * Time this poll spent waiting on the device's answers since it connected
   * (#301); the rest of the collecting is the database and processing.
   */
  deviceTime(): number {
    return this.client.takeDeviceTime();
  }
  private leaseHandle: Lease | null = null;

  /**
   * Connect for a poll through the session pool (#301): an open session for
   * this device and lane is reused, a new one is opened and kept otherwise.
   * When the pooled session is busy, or pooling is off, connects on its own.
   * Pair with release(ok) rather than disconnect().
   */
  async connectPooled(lane: SessionLane, enabled = true): Promise<void> {
    const started = Date.now();
    if (!enabled) {
      // Switched off: close any sessions still open from before.
      dropSessions(this.device.id);
      await this.connect(); this.timings = { connectMs: Date.now() - started, reused: false }; this.client.takeDeviceTime(); return;
    }
    if (this.aborted) throw new Error('Poll cancelled: it ran past its time limit');
    const l = lease(this.device, lane, usesApiTls(this.device), () => this.client);
    if (!l) { await this.connect(); this.timings = { connectMs: Date.now() - started, reused: false }; this.client.takeDeviceTime(); return; }
    this.leaseHandle = l;
    this.client = l.client;
    try {
      if (l.fresh) {
        await this.connect();
        l.markVerified();
      } else if (l.needsVerify) {
        await this.verifySerial();
        l.markVerified();
      }
    } catch (e) {
      this.release(false);
      throw e;
    }
    this.timings = { connectMs: Date.now() - started, reused: !l.fresh }; this.client.takeDeviceTime();
  }

  /**
   * A connection of this poll's own, closed by release(): for a job that
   * shouldn't share a kept session (a MAC scan streams a command for seconds),
   * without closing the device's kept sessions as connectPooled(lane, false) does.
   */
  async connectOwn(): Promise<void> {
    const started = Date.now();
    await this.connect();
    this.timings = { connectMs: Date.now() - started, reused: false };
    this.client.takeDeviceTime();
  }

  /** The open API session, for a read that takes one rather than opening its own (#461). */
  session(): RouterOSClient {
    return this.client;
  }

  /** End a poll: a pooled session is kept when the poll succeeded, closed otherwise. */
  release(ok: boolean): void {
    if (this.leaseHandle) {
      const l = this.leaseHandle;
      this.leaseHandle = null;
      l.release(ok && !this.aborted);
    } else {
      this.client.disconnect();
    }
  }

  async connect(): Promise<void> {
    if (this.aborted) throw new Error('Poll cancelled: it ran past its time limit');
    // Added over SSH only (#174): nothing here works until the API is on. Many
    // routes load only a few columns, so the flag is looked up when it's missing.
    let sshOnly = this.device.ssh_only;
    let name = this.device.name;
    if (sshOnly === undefined && this.device.id) {
      const row = await queryOne<{ ssh_only: boolean; name: string }>(
        `SELECT ssh_only, name FROM devices WHERE id = $1`, [this.device.id]).catch(() => null);
      sshOnly = row?.ssh_only;
      name = name ?? row?.name;
    }
    if (sshOnly) throw new ApiNotEnabledError(name ?? `Device ${this.device.id}`);
    await this.client.connect();
    await this.verifySerial();
  }

  /**
   * Is this still the device the record is about (outside review P2-19)? A
   * different serial number means another device answers at the address, so
   * the connection is closed before anything is read from or written to it.
   * A device with no serial (CHR, x86) or that won't say has nothing to
   * compare, and a database hiccup here doesn't fail the poll.
   */
  private async verifySerial(): Promise<void> {
    let serial: string | undefined;
    try {
      const rb = await this.client.execute('/system/routerboard/print');
      serial = rb[0]?.['serial-number'];
      this.reportedSerial = serial?.trim() || null;
    } catch {
      return;
    }
    if (!serial) return;
    try {
      await verifyDeviceSerial(this.device.id, this.device.name, serial);
    } catch (err) {
      if (err instanceof IdentityMismatchError) {
        this.client.disconnect();
        throw err;
      }
    }
  }

  disconnect(): void {
    this.client.disconnect();
  }

  private alignmentReader = new AntennaAlignmentReader((command, params) => this.client.execute(command, params));

  readAntennaAlignment() {
    return this.alignmentReader.read();
  }

  /**
   * Stop a poll that ran past its time limit (utils/pollJobContext.ts). The
   * connection is closed, and the device is not marked online afterwards: the
   * job already counted as failed, and a late "online" left its outage open.
   */
  abort(): void {
    this.aborted = true;
    this.client.disconnect();
    // A pooled session is dropped too: its reply stream can't be trusted now.
    if (this.leaseHandle) { this.leaseHandle.release(false); this.leaseHandle = null; }
  }

  // ─── Fast poll (every 30s) ─────────────────────────────────────────────────

  /**
   * Which collectors are switched on. Defaults to all, so a caller that does
   * not set them behaves exactly as before.
   */
  modules: PollModules = ALL_MODULES;
  /**
   * Send a fast poll's reads together (#301): one round trip instead of one
   * per read. Settings → Polling can turn it off.
   */
  pipelineReads = true;

  async collectFast(): Promise<void> {
    if (this.pipelineReads) {
      // The reads every fast poll makes, sent together; the collectors below
      // are served from the answers and ask the device for anything else.
      const reads: ReadSpec[] = [
        { command: '/interface/print', params: { stats: '' } },
        { command: '/interface/ethernet/print', params: { stats: '' } },
        { command: '/system/resource/print' },
        // Device graphs (#402): per-core CPU, conntrack, drop counters.
        { command: '/system/resource/cpu/print' },
        { command: '/ip/firewall/connection/tracking/print' },
        { command: '/ip/firewall/filter/print', params: { stats: '' } },
        { command: '/ip/firewall/raw/print', params: { stats: '' } },
        { command: '/ip/firewall/mangle/print', params: { stats: '' } },
      ];
      if (this.modules.clients) {
        reads.push(
          { command: '/interface/wifi/print' }, { command: '/interface/wireless/print' },
          { command: '/ip/arp/print' }, { command: '/ip/dhcp-server/lease/print' },
          { command: '/interface/wifi/registration-table/print' }, { command: '/interface/bridge/host/print' },
        );
      }
      if (this.device.device_type === 'switch') reads.push({ command: '/interface/ethernet/poe/print' });
      await this.client.prefetch(reads).catch(() => { /* read one by one instead */ });
    }
    try {
      await this.collectFastReads();
    } finally {
      this.client.endPrefetch();
    }
  }

  private async collectFastReads(): Promise<void> {
    await this.collectInterfaceTraffic();
    await this.collectResourceUsage();
    await this.collectGraphMetrics();
    if (this.modules.clients) await this.updateClients();
    if (this.modules.dnsCache && (this.device as unknown as { dns_resolver?: boolean }).dns_resolver) await this.collectDnsCache();
    // Radios of its own, whatever it was added as: an all-in-one router such
    // as the hAP ac² is an access point too.
    if (hasRadios(this.device as unknown as { device_type: string; wifi_role?: string | null })) {
      await this.collectWirelessStats();
    }
    if (this.device.device_type === 'switch') {
      await this.collectPoePower();
    }
    if ((this.device as unknown as { has_lte?: boolean }).has_lte) {
      await this.collectLte();
    }
    if (this.aborted) throw new Error('Poll cancelled: it ran past its time limit');
    this.assertStillConnected();
    await this.updateDeviceStatus('online');
  }

  /**
   * The individual collectors log and swallow their own errors, so a poll
   * whose connection dropped halfway still reached "online" with a fresh
   * last_seen (outside review J1). A lost connection fails the poll instead.
   */
  private assertStillConnected(): void {
    if (!this.client.isConnected()) throw new Error('The connection to the device was lost during the poll');
  }

  // ─── Slow poll (every 5 min) ───────────────────────────────────────────────

  /**
   * Should wireless data be collected from this device?
   *
   * `device_type` alone is wrong for CAPsMAN: a dedicated controller is usually
   * classified as a router, has no radios of its own, and yet owns the wireless
   * configuration of the entire fleet. A device without a wireless role is
   * checked again about once a day, and on a manual Sync (`recheck`), so CAPsMAN
   * switched on later is noticed (#365): two calls a day, not every poll.
   */
  private shouldCollectWireless(recheck = false): boolean {
    if (this.device.device_type === 'wireless_ap' || this.device.device_type === 'wisp') return true;
    const d = this.device as unknown as { wifi_role?: string | null; wifi_role_probe?: number | null; wifi_role_checked_at?: string | Date | null };
    const role = d.wifi_role;
    if (role == null) return true;                 // never determined — probe once
    // Classified by an older role check: look once more (legacy CAPsMAN, #250).
    if ((d.wifi_role_probe ?? 0) < WIFI_ROLE_PROBE) return true;
    // 'standalone' is a device with its own radios (an all-in-one router, say).
    if (role !== 'none') return true;
    if (recheck) return true;
    const checked = d.wifi_role_checked_at ? new Date(d.wifi_role_checked_at).getTime() : 0;
    return !(Date.now() - checked < WIFI_ROLE_RECHECK_MS);
  }

  async collectSlow(): Promise<void> {
    await this.collectInterfaces();
    await this.collectIpAddressesCache();
    await this.collectVlans();
    await this.collectSystemInfo();
    await this.collectStp();
    await this.collectLte();
    if (this.modules.certificates) await this.collectCertificates();
    await this.collectWireGuardPeers();
    await this.collectRoutingPeers();
    await this.collectTunnels();
    await this.collectReverseProxy();
    await this.collectConnTrackSplit();
    await this.collectBans();
    if (this.shouldCollectWireless()) {
      await this.collectWirelessInterfaces();
      await this.collectSecurityProfiles();
      await this.collectCapsman();
    }
    await this.checkUserManager();
    await this.collectDhcpPools();
    if (this.modules.dnsCache) await this.checkDnsResolver();
  }

  /**
   * Does this router answer DNS for its network (#366)? Its cache then holds
   * the names behind the addresses its clients reach. Asked each slow poll; a
   * failed read keeps what was stored.
   */
  private async checkDnsResolver(): Promise<void> {
    try {
      const dns = (await this.client.execute('/ip/dns/print'))[0];
      if (!dns) return;
      const on = dns['allow-remote-requests'] === 'true' || dns['allow-remote-requests'] === 'yes';
      if (on !== Boolean((this.device as unknown as { dns_resolver?: boolean }).dns_resolver)) {
        await query(`UPDATE devices SET dns_resolver = $2 WHERE id = $1`, [this.device.id, on]);
        (this.device as unknown as { dns_resolver?: boolean }).dns_resolver = on;
      }
    } catch { /* advisory */ }
  }

  /**
   * The names in a resolving router's DNS cache (#366), each fast poll since
   * records last only their TTL. Only pairs not written in the last ten
   * minutes are written.
   */
  private async collectDnsCache(): Promise<void> {
    try {
      const rows = await this.client.execute('/ip/dns/cache/print', { '.proplist': 'name,type,data' }, [], { timeoutMs: 20_000 });
      const siteId = (this.device as unknown as { site_id?: number | null }).site_id ?? 0;
      const pairs = dnsPairsDue(siteId, cachePairs(rows));
      if (pairs.length) await writeCachePairs(siteId, pairs);
    } catch { /* a missed minute is a small gap */ }
  }

  /**
   * How full each IPv4 address pool is (#156). Two reads; a device without
   * pools stores nothing. A failed read keeps what was stored.
   */
  private async collectDhcpPools(): Promise<void> {
    try {
      const pools = await this.client.execute('/ip/pool/print').catch(() => null);
      if (pools === null) return;
      // RouterOS 7 reports total and used on each pool; older releases need
      // the used-address list, which can run to thousands of rows.
      const reportsCounts = pools.every((p) => p['total'] !== undefined && p['used'] !== undefined);
      const used = pools.length && !reportsCounts
        ? await this.client.execute('/ip/pool/used/print', { '.proplist': 'pool' }).catch(() => null)
        : [];
      if (used === null) return;
      const counts = usedPerPool(used);
      const names: string[] = [];
      for (const p of pools) {
        const name = (p['name'] || '').slice(0, 64);
        if (!name) continue;
        names.push(name);
        await query(
          `INSERT INTO dhcp_pool_usage (device_id, name, ranges, size, used, updated_at) VALUES ($1,$2,$3,$4,$5,NOW())
           ON CONFLICT (device_id, name) DO UPDATE SET ranges=$3, size=$4, used=$5, updated_at=NOW()`,
          [this.device.id, name, p['ranges'] ?? null,
           reportsCounts ? Number(p['total']) || poolSize(p['ranges']) : poolSize(p['ranges']),
           reportsCounts ? Number(p['used']) || 0 : counts.get(p['name']) ?? 0]);
      }
      await query(`DELETE FROM dhcp_pool_usage WHERE device_id = $1 AND NOT (name = ANY($2::text[]))`, [this.device.id, names]);
    } catch (err) {
      console.warn(`[${this.device.name}] DHCP pools not read:`, (err as Error).message);
    }
  }

  /**
   * Does this device run User Manager (#251)? Asked once a day, so a device
   * that starts running it shows up on the Services page within a day, and
   * the rest of the fleet pays one call a day. A Sync asks every time (`now`).
   */
  private async checkUserManager(now = false): Promise<void> {
    const d = this.device as unknown as { user_manager_checked_at?: string | Date | null };
    const last = d.user_manager_checked_at ? new Date(d.user_manager_checked_at).getTime() : 0;
    if (!now && Date.now() - last < USER_MANAGER_RECHECK_MS) return;
    const running = await probeUserManager((cmd) => this.client.execute(cmd));
    if (running === null) return;
    await query(`UPDATE devices SET user_manager = $2, user_manager_checked_at = NOW() WHERE id = $1`, [this.device.id, running])
      .catch(() => { /* advisory */ });
  }

  /**
   * WireGuard peers and their last handshake, for the stale-peer alert (#208).
   * A device without WireGuard (RouterOS 6, or no package) answers "no such
   * command" and simply has none; a failed read keeps what was stored.
   */
  async collectWireGuardPeers(): Promise<void> {
    let ifaces: Record<string, string>[];
    let peers: Record<string, string>[];
    try {
      ifaces = await this.client.execute('/interface/wireguard/print');
      peers = await this.client.execute('/interface/wireguard/peers/print', { detail: '' });
    } catch (err) {
      if (err instanceof RouterOSTrapError) {
        await query(`DELETE FROM wireguard_peers WHERE device_id = $1`, [this.device.id]).catch(() => {});
      }
      return;
    }
    try {
      const ifaceDisabled = new Map(ifaces.map((i) => [i['name'], i['disabled'] === 'true']));
      const seen: string[] = [];
      for (const p of peers) {
        const id = p['.id'];
        if (!id) continue;
        seen.push(id);
        const endpoint = p['current-endpoint-address'] || p['endpoint-address'] || '';
        const port = p['current-endpoint-port'] || p['endpoint-port'] || '';
        await query(
          `INSERT INTO wireguard_peers (device_id, peer_id, interface, name, public_key, endpoint, allowed_address,
                                        last_handshake_sec, disabled, interface_disabled, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
           ON CONFLICT (device_id, peer_id) DO UPDATE SET
             interface = EXCLUDED.interface, name = EXCLUDED.name, public_key = EXCLUDED.public_key,
             endpoint = EXCLUDED.endpoint, allowed_address = EXCLUDED.allowed_address,
             last_handshake_sec = EXCLUDED.last_handshake_sec, disabled = EXCLUDED.disabled,
             interface_disabled = EXCLUDED.interface_disabled, updated_at = NOW()`,
          // RouterOS names peers peer1, peer2... by itself; a comment says more.
          [this.device.id, fit(id, 16), fit(p['interface'] || null, 64),
           fit((/^peer\d+$/.test(p['name'] || '') ? p['comment'] : '') || p['name'] || p['comment'] || null, 128),
           fit(p['public-key'] || null, 64), fit(endpoint ? (port ? `${endpoint}:${port}` : endpoint) : null, 128),
           p['allowed-address'] || null, rosDurationSeconds(p['last-handshake']),
           p['disabled'] === 'true', ifaceDisabled.get(p['interface']) ?? false]
        );
      }
      await query(`DELETE FROM wireguard_peers WHERE device_id = $1 AND NOT (peer_id = ANY($2::text[]))`, [this.device.id, seen]);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store WireGuard peers:`, (err as Error).message);
    }
  }

  /**
   * BGP peers, OSPF neighbours and IS-IS adjacencies (#279, #564). Three cheap
   * reads on a device without any; the sessions and neighbours only where
   * something is configured. A failed read keeps what was stored, as for WireGuard.
   */
  async collectRoutingPeers(): Promise<void> {
    const none = () => [] as Record<string, string>[];
    const absent = (e: unknown) => (e instanceof RouterOSTrapError ? none() : Promise.reject(e));
    let bgpConnections: Record<string, string>[];
    let ospfInstances: Record<string, string>[];
    let isisInstances: Record<string, string>[];
    try {
      [bgpConnections, ospfInstances, isisInstances] = await Promise.all([
        // RouterOS 7: connection; 6: peer. A device without either answers with a trap.
        this.client.execute('/routing/bgp/connection/print', { detail: '' })
          .catch((e) => (e instanceof RouterOSTrapError
            ? this.client.execute('/routing/bgp/peer/print', { detail: '' }).catch(absent)
            : Promise.reject(e))),
        this.client.execute('/routing/ospf/instance/print').catch(absent),
        // IS-IS is RouterOS 7.13 and later; older versions have no such menu.
        this.client.execute('/routing/isis/instance/print').catch(absent),
      ]);
    } catch {
      return;
    }
    if (bgpConnections.length === 0 && ospfInstances.length === 0 && isisInstances.length === 0) {
      await query(`DELETE FROM routing_peers WHERE device_id = $1`, [this.device.id]).catch(() => {});
      return;
    }
    try {
      const [bgpSessions, ospfNeighbors, isisNeighbors] = await Promise.all([
        bgpConnections.length ? this.client.execute('/routing/bgp/session/print', { detail: '' }).catch(none) : none(),
        ospfInstances.length ? this.client.execute('/routing/ospf/neighbor/print', { detail: '' }) : none(),
        isisInstances.length ? this.client.execute('/routing/isis/neighbor/print', { detail: '' }) : none(),
      ]);
      const peers = routingPeersFrom({ bgpConnections, bgpSessions, ospfNeighbors, isisNeighbors });
      for (const p of peers) {
        await query(
          `INSERT INTO routing_peers (device_id, protocol, peer_key, name, remote_address, remote_as, remote_id, instance,
                                      detail, state, up, disabled, uptime, prefix_count, local_interface, remote_mac, last_up_at, last_change_at, last_seen_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, CASE WHEN $11 THEN NOW() END, NOW(), NOW(), NOW())
           ON CONFLICT (device_id, protocol, peer_key) DO UPDATE SET
             name = EXCLUDED.name, remote_address = EXCLUDED.remote_address, remote_as = EXCLUDED.remote_as,
             remote_id = EXCLUDED.remote_id, instance = EXCLUDED.instance, detail = EXCLUDED.detail,
             state = EXCLUDED.state, disabled = EXCLUDED.disabled, uptime = EXCLUDED.uptime,
             prefix_count = EXCLUDED.prefix_count, local_interface = EXCLUDED.local_interface, remote_mac = EXCLUDED.remote_mac,
             last_change_at = CASE WHEN routing_peers.up <> EXCLUDED.up THEN NOW() ELSE routing_peers.last_change_at END,
             last_up_at = CASE WHEN EXCLUDED.up THEN NOW() ELSE routing_peers.last_up_at END,
             up = EXCLUDED.up, last_seen_at = NOW(), updated_at = NOW()`,
          [this.device.id, p.protocol, fit(p.key, 160), fit(p.name, 128), fit(p.remoteAddress, 64), fit(p.remoteAs, 16),
           fit(p.remoteId, 64), fit(p.instance, 64), fit(p.detail, 160), fit(p.state, 32), p.up, p.disabled,
           fit(p.uptime, 32), p.prefixCount, fit(p.localInterface ?? null, 64), p.remoteMac ?? null]
        );
      }
      const bgpKeys = peers.filter((p) => p.protocol === 'bgp').map((p) => fit(p.key, 160));
      // A BGP connection that's gone was removed on purpose.
      await query(`DELETE FROM routing_peers WHERE device_id = $1 AND protocol = 'bgp' AND NOT (peer_key = ANY($2::text[]))`, [this.device.id, bgpKeys]);
      for (const [protocol, instances] of [['ospf', ospfInstances], ['isis', isisInstances]] as const) {
        const keys = peers.filter((p) => p.protocol === protocol).map((p) => fit(p.key, 160));
        if (instances.length === 0) {
          await query(`DELETE FROM routing_peers WHERE device_id = $1 AND protocol = $2`, [this.device.id, protocol]);
          continue;
        }
        // A neighbour that vanished has gone down: keep it, marked down, for a
        // week, then forget it (a neighbour removed for good).
        await query(
          `UPDATE routing_peers SET up = FALSE, state = 'down', uptime = NULL,
                  last_change_at = CASE WHEN up THEN NOW() ELSE last_change_at END, updated_at = NOW()
            WHERE device_id = $1 AND protocol = $2 AND NOT (peer_key = ANY($3::text[]))`,
          [this.device.id, protocol, keys]);
        await query(
          `DELETE FROM routing_peers WHERE device_id = $1 AND protocol = $2 AND last_seen_at < NOW() - INTERVAL '7 days'`,
          [this.device.id, protocol]);
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store routing peers:`, (err as Error).message);
    }
  }

  /**
   * Tunnels and PPP (#310): IPsec peers and their live state, PPPoE servers and
   * clients, active PPP sessions, EoIP, GRE, IPIP (and their IPv6 kinds, #627) and
   * ZeroTier. Twelve reads in one round trip. A menu the device doesn't have counts as empty; any other failure
   * keeps what was stored, as for routing peers.
   */
  async collectTunnels(): Promise<void> {
    const menus = ['/ip/ipsec/peer/print', '/ip/ipsec/active-peers/print', '/interface/pppoe-server/server/print',
      '/ppp/active/print', '/interface/pppoe-client/print', '/interface/eoip/print', '/interface/gre/print', '/interface/ipip/print',
      '/zerotier/interface/print', '/interface/eoipv6/print', '/interface/gre6/print', '/interface/ipipv6/print'];
    let lists: Record<string, string>[][];
    try {
      const replies = await this.client.executeMany(menus.map((command) => ({ command })));
      if (replies.some((r) => r.error && !isNoSuchCommand(r.error))) return;
      lists = replies.map((r) => r.rows ?? []);
    } catch {
      return;
    }
    const [ipsecPeers, ipsecActive, pppoeServers, pppActive, pppoeClients, eoip4, gre4, ipip4, zerotier, eoip6, gre6, ipip6] = lists;
    if (this.modules.clients) await this.storeVpnClients(pppActive ?? [], ipsecActive ?? []);
    // An IPv6 tunnel is listed as its kind; interface names are unique, so keys don't clash.
    const eoip = [...(eoip4 ?? []), ...(eoip6 ?? [])];
    const gre = [...(gre4 ?? []), ...(gre6 ?? [])];
    const ipip = [...(ipip4 ?? []), ...(ipip6 ?? [])];
    const rows = tunnelsFrom({ ipsecPeers, ipsecActive, pppoeServers, pppActive, pppoeClients, eoip, gre, ipip, zerotier });
    try {
      if (rows.length === 0) {
        await query(`DELETE FROM device_tunnels WHERE device_id = $1`, [this.device.id]);
        return;
      }
      const payload = JSON.stringify(rows.map((r) => ({
        kind: r.kind, key: fit(r.key, 200), name: fit(r.name, 128), local: fit(r.local, 128), remote: fit(r.remote, 128),
        detail: fit(r.detail, 200), status: r.status, state: fit(r.state, 32), uptime: fit(r.uptime, 32),
      })));
      // One statement however many sessions an access concentrator has.
      await query(
        `INSERT INTO device_tunnels (device_id, kind, tunnel_key, name, local_address, remote_address, detail, status, state, uptime,
                                     last_up_at, last_change_at, updated_at)
         SELECT $1, x.kind, x.key, x.name, x.local, x.remote, x.detail, x.status, x.state, x.uptime,
                CASE WHEN x.status = 'up' THEN NOW() END, NOW(), NOW()
           FROM jsonb_to_recordset($2::jsonb) AS x(kind text, key text, name text, local text, remote text, detail text, status text, state text, uptime text)
         ON CONFLICT (device_id, kind, tunnel_key) DO UPDATE SET
           name = EXCLUDED.name, local_address = EXCLUDED.local_address, remote_address = EXCLUDED.remote_address,
           detail = EXCLUDED.detail, state = EXCLUDED.state, uptime = EXCLUDED.uptime,
           last_change_at = CASE WHEN device_tunnels.status <> EXCLUDED.status THEN NOW() ELSE device_tunnels.last_change_at END,
           last_up_at = CASE WHEN EXCLUDED.status = 'up' THEN NOW() ELSE device_tunnels.last_up_at END,
           status = EXCLUDED.status, updated_at = NOW()`,
        [this.device.id, payload]);
      // Gone from the device: removed, or a session that ended.
      await query(
        `DELETE FROM device_tunnels t WHERE t.device_id = $1
           AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS x(kind text, key text) WHERE x.kind = t.kind AND x.key = t.tunnel_key)`,
        [this.device.id, payload]);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store tunnels:`, (err as Error).message);
    }
  }

  /**
   * VPN users as clients (utils/vpnClients, Discussion #486), from the PPP
   * and IPsec reads collectTunnels just made and the WireGuard peers stored
   * just before it. Only reached when those reads succeeded, so a user who
   * isn't listed has really gone.
   */
  private async storeVpnClients(pppActive: Record<string, string>[], ipsecActive: Record<string, string>[]): Promise<void> {
    try {
      // Peers stored by this poll; an older row (a failed read) says nothing about now.
      const wgPeers = await query<WireguardPeerRow>(
        `SELECT peer_id, interface, name, public_key, endpoint, allowed_address, last_handshake_sec, disabled, interface_disabled
           FROM wireguard_peers WHERE device_id = $1 AND updated_at > NOW() - INTERVAL '10 minutes'`, [this.device.id]);
      const users = vpnClientsFrom({ pppActive, ipsecActive, wgPeers });
      const payload = JSON.stringify(users.map((u) => ({
        key: u.key, name: fit(u.user, 255), ip: fit(u.address, 45), iface: fit(u.iface, 50),
        vpn: { service: u.service, user: u.user, remote: u.remote, since: u.since, handshake_at: u.handshakeAt, detail: u.detail },
      })));
      const res = users.length ? await query<{ mac_address: string; inserted: boolean }>(
        `INSERT INTO clients (device_id, mac_address, hostname, ip_address, interface_name, client_type, vpn, vendor,
                              active, last_seen, first_seen, ip_seen_at)
         SELECT $1, x.key, x.name, x.ip, x.iface, 'vpn', x.vpn, '', TRUE, NOW(), NOW(), CASE WHEN x.ip IS NOT NULL THEN NOW() END
           FROM jsonb_to_recordset($2::jsonb) AS x(key text, name text, ip text, iface text, vpn jsonb)
         ON CONFLICT (device_id, mac_address) DO UPDATE SET
           hostname = EXCLUDED.hostname, ip_address = COALESCE(EXCLUDED.ip_address, clients.ip_address),
           ip_seen_at = CASE WHEN EXCLUDED.ip_address IS NOT NULL THEN NOW() ELSE clients.ip_seen_at END,
           interface_name = EXCLUDED.interface_name, client_type = 'vpn', vpn = EXCLUDED.vpn,
           active = TRUE, last_seen = NOW(), first_seen = COALESCE(clients.first_seen, NOW())
         RETURNING mac_address, (xmax = 0) AS inserted`,
        [this.device.id, payload]) : [];
      await query(
        `UPDATE clients SET active = FALSE WHERE device_id = $1 AND active AND client_type = 'vpn' AND NOT (mac_address = ANY($2::text[]))`,
        [this.device.id, users.map((u) => u.key)]);
      await inheritNew(this.device.id, this.device.name, res);
      if (users.length) {
        const writeApi = getWriteApi();
        for (const u of users) {
          writeApi.writePoint(new Point('client_presence').tag('mac_address', u.key).tag('device_id', String(this.device.id))
            .intField('online', 1).timestamp(new Date()));
        }
        await writeApi.flush().catch(() => {});
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store VPN users:`, (err as Error).message);
    }
  }

  /**
   * Reverse proxy rules and the two services on port 443 (#358), in one round
   * trip. A device without the menu (older than 7.22, SMIPS) has nothing stored.
   */
  async collectReverseProxy(): Promise<void> {
    let rules: Record<string, string>[];
    let services: Record<string, string>[];
    try {
      const [r, s] = await this.client.executeMany([
        { command: '/ip/reverse-proxy/print', params: { detail: '' } },
        { command: '/ip/service/print', params: { detail: '' } },
      ]);
      if (r.error && isNoSuchCommand(r.error)) {
        await query(`DELETE FROM reverse_proxy_rules WHERE device_id = $1`, [this.device.id]);
        await query(`DELETE FROM reverse_proxy_service WHERE device_id = $1`, [this.device.id]);
        return;
      }
      if (r.error || s.error) return;
      rules = r.rows ?? [];
      services = s.rows ?? [];
    } catch {
      return;
    }
    const svc = serviceFrom(services);
    const parsed = rulesFrom(rules);
    try {
      await query(
        `INSERT INTO reverse_proxy_service (device_id, port, certificate, disabled, invalid, www_ssl_port, www_ssl_disabled, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
         ON CONFLICT (device_id) DO UPDATE SET port = EXCLUDED.port, certificate = EXCLUDED.certificate, disabled = EXCLUDED.disabled,
           invalid = EXCLUDED.invalid, www_ssl_port = EXCLUDED.www_ssl_port, www_ssl_disabled = EXCLUDED.www_ssl_disabled, updated_at = NOW()`,
        [this.device.id, svc.port, fit(svc.certificate, 128), svc.disabled, svc.invalid, svc.wwwSslPort, svc.wwwSslDisabled]);
      const payload = JSON.stringify(parsed.map((x) => ({
        id: fit(x.id, 16), sni: fit(x.sni, 255), ip: fit(x.ipAddress, 64), port: x.port, cert: fit(x.certificate, 128),
        vrf: fit(x.vrf, 64), comment: x.comment, disabled: x.disabled, dynamic: x.dynamic,
      })));
      await query(
        `INSERT INTO reverse_proxy_rules (device_id, rule_id, sni, ip_address, port, certificate, vrf, comment, disabled, dynamic, updated_at)
         SELECT $1, x.id, x.sni, x.ip, x.port, x.cert, x.vrf, x.comment, x.disabled, x.dynamic, NOW()
           FROM jsonb_to_recordset($2::jsonb) AS x(id text, sni text, ip text, port int, cert text, vrf text, comment text, disabled boolean, dynamic boolean)
         ON CONFLICT (device_id, rule_id) DO UPDATE SET sni = EXCLUDED.sni, ip_address = EXCLUDED.ip_address, port = EXCLUDED.port,
           certificate = EXCLUDED.certificate, vrf = EXCLUDED.vrf, comment = EXCLUDED.comment, disabled = EXCLUDED.disabled,
           dynamic = EXCLUDED.dynamic, updated_at = NOW()`,
        [this.device.id, payload]);
      await query(
        `DELETE FROM reverse_proxy_rules t WHERE t.device_id = $1
           AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS x(id text) WHERE x.id = t.rule_id)`,
        [this.device.id, payload]);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store reverse proxy rules:`, (err as Error).message);
    }
  }

  /**
   * Addresses brute-force protection (#405) has banned: the mtm-banned lists,
   * IPv4 and IPv6, stored for the Security page. A device without the list
   * clears what it had.
   */
  async collectBans(): Promise<void> {
    try {
      const proplist = { '.proplist': 'address,timeout,disabled,comment' };
      const rows = [
        ...await this.client.execute('/ip/firewall/address-list/print', proplist, ['?list=mtm-banned']),
        // A device without IPv6 has no such menu.
        ...await this.client.execute('/ipv6/firewall/address-list/print', proplist, ['?list=mtm-banned']).catch(() => [] as Record<string, string>[]),
      ];
      const live = rows.filter((r) => r.address && r.disabled !== 'true')
        .map((r) => ({ address: r.address.slice(0, 64), left: (r.timeout || '').slice(0, 32) || null,
          reason: r.comment ? r.comment.slice(0, 200) : null }));
      const payload = JSON.stringify(live);
      if (live.length) {
        await query(
          `INSERT INTO firewall_bans (device_id, address, time_left, reason, updated_at)
           SELECT $1, x.address, x.left, x.reason, NOW() FROM jsonb_to_recordset($2::jsonb) AS x(address text, "left" text, reason text)
           ON CONFLICT (device_id, address) DO UPDATE SET time_left = EXCLUDED.time_left,
             reason = COALESCE(EXCLUDED.reason, firewall_bans.reason), updated_at = NOW()`,
          [this.device.id, payload]);
      }
      await query(
        `DELETE FROM firewall_bans b WHERE b.device_id = $1
           AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS x(address text) WHERE x.address = b.address)`,
        [this.device.id, payload]);
    } catch {
      /* no firewall menu, or no permission: nothing to show */
    }
  }

  /** The reverse-proxy page's live read: rules, services, certificates and VRFs. */
  async getReverseProxy(): Promise<{ rules: Record<string, string>[]; services: Record<string, string>[]; certs: Record<string, string>[]; vrfs: string[] }> {
    const [r, s, c, v] = await this.client.executeMany([
      { command: '/ip/reverse-proxy/print', params: { detail: '' } },
      { command: '/ip/service/print', params: { detail: '' } },
      { command: '/certificate/print', params: { '.proplist': '.id,name,common-name,subject-alt-name,issuer,invalid-after,private-key,expired,trusted,ca,fingerprint,acme-managed,acme-status,directory-url,domain-names,issued' } },
      { command: '/ip/vrf/print', params: { '.proplist': 'name' } },
    ]);
    if (r.error) throw r.error;
    if (s.error) throw s.error;
    return {
      rules: r.rows ?? [], services: s.rows ?? [], certs: c.rows ?? [],
      vrfs: (v.rows ?? []).map((x) => x.name).filter(Boolean),
    };
  }

  async addReverseProxyRule(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/reverse-proxy/add', params);
  }

  async setReverseProxyRule(id: string, params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/reverse-proxy/set', { numbers: id, ...params });
  }

  async removeReverseProxyRule(id: string): Promise<void> {
    await this.client.execute('/ip/reverse-proxy/remove', { numbers: id });
  }

  /** Have RouterOS request a Let's Encrypt (ACME) certificate; it renews it itself (#358). */
  async addAcmeCertificate(name: string, domain: string, directoryUrl: string): Promise<void> {
    await this.client.execute('/certificate/add-acme', { name, 'domain-names': domain, 'directory-url': directoryUrl });
  }

  async renewAcmeCertificate(id: string): Promise<void> {
    await this.client.execute('/certificate/acme-renew', { numbers: id });
  }

  async removeCertificateById(id: string): Promise<void> {
    await this.client.execute('/certificate/remove', { numbers: id });
  }

  async setServicePort(id: string, port: number): Promise<void> {
    await this.client.execute('/ip/service/set', { numbers: id, port: String(port) });
  }

  // ─── Log poll (every 60s) ─────────────────────────────────────────────────

  /** Collect new log lines; returns the ones actually stored, for log alerts. */
  async collectLogs(): Promise<NewLogEvent[]> {
    return this.collectEvents();
  }

  // ─── Full initial collection ───────────────────────────────────────────────

  /**
   * A Sync of just what one tab shows, so its Refresh brings fresh data from
   * the device in a second or two instead of re-reading what the last poll
   * stored. 'vlans': interfaces, addresses and the bridge VLAN table (the
   * VLANs and Ports tabs); 'wireless': radios, security profiles and CAPsMAN.
   */
  async collectScope(scope: 'vlans' | 'wireless'): Promise<void> {
    if (scope === 'vlans') {
      await this.collectInterfaces();
      await this.collectIpAddressesCache();
      await this.collectVlans();
    } else if (this.shouldCollectWireless(true)) {
      await this.collectWirelessInterfaces();
      await this.collectSecurityProfiles();
      await this.collectCapsman();
    }
    this.assertStillConnected();
  }

  async collectAll(): Promise<void> {
    await this.collectSystemInfo();
    await this.collectInterfaces();
    await this.collectIpAddressesCache();
    await this.collectVlans();
    await this.collectInterfaceTraffic();
    await this.collectResourceUsage();
    await this.collectGraphMetrics();
    // A manual Sync honours the toggles as well. Collecting something that is
    // switched off would populate data nothing refreshes afterwards, which is
    // worse than not having it.
    if (this.modules.clients) await this.updateClients();
    if (this.modules.logs) await this.collectEvents();
    if (this.modules.neighbors) await this.collectNeighbors();
    // Topology and spanning tree belong in a full resync: someone pressing Sync
    // after rewiring expects the map to catch up, and previously STP only
    // refreshed on the five-minute slow poll (#131).
    await this.collectStp();
    await this.collectLte();
    // WireGuard and routing peers too, so Sync shows a tunnel or BGP session
    // that just came up or dropped (#279) rather than waiting for the slow poll.
    await this.collectWireGuardPeers();
    await this.collectRoutingPeers();
    await this.collectTunnels();
    await this.collectReverseProxy();
    await this.collectConnTrackSplit();
    await this.collectBans();
    // Wireless data belongs in a full resync too — without this, a manual sync
    // never refreshed radios/SSIDs (or pruned ones deleted on the device), so
    // the UI could only catch up on the 5-minute slow poll. A device without a
    // wireless role is checked again, so CAPsMAN switched on since is found.
    if (this.shouldCollectWireless(true)) {
      await this.collectWirelessInterfaces();
      await this.collectSecurityProfiles();
      await this.collectCapsman();
    }
    // User Manager too, whenever it was last checked: Sync is how someone who
    // just switched it on gets it found, and its page into the sidebar.
    await this.checkUserManager(true);
    if (this.modules.dnsCache) await this.checkDnsResolver();
    await this.saveFullConfig();
    this.assertStillConnected();
    await this.updateDeviceStatus('online');
  }

  // ─── System Info ──────────────────────────────────────────────────────────

  async collectSystemInfo(): Promise<void> {
    try {
      const identity = await this.client.execute('/system/identity/print');
      const resource = await this.client.execute('/system/resource/print');
      const routerboard = await this.client.execute('/system/routerboard/print').catch(() => [] as Record<string, string>[]);
      // Needed to place log timestamps correctly — they are device-local (#117).
      const clock = await this.client.execute('/system/clock/print').catch(() => [] as Record<string, string>[]);
      // Architecture and installed packages: the firmware mirror fetches only
      // what the fleet runs (#193). RouterOS 7 lists packages it could install
      // as available=true; those aren't installed. A failed read keeps what was
      // stored rather than emptying it.
      const packages = await this.client.execute('/system/package/print').catch(() => null);
      const installedPackages = packages
        ? [...new Set(packages.filter((p) => p['available'] !== 'true' && p['name']).map((p) => p['name'].slice(0, 40)))].sort()
        : null;
      // Of those, the ones switched off: still on flash, not running (#310).
      const disabledPackages = packages
        ? [...new Set(packages.filter((p) => p['available'] !== 'true' && p['disabled'] === 'true' && p['name']).map((p) => p['name'].slice(0, 40)))].sort()
        : null;

      const info = resource[0] || {};
      const rb = routerboard[0] || {};
      // Only adopt the router's own /system/identity as the display name when
      // nothing has been deliberately set — i.e. name_locked is false. Without
      // this gate, the very first poll after "+ Add Device" (or a rename in
      // Edit Device) silently reverted whatever the operator just typed,
      // often to RouterOS's un-customized factory identity, "MikroTik".
      // name_locked itself is decided at creation (deviceCreation.ts) and on
      // every Edit Device rename (routes/devices.ts), and "Use the router's
      // identity" in Edit Device clears it to opt back into following it.
      const identityName = (!this.device.name_locked && identity[0]?.['name']) || this.device.name;

      const rosVersion = (info['version'] || '').split(' ')[0];
      const model = rb['model'] || info['board-name'] || null;
      const serial = rb['serial-number'] || null;
      const firmware = rb['current-firmware'] || rb['factory-firmware'] || null;
      // RouterBOOT no longer pending: the installed firmware is at least the one
      // RouterOS offers. Cleared here on every poll, as RouterOS updates are
      // below; only the firmware check sets it, so its alert still fires once (#372).
      const rbCurrent = (rb['current-firmware'] || '').trim();
      const rbUpgrade = (rb['upgrade-firmware'] || '').trim();
      const routerbootCurrent = rbCurrent && rbUpgrade ? compareRosVersions(rbUpgrade, rbCurrent) <= 0 : false;

      // What was stored comes back with the write, so a change of version is
      // seen once, by whichever poll stores it (#755).
      const [was] = await query<{ was_version: string | null; was_serial: string | null }>(
        `UPDATE devices SET
          name = COALESCE($1, name),
          model = COALESCE($2, model),
          -- Not a serial another record holds (the unique index would fail the
          -- whole update); the duplicate is the add dialog's to resolve (C3).
          serial_number = COALESCE(
            (SELECT $3::text WHERE NOT EXISTS (SELECT 1 FROM devices o WHERE o.serial_number = $3::text AND o.id <> $6)),
            serial_number),
          firmware_version = COALESCE($4, firmware_version),
          ros_version = COALESCE($5, ros_version),
          time_zone_name = COALESCE($7, time_zone_name),
          gmt_offset = COALESCE($8, gmt_offset),
          architecture = COALESCE($9, architecture),
          installed_packages = COALESCE($10::text[], installed_packages),
          disabled_packages = CASE WHEN $10::text[] IS NULL THEN disabled_packages ELSE $14::text[] END,
          -- The router's own name, kept even while the manager's name is
          -- locked, so the two can be compared (#253).
          ros_identity = COALESCE($11, ros_identity),
          -- An update that has landed is no longer pending. The dedicated
          -- firmware check only runs once a day, so without this a device stays
          -- flagged "update available" for up to 24 hours after it has already
          -- been upgraded — including when someone upgrades it outside the
          -- platform entirely. The version read here is the authority.
          firmware_update_available = CASE
            WHEN NULLIF($5,'') IS NOT NULL AND latest_ros_version IS NOT NULL
                 AND NULLIF($5,'') = latest_ros_version THEN FALSE
            ELSE firmware_update_available
          END,
          routerboard_upgrade_available = CASE WHEN $12::boolean THEN FALSE ELSE routerboard_upgrade_available END,
          upgrade_firmware_version = CASE WHEN $12::boolean THEN NULLIF($13, '') ELSE upgrade_firmware_version END,
          updated_at = NOW()
        FROM (SELECT id AS was_id, ros_version AS was_version, serial_number AS was_serial FROM devices WHERE id = $6 FOR UPDATE) was
        WHERE id = was.was_id
        RETURNING was.was_version, was.was_serial`,
        // Cut to the columns (P2-20): an identity over 100 characters failed
        // this whole update, and the time zone was then never stored.
        [fit(identityName, 100), fit(model, 100), fit(serial, 50), fit(firmware, 50), fit(rosVersion, 20), this.device.id,
         fit(clock[0]?.['time-zone-name'] || null, 64), fit(clock[0]?.['gmt-offset'] || null, 16),
         fit(info['architecture-name'] || null, 32), installedPackages && installedPackages.length ? installedPackages : null,
         fit(identity[0]?.['name'] || null, 255), routerbootCurrent, fit(rbUpgrade, 50), disabledPackages ?? []]
      );
      if (was) await noteRosVersion(this.device.id, { version: was.was_version, serial: was.was_serial }, { version: rosVersion, serial });
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect system info:`, err);
    }
  }

  // ─── Interface Stats → InfluxDB ───────────────────────────────────────────

  async collectInterfaceTraffic(): Promise<void> {
    try {
      const stats = await this.client.execute('/interface/print', { stats: '' });
      const writeApi = getWriteApi();

      for (const iface of stats) {
        const name = iface['name'];
        if (!name) continue;

        const point = new Point('interface_traffic')
          .tag('device_id', String(this.device.id))
          .tag('device_name', this.device.name)
          .tag('interface', name)
          .intField('rx_bytes', parseInt(iface['rx-byte'] || '0', 10))
          .intField('tx_bytes', parseInt(iface['tx-byte'] || '0', 10))
          .intField('rx_packets', parseInt(iface['rx-packet'] || '0', 10))
          .intField('tx_packets', parseInt(iface['tx-packet'] || '0', 10))
          .intField('rx_errors', parseInt(iface['rx-error'] || '0', 10))
          .intField('tx_errors', parseInt(iface['tx-error'] || '0', 10))
          // Drops (#402): the port or its queue discarding frames, apart from errors.
          .intField('rx_drops', parseInt(iface['rx-drop'] || '0', 10))
          .intField('tx_drops', parseInt(iface['tx-drop'] || '0', 10))
          .intField('tx_queue_drops', parseInt(iface['tx-queue-drop'] || '0', 10))
          .booleanField('running', iface['running'] === 'true')
          .timestamp(new Date());

        writeApi.writePoint(point);
      }

      await writeApi.flush().catch((e) => console.error('InfluxDB flush error:', e));
      await this.collectInterfaceErrors(stats);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect interface traffic:`, err);
    }
  }

  /** When this device's error counters were last read, for the interval. */
  private static lastErrorPoll = new Map<number, number>();

  /**
   * Frame errors and link drops per Ethernet port (#249), from the same poll.
   * One extra read; a device that can't answer it (no Ethernet ports, an old
   * release) just has nothing recorded.
   */
  private async collectInterfaceErrors(ifaceStats: Record<string, string>[]): Promise<void> {
    try {
      const ethernet = await this.client.execute('/interface/ethernet/print', { stats: '' });
      const linkDowns = new Map(ifaceStats.map((i) => [i['name'], i['link-downs']] as [string, string | undefined]));
      const now = Date.now();
      const last = DeviceCollector.lastErrorPoll.get(this.device.id);
      DeviceCollector.lastErrorPoll.set(this.device.id, now);
      const intervalSec = last ? Math.max(1, Math.round((now - last) / 1000)) : 0;
      await recordInterfaceCounters(this.device.id, ethernet, linkDowns, intervalSec);
    } catch (err) {
      console.warn(`[${this.device.name}] Interface error counters not read:`, (err as Error).message);
    }
  }

  // ─── Device graphs → InfluxDB (#402) ───────────────────────────────────────

  /** Each device's last drop-counter sample, for packets/s between polls. */
  private static lastDrops = new Map<number, DropSample>();

  /**
   * Per-core CPU, connection tracking (where it runs) and packets/s dropped by
   * drop/reject rules per chain, from reads the fast poll batches. A device
   * without conntrack or drop rules writes nothing for them.
   */
  async collectGraphMetrics(): Promise<void> {
    try {
      const none = () => [] as Record<string, string>[];
      const [cores, tracking, filter, raw, mangle] = await Promise.all([
        this.client.execute('/system/resource/cpu/print').catch(none),
        this.client.execute('/ip/firewall/connection/tracking/print').catch(none),
        this.client.execute('/ip/firewall/filter/print', { stats: '' }).catch(none),
        this.client.execute('/ip/firewall/raw/print', { stats: '' }).catch(none),
        this.client.execute('/ip/firewall/mangle/print', { stats: '' }).catch(none),
      ]);
      const w = getWriteApi();
      const now = new Date();
      const id = String(this.device.id);
      const loads = coreLoads(cores);
      if (loads) {
        const p = new Point('cpu_cores').tag('device_id', id).timestamp(now);
        for (const [k, v] of Object.entries(loads)) p.intField(k, v);
        w.writePoint(p);
      }
      const rules = dropRules(filter, raw);
      // A mangle rule: raw runs before connection tracking, so it can't match connection-state=new.
      const marker = mangle.find((r) => (r.comment ?? '').trim() === NEW_CONN_COMMENT && r.disabled !== 'true');
      const newConn = marker ? parseInt(marker.packets || '0', 10) || 0 : null;
      const prev = DeviceCollector.lastDrops.get(this.device.id);
      const d = dropRates(prev, rules, newConn, now.getTime());
      DeviceCollector.lastDrops.set(this.device.id, d.sample);
      const t = tracking[0] ?? {};
      if (conntrackActive(t)) {
        const f = conntrackFields(t);
        const p = new Point('conntrack').tag('device_id', id)
          .intField('total', f.total).intField('max', f.max).intField('ipv4', f.ipv4).intField('ipv6', f.ipv6).timestamp(now);
        if (d.newConnPerSec !== null) p.floatField('new_ps', d.newConnPerSec);
        w.writePoint(p);
      }
      if (d.perChain && rules.length) {
        const p = new Point('firewall_drops').tag('device_id', id).timestamp(now);
        for (const [chain, pps] of Object.entries(d.perChain)) p.floatField(chainField(chain), pps);
        w.writePoint(p);
        for (const r of d.perRule) {
          w.writePoint(new Point('firewall_rule_drops').tag('device_id', id).tag('rule', r.rule.key).tag('label', r.rule.label)
            .tag('chain', r.rule.chain).intField('packets', r.packets).timestamp(now));
        }
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect graph metrics:`, (err as Error).message);
    }
  }

  /**
   * Connections by protocol and NAT direction (#402), on the slow poll: the
   * count-only reads walk the table on the router, so they're skipped on a
   * table bigger than CONNTRACK_SPLIT_LIMIT.
   */
  async collectConnTrackSplit(): Promise<void> {
    try {
      const t = (await this.client.execute('/ip/firewall/connection/tracking/print').catch(() => []))[0] ?? {};
      if (!conntrackActive(t)) return;
      const total = conntrackFields(t).ipv4;
      if (total > CONNTRACK_SPLIT_LIMIT) return;
      const count = (q: string[]) => this.client.countOnly('/ip/firewall/connection/print', q);
      const tcp = await count(['?protocol=tcp']);
      const udp = await count(['?protocol=udp']);
      const srcnat = await count(['?srcnat=true']);
      const dstnat = await count(['?dstnat=true']);
      const w = getWriteApi();
      w.writePoint(new Point('conntrack_split').tag('device_id', String(this.device.id))
        .intField('tcp', tcp).intField('udp', udp).intField('other', Math.max(0, total - tcp - udp))
        .intField('srcnat', srcnat).intField('dstnat', dstnat).timestamp(new Date()));
      await w.flush().catch(() => {});
    } catch (err) {
      console.error(`[${this.device.name}] Failed to split connections:`, (err as Error).message);
    }
  }

  // ─── Resource Usage → InfluxDB ────────────────────────────────────────────

  async collectResourceUsage(): Promise<void> {
    try {
      const res = await this.client.execute('/system/resource/print');
      const r = res[0];
      if (!r) return;

      const writeApi = getWriteApi();
      const point = new Point('device_resources')
        .tag('device_id', String(this.device.id))
        .tag('device_name', this.device.name)
        .floatField('cpu_load', parseFloat(r['cpu-load'] || '0'))
        .intField('memory_total', parseInt(r['total-memory'] || '0', 10))
        .intField(
          'memory_used',
          parseInt(r['total-memory'] || '0', 10) - parseInt(r['free-memory'] || '0', 10)
        )
        .intField('hdd_total', parseInt(r['total-hdd-space'] || '0', 10))
        .intField(
          'hdd_used',
          parseInt(r['total-hdd-space'] || '0', 10) -
            parseInt(r['free-hdd-space'] || '0', 10)
        )
        .intField('uptime_seconds', this.parseUptime(r['uptime'] || '0s'))
        .timestamp(new Date());

      writeApi.writePoint(point);
      if (r['uptime']) await this.noteBootTime(this.parseUptime(r['uptime']));
      await writeApi.flush().catch((e) => console.error('InfluxDB flush error:', e));
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect resources:`, err);
    }
  }

  /**
   * When the device booted, from its uptime, and whether it has rebooted
   * since we last looked (#326). The boot time moving later by more than a
   * couple of minutes means a reboot, however quick, and however long since
   * the last poll (the manager being down included). It's stored only when it
   * moves, so a large fleet doesn't pay a write per poll.
   */
  private async noteBootTime(uptimeSec: number): Promise<void> {
    if (!Number.isFinite(uptimeSec) || uptimeSec <= 0) return;
    const bootAt = new Date(Date.now() - uptimeSec * 1000);
    const known = (this.device as unknown as { boot_at?: string | Date | null }).boot_at;
    const change = bootChange(known ? new Date(known).getTime() : null, bootAt.getTime());
    if (change === 'same') return;
    try {
      if (change === 'reboot') {
        await query(`INSERT INTO device_reboots (device_id, boot_at) VALUES ($1, $2)`, [this.device.id, bootAt.toISOString()]);
      }
      await query(`UPDATE devices SET boot_at = $2 WHERE id = $1`, [this.device.id, bootAt.toISOString()]);
      (this.device as unknown as { boot_at?: string }).boot_at = bootAt.toISOString();
    } catch { /* bookkeeping only */ }
  }

  private parseUptime(uptime: string): number {
    let seconds = 0;
    const weeks = uptime.match(/(\d+)w/);
    const days = uptime.match(/(\d+)d/);
    const hours = uptime.match(/(\d+)h/);
    const mins = uptime.match(/(\d+)m/);
    const secs = uptime.match(/(\d+)s/);
    if (weeks) seconds += parseInt(weeks[1]) * 604800;
    if (days) seconds += parseInt(days[1]) * 86400;
    if (hours) seconds += parseInt(hours[1]) * 3600;
    if (mins) seconds += parseInt(mins[1]) * 60;
    if (secs) seconds += parseInt(secs[1]);
    return seconds;
  }

  // ─── Interfaces → Postgres ────────────────────────────────────────────────

  /**
   * `/interface/ethernet/monitor` for every ethernet port, in one call.
   *
   * Returns an empty map on any failure. This is enrichment: a device that will
   * not answer should still have its interfaces stored, just without a rate.
   */
  private async collectEthernetMonitor(names: string[]): Promise<Map<string, Record<string, string>>> {
    const out = new Map<string, Record<string, string>>();
    if (names.length === 0) return out;
    try {
      const rows = await this.client.execute(
        '/interface/ethernet/monitor',
        { numbers: names.join(','), once: '' },
        [],
        { timeoutMs: 30000 }
      );
      for (const r of rows) {
        if (r['name']) out.set(r['name'], r);
      }
    } catch {
      // Older RouterOS, a device mid-reboot, or a board with no ethernet at all.
    }
    return out;
  }

  async collectInterfaces(): Promise<void> {
    try {
      const [ifaces, bridges, bonds] = await Promise.all([
        this.client.execute('/interface/print', { detail: '' }),
        this.client.execute('/interface/bridge/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
        this.client.execute('/interface/bonding/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      ]);

      const bridgeNames = new Set(bridges.map((b) => b['name']).filter(Boolean));
      const bondNames   = new Set(bonds.map((b) => b['name']).filter(Boolean));

      // Negotiated rate and SFP module facts. Neither /interface/print nor
      // /interface/ethernet/print carries them — the `speed` column had been
      // null for every interface since it was added, because the field it read
      // does not exist (#146). `monitor` has them, and takes every interface in
      // one call rather than one call per port: 17 ports in 386ms on a CRS510.
      const monitorByName = await this.collectEthernetMonitor(
        allEthernetNames(ifaces, bridgeNames, bondNames)
      );
      // The same reading carries the optics' light levels and temperature.
      await recordOptics(this.device.id, monitorByName)
        .catch((e) => console.warn(`[${this.device.name}] Optic readings not stored:`, (e as Error).message));

      // Map bridge name → full bridge data (includes vlan-filtering, etc.)
      const bridgeDataMap = new Map<string, Record<string, string>>();
      for (const b of bridges) {
        if (b['name']) bridgeDataMap.set(b['name'], b);
      }

      const bridgesNotInIfaces = bridges.filter((b) => b['name'] && !ifaces.some((i) => i['name'] === b['name']));
      const bondsNotInIfaces   = bonds.filter((b) => b['name'] && !ifaces.some((i) => i['name'] === b['name']));
      const allIfaces = [...ifaces, ...bridgesNotInIfaces, ...bondsNotInIfaces];

      for (const iface of allIfaces) {
        const name = iface['name'];
        if (!name) continue;
        const mon = monitorByName.get(name);
        const rosType = iface['type'] || 'ether';
        const resolvedType = bridgeNames.has(name) ? 'bridge' : bondNames.has(name) ? 'bond' : rosType;

        // For bridge interfaces, merge bridge-specific properties (vlan-filtering, etc.)
        // /interface/print lacks bridge-only fields; /interface/bridge/print has them.
        // Bonds carry their member list too, so spanning-tree analysis can see
        // that a bonded root port is reached through its members (J6).
        const bondRow = resolvedType === 'bond' ? bonds.find((b) => b['name'] === name) : undefined;
        const enrichedIface = resolvedType === 'bridge' && bridgeDataMap.has(name)
          ? { ...iface, ...bridgeDataMap.get(name)! }
          : bondRow ? { ...iface, slaves: bondRow['slaves'] ?? '', mode: bondRow['mode'] ?? '' } : iface;

        // RouterOS bridges may report mtu as 'auto' or '...' (inherited); use actual-mtu as fallback
        const rawMtu = parseInt(enrichedIface['actual-mtu'] || enrichedIface['mtu'] || '0', 10);
        const mtu = !isNaN(rawMtu) && rawMtu > 0 ? rawMtu : null;

        try {
          // Only bridges have vlan-filtering; null everywhere else keeps the column
          // meaningful for queries rather than defaulting to a misleading false.
          const vlanFiltering = resolvedType === 'bridge'
            ? enrichedIface['vlan-filtering'] === 'true'
            : null;

          await query(
            `INSERT INTO interfaces (device_id, name, type, mac_address, mtu, running, disabled, comment, speed, vlan_filtering, config_json, default_name,
              link_rate, sfp_present, sfp_type, sfp_connector, sfp_vendor, full_duplex, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW())
             ON CONFLICT (device_id, name) DO UPDATE SET
               type=$3, mac_address=$4, mtu=$5, running=$6, disabled=$7, comment=$8, speed=$9,
               vlan_filtering=$10, config_json=$11, default_name=$12,
               link_rate=$13, sfp_present=$14, sfp_type=$15, sfp_connector=$16, sfp_vendor=$17,
               full_duplex=$18, updated_at=NOW()`,
            [
              this.device.id,
              name,
              resolvedType,
              enrichedIface['mac-address'] || null,
              mtu,
              enrichedIface['running'] === 'true',
              enrichedIface['disabled'] === 'true',
              enrichedIface['comment'] || null,
              enrichedIface['speed'] || null,
              vlanFiltering,
              JSON.stringify(enrichedIface),
              // Present on /interface/print detail for physical ports; absent
              // for bridges, bonds and VLANs, which never had a factory name.
              enrichedIface['default-name'] || null,
              mon?.['rate'] || null,
              // Tri-state on purpose: absent means not an SFP cage at all.
              mon && 'sfp-module-present' in mon ? mon['sfp-module-present'] === 'true' : null,
              mon?.['sfp-type'] || null,
              sfpConnector(mon),
              mon?.['sfp-vendor-part-number'] || null,
              // Duplex for the link speed alert (D85); null where monitor doesn't say.
              mon && 'full-duplex' in mon ? mon['full-duplex'] === 'true' : null,
            ]
          );
          if (mon?.['rate'] && enrichedIface['running'] === 'true') await recordLinkRate(this.device.id, name, mon['rate']);
        } catch (insertErr) {
          console.error(`[${this.device.name}] Failed to insert interface ${name}:`, insertErr);
        }
      }

      // Drop rows for interfaces removed on the device (deleted VLAN/bridge/bond).
      // Safe: /interface/print above throws on failure, so reaching this point
      // means we have an authoritative list rather than a failed fetch.
      const presentNames = allIfaces.map((i) => i['name']).filter(Boolean);
      await query(
        `DELETE FROM interfaces WHERE device_id = $1 AND NOT (name = ANY($2::text[]))`,
        [this.device.id, presentNames]
      );
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect interfaces:`, err);
    }
  }

  /** Store /ip/address rows (sanitized) for topology matching of neighbor IPs. */
  async collectIpAddressesCache(): Promise<void> {
    try {
      const rows = await this.client
        .execute('/ip/address/print', { detail: '' })
        .catch(() => null);
      // A failed read keeps the cache it had; an empty one wiped it (P2-21).
      if (rows === null) return;
      const minimalist = rows
        .filter((r) => r['disabled'] !== 'true' && r['invalid'] !== 'true')
        .map((r) => ({
          address: (r['address'] || '').trim(),
          interface: (r['interface'] || '').trim(),
          dynamic: r['dynamic'] === 'true',
          // A /32's peer on a point-to-point tunnel, for matching its far end (#627).
          ...((r['address'] || '').trim().endsWith('/32') && r['network'] ? { network: r['network'].trim() } : {}),
        }))
        .filter((x) => x.address.length > 0);
      await query(
        `UPDATE devices SET ip_addresses_jsonb = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(minimalist), this.device.id]
      );
    } catch (err) {
      console.error(`[${this.device.name}] Failed to cache IP addresses:`, err);
    }
    await this.collectIpv6ForIpam().catch((err) => console.error(`[${this.device.name}] Failed to read IPv6 for IPAM:`, err));
  }

  /**
   * IPv6 for IPAM: the device's own IPv6 addresses, and the IPv6 neighbours
   * it sees (clients, address and MAC). Link-local ones are left out. A device
   * without the IPv6 package, or with IPv6 off, has neither.
   */
  async collectIpv6ForIpam(): Promise<void> {
    const [addrs, neigh] = await Promise.all([
      this.client.execute('/ipv6/address/print', { detail: '' }).catch(() => null),
      this.client.execute('/ipv6/neighbor/print', { detail: '' }).catch(() => null),
    ]);
    if (addrs !== null) {
      const kept = addrs
        .filter((r) => r['disabled'] !== 'true' && r['invalid'] !== 'true' && r['link-local'] !== 'true')
        .map((r) => ({ address: (r['address'] || '').trim(), interface: (r['interface'] || '').trim(), dynamic: r['dynamic'] === 'true' }))
        .filter((x) => x.address && !/^fe80:/i.test(x.address));
      await query(`UPDATE devices SET ipv6_addresses_jsonb = $1::jsonb WHERE id = $2`, [JSON.stringify(kept), this.device.id]);
    }
    if (neigh !== null) {
      const rows = neigh
        .filter((r) => r['mac-address'] && r['address'] && !/^fe80:/i.test(r['address']) && r['status'] !== 'failed' && r['status'] !== 'noarp')
        .map((r) => ({ ip: r['address'].split('%')[0], mac: r['mac-address'], iface: r['interface'] ?? null }));
      await storeNeighbors6({ deviceId: this.device.id }, (this.device as { site_id?: number | null }).site_id ?? null, rows);
    }
  }

  // ─── VLANs → Postgres ────────────────────────────────────────────────────

  async collectVlans(): Promise<void> {
    try {
      // Bridge VLAN table (CRS switches / bridge-based switching).
      //
      // Both fetches are tracked for success separately: a stale cache beats a
      // wrongly-empty one, so pruning only happens when we know the device
      // actually reported an authoritative list.
      let bridgeVlans: Record<string, string>[] = [];
      let bridgeVlansOk = true;
      try {
        bridgeVlans = await this.client.execute('/interface/bridge/vlan/print', { detail: '' });
      } catch {
        bridgeVlansOk = false;
      }

      const agg = aggregateBridgeVlans(bridgeVlans);

      for (const v of agg) {
        await query(
          `INSERT INTO vlans (device_id, vlan_id, name, bridge, vlan_ids, tagged_ports, untagged_ports, config_json, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
           ON CONFLICT (device_id, bridge, vlan_id) DO UPDATE SET
             name=$3, vlan_ids=$5, tagged_ports=$6, untagged_ports=$7, config_json=$8, updated_at=NOW()`,
          [
            this.device.id,
            v.vlanId,
            v.name || `VLAN ${v.vlanId}`,
            v.bridge,
            v.spec,
            v.tagged,
            v.untagged,
            JSON.stringify(v.rows.length === 1 ? v.rows[0] : v.rows),
          ]
        );
      }
      const seenVlans = agg.map((v) => ({ bridge: v.bridge, vlanId: v.vlanId }));

      if (bridgeVlansOk) {
        // Drop VLANs deleted on the device. Comparing composite keys needs two
        // parallel arrays because Postgres has no tuple-array membership test.
        await query(
          `DELETE FROM vlans
           WHERE device_id = $1
             AND NOT (bridge || ':' || vlan_id::text = ANY($2::text[]))`,
          [this.device.id, seenVlans.map((v) => `${v.bridge}:${v.vlanId}`)]
        );
      }

      // Per-port membership, derived from the same VLAN table so the port editor
      // can tell a trunk from an access port.
      let bridgePorts: Record<string, string>[] = [];
      let bridgePortsOk = true;
      try {
        bridgePorts = await this.client.execute('/interface/bridge/port/print', { detail: '' });
      } catch {
        bridgePortsOk = false;
      }

      const membership = portVlanMembership(bridgeVlans);

      // The VLAN 802.1X put each authenticated port in (#656): from RADIUS, or
      // a guest, reject or server-fail VLAN. Only the session says so; the
      // bridge port keeps printing its own PVID. No menu (SMIPS) reads as none.
      const dot1xActive = await this.client.execute('/interface/dot1x/server/active/print', { detail: '' })
        .catch(() => [] as Record<string, string>[]);
      const dot1xVlans = dot1xPortVlans(dot1xActive);

      const seenPorts: string[] = [];
      for (const port of bridgePorts) {
        const pvid = parseInt(port['pvid'] || '1', 10);
        const bridge = port['bridge'] || '';
        const portName = port['interface'] || '';
        if (!portName || !bridge) continue;
        seenPorts.push(`${bridge}:${portName}`);

        const m = membership.get(portName) ?? { tagged: [], untagged: [] };
        const taggedIds = m.tagged.map(String);
        const untaggedIds = m.untagged.map(String);
        const allIds = [...new Set([...m.tagged, ...m.untagged])].sort((a, b) => a - b).map(String);
        const d1x = dot1xVlans.get(portName);

        await query(
          `INSERT INTO bridge_vlan_entries
             (device_id, bridge, port, pvid, tagged, vlan_ids, tagged_vlan_ids, untagged_vlan_ids, config_json,
              dot1x_vlan_id, dot1x_vlan_source, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
           ON CONFLICT (device_id, bridge, port) DO UPDATE SET
             pvid=$4, tagged=$5, vlan_ids=$6, tagged_vlan_ids=$7, untagged_vlan_ids=$8,
             config_json=$9, dot1x_vlan_id=$10, dot1x_vlan_source=$11, updated_at=NOW()`,
          [
            this.device.id,
            bridge,
            portName,
            pvid,
            taggedIds.length > 0,
            allIds,
            taggedIds,
            untaggedIds,
            JSON.stringify(port),
            d1x?.vlan ?? null,
            d1x?.source ?? null,
          ]
        );
      }

      if (bridgePortsOk) {
        await query(
          `DELETE FROM bridge_vlan_entries
           WHERE device_id = $1
             AND NOT (bridge || ':' || port = ANY($2::text[]))`,
          [this.device.id, seenPorts]
        );
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect VLANs:`, err);
    }
  }

  private parseList(val: string | undefined): string[] {
    if (!val) return [];
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // ─── Clients ──────────────────────────────────────────────────────────────

  async updateClients(): Promise<void> {
    try {
      // Detect which wireless package is in use before the parallel fetch so we
      // query the correct registration table path (new wifi pkg vs legacy wireless pkg).
      const wifiPkg = await this.detectWifiPackage().catch(() => 'none' as const);
      const regTableCmd = wifiPkg === 'wifi'
        ? '/interface/wifi/registration-table/print'
        : '/interface/wireless/registration-table/print';

      // Collect all data sources in parallel.
      // Note: { detail: '' } is omitted — the RouterOS binary API always returns all fields,
      // and passing =detail= causes a silent !trap on some RouterOS builds.
      //
      // A read that fails is null, not "none": with an empty list in its place,
      // a timeout made every client this device sees look gone (P2-21).
      const failed = () => null;
      // A legacy CAPsMAN controller lists its CAPs' clients in its own table;
      // the CAPs' tables stay empty (#250). `stats` adds signal, rates, uptime
      // and traffic; plain print is the fallback if a release refuses it.
      const flavor = (this.device as unknown as { capsman_flavor?: string | null }).capsman_flavor;
      const legacyController = flavor === 'legacy' || flavor === 'both';
      const legacyRegs = (): Promise<Record<string, string>[] | null> => legacyController
        ? this.client.execute('/caps-man/registration-table/print', { stats: '' })
          .catch(() => this.client.execute('/caps-man/registration-table/print'))
          .catch(failed)
        : Promise.resolve([] as Record<string, string>[]);
      const [arpRead, dhcpRead, wirelessRead, bridgeRead, legacyRead] = await Promise.all([
        this.client.execute('/ip/arp/print').catch(failed),
        this.client.execute('/ip/dhcp-server/lease/print').catch(failed),
        wifiPkg === 'none'
          ? Promise.resolve([] as Record<string, string>[])
          : this.client.execute(regTableCmd).catch(failed),
        this.client.execute('/interface/bridge/host/print').catch(failed),
        legacyRegs(),
      ]);
      const complete = arpRead !== null && dhcpRead !== null && wirelessRead !== null && bridgeRead !== null
        && legacyRead !== null;
      const arpEntries = arpRead ?? [];
      const dhcpLeases = dhcpRead ?? [];
      // IPAM keeps a copy of the static leases (services/ipam), only from a read that worked.
      if (dhcpRead !== null) {
        await syncDhcpReservations(this.device.id, (this.device as unknown as { site_id?: number | null }).site_id ?? null, dhcpRead)
          .catch((e) => console.error(`[${this.device.name}] IPAM lease copy failed:`, (e as Error).message));
      }
      const wirelessClients = [...(wirelessRead ?? []), ...(legacyRead ?? [])];
      // The name given to a client on the controller (the registration entry's
      // comment), used when DHCP doesn't name it.
      const regComments: Record<string, string> = {};
      for (const r of legacyRead ?? []) {
        const mac = (r['mac-address'] || '').toLowerCase();
        if (mac && r['comment']) regComments[mac] = r['comment'];
      }
      const bridgeHosts = bridgeRead ?? [];


      // Wireless signal / traffic data
      // Field names differ between packages:
      //   legacy: signal-strength (e.g. "-65dBm"), bytes ("rx,tx" combined)
      //   new wifi pkg: signal (e.g. "-65"), tx-bytes / rx-bytes (separate fields)
      const wifiSignal: Record<string, number> = {};
      // Wireless clients whose entry carries no signal at all (a legacy CAPsMAN
      // table read without stats): stored as unknown, not as 0 dBm.
      const noSignal = new Set<string>();
      const wifiInterface: Record<string, string> = {};
      const wifiTx: Record<string, number> = {};
      const wifiLastIp: Record<string, string> = {};
      const wifiTxRate: Record<string, number | null> = {};
      const wifiRxRate: Record<string, number | null> = {};
      const wifiRx: Record<string, number> = {};
      // On a station (a repeater with no cable, #514) the legacy table lists the
      // access point it's connected to, flagged `ap`: that's the upstream radio,
      // not a client. Left out entirely, so its bridge and ARP entries on the
      // station don't make it one either.
      const apPeers = new Set<string>();
      for (const wc of wirelessClients) {
        const mac = (wc['mac-address'] || '').toLowerCase();
        if (!mac) continue;
        if (wc['ap'] === 'true') { apPeers.add(mac); continue; }
        // Signal strength — strip any trailing unit suffix (e.g. "dBm")
        // Legacy CAPsMAN calls it rx-signal.
        const rawSignal = wc['signal-strength'] || wc['signal'] || wc['rx-signal'] || '0';
        wifiSignal[mac] = parseInt(rawSignal, 10) || 0;
        if (wc['signal-strength'] === undefined && wc['signal'] === undefined && wc['rx-signal'] === undefined) noSignal.add(mac);
        wifiInterface[mac] = wc['interface'] || '';
        // Link rates (#252): a bare bit rate (wifi package) or "130Mbps-20MHz/2S".
        wifiTxRate[mac] = parseRateBps(wc['tx-rate']);
        wifiRxRate[mac] = parseRateBps(wc['rx-rate']);
        // Traffic counters — some tables have separate fields, others combine them in one
        if (wc['tx-bytes'] !== undefined || wc['rx-bytes'] !== undefined) {
          wifiTx[mac] = parseInt(wc['tx-bytes'] || '0', 10) || 0;
          wifiRx[mac] = parseInt(wc['rx-bytes'] || '0', 10) || 0;
        } else {
          // "sent,received" from the access point's side, per MikroTik's docs, and
          // borne out by #250: a streaming stick's first figure was 150 MB, its
          // second 19 MB. This was read the other way round before 0.37.0,
          // swapping TX and RX for every client of both the wifi package and the
          // legacy driver, which both report a combined `bytes`.
          const parts = (wc['bytes'] || '0,0').split(',');
          wifiTx[mac] = parseInt(parts[0] || '0', 10) || 0;
          wifiRx[mac] = parseInt(parts[1] || '0', 10) || 0;
        }
        // The client's address as the access point last saw it (legacy driver
        // and legacy CAPsMAN): the only one there is when the device running
        // the table isn't the DHCP server.
        if (wc['last-ip']) wifiLastIp[mac] = wc['last-ip'];
      }

      // ARP table — IP enrichment and activity validation.
      // Any entry that still has a MAC fills in an address, but only a live one
      // is a sighting (#363): stale and failed entries linger for days, and
      // counting them kept phones online all weekend. A stale entry only holds
      // an online client for a short grace period, below.
      const arpIPs: Record<string, string> = {};
      const arpInterfaces: Record<string, string> = {};
      const arpLive = new Set<string>();
      const arpStale = new Set<string>();
      const arpFailed = new Set<string>(); // MACs confirmed offline by this device's ARP
      const arpSightings: Record<string, string>[] = [];
      const overdue = overdueLeases(dhcpLeases);
      // Lease entries of clients the bridge no longer hears (#703). Which interface is on
      // which bridge is only read when there's one to look up.
      const heardMacs = new Set(bridgeHosts.map((h) => (h['mac-address'] || '').toLowerCase()));
      const vlanParents = bridgeHosts.length && arpEntries.some((a) => isLeaseEntry(a) && !heardMacs.has((a['mac-address'] || '').toLowerCase()))
        ? await this.client.execute('/interface/vlan/print', { '.proplist': 'name,interface' }).catch(() => [] as Record<string, string>[])
        : [];
      const unheard = unheardLeaseEntries(arpEntries, bridgeHosts, vlanParents);
      for (const arp of arpEntries) {
        const mac = (arp['mac-address'] || '').toLowerCase();
        if (!mac) continue;
        if (arp['BCAST'] === 'true') continue;
        const seen = arpSighting(arp, overdue, unheard);
        if (seen === 'none') {
          if (arp['status'] === 'failed') arpFailed.add(mac);
          continue;
        }
        arpSightings.push(arp);
        if (seen === 'live') { arpLive.add(mac); arpStale.delete(mac); }
        else if (!arpLive.has(mac)) arpStale.add(mac);
      }
      // A MAC listed more than once keeps its current address (#646): a live
      // entry over a stale one (vrrp20 stale, vlan20 reachable), a reachable
      // one over a permanent one left from an old lease, one in the
      // interface's own subnet over a container bridge's address, and the
      // address whose lease was seen last.
      const ownSubnets = (this.device as unknown as { ip_addresses_jsonb?: { address: string; interface: string }[] | null })
        .ip_addresses_jsonb ?? [];
      for (const [mac, pick] of pickArp(arpSightings, Array.isArray(ownSubnets) ? ownSubnets : [], dhcpLeases)) {
        arpIPs[mac] = pick.address;
        arpInterfaces[mac] = pick.interface;
      }


      // DHCP hostname + IP. A MAC with a lease in two subnets (#646) takes the
      // lease it's live in ARP on, else the one seen most recently, not
      // whichever the server lists last.
      const leasePicks = pickLeases(dhcpLeases, (mac) => (arpLive.has(mac) ? arpIPs[mac] : undefined));
      const dhcpHostnames: Record<string, string> = {};
      const dhcpIPs: Record<string, string> = {};
      for (const [mac, l] of leasePicks) {
        dhcpHostnames[mac] = l.hostname;
        dhcpIPs[mac] = l.address;
      }

      // Bridge host table — primary client source for switched/bridged devices.
      // RouterOS includes an 'age' field (seconds since last frame seen).
      // On software bridges (CCR, CHR) the table ages out at ~300s, so anything
      // present is genuinely recent. On hardware CRS switches the ASIC may hold
      // entries for hours after a host goes offline.
      // Strategy:
      //   - Skip static/local entries
      //   - Skip any entry where age > 600s AND the device's own ARP marks it failed
      //     (belt-and-suspenders for CRS hardware whose FDB doesn't self-age)
      //   - Keep all others (missing age field = software bridge, treat as fresh)
      const MAX_BRIDGE_AGE_S = 600;
      const hostEntries = new Map<string, HostEntry[]>();
      for (const host of bridgeHosts) {
        if (host['local'] === 'true') continue;
        if (host['dynamic'] === 'false') continue;
        const mac = (host['mac-address'] || '').toLowerCase();
        if (!mac) continue;
        const age = host['age'] ? parseInt(host['age'], 10) : 0;
        // Exclude stale hardware-FDB entries: old AND ARP-confirmed offline
        if (age > MAX_BRIDGE_AGE_S && arpFailed.has(mac)) continue;
        if (!hostEntries.has(mac)) hostEntries.set(mac, []);
        hostEntries.get(mac)!.push({
          port: host['on-interface'] || host['interface'] || '',
          vid: host['vid'] ? parseInt(host['vid'], 10) : null,
        });
      }
      // A MAC listed in more than one VLAN (#646): a client that moved leaves
      // its old VLAN's entry on the old port until it ages out. The entry that
      // has just appeared is where it is now; RouterOS 7 gives no age to tell.
      const previousEntries = lastHostEntries.get(this.device.id);
      const multi = [...hostEntries].filter(([, list]) => list.length > 1).map(([mac]) => mac);
      const storedEntry = new Map<string, HostEntry>();
      // The VLAN the client is live in: this device's live ARP entry on a VLAN
      // interface, else the VLAN another device in the site has it in along
      // with its address (the router that routes it), freshest first.
      const liveVid = new Map<string, number>();
      if (multi.length) {
        // Read only when it can matter: a MAC in two VLANs that's live in ARP here.
        const arpHere = multi.some((m) => arpLive.has(m) && arpInterfaces[m]);
        const [stored, vlanIfaces, others] = await Promise.all([
          query<{ mac_address: string; interface_name: string | null; vlan_id: number | null }>(
            `SELECT LOWER(mac_address) AS mac_address, interface_name, vlan_id FROM clients
              WHERE device_id = $1 AND mac_address = ANY($2::text[])`,
            [this.device.id, multi]).catch(() => []),
          arpHere
            ? this.client.execute('/interface/vlan/print', { '.proplist': 'name,vlan-id' }).catch(() => [] as Record<string, string>[])
            : Promise.resolve([] as Record<string, string>[]),
          query<{ mac_address: string; vlan_id: number }>(
            `SELECT DISTINCT ON (LOWER(c.mac_address)) LOWER(c.mac_address) AS mac_address, c.vlan_id
               FROM clients c JOIN devices d ON d.id = c.device_id
              WHERE c.device_id <> $1 AND LOWER(c.mac_address) = ANY($2::text[]) AND c.active
                AND c.vlan_id IS NOT NULL AND c.ip_address IS NOT NULL
                AND d.site_id IS NOT DISTINCT FROM (SELECT site_id FROM devices WHERE id = $1)
              ORDER BY LOWER(c.mac_address), c.ip_seen_at DESC NULLS LAST, c.last_seen DESC NULLS LAST`,
            [this.device.id, multi]).catch(() => []),
        ]);
        for (const r of stored) if (r.interface_name) storedEntry.set(r.mac_address, { port: r.interface_name, vid: r.vlan_id });
        for (const r of others) liveVid.set(r.mac_address, r.vlan_id);
        const vidOf = new Map(vlanIfaces.filter((v) => v['name'] && /^\d+$/.test(v['vlan-id'] ?? ''))
          .map((v) => [v['name'], Number(v['vlan-id'])]));
        for (const mac of multi) {
          const own = arpLive.has(mac) ? vidOf.get(arpInterfaces[mac]) : undefined;
          if (own != null) liveVid.set(mac, own);
        }
      }
      const bridgeHostMap: Record<string, HostEntry> = {};
      const seenEntries = new Map<string, Set<string>>();
      for (const [mac, list] of hostEntries) {
        bridgeHostMap[mac] = pickHostEntry(list, previousEntries?.get(mac) ?? (previousEntries ? new Set() : undefined),
          storedEntry.get(mac), liveVid.get(mac));
        seenEntries.set(mac, new Set(list.map(hostEntryKey)));
      }
      if (bridgeRead !== null) lastHostEntries.set(this.device.id, seenEntries);

      const allMacs = new Set<string>([
        ...Object.keys(wifiSignal),
        ...arpLive,
        ...Object.keys(bridgeHostMap),
      ]);
      for (const mac of apPeers) allMacs.delete(mac);

      const rows: ClientRow[] = [];
      for (const mac of allMacs) {
        if (!normalizeMac(mac)) continue; // not a MAC address; nothing to key a client on
        const isWireless = mac in wifiSignal;
        const entry = bridgeHostMap[mac];
        const interfaceName = isWireless
          ? (wifiInterface[mac] || entry?.port || null)
          : (entry?.port || arpInterfaces[mac] || null);
        rows.push([
          mac,
          fit(dhcpHostnames[mac] || regComments[mac] || null, 255),
          fit(dhcpIPs[mac] || arpIPs[mac] || wifiLastIp[mac] || null, 45),
          fit(interfaceName, 50),
          entry?.vid ?? null,
          wifiTx[mac] || 0,
          wifiRx[mac] || 0,
          // An impossible reading (129 dBm) isn't shown as the client's signal; the
          // history below keeps it, to tell which readings around it to doubt.
          isWireless && !noSignal.has(mac) && !isImpossibleSignal(wifiSignal[mac]!) ? wifiSignal[mac] : null,
          isWireless ? 'wireless' : 'wired',
          isWireless ? wifiTxRate[mac] ?? null : null,
          isWireless ? wifiRxRate[mac] ?? null : null,
        ]);
      }
      const seenMacs = await upsertClients(this.device.id, this.device.name, rows);
      const totalClients = seenMacs.length;

      // Clients this device no longer sees go inactive, but only when every
      // read succeeded; after a failed read their absence means nothing (P2-21).
      // A client this device sees only in a stale ARP entry stays online for a
      // few minutes after its last live sighting, without that counting as a
      // sighting itself (last_seen isn't moved), so it can't hold itself up.
      if (complete) {
        const staleOnly = [...arpStale].filter((m) => !allMacs.has(m) && normalizeMac(m));
        const held = staleOnly.length
          ? (await query<{ mac_address: string }>(
            `SELECT mac_address FROM clients
              WHERE device_id = $1 AND active AND mac_address = ANY($2::text[])
                AND last_seen > NOW() - make_interval(mins => $3)`,
            [this.device.id, staleOnly, ARP_STALE_GRACE_MINUTES])).map((r) => r.mac_address)
          : [];
        await query(
          // VPN users come from the slow poll's tunnel reads (storeVpnClients).
          `UPDATE clients SET active = FALSE WHERE device_id = $1 AND active AND client_type <> 'vpn' AND NOT (mac_address = ANY($2::text[]))`,
          [this.device.id, [...seenMacs, ...held]]);
      }

      // OUI vendor lookup: fill in up to 10 clients that are missing vendor per cycle
      await this.lookupMissingVendors();

      // Write per-client presence points so the detail page can show a timeline
      const writeApi = getWriteApi();
      // VPN users are read on the slow poll; while they're connected they're
      // online on every fast poll too, or their timeline is mostly gaps.
      const vpnOnline = await query<{ mac_address: string }>(
        `SELECT mac_address FROM clients WHERE device_id = $1 AND active AND client_type = 'vpn'`, [this.device.id]).catch(() => []);
      for (const v of vpnOnline) {
        writeApi.writePoint(new Point('client_presence').tag('mac_address', v.mac_address).tag('device_id', String(this.device.id))
          .intField('online', 1).timestamp(new Date()));
      }
      for (const mac of allMacs) {
        if (!mac) continue;
        const presencePoint = new Point('client_presence')
          .tag('mac_address', mac)
          .tag('device_id', String(this.device.id))
          .intField('online', 1);
        if (mac in wifiSignal && !noSignal.has(mac)) {
          presencePoint.intField('signal_strength', wifiSignal[mac]);
          presencePoint.intField('tx_bytes', wifiTx[mac] ?? 0);
          presencePoint.intField('rx_bytes', wifiRx[mac] ?? 0);
        }
        presencePoint.timestamp(new Date());
        writeApi.writePoint(presencePoint);
      }

      // Write per-device metric (for per-device breakdowns)
      const point = new Point('client_counts')
        .tag('device_id', String(this.device.id))
        .tag('device_name', this.device.name)
        .intField('total_clients', totalClients)
        .intField('wireless_clients', Object.keys(wifiSignal).length)
        .intField('wired_clients', Math.max(0, totalClients - Object.keys(wifiSignal).length))
        .timestamp(new Date());
      writeApi.writePoint(point);
      await writeApi.flush().catch(() => {});
      // The fleet and site totals, deduplicated across devices.
      await writeClientCounts();
    } catch (err) {
      console.error(`[${this.device.name}] Failed to update clients:`, err);
    }
  }

  private async lookupMissingVendors(): Promise<void> {
    try {
      // Not loaded yet: every answer would be '', stored as "not in the list".
      if (!ouiLoaded()) return;
      // Only clients never looked up. '' is "looked up, not in the list" (a
      // randomised MAC, mostly): selecting those too rewrote every one of them
      // on every fast poll, for ever. Startup clears '' once (index.ts), so a
      // newer list still gets its turn.
      const rows = await query<{ mac_address: string }>(
        `SELECT mac_address FROM clients
         WHERE device_id = $1 AND vendor IS NULL AND active = TRUE
         LIMIT 200`,
        [this.device.id]
      );
      for (const row of rows) {
        const vendor = lookupVendor(row.mac_address);
        // Always write the result (even empty) so it's consistent across all
        // device rows for the same MAC.
        await query(
          `UPDATE clients SET vendor = $1 WHERE device_id = $2 AND mac_address = $3`,
          [vendor, this.device.id, row.mac_address]
        );
      }
    } catch {
      // Non-critical; ignore vendor lookup failures
    }
  }

  // ─── Events/Logs ─────────────────────────────────────────────────────────

  async collectEvents(): Promise<NewLogEvent[]> {
    const stored: NewLogEvent[] = [];
    try {
      const logs = await this.client.execute(
        '/log/print', {}, [], { timeoutMs: LOG_READ_TIMEOUT_MS }
      );
      if (!logs.length) {
        await this.markLogsRead();
        return stored;
      }

      // The highest id we hold, taken across recent rows rather than from the
      // single most recently inserted one. Those are usually the same, but when
      // they differ the watermark slips backwards and the entire buffer looks
      // new on every poll (#137).
      const storedIds = await query<{ log_id: string }>(
        `SELECT log_id FROM events WHERE device_id = $1 AND log_id IS NOT NULL AND log_id != ''
         ORDER BY id DESC LIMIT 2000`,
        [this.device.id]
      );
      // Always get the latest stored event time — needed for timestamp fallback.
      const latestStored = await queryOne<{ event_time: Date }>(
        `SELECT event_time FROM events WHERE device_id = $1 ORDER BY event_time DESC LIMIT 1`,
        [this.device.id]
      );
      // And what was last seen on the device, so clearing events doesn't send
      // the next poll back to the start of the buffer (#361).
      const mark = await queryOne<{ log_watermark_id: string | null; log_watermark_at: Date | null }>(
        `SELECT log_watermark_id, log_watermark_at FROM devices WHERE id = $1`, [this.device.id]);
      const resume = resumePoint(
        {
          lastId: highestStoredId(storedIds.map((r) => r.log_id)),
          latestTime: latestStored?.event_time ? new Date(latestStored.event_time) : new Date(0),
        },
        {
          lastId: mark?.log_watermark_id != null ? Number(mark.log_watermark_id) : null,
          latestTime: mark?.log_watermark_at ? new Date(mark.log_watermark_at) : null,
        },
      );
      const lastIdNum = resume.lastId;
      const latestTime = resume.latestTime;


      // Collect the candidates first, then insert them in batches.
      //
      // This used to issue one INSERT per line and count every attempt as new,
      // so a poll that re-read the whole ring buffer and inserted nothing still
      // reported "Collected 1000 new log entries" — a thousand round trips a
      // minute per device, described as work that had not happened (#137).
      // Counting what the database actually accepted makes the log line true
      // and the duplicate case cheap.
      const fresh = selectNewLogLines(logs as RawLogLine[], {
        lastStoredId: lastIdNum,
        latestStoredTime: latestTime,
        parseTime: (raw) => this.parseLogTime(raw),
      });

      // Drop the login/logout pair this poll itself just caused. Without this
      // the manager stores its own connection noise once per poll per device:
      // 99.8% of the events table on the reference fleet (see utils/logNoise).
      // Only lines from the manager's own address (S9): someone else using
      // the same account is kept.
      // Our own SSH sessions too (#238): backups, commands and the terminal.
      const key = await queryOne<{ ssh_username: string | null; fingerprint: string | null }>(
        `SELECT ssh_username, fingerprint FROM device_ssh_keys WHERE device_id = $1`, [this.device.id]).catch(() => null);
      const { kept, dropped } = stripOwnSessionNoise(
        fresh as { topics?: string; message?: string }[],
        this.device.api_username,
        await this.learnManagerAddresses(),
        {
          username: key?.ssh_username || this.device.ssh_username || this.device.api_username,
          keyFingerprint: key?.fingerprint ?? null,
        },
      );
      if (dropped > 0) {
        console.log(`[${this.device.name}] skipped ${dropped} of our own API/SSH session log lines`);
      }

      const pending: unknown[][] = [];
      for (const log of kept as RawLogLine[]) {
        const rawId = (log['.id'] || '') as string;
        // Cut to a sane size before anything parses or stores them: a device
        // can log anything, and later readers (roaming, log alerts) run
        // patterns over these (outside review P2-17).
        const topics = ((log['topics'] as string) || '').slice(0, 100); // events.topic is VARCHAR(100)
        const message = ((log['message'] as string) || '').slice(0, MAX_LOG_MESSAGE);
        const time = this.parseLogTime(log['time'] || '');
        const severity = this.mapLogSeverity(topics, message);
        // Never store a null log_id: the unique index that stops re-insertion
        // does not constrain nulls, so a device whose lines carry no `.id`
        // would accumulate the same entries for ever (#137).
        // Bound to the line's content as well as RouterOS's id, which restarts
        // after a reboot (J9).
        const logId = rawId ? storedLogId(rawId, log['time'] || '', topics, message) : surrogateLogId(log['time'] || '', topics, message);
        pending.push([
          this.device.id,
          time.toISOString(),
          severity,
          topics || null,
          message,
          JSON.stringify({ ...log, topics, message }),
          logId,
        ]);
      }

      let newCount = 0;
      const COLS = 7;
      const BATCH = 200;
      for (let i = 0; i < pending.length; i += BATCH) {
        const chunk = pending.slice(i, i + BATCH);
        const values = chunk
          .map((_, r) => `(${Array.from({ length: COLS }, (_, c) => `$${r * COLS + c + 1}`).join(',')})`)
          .join(',');
        // RETURNING reports only the rows actually written; ON CONFLICT rows are
        // silently dropped, which is exactly the count we want.
        const inserted = await query<NewLogEvent>(
          `INSERT INTO events (device_id, event_time, severity, topic, message, raw_json, log_id)
           VALUES ${values}
           ON CONFLICT (device_id, log_id) DO NOTHING
           RETURNING id, event_time, severity, message`,
          chunk.flat()
        );
        newCount += inserted.length;
        stored.push(...inserted);
      }

      // Proxy access logs from containers: parse into their own table. Failure here
      // must not affect event collection.
      try {
        await storeProxyConnections(
          this.device.id,
          (kept as RawLogLine[]).map((log, i) => ({
            logId: pending[i][6] as string,
            topics: (log['topics'] as string) || '',
            message: (log['message'] as string) || '',
          })),
        );
      } catch (err) {
        console.error(`[${this.device.name}] Failed to store proxy connections:`, err);
      }

      // Remember how far this read got, whatever was kept (#361).
      const seen = bufferMark(logs as RawLogLine[], (raw) => this.parseLogTime(raw));
      await query(
        // logs_read_at: config snapshots trust the log only once it was read
        // after the last export (#461).
        `UPDATE devices SET log_watermark_id = $2, log_watermark_at = COALESCE($3, log_watermark_at), logs_read_at = NOW() WHERE id = $1`,
        [this.device.id, seen.lastId || null, seen.latestTime ? seen.latestTime.toISOString() : null],
      );

      // Old events are pruned by the scheduled sweep, which follows the
      // retention setting. A hard 30-day delete here ignored it (P2-18).
      if (newCount > 0) console.log(`[${this.device.name}] Collected ${newCount} new log entries`);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect events:`, err);
    }
    return stored;
  }

  /**
   * The addresses this manager is known to log in from, as this device sees
   * them (S9). Learned from /user/active during the manager's own session and
   * remembered per device, so log lines from earlier polls still match. A few
   * are kept, for a manager that reaches the device over more than one path.
   */
  private async learnManagerAddresses(): Promise<ReadonlySet<string>> {
    const active = await this.client.execute('/user/active/print').catch(() => null);
    const addr = active ? managerAddressFromActive(active, this.device.api_username) : null;
    return rememberManagerAddress(this.device.id, addr);
  }

  /**
   * A log timestamp as a real instant, using the device's own clock.
   *
   * Falls back to the collection time only when the device timezone is unknown
   * or the format is unrecognised — approximate, but never confidently wrong by
   * a whole timezone, which is what the previous version was (#117).
   */
  private parseLogTime(timeStr: string): Date {
    const d = this.device as unknown as { time_zone_name?: string | null; gmt_offset?: string | null };
    const parsed = parseDeviceLogTime(timeStr, {
      timeZoneName: d.time_zone_name, gmtOffset: d.gmt_offset,
    });
    return parsed ?? new Date();
  }

  private mapLogSeverity(topics: string, message?: string): string {
    // A clock adjustment is routine, whatever RouterOS tags it (#213).
    if (isClockChangeLine(message)) return 'info';
    if (topics.includes('critical') || topics.includes('error')) return 'error';
    if (topics.includes('warning')) return 'warning';
    if (topics.includes('info')) return 'info';
    return 'info';
  }

  // ─── MAC Scan (switch IP enrichment) ─────────────────────────────────────

  async runMacScan(): Promise<void> {
    if (this.device.device_type !== 'switch') return;
    try {
      const bridges = await this.client
        .execute('/interface/bridge/print', { detail: '' })
        .catch(() => [] as Record<string, string>[]);

      const bridgeNames = bridges.map((b) => b['name']).filter(Boolean);
      if (bridgeNames.length === 0) return;

      const macIpMap: Record<string, string> = {};

      // Scan each bridge for 5 seconds; executeStreaming handles the !done or
      // cuts off at 8 s so we don't stall the poller indefinitely
      for (const iface of bridgeNames) {
        const results = await this.client
          .executeStreaming('/tool/mac-scan', { interface: iface, duration: '5' }, 8_000)
          .catch(() => [] as Record<string, string>[]);

        for (const entry of results) {
          const mac = (entry['mac-address'] || '').toLowerCase();
          const ip  = entry['address'] || '';
          if (mac && ip) macIpMap[mac] = ip;
        }
      }

      if (Object.keys(macIpMap).length === 0) return;

      // Enrich client records seen by devices in this device's site: fill in
      // missing IPs, and update the ones an earlier scan filled in (#628), so
      // DHCP-assigned addresses that already exist are not overwritten, and a
      // scan's address doesn't stay on a row after the client has moved on.
      // Another site's record of the same MAC is another network, and this
      // address means nothing there (outside review P2-19).
      for (const [mac, ip] of Object.entries(macIpMap)) {
        await query(
          `UPDATE clients c SET ip_address = $1, ip_source = 'mac-scan', ip_seen_at = NOW()
             FROM devices d
            WHERE c.device_id = d.id
              AND d.site_id IS NOT DISTINCT FROM (SELECT site_id FROM devices WHERE id = $3)
              AND c.mac_address = $2
              AND (c.ip_address IS NULL OR c.ip_address = '' OR c.ip_source = 'mac-scan')`,
          [ip, mac, this.device.id]
        );
      }

      console.log(`[${this.device.name}] MAC scan found ${Object.keys(macIpMap).length} MAC/IP pair(s)`);
    } catch (err) {
      console.error(`[${this.device.name}] MAC scan failed:`, err);
    }
  }

  // ─── Neighbor Discovery (for topology) ───────────────────────────────────

  async collectNeighbors(): Promise<void> {
    try {
      const [neighborRead, arpEntries, dhcpLeases, serverArpMap] = await Promise.all([
        this.client.execute('/ip/neighbor/print').catch(() => null),
        this.client.execute('/ip/arp/print').catch(() => []),
        this.client.execute('/ip/dhcp-server/lease/print').catch(() => []),
        buildServerArpMap(),
      ]);

      // The neighbour list failed to read: keep the links there are rather
      // than delete them all (P2-21). ARP and DHCP only fill in addresses, so
      // those can be missing.
      if (neighborRead === null) return;
      const neighbors = neighborRead;

      // A neighbour heard over a VLAN is reported on the VLAN interface; the
      // link is drawn on the port under it (#676). The bridge host table is
      // read only when a bridge is in the way.
      const [vlanIfaces, bridgeRows] = await Promise.all([
        this.client.execute('/interface/vlan/print', { '.proplist': 'name,interface' }).catch(() => [] as Record<string, string>[]),
        this.client.execute('/interface/bridge/print', { '.proplist': 'name' }).catch(() => [] as Record<string, string>[]),
      ]);
      const portCtx: PortContext = {
        vlanParent: new Map(vlanIfaces.filter((v) => v['name'] && v['interface']).map((v) => [v['name'], v['interface']])),
        bridges: new Set(bridgeRows.map((b) => b['name']).filter(Boolean)),
        learnedOn: new Map(),
      };
      const reportedOn = neighbors.map((nb) => (nb['interface'] || '').split(',')[0].trim()).filter(Boolean);
      if (needsHostTable(reportedOn, portCtx)) {
        const hosts = await this.client.execute('/interface/bridge/host/print', { '.proplist': 'mac-address,on-interface,bridge' })
          .catch(() => [] as Record<string, string>[]);
        for (const h of hosts) {
          if (h['bridge'] && h['mac-address'] && h['on-interface'] && h['on-interface'] !== h['bridge']) {
            portCtx.learnedOn.set(learnedKey(h['bridge'], h['mac-address']), h['on-interface']);
          }
        }
      }

      // Build MAC → IPv4 lookup from ARP and DHCP as fallback for neighbors
      // whose MNDP advertisement only contains an IPv6 address.
      const macToIpv4: Record<string, string> = {};
      for (const arp of arpEntries) {
        const mac = (arp['mac-address'] || '').toLowerCase().trim();
        const ip = (arp['address'] || '').trim();
        if (!mac || !ip || ip.includes(':')) continue;
        if (arp['complete'] === 'false' || arp['status'] === 'failed') continue;
        macToIpv4[mac] = ip;
      }
      for (const lease of dhcpLeases) {
        const mac = (lease['mac-address'] || '').toLowerCase().trim();
        const ip = (lease['address'] || '').trim();
        if (mac && ip && !ip.includes(':') && !macToIpv4[mac]) macToIpv4[mac] = ip;
      }

      // Wipe existing rows for this device so removed neighbors don't linger,
      // keeping each port's spanning-tree role. collectStp writes it onto these
      // rows and the slow poll runs that just before this, so rebuilding them
      // bare cleared every role within seconds of reading it: the topology map
      // lost blocked links and a client's way up lost its root port.
      const prior = await query<{ from_interface: string | null; stp_role: string | null; stp_state: string | null; bridge_name: string | null }>(
        `DELETE FROM topology_links WHERE from_device_id = $1
         RETURNING from_interface, stp_role, stp_state, bridge_name`,
        [this.device.id]
      );
      const stpByPort = new Map(prior
        .filter((r) => r.from_interface && (r.stp_role || r.stp_state || r.bridge_name))
        .map((r) => [r.from_interface as string, r]));

      for (const nb of neighbors) {
        // RouterOS returns comma-separated interface names like "ether1,bridge1" — the
        // first entry is always the physical port; the rest are the bridge/bond parents.
        // Store only the physical port so topology edges show the actual cable endpoint.
        const rawInterface = nb['interface'] || '';
        const reported = (rawInterface.split(',')[0].trim() || rawInterface);
        const { port: fromInterface, via: fromInterfaceVia } = neighbourPort(reported, nb['mac-address'] || null, portCtx);

        // interface-name is the neighbor's own outgoing interface (format: bridge/port or just port)
        const toInterfaceRaw = (nb['interface-name'] || '').trim() || null;
        const toInterface = toInterfaceRaw || null;

        // lldp (point-to-point) > cdp > mndp; v6 has no discovered-by (D507).
        const { linkType: discoveredBy, stored: discoveredByStored } = neighbourProtocol(nb);

        // RouterOS v7+ may put an IPv6 link-local in 'address'. Try all known
        // IPv4 field names, split on whitespace/commas in case multiple are packed
        // into one field, and take the first value that looks like IPv4.
        const mac = (nb['mac-address'] || '').toLowerCase().trim();
        const ipv4FromNeighbor = [
          nb['ipv4-address'],
          nb['ip-address'],
          nb['address'],
        ]
          .flatMap((f) => (f || '').split(/[\s,]+/))
          .map((s) => s.trim())
          .find((s) => s && !s.includes(':')) ?? null;

        const neighborAddress = ipv4FromNeighbor
          || (mac ? macToIpv4[mac] ?? null : null)
          || (mac ? serverArpMap[mac] ?? null : null);
        const neighborIdentity = (nb['identity'] || '');
        const neighborPlatform = (nb['platform'] || '');
        const neighborMac = nb['mac-address'] ? String(nb['mac-address']) : null;
        const neighborCaps = (nb['system-caps-enabled'] || nb['system-caps'] || '');
        // Descriptive only, so a long one is cut rather than the row dropped (#367).
        const neighborDescription = String(nb['system-description'] || '').trim().slice(0, 1024) || null;

        if (!fromInterface) continue;

        const oversize: { field: keyof typeof TOPOLOGY_LINK_LIMITS; limit: number; len: number }[] = [];
        const check = (field: keyof typeof TOPOLOGY_LINK_LIMITS, val: string | null | undefined) => {
          const o = topologyNeighborOversized(field, val);
          if (o) oversize.push({ field, ...o });
        };
        check('from_interface', fromInterface);
        check('to_interface', toInterface);
        check('neighbor_address', neighborAddress ? String(neighborAddress) : null);
        check('neighbor_identity', neighborIdentity || null);
        check('neighbor_platform', neighborPlatform || null);
        check('neighbor_mac', neighborMac);
        check('neighbor_caps', neighborCaps || null);
        check('discovered_by', discoveredByStored);

        if (oversize.length > 0) {
          console.warn(
            `[${this.device.name}] Skipping topology neighbor row: value(s) exceed DB column limits ` +
              `(no silent truncation). Details: ${JSON.stringify(oversize)}`
          );
          continue;
        }

        await query(
          `INSERT INTO topology_links
             (from_device_id, from_interface, to_interface, neighbor_address, neighbor_identity,
              neighbor_platform, neighbor_mac, neighbor_caps, link_type, discovered_by, neighbor_description, discovered_at,
              stp_role, stp_state, bridge_name, from_interface_via)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),$12,$13,$14,$15)`,
          [
            this.device.id,
            fromInterface,
            toInterface,
            neighborAddress ? String(neighborAddress) : null,
            neighborIdentity,
            neighborPlatform,
            neighborMac,
            neighborCaps || null,
            discoveredBy,
            discoveredByStored,
            neighborDescription,
            stpByPort.get(fromInterface)?.stp_role ?? null,
            stpByPort.get(fromInterface)?.stp_state ?? null,
            stpByPort.get(fromInterface)?.bridge_name ?? null,
            fromInterfaceVia ? fromInterfaceVia.slice(0, 64) : null,
          ]
        );
      }

      await resolveNeighbourDevices(this.device.id);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect neighbors:`, err);
    }
  }

  /**
   * MLAG bonds and the peer link (#376), on a device whose bridge has a peer
   * port: each bond's LACP state and partner, and the VLANs on MLAG bonds that
   * the peer link doesn't carry. Nothing is read on a device without MLAG.
   */
  private async collectMlag(bridges: Record<string, string>[]): Promise<void> {
    const mlag = bridges.filter((b) => b['mlag-peer-port'] && b['mlag-peer-port'] !== 'none');
    if (mlag.length === 0) {
      await query(`DELETE FROM mlag_bonds WHERE device_id = $1`, [this.device.id]).catch(() => {});
      return;
    }
    const [bonds, vlans, ifaces, bridgePorts] = await Promise.all([
      this.client.execute('/interface/bonding/print', { detail: '' }).catch(() => null),
      this.client.execute('/interface/bridge/vlan/print').catch(() => null),
      this.client.execute('/interface/print').catch(() => [] as Record<string, string>[]),
      // The bonds' PVIDs and spanning-tree port settings, compared between the peers (Discussion #85).
      this.client.execute('/interface/bridge/port/print', { detail: '' }).catch(() => null),
    ]);
    if (bonds === null) return;
    const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const seen: string[] = [];
    try {
      for (const br of mlag) {
        const peerPort = br['mlag-peer-port'];
        const mine = bonds.filter((b) => b['name'] === peerPort || (b['mlag-id'] && b['mlag-id'] !== 'none'));
        const configs = vlans !== null && bridgePorts !== null
          ? mlagBondConfigs({ bridges: mlag, bridgePorts, bridgeVlans: vlans, bonds }, br['name'])
          : new Map();
        for (const b of mine) {
          const mon = (await this.client.execute('/interface/bonding/monitor', { numbers: b['name'], once: '' })
            .catch(() => [] as Record<string, string>[]))[0] ?? {};
          const mlagId = Number(b['mlag-id']);
          seen.push(b['name']);
          await query(
            `INSERT INTO mlag_bonds (device_id, bond, bridge, mlag_id, is_peer_link, slaves, running, active_ports, inactive_ports, partner_sys_id,
                                     last_running_at, updated_at, config)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $7::boolean THEN NOW() END,NOW(),$11)
             ON CONFLICT (device_id, bond) DO UPDATE SET bridge = EXCLUDED.bridge, mlag_id = EXCLUDED.mlag_id,
               is_peer_link = EXCLUDED.is_peer_link, slaves = EXCLUDED.slaves, running = EXCLUDED.running,
               active_ports = EXCLUDED.active_ports, inactive_ports = EXCLUDED.inactive_ports,
               partner_sys_id = EXCLUDED.partner_sys_id, config = EXCLUDED.config,
               last_running_at = CASE WHEN EXCLUDED.running THEN NOW() ELSE mlag_bonds.last_running_at END, updated_at = NOW()`,
            [this.device.id, b['name'], br['name'], Number.isInteger(mlagId) ? mlagId : null, b['name'] === peerPort,
             b['slaves'] || null, b['running'] === 'true',
             mon['active-ports'] || null, mon['inactive-ports'] || null,
             (mon['lacp-partner-system-id'] || '').toUpperCase() || null,
             configs.has(b['name']) ? JSON.stringify(configs.get(b['name'])) : null]);
        }
        // A peer port that is a plain port, not a bond: one member, up or not.
        if (!mine.some((b) => b['name'] === peerPort)) {
          const iface = ifaces.find((i) => i['name'] === peerPort);
          const running = iface?.['running'] === 'true';
          seen.push(peerPort);
          await query(
            `INSERT INTO mlag_bonds (device_id, bond, bridge, mlag_id, is_peer_link, slaves, running, active_ports, inactive_ports, partner_sys_id,
                                     last_running_at, updated_at)
             VALUES ($1,$2,$3,NULL,TRUE,$2,$4,$5,$6,NULL,CASE WHEN $4::boolean THEN NOW() END,NOW())
             ON CONFLICT (device_id, bond) DO UPDATE SET bridge = EXCLUDED.bridge, is_peer_link = TRUE, slaves = EXCLUDED.slaves,
               running = EXCLUDED.running, active_ports = EXCLUDED.active_ports, inactive_ports = EXCLUDED.inactive_ports,
               last_running_at = CASE WHEN EXCLUDED.running THEN NOW() ELSE mlag_bonds.last_running_at END, updated_at = NOW()`,
            [this.device.id, peerPort, br['name'], running, running ? peerPort : null, running ? null : peerPort]);
        }
        if (vlans !== null) {
          const missing = peerPortMissingVlans(vlans, br['name'], peerPort,
            mine.filter((b) => b['name'] !== peerPort).map((b) => b['name']));
          await query(`UPDATE device_bridges SET mlag_missing_vlans = $3 WHERE device_id = $1 AND bridge_name = $2`,
            [this.device.id, br['name'], missing]);
        }
      }
      await query(`DELETE FROM mlag_bonds WHERE device_id = $1 AND NOT (bond = ANY($2::text[]))`, [this.device.id, seen]);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to store MLAG state:`, (err as Error).message);
    }
  }

  async collectStp(): Promise<void> {
    try {
      // Ask each bridge what it thinks the spanning tree looks like.
      //
      // This used to be inferred from port roles and got it wrong every time:
      // the comparison was against 'root' while RouterOS reports 'root-port', so
      // nothing matched and the topology crowned whichever device sorted first.
      // The device already knows — `/interface/bridge/monitor` reports whether it
      // is the root and names the root it sees (#131).
      const bridgeRead = await this.client
        .execute('/interface/bridge/print', { detail: '' })
        .catch(() => null);
      // Failed to read: keep what is known rather than report no bridges (P2-21).
      if (bridgeRead === null) return;
      const bridges = bridgeRead;

      const bridgePorts = await this.client
        .execute('/interface/bridge/port/print', { detail: '' })
        .catch(() => [] as Record<string, string>[]);

      const seen: string[] = [];
      for (const bridge of bridges) {
        const name = bridge['name'];
        if (!name) continue;
        const mon = await this.client
          .execute('/interface/bridge/monitor', { numbers: name, once: '' })
          .catch(() => [] as Record<string, string>[]);
        const m = mon[0];
        if (!m) continue;
        seen.push(name);

        // The bridge on the far end of the root port, as spanning tree knows
        // it: the exact upstream, where neighbour discovery only lists
        // candidates (#260). One more read, for the root port only.
        let designated: Record<string, string> = {};
        const rootPort = m['root-port'];
        if (rootPort && rootPort !== 'none') {
          const portRow = bridgePorts.find((p) => p['bridge'] === name && p['interface'] === rootPort);
          if (portRow?.['.id']) {
            designated = (await this.client
              .execute('/interface/bridge/port/monitor', { numbers: portRow['.id'], once: '' })
              .catch(() => [] as Record<string, string>[]))[0] ?? {};
          }
        }
        const dCost = parseInt(designated['designated-cost'] || '', 10);

        const cost = parseInt(m['root-path-cost'] || '', 10);
        await query(
          `INSERT INTO device_bridges
             (device_id, bridge_name, bridge_id, root_bridge, root_bridge_id,
              root_port, root_path_cost, protocol_mode, designated_bridge_id, designated_port_id, designated_cost, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
           ON CONFLICT (device_id, bridge_name) DO UPDATE SET
             bridge_id = EXCLUDED.bridge_id, root_bridge = EXCLUDED.root_bridge,
             root_bridge_id = EXCLUDED.root_bridge_id, root_port = EXCLUDED.root_port,
             root_path_cost = EXCLUDED.root_path_cost,
             protocol_mode = EXCLUDED.protocol_mode, designated_bridge_id = EXCLUDED.designated_bridge_id,
             designated_port_id = EXCLUDED.designated_port_id, designated_cost = EXCLUDED.designated_cost, updated_at = NOW()`,
          [
            this.device.id, name, bridgeIdOf(m, bridge),
            m['root-bridge'] === 'true',
            m['root-bridge-id'] || null,
            m['root-port'] || null,
            Number.isFinite(cost) ? cost : null,
            bridge['protocol-mode'] || null,
            portMonitorDesignated(designated).bridgeId,
            portMonitorDesignated(designated).portId,
            Number.isFinite(dCost) ? dCost : null,
          ]
        );
        // MLAG settings and live state (#376); cleared on a bridge without it.
        const peerPort = bridge['mlag-peer-port'] && bridge['mlag-peer-port'] !== 'none' ? bridge['mlag-peer-port'] : null;
        const yesNo = (v: string | undefined) => (v === undefined ? null : v === 'true' || v === 'yes');
        await query(
          `UPDATE device_bridges SET
             mlag_peer_port = $3, mlag_priority = $4, mlag_heartbeat = $5, mlag_init_delay = $6, mlag_lacp_fallback = $7,
             -- The first value read isn't a change (aziz, #376: every switch "changed" on its first poll).
             mlag_state_changed_at = CASE
               WHEN mlag_state IS NULL AND mlag_role IS NULL THEN mlag_state_changed_at
               WHEN mlag_state IS DISTINCT FROM $8 OR mlag_role IS DISTINCT FROM $9 THEN NOW()
               ELSE mlag_state_changed_at END,
             mlag_state = $8, mlag_role = $9, mlag_bridge_priority = $10
           WHERE device_id = $1 AND bridge_name = $2`,
          [this.device.id, name, peerPort,
           peerPort && Number.isFinite(Number(bridge['mlag-priority'])) ? Number(bridge['mlag-priority']) : null,
           peerPort ? bridge['mlag-heartbeat'] || null : null, peerPort ? bridge['mlag-init-delay'] || null : null,
           peerPort ? yesNo(bridge['mlag-lacp-fallback']) : null,
           peerPort ? m['mlag-state'] || null : null, peerPort ? m['mlag-active-role'] || null : null,
           peerPort ? bridge['priority'] || null : null]
        ).catch(() => {});
      }
      await this.collectMlag(bridges);

      // A bridge that has been deleted should stop being reported as root.
      if (seen.length > 0) {
        await query(
          `DELETE FROM device_bridges WHERE device_id = $1 AND NOT (bridge_name = ANY($2::text[]))`,
          [this.device.id, seen]
        );
      } else {
        await query(`DELETE FROM device_bridges WHERE device_id = $1`, [this.device.id]);
      }

      // A bonded port's links are stored under its members' names, as LLDP
      // reports them (sfp-sfpplus1, not Po1), so a bond's role goes to its
      // members' links too (#363).
      const bondMembers = new Map<string, string[]>();
      const bondRows = await query<{ name: string; slaves: string | null }>(
        `SELECT name, config_json->>'slaves' AS slaves FROM interfaces WHERE device_id = $1 AND type = 'bond'`,
        [this.device.id]
      ).catch(() => [] as { name: string; slaves: string | null }[]);
      for (const b of bondRows) {
        bondMembers.set(b.name, (b.slaves ?? '').split(',').map((m) => m.trim()).filter(Boolean));
      }

      for (const port of bridgePorts) {
        const iface = (port['interface'] as string) || '';
        const bridgeName = (port['bridge'] as string) || '';
        // RouterOS suffixes every role with "-port" — "root-port",
        // "alternate-port". Comparing against the bare word matched nothing, so
        // blocked links were drawn as forwarding. Normalised on write so both
        // ends of the system agree on one vocabulary.
        const role = ((port['role'] as string) || '').replace(/-port$/, '');
        const state = (role === 'alternate' || role === 'backup') ? 'blocking' : 'forwarding';

        if (!iface) continue;

        await query(
          `UPDATE topology_links
           SET stp_role=$3, stp_state=$4, bridge_name=$5
           WHERE from_device_id=$1 AND (from_interface=$2 OR from_interface = ANY($6::text[]))`,
          [this.device.id, iface, role || null, state, bridgeName || null, bondMembers.get(iface) ?? []]
        );
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect STP:`, err);
    }
  }

  /**
   * Certificates held on the device (#143).
   *
   * Read on the slow poll: certificates change rarely, and the thing that
   * matters about them — the expiry date — moves on its own.
   *
   * `invalid-after` is a wall-clock time in the device's own zone, like every
   * other RouterOS timestamp, so it goes through the same parser as log lines
   * rather than being read as UTC.
   */
  async collectCertificates(): Promise<void> {
    try {
      const rows = await this.client
        .execute('/certificate/print', { detail: '' })
        .catch(() => null);
      // A failed read (or no permission to read /certificate) keeps the
      // inventory there is. Treated as "no certificates", it deleted them and
      // expiry alerts stopped (P2-21).
      if (rows === null) return;

      const seen: string[] = [];
      for (const r of rows) {
        const name = (r['name'] || '').trim();
        if (!name) continue;
        seen.push(name);

        const size = parseInt(r['key-size'] || '', 10);
        const rev = readRevocation(r);
        // An ACME certificate not issued yet reports 1970/1969 dates; stored as
        // they are, it would read as long expired and raise expiry alerts (#358).
        const acme = r['acme-managed'] === 'true';
        const undated = acme && r['issued'] !== 'true';
        await query(
          `INSERT INTO device_certificates
             (device_id, name, common_name, serial_number, fingerprint, key_type, key_size,
              invalid_before, invalid_after, is_authority, has_private_key, trusted,
              revoked, revoked_at, acme_managed, acme_status, acme_directory, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW())
           ON CONFLICT (device_id, name) DO UPDATE SET
             common_name = EXCLUDED.common_name, serial_number = EXCLUDED.serial_number,
             fingerprint = EXCLUDED.fingerprint, key_type = EXCLUDED.key_type,
             key_size = EXCLUDED.key_size, invalid_before = EXCLUDED.invalid_before,
             invalid_after = EXCLUDED.invalid_after, is_authority = EXCLUDED.is_authority,
             has_private_key = EXCLUDED.has_private_key, trusted = EXCLUDED.trusted,
             revoked = EXCLUDED.revoked, revoked_at = EXCLUDED.revoked_at,
             acme_managed = EXCLUDED.acme_managed, acme_status = EXCLUDED.acme_status,
             acme_directory = EXCLUDED.acme_directory, updated_at = NOW()`,
          [
            this.device.id, name.slice(0, 128),
            (r['common-name'] || '').slice(0, 255) || null,
            (r['serial-number'] || '').slice(0, 64) || null,
            (r['fingerprint'] || '').slice(0, 160) || null,
            (r['key-type'] || '').slice(0, 16) || null,
            Number.isFinite(size) ? size : null,
            undated ? null : this.parseCertTime(r['invalid-before']),
            undated ? null : this.parseCertTime(r['invalid-after']),
            r['authority'] === 'true',
            r['private-key'] === 'true',
            r['trusted'] === 'true',
            // Not `r['revoked'] === 'true'`. RouterOS sends the attribute twice
            // — once as a timestamp, once as a boolean — and omits it entirely
            // when the certificate is fine. See utils/certRecord.ts, which was
            // written against captures of both cases from a real switch.
            rev.revoked,
            rev.revokedAtRaw ? this.parseCertTime(rev.revokedAtRaw) : null,
            acme,
            acme ? (r['acme-status'] || '').slice(0, 2000) || null : null,
            acme ? (r['directory-url'] || '').slice(0, 255) || null : null,
          ]
        );
      }

      // A certificate removed from the device must stop being alerted on.
      if (seen.length > 0) {
        await query(
          `DELETE FROM device_certificates WHERE device_id = $1 AND NOT (name = ANY($2::text[]))`,
          [this.device.id, seen]
        );
      } else {
        await query(`DELETE FROM device_certificates WHERE device_id = $1`, [this.device.id]);
      }
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect certificates:`, err);
    }
  }

  /** RouterOS certificate dates are wall-clock in the device's zone, as logs are. */
  private parseCertTime(raw: string | undefined): string | null {
    if (!raw || !raw.trim()) return null;
    const d = this.device as unknown as { time_zone_name?: string | null; gmt_offset?: string | null };
    const parsed = parseDeviceLogTime(raw.trim(), {
      timeZoneName: d.time_zone_name, gmtOffset: d.gmt_offset,
    });
    return parsed ? parsed.toISOString() : null;
  }

  // ─── LLDP Management ──────────────────────────────────────────────────────

  async getLldpEnabled(): Promise<{ enabled: boolean; protocol: string }> {
    try {
      const result = await this.client
        .execute('/ip/neighbor/discovery-settings/print')
        .catch(() => [] as Record<string, string>[]);
      const settings = result[0] as Record<string, string> | undefined;
      const protocol = settings?.['protocol'] ?? '';
      if (!protocol) return { enabled: true, protocol: 'unknown' };
      const enabled = protocol.toLowerCase().includes('lldp');
      return { enabled, protocol };
    } catch {
      return { enabled: true, protocol: 'unknown' };
    }
  }

  async setLldpEnabled(enabled: boolean): Promise<void> {
    const current = await this.getLldpEnabled();
    const currentProtocol = current.protocol === 'unknown' ? 'cdp,lldp,mndp' : current.protocol;
    let protocols = currentProtocol
      .split(',')
      .map((p: string) => p.trim())
      .filter((p: string) => p && p.toLowerCase() !== 'lldp');
    if (enabled) protocols = [...protocols, 'lldp'];
    const newProtocol = protocols.join(',') || 'mndp';
    await this.client.execute('/ip/neighbor/discovery-settings/set', { protocol: newProtocol });
  }

  // ─── SNMP Management ──────────────────────────────────────────────────────

  async getSnmpConfig(): Promise<{
    enabled: boolean; contact: string; location: string; trap_target: string;
    community_name: string; version: 'v1' | 'v2c' | 'v3';
    auth_protocol: string; priv_protocol: string;
  }> {
    try {
      const [globals, communities] = await Promise.all([
        this.client.execute('/snmp/print').catch(() => [] as Record<string, string>[]),
        this.client.execute('/snmp/community/print').catch(() => [] as Record<string, string>[]),
      ]);
      const g = (globals as Record<string, string>[])[0] ?? {};
      const enabled  = g['enabled'] !== 'false' && g['enabled'] !== 'no';
      const contact  = g['contact']  ?? '';
      const location = g['location'] ?? '';
      const trap_target = g['trap-target'] ?? '';
      const trapVersion = g['trap-version'] ?? '2';

      // Pick first non-"public" community, fall back to first
      const comm = ((communities as Record<string, string>[]).find(c => c['name'] !== 'public')
        ?? (communities as Record<string, string>[])[0]) ?? {};
      const community_name    = comm['name'] ?? 'public';
      const security          = comm['security'] ?? 'none';
      const auth_protocol     = comm['authentication-protocol'] ?? 'MD5';
      const priv_protocol     = comm['encryption-protocol'] ?? 'none';

      let version: 'v1' | 'v2c' | 'v3';
      if (security === 'authorized' || security === 'private') {
        version = 'v3';
      } else {
        version = trapVersion === '1' ? 'v1' : 'v2c';
      }

      return { enabled, contact, location, trap_target, community_name, version, auth_protocol, priv_protocol };
    } catch {
      return { enabled: false, contact: '', location: '', trap_target: '', community_name: 'public', version: 'v2c', auth_protocol: 'MD5', priv_protocol: 'none' };
    }
  }

  /**
   * Apply SNMP changes to this device, touching only the fields given.
   *
   * Used for fleet changes, so it must never write something the operator did
   * not choose. Two things it used to do:
   *   - required on/off, version and community on every call, so they were
   *     always written;
   *   - when no community matched the name, renamed the device's first one
   *     (often "public", possibly a community something else relies on).
   *     A community that doesn't exist is now added alongside the others.
   */
  async setSnmpConfig(config: {
    enabled?: boolean; contact?: string; location?: string; trap_target?: string;
    community_name?: string; version?: 'v1' | 'v2c' | 'v3';
    auth_protocol?: string; auth_password?: string;
    priv_protocol?: string; priv_password?: string;
  }): Promise<void> {
    // 1. Global settings
    const globalParams: Record<string, string> = {};
    if (typeof config.enabled === 'boolean') globalParams['enabled'] = config.enabled ? 'yes' : 'no';
    if (config.contact  !== undefined) globalParams['contact']      = config.contact;
    if (config.location !== undefined) globalParams['location']     = config.location;
    if (config.trap_target !== undefined) globalParams['trap-target'] = config.trap_target;
    if (config.version) globalParams['trap-version'] = config.version === 'v1' ? '1' : config.version === 'v3' ? '3' : '2';
    if (Object.keys(globalParams).length) await this.client.execute('/snmp/set', globalParams);

    // 2. The community (v1/v2c) or user (v3), only when one was named.
    const name = config.community_name?.trim();
    if (!name) return;

    const communityParams: Record<string, string> = { name };
    if (config.version === 'v3') {
      // A privacy protocol means encrypted SNMP, whether or not the password is
      // being changed. Deciding on the password alone downgraded an existing
      // encrypted setup to authentication-only whenever the form left it blank
      // to keep the current one (P2-13).
      const wantsPriv = !!config.priv_protocol && config.priv_protocol !== 'none';
      communityParams['security'] = wantsPriv ? 'private' : 'authorized';
      if (config.auth_protocol && config.auth_protocol !== 'none') {
        communityParams['authentication-protocol'] = config.auth_protocol;
        if (config.auth_password) communityParams['authentication-password'] = config.auth_password;
      }
      if (wantsPriv) {
        communityParams['encryption-protocol'] = config.priv_protocol!;
        if (config.priv_password) communityParams['encryption-password'] = config.priv_password;
      }
    } else if (config.version) {
      communityParams['security'] = 'none';
    }

    const communities = await this.client.execute('/snmp/community/print');
    const existing = communities.find((c) => c['name'] === name);
    if (existing?.['.id']) {
      const { name: _n, ...changes } = communityParams;
      void _n;
      if (Object.keys(changes).length) {
        await this.client.execute('/snmp/community/set', { '.id': existing['.id'], ...changes });
      }
    } else {
      await this.client.execute('/snmp/community/add', communityParams);
    }
  }

  // ─── Full config snapshot ─────────────────────────────────────────────────

  /** Compact summary of an .rsc change as added/removed line counts. */
  private static summarizeRscDiff(oldText: string, newText: string): string {
    const counts = (text: string): Map<string, number> => {
      const m = new Map<string, number>();
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (line) m.set(line, (m.get(line) ?? 0) + 1);
      }
      return m;
    };
    const oldC = counts(oldText);
    const newC = counts(newText);
    let added = 0;
    let removed = 0;
    for (const [line, n] of newC) added += Math.max(0, n - (oldC.get(line) ?? 0));
    for (const [line, n] of oldC) removed += Math.max(0, n - (newC.get(line) ?? 0));
    if (!added && !removed) return 'Settings modified';
    const parts: string[] = [];
    if (added) parts.push(`+${added}`);
    if (removed) parts.push(`−${removed}`);
    return `${parts.join(' / ')} line${added + removed === 1 ? '' : 's'}`;
  }

  /** Drop snapshots beyond the retention count, removing any linked .rsc backups too. */
  private async pruneConfigSnapshots(): Promise<void> {
    const retRow = await queryOne<{ value: number }>(
      `SELECT value FROM app_settings WHERE key = 'config_snapshot_retention'`
    );
    const retention = typeof retRow?.value === 'number' && retRow.value > 0 ? retRow.value : 30;

    const stale = await query<{ id: number; backup_id: number | null }>(
      `SELECT id, backup_id FROM device_configs
       WHERE device_id = $1 AND id NOT IN (
         SELECT id FROM device_configs WHERE device_id = $1 ORDER BY collected_at DESC LIMIT $2
       )`,
      [this.device.id, retention]
    );
    if (!stale.length) return;

    const backupService = new BackupService();
    for (const row of stale) {
      // Deleting the backup cascades to the device_configs row (FK ON DELETE CASCADE).
      if (row.backup_id) {
        await backupService.deleteBackup(row.backup_id).catch(() => { /* best-effort */ });
      }
    }
    // Remove any rows that had no linked backup (cascade only covers linked ones).
    await query(`DELETE FROM device_configs WHERE id = ANY($1::int[])`, [stale.map((r) => r.id)]);
  }

  /**
   * Capture a config snapshot from the device's `/export` .rsc — the canonical,
   * config-only, restorable representation. Deduplicates by content hash (no-op
   * when nothing changed), stores the .rsc as a linked backup so the snapshot is
   * restorable, and fires a `config_drift` alert when the config changed.
   * Returns true when a new snapshot row was created, false on dedup/failure.
   */
  /**
   * Take a config snapshot. 'unchanged' means the config matched the last
   * snapshot (and that snapshot has its restorable backup); 'repaired' that it
   * matched, but the backup missing from it was made now; 'failed' carries why
   * (outside review C10: a failure used to read as "no changes").
   */
  async snapshotConfig(reason = 'sync'): Promise<
    { status: 'created' | 'unchanged' | 'repaired' } | { status: 'failed'; reason: string }
  > {
    try {
      const backupService = new BackupService();
      const device = this.device as unknown as import('../BackupService').BackupDevice;

      // The export runs over SSH, or over the API when SSH is off (#392, 7.13+);
      // without either there's no restorable snapshot to take.
      // Never with secrets: the snapshot text is stored in the database and
      // shown in Config History diffs (#172). v6 uses hide-sensitive for this.
      let rsc: string;
      let rscHasSecrets = false;
      try {
        ({ text: rsc, containsSecrets: rscHasSecrets } = await backupService.exportConfig(device));
      } catch (e) {
        console.warn(`[${this.device.name}] config snapshot skipped — /export failed: ${(e as Error).message}`);
        return { status: 'failed', reason: `the configuration export failed: ${(e as Error).message}` };
      }
      // Only when the version is unknown (not read yet); the next poll knows it.
      if (rscHasSecrets) {
        console.warn(`[${this.device.name}] config snapshot skipped — RouterOS version not known yet, so the export may hold secrets`);
        return { status: 'failed', reason: "the RouterOS version isn't known yet, so the export could contain secrets. Try again after the next poll" };
      }

      const text = normalizeExport(rsc);
      const hash = createHash('sha256').update(text).digest('hex');

      const latest = await queryOne<{ id: number; config_hash: string | null; config_text: string | null; backup_id: number | null }>(
        `SELECT id, config_hash, config_text, backup_id FROM device_configs
         WHERE device_id = $1 ORDER BY collected_at DESC LIMIT 1`,
        [this.device.id]
      );
      // Snapshots stored before #558 kept the v6 time stamp: compare without it,
      // and store the cleaned text so the next export matches it directly.
      if (latest?.config_text && latest.config_hash !== hash) {
        const cleaned = normalizeExport(latest.config_text);
        if (cleaned !== latest.config_text) {
          const cleanedHash = createHash('sha256').update(cleaned).digest('hex');
          await query(`UPDATE device_configs SET config_text = $2, config_hash = $3 WHERE id = $1`, [latest.id, cleaned, cleanedHash]);
          latest.config_text = cleaned;
          latest.config_hash = cleanedHash;
        }
      }

      // No change since the last snapshot. If that snapshot's backup failed
      // to save, it has nothing to roll back to; this export is the same
      // config, so it becomes that backup now (outside review C10).
      if (latest && latest.config_hash === hash) {
        if (latest.backup_id) {
          await this.markConfigChecked();
          return { status: 'unchanged' };
        }
        const repaired = await backupService.createBackupFromContent(
          device, rsc, `Config snapshot (${reason})`, 'config-snapshot', rscHasSecrets
        ).catch((e: Error) => {
          console.warn(`[${this.device.name}] snapshot backup still unavailable: ${e.message}`);
          return null;
        });
        if (!repaired) return { status: 'failed', reason: "the configuration hasn't changed, but its restorable backup couldn't be saved" };
        await query(`UPDATE device_configs SET backup_id = $2 WHERE id = $1 AND backup_id IS NULL`, [latest.id, repaired]);
        await this.markConfigChecked();
        return { status: 'repaired' };
      }

      const isFirst = !latest;
      const summary = isFirst
        ? 'Initial snapshot'
        : DeviceCollector.summarizeRscDiff(latest.config_text ?? '', text);

      // Persist the exact .rsc we just hashed as a restorable backup; the snapshot
      // and this backup are one artifact (FK cascade keeps them in lockstep).
      let backupId: number | null = null;
      try {
        backupId = await backupService.createBackupFromContent(
          device,
          rsc,
          `Config snapshot (${reason})`,
          'config-snapshot',
          rscHasSecrets
        );
      } catch (e) {
        console.warn(`[${this.device.name}] snapshot backup unavailable: ${(e as Error).message}`);
      }

      await query(
        `INSERT INTO device_configs (device_id, config_json, config_text, config_hash, change_summary, backup_id, contains_secrets)
         VALUES ($1, $2, $3, $4, $5, $6, false)`,
        [this.device.id, '{}', text, hash, summary, backupId]
      );

      await this.pruneConfigSnapshots();

      // Alert on drift — skip the very first snapshot (nothing to compare against).
      if (!isFirst) {
        // What changed, not only how many lines (#406). Snapshots hold no secrets
        // (an export with them isn't stored as text), so the diff is safe to send.
        const diff = unifiedDiff(latest.config_text ?? '', text, { maxLines: 60 });
        alertService.dispatch('config_drift', `Configuration changed on ${this.device.name}: ${summary}`, {
          deviceId: this.device.id,
          deviceName: this.device.name,
          // The message already says how many lines; the details are the diff.
          details: diff ? capText(diff, 3500) : summary,
        }).catch(() => { /* alerting is best-effort */ });
      }
      if (backupId === null) return { status: 'failed', reason: "the snapshot was stored, but its restorable backup couldn't be saved. The next snapshot retries it" };
      await this.markConfigChecked();
      return { status: 'created' };
    } catch (err) {
      console.error(`[${this.device.name}] Failed to save config:`, err);
      return { status: 'failed', reason: (err as Error).message };
    }
  }

  /**
   * The running configuration was just read and has a restorable backup.
   * The dashboard counts this as a fresh backup: an unchanged config stores no
   * new copy, so the newest one can be weeks old and still current (#377).
   */
  /** The log was read (#461). */
  private async markLogsRead(): Promise<void> {
    await query(`UPDATE devices SET logs_read_at = NOW() WHERE id = $1`, [this.device.id]).catch(() => {});
  }

  private async markConfigChecked(): Promise<void> {
    await query(`UPDATE devices SET config_checked_at = NOW() WHERE id = $1`, [this.device.id])
      .catch((e: Error) => console.warn(`[${this.device.name}] couldn't record the config check: ${e.message}`));
  }

  /** Back-compat entry point used by the full-sync flow. */
  async saveFullConfig(): Promise<void> {
    await this.snapshotConfig('full-sync');
  }

  /**
   * Read /system/health and store a verdict (#168). Returns the previous state
   * so the poller can alert on a change, or null if health could not be read,
   * in which case the stored verdict is left as it was.
   */
  async collectHealth(tempLimitC?: number): Promise<{
    prevStatus: string | null;
    prevItems: string[];
    verdict: HealthVerdict;
  } | null> {
    let rows: Record<string, string>[];
    try {
      rows = (await this.client.execute('/system/health/print')) as Record<string, string>[];
    } catch {
      return null;
    }
    const [prev] = await query<{ health_status: string | null; health_issues: { issues?: HealthIssue[] } | null; health_ignored: string[] | null }>(
      `SELECT health_status, health_issues, health_ignored FROM devices WHERE id = $1`, [this.device.id]
    );
    const verdict = evaluateHealth(normalizeHealth(rows), { tempLimitC, ignored: prev?.health_ignored ?? [] });
    // Temperatures over time (#402), from the same read.
    const temps = temperatures(rows);
    if (temps) {
      const p = new Point('health_temps').tag('device_id', String(this.device.id)).timestamp(new Date());
      for (const [k, v] of Object.entries(temps)) p.floatField(k, v);
      getWriteApi().writePoint(p);
    }
    await query(
      `UPDATE devices SET health_status = $2, health_issues = $3, health_checked_at = NOW() WHERE id = $1`,
      [this.device.id, verdict.status, JSON.stringify({ issues: verdict.issues, ignored: verdict.ignored })]
    );
    return {
      prevStatus: prev?.health_status ?? null,
      prevItems: (prev?.health_issues?.issues ?? []).map((i) => i.item),
      verdict,
    };
  }

  async updateDeviceStatus(status: string): Promise<void> {
    await query(
      `UPDATE devices SET status = $1::varchar, last_seen = NOW(), updated_at = NOW(),
         force_add_pending = CASE WHEN $1::varchar = 'online' THEN FALSE ELSE force_add_pending END
       WHERE id = $2`,
      [status, this.device.id]
    );
  }

  // ─── CAPsMAN ──────────────────────────────────────────────────────────────
  /**
   * Split this device's physical radios into ones we may configure locally and ones
   * a CAPsMAN controller owns.
   *
   * Writing to a provisioned radio does not reliably take effect: the change is
   * either rejected or silently replaced the next time the controller provisions the
   * CAP, while the API reports success. Callers use this to skip those radios and
   * say so rather than claim a change that will not survive.
   */
  async partitionRadios(): Promise<{ local: Record<string, string>[]; capsmanOwned: string[] }> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') return { local: [], capsmanOwned: [] };

    const raw = pkg === 'wifi'
      ? await this.client.execute('/interface/wifi/print', { detail: '' }).catch(() => [] as Record<string, string>[])
      : await this.client.execute('/interface/wireless/print', { detail: '' }).catch(() => [] as Record<string, string>[]);

    const physicals = raw.filter((r) => !r['master-interface'] && r['name']);
    const role = await this.detectWifiRole();
    if (pkg !== 'wifi') {
      // A legacy CAP hands the radios in /interface/wireless/cap to its
      // controller. A virtual AP made on one of those stays disabled (#517).
      const owned = new Set(this.legacyCapIfaces);
      return {
        local: physicals.filter((r) => !owned.has(r['name'])),
        capsmanOwned: physicals.map((r) => r['name']).filter((n) => owned.has(n)),
      };
    }
    const owned = physicals.filter((r) => isCapsmanManaged(r, role));
    return {
      local: physicals.filter((r) => !isCapsmanManaged(r, role)),
      capsmanOwned: owned.map((r) => r['name']).filter(Boolean),
    };
  }

  /**
   * Refuse a local edit to an interface a controller owns.
   *
   * RouterOS will not let a provisioned interface be changed or removed locally, and
   * where it appears to accept one the controller undoes it. Failing here with an
   * explanation beats reporting success for a change that never happened — which is
   * what the delete path did, removing the cached row while the interface stayed.
   */
  async assertNotCapsmanManaged(interfaceName: string): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg !== 'wifi') return;
    const role = await this.detectWifiRole();
    if (role !== 'cap' && role !== 'controller_cap') return;

    const rows = await this.client.execute('/interface/wifi/print', { detail: '' })
      .catch(() => [] as Record<string, string>[]);
    const row = rows.find((r) => r['name'] === interfaceName);
    if (!row || !isCapsmanManaged(row, role)) return;

    const status = parseCapsmanStatus(row);
    throw new Error(
      `${interfaceName} is provisioned by CAPsMAN`
      + (status?.controllerMac ? ` from controller ${status.controllerMac}` : '')
      + `, so it cannot be changed on this device. Edit it in the controller's configuration `
      + `instead — a local change would be discarded the next time the CAP is provisioned.`
    );
  }



  private wifiRoleCache: WifiRole | null = null;
  /** Set when the last role check didn't get an answer from every read. */
  private wifiRoleUncertain = false;

  /**
   * Is this device a CAPsMAN controller, a CAP, both, or neither?
   *
   * Read from the two feature toggles rather than inferred from missing data — an
   * AP whose SSID is blank because the controller owns it looks identical to one
   * that is simply unconfigured, and only this tells them apart.
   */
  async detectWifiRole(): Promise<WifiRole> {
    if (this.wifiRoleCache !== null) return this.wifiRoleCache;
    this.wifiRoleHeld = false;
    const role = await this.readWifiRole();
    if (this.wifiRoleUncertain) return role;

    // A change to a recorded role waits for a second check that agrees (#365).
    // Until then the device keeps the role it had, and its radios and CAPsMAN
    // inventory are left as they are. A role found where none was recorded
    // ('none' or never checked) is taken at once: finding one takes real data.
    const d = this.device as unknown as { id: number; wifi_role?: string | null; capsman_flavor?: string | null };
    const recorded = (d.wifi_role ?? null) as WifiRole | null;
    if (recorded !== null && recorded !== 'none' && role !== recorded && pendingWifiRole.get(d.id) !== role) {
      pendingWifiRole.set(d.id, role);
      this.wifiRoleHeld = true;
      this.wifiRoleUncertain = true;
      this.capsmanFlavor = (d.capsman_flavor ?? null) as 'wifi' | 'legacy' | 'both' | null;
      this.wifiRoleCache = recorded;
      return recorded;
    }
    pendingWifiRole.delete(d.id);
    this.wifiRoleCache = role;
    return role;
  }

  /** Set when the role read differs from the recorded one and waits for a second look. */
  private wifiRoleHeld = false;

  /** The role from the device's own menus, without the hold above. */
  private async readWifiRole(): Promise<WifiRole> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') {
      // Both menus failing to answer isn't "no wireless" (#365).
      this.wifiRoleUncertain = this.wifiPackageUncertain;
      return 'none';
    }

    // The device saying the menu doesn't exist means "not configured here"; a
    // timeout, or any other trap ("interrupted"), says nothing. If a read didn't
    // get an answer the role is a guess, and nothing may be deleted on the
    // strength of it (P2-21, #365).
    const absentOrUnknown = (err: unknown): null => {
      if (!isNoSuchCommand(err)) this.wifiRoleUncertain = true;
      return null;
    };
    // A package guessed from a read that timed out makes the role a guess too.
    this.wifiRoleUncertain = this.wifiPackageUncertain;
    // Legacy CAPsMAN (#250) comes with the wireless package: /caps-man on a
    // controller (a CHR can carry it alongside the wifi package), and
    // /interface/wireless/cap on an access point that is one of its CAPs.
    const [capsman, cap, ifaces, legacyMgr, legacyCap] = await Promise.all([
      pkg === 'wifi' ? this.client.execute('/interface/wifi/capsman/print').catch(absentOrUnknown) : Promise.resolve(null),
      pkg === 'wifi' ? this.client.execute('/interface/wifi/cap/print').catch(absentOrUnknown) : Promise.resolve(null),
      // Both packages: whether the device really has radios. The wireless
      // package is installed on many RouterOS 6 routers that have none.
      this.client.execute(pkg === 'wifi' ? '/interface/wifi/print' : '/interface/wireless/print').catch(absentOrUnknown),
      this.client.execute('/caps-man/manager/print').catch(absentOrUnknown),
      pkg === 'wireless' ? this.client.execute('/interface/wireless/cap/print').catch(absentOrUnknown) : Promise.resolve(null),
    ]);
    const newController = !!capsman?.some((r) => r['enabled'] === 'true' || r['enabled'] === 'yes');
    const legacyController = legacyManagerEnabled(legacyMgr);
    // Both can be on at once: a CHR serving newer APs and legacy ones (#250).
    this.capsmanFlavor = newController && legacyController ? 'both'
      : newController ? 'wifi' : legacyController ? 'legacy' : null;
    this.legacyCapIfaces = legacyCapInterfaces(legacyCap);
    // A controller's own radios (#438). The wifi interface list includes every
    // CAP's, so the radios marked local say; the legacy wireless list is only
    // the device's own. Unknown (an older build without the radio menu) keeps
    // the controller as it was classified before.
    let ownRadios: boolean | undefined;
    if (newController && pkg === 'wifi') {
      const radios = await this.client.execute('/interface/wifi/radio/print').catch(() => null);
      if (radios) ownRadios = radios.some((r) => r['local'] === 'true' || r['local'] === 'yes');
    } else if (legacyController && pkg === 'wireless') {
      ownRadios = (ifaces ?? []).length > 0;
    }
    const role = classifyWifiRole(
      newController || legacyController ? [{ enabled: 'yes' }] : capsman,
      this.legacyCapIfaces.length > 0 ? [{ enabled: 'yes' }] : cap,
      (ifaces ?? []).length > 0,
      ownRadios,
    );
    return role;
  }

  /** Which CAPsMAN this device runs as a controller, set by detectWifiRole. */
  private capsmanFlavor: 'wifi' | 'legacy' | 'both' | null = null;
  /** Interfaces this device hands to a legacy controller, when it is a legacy CAP (#250). */
  private legacyCapIfaces: string[] = [];

  /**
   * The SSID a legacy controller put on the air for each interface this device
   * hands it, by MAC: the interface's own SSID no longer applies (#250, #447).
   * Call after detectWifiRole.
   */
  private async legacyControllerSsids(wlans: Record<string, string>[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (this.legacyCapIfaces.length === 0) return out;
    const macs = wlans.filter((w) => this.legacyCapIfaces.includes(w['name']))
      .map((w) => (w['mac-address'] || '').toUpperCase()).filter(Boolean);
    if (macs.length === 0) return out;
    const rows = await query<{ radio_mac: string; ssid: string | null }>(
      `SELECT DISTINCT ON (radio_mac) radio_mac, ssid FROM capsman_radios
        WHERE radio_mac = ANY($1::text[]) AND ssid IS NOT NULL ORDER BY radio_mac, updated_at DESC`,
      [macs]
    ).catch(() => []);
    for (const r of rows) out.set(r.radio_mac, r.ssid as string);
    return out;
  }

  /**
   * Controller-side inventory: the radios it manages, the named configurations, and
   * the provisioning rules binding them together.
   *
   * Remote radios are attributed to managed devices by MAC. That is a hardware
   * identity and therefore globally unique, so unlike an address it cannot mean two
   * different devices in two different segments — the failure that made topology
   * unreliable before v0.20.1.
   */
  async collectCapsman(): Promise<void> {
    try {
      const role = await this.detectWifiRole();
      // The role read differently this time: leave the inventory until the
      // next check says whether it really changed (#365).
      if (this.wifiRoleHeld) return;
      if (role !== 'controller' && role !== 'controller_cap') {
        // Couldn't tell: keep the inventory rather than wipe it on a timeout.
        if (this.wifiRoleUncertain) return;
        // Not a controller: clear any inventory left from when it was one.
        await query(`DELETE FROM capsman_radios WHERE controller_device_id = $1`, [this.device.id]);
        await query(`DELETE FROM capsman_configurations WHERE controller_device_id = $1`, [this.device.id]);
        await query(`DELETE FROM capsman_provisioning WHERE controller_device_id = $1`, [this.device.id]);
        return;
      }
      // Each CAPsMAN in use is read and stored; what no longer exists is removed
      // afterwards, against what both found. Removing per CAPsMAN deleted the
      // other one's radios when a controller ran both (#250). Anything that
      // couldn't be read stops the removal, so a timeout never wipes inventory.
      const parts: CapsmanInventory[] = [];
      if (this.capsmanFlavor !== 'legacy') parts.push(await this.collectWifiCapsman());
      if (this.capsmanFlavor === 'legacy' || this.capsmanFlavor === 'both') parts.push(await this.collectLegacyCapsman());
      await this.pruneCapsman(parts);
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect CAPsMAN data:`, (err as Error).message);
    }
  }

  /** The newer CAPsMAN (/interface/wifi/capsman). */
  private async collectWifiCapsman(): Promise<CapsmanInventory> {
      const [radioRows, configRows, provRows, ifaceRows, regRows] = await Promise.all([
        this.client.execute('/interface/wifi/radio/print').catch(() => null),
        this.client.execute('/interface/wifi/configuration/print', { detail: '' }).catch(() => null),
        this.client.execute('/interface/wifi/provisioning/print', { detail: '' }).catch(() => null),
        // `detail` is required: master-interface, which links a virtual AP to its
        // radio, is absent from the plain listing.
        this.client.execute('/interface/wifi/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
        this.client.execute('/interface/wifi/registration-table/print').catch(() => [] as Record<string, string>[]),
      ]);

      // Clients register on the virtual AP, not the physical radio, so monitor's
      // registered-peers reads zero on a busy access point. Count from the
      // registration table and attribute each entry to its owning radio instead.
      const clientCounts = clientsPerRadio(ifaceRows, regRows);

      // Fleet-wide MAC → device index, including a five-octet prefix key because a
      // radio MAC often differs from the interface MAC in the final octet only.
      const macRows = await query<{ device_id: number; mac_address: string }>(
        `SELECT device_id, mac_address FROM interfaces WHERE mac_address IS NOT NULL
         UNION
         SELECT device_id, mac_address FROM wireless_interfaces WHERE mac_address IS NOT NULL`
      ).catch(() => []);
      const macIndex = buildMacIndex(macRows);

      let radiosSeen: string[] | null = null;
      if (radioRows !== null) {
        const radios = normalizeRadios(radioRows);

        // `current-channels` from /interface/wifi/radio lists every channel the
        // radio *supports* — kilobytes of text on a multi-band radio — not the one
        // it is on. Monitor reports the operating channel, and it carries the peer
        // counts too, which under CAPsMAN only the controller knows: the CAP's own
        // registration table is empty when traffic is processed centrally.
        const live = new Map<string, ReturnType<typeof parseRadioMonitor>>();
        await Promise.all(radios.map(async (radio) => {
          const iface = radio.interfaceName;
          if (!iface) return;
          const mon = await this.client
            .execute('/interface/wifi/monitor', { '.id': iface, once: '' })
            .catch(() => [] as Record<string, string>[]);
          live.set(iface, parseRadioMonitor(mon[0]));
        }));

        // The controller mirrors each CAP interface locally, which is also where the
        // provisioned SSID is visible — the CAP's own row has none.
        const ssidByRadioMac = new Map<string, string>();
        for (const iface of ifaceRows) {
          const mac = (iface['radio-mac'] || '').toUpperCase();
          const ssid = iface['configuration.ssid'] || iface['ssid'];
          if (mac && ssid && !ssidByRadioMac.has(mac)) ssidByRadioMac.set(mac, ssid);
        }

        const attributed = new Map(
          matchRadiosToDevices(radios, macIndex, this.device.id)
            .map((m) => [m.radio.radioMac ?? '', m.deviceId])
        );

        const seen: string[] = [];
        for (const radio of radios) {
          if (!radio.radioMac) continue;
          seen.push(radio.radioMac);
          const capInfo = parseCapStatus(radio.raw);
          const st = radio.interfaceName ? live.get(radio.interfaceName) : undefined;
          const matched = attributed.get(radio.radioMac) ?? null;

          await query(
            `INSERT INTO capsman_radios
               (controller_device_id, radio_mac, interface_name, local, hw_type,
                current_channel, remote_cap_name, matched_device_id, config_json,
                state, registered_peers, authorized_peers, tx_power, ssid, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
             ON CONFLICT (controller_device_id, radio_mac) DO UPDATE SET
               interface_name=$3, local=$4, hw_type=$5, current_channel=$6,
               remote_cap_name=$7, matched_device_id=$8, config_json=$9,
               state=$10, registered_peers=$11, authorized_peers=$12, tx_power=$13,
               ssid=$14, updated_at=NOW()`,
            [
              this.device.id, radio.radioMac, radio.interfaceName, radio.local,
              radio.hwType, st?.channel ?? null,
              capInfo?.capMac ?? radio.raw['name'] ?? null,
              matched, JSON.stringify(radio.raw),
              st?.state ?? null,
              clientCounts.get(radio.radioMac) ?? st?.registeredPeers ?? null,
              st?.authorizedPeers ?? null, st?.txPower ?? null,
              ssidByRadioMac.get(radio.radioMac) ?? null,
            ]
          );
        }
        radiosSeen = seen;
      }

      return {
        radios: radiosSeen,
        configurations: configRows !== null ? await this.storeCapsmanConfigurations(configRows) : null,
        provisioning: provRows !== null ? await this.storeCapsmanProvisioning(provRows, '') : null,
      };
  }


  /**
   * Legacy CAPsMAN controller (#250): its radios, configurations and
   * provisioning, stored in the same tables as the newer CAPsMAN so the Wireless
   * pages need no second code path. Every radio lives on a CAP, and is matched
   * to the managed device carrying its MAC.
   */
  private async collectLegacyCapsman(): Promise<CapsmanInventory> {
    const failed = () => null;
    const [ifaceRows, radioRows, capRows, configRows, provRows, regRows] = await Promise.all([
      this.client.execute('/caps-man/interface/print', { detail: '' }).catch(failed),
      this.client.execute('/caps-man/radio/print').catch(failed),
      this.client.execute('/caps-man/remote-cap/print').catch(failed),
      this.client.execute('/caps-man/configuration/print', { detail: '' }).catch(failed),
      this.client.execute('/caps-man/provisioning/print', { detail: '' }).catch(failed),
      this.client.execute('/caps-man/registration-table/print').catch(failed),
    ]);

    let radiosSeen: string[] | null = null;
    if (ifaceRows !== null) {
      const radios = legacyRadios(ifaceRows, radioRows, capRows, configRows, regRows);
      const macRows = await query<{ device_id: number; mac_address: string }>(
        `SELECT device_id, mac_address FROM interfaces WHERE mac_address IS NOT NULL
         UNION
         SELECT device_id, mac_address FROM wireless_interfaces WHERE mac_address IS NOT NULL`
      ).catch(() => []);
      const macIndex = buildMacIndex(macRows);
      const seen: string[] = [];
      for (const r of radios) {
        seen.push(r.radioMac);
        // The controller's own radios, through its own CAP, are its own (#447).
        const match = matchLegacyRadio(r.radioMac, macIndex, this.device.id);
        await query(
          `INSERT INTO capsman_radios
             (controller_device_id, radio_mac, interface_name, local, hw_type,
              current_channel, remote_cap_name, matched_device_id, config_json,
              state, registered_peers, authorized_peers, tx_power, ssid, updated_at)
           VALUES ($1,$2,$3,$13,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
           ON CONFLICT (controller_device_id, radio_mac) DO UPDATE SET
             interface_name=$3, local=$13, hw_type=NULL, current_channel=$4,
             remote_cap_name=$5, matched_device_id=$6, config_json=$7,
             state=$8, registered_peers=$9, authorized_peers=$10, tx_power=$11,
             ssid=$12, updated_at=NOW()`,
          [
            this.device.id, r.radioMac, r.interfaceName, r.channel, r.capIdentity,
            match.deviceId,
            JSON.stringify(r.raw), r.state, r.registeredPeers, r.authorizedPeers, r.txPower, r.ssid,
            match.local,
          ]
        );
      }
      radiosSeen = seen;
    }
    return {
      radios: radiosSeen,
      configurations: configRows !== null ? await this.storeCapsmanConfigurations(configRows) : null,
      // Rule ids restart at *1 in each menu tree, so the legacy ones are kept
      // apart with a prefix.
      provisioning: provRows !== null ? await this.storeCapsmanProvisioning(provRows, 'legacy:') : null,
    };
  }

  /** Remove what no CAPsMAN reported any more, unless a read failed. */
  private async pruneCapsman(parts: CapsmanInventory[]): Promise<void> {
    const all = <K extends keyof CapsmanInventory>(k: K): string[] | null =>
      parts.some((p) => p[k] === null) ? null : parts.flatMap((p) => p[k] as string[]);
    const radios = all('radios');
    if (radios) await query(
      `DELETE FROM capsman_radios WHERE controller_device_id = $1 AND NOT (radio_mac = ANY($2::text[]))`,
      [this.device.id, radios]);
    const configs = all('configurations');
    if (configs) await query(
      `DELETE FROM capsman_configurations WHERE controller_device_id = $1 AND NOT (name = ANY($2::text[]))`,
      [this.device.id, configs]);
    const prov = all('provisioning');
    if (prov) await query(
      `DELETE FROM capsman_provisioning WHERE controller_device_id = $1 AND NOT (ros_id = ANY($2::text[]))`,
      [this.device.id, prov]);
  }

  /** Named CAPsMAN configurations, from either CAPsMAN (same field names). */
  private async storeCapsmanConfigurations(configRows: Record<string, string>[]): Promise<string[]> {
      const seen: string[] = [];
      for (const cfg of configRows) {
        const name = cfg['name'];
        if (!name) continue;
        seen.push(name);
        await query(
          `INSERT INTO capsman_configurations
             (controller_device_id, name, ssid, mode, band, security, authentication_types, config_json, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
           ON CONFLICT (controller_device_id, name) DO UPDATE SET
             ssid=$3, mode=$4, band=$5, security=$6, authentication_types=$7,
             config_json=$8, updated_at=NOW()`,
          [
            this.device.id, name,
            cfg['ssid'] ?? null,
            cfg['mode'] ?? null,
            cfg['channel.band'] ?? cfg['band'] ?? null,
            cfg['security'] ?? null,
            cfg['security.authentication-types'] ?? null,
            JSON.stringify(cfg),
          ]
        );
      }
      return seen;
  }

  /** Provisioning rules, from either CAPsMAN (same field names). */
  private async storeCapsmanProvisioning(provRows: Record<string, string>[], idPrefix: string): Promise<string[]> {
      const seen: string[] = [];
      for (const prov of provRows) {
        const rosId = prov['.id'] ? `${idPrefix}${prov['.id']}` : '';
        if (!rosId) continue;
        seen.push(rosId);
        await query(
          `INSERT INTO capsman_provisioning
             (controller_device_id, ros_id, action, master_configuration, slave_configurations,
              radio_mac, comment, disabled, config_json, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
           ON CONFLICT (controller_device_id, ros_id) DO UPDATE SET
             action=$3, master_configuration=$4, slave_configurations=$5, radio_mac=$6,
             comment=$7, disabled=$8, config_json=$9, updated_at=NOW()`,
          [
            this.device.id, rosId,
            prov['action'] ?? null,
            prov['master-configuration'] ?? null,
            prov['slave-configurations'] ?? null,
            (prov['radio-mac'] || '').toUpperCase() || null,
            prov['comment'] ?? null,
            prov['disabled'] === 'true',
            JSON.stringify(prov),
          ]
        );
      }
      return seen;
  }

  // ─── Wifi package detection ───────────────────────────────────────────────

  private wifiPackageCache: 'wifi' | 'wireless' | 'none' | null = null;
  /** Set when a package read failed without the device refusing it (a timeout). */
  private wifiPackageUncertain = false;

  async detectWifiPackage(): Promise<'wifi' | 'wireless' | 'none'> {
    if (this.wifiPackageCache !== null) return this.wifiPackageCache;
    // Both menus, because the wifi one answers on every RouterOS 7.13+ device
    // (CAPsMAN is built in) even when the radios are on the legacy wireless
    // package, as on a hAP ac². See chooseWifiPackage.
    //
    // "No such menu" is an answer; a timeout, or any other trap, isn't. A wifi
    // menu that failed made a RouterOS 7 controller look like a router with no
    // wireless, and the 'none' was recorded and never checked again (#365).
    let uncertain = false;
    const read = (cmd: string) => this.client.execute(cmd).catch((err: unknown) => {
      if (!isNoSuchCommand(err)) uncertain = true;
      return null;
    });
    const [wifi, wireless] = await Promise.all([read('/interface/wifi/print'), read('/interface/wireless/print')]);
    const pkg = chooseWifiPackage(wifi?.length ?? null, wireless?.length ?? null);
    this.wifiPackageUncertain = uncertain;
    if (!uncertain) this.wifiPackageCache = pkg;
    return pkg;
  }

  // Normalize RouterOS 7 wifi package dot-notation fields to flat keys
  private normalizeWifiInterface(raw: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = { ...raw };
    if (raw['configuration.ssid']               !== undefined) out['ssid']                  = raw['configuration.ssid'];
    if (raw['configuration.mode']               !== undefined) out['mode']                  = raw['configuration.mode'];
    if (raw['channel.band']                     !== undefined) out['band']                  = raw['channel.band'];
    if (raw['channel.frequency']                !== undefined) out['frequency']             = raw['channel.frequency'];
    if (raw['channel.width']                    !== undefined) out['channel-width']         = raw['channel.width'];
    if (raw['security.authentication-types']    !== undefined) out['authentication-types']  = raw['security.authentication-types'];
    if (raw['security.passphrase']              !== undefined) out['passphrase']            = raw['security.passphrase'];
    if (raw['security.encryption']              !== undefined) out['encryption']            = raw['security.encryption'];
    // The radio's own settings, so the Radios tab shows them, not defaults.
    if (raw['configuration.country']            !== undefined) out['country']               = raw['configuration.country'];
    if (raw['configuration.tx-power']           !== undefined) out['tx-power']              = raw['configuration.tx-power'];
    if (raw['configuration.antenna-gain']       !== undefined) out['antenna-gain']          = raw['configuration.antenna-gain'];
    if (raw['configuration.installation']       !== undefined) out['installation']          = raw['configuration.installation'];
    // Whether it's on the air: "inactive" false. The wifi package's own
    // "running" is only true while a client is connected (#634), so an idle
    // radio read as "Enabled, not running".
    if (raw['inactive'] !== undefined) {
      out['running'] = raw['inactive'] === 'false' ? 'true' : 'false';
    }
    return out;
  }

  // ─── Wireless Interfaces → Postgres ───────────────────────────────────────

  async collectWirelessInterfaces(): Promise<void> {
    try {
      const pkg = await this.detectWifiPackage();

      // Recorded per device so the UI can explain a blank SSID as delegation to a
      // controller rather than leaving it looking like an unconfigured radio.
      const role = await this.detectWifiRole();
      // The role read differently from the recorded one: keep the device's
      // radios as they are until the next check agrees (#365).
      if (this.wifiRoleHeld) return;
      // The package is recorded alongside the role because TX-retry data only
      // exists on the legacy 'wireless' driver, and a panel that can never have
      // data on this fleet should not occupy space (issue #96). A role that is
      // only a guess (a read timed out) isn't recorded. Recorded even with no
      // wireless package, so the device isn't probed again on every poll.
      if (!this.wifiRoleUncertain) {
        await query(
          `UPDATE devices SET wifi_role = $2, wifi_package = $3, capsman_flavor = $4, wifi_role_probe = $5,
                              wifi_role_checked_at = NOW() WHERE id = $1`,
          [this.device.id, role, pkg, this.capsmanFlavor, WIFI_ROLE_PROBE]
        ).catch(() => { /* advisory; never fail collection over it */ });
      }
      if (pkg === 'none') return;

      // null = the fetch itself failed. Distinguished from an empty list (device
      // genuinely has no wireless interfaces) so a transient API error can never
      // be mistaken for "everything was deleted" during the prune below.
      const rawList = pkg === 'wifi'
        ? await this.client.execute('/interface/wifi/print').catch(() => null)
        : await this.client.execute('/interface/wireless/print', { detail: '' }).catch(() => null);
      if (rawList === null) return;

      const wlans = pkg === 'wifi' ? rawList.map(r => this.normalizeWifiInterface(r)) : rawList;

      // New wifi package: the configured channel is usually "auto", so
      // /interface/wifi/print returns no frequency. Pull the live operating
      // channel from monitor for each physical radio; virtual APs inherit their
      // master's channel.
      const liveFreq: Record<string, number> = {};
      const liveWidth: Record<string, string> = {};
      if (pkg === 'wifi') {
        const physical = wlans.filter(w => w['name'] && !w['master-interface']);
        await Promise.all(physical.map(async (w) => {
          const rname = w['name'];
          try {
            const mon = await this.client.execute('/interface/wifi/monitor', { '.id': rname, once: '' });
            const parsed = parseWifiMonitorChannel(mon[0]?.['channel'] || '');
            if (parsed) { liveFreq[rname] = parsed.frequency; liveWidth[rname] = parsed.width; }
          } catch { /* ignore per-radio monitor failures */ }
        }));
      } else {
        // The legacy package prints the frequency as set, so a radio on "auto"
        // has no number there and was left out of Channel Usage (#706). One
        // still checking for radar, or off the air, reports no channel.
        const onAuto = wlans.filter(w => w['name'] && !w['master-interface'] && w['disabled'] !== 'true'
          && !/^\d+$/.test((w['frequency'] || '').trim()));
        await Promise.all(onAuto.map(async (w) => {
          const rname = w['name'];
          try {
            const mon = await this.client.execute('/interface/wireless/monitor', { numbers: rname, once: '' });
            const parsed = parseLegacyMonitorChannel(mon[0]?.['channel'] || '');
            if (parsed) { liveFreq[rname] = parsed.frequency; liveWidth[rname] = parsed.width; }
          } catch { /* ignore per-radio monitor failures */ }
        }));
      }

      // A legacy CAP keeps its old local settings on the interfaces it hands to
      // the controller, which no longer apply. The controller's view of the radio
      // (same MAC) has the SSID actually on the air (#250).
      const controllerSsid = await this.legacyControllerSsids(wlans);

      for (const wlan of wlans) {
        const name = wlan['name'];
        if (!name) continue;
        // A CAP holds no local configuration for provisioned interfaces, so the
        // status line is the only place an SSID or channel appears. Fall back to it
        // rather than storing nulls that render as an empty, broken-looking AP.
        const capsmanStatus = parseCapsmanStatus(wlan);
        // A legacy CAP names the interfaces it hands to its controller (#250).
        const managed = isCapsmanManaged(wlan, role) || this.legacyCapIfaces.includes(name);
        const master = wlan['master-interface'];
        const liveF = liveFreq[name] ?? (master ? liveFreq[master] : undefined);
        const liveW = liveWidth[name] ?? (master ? liveWidth[master] : undefined);
        const freq  = liveF ?? parseInt(wlan['frequency'] || '0', 10);
        const txPow = parseInt(wlan['tx-power'] || '0', 10);
        const gain  = parseInt(wlan['antenna-gain'] || '0', 10);
        // "channel: 5280/ax/eCee" — frequency first, then the PHY mode.
        const statusFreq = parseInt((capsmanStatus?.channel ?? '').split('/')[0] || '', 10);
        const effFreq = !isNaN(freq) && freq > 0
          ? freq
          : (!isNaN(statusFreq) && statusFreq > 0 ? statusFreq : freq);
        const bandStr = wlan['band']
          // A virtual AP made without a band of its own uses its radio's (Site Wi-Fi makes them so).
          || (master ? wlans.find((w) => w['name'] === master)?.['band'] : null)
          || (liveF ? bandPrefix(liveF) : null)
          || (!isNaN(statusFreq) && statusFreq > 0 ? bandPrefix(statusFreq) : null);
        const widthStr = wlan['channel-width'] || liveW || null;

        // Values cut to their columns, and one bad radio costs only itself (P2-20).
        try {
          await query(
            `INSERT INTO wireless_interfaces
              (device_id, name, ssid, mode, band, frequency, channel_width, tx_power,
               tx_power_mode, antenna_gain, country, installation, disabled, running,
               mac_address, security_profile, config_json, managed_by_capsman, radio_mac,
               capsman_controller_mac, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,NOW())
             ON CONFLICT (device_id, name) DO UPDATE SET
               ssid=$3, mode=$4, band=$5, frequency=$6, channel_width=$7, tx_power=$8,
               tx_power_mode=$9, antenna_gain=$10, country=$11, installation=$12,
               disabled=$13, running=$14, mac_address=$15, security_profile=$16,
               config_json=$17, managed_by_capsman=$18, radio_mac=$19,
               capsman_controller_mac=$20, updated_at=NOW()`,
            [
              this.device.id, fit(name, 50),
              fit(controllerSsid.get((wlan['mac-address'] || '').toUpperCase()) || wlan['ssid'] || capsmanStatus?.ssid || null, 100),
              fit(wlan['mode'] || capsmanStatus?.mode || null, 30),
              fit(bandStr || null, 50),
              !isNaN(effFreq) && effFreq > 0 ? effFreq : null,
              fit(widthStr, 30),
              !isNaN(txPow) && txPow > 0 ? txPow : null,
              fit(wlan['tx-power-mode'] || null, 30),
              !isNaN(gain) ? gain : null,
              fit(wlan['country'] || null, 50),
              fit(wlan['installation'] || 'indoor', 20),
              wlan['disabled'] === 'true',
              wlan['running'] === 'true',
              fit(wlan['mac-address'] || null, 17),
              fit(wlan['security-profile'] || null, 100),
              JSON.stringify(wlan),
              managed,
              fit((wlan['radio-mac'] || '').toUpperCase() || null, 17),
              fit(capsmanStatus?.controllerMac ?? null, 17),
            ]
          );
        } catch (err) {
          console.error(`[${this.device.name}] Skipped wireless interface ${name}:`, (err as Error).message);
        }
      }

      // Drop rows for interfaces that no longer exist on the device (e.g. a
      // virtual AP removed directly in WinBox/WebFig). Without this the upsert
      // above only ever adds, so deleted radios linger in the UI forever.
      const present = wlans.map((w) => fit(w['name'], 50)).filter(Boolean);
      await query(
        `DELETE FROM wireless_interfaces WHERE device_id = $1 AND NOT (name = ANY($2::text[]))`,
        [this.device.id, present]
      );
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect wireless interfaces:`, err);
    }
  }

  // ─── Wireless Stats → InfluxDB ────────────────────────────────────────────

  async collectWirelessStats(): Promise<void> {
    try {
      const pkg = await this.detectWifiPackage();
      if (pkg === 'none') return;

      const [rawList, regTable] = await Promise.all([
        pkg === 'wifi'
          ? this.client.execute('/interface/wifi/print').catch(() => [] as Record<string, string>[])
          : this.client.execute('/interface/wireless/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
        pkg === 'wifi'
          ? this.client.execute('/interface/wifi/registration-table/print').catch(() => [] as Record<string, string>[])
          : this.client.execute('/interface/wireless/registration-table/print').catch(() => [] as Record<string, string>[]),
      ]);

      const wlans = pkg === 'wifi' ? rawList.map(r => this.normalizeWifiInterface(r)) : rawList;
      if (wlans.length === 0) return;

      const clientsByIface: Record<string, number> = {};
      // Per-radio transmit link quality. Legacy "wireless" registration tables
      // expose tx-ccq (0-100, higher = better); we derive a retry % as 100-CCQ
      // and average it per radio. The new "wifi" package omits CCQ, so this is
      // simply left empty there (the quality panel shows a clean empty state).
      const ccqSumByIface: Record<string, number> = {};
      const ccqCountByIface: Record<string, number> = {};
      for (const r of regTable) {
        const iface = r['interface'];
        if (!iface) continue;
        clientsByIface[iface] = (clientsByIface[iface] || 0) + 1;
        const ccqRaw = r['tx-ccq'];
        if (ccqRaw != null && ccqRaw !== '') {
          const ccq = parseInt(ccqRaw, 10);
          if (!isNaN(ccq)) {
            ccqSumByIface[iface]   = (ccqSumByIface[iface]   || 0) + ccq;
            ccqCountByIface[iface] = (ccqCountByIface[iface] || 0) + 1;
          }
        }
      }

      const controllerPeers = await this.controllerRadioPeers(wlans);

      const writeApi = getWriteApi();
      for (const wlan of wlans) {
        const name = wlan['name'];
        if (!name || wlan['disabled'] === 'true') continue;
        const clientCount = radioClientCount(wlan, clientsByIface[name] || 0, controllerPeers);
        const noiseFloor  = parseInt(wlan['noise-floor'] || '0', 10);

        const point = new Point('wireless_stats')
          .tag('device_id', String(this.device.id))
          .tag('device_name', this.device.name)
          .tag('interface', name)
          .tag('ssid', wlan['ssid'] || name)
          .intField('registered_clients', clientCount)
          .timestamp(new Date());

        if (!isNaN(noiseFloor) && noiseFloor !== 0) {
          point.intField('noise_floor', noiseFloor);
        }
        writeApi.writePoint(point);

        // Per-radio TX retry % time series (only when CCQ data is available)
        const ccqCount = ccqCountByIface[name] || 0;
        if (ccqCount > 0) {
          const avgCcq = ccqSumByIface[name] / ccqCount;
          const retryPct = Math.max(0, Math.min(100, 100 - avgCcq));
          writeApi.writePoint(
            new Point('wireless_radio_quality')
              .tag('device_id', String(this.device.id))
              .tag('device_name', this.device.name)
              .tag('interface', name)
              .tag('band', rfBand(wlan['band'], parseInt(wlan['frequency'] || '0', 10)))
              .floatField('tx_retry_pct', Math.round(retryPct * 10) / 10)
              .intField('avg_ccq', Math.round(avgCcq))
              .timestamp(new Date())
          );
        }

        await query(
          `UPDATE wireless_interfaces SET registered_clients=$1, updated_at=NOW()
           WHERE device_id=$2 AND name=$3`,
          [clientCount, this.device.id, name]
        );
      }
      await writeApi.flush().catch((e) => console.error('InfluxDB flush error:', e));
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect wireless stats:`, err);
    }
  }

  /**
   * Clients per radio as a CAPsMAN controller counted them on its last poll,
   * by radio MAC (#504). Counts older than 15 minutes are left out, so a
   * controller that stopped polling doesn't hold a CAP's figure up.
   */
  private async controllerRadioPeers(wlans: Record<string, string>[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const macs = wlans.map((w) => (w['mac-address'] || '').toUpperCase()).filter(Boolean);
    if (macs.length === 0) return out;
    const rows = await query<{ radio_mac: string; registered_peers: number }>(
      `SELECT DISTINCT ON (radio_mac) radio_mac, registered_peers FROM capsman_radios
        WHERE radio_mac = ANY($1::text[]) AND registered_peers IS NOT NULL
          AND updated_at > NOW() - INTERVAL '15 minutes'
        ORDER BY radio_mac, updated_at DESC`,
      [macs]
    ).catch(() => []);
    for (const r of rows) out.set(r.radio_mac, Number(r.registered_peers));
    return out;
  }

  /** Remove stored security profiles that no longer exist on the device. */
  private async pruneSecurityProfiles(present: string[]): Promise<void> {
    await query(
      `DELETE FROM wireless_security_profiles WHERE device_id = $1 AND NOT (name = ANY($2::text[]))`,
      [this.device.id, present]
    );
  }

  // ─── Security Profiles → Postgres ─────────────────────────────────────────

  async collectSecurityProfiles(): Promise<void> {
    try {
      const pkg = await this.detectWifiPackage();
      if (pkg === 'none') return;

      if (pkg === 'wifi') {
        // Try named /interface/wifi/security profiles first.
        // Fall back to synthesizing from interface inline security.* fields if none exist.
        // null = fetch failed (leave existing rows alone); [] = genuinely none.
        const named = await this.client.execute('/interface/wifi/security/print').catch(() => null);
        if (named === null) return;

        let sourceList: Array<{ name: string; raw: Record<string, string> }>;
        if (named.length > 0) {
          sourceList = named.map(p => ({ name: p['name'], raw: p }));
        } else {
          const ifaceList = await this.client.execute('/interface/wifi/print').catch(() => null);
          if (ifaceList === null) return;
          sourceList = ifaceList
            .filter(r => r['security.authentication-types'] || r['security.passphrase'])
            .map(r => ({
              name: r['name'],
              raw: {
                'authentication-types': r['security.authentication-types'] || '',
                passphrase:             r['security.passphrase'] || '',
                encryption:             r['security.encryption'] || '',
                inline:                 'true',
              },
            }));
        }

        for (const { name, raw } of sourceList) {
          if (!name) continue;
          const authTypes = (raw['authentication-types'] || '').split(',').filter(Boolean);
          await query(
            `INSERT INTO wireless_security_profiles
              (device_id, name, mode, authentication_types, unicast_ciphers, group_ciphers,
               management_protection, config_json, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
             ON CONFLICT (device_id, name) DO UPDATE SET
               mode=$3, authentication_types=$4, unicast_ciphers=$5, group_ciphers=$6,
               management_protection=$7, config_json=$8, updated_at=NOW()`,
            [
              this.device.id, name,
              'dynamic-keys', authTypes, [], [], 'disabled',
              JSON.stringify(raw),
            ]
          );
        }
        await this.pruneSecurityProfiles(sourceList.map((s) => s.name).filter(Boolean));
        return;
      }

      // Legacy wireless package
      const profiles = await this.client
        .execute('/interface/wireless/security-profiles/print')
        .catch(() => null);
      if (profiles === null) return;

      for (const p of profiles) {
        const name = p['name'];
        if (!name) continue;
        const authTypes      = (p['authentication-types'] || '').split(',').filter(Boolean);
        const unicastCiphers = (p['unicast-ciphers'] || '').split(',').filter(Boolean);
        const groupCiphers   = (p['group-ciphers'] || '').split(',').filter(Boolean);

        await query(
          `INSERT INTO wireless_security_profiles
            (device_id, name, mode, authentication_types, unicast_ciphers, group_ciphers,
             management_protection, config_json, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
           ON CONFLICT (device_id, name) DO UPDATE SET
             mode=$3, authentication_types=$4, unicast_ciphers=$5, group_ciphers=$6,
             management_protection=$7, config_json=$8, updated_at=NOW()`,
          [
            this.device.id, name,
            p['mode'] || 'none',
            authTypes, unicastCiphers, groupCiphers,
            p['management-protection'] || 'disabled',
            JSON.stringify(p),
          ]
        );
      }
      await this.pruneSecurityProfiles(profiles.map((p) => p['name']).filter(Boolean));
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect security profiles:`, err);
    }
  }

  // ─── Wireless live-query helpers (for routes) ──────────────────────────────


  private translateToWifiParams(params: Record<string, string>): Record<string, string> {
    return translateToWifiParams(params);
  }

  // ─── Bridge helpers ───────────────────────────────────────────────────────

  async getBridges(): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/bridge/print').catch(() => []);
  }

  async getInterfacesLive(): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/print').catch(() => []);
  }

  async getBridgePorts(): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/bridge/port/print').catch(() => []);
  }

  /**
   * Add, update, or remove a bridge port membership for a wifi interface.
   * Pass bridge=null to remove the interface from any bridge it's in.
   */
  async setInterfaceBridge(
    ifaceName: string,
    bridge: string | null,
    pvid?: number,
  ): Promise<void> {
    const ports = await this.getBridgePorts();
    const existing = ports.find(p => p['interface'] === ifaceName);

    if (!bridge) {
      if (existing) {
        await this.client.execute('/interface/bridge/port/remove', { '.id': existing['.id'] });
      }
      return;
    }

    const extra: Record<string, string> = {};
    if (pvid !== undefined && pvid > 0) extra['pvid'] = String(pvid);

    if (existing) {
      await this.client.execute('/interface/bridge/port/set', {
        '.id': existing['.id'], bridge, ...extra,
      });
    } else {
      await this.client.execute('/interface/bridge/port/add', {
        interface: ifaceName, bridge, ...extra,
      });
    }
  }

  // ─── Bridge membership for any port (#258) ─────────────────────────────────

  /**
   * Everything the bridge-port checks read, in one round of queries, asking
   * only for the properties they use. A full print of every port and
   * interface, status and counters included, took a CRS112 nine seconds
   * (#258). The VLAN-interface and DHCP-server tables only matter for
   * deleting a bridge.
   */
  async readBridgeState(opts: { forDelete?: boolean } = {}): Promise<BridgeState> {
    const none = [] as Record<string, string>[];
    const pl = (props: string) => ({ '.proplist': props });
    const [bridgePorts, interfaces, bridgeVlans, addresses, dhcpClients, vlanInterfaces, dhcpServers] = await Promise.all([
      this.client.execute('/interface/bridge/port/print', pl('.id,interface,bridge,dynamic,hw-offload')),
      this.client.execute('/interface/print', pl('.id,name,type,slave')),
      this.client.execute('/interface/bridge/vlan/print', pl('.id,bridge,vlan-ids,tagged,untagged,dynamic')),
      this.client.execute('/ip/address/print', pl('.id,address,interface,dynamic')),
      this.client.execute('/ip/dhcp-client/print', pl('.id,interface')).catch(() => none),
      opts.forDelete ? this.client.execute('/interface/vlan/print', pl('.id,name,interface')).catch(() => none) : none,
      opts.forDelete ? this.client.execute('/ip/dhcp-server/print', pl('.id,name,interface')).catch(() => none) : none,
    ]);
    return { bridgePorts, interfaces, bridgeVlans, addresses, dhcpClients, vlanInterfaces, dhcpServers };
  }

  /**
   * Move ports into a bridge, optionally creating it, or out of any bridge.
   * Planned afresh from the device's state (see planBridgePortMove). Returns
   * whether each moved port ended up hardware switched, read back from the
   * device: most switch chips offload one bridge only.
   */
  async moveBridgePorts(ports: string[], target: string | null, opts: {
    create?: boolean;
    /**
     * The state the route already read for its checks. The device lock keeps
     * other writes out in between, and reading it again cost a slow switch
     * another eight seconds (#258).
     */
    state?: BridgeState;
  } = {}): Promise<{
    moved: string[]; unchanged: string[]; created: boolean; offload: Record<string, boolean>;
    /** Hardware switching was expected but not yet reported; the flag may still change. */
    offloadPending: boolean;
  }> {
    const state = opts.state ?? await this.readBridgeState();
    const planned = planBridgePortMove({
      ports, target, createTarget: opts.create,
      bridgePorts: state.bridgePorts, interfaces: state.interfaces, bridgeVlans: state.bridgeVlans,
    });
    if (!planned.ok) throw new Error(planned.error);
    const { plan } = planned;

    const done: string[] = [];
    const where = target ? `into ${target}` : 'out of their bridge';
    /** Something was written, so a later failure leaves a half-applied move. */
    let wrote = false;
    const fail = (step: string, err: unknown): never => {
      // No reply isn't "not applied": a lost reply on a write that was sent may
      // well have landed (a move that cuts the manager off succeeds on the
      // device and the answer never arrives), so only a clear rejection counts
      // as nothing written.
      throw stepFailure(err, wrote,
        `${step} failed: ${(err as Error).message}.`
        + (done.length ? ` Confirmed moved ${where}: ${done.join(', ')}.` : ' No port was confirmed moved.'));
    };

    if (plan.createBridge) {
      await this.client.execute('/interface/bridge/add', { name: plan.createBridge, 'protocol-mode': 'rstp' })
        .catch((e) => fail(`Creating bridge ${plan.createBridge}`, e));
      wrote = true;
    }
    // The old bridges stop listing the ports first: an entry naming a port
    // that has left is invalid, and would apply again if the port came back.
    for (const e of plan.vlanEdits) {
      await this.client.execute('/interface/bridge/vlan/set', {
        '.id': e.id, tagged: e.tagged.join(','), untagged: e.untagged.join(','),
      }).catch((err) => fail(`Removing the ports from VLAN ${e.vlanIds} on ${e.bridge}`, err));
      wrote = true;
    }
    for (const op of plan.ops) {
      try {
        if (op.action === 'remove') {
          await this.client.execute('/interface/bridge/port/remove', { '.id': op.id! });
        } else if (op.action === 'set') {
          // VLAN settings belonged to the old bridge.
          await this.client.execute('/interface/bridge/port/set', {
            '.id': op.id!, bridge: target!, pvid: '1', 'frame-types': 'admit-all',
          });
        } else {
          await this.client.execute('/interface/bridge/port/add', { interface: op.port, bridge: target! });
        }
        done.push(op.port);
        wrote = true;
      } catch (err) {
        fail(`Moving ${op.port}`, err);
      }
    }

    // The H flag appears a moment after the port joins, later on a slow
    // switch. Where hardware switching is expected (the bridge already has
    // offloaded ports), keep looking for a while; elsewhere one look, since
    // switch chips offload one bridge and the answer won't change. MikroTik
    // documents CRS1xx/2xx as offloading several, but a CRS112 on 7.24.5
    // didn't (#258), so they aren't assumed to.
    const offload: Record<string, boolean> = {};
    let offloadPending = false;
    if (target && done.length) {
      const expected = state.bridgePorts.some((p) => p['bridge'] === target && p['hw-offload'] === 'true');
      const deadline = Date.now() + (expected ? OFFLOAD_WAIT_MS : 0);
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const after = await this.client.execute('/interface/bridge/port/print', { '.proplist': 'interface,hw-offload' })
          .catch(() => [] as Record<string, string>[]);
        for (const port of done) {
          const row = after.find((p) => p['interface'] === port);
          if (row) offload[port] = row['hw-offload'] === 'true';
        }
        if (done.every((p) => offload[p]) || Date.now() >= deadline) break;
      }
      offloadPending = expected && done.some((p) => !offload[p]);
    }
    return { moved: done, unchanged: plan.unchanged, created: !!plan.createBridge, offload, offloadPending };
  }

  /** Delete a bridge that has no ports, addresses, VLAN interfaces or DHCP server. */
  async deleteBridge(name: string, opts: { state?: BridgeState } = {}): Promise<void> {
    const state = opts.state ?? await this.readBridgeState({ forDelete: true });
    const bridge = state.interfaces.find((i) => i['name'] === name && i['type'] === 'bridge');
    if (!bridge) throw new Error(`There is no bridge called ${name} on this device.`);
    const refusal = bridgeDeleteRefusal(name, state);
    if (refusal) throw new Error(refusal);
    const rows = await this.client.execute('/interface/bridge/print', {}, [`?name=${name}`]);
    if (!rows[0]?.['.id']) throw new Error(`There is no bridge called ${name} on this device.`);
    await this.client.execute('/interface/bridge/remove', { '.id': rows[0]['.id'] });
  }

  // ─── Live wireless interface list (enriched with bridge port data) ─────────

  async getWirelessInterfaces(): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') return [];

    const [rawIfaces, bridgePorts, datapaths] = await Promise.all([
      pkg === 'wifi'
        ? this.client.execute('/interface/wifi/print').catch(() => [] as Record<string, string>[])
        : this.client.execute('/interface/wireless/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      this.getBridgePorts(),
      pkg === 'wifi'
        ? this.client.execute('/interface/wifi/datapath/print', { detail: '' }).catch(() => [] as Record<string, string>[])
        : Promise.resolve([] as Record<string, string>[]),
    ]);

    const normalized = pkg === 'wifi'
      ? rawIfaces.map(r => this.normalizeWifiInterface(r))
      : rawIfaces;
    // A virtual AP made without a band of its own (as Site Wi-Fi makes them)
    // uses its radio's: show that rather than none.
    const rawNormalized = normalized.map((iface) => {
      const master = iface['master-interface'];
      if (iface['band'] || !master) return iface;
      const band = normalized.find((m) => m['name'] === master)?.['band'];
      return band ? { ...iface, band } : iface;
    });

    // This endpoint reads the device live rather than the cache, so the CAPsMAN
    // annotation has to be applied here too — otherwise the Radios tab shows blank
    // fields with no indication that a controller owns them.
    const role = await this.detectWifiRole();
    // A legacy CAP's interfaces keep their own SSIDs, which no longer apply:
    // show the controller's (#447).
    const legacyCap = pkg === 'wireless' ? this.legacyCapIfaces : [];
    const controllerSsid = await this.legacyControllerSsids(rawNormalized);
    const ifaces = rawNormalized.map((iface, i) => {
      const status = parseCapsmanStatus(rawIfaces[i] ?? iface);
      const managed = isCapsmanManaged(rawIfaces[i] ?? iface, role) || legacyCap.includes(iface['name']);
      if (!managed && !status) return iface;
      const fromController = controllerSsid.get((iface['mac-address'] || '').toUpperCase());
      return {
        ...iface,
        managed_by_capsman: 'true',
        ...(status?.controllerMac ? { capsman_controller_mac: status.controllerMac } : {}),
        ...(fromController ? { ssid: fromController } : {}),
        ...(status?.ssid && !iface['ssid'] && !fromController ? { ssid: status.ssid } : {}),
        ...(status?.mode && !iface['mode'] ? { mode: status.mode } : {}),
        ...(status?.channel ? { capsman_channel: status.channel } : {}),
      };
    });

    // Enrich each interface with its bridge port membership (if any)
    const portByIface = new Map(bridgePorts.map(p => [p['interface'], p]));
    return ifaces.map((iface, i) => {
      const port = portByIface.get(iface['name']);
      if (!port) {
        // A CAPsMAN-provisioned interface is not a local bridge port, so the port
        // table has nothing for it and the UI would claim it has no network at all.
        // The bridge and VLAN it actually lands on come from the datapath.
        const dp = resolveDatapath(rawIfaces[i] ?? iface, datapaths);
        if (!dp.bridge && !dp.vlanId) return iface;
        return {
          ...iface,
          ...(dp.bridge ? { bridge: dp.bridge } : {}),
          ...(dp.vlanId ? { 'bridge-pvid': dp.vlanId } : {}),
          network_source: 'capsman-datapath',
        };
      }
      return {
        ...iface,
        bridge:           port['bridge'] || '',
        'bridge-pvid':    port['pvid']   || '',
        'bridge-port-id': port['.id']    || '',
      };
    });
  }

  /**
   * Returns the next available interface name (e.g. wifi3, wifi4 …) by
   * fetching the live list from the device and skipping any names already in use.
   * Uses the correct prefix for the package in use (wifi vs wlan).
   */
  async getNextInterfaceName(): Promise<string> {
    const pkg = await this.detectWifiPackage();
    const prefix = pkg === 'wifi' ? 'wifi' : 'wlan';
    const raw = pkg === 'wifi'
      ? await this.client.execute('/interface/wifi/print').catch(() => [] as Record<string, string>[])
      : await this.client.execute('/interface/wireless/print').catch(() => [] as Record<string, string>[]);
    const existing = new Set(raw.map(i => i['name'] || ''));
    let idx = 1;
    while (existing.has(`${prefix}${idx}`)) idx++;
    return `${prefix}${idx}`;
  }

  /** Whether a wireless interface is a virtual SSID (it has a radio of its own to run on). */
  private async isVirtualWireless(pkg: 'wifi' | 'wireless', name: string): Promise<boolean> {
    const menu = pkg === 'wifi' ? '/interface/wifi/print' : '/interface/wireless/print';
    const row = (await this.client.execute(menu, {}, [`?name=${name}`]).catch(() => [] as Record<string, string>[]))[0];
    return !!row?.['master-interface'];
  }

  async setWirelessInterface(name: string, given: Record<string, string>): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') throw new Error('This device has no wireless package.');
    const virtual = await this.isVirtualWireless(pkg, name);
    if (pkg === 'wifi') {
      const { set, unset } = wifiInterfaceChange(given, virtual);
      if (!virtual && (set['channel.width'] || set['channel.band'])) {
        // Refused here rather than leaving the radio down with "no available channels".
        const radio = (await this.client.execute('/interface/wifi/radio/print', {}, [`?interface=${name}`]).catch(() => []))[0];
        const current = (await this.client.execute('/interface/wifi/print', {}, [`?name=${name}`]).catch(() => []))[0];
        const why = radioRefuses(radio?.['bands'] ?? '', set['channel.band'] ?? current?.['channel.band'] ?? '', set['channel.width']);
        if (why) throw new Error(`${name}: ${why}`);
      }
      if (Object.keys(set).length) await this.client.execute('/interface/wifi/set', { '.id': name, ...set });
      for (const k of unset) await this.client.execute('/interface/wifi/unset', { numbers: name, 'value-name': k });
    } else {
      const params = legacyInterfaceChange(given, virtual);
      // Legacy wireless: security lives in a security profile (P2-12). A new
      // passphrase goes into this interface's own profile, which the interface
      // is then pointed at; a shared profile is never changed.
      const { passphrase, 'authentication-types': authTypes, ...legacyParams } = params;
      if (passphrase) {
        legacyParams['security-profile'] = await this.ensureLegacyProfile(name, passphrase, authTypes);
      } else if (authTypes) {
        // A new security type without a passphrase: only possible on the
        // manager's own profile, which already holds the key.
        const iface = (await this.client.execute('/interface/wireless/print', {}, [`?name=${name}`]))[0];
        if (iface?.['security-profile'] === legacyProfileName(name)) {
          const profile = (await this.client.execute('/interface/wireless/security-profiles/print', {}, [`?name=${legacyProfileName(name)}`]))[0];
          if (profile?.['.id']) {
            await this.client.execute('/interface/wireless/security-profiles/set', {
              '.id': profile['.id'], 'authentication-types': legacyAuthTypes(authTypes),
            });
          }
        }
      }
      await this.client.execute('/interface/wireless/set', { '.id': name, ...legacyParams });
    }
  }

  /**
   * Create or update the manager's own security profile for a legacy
   * interface and return its name (P2-12). Any failure throws, so the caller
   * never goes on to create or change the SSID without its security.
   */
  private async ensureLegacyProfile(iface: string, passphrase: string, authTypes: string | undefined): Promise<string> {
    if (!iface) throw new Error('An interface name is needed to secure it');
    const name = legacyProfileName(iface);
    const params = legacyProfileParams(passphrase, legacyAuthTypes(authTypes));
    const existing = (await this.client.execute('/interface/wireless/security-profiles/print', {}, [`?name=${name}`]))[0];
    if (existing?.['.id']) {
      await this.client.execute('/interface/wireless/security-profiles/set', { '.id': existing['.id'], ...params });
    } else {
      await this.client.execute('/interface/wireless/security-profiles/add', { name, ...params });
    }
    return name;
  }

  async addWirelessInterface(given: Record<string, string>): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') throw new Error('This device has no wireless package.');
    // Every new SSID is a virtual one on a radio: RouterOS can't add a radio.
    if (!given['master-interface']) throw new Error('Choose the radio the SSID goes on.');
    if (pkg === 'wifi') {
      await this.client.execute('/interface/wifi/add', wifiInterfaceChange(given, true).set);
    } else {
      const params = legacyInterfaceChange(given, true);
      // Legacy wireless (P2-12): the SSID is created already pointing at its
      // security profile, which is made first. If that fails, nothing goes on
      // the air. It used to be created open, with a warning afterwards.
      const { passphrase, 'authentication-types': authTypes, ...legacyParams } = params;
      if (passphrase) {
        legacyParams['security-profile'] = await this.ensureLegacyProfile(params['name'] ?? '', passphrase, authTypes);
      } else if (authTypes && authTypes.split(',').some((t) => t.trim())) {
        throw new Error('A passphrase is needed for a secured network.');
      }
      try {
        await this.client.execute('/interface/wireless/add', legacyParams);
      } catch (err) {
        // Don't leave the profile behind for an SSID that was never created.
        if (passphrase) {
          const orphan = (await this.client.execute('/interface/wireless/security-profiles/print', {}, [`?name=${legacyProfileName(params['name'] ?? '')}`]).catch(() => []))[0];
          if (orphan?.['.id']) await this.client.execute('/interface/wireless/security-profiles/remove', { '.id': orphan['.id'] }).catch(() => {});
        }
        throw err;
      }
    }
  }

  async removeWirelessInterface(name: string): Promise<void> {
    const pkg = await this.detectWifiPackage();
    const cmd = pkg === 'wifi' ? '/interface/wifi/remove' : '/interface/wireless/remove';
    await this.client.execute(cmd, { '.id': name });
  }

  /**
   * True when `name` is not a /interface/wifi/security profile but an
   * interface with inline security.* settings, which getSecurityProfilesLive
   * lists as a profile of the same name.
   */
  private async isInlineWifiSecurity(name: string): Promise<boolean> {
    const named = await this.client.execute('/interface/wifi/security/print');
    if (named.some((p) => p['name'] === name)) return false;
    const ifaces = await this.client.execute('/interface/wifi/print');
    return ifaces.some((r) => r['name'] === name && !!(r['security.authentication-types'] || r['security.passphrase']));
  }

  async getSecurityProfilesLive(): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'wifi') {
      // Check for named /interface/wifi/security profiles first.
      const named = await this.client.execute('/interface/wifi/security/print').catch(() => [] as Record<string, string>[]);
      if (named.length > 0) {
        return named.map(p => ({
          'name':                 p['name'],
          'mode':                 'dynamic-keys',
          'authentication-types': p['authentication-types'] || '',
          'passphrase':           p['passphrase'] || '',
          'encryption':           p['encryption'] || '',
          'ft':                   p['ft'] || 'false',
          'ft-over-ds':           p['ft-over-ds'] || 'false',
        }));
      }
      // No named profiles — synthesize from inline interface security.* fields.
      const ifaces = await this.client.execute('/interface/wifi/print').catch(() => [] as Record<string, string>[]);
      return ifaces
        .filter(r => r['security.authentication-types'] || r['security.passphrase'])
        .map(r => ({
          'name':                 r['name'],
          'mode':                 'dynamic-keys',
          'authentication-types': r['security.authentication-types'] || '',
          'passphrase':           r['security.passphrase'] || '',
          'encryption':           r['security.encryption'] || '',
          'ft':                   r['security.ft'] || 'false',
          'ft-over-ds':           r['security.ft-over-ds'] || 'false',
          // Not a profile: the interface's own security settings (C6).
          'inline':               'true',
        }));
    }
    return this.client.execute('/interface/wireless/security-profiles/print').catch(() => []);
  }

  async addSecurityProfile(params: Record<string, string>): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'wifi') {
      const secParams: Record<string, string> = {};
      if (params['name'])                 secParams['name']                 = params['name'];
      if (params['authentication-types']) secParams['authentication-types'] = params['authentication-types'];
      if (params['passphrase'])           secParams['passphrase']           = params['passphrase'];
      if (params['encryption'])           secParams['encryption']           = params['encryption'];
      await this.client.execute('/interface/wifi/security/add', secParams);
    } else {
      // Legacy wireless package uses wpa-pre-shared-key / wpa2-pre-shared-key
      const legacyParams: Record<string, string> = { ...params };
      if (params['passphrase']) {
        legacyParams['wpa-pre-shared-key']  = params['passphrase'];
        legacyParams['wpa2-pre-shared-key'] = params['passphrase'];
        delete legacyParams['passphrase'];
      }
      await this.client.execute('/interface/wireless/security-profiles/add', legacyParams);
    }
  }

  async setSecurityProfile(name: string, params: Record<string, string>): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'wifi') {
      // The wifi security menu has no legacy `mode` (C6); it's never sent.
      const secParams: Record<string, string> = {};
      if (params['authentication-types']) secParams['authentication-types'] = params['authentication-types'];
      if (params['passphrase'])           secParams['passphrase']           = params['passphrase'];
      if (params['encryption'])           secParams['encryption']           = params['encryption'];
      if (await this.isInlineWifiSecurity(name)) {
        // A "profile" synthesized from an interface's inline security is
        // edited on that interface, where it lives (C6).
        const inline = Object.fromEntries(Object.entries(secParams).map(([k, v]) => [`security.${k}`, v]));
        await this.client.execute('/interface/wifi/set', { '.id': name, ...inline });
      } else {
        await this.client.execute('/interface/wifi/security/set', { '.id': name, ...secParams });
      }
    } else {
      const legacyParams: Record<string, string> = { ...params };
      if (params['passphrase']) {
        legacyParams['wpa-pre-shared-key']  = params['passphrase'];
        legacyParams['wpa2-pre-shared-key'] = params['passphrase'];
        delete legacyParams['passphrase'];
      }
      await this.client.execute('/interface/wireless/security-profiles/set', { '.id': name, ...legacyParams });
    }
  }

  async removeSecurityProfile(name: string): Promise<void> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'wifi' && await this.isInlineWifiSecurity(name)) {
      throw new Error(
        `"${name}" is the security set directly on interface ${name}, not a security profile, so there is nothing to delete. ` +
        'Edit it instead, or change the security on the SSID.'
      );
    }
    const cmd = pkg === 'wifi'
      ? '/interface/wifi/security/remove'
      : '/interface/wireless/security-profiles/remove';
    await this.client.execute(cmd, { '.id': name });
  }

  async getWifiRadioInfo(): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    if (pkg !== 'wifi') return [];
    return this.client.execute('/interface/wifi/radio/print').catch(() => []);
  }

  async getWirelessRegistrationTable(): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    const cmd = pkg === 'wifi'
      ? '/interface/wifi/registration-table/print'
      : '/interface/wireless/registration-table/print';
    return this.client.execute(cmd).catch(() => []);
  }

  async getWirelessMonitor(iface: string): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    const cmd = pkg === 'wifi' ? '/interface/wifi/monitor' : '/interface/wireless/monitor';
    return this.client.execute(cmd, { '.id': iface, once: '' }).catch(() => []);
  }

  async scanWireless(iface: string, durationMs = 5_000): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    // Which fields the router sent (names only, never values), on every path,
    // so a report like #295 can be settled from one log line.
    const report = (path: string, rows: Record<string, string>[]) => {
      const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))].sort();
      console.log(`[ap-scan] ${logSafe(this.device.name)} ${logSafe(iface)} (${path}): ${rows.length} rows, fields: ${fields.join(',') || '(none)'}`);
    };
    if (pkg === 'wifi') {
      const rows = await this.client.executeStreaming('/interface/wifi/scan', { '.id': iface }, durationMs).catch(() => [] as Record<string, string>[]);
      report('wifi package', rows);
      return rows;
    }
    // The legacy package, as a timed scan. It ends by itself with !done; the
    // read limit is a little longer, as a backstop.
    const seconds = Math.max(1, Math.round(durationMs / 1000));
    // Some routers leave the privacy flag out of the API's scan reply (#295),
    // though the same scan in the terminal has it. On those the scan runs as
    // a script, whose output does; a device found to need that goes straight
    // to the script next time.
    const deviceId = this.device.id;
    if (legacyScanMode.get(deviceId) === 'script') {
      const viaScript = await this.legacyScanViaScript(iface, seconds);
      if (viaScript) { report('legacy wireless, as a script', viaScript); return viaScript; }
      legacyScanMode.delete(deviceId);
    }
    const rows = await this.client
      .executeStreaming('/interface/wireless/scan', { '.id': iface, duration: String(seconds) }, durationMs + 5_000)
      .catch(() => [] as Record<string, string>[]);
    report(`legacy wireless, detected as ${pkg}`, rows);
    if (rows.length > 0 && !rows.some((r) => 'privacy' in r) && legacyScanMode.get(deviceId) !== 'api') {
      const viaScript = await this.legacyScanViaScript(iface, seconds);
      if (viaScript && viaScript.some((r) => 'privacy' in r)) {
        legacyScanMode.set(deviceId, 'script');
        report('legacy wireless, as a script', viaScript);
        return viaScript;
      }
      // The script didn't help (no /execute as-string before RouterOS 7, or
      // no permission); don't run the scan twice on every poll.
      legacyScanMode.set(deviceId, 'api');
    }
    return rows;
  }

  /** The legacy scan run as a script (#295); null when that didn't work. */
  private async legacyScanViaScript(iface: string, seconds: number): Promise<Record<string, string>[] | null> {
    const script = legacyScanScript(iface, seconds);
    if (!script) return null;
    try {
      const rows = parseLegacyScanOutput(await this.client.runScript(script, seconds * 1000 + 15_000));
      return rows.length > 0 ? rows : null;
    } catch (err) {
      console.log(`[ap-scan] ${logSafe(this.device.name)} ${logSafe(iface)}: scan as a script failed: ${logSafe((err as Error).message)}`);
      return null;
    }
  }

  // Run a spectral scan on a wifi interface for ~10 s and return the raw rows.
  // Only supported on the new wifi package — returns [] if unavailable.
  async collectSpectralScan(iface: string): Promise<Record<string, string>[]> {
    const pkg = await this.detectWifiPackage();
    if (pkg !== 'wifi') return [];
    return this.client
      .executeStreaming('/interface/wifi/spectral-scan', { '.id': iface }, 10_000)
      .catch(() => []);
  }

  // ─── Write-back operations ─────────────────────────────────────────────────

  async setInterfaceEnabled(name: string, enabled: boolean): Promise<void> {
    const cmd = enabled ? '/interface/enable' : '/interface/disable';
    await this.client.execute(cmd, { numbers: name });
  }

  async setInterfaceComment(name: string, comment: string): Promise<void> {
    await this.client.execute('/interface/set', { numbers: name, comment });
  }

  async getDetailedInterface(name: string): Promise<Record<string, string> | null> {
    const results = await this.client.execute('/interface/print', { detail: '' }, [`?name=${name}`]);
    return results[0] || null;
  }

  async getRoutingTable(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/route/print', { detail: '' });
  }

  // `stats` makes RouterOS include the per-rule bytes/packets hit counters so
  // the UI can show which rules are matching (and flag dead, zero-hit rules).
  async getFirewallRules(family: FirewallFamily = 'ip'): Promise<Record<string, string>[]> {
    return this.client.execute(`${firewallMenu(family, 'filter')}/print`, { detail: '', stats: '' });
  }

  /**
   * What the quick firewall presets (#330) plan against, in one round trip:
   * the filter (and for IPv4 NAT) rules, address lists, interface lists and
   * interfaces, the services and their ports, and the RouterOS version.
   */
  async getQuickRuleContext(family: FirewallFamily): Promise<{
    filter: Record<string, string>[]; nat: Record<string, string>[]; addressLists: Record<string, string>[];
    interfaceLists: string[]; interfaces: string[]; services: Record<string, string>[]; rosMajor: number;
    vpn: { l2tp: boolean; pptp: boolean; ovpn: boolean; sstp: boolean; ovpnPort: string | null };
    fasttrackHwOffload: boolean;
  }> {
    const res = await this.client.executeMany([
      { command: `${firewallMenu(family, 'filter')}/print` },
      { command: `${firewallMenu(family, 'nat')}/print` },
      { command: `${firewallMenu(family, 'address-list')}/print` },
      { command: '/interface/list/print', params: { '.proplist': 'name' } },
      { command: '/interface/print', params: { '.proplist': 'name' } },
      { command: '/ip/service/print', params: { '.proplist': 'name,port,disabled' } },
      { command: '/system/resource/print', params: { '.proplist': 'version' } },
      // VPN servers, for brute-force protection (#405); missing menus read as off.
      { command: '/interface/l2tp-server/server/print' },
      { command: '/interface/pptp-server/server/print' },
      { command: '/interface/ovpn-server/server/print' },
      { command: '/interface/sstp-server/server/print' },
      filterAddArgs(family === 'ipv6' ? 'ipv6' : 'ip'),
    ]);
    if (res[0].error) throw res[0].error;
    const rows = (i: number) => res[i]?.rows ?? [];
    const enabled = (i: number) => rows(i).some((r) => r.enabled === 'true' || r.enabled === 'yes');
    return {
      filter: rows(0), nat: rows(1), addressLists: rows(2),
      interfaceLists: rows(3).map((r) => r.name).filter(Boolean),
      interfaces: rows(4).map((r) => r.name).filter(Boolean),
      services: rows(5),
      rosMajor: Number((rows(6)[0]?.version ?? '7').split('.')[0]) || 7,
      vpn: { l2tp: enabled(7), pptp: enabled(8), ovpn: enabled(9), sstp: enabled(10), ovpnPort: rows(9)[0]?.port || null },
      fasttrackHwOffload: hasArg(rows(11), 'hw-offload'),
    };
  }

  /**
   * Interface and interface-list names, for picking them in a firewall or NAT
   * rule (#600). The built-in lists (all, none, dynamic, static) come last.
   */
  async getInterfaceNames(): Promise<{ interfaces: string[]; interface_lists: string[] }> {
    const res = await this.client.executeMany([
      { command: '/interface/print', params: { '.proplist': 'name' } },
      { command: '/interface/list/print', params: { '.proplist': 'name,builtin' } },
    ]);
    if (res[0].error) throw res[0].error;
    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    const lists = (res[1]?.rows ?? []).filter((r) => r.name);
    const builtin = (r: Record<string, string>) => r.builtin === 'true' || ['all', 'none', 'dynamic', 'static'].includes(r.name);
    return {
      interfaces: (res[0].rows ?? []).map((r) => r.name).filter(Boolean).sort(byName),
      interface_lists: [
        ...lists.filter((r) => !builtin(r)).map((r) => r.name).sort(byName),
        ...lists.filter(builtin).map((r) => r.name),
      ],
    };
  }

  /**
   * What zone mode (#369) plans against, in one round trip: the IPv4 filter
   * table, interface lists and members, interfaces, addresses, services and
   * the RouterOS version.
   */
  async getZoneContext(): Promise<{
    filter: Record<string, string>[]; lists: Record<string, string>[]; members: Record<string, string>[];
    interfaces: Record<string, string>[]; addresses: Record<string, string>[]; services: Record<string, string>[]; rosMajor: number;
    fasttrackHwOffload: boolean;
    /** The address-list entries zones keep for hostnames in rules (#369), found by their comment. */
    hostEntries: Record<string, string>[];
    /** The IPv6 filter table and host entries (#565); null when the device has no IPv6. */
    filter6: Record<string, string>[] | null;
    hostEntries6: Record<string, string>[];
  }> {
    const res = await this.client.executeMany([
      { command: '/ip/firewall/filter/print' },
      { command: '/interface/list/print' },
      { command: '/interface/list/member/print' },
      { command: '/interface/print', params: { '.proplist': 'name,type,running,disabled,slave,comment' } },
      { command: '/ip/address/print', params: { '.proplist': 'address,interface,actual-interface,disabled,invalid,dynamic' } },
      { command: '/ip/service/print', params: { '.proplist': 'name,port,disabled' } },
      { command: '/system/resource/print', params: { '.proplist': 'version' } },
      filterAddArgs('ip'),
      // By the comment only zones write, so a device with a large blocklist
      // isn't read whole.
      { command: '/ip/firewall/address-list/print', params: { '.proplist': '.id,list,address,comment,dynamic' }, queries: [`?comment=${ZONE_HOST_COMMENT}`] },
      // IPv6 (#565): a device without the ipv6 package answers with an error.
      { command: '/ipv6/firewall/filter/print' },
      { command: '/ipv6/firewall/address-list/print', params: { '.proplist': '.id,list,address,comment,dynamic' }, queries: [`?comment=${ZONE_HOST_COMMENT}`] },
    ]);
    for (const r of res.slice(0, 3)) if (r.error) throw r.error;
    const rows = (i: number) => res[i]?.rows ?? [];
    return {
      filter: rows(0), lists: rows(1), members: rows(2), interfaces: rows(3), addresses: rows(4), services: rows(5),
      rosMajor: Number((rows(6)[0]?.version ?? '7').split('.')[0]) || 7,
      fasttrackHwOffload: hasArg(rows(7), 'hw-offload'),
      hostEntries: rows(8).filter((r) => r['dynamic'] !== 'true'),
      filter6: res[9]?.error ? null : rows(9),
      hostEntries6: rows(10).filter((r) => r['dynamic'] !== 'true'),
    };
  }

  async addInterfaceList(name: string): Promise<void> {
    await this.client.execute('/interface/list/add', { name });
  }

  async addInterfaceListMember(list: string, iface: string): Promise<void> {
    await this.client.execute('/interface/list/member/add', { list, interface: iface });
  }

  async removeInterfaceListMember(id: string): Promise<void> {
    await this.client.execute('/interface/list/member/remove', { '.id': id });
  }

  async addFirewallRule(params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'filter')}/add`, params);
  }

  /**
   * Update one item in a RouterOS menu (outside review P2-10, P2-14).
   *
   * A value sent as '' means "clear it". RouterOS rejects an empty value for
   * many properties (an address matcher expects an address), so a cleared
   * property is removed with `unset`, and only if the item actually has it.
   * Before this, empty values were dropped on the way in and the device kept
   * the old value while the UI showed it gone.
   *
   * The item is always the one named by `id`: a '.id' or 'numbers' in the
   * request body used to override it, so a write could land on a different
   * object than the one in the URL and the audit log.
   */
  private async setItem(menu: string, id: string, params: Record<string, string>): Promise<void> {
    // Property names come from request bodies on some routes, so only names
    // shaped like RouterOS properties ("dst-port", "security.passphrase") are
    // accepted, and the words are built as entries rather than by writing
    // arbitrary keys onto an object.
    const entries = Object.entries(params).filter(([k]) => ROS_PROPERTY.test(k) && k !== 'numbers');
    const toSet = entries.filter(([, v]) => v !== '');
    const clear = entries.filter(([, v]) => v === '').map(([k]) => k);
    if (toSet.length) await this.client.execute(`${menu}/set`, Object.fromEntries([...toSet, ['.id', id]]));
    if (!clear.length) return;

    const item = (await this.client.execute(`${menu}/print`, { detail: '' })).find((r) => r['.id'] === id);
    const current = new Map(Object.entries(item ?? {}));
    for (const k of clear) {
      if (!current.get(k)) continue;   // already clear
      try {
        await this.client.execute(`${menu}/unset`, { numbers: id, 'value-name': k });
      } catch {
        // A property that can't be unset but takes an empty value (a comment, say).
        await this.client.execute(`${menu}/set`, Object.fromEntries([[k, ''], ['.id', id]]));
      }
    }
  }

  async updateFirewallRule(id: string, params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.setItem(firewallMenu(family, 'filter'), id, params);
  }

  async deleteFirewallRule(id: string, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'filter')}/remove`, { '.id': id });
  }

  // Reorder: RouterOS evaluates rules top-to-bottom, so order is decisive.
  // `destination` is the .id the rule should be placed *before* (RouterOS
  // semantics), or omitted to move to the end.
  async moveFirewallRule(id: string, destination?: string, family: FirewallFamily = 'ip'): Promise<void> {
    const params: Record<string, string> = { numbers: id };
    if (destination) params.destination = destination;
    await this.client.execute(`${firewallMenu(family, 'filter')}/move`, params);
  }

  async resetFirewallCounters(family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'filter')}/reset-counters-all`, {});
  }

  async getNatRules(family: FirewallFamily = 'ip'): Promise<Record<string, string>[]> {
    return this.client.execute(`${firewallMenu(family, 'nat')}/print`, { detail: '', stats: '' });
  }

  async addNatRule(params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'nat')}/add`, params);
  }

  async updateNatRule(id: string, params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.setItem(firewallMenu(family, 'nat'), id, params);
  }

  async deleteNatRule(id: string, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'nat')}/remove`, { '.id': id });
  }

  async moveNatRule(id: string, destination?: string, family: FirewallFamily = 'ip'): Promise<void> {
    const params: Record<string, string> = { numbers: id };
    if (destination) params.destination = destination;
    await this.client.execute(`${firewallMenu(family, 'nat')}/move`, params);
  }

  // ─── Firewall Address Lists (reusable address objects) ──────────────────────

  /** IPv4 lists read empty on failure, as they always have; IPv6 ones throw, so "IPv6 off" can be told apart. */
  async getAddressLists(family: FirewallFamily = 'ip'): Promise<Record<string, string>[]> {
    const read = this.client.execute(`${firewallMenu(family, 'address-list')}/print`, { detail: '' });
    return family === 'ip' ? read.catch(() => [] as Record<string, string>[]) : read;
  }

  async addAddressListEntry(params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'address-list')}/add`, params);
  }

  async updateAddressListEntry(id: string, params: Record<string, string>, family: FirewallFamily = 'ip'): Promise<void> {
    await this.setItem(firewallMenu(family, 'address-list'), id, params);
  }

  async removeAddressListEntry(id: string, family: FirewallFamily = 'ip'): Promise<void> {
    await this.client.execute(`${firewallMenu(family, 'address-list')}/remove`, { '.id': id });
  }

  // ─── Connection tracking (live active connections) ──────────────────────────

  async getConnections(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/firewall/connection/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  /**
   * The first `limit` connections, without reading the whole table (#300): a
   * busy edge router can track hundreds of thousands, and printing them all
   * every refresh loaded both it and the manager. Rows stream in and the
   * print is cancelled once there are enough; only the shown fields are sent;
   * a protocol filter is applied by the router.
   */
  async getConnectionsPage(limit: number, protocol?: string): Promise<Record<string, string>[]> {
    return this.client.executeStreaming('/ip/firewall/connection/print', {
      // src-port and dst-port: RouterOS 7.24 keeps the ports there, not on the
      // address, and leaving them out lost them (discussion #85).
      '.proplist': '.id,protocol,src-address,src-port,dst-address,dst-port,tcp-state,orig-rate,repl-rate,orig-bytes,repl-bytes',
    }, 20_000, { maxRows: limit, queries: protocol ? [`?protocol=${protocol}`] : [] }).catch(() => [] as Record<string, string>[]);
  }

  // /ip/firewall/connection/tracking holds the global conntrack state. `enabled`
  // is yes / no / auto (auto = on only once firewall/NAT/mangle rules exist).
  async getConnectionTracking(): Promise<Record<string, string>> {
    const rows = await this.client.execute('/ip/firewall/connection/tracking/print', {}).catch(() => [] as Record<string, string>[]);
    return rows[0] || {};
  }

  // ─── Simple Queues (per-client / per-subnet bandwidth control) ──────────────

  async getSimpleQueues(): Promise<Record<string, string>[]> {
    return this.client.execute('/queue/simple/print', { detail: '', stats: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addSimpleQueue(params: Record<string, string>): Promise<void> {
    await this.client.execute('/queue/simple/add', params);
  }

  async updateSimpleQueue(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/queue/simple', id, params);
  }

  async removeSimpleQueue(id: string): Promise<void> {
    await this.client.execute('/queue/simple/remove', { '.id': id });
  }

  // ─── Queue Tree (#675) ──────────────────────────────────────────────────────

  /**
   * The queue tree with its live counters, and what the form offers: the
   * interfaces a queue can hang on, the queue types, and the packet marks the
   * device's mangle rules set (IPv4 and IPv6). RouterOS 7 prints the counters
   * with a plain print; `stats` asks RouterOS 6 for them too.
   */
  async getQueueTreeData(): Promise<{
    rows: Record<string, string>[]; interfaces: string[]; queueTypes: string[] | null; packetMarks: string[]; rosMajor: number;
  }> {
    const none = () => [] as Record<string, string>[];
    const marksOf = (rows: Record<string, string>[]) => rows
      .filter((r) => r['action'] === 'mark-packet' && r['new-packet-mark'])
      .map((r) => r['new-packet-mark']);
    const [rows, ifaces, types, mangle4, mangle6, resource] = await Promise.all([
      this.client.execute('/queue/tree/print', { detail: '', stats: '' })
        .catch(() => this.client.execute('/queue/tree/print', { detail: '' })),
      this.client.execute('/interface/print', { '.proplist': 'name' }).catch(none),
      this.client.execute('/queue/type/print', { '.proplist': 'name' }).catch(() => null),
      this.client.execute('/ip/firewall/mangle/print', { '.proplist': 'action,new-packet-mark' }).catch(none),
      this.client.execute('/ipv6/firewall/mangle/print', { '.proplist': 'action,new-packet-mark' }).catch(none),
      this.client.execute('/system/resource/print', { '.proplist': 'version' }).catch(none),
    ]);
    return {
      rows,
      interfaces: ifaces.map((r) => r['name']).filter(Boolean),
      queueTypes: types ? types.map((r) => r['name']).filter(Boolean) : null,
      packetMarks: [...new Set([...marksOf(mangle4), ...marksOf(mangle6)])].sort(),
      rosMajor: Number(String(resource[0]?.version ?? '7').split('.')[0]) || 7,
    };
  }

  async addQueueTreeEntry(params: Record<string, string>): Promise<void> {
    // Empty values add nothing; leaving them out keeps the review short.
    await this.client.execute('/queue/tree/add', Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '')));
  }

  async updateQueueTreeEntry(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/queue/tree', id, params);
  }

  async removeQueueTreeEntry(id: string): Promise<void> {
    await this.client.execute('/queue/tree/remove', { '.id': id });
  }

  // ─── Hotspot (Guest WiFi captive portal + vouchers) ─────────────────────────

  async getHotspotServers(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async setHotspotServerDisabled(id: string, disabled: boolean): Promise<void> {
    await this.client.execute('/ip/hotspot/set', { '.id': id, disabled: disabled ? 'yes' : 'no' });
  }

  async removeHotspotServer(id: string): Promise<void> {
    await this.client.execute('/ip/hotspot/remove', { '.id': id });
  }

  async getHotspotProfiles(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/profile/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addHotspotProfile(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/hotspot/profile/add', params);
  }

  async getHotspotUserProfiles(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/user/profile/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addHotspotUserProfile(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/hotspot/user/profile/add', params);
  }

  async getHotspotUsers(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/user/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addHotspotUser(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/hotspot/user/add', params);
  }

  async removeHotspotUser(id: string): Promise<void> {
    await this.client.execute('/ip/hotspot/user/remove', { '.id': id });
  }

  async getHotspotActive(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/active/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  /**
   * Kick a wireless client off (#338): remove its registration-table entries,
   * as WinBox's Remove does, so it reassociates. Every table this device might
   * list it in is checked: the wifi package's (which on a CAPsMAN controller
   * holds its CAPs' clients too), legacy wireless, and a legacy CAPsMAN
   * controller's. A menu the device doesn't have is skipped. Returns how many
   * entries were removed; `mac` is lower-case colon form.
   */
  async disconnectWirelessClient(mac: string): Promise<number> {
    let removed = 0;
    for (const menu of ['/interface/wifi/registration-table', '/interface/wireless/registration-table', '/caps-man/registration-table']) {
      const rows = await this.client.execute(`${menu}/print`, { '.proplist': '.id,mac-address' }).catch(() => null);
      if (!rows) continue;
      for (const r of rows) {
        if ((r['mac-address'] || '').toLowerCase() !== mac || !r['.id']) continue;
        await this.client.execute(`${menu}/remove`, { '.id': r['.id'] });
        removed++;
      }
    }
    return removed;
  }

  async disconnectHotspotActive(id: string): Promise<void> {
    await this.client.execute('/ip/hotspot/active/remove', { '.id': id });
  }

  async getWalledGarden(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/hotspot/walled-garden/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addWalledGardenEntry(dstHost: string, comment?: string): Promise<void> {
    const params: Record<string, string> = { 'dst-host': dstHost, action: 'allow' };
    if (comment) params['comment'] = comment;
    await this.client.execute('/ip/hotspot/walled-garden/add', params);
  }

  async removeWalledGardenEntry(id: string): Promise<void> {
    await this.client.execute('/ip/hotspot/walled-garden/remove', { '.id': id });
  }

  /**
   * Full guest-network orchestration. Optionally creates the guest SSID itself
   * (a virtual AP on every physical radio) and segregates the traffic onto a
   * VLAN, then runs the captive-portal chain on the resulting interface:
   *
   *   [virtual APs] → [bridge/VLAN wiring] → pool → gw address → DHCP →
   *   hotspot profile → portal server → guest user profile → [masquerade NAT]
   *
   * Topologies:
   *  - ssid + vlanId:  new SSIDs joined to the main bridge with PVID=vlanId,
   *                    portal binds to a new /interface/vlan on that bridge.
   *  - ssid only:      new SSIDs joined to a dedicated guest bridge, portal
   *                    binds to that bridge (guests stay off the main LAN).
   *  - neither:        portal binds to the provided existing interface.
   */
  async setupGuestNetwork(opts: {
    name: string;
    gatewayCidr: string;
    poolRange: string;
    dnsName?: string;
    rateLimit?: string;
    interfaceName?: string;                    // existing-interface path
    ssid?: { ssid: string; passphrase?: string };
    vlanId?: number;
    masquerade?: boolean;
  }): Promise<{
    server: string; profile: string; userProfile: string; pool: string;
    targetInterface: string; ssidInterfaces: string[]; vlanInterface?: string;
    warnings: string[];
  }> {
    const { name, ssid, vlanId, masquerade } = opts;
    const warnings: string[] = [];
    const ssidInterfaces: string[] = [];
    let targetInterface = opts.interfaceName || '';
    let vlanInterface: string | undefined;

    if (ssid) {
      // 1. Create a virtual AP for the guest SSID on every physical radio
      const pkg = await this.detectWifiPackage();
      if (pkg === 'none') throw new Error('No wireless package detected on this device — cannot create a guest SSID');
      const raw = pkg === 'wifi'
        ? await this.client.execute('/interface/wifi/print', { detail: '' }).catch(() => [] as Record<string, string>[])
        : await this.client.execute('/interface/wireless/print', { detail: '' }).catch(() => [] as Record<string, string>[]);

      const { local: physicals, capsmanOwned } = await this.partitionRadios();
      if (physicals.length === 0 && capsmanOwned.length === 0) {
        throw new Error('No physical radios found to attach the guest SSID to');
      }
      if (capsmanOwned.length > 0) {
        const names = capsmanOwned.join(', ');
        if (physicals.length === 0) {
          throw new Error(
            `Every radio on this device (${names}) is provisioned by CAPsMAN, so a guest SSID `
            + `created here would be overwritten by the controller. Create the guest network on the `
            + `CAPsMAN controller instead, so it is provisioned to the access points.`
          );
        }
        warnings.push(
          `Skipped ${names}: provisioned by CAPsMAN, so a locally created SSID would be `
          + `overwritten by the controller. Add it to the controller's configuration instead.`
        );
      }

      // Rerunning the setup reuses the SSIDs it created before, known by the
      // tag it put on them. Another SSID that merely has the same name is
      // somebody else's network: it used to be adopted and moved into the
      // guest bridge or VLAN (P2-12). Now the setup stops instead.
      const tag = guestSsidTag(name);
      const sameName = raw.filter(r =>
        (r['ssid'] || r['configuration.ssid'] || '') === ssid.ssid && r['master-interface']);
      const foreign = sameName.filter(r => (r['comment'] || '') !== tag);
      if (foreign.length > 0) {
        throw new Error(
          `An SSID named "${ssid.ssid}" already exists on ${foreign.map(r => r['name']).join(', ')} and wasn't created `
          + `by this guest setup, so it won't be taken over. Choose another SSID, or remove or rename that one first.`
        );
      }
      if (sameName.length > 0) {
        for (const e of sameName) {
          ssidInterfaces.push(e['name']);
          if (ssid.passphrase) {
            await this.setWirelessInterface(e['name'], { passphrase: ssid.passphrase, 'authentication-types': 'wpa2-psk' });
          }
        }
        if (!ssid.passphrase) warnings.push(`Reused the existing guest SSID; its security was left as it was.`);
      } else {
        for (const radio of physicals) {
          const ifaceName = await this.getNextInterfaceName();
          const params: Record<string, string> = {
            name: ifaceName,
            'master-interface': radio['name'],
            ssid: ssid.ssid,
            disabled: 'no',
            comment: tag,
          };
          if (pkg !== 'wifi') params['mode'] = 'ap-bridge';
          if (ssid.passphrase) {
            params['passphrase'] = ssid.passphrase;
            params['authentication-types'] = 'wpa2-psk';
          }
          await this.addWirelessInterface(params);
          ssidInterfaces.push(ifaceName);
        }
      }

      // 2. Wire the new SSIDs into the L2 topology
      const bridges = await this.getBridges();
      if (vlanId) {
        const mainBridge = bridges[0]?.['name'];
        if (!mainBridge) throw new Error('No bridge found on this device to attach the guest VLAN to');
        for (const iface of ssidInterfaces) {
          await this.setInterfaceBridge(iface, mainBridge, vlanId);
          await this.ensureVlanMembership(iface, vlanId);
        }
        // The bridge itself must be a tagged member so the L3 VLAN interface works
        await this.ensureBridgeTaggedMember(mainBridge, vlanId);
        // L3 VLAN interface the portal binds to
        vlanInterface = `${name}-vlan${vlanId}`;
        const vlans = await this.client.execute('/interface/vlan/print').catch(() => [] as Record<string, string>[]);
        const existing = vlans.find(v => v['interface'] === mainBridge && v['vlan-id'] === String(vlanId));
        if (existing) {
          vlanInterface = existing['name'];
        } else {
          await this.client.execute('/interface/vlan/add', {
            name: vlanInterface, 'vlan-id': String(vlanId), interface: mainBridge,
          });
        }
        targetInterface = vlanInterface;
        if (bridges[0]?.['vlan-filtering'] !== 'true') {
          warnings.push(`Bridge "${mainBridge}" has VLAN filtering disabled — guest VLAN ${vlanId} tagging won't isolate traffic until you enable it (Ports → bridge → VLAN filtering). Enabling it can interrupt management access, so review trunk/tagged config first.`);
        }
      } else {
        // Dedicated guest bridge keeps guests off the main LAN
        const guestBridge = `${name}-br`;
        if (!bridges.some(b => b['name'] === guestBridge)) {
          await this.client.execute('/interface/bridge/add', { name: guestBridge });
        }
        for (const iface of ssidInterfaces) {
          await this.setInterfaceBridge(iface, guestBridge);
        }
        targetInterface = guestBridge;
      }
    }

    if (!targetInterface) throw new Error('No target interface — provide interfaceName or ssid');

    // 3. Captive-portal chain on the target interface
    const chain = await this.setupHotspot({
      name, interfaceName: targetInterface,
      gatewayCidr: opts.gatewayCidr, poolRange: opts.poolRange,
      dnsName: opts.dnsName, rateLimit: opts.rateLimit,
    });

    // 4. Masquerade so guests can reach the internet
    if (masquerade) {
      const gwIp = opts.gatewayCidr.split('/')[0];
      const prefix = opts.gatewayCidr.split('/')[1] || '24';
      const network = `${this.networkAddressOf(gwIp, parseInt(prefix, 10))}/${prefix}`;
      const natComment = `${name}-guest-masquerade`;
      const natRules = await this.client.execute('/ip/firewall/nat/print').catch(() => [] as Record<string, string>[]);
      if (!natRules.some(r => (r['comment'] || '') === natComment)) {
        await this.client.execute('/ip/firewall/nat/add', {
          chain: 'srcnat', action: 'masquerade', 'src-address': network, comment: natComment,
        });
      }
    }

    return { ...chain, targetInterface, ssidInterfaces, vlanInterface, warnings };
  }

  /** Ensure the bridge itself is a tagged member of a VLAN (needed for L3 VLAN interfaces). */
  private async ensureBridgeTaggedMember(bridge: string, vlanId: number): Promise<void> {
    const rows = await this.client
      .execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`, `?vlan-ids=${vlanId}`])
      .catch(() => [] as Record<string, string>[]);
    const entry = rows[0];
    if (entry?.['.id']) {
      const tagged = (entry['tagged'] || '').split(',').map(s => s.trim()).filter(Boolean);
      if (!tagged.includes(bridge)) {
        await this.client.execute('/interface/bridge/vlan/set', {
          '.id': entry['.id'], tagged: [...tagged, bridge].join(','),
        });
      }
    } else {
      await this.client.execute('/interface/bridge/vlan/add', {
        bridge, 'vlan-ids': String(vlanId), tagged: bridge,
      });
    }
  }

  /**
   * Orchestrated guest-hotspot setup — the API equivalent of RouterOS's
   * interactive `/ip hotspot setup` wizard. Creates (idempotently, keyed on the
   * guest network name): IP pool → gateway address on the interface → DHCP
   * server + network → hotspot profile → hotspot server → guest user profile.
   * Returns the names it created so the route can report/rollback.
   */
  async setupHotspot(opts: {
    name: string;            // logical name, e.g. "guest" → pool/profile/server names derive from it
    interfaceName: string;   // bridge/vlan/wifi interface to run the portal on
    gatewayCidr: string;     // e.g. "10.5.50.1/24" — address added to the interface
    poolRange: string;       // e.g. "10.5.50.10-10.5.50.254"
    dnsName?: string;        // portal hostname, e.g. "wifi.guest"
    rateLimit?: string;      // default guest speed, e.g. "10M/10M" (rx/tx)
  }): Promise<{ server: string; profile: string; userProfile: string; pool: string }> {
    const { name, interfaceName, gatewayCidr, poolRange, dnsName, rateLimit } = opts;
    const poolName = `${name}-pool`;
    const profileName = `${name}-profile`;
    const userProfileName = `${name}-guest`;
    const gwIp = gatewayCidr.split('/')[0];

    // 1. IP pool
    const pools = await this.client.execute('/ip/pool/print').catch(() => []);
    if (!pools.some(p => p['name'] === poolName)) {
      await this.client.execute('/ip/pool/add', { name: poolName, ranges: poolRange });
    }

    // 2. Gateway address on the interface
    const addrs = await this.client.execute('/ip/address/print').catch(() => []);
    if (!addrs.some(a => (a['address'] || '') === gatewayCidr && (a['interface'] || '') === interfaceName)) {
      await this.client.execute('/ip/address/add', { address: gatewayCidr, interface: interfaceName });
    }

    // 3. DHCP server + network
    const dhcpServers = await this.client.execute('/ip/dhcp-server/print').catch(() => []);
    if (!dhcpServers.some(s => s['name'] === `${name}-dhcp`)) {
      await this.client.execute('/ip/dhcp-server/add', {
        name: `${name}-dhcp`, interface: interfaceName, 'address-pool': poolName, disabled: 'no',
      });
    }
    const prefix = gatewayCidr.split('/')[1] || '24';
    const network = this.networkAddressOf(gwIp, parseInt(prefix, 10));
    const dhcpNets = await this.client.execute('/ip/dhcp-server/network/print').catch(() => []);
    if (!dhcpNets.some(n => (n['address'] || '') === `${network}/${prefix}`)) {
      await this.client.execute('/ip/dhcp-server/network/add', {
        address: `${network}/${prefix}`, gateway: gwIp, 'dns-server': gwIp,
      });
    }

    // 4. Hotspot profile
    const profiles = await this.getHotspotProfiles();
    if (!profiles.some(p => p['name'] === profileName)) {
      const params: Record<string, string> = {
        name: profileName, 'hotspot-address': gwIp, 'login-by': 'http-chap,http-pap',
      };
      if (dnsName) params['dns-name'] = dnsName;
      await this.addHotspotProfile(params);
    }

    // 5. Hotspot server
    const servers = await this.getHotspotServers();
    if (!servers.some(s => s['name'] === name)) {
      await this.client.execute('/ip/hotspot/add', {
        name, interface: interfaceName, 'address-pool': poolName, profile: profileName, disabled: 'no',
      });
    }

    // 6. Guest user profile (bandwidth cap + no inter-guest traffic)
    const userProfiles = await this.getHotspotUserProfiles();
    if (!userProfiles.some(p => p['name'] === userProfileName)) {
      const params: Record<string, string> = {
        name: userProfileName, 'shared-users': '1',
      };
      if (rateLimit) params['rate-limit'] = rateLimit;
      await this.addHotspotUserProfile(params);
    }

    return { server: name, profile: profileName, userProfile: userProfileName, pool: poolName };
  }

  /** Compute the network address for an IPv4 + prefix (e.g. 10.5.50.1/24 → 10.5.50.0). */
  private networkAddressOf(ip: string, prefix: number): string {
    const parts = ip.split('.').map(n => parseInt(n, 10));
    if (parts.length !== 4 || parts.some(isNaN)) return ip;
    const addr = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    const net = (addr & mask) >>> 0;
    return [net >>> 24, (net >>> 16) & 255, (net >>> 8) & 255, net & 255].join('.');
  }

  /**
   * Run a write that takes several steps as one change: once anything has
   * landed, or may have, a failure is a partial one, so Change Guard keeps its
   * undo armed instead of leaving the device with half of it.
   */
  async asOneChange<T>(fn: () => Promise<T>): Promise<T> {
    const client = this.client;
    const execute = client.execute;
    const isRead = (cmd: string) => /\/(print|get|monitor|monitor-traffic|check-for-updates|getall)$/.test(cmd);
    let wrote = false;
    client.execute = (async (cmd: string, ...rest: unknown[]) => {
      try {
        const r = await (execute as (...a: unknown[]) => Promise<Record<string, string>[]>).call(client, cmd, ...rest);
        if (!isRead(cmd)) wrote = true;
        return r;
      } catch (err) {
        if (!isRead(cmd) && isAmbiguousWriteError(err)) wrote = true;
        throw err;
      }
    }) as typeof client.execute;
    try {
      return await fn();
    } catch (err) {
      throw wrote ? stepFailure(err, true) : err;
    } finally {
      client.execute = execute;
    }
  }

  // ─── IP Services (for security-posture audit + hardening) ───────────────────

  /** The configured services, without the live-connection rows RouterOS also prints (#192). */
  async getServices(): Promise<Record<string, string>[]> {
    return configuredServices(await this.getServicesWithConnections());
  }

  /** Every /ip/service row, live connections included. */
  async getServicesWithConnections(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/service/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  /**
   * This connection's command runner, for services that share helpers written
   * against the raw client (the certificate steps of API-SSL and www-ssl, #234).
   */
  commandRunner(): Pick<RouterOSClient, 'execute'> {
    return this.client;
  }

  /** Several reads in one round trip, for targeted queries (#313). */
  batchReader(): Pick<RouterOSClient, 'executeMany'> {
    return this.client;
  }

  /** The configuration exported over the API, for a device whose SSH is off (#392). */
  async exportOverApi(opts: { showSensitive: boolean; estimateBytes?: number }): Promise<string> {
    return apiExport(this.client, opts);
  }

  /** The local TCP port of this collector's own API connection. */
  apiLocalPort(): number | undefined {
    return this.client.localPort ?? undefined;
  }

  /** The address this collector's API connection reached. */
  apiRemoteAddress(): string | undefined {
    return this.client.remoteAddress ?? undefined;
  }

  /** Set a service's allowed addresses (empty = any), under this version's property name. */
  async setServiceAllowedFrom(id: string, key: 'available-from' | 'address', list: string[]): Promise<void> {
    await this.client.execute('/ip/service/set', { '.id': id, [key]: list.join(',') });
  }

  async setServiceDisabled(id: string, disabled: boolean): Promise<void> {
    await this.client.execute('/ip/service/set', { '.id': id, disabled: disabled ? 'yes' : 'no' });
  }

  /**
   * The settings a template can be captured from (Discussion #85), in one
   * round trip. A menu the device lacks comes back undefined.
   */
  async readForCapture(): Promise<{ dns?: Record<string, string>; ntp?: Record<string, string>; services?: Record<string, string>[];
    snmp?: Record<string, string>; loggingActions?: Record<string, string>[]; clock?: Record<string, string> }> {
    const replies = await this.client.executeMany([
      { command: '/ip/dns/print' },
      { command: '/system/ntp/client/print' },
      { command: '/ip/service/print', params: { detail: '' } },
      { command: '/snmp/print', params: { '.proplist': 'enabled,contact,location' } },
      { command: '/system/logging/action/print' },
      { command: '/system/clock/print' },
    ]);
    const one = (i: number) => (replies[i]?.error ? undefined : replies[i]?.rows?.[0]);
    const all = (i: number) => (replies[i]?.error ? undefined : replies[i]?.rows ?? []);
    return { dns: one(0), ntp: one(1), services: all(2), snmp: one(3), loggingActions: all(4), clock: one(5) };
  }

  // ─── PPP (Hector, Discussion #85) ─────────────────────────────────────────

  /**
   * PPP users, PPPoE servers and active sessions, live, in one round trip.
   * Secrets are read by .proplist so the password never leaves the router.
   * A device without PPP has three empty lists.
   */
  async getPpp(): Promise<{ secrets: Record<string, string>[]; servers: Record<string, string>[]; sessions: Record<string, string>[] }> {
    const replies = await this.client.executeMany([
      { command: '/ppp/secret/print', params: { '.proplist': '.id,name,service,profile,remote-address,disabled,comment,last-logged-out,last-caller-id,last-disconnect-reason' } },
      { command: '/interface/pppoe-server/server/print', params: { '.proplist': '.id,service-name,interface,disabled,default-profile' } },
      { command: '/ppp/active/print', params: { '.proplist': '.id,name,service,caller-id,address,uptime,encoding' } },
    ]);
    const bad = replies.find((r) => r.error && !isNoSuchCommand(r.error));
    if (bad?.error) throw bad.error;
    const [secrets, servers, sessions] = replies.map((r) => r.rows ?? []);
    return { secrets: secrets!, servers: servers!, sessions: sessions! };
  }

  async setPppSecretDisabled(id: string, disabled: boolean): Promise<void> {
    await this.client.execute('/ppp/secret/set', { '.id': id, disabled: disabled ? 'yes' : 'no' });
  }

  async setPppoeServerDisabled(id: string, disabled: boolean): Promise<void> {
    await this.client.execute('/interface/pppoe-server/server/set', { '.id': id, disabled: disabled ? 'yes' : 'no' });
  }

  // ─── CAPsMAN quick set (#438) ────────────────────────────────────────────────

  /** Reads a CAPsMAN menu; null when the device doesn't have it. */
  async readCapsmanMenu(path: string): Promise<Record<string, string>[] | null> {
    if (!CAPSMAN_MENU.test(path)) throw new Error(`Not a CAPsMAN menu: ${path}`);
    try {
      return await this.client.execute(`${path}/print`);
    } catch {
      return null;
    }
  }

  /** One CAPsMAN setup write, from utils/capsmanSetup's plan. */
  async writeCapsman(command: string, params: Record<string, string>): Promise<void> {
    const path = command.replace(/\/(add|set|unset|move|remove|provision)$/, '');
    if (path === command || !CAPSMAN_MENU.test(path)) throw new Error(`Not a CAPsMAN write: ${command}`);
    // Provisioning: only legacy's joined radios, again after a rule change (#438).
    // Never wifi's radio menu, where it replaces a local radio's own setup.
    if ((command.endsWith('/provision') || path === '/caps-man/radio') && command !== '/caps-man/radio/provision') {
      throw new Error(`Not a CAPsMAN write: ${command}`);
    }
    // Removing: only the setup's own configurations and rules (a 5 GHz pair, #438).
    if (command.endsWith('/remove') && !/\/(configuration|provisioning)$/.test(path)) throw new Error(`Not a CAPsMAN write: ${command}`);
    await this.client.execute(command, params);
  }

  /**
   * What a site-to-site IPsec tunnel (#469) needs to know about this device,
   * in one round trip: the IPsec menus, GRE interfaces, addresses, the
   * firewall, and only the routes and address-list entries that concern the
   * tunnel. Never the identities' secrets, nor GRE's ipsec-secret.
   *
   * `farSubnets` are the other end's networks: routes to them, and the static
   * routes, show where their traffic goes now (#605). Not every route: a
   * router with a full BGP table would take minutes to list it.
   */
  async readIpsec(name: string, subnets: string[], farSubnets: string[] = []): Promise<IpsecLive> {
    const base = tunnelBase(name);
    const lists = [`${base}-local`, `${base}-remote`, `${base}-peers`];
    const reads = [
      { command: '/ip/ipsec/profile/print' }, { command: '/ip/ipsec/proposal/print' }, { command: '/ip/ipsec/peer/print' },
      { command: '/ip/ipsec/identity/print', params: { '.proplist': '.id,peer,auth-method,my-id,remote-id,match-by,generate-policy,policy-template-group,comment,disabled,dynamic' } },
      { command: '/ip/ipsec/policy/print' },
      { command: '/interface/gre/print', params: { '.proplist': '.id,name,local-address,remote-address,keepalive,mtu,comment,disabled,running' } },
      { command: '/ip/address/print' }, { command: '/ip/firewall/filter/print' }, { command: '/ip/firewall/nat/print' },
      { command: '/ip/route/print', queries: [`?comment=${tunnelComment(name)}`] },
      ...subnets.map((s) => ({ command: '/ip/route/print', queries: [`?dst-address=${s}`] })),
      ...farSubnets.map((s) => ({ command: '/ip/route/print', params: { '.proplist': ROUTE_PROPS }, queries: [`?dst-address=${s}`] })),
      ...(farSubnets.length ? [{ command: '/ip/route/print', params: { '.proplist': ROUTE_PROPS }, queries: ['?static=true'] }] : []),
    ];
    const started = Date.now();
    const replies = await this.client.executeMany(reads, { timeoutMs: IPSEC_READ_TIMEOUT_MS });
    const settingsMs = Date.now() - started;
    const rows = (i: number) => {
      const r = replies[i];
      if (r.error) throw r.error;
      return r.rows ?? [];
    };
    // Our three lists in one query (list=a OR list=b OR list=c), and only the
    // fields the plan uses: RouterOS walks every entry to answer, and on an
    // RB750Gr3 with a 20,000-entry blocklist three queries took most of a
    // minute (Discussion #85). Read after the rest, so the log can say which
    // part was slow.
    const listsStarted = Date.now();
    const [listReply] = await this.client.executeMany([{
      command: '/ip/firewall/address-list/print',
      params: { '.proplist': '.id,list,address,comment,disabled,dynamic' },
      queries: [...lists.map((l) => `?list=${l}`), '?#|', '?#|'],
    }], { timeoutMs: IPSEC_READ_TIMEOUT_MS });
    if (listReply.error) throw listReply.error;
    // Indexes: 0-4 IPsec, 5 GRE, 6 addresses, 7 filter, 8 NAT, 9.. routes.
    const routeRows = replies.slice(9).flatMap((_, i) => rows(9 + i));
    const seen = new Set<string>();
    return {
      profiles: rows(0), proposals: rows(1), peers: rows(2), identities: rows(3), policies: rows(4), gre: rows(5),
      addresses: rows(6), filter: rows(7), nat: rows(8),
      routes: routeRows.filter((r) => !seen.has(r['.id']) && !!seen.add(r['.id'])),
      // The router already filtered; this only guards against a reply that didn't.
      addressLists: (listReply.rows ?? []).filter((r) => lists.includes(r['list'])),
      readMs: { settings: settingsMs, addressLists: Date.now() - listsStarted },
    };
  }

  /**
   * What the IPsec tunnel form (#469) offers for this device: its addresses,
   * which interfaces face the internet (the default routes' and the WAN list's),
   * and its IP Cloud name.
   */
  async readIpsecFacts(): Promise<{ addresses: Record<string, string>[]; defaultRoutes: Record<string, string>[]; wan: string[]; cloudName: string | null }> {
    const replies = await this.client.executeMany([
      { command: '/ip/address/print' },
      { command: '/ip/route/print', queries: ['?dst-address=0.0.0.0/0'] },
      { command: '/interface/list/member/print', queries: ['?list=WAN'] },
      { command: '/ip/cloud/print' },
    ]);
    const rows = (i: number) => replies[i].rows ?? [];
    if (replies[0].error) throw replies[0].error;
    const cloud = rows(3)[0];
    return {
      addresses: rows(0),
      defaultRoutes: rows(1),
      wan: rows(2).filter((m) => m.disabled !== 'true').map((m) => m.interface).filter(Boolean),
      cloudName: cloud && (cloud['ddns-enabled'] === 'true' || cloud['ddns-enabled'] === 'yes') && cloud['dns-name'] ? cloud['dns-name'] : null,
    };
  }

  /** One write from utils/ipsecSetup's plan: only its menus, and only add, set and remove. */
  /**
   * What a site-to-site WireGuard tunnel (#626) needs to know about this
   * device, in one round trip: WireGuard interfaces and peers (public keys
   * only, never a private or pre-shared key), addresses, the firewall, the
   * tunnel's routes and the ones to the other end's networks, and OSPF.
   */
  async readWireguardSetup(name: string, farSubnets: string[]): Promise<WgLive> {
    const reads = [
      { command: '/interface/wireguard/print', params: { '.proplist': '.id,name,listen-port,mtu,comment,disabled,running,public-key' } },
      { command: '/interface/wireguard/peers/print', params: { '.proplist': '.id,interface,public-key,allowed-address,endpoint-address,endpoint-port,persistent-keepalive,comment,disabled,dynamic' } },
      { command: '/ip/address/print' }, { command: '/ip/firewall/filter/print' }, { command: '/ip/firewall/nat/print' },
      { command: '/ip/route/print', params: { '.proplist': ROUTE_PROPS }, queries: [`?comment=${wgComment(name)}`] },
      ...farSubnets.map((s) => ({ command: '/ip/route/print', params: { '.proplist': ROUTE_PROPS }, queries: [`?dst-address=${s}`] })),
      ...(farSubnets.length ? [{ command: '/ip/route/print', params: { '.proplist': ROUTE_PROPS }, queries: ['?static=true'] }] : []),
    ];
    const replies = await this.client.executeMany(reads, { timeoutMs: IPSEC_READ_TIMEOUT_MS });
    const rows = (i: number) => { const r = replies[i]; if (r.error) throw r.error; return r.rows ?? []; };
    const seen = new Set<string>();
    const routes = replies.slice(5).flatMap((_, i) => rows(5 + i)).filter((r) => !seen.has(r['.id']) && !!seen.add(r['.id']));
    // OSPF where the device has it; a read that fails is "not known", not "none".
    const ospf = await this.client.executeMany([
      { command: '/routing/ospf/instance/print' }, { command: '/routing/ospf/area/print' }, { command: '/routing/ospf/interface-template/print' },
    ], { timeoutMs: IPSEC_READ_TIMEOUT_MS }).catch(() => null);
    const o = (i: number) => (ospf && !ospf[i].error ? ospf[i].rows ?? [] : null);
    return {
      interfaces: rows(0), peers: rows(1), addresses: rows(2), filter: rows(3), nat: rows(4), routes,
      ospfInstances: o(0), ospfAreas: o(1), ospfTemplates: o(2),
    };
  }

  async writeWireguardSetup(command: string, params: Record<string, string>): Promise<void> {
    const m = /^(.*)\/(add|set|remove)$/.exec(command);
    if (!m || !WG_WRITE_PATHS.has(m[1])) throw new Error(`Not a WireGuard setup write: ${command}`);
    await this.client.execute(command, params);
  }

  async writeIpsec(command: string, params: Record<string, string>): Promise<void> {
    const m = /^(.*)\/(add|set|remove)$/.exec(command);
    if (!m || !IPSEC_WRITE_PATHS.has(m[1])) throw new Error(`Not an IPsec setup write: ${command}`);
    await this.client.execute(command, params);
  }

  /**
   * What ZeroTier setup (#465) needs from this device in one round trip: the
   * package and the device mode, the instance (its public identity only,
   * never the secret key), interfaces, the controller's networks and members,
   * and the firewall. The ZeroTier menus are null before the package is in.
   */
  async readZerotier(): Promise<ZtLive> {
    const replies = await this.client.executeMany([
      { command: '/system/resource/print' },
      { command: '/system/device-mode/print' },
      { command: '/system/package/print' },
      { command: '/zerotier/print', params: { '.proplist': '.id,name,disabled,port,identity.public,state,online,comment' } },
      { command: '/zerotier/interface/print' },
      { command: '/zerotier/controller/print' },
      { command: '/zerotier/controller/member/print' },
      { command: '/ip/firewall/filter/print' },
    ]);
    const rows = (i: number) => {
      const r = replies[i];
      if (r.error) throw r.error;
      return r.rows ?? [];
    };
    const maybe = (i: number) => (replies[i].error && isNoSuchCommand(replies[i].error!) ? null : rows(i));
    return {
      architecture: (this.device as unknown as { architecture?: string | null }).architecture ?? null,
      resource: rows(0)[0] ?? {},
      deviceMode: replies[1].error ? null : rows(1)[0] ?? null,
      packages: rows(2),
      instances: maybe(3), interfaces: maybe(4), controllers: maybe(5), members: maybe(6),
      filter: rows(7),
    };
  }

  /** What Site VLANs (#662) plans a deploy from: the bridges, their VLAN entries and ports. */
  async readSiteVlans(): Promise<SiteVlanLive> {
    const [bridges, bridgeVlans, bridgePorts] = await Promise.all([
      this.client.execute('/interface/bridge/print', { '.proplist': '.id,name,vlan-filtering' }),
      this.client.execute('/interface/bridge/vlan/print', { '.proplist': '.id,bridge,vlan-ids,tagged,untagged,comment,dynamic,disabled' }),
      this.client.execute('/interface/bridge/port/print', { '.proplist': '.id,bridge,interface,pvid,dynamic' }),
    ]);
    return { bridges, bridgeVlans, bridgePorts };
  }

  /** One write from utils/siteVlans' plan. */
  async writeSiteVlans(command: string, params: Record<string, string>): Promise<void> {
    if (!SITE_VLAN_WRITE_COMMANDS.has(command)) throw new Error(`Not a Site VLANs write: ${command}`);
    await this.client.execute(command, params);
  }

  /**
   * What Site Wi-Fi plans from (utils/siteWifi): the radios and their SSIDs,
   * the bridges, and, on legacy wireless, the security profiles. Null when the
   * device has no Wi-Fi.
   */
  async readSiteWifi(): Promise<SiteWifiLive | null> {
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') return null;
    const { capsmanOwned } = await this.partitionRadios();
    const wifi = pkg === 'wifi';
    const replies = await this.client.executeMany([
      { command: wifi ? '/interface/wifi/print' : '/interface/wireless/print' },
      { command: wifi ? '/interface/wifi/radio/print' : '/interface/wireless/security-profiles/print' },
      { command: '/interface/bridge/print', params: { '.proplist': '.id,name,vlan-filtering,pvid' } },
      { command: '/interface/bridge/port/print', params: { '.proplist': '.id,interface,bridge,pvid,frame-types,dynamic' } },
      { command: '/interface/bridge/vlan/print', params: { '.proplist': '.id,bridge,vlan-ids,tagged,untagged,dynamic' } },
      { command: '/system/package/print', params: { '.proplist': 'name,disabled' } },
      // Who is on it, for what replacing a radio's own SSID (#705) would drop.
      { command: wifi ? '/interface/wifi/registration-table/print' : '/interface/wireless/registration-table/print', params: { '.proplist': 'interface,mac-address' } },
      // Site Wi-Fi's weak-signal rules, and the AP's own they go after; and
      // the profiles its interfaces may take their settings from.
      ...(wifi ? [
        { command: '/interface/wifi/access-list/print' }, { command: '/interface/wifi/configuration/print' },
        { command: '/interface/wifi/datapath/print' }, { command: '/interface/wifi/security/print' },
      ] : []),
    ]);
    const rows = (i: number) => { const r = replies[i]; if (r.error) throw r.error; return r.rows ?? []; };
    const packages = replies[5].rows ?? [];
    return {
      pkg, capsmanOwned,
      qcomAc: packages.some((p) => p['name'] === 'wifi-qcom-ac' && p['disabled'] !== 'true'),
      interfaces: rows(0),
      radios: wifi ? (replies[1].rows ?? []) : [],
      securityProfiles: wifi ? [] : rows(1),
      bridges: rows(2), bridgePorts: rows(3), bridgeVlans: rows(4),
      registrations: replies[6].rows ?? [],
      accessList: wifi ? rows(7) : [],
      ...(wifi ? { configurations: replies[8].rows ?? [], datapaths: replies[9].rows ?? [], securities: replies[10].rows ?? [] } : {}),
    };
  }

  /** One write from utils/siteWifi's plan. */
  async writeSiteWifi(command: string, params: Record<string, string>): Promise<void> {
    if (!SITE_WIFI_WRITE_COMMANDS.has(command)) throw new Error(`Not a Site Wi-Fi write: ${command}`);
    await this.client.execute(command, params);
  }

  /** One write from utils/zerotierSetup's plan. */
  async writeZerotier(command: string, params: Record<string, string>): Promise<void> {
    if (!ZT_WRITE_COMMANDS.has(command)) throw new Error(`Not a ZeroTier setup write: ${command}`);
    await this.client.execute(command, params);
  }

  /**
   * What WAN failover (#654) plans against, in one round trip: interfaces,
   * addresses, the default routes, MTM's own failover routes and any route
   * to a probe, the DHCP and PPPoE clients, srcnat, interface lists and their
   * members, bridge ports, DNS servers and the RouterOS version.
   */
  async readWanFailover(probes: string[] = []): Promise<WfLive> {
    const props = `${ROUTE_PROPS},scope,target-scope,check-gateway`;
    const reads = [
      { command: '/system/resource/print', params: { '.proplist': 'version' } },
      { command: '/interface/print', params: { '.proplist': 'name,type,running,disabled' } },
      { command: '/ip/address/print', params: { '.proplist': 'address,interface,actual-interface,disabled,invalid,dynamic' } },
      { command: '/ip/dhcp-client/print', params: { '.proplist': '.id,interface,disabled,add-default-route,default-route-distance,gateway,status' } },
      { command: '/interface/pppoe-client/print', params: { '.proplist': '.id,name,interface,disabled,add-default-route,default-route-distance' } },
      { command: '/ip/firewall/nat/print', queries: ['?chain=srcnat'] },
      { command: '/interface/list/print', params: { '.proplist': '.id,name,comment,builtin' } },
      { command: '/interface/list/member/print', params: { '.proplist': '.id,list,interface,comment,disabled,dynamic' } },
      { command: '/interface/bridge/port/print', params: { '.proplist': 'interface,bridge,disabled' } },
      { command: '/ip/dns/print', params: { '.proplist': 'servers' } },
      { command: '/ip/route/print', params: { '.proplist': props }, queries: ['?dst-address=0.0.0.0/0'] },
      ...[WF_COMMENT.probe, WF_COMMENT.main, WF_COMMENT.backup].map((c) => ({ command: '/ip/route/print', params: { '.proplist': props }, queries: [`?comment=${c}`] })),
      ...probes.map((p) => ({ command: '/ip/route/print', params: { '.proplist': props }, queries: [`?dst-address=${p}/32`] })),
    ];
    const replies = await this.client.executeMany(reads);
    const rows = (i: number) => { const r = replies[i]; if (r.error) throw r.error; return r.rows ?? []; };
    // A device without the PPPoE or DHCP client menus reads as having none.
    const optional = (i: number) => (replies[i].error ? [] : replies[i].rows ?? []);
    const seen = new Set<string>();
    const routes = replies.slice(10).flatMap((_, i) => rows(10 + i)).filter((r) => !r['.id'] || (!seen.has(r['.id']) && !!seen.add(r['.id'])));
    const dns = optional(9)[0]?.servers ?? '';
    return {
      rosMajor: Number(String(rows(0)[0]?.version ?? '7').split('.')[0]) || 7,
      interfaces: rows(1), addresses: rows(2), dhcpClients: optional(3), pppoeClients: optional(4),
      nat: rows(5), lists: rows(6), members: rows(7), bridgePorts: optional(8),
      dnsServers: dns.split(',').map((s) => s.trim()).filter(Boolean),
      routes,
    };
  }

  /** One write from utils/wanFailover's plan. */
  async writeWanFailover(command: string, params: Record<string, string>): Promise<void> {
    if (!WF_WRITE_COMMANDS.has(command)) throw new Error(`Not a WAN failover write: ${command}`);
    await this.client.execute(command, params);
  }

  /** The default routes, for telling which uplink is in use on each poll (#654). */
  async readDefaultRoutes(): Promise<{ routes: Record<string, string>[]; addresses: Record<string, string>[] }> {
    const replies = await this.client.executeMany([
      { command: '/ip/route/print', params: { '.proplist': '.id,dst-address,gateway,immediate-gw,routing-table,distance,active,disabled,dynamic,comment' }, queries: ['?dst-address=0.0.0.0/0'] },
      { command: '/ip/address/print', params: { '.proplist': 'address,interface,actual-interface,disabled,invalid' } },
    ]);
    if (replies[0].error) throw replies[0].error;
    return { routes: replies[0].rows ?? [], addresses: replies[1].error ? [] : replies[1].rows ?? [] };
  }

  /**
   * Where a guest SSID served through CAPsMAN lands on the controller (#517):
   * legacy tunnels guest traffic into a guest bridge of its own; wifi puts it
   * on a VLAN of the bridge, with a VLAN interface for the hotspot. Returns
   * the interface the hotspot binds to.
   */
  async prepareCapsmanGuestTarget(name: string, opts: { flavor: 'wifi' | 'legacy'; bridge: string; vlanId?: number }): Promise<{ target: string; warnings: string[] }> {
    const warnings: string[] = [];
    const bridges = await this.getBridges();
    if (opts.flavor === 'legacy') {
      const guestBridge = `${name}-br`;
      if (!bridges.some((b) => b['name'] === guestBridge)) await this.client.execute('/interface/bridge/add', { name: guestBridge });
      return { target: guestBridge, warnings };
    }
    const bridge = bridges.find((b) => b['name'] === opts.bridge) ?? bridges[0];
    if (!bridge) throw new Error('This router has no bridge to put the guest VLAN on.');
    const vlanId = opts.vlanId!;
    await this.ensureBridgeTaggedMember(bridge['name'], vlanId);
    const vlans = await this.client.execute('/interface/vlan/print').catch(() => [] as Record<string, string>[]);
    const existing = vlans.find((v) => v['interface'] === bridge['name'] && v['vlan-id'] === String(vlanId));
    let target = existing?.['name'] ?? `${name}-vlan${vlanId}`;
    if (!existing) await this.client.execute('/interface/vlan/add', { name: target, 'vlan-id': String(vlanId), interface: bridge['name'] });
    else target = existing['name'];
    if (bridge['vlan-filtering'] !== 'true') {
      warnings.push(`Bridge "${bridge['name']}" has VLAN filtering off, so guest VLAN ${vlanId} isn't kept apart from the LAN here until it's on (Bridges tab). Turning it on can cut off management, so check its ports first.`);
    }
    return { target, warnings };
  }

  /** The guest SSIDs a guest setup created on this device's own radios (known by their tag). */
  async guestVirtualAps(name: string): Promise<string[]> {
    const tag = guestSsidTag(name);
    const pkg = await this.detectWifiPackage();
    if (pkg === 'none') return [];
    const rows = await this.client.execute(pkg === 'wifi' ? '/interface/wifi/print' : '/interface/wireless/print').catch(() => [] as Record<string, string>[]);
    return rows.filter((r) => (r['comment'] ?? '') === tag && r['master-interface']).map((r) => r['name']);
  }

  /** Files, without their contents: to find the hotspot's page directories (#517). */
  async listFiles(): Promise<Record<string, string>[]> {
    return this.client.execute('/file/print', { '.proplist': '.id,name,type' });
  }

  /** One write from utils/hotspotPortal's plan. */
  async writePortal(command: string, params: Record<string, string>): Promise<void> {
    if (!PORTAL_WRITE_COMMANDS.has(command)) throw new Error(`Not a portal write: ${command}`);
    if (command === '/ip/hotspot/profile/set' && Object.keys(params).some((k) => k !== '.id' && k !== 'html-directory-override')) {
      throw new Error('Only the portal pages can be changed here.');
    }
    await this.client.execute(command, params);
  }

  /** End an active PPP session; the client usually dials straight back in. */
  async removePppActive(id: string): Promise<void> {
    await this.client.execute('/ppp/active/remove', { '.id': id });
  }

  // ─── Bridge ────────────────────────────────────────────────────────────────

  async setBridgeVlanFiltering(bridgeName: string, enabled: boolean): Promise<void> {
    const bridges = await this.client.execute('/interface/bridge/print');
    const bridge = bridges.find((b) => b['name'] === bridgeName);
    if (!bridge || !bridge['.id']) throw new Error(`Bridge '${bridgeName}' not found`);
    await this.client.execute('/interface/bridge/set', {
      '.id': bridge['.id'],
      'vlan-filtering': enabled ? 'yes' : 'no',
    });
  }

  /** Spanning tree mode of a bridge (none, stp, rstp, mstp); for the Config Health fix (#239). */
  async setBridgeProtocolMode(bridgeName: string, mode: 'rstp'): Promise<void> {
    const bridges = await this.client.execute('/interface/bridge/print');
    const bridge = bridges.find((b) => b['name'] === bridgeName);
    if (!bridge || !bridge['.id']) throw new Error(`Bridge '${bridgeName}' not found`);
    await this.client.execute('/interface/bridge/set', { '.id': bridge['.id'], 'protocol-mode': mode });
  }

  /** The bridge VLAN table entries of one bridge, as configured. */
  async getBridgeVlanEntries(bridge: string): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/bridge/vlan/print', { detail: '' }, [`?bridge=${bridge}`]);
  }

  async getSystemResource(): Promise<Record<string, string>> {
    const res = await this.client.execute('/system/resource/print');
    return res[0] || {};
  }

  async getSystemIdentity(): Promise<string> {
    const res = await this.client.execute('/system/identity/print');
    return res[0]?.['name'] || '';
  }

  async setBridgePortPvid(bridge: string, port: string, pvid: number): Promise<void> {
    const ports = await this.client.execute('/interface/bridge/port/print', {}, [`?interface=${port}`, `?bridge=${bridge}`]);
    if (ports[0]?.['.id']) {
      await this.client.execute('/interface/bridge/port/set', { '.id': ports[0]['.id'], pvid: String(pvid) });
    }
  }

  // ─── MTU ──────────────────────────────────────────────────────────────────

  /**
   * Set a port's MTU. RouterOS doesn't refuse an MTU above the port's L2 MTU,
   * or an L2 MTU above the hardware's max-l2mtu: it quietly keeps the most it
   * can (checked on a CRS3xx, 7.25), and the save looked successful. So the L2
   * MTU is raised first when it's too small (never lowered: a raised one can
   * be there for VLAN tags or jumbo frames switched through), and the MTU is
   * read back.
   */
  async setInterfaceMtu(name: string, mtu: number): Promise<void> {
    const row = (await this.client.execute('/interface/print', { '.proplist': 'name,mtu,l2mtu,max-l2mtu' }, [`?name=${name}`]))[0];
    const l2 = Number(row?.['l2mtu']);
    const max = Number(row?.['max-l2mtu']);
    if (Number.isFinite(max) && max > 0 && mtu > max) {
      throw new Error(`${name} can't take an MTU of ${mtu}: its hardware goes up to ${max}.`);
    }
    if (Number.isFinite(l2) && l2 > 0 && l2 < mtu) {
      const want = Number.isFinite(max) && max > 0 ? Math.min(mtu + 8, max) : mtu + 8;
      // Logical interfaces (bridge, VLAN) derive their L2 MTU and refuse this; the MTU below still runs.
      await this.client.execute('/interface/set', { numbers: name, l2mtu: String(want) }).catch(() => {});
    }
    await this.client.execute('/interface/set', { numbers: name, mtu: String(mtu) });
    const after = (await this.client.execute('/interface/print', { '.proplist': 'name,mtu,l2mtu' }, [`?name=${name}`]))[0];
    if (after?.['mtu'] && after['mtu'] !== String(mtu)) {
      throw new Error(`RouterOS kept ${name} at MTU ${after['mtu']} rather than ${mtu}` +
        (after['l2mtu'] ? ` (its L2 MTU is ${after['l2mtu']}).` : '.'));
    }
  }

  // ─── PoE ──────────────────────────────────────────────────────────────────

  async setPoeOut(name: string, poeOut: 'auto-on' | 'forced-on' | 'off'): Promise<void> {
    const ports = await this.client
      .execute('/interface/ethernet/poe/print', {}, [`?name=${name}`])
      .catch(() => []);
    if (ports[0]?.['.id']) {
      await this.client.execute('/interface/ethernet/poe/set', {
        '.id': ports[0]['.id'],
        'poe-out': poeOut,
      });
    }
  }

  /**
   * Cut a port's PoE output for `seconds`, then restore it (#291): restarts
   * an AP or camera powered from it. An action, not a configuration change.
   */
  async poePowerCycle(name: string, seconds: number): Promise<void> {
    const ports = await this.client.execute('/interface/ethernet/poe/print', {}, [`?name=${name}`])
      .catch((e) => (e instanceof RouterOSTrapError ? [] : Promise.reject(e)));
    if (!ports[0]?.['.id']) throw new Error(`${name} doesn't supply PoE on this device.`);
    await this.client.execute('/interface/ethernet/poe/power-cycle', { numbers: ports[0]['.id'], duration: `${seconds}s` });
  }

  async getPoEStatus(name: string): Promise<Record<string, string> | null> {
    const result = await this.client
      .execute('/interface/ethernet/poe/print', {}, [`?name=${name}`])
      .catch(() => []);
    return result[0] || null;
  }

  async getAllPoEStatus(): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/ethernet/poe/print', { detail: '' }).catch(() => []);
  }

  async collectPoePower(): Promise<void> {
    try {
      // monitor needs the ports named (`monitor ether9`, or `[find]` for all).
      // Called without, it failed on every PoE switch, so no readings were
      // ever stored and the PoE power-cycle button never appeared (#291).
      const poe = await this.client.execute('/interface/ethernet/poe/print').catch(() => [] as Record<string, string>[]);
      const ids = poe.map((p) => p['.id']).filter(Boolean);
      if (ids.length === 0) return;
      const ports = await this.client
        .execute('/interface/ethernet/poe/monitor', { numbers: ids.join(','), once: '' })
        .catch(() => [] as Record<string, string>[]);
      if (ports.length === 0) return;

      const writeApi = getWriteApi();
      for (const port of ports) {
        const name = port['name'] || port['port-name'] || '';
        if (!name) continue;
        // RouterOS reports poe-out-power itself ("24.3W"); work it out from
        // voltage and current only where it doesn't.
        const watts = port['poe-out-power'] !== undefined
          ? parseFloat(port['poe-out-power']) || 0
          : parseFloat(port['poe-out-voltage'] || '0') * parseFloat(port['poe-out-current'] || '0') / 1000;
        const currentMa = parseFloat(port['poe-out-current'] || '0');
        const voltageV = parseFloat(port['poe-out-voltage'] || '0');
        writeApi.writePoint(
          new Point('poe_power')
            .tag('device_id', String(this.device.id))
            .tag('device_name', this.device.name)
            .tag('port', name)
            .floatField('watts', parseFloat(watts.toFixed(2)))
            .floatField('current_ma', currentMa)
            .floatField('voltage_v', voltageV)
            .timestamp(new Date())
        );
      }
      await writeApi.flush().catch((e) => console.error('InfluxDB PoE flush error:', e));
    } catch (err) {
      console.error(`[${this.device.name}] Failed to collect PoE power:`, err);
    }
  }

  /**
   * Send an SMS through the modem.
   *
   * Used for carrier data-cap resets, where texting a short code lifts a daily
   * throttle. The message is deliberately allowed to be empty — that is exactly
   * what several carriers expect, and an API that refused it would be useless
   * for the case it exists to serve.
   */
  async sendSms(port: string, phoneNumber: string, message = ''): Promise<void> {
    await this.client.execute('/tool/sms/send', {
      port, 'phone-number': phoneNumber, message,
    });
  }

  /**
   * Current byte counters for one interface, for data-cap accounting.
   *
   * The filter is a RouterOS *query word* and has to be passed as one. Smuggled
   * in as a parameter it becomes `=?name=lte1`, which the device rejects with
   * "unknown parameter ?name" — and because that error was being swallowed, the
   * data-cap counter silently read nothing on every poll while the rest of the
   * feature looked healthy. Errors here are logged rather than discarded for
   * exactly that reason.
   */
  async getInterfaceCounters(name: string): Promise<{ rxBytes: number; txBytes: number } | null> {
    let rows: Record<string, string>[] | null = await this.client
      .execute('/interface/print', { stats: '' }, [`?name=${name}`])
      .catch((err) => {
        console.error(`[${this.device.name}] counter read for ${name} failed:`, (err as Error).message);
        return null;
      });

    // Some versions answer a filtered print with nothing at all; falling back to
    // the full list costs one call and removes a whole class of silent zero.
    if (rows && rows.length === 0) {
      rows = await this.client.execute('/interface/print', { stats: '' }).catch(() => null);
    }
    if (!rows) return null;

    const row = rows.find((r) => r['name'] === name);
    if (!row) {
      console.warn(`[${this.device.name}] interface ${name} not present in counter read`);
      return null;
    }
    return {
      rxBytes: parseInt(row['rx-byte'] || '0', 10),
      txBytes: parseInt(row['tx-byte'] || '0', 10),
    };
  }

  // ─── LTE / cellular → Postgres + InfluxDB ─────────────────────────────────

  /**
   * Collect cellular state from every LTE interface on the device.
   *
   * Called on the fast poll (for the signal series) and on the slow poll, where
   * it also refreshes `devices.has_lte`. The device is only contacted when the
   * interface table already shows an LTE interface, so the overwhelming majority
   * of a wired fleet costs one local query and no API call at all.
   *
   * Field handling is deliberately forgiving. What a modem reports depends on
   * its chipset rather than on RouterOS, so a missing value is an ordinary state
   * and never a reason to abandon the rest of the row.
   */
  async collectLte(): Promise<void> {
    try {
      const lteInterfaces = await query<{ name: string }>(
        `SELECT name FROM interfaces WHERE device_id = $1 AND type = 'lte'`,
        [this.device.id],
      );

      if (lteInterfaces.length === 0) {
        // Clear the flag if a modem was removed, so the fast poll stops looking.
        if ((this.device as unknown as { has_lte?: boolean }).has_lte) {
          await query(`UPDATE devices SET has_lte = FALSE WHERE id = $1`, [this.device.id]);
          (this.device as unknown as { has_lte?: boolean }).has_lte = false;
        }
        return;
      }

      if (!(this.device as unknown as { has_lte?: boolean }).has_lte) {
        await query(`UPDATE devices SET has_lte = TRUE WHERE id = $1`, [this.device.id]);
        (this.device as unknown as { has_lte?: boolean }).has_lte = true;
      }

      const configs = await this.client
        .execute('/interface/lte/print', { detail: '' })
        .catch(() => [] as Record<string, string>[]);
      const configByName = new Map(configs.filter(c => c['name']).map(c => [c['name'], c]));

      const writeApi = getWriteApi();

      for (const { name } of lteInterfaces) {
        // `monitor` addresses the interface by name and must be told not to stream.
        const rows = await this.client
          .execute('/interface/lte/monitor', { numbers: name, once: '' })
          .catch(() => [] as Record<string, string>[]);
        if (rows.length === 0) continue;

        const status = parseLteMonitor(rows[0]);
        const config = configByName.get(name) || {};
        const quality = overallQuality(status);

        const previous = await this.previousLteStatus(name);
        await this.recordLteChanges(name, previous, status);

        await query(
          `INSERT INTO lte_interfaces (
             device_id, interface_name, status, data_class, modem_model, modem_revision,
             operator, cell_id, enb_id, sector_id, phy_cell_id, session_uptime_s,
             primary_band, ca_bands, rssi, rsrp, rsrq, sinr, cqi, rank_indicator, mcs,
             dl_modulation, quality, allowed_bands, network_mode, apn_profiles,
             allow_roaming, config_json, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                     $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,NOW())
           ON CONFLICT (device_id, interface_name) DO UPDATE SET
             status = EXCLUDED.status, data_class = EXCLUDED.data_class,
             modem_model = EXCLUDED.modem_model, modem_revision = EXCLUDED.modem_revision,
             operator = EXCLUDED.operator, cell_id = EXCLUDED.cell_id,
             enb_id = EXCLUDED.enb_id, sector_id = EXCLUDED.sector_id,
             phy_cell_id = EXCLUDED.phy_cell_id, session_uptime_s = EXCLUDED.session_uptime_s,
             primary_band = EXCLUDED.primary_band, ca_bands = EXCLUDED.ca_bands,
             rssi = EXCLUDED.rssi, rsrp = EXCLUDED.rsrp, rsrq = EXCLUDED.rsrq,
             sinr = EXCLUDED.sinr, cqi = EXCLUDED.cqi,
             rank_indicator = EXCLUDED.rank_indicator, mcs = EXCLUDED.mcs,
             dl_modulation = EXCLUDED.dl_modulation, quality = EXCLUDED.quality,
             allowed_bands = EXCLUDED.allowed_bands, network_mode = EXCLUDED.network_mode,
             apn_profiles = EXCLUDED.apn_profiles, allow_roaming = EXCLUDED.allow_roaming,
             config_json = EXCLUDED.config_json, updated_at = NOW()`,
          [
            this.device.id, name, status.status, status.dataClass, status.modemModel,
            status.modemRevision, status.operator, status.cellId, status.enbId,
            status.sectorId, status.phyCellId, status.sessionUptimeSeconds,
            status.primaryBand ? JSON.stringify(status.primaryBand) : null,
            JSON.stringify(status.caBands),
            status.rssi, status.rsrp, status.rsrq, status.sinr, status.cqi,
            status.ri, status.mcs, status.dlModulation, quality,
            config['band'] || null, config['network-mode'] || null,
            config['apn-profiles'] || null,
            config['allow-roaming'] ? config['allow-roaming'] === 'yes' : null,
            JSON.stringify({ ...rows[0], ...config }),
          ],
        );

        await this.recordObservedBands(name, status);
        await this.trackDataCap(name);

        // Signal series. Fields are written only when the modem reported them —
        // a zero here would read as a signal no transmitter produces.
        const point = new Point('lte_signal')
          .tag('device_id', String(this.device.id))
          .tag('device_name', this.device.name)
          .tag('interface', name)
          .tag('operator', status.operator || 'unknown')
          .tag('band', status.primaryBand ? `B${status.primaryBand.band}` : 'unknown')
          .timestamp(new Date());

        let hasField = false;
        const addField = (key: string, value: number | null, integer = false) => {
          if (value == null) return;
          if (integer) point.intField(key, Math.round(value));
          else point.floatField(key, value);
          hasField = true;
        };
        addField('rsrp', status.rsrp);
        addField('rsrq', status.rsrq);
        addField('sinr', status.sinr);
        addField('rssi', status.rssi);
        addField('cqi', status.cqi, true);
        addField('rank', status.ri, true);
        addField('mcs', status.mcs, true);
        // Aggregated carriers, primary included — the shape of the link over time.
        point.intField('carriers', status.caBands.length + (status.primaryBand ? 1 : 0));

        if (hasField) writeApi.writePoint(point);
      }
    } catch (error) {
      console.error(`LTE collection failed for ${this.device.name}:`, error);
    }
  }

  /** The modem's SMS settings and inbox (discussion #85). Read live, never stored. */
  async readSms(): Promise<{ settings: Record<string, string> | null; messages: SmsMessage[] }> {
    const [settings, inbox] = await Promise.all([
      this.client.execute('/tool/sms/print').then((r) => r[0] ?? null).catch(() => null),
      this.client.execute('/tool/sms/inbox/print'),
    ]);
    return { settings, messages: smsMessages(inbox) };
  }

  /** Remove inbox messages by id; returns how many went. */
  async removeSms(ids: string[]): Promise<number> {
    let removed = 0;
    for (const id of ids.filter((x) => SMS_ID.test(x))) {
      await this.client.execute('/tool/sms/inbox/remove', { '.id': id });
      removed++;
    }
    return removed;
  }

  /** Last time each device's inbox was cleared of carrier replies: once every few minutes is plenty. */
  private static lastReplySweep = new Map<number, number>();

  /** Remove the carrier's replies to the reset SMS, when the rule asks for it. */
  private async deleteCarrierReplies(interfaceName: string, sender: string): Promise<void> {
    const last = DeviceCollector.lastReplySweep.get(this.device.id) ?? 0;
    if (Date.now() - last < 5 * 60_000) return;
    DeviceCollector.lastReplySweep.set(this.device.id, Date.now());
    const inbox = smsMessages(await this.client.execute('/tool/sms/inbox/print', { '.proplist': '.id,phone' }));
    const replies = messagesFrom(inbox, sender);
    if (!replies.length) return;
    const removed = await this.removeSms(replies.map((m) => m.id));
    console.log(`[DataCap] ${this.device.name}/${interfaceName}: removed ${removed} SMS from ${sender} from the inbox`);
  }

  /**
   * Accumulate cellular usage and fire the carrier's reset SMS when due.
   *
   * Runs on every LTE poll rather than on a timer of its own, because the byte
   * delta is only meaningful between consecutive samples — a separate schedule
   * would either double-count or miss traffic depending on how the two drifted.
   *
   * Failures here are logged and swallowed. A data-cap rule is a convenience;
   * it must never be able to break the collection it rides on.
   */
  private async trackDataCap(interfaceName: string): Promise<void> {
    try {
      const rule = await queryOne<{
        id: number; enabled: boolean; phone_number: string; message: string;
        threshold_bytes: string; margin_pct: number; reset_hour: number; reset_minute: number;
        timezone: string; cooldown_minutes: number; period_key: string | null;
        period_bytes: string; last_rx: string | null; last_tx: string | null;
        last_sent_at: string | null; delete_replies: boolean; reply_sender: string | null;
      }>(
        `SELECT * FROM lte_data_cap_rules WHERE device_id = $1 AND interface_name = $2`,
        [this.device.id, interfaceName]
      );
      if (!rule) return;

      const counters = await this.getInterfaceCounters(interfaceName);
      if (!counters) {
        // A rule that exists but never counts is the failure the user actually
        // sees, so it must not be silent.
        console.warn(`[DataCap] ${this.device.name}/${interfaceName}: no counters available; usage not updated`);
        return;
      }

      const now = new Date();
      // A period only moves forwards. In the repeated hour of a daylight-saving
      // fall-back the local clock goes back past the reset time, and the key
      // flipped back and forth, resetting usage each time (outside review J12).
      const rawKey = periodKey(now, rule.reset_hour, rule.reset_minute, rule.timezone);
      const key = rule.period_key && rawKey < rule.period_key ? rule.period_key : rawKey;

      // A new period starts fresh, but the counter baseline carries over —
      // otherwise the first sample after midnight would be discarded and the
      // traffic between it and the previous poll would vanish.
      const rolled = rule.period_key !== key;
      const prev = rule.last_rx == null || rule.last_tx == null
        ? null
        : { rxBytes: Number(rule.last_rx), txBytes: Number(rule.last_tx) };

      const delta = bytesSince(prev, counters);
      const periodBytes = (rolled ? 0 : Number(rule.period_bytes)) + delta;

      const decision = shouldSend({
        periodBytes,
        thresholdBytes: Number(rule.threshold_bytes),
        marginPct: rule.margin_pct,
        lastSentAt: rolled ? null : (rule.last_sent_at ? new Date(rule.last_sent_at) : null),
        cooldownMinutes: rule.cooldown_minutes,
        enabled: rule.enabled,
      }, now);

      const previousSentAt: Date | null = rule.last_sent_at ? new Date(rule.last_sent_at) : null;
      let sentAt: Date | null = rolled ? null : previousSentAt;
      // Sending the reset SMS zeroes the carrier's counter — that is what the
      // message is for, and it is the alternative to waiting for midnight. Our
      // counter has to follow, or two things go wrong: the bar keeps climbing
      // past an allowance that no longer applies, and usage stays above the
      // threshold so the rule re-fires on every cooldown for the rest of the day.
      let periodBytesAfter = periodBytes;
      if (decision.send) {
        // Claim the send before making it.
        //
        // shouldSend() reads last_sent_at, then two network round trips happen —
        // fetching counters and sending — before it is written back. Data-cap
        // tracking runs from the fast poll, the slow poll and a manual sync, and
        // fast and slow are separate queues that overlap: two of them could both
        // read the same stale last_sent_at, both clear the cooldown, and both
        // send. That is the duplicate pair a user reported.
        //
        // This UPDATE is the decision. Whoever's row comes back won it; anyone
        // else finds the cooldown already satisfied and stands down. The
        // period_key test mirrors the `rolled` rule above: a new period is not
        // bound by the previous period's cooldown.
        const claimed = await query<{ id: number }>(
          `UPDATE lte_data_cap_rules
              SET last_sent_at = $2, period_key = $3
            WHERE id = $1
              AND (
                period_key IS DISTINCT FROM $3
                OR last_sent_at IS NULL
                OR last_sent_at <= $2::timestamptz - (cooldown_minutes * INTERVAL '1 minute')
              )
            RETURNING id`,
          [rule.id, now, key]
        );

        if (claimed.length === 0) {
          console.log(
            `[DataCap] ${this.device.name}/${interfaceName}: another poll already sent the reset SMS; standing down`
          );
          // And writes nothing: its usage and send time are stale, and saving
          // them overwrote the winning poll's reset (J12).
          return;
        } else {
          try {
            await this.sendSms(interfaceName, rule.phone_number, rule.message);
            sentAt = now;
            periodBytesAfter = 0;
            await this.logDataCapSend(interfaceName, 'threshold', rule.phone_number, periodBytes, true, null);
            console.log(`[DataCap] ${this.device.name}/${interfaceName}: reset SMS sent to ${rule.phone_number}`);
          } catch (e) {
            // Give the claim back. Holding it would suppress a real retry for a
            // full cooldown after a send that never happened — and being
            // throttled costs the user more than a duplicate message does.
            sentAt = rolled ? null : previousSentAt;
            await query(
              `UPDATE lte_data_cap_rules SET last_sent_at = $2 WHERE id = $1`,
              [rule.id, sentAt]
            ).catch(() => {});
            await this.logDataCapSend(interfaceName, 'threshold', rule.phone_number, periodBytes, false, (e as Error).message);
            console.error(`[DataCap] ${this.device.name}/${interfaceName}: SMS failed:`, (e as Error).message);
          }
        }
      }

      await query(
        `UPDATE lte_data_cap_rules
            SET period_key = $2, period_bytes = $3, last_rx = $4, last_tx = $5,
                last_sent_at = $6, updated_at = NOW()
          WHERE id = $1`,
        [rule.id, key, periodBytesAfter, counters.rxBytes, counters.txBytes, sentAt]
      );
      if (rule.delete_replies) {
        await this.deleteCarrierReplies(interfaceName, rule.reply_sender || rule.phone_number)
          .catch((e) => console.warn(`[DataCap] ${this.device.name}/${interfaceName}: replies not cleared:`, (e as Error).message));
      }
    } catch (e) {
      console.error(`[DataCap] ${this.device.name}: tracking failed:`, (e as Error).message);
    }
  }

  private async logDataCapSend(
    interfaceName: string, trigger: string, phone: string,
    periodBytes: number, ok: boolean, error: string | null,
  ): Promise<void> {
    await query(
      `INSERT INTO lte_data_cap_sends
         (device_id, interface_name, trigger, phone_number, period_bytes, ok, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [this.device.id, interfaceName, trigger, phone, periodBytes, ok, error]
    ).catch(() => {});
  }

  /** Last stored state for an interface, for comparing consecutive polls. */
  private async previousLteStatus(name: string): Promise<LteStatus | null> {
    const row = await queryOne<{
      cell_id: string | null; session_uptime_s: string | null;
      primary_band: { band: number } | null; ca_bands: { band: number }[] | null;
    }>(
      `SELECT cell_id, session_uptime_s, primary_band, ca_bands
         FROM lte_interfaces WHERE device_id = $1 AND interface_name = $2`,
      [this.device.id, name],
    );
    if (!row) return null;

    // Only the fields detectChanges compares need to be faithful here.
    return {
      status: null, dataClass: null, modemModel: null, modemRevision: null,
      operator: null, cellId: row.cell_id, enbId: null, sectorId: null, phyCellId: null,
      sessionUptimeSeconds: row.session_uptime_s == null ? null : Number(row.session_uptime_s),
      primaryBand: row.primary_band
        ? { band: row.primary_band.band, bandwidthMhz: null, earfcn: null, phyCellId: null, raw: '' }
        : null,
      caBands: (row.ca_bands || []).map(b => ({
        band: b.band, bandwidthMhz: null, earfcn: null, phyCellId: null, raw: '',
      })),
      rssi: null, rsrp: null, rsrq: null, sinr: null,
      cqi: null, ri: null, mcs: null, dlModulation: null,
    };
  }

  /** Persist handovers, re-registrations and band changes seen between polls. */
  private async recordLteChanges(
    name: string, previous: LteStatus | null, next: LteStatus,
  ): Promise<void> {
    const bands = [next.primaryBand, ...next.caBands]
      .filter(Boolean).map(b => b!.band).sort((a, b) => a - b).join(',');

    for (const change of detectChanges(previous, next)) {
      await query(
        `INSERT INTO lte_cell_history
           (device_id, interface_name, kind, detail, cell_id, enb_id, bands, rsrp, sinr)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [this.device.id, name, change.kind, change.detail,
         next.cellId, next.enbId, bands || null, next.rsrp, next.sinr],
      );
    }
  }

  /**
   * Remember which bands have actually served this device.
   *
   * This is the evidence a band lock is checked against later. Scanning is not a
   * dependable alternative — it interrupts service and finds nothing at a site
   * served by one base station — but a band already used here demonstrably works.
   */
  private async recordObservedBands(name: string, status: LteStatus): Promise<void> {
    const bands = [...new Set(
      [status.primaryBand, ...status.caBands].filter(Boolean).map(b => b!.band),
    )];
    for (const band of bands) {
      await query(
        `INSERT INTO lte_observed_bands (device_id, interface_name, band)
         VALUES ($1,$2,$3)
         ON CONFLICT (device_id, interface_name, band) DO UPDATE SET
           last_seen = NOW(), observations = lte_observed_bands.observations + 1`,
        [this.device.id, name, band],
      );
    }
  }

  // ─── Port VLAN config ─────────────────────────────────────────────────────

  async setPortVlanConfig(
    portName: string,
    pvid: number,
    taggedVlans: number[],
    untaggedVlans: number[],
    role?: 'access' | 'trunk',
    replaceTagged = false,
    /** A trunk that drops untagged frames instead of putting them in the PVID's VLAN. */
    taggedOnly = false,
    /**
     * followDot1x: move the port's 802.1X fallback VLANs that were the old
     * PVID to the new one (#656). Off for a timed change, whose change back
     * on the switch only puts the PVID back.
     */
    opts: { followDot1x?: boolean } = {}
  ): Promise<{ notRemoved: number[]; mvrp?: boolean; dot1x?: Dot1xFollow[] }> {
    const bridgePorts = await this.client
      .execute('/interface/bridge/port/print', {}, [`?interface=${portName}`])
      .catch(() => []);

    const bridgePortEntry = bridgePorts[0];
    let dot1x: Dot1xFollow[] = [];
    if (bridgePortEntry?.['.id']) {
      // PVID *and* frame admission. Setting only the PVID left a trunk still
      // accepting untagged frames and an access port still accepting tagged
      // ones, so changing a port's type was half decorative (#151).
      await this.client.execute('/interface/bridge/port/set', {
        '.id': bridgePortEntry['.id'],
        pvid: String(pvid),
        ...(role ? frameTypesFor(role, taggedOnly) : {}),
      });
      if (opts.followDot1x !== false) dot1x = await this.followPvidOnDot1x(portName, bridgePortEntry['pvid'], pvid);
    }
    const followed = dot1x.length ? { dot1x } : {};

    const bridge = bridgePortEntry?.['bridge'] || '';
    if (!bridge) return { notRemoved: [] };

    // A bridge running MVRP (#637) registers its VLANs itself: the port's PVID
    // puts it in its VLAN, and MVRP carries the VLANs over the trunks. So
    // nothing is added to the bridge's VLAN table, which is MVRP's to keep;
    // the port is still taken off the VLANs it leaves.
    const mvrp = await this.client.execute('/interface/bridge/print', {}, [`?name=${bridge}`])
      .then((r) => ['true', 'yes'].includes(String((r[0] as Record<string, string> | undefined)?.['mvrp'] ?? '')))
      .catch(() => false);

    const applyVlan = async (vlanId: number, portRole: 'tagged' | 'untagged'): Promise<void> => {
      const existing = await this.client
        .execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`, `?vlan-ids=${vlanId}`])
        .catch(() => []);

      const plan = planVlanWrite(existing[0], portName, portRole);
      if (plan.action === 'noop') return;

      if (plan.action === 'set') {
        await this.client.execute('/interface/bridge/vlan/set', {
          '.id': plan.id, tagged: plan.tagged, untagged: plan.untagged,
        });
        return;
      }

      // add: either the VLAN had no row at all, or the only row was dynamic and
      // therefore unmodifiable. A static row supersedes the dynamic one.
      await this.client.execute('/interface/bridge/vlan/add', {
        bridge,
        'vlan-ids': String(vlanId),
        tagged: plan.tagged,
        untagged: plan.untagged,
      });
    };

    if (!mvrp) {
      for (const vlanId of taggedVlans) await applyVlan(vlanId, 'tagged');
      for (const vlanId of untaggedVlans) await applyVlan(vlanId, 'untagged');
    }

    // Removal runs after the additions, so the port is never briefly on fewer
    // VLANs than both the old and new configuration agree on (#165). An access
    // port leaves every VLAN but its PVID's: left tagged on them, it kept
    // sending them out tagged and still read as a trunk.
    if (!replaceTagged && role !== 'access') return { notRemoved: [], ...(mvrp ? { mvrp } : {}), ...followed };
    const rows = await this.client
      .execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`])
      .catch(() => []);
    const plan = role === 'access'
      ? planAccessRemovals(rows as Record<string, string>[], bridge, portName, pvid)
      // A trunk keeps one untagged VLAN, its native one, or none when it's tagged-only.
      : planTaggedRemovals(rows as Record<string, string>[], bridge, portName, taggedVlans,
        role === 'trunk' ? (taggedOnly ? null : pvid) : undefined);
    for (const w of plan.writes) {
      await this.client.execute('/interface/bridge/vlan/set', {
        '.id': w.id, tagged: w.tagged, untagged: w.untagged,
      });
    }
    return { notRemoved: plan.mixed, ...(mvrp ? { mvrp } : {}), ...followed };
  }

  /**
   * The port's 802.1X fallback VLANs that were its old PVID, moved to the new
   * one (#656), written right after the PVID so Review changes shows both. A
   * device without 802.1X (SMIPS) or a read that fails moves nothing.
   */
  private async followPvidOnDot1x(port: string, oldPvid: string | undefined, pvid: number): Promise<Dot1xFollow[]> {
    const from = oldPvid && /^\d+$/.test(oldPvid) ? Number(oldPvid) : null;
    if (from === null || from === pvid) return [];
    const servers = await this.client
      .execute('/interface/dot1x/server/print', {}, [`?interface=${port}`])
      .catch(() => [] as Record<string, string>[]);
    const follows = planDot1xPvidFollow(servers, port, from, pvid);
    for (const f of follows) await this.client.execute('/interface/dot1x/server/set', { '.id': f.id, ...f.fields });
    return follows;
  }

  /**
   * Move an interface already in a bridge, such as a radio, to another
   * untagged VLAN: its PVID, an untagged member of that VLAN, and out of the
   * untagged list of the VLAN it was on. Its tagged VLANs and frame
   * admission stay as they are. Adding to the new VLAN alone left the radio
   * untagged in both. Returns VLANs it couldn't leave (range rows).
   */
  async setInterfaceUntaggedVlan(ifaceName: string, vlanId: number): Promise<{ inBridge: boolean; notRemoved: number[] }> {
    const ports = await this.client
      .execute('/interface/bridge/port/print', {}, [`?interface=${ifaceName}`])
      .catch(() => []);
    const bridge = (ports[0] as Record<string, string> | undefined)?.['bridge'];
    if (!bridge) return { inBridge: false, notRemoved: [] };
    await this.setPortVlanConfig(ifaceName, vlanId, [], [vlanId]);
    const rows = await this.client
      .execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`])
      .catch(() => []);
    const plan = planAccessRemovals(rows as Record<string, string>[], bridge, ifaceName, vlanId, { keepTagged: true });
    for (const w of plan.writes) {
      await this.client.execute('/interface/bridge/vlan/set', { '.id': w.id, tagged: w.tagged, untagged: w.untagged });
    }
    return { inBridge: true, notRemoved: plan.mixed };
  }

  /**
   * Ensure a given interface is an untagged member of `vlanId` in the bridge
   * VLAN table. Looks up which bridge the interface belongs to, then either
   * updates an existing VLAN entry or creates a new one.
   */
  async ensureVlanMembership(interfaceName: string, vlanId: number): Promise<void> {
    const bridgePorts = await this.client
      .execute('/interface/bridge/port/print', {}, [`?interface=${interfaceName}`])
      .catch(() => []);
    const bridgePort = (bridgePorts[0] as Record<string, string> | undefined);
    const bridge = bridgePort?.['bridge'];
    if (!bridge) return; // interface not in a bridge yet

    const existing = await this.client
      .execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`, `?vlan-ids=${vlanId}`])
      .catch(() => []);
    const entry = (existing[0] as Record<string, string> | undefined);

    if (entry?.['.id']) {
      const currentTagged = this.parseList(entry['tagged'] || '');
      const currentUntagged = this.parseList(entry['untagged'] || '');
      if (!currentUntagged.includes(interfaceName)) {
        const newUntagged = [...currentUntagged, interfaceName];
        const newTagged = currentTagged.filter(p => p !== interfaceName);
        await this.client.execute('/interface/bridge/vlan/set', {
          '.id': entry['.id'],
          tagged: newTagged.join(','),
          untagged: newUntagged.join(','),
        });
      }
    } else {
      await this.client.execute('/interface/bridge/vlan/add', {
        bridge,
        'vlan-ids': String(vlanId),
        untagged: interfaceName,
      });
    }
  }

  // ─── System Config ────────────────────────────────────────────────────────

  async getSystemConfig(): Promise<{
    identity: string;
    ntp: Record<string, string>;
    dns: Record<string, string>;
  }> {
    const [identity, ntp, dns] = await Promise.all([
      this.client.execute('/system/identity/print').catch(() => [{}]),
      this.client.execute('/system/ntp/client/print').catch(() => [{}]),
      this.client.execute('/ip/dns/print').catch(() => [{}]),
    ]);

    const ntpConfig: Record<string, string> = { ...(ntp[0] as Record<string, string>) };

    // RouterOS v7 removed primary-ntp/secondary-ntp; servers live in a separate list
    if (!ntpConfig['primary-ntp']) {
      const servers = await this.client
        .execute('/system/ntp/client/servers/print')
        .catch(() => []);
      if (servers[0]) ntpConfig['primary-ntp'] = (servers[0] as Record<string, string>)['address'] || '';
      if (servers[1]) ntpConfig['secondary-ntp'] = (servers[1] as Record<string, string>)['address'] || '';
      // The form edits the first two; tell it about the rest so it can say they're kept.
      if (servers.length > 2) ntpConfig['extra-servers'] = String(servers.length - 2);
    }

    // RouterOS 7 DNS returns booleans as "true"/"false" instead of "yes"/"no"
    const dnsRaw = (dns[0] as Record<string, string>) || {};
    const dnsNormalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(dnsRaw)) {
      dnsNormalized[k] = v === 'true' ? 'yes' : v === 'false' ? 'no' : v;
    }

    return {
      identity: (identity[0] as Record<string, string>)?.['name'] || '',
      ntp: ntpConfig,
      dns: dnsNormalized,
    };
  }

  async setSystemIdentity(name: string): Promise<void> {
    await this.client.execute('/system/identity/set', { name });
  }

  /**
   * Change the NTP client, touching only what is given. On RouterOS v7 the
   * servers are a list: the first two entries are set as primary and secondary
   * and any further servers are kept (they used to be deleted on every save).
   * An empty primary or secondary removes that entry.
   */
  async setNtpConfig(opts: { enabled?: boolean; primary?: string; secondary?: string }): Promise<void> {
    const { enabled, primary, secondary } = opts;
    const current = (await this.client.execute('/system/ntp/client/print').catch(() => [{}]))[0] ?? {};
    const isV6 = 'primary-ntp' in current;

    if (isV6) {
      const params: Record<string, string> = {};
      if (enabled !== undefined) params['enabled'] = enabled ? 'yes' : 'no';
      if (primary !== undefined) params['primary-ntp'] = primary || '0.0.0.0';
      if (secondary !== undefined) params['secondary-ntp'] = secondary || '0.0.0.0';
      if (Object.keys(params).length) await this.client.execute('/system/ntp/client/set', params);
      return;
    }

    if (enabled !== undefined) {
      await this.client.execute('/system/ntp/client/set', { enabled: enabled ? 'yes' : 'no' });
    }
    if (primary === undefined && secondary === undefined) return;

    const existing = (await this.client.execute('/system/ntp/client/servers/print')) as Record<string, string>[];
    const first = existing[0]?.['address'] ?? '';
    const second = existing[1]?.['address'] ?? '';
    const wantFirst = primary !== undefined ? primary.trim() : first;
    const wantSecond = secondary !== undefined ? secondary.trim() : second;
    if (wantFirst === first && wantSecond === second) return;

    // Rebuild only the first two slots; everything after them stays as it was.
    const extras = existing.slice(2).map((e) => e['address']).filter(Boolean);
    for (const e of existing) {
      if (e['.id']) await this.client.execute('/system/ntp/client/servers/remove', { '.id': e['.id'] });
    }
    for (const address of [wantFirst, wantSecond, ...extras].filter(Boolean)) {
      await this.client.execute('/system/ntp/client/servers/add', { address });
    }
  }

  /** Change DNS, touching only what is given. */
  async setDnsConfig(opts: { servers?: string; allowRemote?: boolean }): Promise<void> {
    const params: Record<string, string> = {};
    if (opts.servers !== undefined) params['servers'] = opts.servers;
    if (opts.allowRemote !== undefined) params['allow-remote-requests'] = opts.allowRemote ? 'yes' : 'no';
    if (Object.keys(params).length) await this.client.execute('/ip/dns/set', params);
  }

  // ─── IP Addresses ─────────────────────────────────────────────────────────

  async getIpAddresses(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/address/print', { detail: '' }).catch(() => []);
  }

  /** IPv6 addresses; empty when the device has IPv6 off or the menu is unreadable. */
  async getIpv6Addresses(): Promise<Record<string, string>[]> {
    return this.client.execute('/ipv6/address/print', { detail: '' }).catch(() => []);
  }

  async addIpAddress(address: string, interfaceName: string): Promise<void> {
    await this.client.execute('/ip/address/add', { address, interface: interfaceName });
  }

  async removeIpAddress(id: string): Promise<void> {
    await this.client.execute('/ip/address/remove', { numbers: id });
  }

  // ─── Bridges tab (#284) ─────────────────────────────────────────────────

  /** Every bridge with its ports, VLAN entries and addresses, read live. */
  async getBridgesDetail(): Promise<{
    bridges: Record<string, string>[]; ports: Record<string, string>[];
    vlans: Record<string, string>[]; addresses: Record<string, string>[]; interfaces: Record<string, string>[];
    mvrp: Record<string, string>[];
  }> {
    const none = () => [] as Record<string, string>[];
    const [bridges, ports, vlans, addresses, interfaces] = await Promise.all([
      this.client.execute('/interface/bridge/print', { detail: '' }),
      this.client.execute('/interface/bridge/port/print', { detail: '' }).catch(none),
      this.client.execute('/interface/bridge/vlan/print', { detail: '' }).catch(none),
      this.client.execute('/ip/address/print', { detail: '' }).catch(none),
      // Each port's L2 MTU, the ceiling for the bridge's MTU.
      this.client.execute('/interface/print', { '.proplist': 'name,l2mtu,max-l2mtu' }).catch(none),
    ]);
    // What MVRP registered and declared on each port of a bridge running it
    // (#449). A monitor, read once; nothing to show if it fails.
    const mvrpBridges = new Set(bridges.filter((b) => b['mvrp'] === 'true' || b['mvrp'] === 'yes').map((b) => b['name']));
    const mvrpPorts = ports.filter((p) => mvrpBridges.has(p['bridge']) && p['.id'] && p['dynamic'] !== 'true');
    const mvrp = mvrpPorts.length
      ? await this.client.execute('/interface/bridge/port/monitor', { numbers: mvrpPorts.map((p) => p['.id']).join(','), once: '' })
        .then((rows) => rows.map((r, i) => ({ ...r, interface: r['interface'] || mvrpPorts[i]?.['interface'] || '' })))
        .catch(none)
      : [];
    return { bridges, ports, vlans, addresses, interfaces, mvrp };
  }

  /** A bridge port's own settings, by its interface (#449). Static entries only. */
  /**
   * One horizon on several bridge ports (#590), from one read of the port
   * list. Ports that aren't bridge ports are skipped and returned.
   */
  async setBridgePortsHorizon(ifaces: string[], horizon: string): Promise<{ set: string[]; skipped: string[] }> {
    const ports = (await this.client.execute('/interface/bridge/port/print'))
      .filter((p) => p['dynamic'] !== 'true');
    const set: string[] = []; const skipped: string[] = [];
    for (const iface of ifaces) {
      const port = ports.find((p) => p['interface'] === iface);
      if (!port?.['.id']) { skipped.push(iface); continue; }
      await this.setItem('/interface/bridge/port', port['.id'], { horizon });
      set.push(iface);
    }
    return { set, skipped };
  }

  async updateBridgePort(iface: string, fields: Record<string, string>): Promise<void> {
    const port = (await this.client.execute('/interface/bridge/port/print'))
      .find((p) => p['interface'] === iface && p['dynamic'] !== 'true');
    if (!port?.['.id']) throw new Error(`${iface} isn't a port of any bridge on this device.`);
    await this.setItem('/interface/bridge/port', port['.id'], fields);
  }

  async addBridge(fields: Record<string, string>): Promise<void> {
    await this.client.execute('/interface/bridge/add', fields);
  }

  /** Rename, spanning tree, comment, disabled, by bridge name. */
  async updateBridge(name: string, fields: Record<string, string>): Promise<void> {
    const bridge = (await this.client.execute('/interface/bridge/print')).find((b) => b['name'] === name);
    if (!bridge?.['.id']) throw new Error(`There is no bridge called ${name} on this device.`);
    await this.setItem('/interface/bridge', bridge['.id'], fields);
  }

  // ─── Switch chip VLAN table (#278) ───────────────────────────────────────
  // Older chips (Atheros 8327, QCA8337…) keep VLANs here rather than in a
  // VLAN-filtering bridge. Fields are already checked (utils/switchVlanEdit).

  async addSwitchVlan(fields: Record<string, string>): Promise<void> {
    await this.client.execute('/interface/ethernet/switch/vlan/add', fields);
  }

  async updateSwitchVlan(id: string, fields: Record<string, string>): Promise<void> {
    await this.setItem('/interface/ethernet/switch/vlan', id, fields);
  }

  async removeSwitchVlan(id: string): Promise<void> {
    await this.client.execute('/interface/ethernet/switch/vlan/remove', { '.id': id });
  }

  // ─── VLAN interfaces (#309) ──────────────────────────────────────────────
  // Fields are already checked (utils/vlanInterfaceEdit).

  async addVlanInterface(fields: Record<string, string>): Promise<void> {
    await this.client.execute('/interface/vlan/add', fields);
  }

  async updateVlanInterface(id: string, fields: Record<string, string>): Promise<void> {
    await this.setItem('/interface/vlan', id, fields);
  }

  /**
   * Remove a VLAN interface and the addresses on it. RouterOS would leave
   * them behind on a dangling interface ("*C"), marked invalid. Returns the
   * addresses removed.
   */
  async removeVlanInterface(id: string): Promise<string[]> {
    const vlan = (await this.client.execute('/interface/vlan/print')).find((v) => v['.id'] === id);
    if (!vlan?.['name']) throw new Error('That VLAN interface is no longer on the device.');
    const name = vlan['name'];
    const removed: string[] = [];
    for (const menu of ['/ip/address', '/ipv6/address']) {
      const rows = await this.client.execute(`${menu}/print`).catch(() => [] as Record<string, string>[]);
      for (const a of rows) {
        // Dynamic ones (link-local, SLAAC, DHCP) go with the interface anyway.
        if (a['interface'] !== name || a['dynamic'] === 'true' || !a['.id']) continue;
        await this.client.execute(`${menu}/remove`, { '.id': a['.id'] });
        removed.push(a['address'] || '');
      }
    }
    await this.client.execute('/interface/vlan/remove', { '.id': id });
    return removed.filter(Boolean);
  }

  /** A switch port's vlan-mode, vlan-header and default-vlan-id, by port name. */
  async setSwitchPortVlan(name: string, fields: Record<string, string>): Promise<void> {
    const port = (await this.client.execute('/interface/ethernet/switch/port/print'))
      .find((p) => p['name'] === name);
    if (!port?.['.id']) throw new Error(`Switch port ${name} not found`);
    await this.setItem('/interface/ethernet/switch/port', port['.id'], fields);
  }

  /** Edit an address in place (#285): address, interface, comment, disabled; '' clears. */
  async updateIpAddress(id: string, fields: Record<string, string>): Promise<void> {
    await this.setItem('/ip/address', id, fields);
  }

  // ─── Clock / Time ─────────────────────────────────────────────────────────

  async getClockConfig(): Promise<{ date: string; time: string; timezone: string }> {
    const result = await this.client.execute('/system/clock/print').catch(() => [{}]);
    const r = (result[0] || {}) as Record<string, string>;
    // RouterOS date format: "mar/25/2026" → "2026-03-25"
    const months: Record<string, string> = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    let isoDate = '';
    const rosDate = r['date'] || '';
    if (rosDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(rosDate)) {
        // RouterOS 7 may already return ISO format
        isoDate = rosDate;
      } else {
        // RouterOS 6 format: "mar/25/2026"
        const parts = rosDate.split('/');
        if (parts.length === 3) {
          const [mon, day, year] = parts;
          const monthNum = months[mon?.toLowerCase()];
          if (monthNum && day && year) {
            isoDate = `${year}-${monthNum}-${day.padStart(2, '0')}`;
          }
        }
      }
    }
    return {
      date: isoDate,
      time: (r['time'] || '').substring(0, 5), // "HH:MM:SS" → "HH:MM"
      timezone: r['time-zone-name'] || 'UTC',
    };
  }

  async setClockConfig(params: { date?: string; time?: string; timezone?: string }): Promise<void> {
    const months: Record<string, string> = {
      '01': 'jan', '02': 'feb', '03': 'mar', '04': 'apr', '05': 'may', '06': 'jun',
      '07': 'jul', '08': 'aug', '09': 'sep', '10': 'oct', '11': 'nov', '12': 'dec',
    };
    const args: Record<string, string> = {};
    if (params.date) {
      // "2026-03-25" → "mar/25/2026"
      const [year, month, day] = params.date.split('-');
      args['date'] = `${months[month] || 'jan'}/${day}/${year}`;
    }
    if (params.time) args['time'] = params.time.length === 5 ? `${params.time}:00` : params.time;
    if (params.timezone) args['time-zone-name'] = params.timezone;
    if (Object.keys(args).length) {
      await this.client.execute('/system/clock/set', args);
    }
  }

  // ─── Route management ─────────────────────────────────────────────────────

  async addRoute(dstAddress: string, gateway: string, distance?: number, comment?: string, routingTable?: string): Promise<void> {
    const params: Record<string, string> = { 'dst-address': dstAddress, gateway };
    if (routingTable) params['routing-table'] = routingTable;
    if (distance !== undefined) params['distance'] = String(distance);
    if (comment) params['comment'] = comment;
    await this.client.execute('/ip/route/add', params);
  }

  // ─── VRFs (#484) ─────────────────────────────────────────────────────────

  /** The VRFs in order (it decides which one an interface is in), interfaces, addresses and static routes. */
  async readVrf(): Promise<{ vrfs: Record<string, string>[]; interfaces: Record<string, string>[]; addresses: Record<string, string>[]; routes: Record<string, string>[]; services: Record<string, string>[] }> {
    const r = await this.client.executeMany([
      { command: '/ip/vrf/print' },
      { command: '/interface/print', params: { '.proplist': 'name,type,disabled' } },
      { command: '/ip/address/print' },
      { command: '/ip/route/print', params: { '.proplist': '.id,dst-address,gateway,immediate-gw,routing-table,distance,active,dynamic,static,connect,disabled,comment' } },
      { command: '/ip/service/print', params: { '.proplist': 'name,port,vrf,disabled' } },
    ]);
    if (r[0].error) throw r[0].error;
    const rows = (i: number) => r[i].rows ?? [];
    return { vrfs: rows(0), interfaces: rows(1), addresses: rows(2), routes: rows(3), services: rows(4) };
  }

  async addVrf(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/vrf/add', params);
  }

  async setVrf(id: string, params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/vrf/set', { '.id': id, ...params });
  }

  async removeVrf(id: string): Promise<void> {
    await this.client.execute('/ip/vrf/remove', { '.id': id });
  }

  /** Move a VRF before another (`destination`), so it matches before it. */
  async moveVrf(id: string, destination: string): Promise<void> {
    await this.client.execute('/ip/vrf/move', { numbers: id, destination });
  }

  /** True when `name` is a routing table on the device (/routing/table). */
  async routingTableExists(name: string): Promise<boolean> {
    const rows = await this.client.execute('/routing/table/print', { '.proplist': 'name' });
    return rows.some((r) => r['name'] === name);
  }

  /** The IPv4 routes with exactly this comment, or this destination: asked for by the router, so a long table isn't read. */
  async findRoutes(by: 'comment' | 'dst-address', value: string): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/route/print', {}, [`?${by}=${value}`]);
  }

  /** Mark a static route with a comment. */
  async setRouteComment(routeId: string, comment: string): Promise<void> {
    await this.client.execute('/ip/route/set', { '.id': routeId, comment });
  }

  /** A static route into a remote site's tunnel (#711), its traffic leaving from the hub's tunnel address. */
  async addRemoteSiteRoute(r: { dst: string; iface: string; prefSrc: string; comment: string }): Promise<void> {
    await this.client.execute('/ip/route/add', { 'dst-address': r.dst, gateway: r.iface, 'pref-src': r.prefSrc, comment: r.comment });
  }

  async removeRoute(routeId: string): Promise<void> {
    await this.client.execute('/ip/route/remove', { numbers: routeId });
  }

  /** A static IPv6 route (#565 parity). */
  async addIpv6Route(params: { dst: string; gateway: string; distance?: number; comment?: string; table?: string }): Promise<void> {
    await this.client.execute('/ipv6/route/add', {
      'dst-address': params.dst, gateway: params.gateway,
      ...(params.table ? { 'routing-table': params.table } : {}),
      ...(params.distance !== undefined ? { distance: String(params.distance) } : {}),
      ...(params.comment ? { comment: params.comment } : {}),
    });
  }

  async removeIpv6Route(routeId: string): Promise<void> {
    await this.client.execute('/ipv6/route/remove', { numbers: routeId });
  }

  // ─── VLAN management ──────────────────────────────────────────────────────

  /**
   * `mvrpForbidden`: ports that never register or declare this VLAN through MVRP
   * (#449, RouterOS 7.15+). Left out when empty, so older RouterOS, which has no
   * such property, takes the add as before.
   */
  async addBridgeVlan(
    bridge: string, vlanId: number, taggedPorts: string[], untaggedPorts: string[],
    opts: { mvrpForbidden?: string[]; carry?: Record<string, string> } = {},
  ): Promise<void> {
    const params: Record<string, string> = { ...opts.carry, bridge, 'vlan-ids': String(vlanId) };
    if (taggedPorts.length) params['tagged'] = taggedPorts.join(',');
    if (untaggedPorts.length) params['untagged'] = untaggedPorts.join(',');
    if (opts.mvrpForbidden !== undefined) {
      if (opts.mvrpForbidden.length) params['mvrp-forbidden'] = opts.mvrpForbidden.join(',');
      else delete params['mvrp-forbidden'];
    }
    await this.client.execute('/interface/bridge/vlan/add', params);
  }

  /**
   * What an edit keeps from the entry it replaces. An edit removes the entry and
   * adds it back, so without these its comment, its disabled state and its MVRP
   * forbidden ports, set on the device or by an earlier edit, were dropped.
   */
  private static readonly BRIDGE_VLAN_CARRY = ['comment', 'disabled', 'mvrp-forbidden'] as const;

  async updateBridgeVlan(
    bridge: string, vlanId: number, taggedPorts: string[], untaggedPorts: string[],
    opts: { mvrpForbidden?: string[] } = {},
  ): Promise<void> {
    const rows = await this.client
      .execute('/interface/bridge/vlan/print', { detail: '' }, [`?bridge=${bridge}`])
      .catch(() => [] as Record<string, string>[]);
    const old = (rows as Record<string, string>[]).find((e) =>
      e['dynamic'] !== 'true' && expandVlanIds(e['vlan-ids']).includes(vlanId));
    const carry: Record<string, string> = {};
    for (const key of DeviceCollector.BRIDGE_VLAN_CARRY) {
      const v = old?.[key];
      if (v === undefined || v === '') continue;
      // RouterOS prints disabled as true/false; set takes yes/no.
      carry[key] = key === 'disabled' ? (v === 'true' || v === 'yes' ? 'yes' : 'no') : v;
    }
    if (carry['disabled'] === 'no') delete carry['disabled'];
    await this.removeBridgeVlan(bridge, vlanId);
    try {
      await this.addBridgeVlan(bridge, vlanId, taggedPorts, untaggedPorts, { ...opts, carry });
    } catch (err) {
      // The old row is already gone: the VLAN does not exist now.
      throw new PartialApplyError(
        `Updating VLAN ${vlanId} on ${bridge} removed the old entry but adding the new one failed: ${(err as Error).message}`,
        { cause: err },
      );
    }
  }

  async removeBridgeVlan(bridge: string, vlanId: number): Promise<void> {
    // Matching is done here rather than with a `?vlan-ids=` server-side filter:
    // that filter compares the raw string, so it misses a row written as a range
    // or list ("10-20") that nonetheless contains this VLAN — and missing it would
    // fail silently, leaving the VLAN in place while reporting success.
    const entries = await this.client
      .execute('/interface/bridge/vlan/print', { detail: '' }, [`?bridge=${bridge}`])
      .catch(() => []);

    const matches = (entries as Record<string, string>[]).filter((e) =>
      expandVlanIds(e['vlan-ids']).includes(vlanId)
    );

    const multi = matches.find((e) => expandVlanIds(e['vlan-ids']).length > 1);
    if (multi) {
      throw new Error(
        `VLAN ${vlanId} on ${bridge} is part of the multi-VLAN entry "${multi['vlan-ids']}". `
        + `Removing it here would delete every VLAN in that entry, so it must be split on the device first.`
      );
    }

    for (const entry of matches) {
      // Dynamic rows cannot be removed; RouterOS rejects the attempt and the row
      // reappears from the port PVID that created it.
      if (entry['dynamic'] === 'true') continue;
      const id = entry['.id'];
      if (id) await this.client.execute('/interface/bridge/vlan/remove', { numbers: id }).catch(() => {});
    }
  }

  // ─── Bond (LAG / LACP) management ────────────────────────────────────────

  // RouterOS uses '1sec' / '30sec' for lacp-rate, not 'fast' / 'slow'
  private mapLacpRate(rate: string): string {
    if (rate === 'fast') return '1sec';
    if (rate === 'slow') return '30sec';
    return rate;
  }

  // RouterOS uses 'layer-2', 'layer-2-and-3', 'layer-3-and-4'
  private mapHashPolicy(policy: string): string {
    if (policy === 'layer2')   return 'layer-2';
    if (policy === 'layer2+3') return 'layer-2-and-3';
    if (policy === 'layer3+4') return 'layer-3-and-4';
    return policy;
  }

  /**
   * Bridge-port attributes that must survive a port being re-created. PVID above
   * all: re-adding a port without it silently drops the port back to VLAN 1, which
   * breaks tagged management even though the port looks bridged again.
   */
  private static readonly BRIDGE_PORT_CARRY = [
    'pvid', 'frame-types', 'ingress-filtering', 'edge', 'horizon', 'point-to-point',
  ] as const;

  private static carryBridgePortAttrs(port: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!port) return out;
    for (const key of DeviceCollector.BRIDGE_PORT_CARRY) {
      const value = port[key];
      if (value !== undefined && value !== '') out[key] = value;
    }
    return out;
  }

  /** Static VLAN rows on a bridge that list any of `members` as tagged or untagged. */
  private async vlanRowsListing(bridge: string, members: string[]): Promise<Record<string, string>[]> {
    const rows = await this.client.execute('/interface/bridge/vlan/print', {}, [`?bridge=${bridge}`]);
    return rows.filter((r) => r['dynamic'] !== 'true' && r['.id']
      && [...rosList(r['tagged']), ...rosList(r['untagged'])].some((m) => members.includes(m)));
  }

  /**
   * Rewrite VLAN membership after ports were swapped for a bond or back
   * (outside review P2-8). Without this a port tagged on VLAN 20 became a bond
   * that wasn't, and VLAN 20 stopped forwarding across the link.
   */
  private async replaceVlanMembers(
    rows: Record<string, string>[], replace: (list: string[]) => string[],
  ): Promise<string[]> {
    const failures: string[] = [];
    for (const row of rows) {
      const tagged = [...new Set(replace(rosList(row['tagged'])))];
      const untagged = [...new Set(replace(rosList(row['untagged'])))];
      try {
        await this.client.execute('/interface/bridge/vlan/set', {
          '.id': row['.id'], tagged: tagged.join(','), untagged: untagged.join(','),
        });
      } catch (err) {
        failures.push(`VLAN ${row['vlan-ids']} (${(err as Error).message})`);
      }
    }
    return failures;
  }

  async createBond(name: string, slaves: string[], mode: string, opts: {
    lacpRate?: string; hashPolicy?: string; mtu?: number; minLinks?: number;
  }): Promise<void> {
    // Remove each slave from any bridge, recording the first bridge found along
    // with its port settings so the bond can inherit them.
    let originalBridge: string | null = null;
    let carry: Record<string, string> = {};
    const slavePorts: Record<string, string>[] = [];
    for (const slave of slaves) {
      const bridgePorts = await this.client.execute('/interface/bridge/port/print', {}, [`?interface=${slave}`]).catch(() => []);
      for (const bp of bridgePorts) {
        if (!bp['.id']) continue;
        if (!originalBridge) {
          originalBridge = bp['bridge'] ?? null;
          carry = DeviceCollector.carryBridgePortAttrs(bp);
        }
        slavePorts.push(bp);
      }
    }
    // Read VLAN membership before the ports leave the bridge.
    const vlanRows = originalBridge ? await this.vlanRowsListing(originalBridge, slaves) : [];
    // From the first write on, a failure leaves ports unbridged (or a bond half
    // set up): mark it so Change Guard keeps the revert armed. A rejection
    // before anything was written is a plain failure, so the guard disarms
    // rather than reverting (in binary mode, rebooting) an unchanged device.
    let wrote = false;
    try {
      for (const bp of slavePorts) {
        await this.client.execute('/interface/bridge/port/remove', { '.id': bp['.id'] });
        wrote = true;
      }
      const params: Record<string, string> = { name, slaves: slaves.join(','), mode };
      if (opts.lacpRate)   params['lacp-rate'] = this.mapLacpRate(opts.lacpRate);
      if (opts.hashPolicy) params['transmit-hash-policy'] = this.mapHashPolicy(opts.hashPolicy);
      if (opts.mtu)        params['mtu'] = String(opts.mtu);
      if (opts.minLinks != null) params['min-links'] = String(opts.minLinks);
      await this.client.execute('/interface/bonding/add', params);
      wrote = true;
      // Put the new bond into the bridge the slaves came out of. If this fails the
      // member ports are left unbridged — never swallow it, the device may be
      // unreachable and the caller must know.
      if (originalBridge) {
        try {
          await this.client.execute('/interface/bridge/port/add', {
            bridge: originalBridge,
            interface: name,
            ...carry,
          });
        } catch (err) {
          throw new Error(
            `Bond '${name}' was created, but adding it to bridge '${originalBridge}' failed: ` +
            `${(err as Error).message}. The member ports (${slaves.join(', ')}) are no longer bridged ` +
            `and may not forward traffic — check the device.`,
            { cause: err }
          );
        }
        // The bond takes over the VLANs its members carried.
        const failures = await this.replaceVlanMembers(vlanRows, (list) =>
          list.some((m) => slaves.includes(m)) ? [...list.filter((m) => !slaves.includes(m)), name] : list);
        if (failures.length > 0) {
          throw new Error(
            `Bond '${name}' was created and bridged, but moving VLAN membership onto it failed for: ` +
            `${failures.join('; ')}. Those VLANs may not cross the bond — check the device.`
          );
        }
      }
    } catch (err) {
      throw stepFailure(err, wrote);
    }
  }

  async updateBond(name: string, slaves: string[], mode: string, opts: {
    lacpRate?: string; hashPolicy?: string; mtu?: number; minLinks?: number;
  }): Promise<void> {
    const list = await this.client.execute('/interface/bonding/print', {}, [`?name=${name}`]);
    const id = list[0]?.['.id'];
    if (!id) throw new Error(`Bond '${name}' not found on device`);
    const params: Record<string, string> = { '.id': id, slaves: slaves.join(','), mode };
    if (opts.lacpRate)   params['lacp-rate'] = this.mapLacpRate(opts.lacpRate);
    if (opts.hashPolicy) params['transmit-hash-policy'] = this.mapHashPolicy(opts.hashPolicy);
    if (opts.mtu)        params['mtu'] = String(opts.mtu);
    if (opts.minLinks != null) params['min-links'] = String(opts.minLinks);
    await this.client.execute('/interface/bonding/set', params);
  }

  async deleteBond(name: string): Promise<void> {
    const list = await this.client.execute('/interface/bonding/print', {}, [`?name=${name}`]);
    const id = list[0]?.['.id'];
    if (!id) throw new Error(`Bond '${name}' not found on device`);
    const slaves = (list[0]?.['slaves'] ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
    // Capture the bond's bridge membership *and its port settings* before removing
    // it, so the freed slaves can inherit them (notably PVID).
    const bondBridgePorts = await this.client.execute('/interface/bridge/port/print', {}, [`?interface=${name}`]).catch(() => []);
    const bondPort = bondBridgePorts[0];
    const bridgeName = bondPort?.['bridge'] ?? null;
    const carry = DeviceCollector.carryBridgePortAttrs(bondPort);
    const vlanRows = bridgeName ? await this.vlanRowsListing(bridgeName, [name]) : [];

    // Once the bond's bridge port is gone, a failure leaves the bond unbridged.
    let wrote = false;
    try {
      if (bondPort?.['.id']) {
        await this.client.execute('/interface/bridge/port/remove', { '.id': bondPort['.id'] });
        wrote = true;
      }
      await this.client.execute('/interface/bonding/remove', { '.id': id });
    } catch (err) {
      throw stepFailure(err, wrote);
    }

    // Removing a bond releases its slaves as standalone interfaces. If the bond was
    // bridged, put each slave back in that bridge with the same port settings —
    // otherwise the physical ports stop forwarding and the device can drop off the
    // network. A failure here is exactly how a switch goes silently offline, so it
    // is reported rather than swallowed.
    const failures: string[] = [];
    if (bridgeName) {
      for (const slave of slaves) {
        try {
          await this.client.execute('/interface/bridge/port/add', {
            bridge: bridgeName,
            interface: slave,
            ...carry,
          });
        } catch (err) {
          failures.push(`${slave} (${(err as Error).message})`);
        }
      }
    }
    // Each freed port takes back the VLANs the bond carried.
    if (bridgeName && slaves.length > 0) {
      const vlanFailures = await this.replaceVlanMembers(vlanRows, (list) =>
        list.includes(name) ? [...list.filter((m) => m !== name), ...slaves] : list);
      failures.push(...vlanFailures);
    }
    if (failures.length > 0) {
      throw new PartialApplyError(
        `Bond '${name}' was removed, but restoring bridge or VLAN membership on '${bridgeName}' failed for: ` +
        `${failures.join('; ')}. Those ports may not forward traffic — check the device.`
      );
    }
  }

  // ─── Hardware Health ──────────────────────────────────────────────────────

  async getHardware(): Promise<{
    health: Record<string, string>[];
    disks: Record<string, string>[];
  }> {
    const [health, externalDisks, resource] = await Promise.all([
      this.client.execute('/system/health/print').catch(() => []),
      this.client.execute('/disk/print').catch(() => []),
      this.client.execute('/system/resource/print').catch(() => []),
    ]);

    const disks: Record<string, string>[] = [];

    // Internal flash storage from system resource (values are raw bytes)
    const res = (resource[0] || {}) as Record<string, string>;
    const hddTotal = res['hdd-total'] || res['total-hdd-space'] || '';
    const hddFree = res['hdd-free'] || res['free-hdd-space'] || '';
    if (hddTotal) {
      disks.push({
        name: 'flash',
        label: 'Internal Flash',
        type: 'flash',
        total: hddTotal,
        free: hddFree,
      });
    }

    // External / additional disks (values are human-readable, e.g. "7.5GiB")
    for (const d of externalDisks) {
      disks.push(d as Record<string, string>);
    }

    return { health, disks };
  }

  // ─── Firmware updates ─────────────────────────────────────────────────────

  /**
   * Put the device on the configured update channel before checking (#162).
   *
   * Done here because every update check -- manual, daily, fleet-wide and the
   * rollout orchestrator -- goes through checkForUpdates, so no path can check
   * against the wrong channel. Nothing is changed when no channel is set.
   */
  private async applyUpdateChannel(): Promise<void> {
    const [row] = await query<{ update_channel: string | null }>(
      `SELECT update_channel FROM devices WHERE id = $1`, [this.device.id]
    );
    const [setting] = await query<{ value: unknown }>(
      `SELECT value FROM app_settings WHERE key = 'firmware_update_channel'`
    ).catch(() => []);
    const desired = resolveChannel(row?.update_channel, setting?.value);
    if (!desired) return;
    const current = (await this.client.execute('/system/package/update/print'))[0]?.['channel'];
    if (current !== desired) {
      await this.client.execute('/system/package/update/set', { channel: desired });
      console.log(`[${this.device.name ?? this.device.ip_address}] update channel ${current ?? '?'} -> ${desired}`);
    }
  }

  async checkForUpdates(): Promise<Record<string, string>> {
    await this.applyUpdateChannel();
    // Reaches out to MikroTik's servers, so it can outlast the ordinary read
    // timeout on a slow or filtered link. The failure was previously swallowed
    // (.catch(() => {})), which hid a timed-out check and left the caller
    // reading whatever /print happened to return (#136).
    await this.client.execute(
      '/system/package/update/check-for-updates', {}, [], { timeoutMs: UPDATE_CHECK_TIMEOUT_MS }
    );
    // Read the result back once the router has it (#586): some answer the
    // check before it's done, and a fixed 3-second wait read "finding out
    // latest version..." on a slower router, which looked like no update.
    let status: Record<string, string> = {};
    const deadline = Date.now() + UPDATE_SETTLE_MS;
    for (let first = true; first || Date.now() < deadline; first = false) {
      await new Promise<void>((resolve) => setTimeout(resolve, first ? 1500 : 2000));
      const result = await this.client.execute('/system/package/update/print');
      status = (result[0] as Record<string, string>) || {};
      if (updateCheckSettled(status)) break;
    }
    if (status['channel']) {
      await query(`UPDATE devices SET reported_update_channel = $1 WHERE id = $2`, [status['channel'], this.device.id])
        .catch(() => {});
    }
    return status;
  }

  /**
   * Download the pending update without rebooting.
   *
   * Preferred over `install` because it is *verifiable*: afterwards the device
   * reports "Downloaded, please reboot", so the caller can confirm the image is
   * actually on the device before restarting anything. `install` bundles the
   * download and the reboot into one fire-and-forget call whose success cannot
   * be observed — and on at least one CCR it neither downloaded nor rebooted
   * while reporting nothing at all (#firmware).
   */
  /**
   * Download the pending image, returning what the device said while doing it.
   *
   * The command streams one row per progress update -- around seventy for a full
   * image, ending with the outcome. Discarding them, as this used to, threw away
   * both the authoritative result and the percentage the UI had no other way to
   * show; the caller then had to infer completion by polling, which is where the
   * substring bug lived (#141).
   */
  async downloadUpdate(
    timeoutMs = UPDATE_DOWNLOAD_TIMEOUT_MS,
    onProgress?: (p: { percent: number; mib: number | null }) => void,
  ): Promise<DownloadResult> {
    // Blocks until the image has landed -- a minute or more is normal, and the
    // 30-second default read timeout was cutting it off and corrupting the
    // connection (#136). Each progress row is handed on as it arrives (#503).
    const rows = await this.client.execute(
      '/system/package/update/download', {}, [], {
        timeoutMs,
        onRow: onProgress ? (row) => {
          const s = parseUpdateStatus(row['status']);
          if (s.state === 'downloading' && s.percent != null) onProgress({ percent: s.percent, mib: s.mib });
        } : undefined,
      }
    );
    return { status: latestFromStream(rows), peakPercent: peakPercent(rows), rows: rows.length };
  }

  /**
   * Stop a RouterOS download in progress (#586). Nothing is installed until a
   * reboot, so a download can be stopped safely; a download running on
   * another connection ends when this is sent.
   */
  async cancelUpdateDownload(): Promise<void> {
    await this.client.execute('/system/package/update/cancel');
  }

  /** The device's current update status, parsed. */
  async getUpdateStatusParsed(): Promise<UpdateStatus> {
    const rows = await this.client.execute('/system/package/update/print');
    return parseUpdateStatus(rows[0]?.['status']);
  }

  /** The `status` line from /system/package/update, e.g. "Downloaded, please reboot…". */
  async getUpdateStatus(): Promise<string> {
    const rows = await this.client.execute('/system/package/update/print').catch(() => []);
    return (rows[0]?.['status'] || '').trim();
  }

  /** Seconds since the device last booted, for proving a reboot happened. */
  async getUptimeSeconds(): Promise<number | null> {
    const res = await this.getSystemResource().catch(() => ({} as Record<string, string>));
    const raw = res['uptime'];
    if (!raw) return null;
    const units: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
    let total = 0;
    let matched = false;
    for (const [, n, u] of raw.matchAll(/(\d+)([wdhms])/g)) { total += parseInt(n, 10) * units[u]; matched = true; }
    return matched ? total : null;
  }

  // ─── Local firmware mirror (#193) ─────────────────────────────────────────
  //
  // Client side: /system/package/local-update (RouterOS 7.17+) pulls packages
  // from a package server, another RouterOS device, over Winbox.
  // Server side: a read-only login and the packages in a folder of their own.

  async getLocalUpdateSources(): Promise<Record<string, string>[]> {
    return this.client.execute('/system/package/local-update/update-package-source/print');
  }

  async addLocalUpdateSource(address: string, user: string, password: string): Promise<void> {
    await this.client.execute('/system/package/local-update/update-package-source/add', { address, user, password });
  }

  async removeLocalUpdateSource(id: string): Promise<void> {
    await this.client.execute('/system/package/local-update/update-package-source/remove', { numbers: id });
  }

  /** Ask the package server what it holds for this device's architecture. */
  async refreshLocalUpdate(): Promise<void> {
    await this.client.execute('/system/package/local-update/refresh', {}, [], { timeoutMs: 120_000 });
  }

  /** Rows of SOURCE/NAME/VERSION/STATUS (installed, available, scheduled…). */
  async getLocalUpdatePackages(): Promise<Record<string, string>[]> {
    return this.client.execute('/system/package/local-update/print');
  }

  /** Starts in the background; the caller checks the file actually lands. */
  async downloadLocalUpdate(id: string): Promise<void> {
    await this.client.execute('/system/package/local-update/download', { numbers: id }, [], { timeoutMs: 120_000 });
  }

  // ─── Netinstall (#310) ───────────────────────────────────────────────────────

  /**
   * Everything the Netinstall page shows for one device, read in one batch:
   * the package, server entries, cache, devices it sees, settings, and what
   * says where the cache is stored. Menus are empty, not errors, without the package.
   */
  async getNetinstall(): Promise<{
    packages: Record<string, string>[]; entries: Record<string, string>[]; cache: Record<string, string>[];
    devices: Record<string, string>[]; settings: Record<string, string>; files: Record<string, string>[];
    disks: Record<string, string>[]; resource: Record<string, string>; interfaces: Record<string, string>[];
  }> {
    const res = await this.client.executeMany([
      { command: '/system/package/print' },
      { command: '/tool/netinstall/print', params: { detail: '' } },
      { command: '/tool/netinstall/cache/print', params: { detail: '' } },
      { command: '/tool/netinstall/devices/print', params: { detail: '' } },
      { command: '/tool/netinstall/settings/print' },
      // Only top-level names: whether a flash folder exists.
      { command: '/file/print', params: { '.proplist': 'name,type' } },
      { command: '/disk/print', params: { detail: '' } },
      { command: '/system/resource/print' },
      { command: '/interface/print', params: { '.proplist': 'name,type,disabled' } },
    ]);
    const rows = (i: number) => res[i]?.rows ?? [];
    // Without the package list there's nothing to show; the netinstall menus are missing without the package.
    if (res[0]?.error) throw res[0].error;
    const packages = rows(0);
    return {
      packages,
      entries: rows(1), cache: rows(2), devices: rows(3), settings: rows(4)[0] ?? {},
      files: rows(5).filter((f) => !String(f.name ?? '').includes('/')),
      disks: rows(6), resource: rows(7)[0] ?? {}, interfaces: rows(8),
    };
  }

  async addNetinstallEntry(params: Record<string, string>): Promise<void> {
    await this.client.execute('/tool/netinstall/add', params);
  }

  async setNetinstallEntry(id: string, params: Record<string, string>): Promise<void> {
    await this.client.execute('/tool/netinstall/set', { numbers: id, ...params });
  }

  async removeNetinstallEntry(id: string): Promise<void> {
    await this.client.execute('/tool/netinstall/remove', { numbers: id });
  }

  async addNetinstallCache(params: Record<string, string>): Promise<void> {
    await this.client.execute('/tool/netinstall/cache/add', params);
  }

  async removeNetinstallCache(id: string): Promise<void> {
    await this.client.execute('/tool/netinstall/cache/remove', { numbers: id });
  }

  async setNetinstallCacheDirectory(dir: string): Promise<void> {
    await this.client.execute('/tool/netinstall/settings/set', { 'cache-directory': dir });
  }

  /** Reinstall a device that's waiting. Reformats it. */
  async startNetinstall(params: Record<string, string>): Promise<void> {
    await this.client.execute('/tool/netinstall/devices/install', params);
  }

  async clearNetinstallDevices(): Promise<void> {
    await this.client.execute('/tool/netinstall/devices/clear');
  }

  /**
   * Install or remove one extra package. RouterOS 7 marks the change and
   * `apply-changes` makes it, rebooting the device, so the session ends:
   * RouterOS sends !fatal or just closes it, whatever the wording. Only a
   * refusal (a !trap) means it didn't happen.
   */
  async changePackage(id: string, enable: boolean): Promise<void> {
    await this.client.execute(enable ? '/system/package/enable' : '/system/package/disable', { numbers: id });
    try {
      await this.client.execute('/system/package/apply-changes', {}, [], { timeoutMs: 30_000 });
    } catch (err) {
      if (err instanceof RouterOSTrapError) throw err;
    }
  }

  /** What the last update check found (installed and latest version), without checking again. */
  async getUpdateVersions(): Promise<Record<string, string>> {
    return (await this.client.execute('/system/package/update/print'))[0] ?? {};
  }

  /** Installed packages and which of them are disabled, read live. */
  async getPackageState(): Promise<{ installed: string[]; disabled: string[] }> {
    const rows = await this.client.execute('/system/package/print');
    const on = rows.filter((p) => p['available'] !== 'true' && p['name']);
    return {
      installed: [...new Set(on.map((p) => p['name']))].sort(),
      disabled: [...new Set(on.filter((p) => p['disabled'] === 'true').map((p) => p['name']))].sort(),
    };
  }

  /** Installed packages, read live (RouterOS 7 marks the rest available=true). */
  async getInstalledPackages(): Promise<string[]> {
    const rows = await this.client.execute('/system/package/print');
    return [...new Set(rows.filter((p) => p['available'] !== 'true' && p['name']).map((p) => p['name']))].sort();
  }

  /** Every file on the device, for confirming a download landed. */
  /** Disks (SD, USB, NVMe, RAM) and their mount points; none on a device without any. */
  async getDisks(): Promise<Record<string, string>[]> {
    return this.client.execute('/disk/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async getFiles(): Promise<Record<string, string>[]> {
    return this.client.execute('/file/print');
  }

  async getUsers(): Promise<Record<string, string>[]> {
    return this.client.execute('/user/print');
  }

  /**
   * The package server login and its group. local-update lists packages with
   * read and winbox but downloads them over file access, which RouterOS's
   * built-in read group lacks (it has !ftp): with it, devices see the packages
   * and every download quietly fails. So the login gets a group of its own,
   * kept to the given policy on every run.
   */
  async ensureMirrorUser(name: string, group: string, policy: string, password: string, comment: string): Promise<'created' | 'updated'> {
    const groups = await this.client.execute('/user/group/print');
    const g = groups.find((r) => r['name'] === group);
    if (g?.['.id']) await this.client.execute('/user/group/set', { numbers: g['.id'], policy, comment });
    else await this.client.execute('/user/group/add', { name: group, policy, comment });

    const existing = (await this.getUsers()).find((u) => u['name'] === name);
    if (existing?.['.id']) {
      await this.client.execute('/user/set', { numbers: existing['.id'], group, password, comment });
      return 'updated';
    }
    await this.client.execute('/user/add', { name, group, password, comment });
    return 'created';
  }

  async removeUserGroup(group: string): Promise<boolean> {
    const g = (await this.client.execute('/user/group/print')).find((r) => r['name'] === group);
    if (!g?.['.id']) return false;
    await this.client.execute('/user/group/remove', { numbers: g['.id'] });
    return true;
  }

  async removeUserByName(name: string): Promise<boolean> {
    const existing = (await this.getUsers()).find((u) => u['name'] === name);
    if (!existing?.['.id']) return false;
    await this.client.execute('/user/remove', { numbers: existing['.id'] });
    return true;
  }

  /** Files whose name starts with a prefix, such as "mtm-packages/". */
  async getFilesUnder(prefix: string): Promise<Record<string, string>[]> {
    const rows = await this.client.execute('/file/print');
    return rows.filter((r) => (r['name'] || '').startsWith(prefix));
  }

  async removeFileById(id: string): Promise<void> {
    await this.client.execute('/file/remove', { numbers: id });
  }

  async installUpdate(): Promise<void> {
    // It downloads, then reboots: planned downtime, with time for the
    // download (#674).
    await expectReboot(this.device.id, PLANNED_REBOOT_MIN + 5);
    await this.client.execute('/system/package/update/install');
  }

  async checkRouterboardUpgrade(): Promise<{ currentFirmware: string; upgradeFirmware: string; upgradeAvailable: boolean }> {
    const result = await this.client.execute('/system/routerboard/print').catch(() => [] as Record<string, string>[]);
    const rb = (result[0] as Record<string, string>) || {};
    const currentFirmware = (rb['current-firmware'] || '').trim();
    const upgradeFirmware = (rb['upgrade-firmware'] || '').trim();
    // Newer, not just different: after a RouterOS downgrade RouterOS offers an
    // older RouterBOOT than the one installed, which isn't an upgrade (#372).
    const upgradeAvailable = Boolean(upgradeFirmware && currentFirmware && compareRosVersions(upgradeFirmware, currentFirmware) > 0);
    return { currentFirmware, upgradeFirmware, upgradeAvailable };
  }

  async installRouterboardUpgrade(): Promise<void> {
    await this.client.execute('/system/routerboard/upgrade');
    // Let the bootloader write settle before asking for the reboot.
    await new Promise((r) => setTimeout(r, 3000));
    // Through reboot(), which expects the session to die. Calling /system/reboot
    // directly reported "Connection closed" as a failed RouterBOOT upgrade
    // whenever the socket closed before RouterOS acknowledged the command, a
    // race, which is why it was rare (#141).
    await this.reboot();
  }

  /**
   * Reboot the device.
   *
   * A reboot that works necessarily kills the session that asked for it, so the
   * transport error that follows is the *expected* outcome, not a failure. Left
   * unhandled it surfaced as "Update failed before reboot: Connection closed" on
   * a device that had in fact rebooted and upgraded correctly.
   */
  async reboot(): Promise<void> {
    // Said first, so the poll that finds it gone doesn't alert (#442).
    await expectReboot(this.device.id);
    try {
      await this.client.execute('/system/reboot');
    } catch (e) {
      const msg = (e as Error).message || '';
      if (/closed|reset|EPIPE|not connected|timed? ?out|socket/i.test(msg)) {
        // Usually the reboot taking the session down. Logged, because when the
        // device didn't in fact reboot this line is the only trace of why.
        console.log(`[Reboot] ${this.device.name}: ${msg} (taken as the reboot dropping the session)`);
        return;
      }
      throw e;
    }
  }

  // ─── Ethernet monitor / SFP DDM ───────────────────────────────────────────

  async getPortMonitor(name: string): Promise<Record<string, string>> {
    const results = await this.client
      .execute('/interface/ethernet/monitor', { numbers: name, once: '' })
      .catch(() => []);
    return (results[0] as Record<string, string>) || {};
  }

  async setFecMode(name: string, fecMode: string): Promise<void> {
    await this.client.execute('/interface/ethernet/set', { numbers: name, 'fec-mode': fecMode });
  }

  async setFlowControl(name: string, txFc?: string, rxFc?: string): Promise<void> {
    const params: Record<string, string> = { numbers: name };
    if (txFc) params['tx-flow-control'] = txFc;
    if (rxFc) params['rx-flow-control'] = rxFc;
    if (Object.keys(params).length > 1) await this.client.execute('/interface/ethernet/set', params);
  }

  async setAutoNegotiation(name: string, autoNeg: boolean, speed?: string): Promise<void> {
    const params: Record<string, string> = {
      numbers: name,
      'auto-negotiation': autoNeg ? 'yes' : 'no',
    };
    if (!autoNeg && speed) params['speed'] = speed;
    await this.client.execute('/interface/ethernet/set', params);
  }

  // ─── Routing Protocols ────────────────────────────────────────────────────

  async getOspfData(): Promise<{
    instances: Record<string, string>[];
    areas: Record<string, string>[];
    ranges: Record<string, string>[];
    interfaceTemplates: Record<string, string>[];
    neighbors: Record<string, string>[];
    interfaceLists: string[];
    pppoeServers: number;
  }> {
    const [instances, areas, ranges, interfaceTemplates, neighbors, lists, pppoe] = await Promise.all([
      this.client.execute('/routing/ospf/instance/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      this.client.execute('/routing/ospf/area/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      // Area ranges (#606): the summaries an area border router advertises.
      this.client.execute('/routing/ospf/area/range/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      // ROS7 uses interface-template, ROS6 uses interface
      this.client.execute('/routing/ospf/interface-template/print', { detail: '' })
        .catch(() => this.client.execute('/routing/ospf/interface/print', { detail: '' }).catch(() => [] as Record<string, string>[])),
      this.client.execute('/routing/ospf/neighbor/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      // A template can name an interface list too, and PPPoE sessions only ever come as one (#659).
      this.client.execute('/interface/list/print', { '.proplist': 'name' }).catch(() => [] as Record<string, string>[]),
      this.client.execute('/interface/pppoe-server/server/print', { '.proplist': 'disabled' }).catch(() => [] as Record<string, string>[]),
    ]);
    return {
      instances, areas, ranges, interfaceTemplates, neighbors,
      interfaceLists: lists.map((l) => l['name']).filter((n) => n && n !== 'none'),
      pppoeServers: pppoe.filter((p) => p['disabled'] !== 'true').length,
    };
  }

  /** IS-IS on one device (#564): instances, interfaces, adjacencies and the link-state database. */
  async getIsisData(): Promise<{
    instances: Record<string, string>[]; interfaces: Record<string, string>[];
    neighbors: Record<string, string>[]; lsps: IsisLsp[]; supported: boolean;
  }> {
    const absent = (e: unknown) => (e instanceof RouterOSTrapError ? null : Promise.reject(e));
    const instances = await this.client.execute('/routing/isis/instance/print', { detail: '' }).catch(absent);
    // RouterOS before 7.13 has no IS-IS menu at all.
    if (instances === null) return { instances: [], interfaces: [], neighbors: [], lsps: [], supported: false };
    if (instances.length === 0) return { instances, interfaces: [], neighbors: [], lsps: [], supported: true };
    const [interfaces, neighbors, lsps] = await Promise.all([
      this.client.execute('/routing/isis/interface/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      this.client.execute('/routing/isis/neighbor/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      this.client.execute('/routing/isis/lsp/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
    ]);
    return { instances, interfaces, neighbors, lsps: isisLspsFrom(lsps), supported: true };
  }

  async addOspfInstance(params: Record<string, string>): Promise<void> {
    await this.client.execute('/routing/ospf/instance/add', params);
  }

  /** Remove an OSPF instance, but not while an area still belongs to it (#629). */
  async removeOspfInstance(id: string): Promise<void> {
    const inst = (await this.client.execute('/routing/ospf/instance/print')).find((i) => i['.id'] === id);
    if (!inst) throw new Error('That OSPF instance is no longer on the device.');
    const areas = (await this.client.execute('/routing/ospf/area/print').catch(() => [] as Record<string, string>[]))
      .filter((a) => a['instance'] === inst['name']);
    if (areas.length) {
      throw new Error(`OSPF instance ${inst['name']} still has ${areas.length} area${areas.length === 1 ? '' : 's'} (${areas.map((a) => a['name']).join(', ')}): remove ${areas.length === 1 ? 'it' : 'them'} first.`);
    }
    await this.client.execute('/routing/ospf/instance/remove', { '.id': id });
  }

  async addOspfArea(params: Record<string, string>): Promise<void> {
    // RouterOS calls it area-id; `area` was rejected (outside review C7).
    const { area, ...rest } = params;
    if (area !== undefined && rest['area-id'] === undefined) rest['area-id'] = area;
    await this.client.execute('/routing/ospf/area/add', rest);
  }

  /**
   * Remove an area, but not while an interface template still uses it: RouterOS
   * would remove it anyway and leave the templates inactive (#659, 7.25).
   */
  async removeOspfArea(id: string): Promise<void> {
    const area = (await this.client.execute('/routing/ospf/area/print')).find((a) => a['.id'] === id);
    if (!area) throw new Error('That OSPF area is no longer on the device.');
    const used = (await this.client.execute('/routing/ospf/interface-template/print').catch(() => [] as Record<string, string>[]))
      .filter((t) => t['area'] === area['name']);
    if (used.length) {
      throw new Error(`OSPF area ${area['name']} still has ${used.length} interface template${used.length === 1 ? '' : 's'}: remove ${used.length === 1 ? 'it' : 'them'} first.`);
    }
    await this.client.execute('/routing/ospf/area/remove', { '.id': id });
  }

  /** Change an OSPF instance's router ID, filters, default route and redistribution (#659). */
  async setOspfInstance(id: string, set: Record<string, string>, unset: string[]): Promise<void> {
    if (Object.keys(set).length) await this.client.execute('/routing/ospf/instance/set', { '.id': id, ...set });
    for (const k of unset) await this.client.execute('/routing/ospf/instance/unset', { numbers: id, 'value-name': k });
  }

  // OSPF interface templates (#659): RouterOS 7 only; 6 has /routing ospf interface and network instead.
  private async ospfTemplateCall(command: string, params: Record<string, string>): Promise<void> {
    try {
      await this.client.execute(`/routing/ospf/interface-template/${command}`, params);
    } catch (err) {
      // The message, not the trap category: 0 also means "no such item".
      if (err instanceof RouterOSTrapError && /^no such command/i.test(err.message)) {
        throw new Error('OSPF interface templates need RouterOS 7.', { cause: err });
      }
      throw err;
    }
  }

  async addOspfTemplate(params: Record<string, string>): Promise<void> {
    await this.ospfTemplateCall('add', params);
  }

  /** Change a template: unset first what the form turned off (passive is a flag), then set the rest. */
  async setOspfTemplate(id: string, params: Record<string, string>, unset: string[]): Promise<void> {
    for (const k of unset) await this.ospfTemplateCall('unset', { numbers: id, 'value-name': k }).catch(() => undefined);
    await this.ospfTemplateCall('set', { '.id': id, ...params });
  }

  async removeOspfTemplate(id: string): Promise<void> {
    await this.ospfTemplateCall('remove', { '.id': id });
  }

  /**
   * Run OSPF passive on every PPPoE session (#659): an interface list the
   * PPPoE profiles fill as sessions connect, and one passive template on it.
   */
  async setupOspfPppoePassive(area: string): Promise<{ steps: string[]; profiles: string[] }> {
    const read = (path: string, params: Record<string, string> = {}) =>
      this.client.execute(path, params).catch(() => [] as Record<string, string>[]);
    const [servers, secrets, profiles, lists, templates, areas] = await Promise.all([
      read('/interface/pppoe-server/server/print'),
      // Never the passwords.
      read('/ppp/secret/print', { '.proplist': 'name,service,profile,disabled' }),
      read('/ppp/profile/print'),
      read('/interface/list/print', { '.proplist': '.id,name' }),
      read('/routing/ospf/interface-template/print'),
      read('/routing/ospf/area/print', { '.proplist': '.id,name' }),
    ]);
    const plan = planPppoePassive({ servers, secrets, profiles, lists, templates, areas }, area);
    if ('error' in plan) throw new Error(plan.error);
    for (const step of plan.steps) {
      if (!PPPOE_WRITE_COMMANDS.has(step.command)) throw new Error(`Refusing ${step.command}`);
      await this.client.execute(step.command, step.params);
    }
    return { steps: plan.steps.map((st) => st.description), profiles: plan.profiles };
  }

  /**
   * Change an area (#606): what the form left empty goes back to RouterOS's
   * default, first, as RouterOS won't make an area normal while it still has
   * no-summaries.
   */
  async setOspfArea(id: string, params: Record<string, string>, unset: string[]): Promise<void> {
    for (const k of unset) await this.client.execute('/routing/ospf/area/unset', { numbers: id, 'value-name': k }).catch(() => undefined);
    await this.client.execute('/routing/ospf/area/set', { '.id': id, ...params });
  }

  async addOspfRange(params: Record<string, string>): Promise<void> {
    await this.client.execute('/routing/ospf/area/range/add', params);
  }

  async setOspfRange(id: string, params: Record<string, string>, unsetCost: boolean): Promise<void> {
    await this.client.execute('/routing/ospf/area/range/set', { '.id': id, ...params });
    if (unsetCost) await this.client.execute('/routing/ospf/area/range/unset', { numbers: id, 'value-name': 'cost' }).catch(() => undefined);
  }

  async removeOspfRange(id: string): Promise<void> {
    await this.client.execute('/routing/ospf/area/range/remove', { '.id': id });
  }

  async getBgpData(): Promise<{
    connections: Record<string, string>[];
    sessions: Record<string, string>[];
    templates: Record<string, string>[];
    /** RouterOS 7.20+ (and 6): the instances, which carry the local AS. */
    instances: Record<string, string>[];
    /** RouterOS 6 peers: no advertised-networks list, local address or affinity on them (#629). */
    ros6: boolean;
    /** RouterOS 7.20 and later: instances carry the AS, and MTM can add and change them (#629). */
    instanceMenu: boolean;
  }> {
    // ROS7 uses /routing/bgp/connection, ROS6 uses /routing/bgp/peer
    let ros6 = false;
    const [connections, sessions, templates] = await Promise.all([
      this.client.execute('/routing/bgp/connection/print', { detail: '' })
        .catch(() => { ros6 = true; return this.client.execute('/routing/bgp/peer/print', { detail: '' }).catch(() => [] as Record<string, string>[]); }),
      this.client.execute('/routing/bgp/session/print', { detail: '' }).catch(() => [] as Record<string, string>[]),
      this.client.execute('/routing/bgp/template/print', { detail: '' })
        .catch(() => this.client.execute('/routing/bgp/instance/print', { detail: '' }).catch(() => [] as Record<string, string>[])),
    ]);
    let instanceMenu = !ros6;
    const instances = await this.client.execute('/routing/bgp/instance/print').catch(() => { instanceMenu = false; return [] as Record<string, string>[]; });
    return { connections, sessions, templates, instances, ros6, instanceMenu };
  }

  /**
   * Add a BGP connection the way this RouterOS version wants it:
   *  - 7.20+: connections belong to an instance, which carries the local AS.
   *    The named or only instance is used; with none, one is created from the
   *    local AS given.
   *  - 7.0–7.19: no instance menu; the local AS goes on the connection.
   *  - 6: a peer, under the default instance.
   * The old version tried a 7 add and fell back to a 6 one on any error, so a
   * 7.20+ device got "missing =instance=" reported as a peer error.
   */
  async addBgpConnection(c: BgpConnectionInput): Promise<{ instanceCreated?: string }> {
    const trapOr = <T>(fallback: T) => (e: unknown) => (e instanceof RouterOSTrapError ? fallback : Promise.reject(e));
    const ros7 = await this.client.execute('/routing/bgp/connection/print').then(() => true, trapOr(false));
    // A new connection only needs what was given: nothing to clear.
    if (!ros7) {
      if (!c.remoteAs) throw new Error('Enter the remote AS: RouterOS 6 needs it.');
      await this.client.execute('/routing/bgp/peer/add', {
        name: c.name, 'remote-address': c.remoteAddress, 'remote-as': c.remoteAs, ...bgpOptionParams(c.options, true).set,
      });
      return {};
    }
    // No remote AS: RouterOS 7 takes the one the peer gives (#629).
    const base = { name: c.name, 'remote.address': c.remoteAddress, ...(c.remoteAs ? { 'remote.as': c.remoteAs } : {}), 'local.role': c.role, ...bgpOptionParams(c.options).set };
    const instances = await this.client.execute('/routing/bgp/instance/print').then((r) => r, trapOr(null));
    if (instances === null) {
      if (!c.localAs) throw new Error('Enter the local AS: this RouterOS version sets it on each connection.');
      await this.client.execute('/routing/bgp/connection/add', { ...base, as: c.localAs });
      return {};
    }
    let instance = c.instance;
    let instanceCreated: string | undefined;
    if (instance) {
      if (!instances.some((i) => i['name'] === instance)) throw new Error(`There's no BGP instance called ${instance} on this device.`);
    } else if (instances.length === 1) {
      instance = instances[0]['name'];
    } else if (instances.length > 1) {
      throw new Error(`This device has ${instances.length} BGP instances; choose which one the connection belongs to.`);
    } else {
      if (!c.localAs) throw new Error('Enter the local AS: this device has no BGP instance yet, and one is created with it.');
      instance = 'default';
      await this.client.execute('/routing/bgp/instance/add', { name: instance, as: c.localAs, comment: 'created by MikroMan' });
      instanceCreated = instance;
    }
    await this.client.execute('/routing/bgp/connection/add', { ...base, instance: instance! });
    return { instanceCreated };
  }

  /**
   * Change a connection (#629): its peer, role and options. Its instance and
   * local AS stay as they are. A filter or affinity left empty is unset.
   */
  async editBgpConnection(id: string, c: BgpConnectionInput): Promise<void> {
    const trapOr = <T>(fallback: T) => (e: unknown) => (e instanceof RouterOSTrapError ? fallback : Promise.reject(e));
    const ros7 = await this.client.execute('/routing/bgp/connection/print').then(() => true, trapOr(false));
    const menu = ros7 ? '/routing/bgp/connection' : '/routing/bgp/peer';
    const { set, unset } = bgpOptionParams(c.options, !ros7);
    if (!ros7 && !c.remoteAs) throw new Error('Enter the remote AS: RouterOS 6 needs it.');
    const peer: Record<string, string> = ros7
      ? { name: c.name, 'remote.address': c.remoteAddress, ...(c.remoteAs ? { 'remote.as': c.remoteAs } : {}), 'local.role': c.role }
      : { name: c.name, 'remote-address': c.remoteAddress, 'remote-as': c.remoteAs! };
    if (ros7 && !c.remoteAs) unset.push('remote.as');
    await this.client.execute(`${menu}/set`, { '.id': id, ...peer, ...set });
    for (const name of unset) await this.client.execute(`${menu}/unset`, { numbers: id, 'value-name': name });
  }

  // ─── BGP instances (#629): RouterOS 7.20 and later ───────────────────────

  async addBgpInstance(i: BgpInstanceInput): Promise<void> {
    await this.client.execute('/routing/bgp/instance/add', {
      name: i.name, as: i.as, ...(i.routerId ? { 'router-id': i.routerId } : {}), ...(i.comment ? { comment: i.comment } : {}),
    });
  }

  /**
   * Change an instance's AS, router ID or comment. Its name stays: the
   * connections in it name it. A router ID or comment left empty is unset.
   */
  async setBgpInstance(id: string, i: BgpInstanceInput): Promise<void> {
    const inst = (await this.client.execute('/routing/bgp/instance/print')).find((x) => x['.id'] === id);
    if (!inst) throw new Error('That BGP instance is no longer on the device.');
    if (inst['name'] !== i.name) throw new Error('An instance can\'t be renamed: its connections name it.');
    await this.client.execute('/routing/bgp/instance/set', {
      '.id': id, as: i.as, ...(i.routerId ? { 'router-id': i.routerId } : {}), ...(i.comment ? { comment: i.comment } : {}),
    });
    if (!i.routerId) await this.client.execute('/routing/bgp/instance/unset', { numbers: id, 'value-name': 'router-id' });
    if (!i.comment && inst['comment']) await this.client.execute('/routing/bgp/instance/set', { '.id': id, comment: '' });
  }

  /**
   * Remove an instance, but never one a connection still belongs to:
   * RouterOS removes it all the same and leaves the connection broken.
   */
  async removeBgpInstance(id: string): Promise<void> {
    const inst = (await this.client.execute('/routing/bgp/instance/print')).find((x) => x['.id'] === id);
    if (!inst) throw new Error('That BGP instance is no longer on the device.');
    const used = (await this.client.execute('/routing/bgp/connection/print')).filter((c) => c['instance'] === inst['name']);
    if (used.length) {
      throw new Error(`BGP instance ${inst['name']} still has ${used.length} connection${used.length === 1 ? '' : 's'} (${used.map((c) => c['name']).join(', ')}): remove ${used.length === 1 ? 'it' : 'them'} first.`);
    }
    await this.client.execute('/routing/bgp/instance/remove', { '.id': id });
  }

  async removeBgpConnection(id: string): Promise<void> {
    await this.client.execute('/routing/bgp/connection/remove', { '.id': id })
      .catch(() => this.client.execute('/routing/bgp/peer/remove', { '.id': id }));
  }

  /**
   * BFD (#629): RouterOS 7's /routing/bfd/configuration (which interfaces and
   * addresses run it, and how fast) and its sessions. RouterOS 6 keeps it per
   * interface under /routing/bfd/interface, read only here.
   */
  async getBfdData(): Promise<{ configurations: Record<string, string>[]; sessions: Record<string, string>[]; ros6: boolean }> {
    const trapOr = <T>(fallback: T) => (e: unknown) => (e instanceof RouterOSTrapError ? fallback : Promise.reject(e));
    const conf = await this.client.execute('/routing/bfd/configuration/print').then((r) => r, trapOr(null));
    if (conf === null) {
      const ifaces = await this.client.execute('/routing/bfd/interface/print').then((r) => r, trapOr([] as Record<string, string>[]));
      const neighbors = await this.client.execute('/routing/bfd/neighbor/print').then((r) => r, trapOr([] as Record<string, string>[]));
      return { configurations: ifaces, sessions: neighbors, ros6: true };
    }
    const sessions = await this.client.execute('/routing/bfd/session/print').then((r) => r, trapOr([] as Record<string, string>[]));
    return { configurations: conf, sessions, ros6: false };
  }

  async addBfdConfiguration(params: Record<string, string>): Promise<void> {
    await this.client.execute('/routing/bfd/configuration/add', params);
  }

  /** Change one: what's given is set, and a setting left empty goes back to RouterOS's default. */
  async setBfdConfiguration(id: string, params: Record<string, string>): Promise<void> {
    await this.client.execute('/routing/bfd/configuration/set', { '.id': id, ...params });
    for (const name of ['addresses', 'min-rx', 'min-tx', 'multiplier']) {
      if (params[name] === undefined) await this.client.execute('/routing/bfd/configuration/unset', { numbers: id, 'value-name': name });
    }
  }

  async removeBfdConfiguration(id: string): Promise<void> {
    await this.client.execute('/routing/bfd/configuration/remove', { '.id': id });
  }

  async getRoutingTablesData(): Promise<Record<string, string>[]> {
    return this.client.execute('/routing/table/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addRoutingTable(params: Record<string, string>): Promise<void> {
    await this.client.execute('/routing/table/add', params);
  }

  async removeRoutingTable(id: string): Promise<void> {
    await this.client.execute('/routing/table/remove', { '.id': id });
  }

  /** Where this device keeps its routing rules: /routing/rule on RouterOS 7, /ip/route/rule on 6 (#370). */
  private async routingRulePath(): Promise<'/routing/rule' | '/ip/route/rule'> {
    return this.client.execute('/routing/rule/print', { '.proplist': '.id' }).then(() => '/routing/rule' as const, () => '/ip/route/rule' as const);
  }

  /** Routing rules in order, the device's tables (7 only) and its routes (#370). */
  async getRoutingRulesData(): Promise<{ ros6: boolean; rules: Record<string, string>[]; tables: string[] | null; routes: Record<string, string>[] }> {
    const path = await this.routingRulePath();
    const ros6 = path === '/ip/route/rule';
    const [rules, tables, routes] = await Promise.all([
      this.client.execute(`${path}/print`, { detail: '' }),
      ros6 ? Promise.resolve(null) : this.client.execute('/routing/table/print', { '.proplist': 'name' }).then((r) => r.map((t) => t['name']).filter(Boolean)).catch(() => null),
      this.client.execute('/ip/route/print', { '.proplist': 'dst-address,gateway,immediate-gw,distance,active,disabled,routing-table,routing-mark' }).catch(() => [] as Record<string, string>[]),
    ]);
    return { ros6, rules, tables, routes };
  }

  async addRoutingRule(params: Record<string, string>): Promise<void> {
    await this.client.execute(`${await this.routingRulePath()}/add`, params);
  }

  async removeRoutingRule(id: string): Promise<void> {
    await this.client.execute(`${await this.routingRulePath()}/remove`, { '.id': id });
  }

  async getRouteFiltersData(): Promise<{
    rules: Record<string, string>[];
    chains: string[];
    v7: boolean;
    /** Which BGP connections and templates, and OSPF instances, use each chain (#544). */
    usedBy: Record<string, string[]>;
  }> {
    // ROS7 uses /routing/filter/rule, ROS6 uses /routing/filter
    const v7 = await this.hasV7RouteFilters();
    const rules = v7
      ? await this.client.execute('/routing/filter/rule/print', { detail: '' }).catch(() => [] as Record<string, string>[])
      : await this.client.execute('/routing/filter/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
    const chains = [...new Set(rules.map(r => r['chain']).filter(Boolean))];
    const usedBy: Record<string, string[]> = {};
    const use = (chain: string | undefined, what: string) => {
      if (!chain) return;
      (usedBy[chain] ??= []).push(what);
    };
    if (v7) {
      const [bgp, templates, ospf] = await Promise.all([
        this.client.execute('/routing/bgp/connection/print', { '.proplist': 'name,input.filter,output.filter-chain' }).catch(() => [] as Record<string, string>[]),
        this.client.execute('/routing/bgp/template/print', { '.proplist': 'name,input.filter,output.filter-chain' }).catch(() => [] as Record<string, string>[]),
        this.client.execute('/routing/ospf/instance/print', { '.proplist': 'name,in-filter-chain,out-filter-chain' }).catch(() => [] as Record<string, string>[]),
      ]);
      // RouterOS 7 calls them input.filter and output.filter-chain (7.25.2).
      for (const c of bgp) { use(c['input.filter'], `BGP ${c['name']} in`); use(c['output.filter-chain'], `BGP ${c['name']} out`); }
      for (const t of templates) { use(t['input.filter'], `BGP template ${t['name']} in`); use(t['output.filter-chain'], `BGP template ${t['name']} out`); }
      for (const o of ospf) { use(o['in-filter-chain'], `OSPF ${o['name']} in`); use(o['out-filter-chain'], `OSPF ${o['name']} out`); }
    }
    return { rules, chains, v7, usedBy };
  }

  /** Move a v7 filter rule before another (`destination`), or to the end. Order decides within a chain. */
  async moveFilterRule(id: string, destination?: string): Promise<void> {
    await this.client.execute('/routing/filter/rule/move', { numbers: id, ...(destination ? { destination } : {}) });
  }

  /** RouterOS 7 replaced /routing/filter with scripted /routing/filter/rule. */
  private async hasV7RouteFilters(): Promise<boolean> {
    const major = parseInt(this.device.ros_version ?? '', 10);
    if (major) return major >= 7;
    return this.client.execute('/routing/filter/rule/print', { '.proplist': '.id' }).then(() => true, () => false);
  }

  async addFilterRule(params: Record<string, string>): Promise<void> {
    // One menu per version, with that version's schema (outside review C7).
    // RouterOS 7 has no chain/prefix/action properties: the match and action
    // are one `rule` script. Trying v7 then falling back to v6 also hid the
    // real error behind "no such command".
    if (await this.hasV7RouteFilters()) {
      await this.client.execute('/routing/filter/rule/add', toV7FilterRule(params));
    } else {
      await this.client.execute('/routing/filter/add', params);
    }
  }

  async updateFilterRule(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/routing/filter/rule', id, params)
      .catch(() => this.setItem('/routing/filter', id, params));
  }

  async removeFilterRule(id: string): Promise<void> {
    await this.client.execute('/routing/filter/rule/remove', { '.id': id })
      .catch(() => this.client.execute('/routing/filter/remove', { '.id': id }));
  }

  async getRouterIds(): Promise<Record<string, string>[]> {
    return this.client.execute('/routing/id/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  // ─── Network Services ─────────────────────────────────────────────────────────

  // DHCP ────────────────────────────────────────────────────────────────────────

  async getDhcpInterfaces(): Promise<Record<string, string>[]> {
    const all = await this.client.execute('/interface/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
    // Exclude interface types that can't meaningfully serve as a DHCP binding
    const excluded = new Set(['pppoe-out', 'pptp-client', 'l2tp-client', 'ovpn-client', 'sstp-client', 'lte', 'lo', 'ipip', 'eoip', 'gre', 'vxlan', 'wireguard']);
    return all.filter(i => !excluded.has(i['type'] || ''));
  }

  async getDhcpServers(protocol: 'ipv4' | 'ipv6'): Promise<Record<string, string>[]> {
    const cmd = protocol === 'ipv4' ? '/ip/dhcp-server/print' : '/ipv6/dhcp-server/print';
    return this.client.execute(cmd, { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addDhcpServer(params: Record<string, string>, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server' : '/ipv6/dhcp-server';
    await this.client.execute(`${base}/add`, params);
  }

  async updateDhcpServer(id: string, params: Record<string, string>, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server' : '/ipv6/dhcp-server';
    await this.setItem(base, id, params);
  }

  async removeDhcpServer(id: string, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server' : '/ipv6/dhcp-server';
    await this.client.execute(`${base}/remove`, { '.id': id });
  }

  async setDhcpServerDisabled(id: string, disabled: boolean, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server' : '/ipv6/dhcp-server';
    const cmd = disabled ? `${base}/disable` : `${base}/enable`;
    await this.client.execute(cmd, { '.id': id });
  }

  async getDhcpPools(protocol: 'ipv4' | 'ipv6'): Promise<Record<string, string>[]> {
    const cmd = protocol === 'ipv4' ? '/ip/pool/print' : '/ipv6/pool/print';
    return this.client.execute(cmd, { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addDhcpPool(params: Record<string, string>, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/pool' : '/ipv6/pool';
    await this.client.execute(`${base}/add`, params);
  }

  /** IPv4 DHCP networks (/ip/dhcp-server/network): what clients are given (#466). */
  async getDhcpNetworks(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/dhcp-server/network/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async updateDhcpNetwork(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/ip/dhcp-server/network', id, params);
  }

  async updateDhcpPool(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/ip/pool', id, params);
  }

  async removeDhcpPool(id: string, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/pool' : '/ipv6/pool';
    await this.client.execute(`${base}/remove`, { '.id': id });
  }

  async getDhcpLeases(protocol: 'ipv4' | 'ipv6'): Promise<Record<string, string>[]> {
    const cmd = protocol === 'ipv4'
      ? '/ip/dhcp-server/lease/print'
      : '/ipv6/dhcp-server/binding/print';
    return this.client.execute(cmd, { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addStaticDhcpLease(params: Record<string, string>, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server/lease' : '/ipv6/dhcp-server/binding';
    await this.client.execute(`${base}/add`, params);
  }

  /** A static lease's address, MAC/DUID, server or comment changed in place (#665). */
  async setStaticDhcpLease(params: Record<string, string>, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server/lease' : '/ipv6/dhcp-server/binding';
    await this.client.execute(`${base}/set`, params);
  }

  async removeStaticDhcpLease(id: string, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server/lease' : '/ipv6/dhcp-server/binding';
    await this.client.execute(`${base}/remove`, { '.id': id });
  }

  /** A dynamic lease (or IPv6 binding) made static, keeping its address: WinBox's Make Static (#555). */
  async makeDhcpLeaseStatic(id: string, protocol: 'ipv4' | 'ipv6'): Promise<void> {
    const base = protocol === 'ipv4' ? '/ip/dhcp-server/lease' : '/ipv6/dhcp-server/binding';
    await this.client.execute(`${base}/make-static`, { '.id': id });
  }

  // DNS ─────────────────────────────────────────────────────────────────────────

  async getDnsSettings(): Promise<Record<string, string>> {
    const rows = await this.client.execute('/ip/dns/print', {}).catch(() => [] as Record<string, string>[]);
    const row = rows[0] ?? {};
    // RouterOS 7 DNS returns booleans as "true"/"false" instead of "yes"/"no"
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v === 'true' ? 'yes' : v === 'false' ? 'no' : v;
    }
    return out;
  }

  async setDnsSettings(settings: {
    servers?: string;
    allow_remote_requests?: boolean;
    max_udp_packet_size?: string;
    cache_size?: string;
    cache_max_ttl?: string;
    use_doh_server?: string;
    verify_doh_cert?: boolean;
  }): Promise<void> {
    const params: Record<string, string> = {};
    if (settings.servers !== undefined) params['servers'] = settings.servers;
    // DNS over HTTPS (#468): an empty URL turns it off.
    if (settings.use_doh_server !== undefined) params['use-doh-server'] = settings.use_doh_server;
    if (settings.verify_doh_cert !== undefined) params['verify-doh-cert'] = settings.verify_doh_cert ? 'yes' : 'no';
    if (settings.allow_remote_requests !== undefined) {
      params['allow-remote-requests'] = settings.allow_remote_requests ? 'yes' : 'no';
    }
    if (settings.max_udp_packet_size) params['max-udp-packet-size'] = settings.max_udp_packet_size;
    if (settings.cache_size) params['cache-size'] = settings.cache_size;
    if (settings.cache_max_ttl) params['cache-max-ttl'] = settings.cache_max_ttl;
    await this.client.execute('/ip/dns/set', params);
  }

  /**
   * Whether DNS checks DoH certificates against RouterOS's built-in trusted
   * roots (#468): yes when /certificate/settings has a builtin-trust-store
   * that isn't off and DNS is among its current defaults. False on versions
   * without one, which need the server's CA imported; null when unreadable.
   */
  async dnsUsesBuiltinTrust(): Promise<boolean | null> {
    const rows = await this.client.execute('/certificate/settings/print', {}).catch(() => null);
    if (!rows) return null;
    const row = rows[0] ?? {};
    const store = row['builtin-trust-store'];
    if (store === undefined) return false;
    if (store === 'none') return false;
    if (store === 'all') return true;
    return (row['current-defaults'] ?? '').split(',').map((v) => v.trim()).includes('dns');
  }

  async getDnsStaticEntries(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/dns/static/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addDnsStaticEntry(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/dns/static/add', params);
  }

  async updateDnsStaticEntry(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/ip/dns/static', id, params);
  }

  async removeDnsStaticEntry(id: string): Promise<void> {
    await this.client.execute('/ip/dns/static/remove', { '.id': id });
  }

  async flushDnsCache(): Promise<void> {
    await this.client.execute('/ip/dns/cache/flush', {});
  }

  // NTP ─────────────────────────────────────────────────────────────────────────

  async getNtpSettings(): Promise<{
    server: Record<string, string>;
    client: Record<string, string>;
  }> {
    // RouterOS 7 NTP module returns boolean fields as "true"/"false" rather than
    // the "yes"/"no" used by every other RouterOS API. Normalize here so the rest
    // of the app can use a consistent contract.
    const normalizeBools = (r: Record<string, string>): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) {
        out[k] = v === 'true' ? 'yes' : v === 'false' ? 'no' : v;
      }
      return out;
    };

    const [server, client] = await Promise.allSettled([
      this.client.execute('/system/ntp/server/print', {}).then(r => normalizeBools(r[0] ?? {})),
      this.client.execute('/system/ntp/client/print', {}).then(r => normalizeBools(r[0] ?? {})),
    ]);
    const clientRow = client.status === 'fulfilled' ? client.value : {};
    // RouterOS 6 keeps servers in primary/secondary/server-dns-names; the page
    // shows and edits them as one list (#180).
    if (isLegacyClient(clientRow) && !('servers' in clientRow)) clientRow['servers'] = legacyServerList(clientRow);
    return {
      server: server.status === 'fulfilled' ? server.value : {},
      client: clientRow,
    };
  }

  async setNtpSettings(settings: NtpForm): Promise<void> {
    // Only what changed, in this RouterOS version's terms (#180).
    const writes = planNtpWrites(settings, await this.getNtpSettings());
    if (writes.server) await this.client.execute('/system/ntp/server/set', writes.server);
    if (writes.client) await this.client.execute('/system/ntp/client/set', writes.client);
  }

  // Syslog (logging actions + rules) ───────────────────────────────────────────

  async getSyslogActions(): Promise<Record<string, string>[]> {
    return this.client.execute('/system/logging/action/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addSyslogAction(params: Record<string, string>): Promise<void> {
    const modern = usesRemoteLogFormat(await this.getSyslogActions());
    await this.client.execute('/system/logging/action/add', toSyslogActionParams(params, modern));
  }

  async updateSyslogAction(id: string, params: Record<string, string>): Promise<void> {
    const modern = usesRemoteLogFormat(await this.getSyslogActions());
    await this.setItem('/system/logging/action', id, toSyslogActionParams(params, modern));
  }

  async removeSyslogAction(id: string): Promise<void> {
    await this.client.execute('/system/logging/action/remove', { '.id': id });
  }

  async getSyslogRules(): Promise<Record<string, string>[]> {
    return this.client.execute('/system/logging/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addSyslogRule(params: Record<string, string>): Promise<void> {
    await this.client.execute('/system/logging/add', params);
  }

  async updateSyslogRule(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/system/logging', id, params);
  }

  async removeSyslogRule(id: string): Promise<void> {
    await this.client.execute('/system/logging/remove', { '.id': id });
  }

  async toggleSyslogRule(id: string, disabled: boolean): Promise<void> {
    await this.client.execute('/system/logging/set', { '.id': id, 'disabled': disabled ? 'yes' : 'no' });
  }

  // WireGuard ───────────────────────────────────────────────────────────────────

  async getWireGuardInterfaces(): Promise<Record<string, string>[]> {
    return this.client.execute('/interface/wireguard/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addWireGuardInterface(params: Record<string, string>): Promise<Record<string, string>[]> {
    await this.client.execute('/interface/wireguard/add', params);
    // Return updated list so caller gets the new interface with its generated public key
    return this.getWireGuardInterfaces();
  }

  async updateWireGuardInterface(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/interface/wireguard', id, params);
  }

  async removeWireGuardInterface(id: string): Promise<void> {
    await this.client.execute('/interface/wireguard/remove', { '.id': id });
  }

  async setWireGuardInterfaceDisabled(id: string, disabled: boolean): Promise<void> {
    const cmd = disabled ? '/interface/wireguard/disable' : '/interface/wireguard/enable';
    await this.client.execute(cmd, { '.id': id });
  }

  // Back To Home VPN ───────────────────────────────────────────────────────────
  // MikroTik's own WireGuard relay/direct VPN for remote access (ARM/ARM64/TILE
  // only, RouterOS 7.12+). It lives under /ip/cloud, the same menu as DDNS, so
  // writes only ever touch the one `back-to-home-vpn` property.

  // Fields the status panel needs. Excludes vpn-private-key, vpn-peer-private-key,
  // vpn-wireguard-client-config and vpn-wireguard-client-config-qrcode: those are
  // the router's own built-in peer, carry an embedded private key in plain text,
  // and aren't used by this feature — simplest to never fetch them out at all.
  private static readonly BACK_TO_HOME_STATUS_FIELDS = [
    'back-to-home-vpn', 'vpn-dns-name', 'vpn-port', 'vpn-status',
    'vpn-relay-rtts', 'vpn-relay-ipv4-status', 'vpn-relay-ipv6-status',
    'vpn-relay-regions', 'vpn-public-key', 'vpn-interface',
    'ddns-enabled', 'dns-name', 'public-address', 'status', 'warning',
  ] as const;

  async getBackToHomeStatus(): Promise<Record<string, string> | null> {
    const rows = await this.client.execute('/ip/cloud/print', {}).catch(() => [] as Record<string, string>[]);
    const row = rows[0];
    if (!row) return null;
    const out: Record<string, string> = {};
    for (const key of DeviceCollector.BACK_TO_HOME_STATUS_FIELDS) {
      if (row[key] !== undefined) out[key] = row[key];
    }
    return out;
  }

  async setBackToHomeEnabled(enabled: boolean): Promise<void> {
    await this.client.execute('/ip/cloud/set', { 'back-to-home-vpn': enabled ? 'enabled' : 'revoked-and-disabled' });
  }

  async getBackToHomeUsers(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/cloud/back-to-home-user/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addBackToHomeUser(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/cloud/back-to-home-user/add', params);
  }

  async updateBackToHomeUser(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/ip/cloud/back-to-home-user', id, params);
  }

  async removeBackToHomeUser(id: string): Promise<void> {
    await this.client.execute('/ip/cloud/back-to-home-user/remove', { '.id': id });
  }

  /**
   * The WireGuard client .conf RouterOS generates for one user. Carries a
   * private key: callers must gate this on canSeeDeviceSecrets. RouterOS also
   * returns a `qr` field (the same private key as an ASCII QR) — unused here,
   * since ClientConfigPanel already renders its own QR from `conf`.
   */
  async getBackToHomeClientConfig(id: string): Promise<{ conf: string } | null> {
    const rows = await this.client.execute('/ip/cloud/back-to-home-user/show-client-config', { '.id': id })
      .catch(() => [] as Record<string, string>[]);
    const r = rows[0];
    return r ? { conf: r['conf'] ?? '' } : null;
  }

  // 802.1X (#360) ─────────────────────────────────────────────────────────────

  /**
   * Everything the 802.1X tab shows: authenticators, each port's state, who is
   * authenticated, supplicants, and the RADIUS servers asked. A menu RouterOS
   * doesn't have (an SMIPS device) reads as empty, with `supported` false.
   */
  async getDot1x(): Promise<{
    supported: boolean;
    servers: Record<string, string>[]; state: Record<string, string>[]; active: Record<string, string>[];
    clients: Record<string, string>[]; radius: Record<string, string>[];
    ports: Record<string, Dot1xPortPvid>;
  }> {
    const run = (cmd: string) => this.client.execute(cmd, { detail: '' });
    let supported = true;
    const servers = await run('/interface/dot1x/server/print').catch((e) => {
      if (e instanceof RouterOSTrapError) supported = false;
      return [] as Record<string, string>[];
    });
    const [state, active, clients, radius, bridgePorts, bridges] = await Promise.all([
      supported ? run('/interface/dot1x/server/state/print').catch(() => []) : [],
      supported ? run('/interface/dot1x/server/active/print').catch(() => []) : [],
      supported ? run('/interface/dot1x/client/print').catch(() => []) : [],
      run('/radius/print').catch(() => []),
      // Each port's PVID, which the form offers as the fallback VLAN (#656).
      supported ? this.client.execute('/interface/bridge/port/print', { '.proplist': 'interface,bridge,pvid,dynamic' }).catch(() => []) : [],
      supported ? this.client.execute('/interface/bridge/print', { '.proplist': 'name,vlan-filtering' }).catch(() => []) : [],
    ]);
    return { supported, servers, state, active, clients, radius, ports: dot1xPortPvids(bridgePorts, bridges) };
  }

  async addMenuItem(menu: '/interface/dot1x/server' | '/interface/dot1x/client' | '/radius', fields: Record<string, string>): Promise<void> {
    const entries = Object.entries(fields).filter(([k, v]) => ROS_PROPERTY.test(k) && v !== '');
    await this.client.execute(`${menu}/add`, Object.fromEntries(entries));
  }

  async setMenuItem(menu: '/interface/dot1x/server' | '/interface/dot1x/client' | '/radius', id: string, fields: Record<string, string>): Promise<void> {
    await this.setItem(menu, id, fields);
  }

  async removeMenuItem(menu: '/interface/dot1x/server' | '/interface/dot1x/client' | '/radius', id: string): Promise<void> {
    await this.client.execute(`${menu}/remove`, { '.id': id });
  }

  async getWireGuardPeers(): Promise<Record<string, string>[]> {
    // The API already returns a responder peer's stored private-key without
    // asking — show-sensitive is a CLI-only concept (and some RouterOS builds
    // reject it over the API as an unknown parameter, which broke the whole
    // read). No extra flag needed here.
    return this.client.execute('/interface/wireguard/peers/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addWireGuardPeer(params: Record<string, string>): Promise<void> {
    await this.client.execute('/interface/wireguard/peers/add', params);
  }

  async updateWireGuardPeer(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/interface/wireguard/peers', id, params);
  }

  async removeWireGuardPeer(id: string): Promise<void> {
    await this.client.execute('/interface/wireguard/peers/remove', { '.id': id });
  }

  /** /ip ssh settings, for whether the router forwards connections as a jump host (#567). Throws when they can't be read. */
  async getSshSettings(): Promise<Record<string, string>> {
    const rows = await this.client.execute('/ip/ssh/print');
    return rows[0] ?? {};
  }

  /** Set /ip ssh forwarding-enabled, which a jump host needs (#567). */
  async setSshForwarding(value: string): Promise<void> {
    await this.client.execute('/ip/ssh/set', { 'forwarding-enabled': value });
  }

  // Traffic Flow (NetFlow/IPFIX export) ─────────────────────────────────────────

  async getTrafficFlowSettings(): Promise<Record<string, string> | null> {
    const rows = await this.client.execute('/ip/traffic-flow/print', {}).catch(() => [] as Record<string, string>[]);
    return rows[0] || null;
  }

  async setTrafficFlowSettings(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/traffic-flow/set', params);
  }

  async getTrafficFlowTargets(): Promise<Record<string, string>[]> {
    return this.client.execute('/ip/traffic-flow/target/print', { detail: '' }).catch(() => [] as Record<string, string>[]);
  }

  async addTrafficFlowTarget(params: Record<string, string>): Promise<void> {
    await this.client.execute('/ip/traffic-flow/target/add', params);
  }

  async updateTrafficFlowTarget(id: string, params: Record<string, string>): Promise<void> {
    await this.setItem('/ip/traffic-flow/target', id, params);
  }

  async removeTrafficFlowTarget(id: string): Promise<void> {
    await this.client.execute('/ip/traffic-flow/target/remove', { '.id': id });
  }
}

/**
 * The arguments this device's firewall filter `add` takes, read with
 * /console/inspect (RouterOS 7). Not every version or build knows every
 * one: hw-offload on FastTrack is refused as "unknown parameter" on some
 * (#369), so it is only set where the device lists it. An error, as on
 * RouterOS 6, reads as an empty list.
 */
function filterAddArgs(menu: 'ip' | 'ipv6'): { command: string; params: Record<string, string> } {
  return { command: '/console/inspect', params: { request: 'child', path: `${menu},firewall,filter,add` } };
}

function hasArg(rows: Record<string, string>[], name: string): boolean {
  return rows.some((r) => r.name === name);
}
