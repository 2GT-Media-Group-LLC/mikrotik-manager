/**
 * Client IPs from a gateway that isn't a MikroTik.
 *
 * Where VLANs are routed by another firewall, no MikroTik ever sees those
 * clients' addresses: the switches and access points know their MACs only.
 * The gateway's ARP table has both, and most firewalls offer it over SNMP. A
 * site can list such gateways; their ARP tables fill in the IPs of the site's
 * clients that have none, and keep updating the ones they filled. An address
 * a MikroTik reports always wins (it clears the SNMP mark).
 */
import * as snmp from 'net-snmp';
import { query, queryOne } from '../config/database';
import { encrypt, decrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { arpMap, IP_NET_TO_MEDIA_PHYS, IP_NET_TO_PHYSICAL_PHYS } from '../utils/snmpArp';
import { gatewayNetworks, IP_AD_ENT_IFINDEX, IP_AD_ENT_NETMASK, IF_NAME, IF_DESCR } from '../utils/ipam';
import { gatewayNetworks6, neighbors6, IP_ADDRESS_IFINDEX, IP_ADDRESS_PREFIX } from '../utils/ipam6';
import { storeNeighbors6 } from './ipam';
import { Point } from '@influxdata/influxdb-client';
import { getWriteApi } from '../config/influxdb';
import {
  gatewayStatus, SYSTEM, IF_TABLE, IF_X_TABLE, UCD_CPU_IDLE, UCD_MEM, UCD_LOAD, HR_PROCESSOR_LOAD, HR_STORAGE, LM_SENSORS,
  HUAWEI_ENTERPRISE, HUAWEI_ENTITY_STATE, HUAWEI_ENTITY_COLUMNS,
  ENT_PHYSICAL, ENT_CLASS_CHASSIS, type GatewayStatus,
} from '../utils/snmpGateway';
import { WALK_ROOTS, isLeftOut, type WalkRow } from '../utils/snmpWalkFile';
import { enterpriseOf } from '../utils/snmpVendors';
import { UNIFI_ENTERPRISE, UNIFI_WIFI, UNIFI_SYSTEM, GRANDSTREAM_ENTERPRISE, GWN, GWN_MODEL, grandstreamModel } from '../utils/snmpWireless';
import { INFRA_MAC } from '../utils/clientPorts';
import { alertService } from './AlertService';
import { readFirewall, type FirewallApiConfig } from './firewallApi';
import { mergeHosts, type FirewallKind } from '../utils/firewallApi';

export type AuthProtocol = 'md5' | 'sha' | 'sha256' | 'sha512';
export type PrivProtocol = 'des' | 'aes' | 'aes256b' | 'aes256r';
/**
 * What an SNMP device is (#607). Only a gateway is a site's way out: the
 * internet above it on the map, its WAN and ISP, the client's path out. A
 * gateway or a (layer 3) switch has its ARP table and networks read; an
 * access point or anything else is only monitored.
 */
export type SnmpRole = 'gateway' | 'switch' | 'ap' | 'other';
export const SNMP_ROLES: SnmpRole[] = ['gateway', 'switch', 'ap', 'other'];
/** Roles whose ARP table, networks and IPv6 neighbours are read. */
export const readsArp = (role: SnmpRole | null | undefined) => (role ?? 'gateway') === 'gateway' || role === 'switch';

/** A source as stored, secrets still encrypted. */
export interface SourceRow {
  id: number;
  site_id: number;
  name: string | null;
  role: SnmpRole;
  address: string;
  port: number;
  version: 'v2c' | 'v3';
  community_encrypted: string | null;
  v3_user: string | null;
  v3_auth_protocol: AuthProtocol | null;
  v3_auth_key_encrypted: string | null;
  v3_priv_protocol: PrivProtocol | null;
  v3_priv_key_encrypted: string | null;
  enabled: boolean;
  last_run_at: string | null;
  last_found: number | null;
  last_filled: number | null;
  last_error: string | null;
  /** The firewall's own API (#595), when one is set. */
  api_kind: FirewallKind | null;
  api_url: string | null;
  api_username: string | null;
  api_key_encrypted: string | null;
  api_secret_encrypted: string | null;
  api_tls_verify: boolean;
  api_last_read_at: string | null;
  api_last_found: number | null;
  api_last_filled: number | null;
  api_last_error: string | null;
}

/** The firewall API as the form sees it: no secrets, only whether each is set. */
export interface ApiView {
  kind: FirewallKind; url: string; username: string | null; has_key: boolean; has_secret: boolean; tls_verify: boolean;
  last_read_at: string | null; last_found: number | null; last_filled: number | null; last_error: string | null;
}

/** What the settings card sees: no secrets, only whether each is set. */
export interface SourceView {
  id: number; site_id: number; name: string | null; role: SnmpRole; address: string; port: number; version: 'v2c' | 'v3';
  v3_user: string | null; v3_auth_protocol: AuthProtocol | null; v3_priv_protocol: PrivProtocol | null;
  has_community: boolean; has_auth_key: boolean; has_priv_key: boolean;
  enabled: boolean; last_run_at: string | null; last_found: number | null; last_filled: number | null; last_error: string | null;
  api: ApiView | null;
}

export function viewOf(r: SourceRow): SourceView {
  return {
    id: r.id, site_id: r.site_id, name: r.name, role: r.role ?? 'gateway', address: r.address, port: r.port, version: r.version,
    v3_user: r.v3_user, v3_auth_protocol: r.v3_auth_protocol, v3_priv_protocol: r.v3_priv_protocol,
    has_community: !!r.community_encrypted, has_auth_key: !!r.v3_auth_key_encrypted, has_priv_key: !!r.v3_priv_key_encrypted,
    enabled: r.enabled, last_run_at: r.last_run_at, last_found: r.last_found, last_filled: r.last_filled, last_error: r.last_error,
    api: r.api_kind && r.api_url ? {
      kind: r.api_kind, url: r.api_url, username: r.api_username, has_key: !!r.api_key_encrypted, has_secret: !!r.api_secret_encrypted,
      tls_verify: r.api_tls_verify !== false, last_read_at: r.api_last_read_at, last_found: r.api_last_found,
      last_filled: r.api_last_filled, last_error: r.api_last_error,
    } : null,
  };
}

/** The firewall API's connection, decrypted; null when none is set. */
export function apiConfigOf(r: SourceRow): FirewallApiConfig | null {
  if (!r.api_kind || !r.api_url) return null;
  return {
    kind: r.api_kind, url: r.api_url, username: r.api_username,
    key: r.api_key_encrypted ? decrypt(r.api_key_encrypted) : null,
    secret: r.api_secret_encrypted ? decrypt(r.api_secret_encrypted) : null,
    tlsVerify: r.api_tls_verify !== false,
  };
}

/** The connection details, decrypted, for one read. */
export interface SourceConfig {
  address: string;
  port: number;
  version: 'v2c' | 'v3';
  community?: string | null;
  v3_user?: string | null;
  v3_auth_protocol?: AuthProtocol | null;
  v3_auth_key?: string | null;
  v3_priv_protocol?: PrivProtocol | null;
  v3_priv_key?: string | null;
}

export function configOf(r: SourceRow): SourceConfig {
  const d = (v: string | null) => (v ? decrypt(v) : null);
  return {
    address: r.address, port: r.port, version: r.version,
    community: d(r.community_encrypted),
    v3_user: r.v3_user, v3_auth_protocol: r.v3_auth_protocol, v3_auth_key: d(r.v3_auth_key_encrypted),
    v3_priv_protocol: r.v3_priv_protocol, v3_priv_key: d(r.v3_priv_key_encrypted),
  };
}

/** Encrypted values for the columns. */
export function secretColumns(c: SourceConfig): Record<string, string | null> {
  const e = (v: string | null | undefined) => (v ? encrypt(v) : null);
  return {
    community_encrypted: c.version === 'v2c' ? e(c.community) : null,
    v3_auth_key_encrypted: c.version === 'v3' ? e(c.v3_auth_key) : null,
    v3_priv_key_encrypted: c.version === 'v3' ? e(c.v3_priv_key) : null,
  };
}

const TIMEOUT_MS = 5_000;
/** A read stops after this long, whatever the table's size. */
const READ_BUDGET_MS = 60_000;
/** ARP tables larger than this are cut off: a /16 of hosts is far past any site. */
const MAX_ROWS = 50_000;

const AUTH: Record<AuthProtocol, number> = {
  md5: snmp.AuthProtocols.md5, sha: snmp.AuthProtocols.sha,
  sha256: snmp.AuthProtocols.sha256, sha512: snmp.AuthProtocols.sha512,
};
const PRIV: Record<PrivProtocol, number> = {
  des: snmp.PrivProtocols.des, aes: snmp.PrivProtocols.aes,
  aes256b: snmp.PrivProtocols.aes256b, aes256r: snmp.PrivProtocols.aes256r,
};

function openSession(c: SourceConfig): snmp.Session {
  const options = { port: c.port, retries: 1, timeout: TIMEOUT_MS, transport: (c.address.includes(':') ? 'udp6' : 'udp4') as 'udp6' | 'udp4' };
  if (c.version === 'v2c') {
    return snmp.createSession(c.address, c.community ?? '', { ...options, version: snmp.Version2c });
  }
  const level = c.v3_priv_key ? snmp.SecurityLevel.authPriv : c.v3_auth_key ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.noAuthNoPriv;
  const user: snmp.User = {
    name: c.v3_user ?? '',
    level,
    ...(c.v3_auth_key ? { authProtocol: AUTH[c.v3_auth_protocol ?? 'sha'], authKey: c.v3_auth_key } : {}),
    ...(c.v3_priv_key ? { privProtocol: PRIV[c.v3_priv_protocol ?? 'aes'], privKey: c.v3_priv_key } : {}),
  } as snmp.User;
  return snmp.createV3Session(c.address, user, options);
}

/** Every row under `oid`; an agent without the table gives none. */
function walk(session: snmp.Session, oid: string, rows: { oid: string; value: Buffer }[], deadline: number): Promise<void> {
  return new Promise((resolve, reject) => {
    session.subtree(oid, 50, (varbinds: snmp.Varbind[]) => {
      for (const vb of varbinds) {
        if (snmp.isVarbindError(vb)) continue;
        rows.push({ oid: vb.oid, value: vb.value as Buffer });
      }
      // Returning true stops the walk.
      return rows.length >= MAX_ROWS || Date.now() > deadline;
    }, (err?: Error | null) => (err ? reject(err) : resolve()));
  });
}

/**
 * Values by GET. The system group is read this way: a bulk walk of it also
 * takes sysORTable, whose long strings overflow a response on some agents
 * (the EFG's), and the walk then gives nothing at all.
 */
function getInto(session: snmp.Session, oids: string[], rows: { oid: string; value: Buffer }[]): Promise<void> {
  return new Promise((resolve) => {
    session.get(oids, (err: Error | null, vbs?: snmp.Varbind[]) => {
      if (!err) for (const vb of vbs ?? []) if (!snmp.isVarbindError(vb)) rows.push({ oid: vb.oid, value: vb.value as Buffer });
      resolve();
    });
  });
}

const oidParts = (oid: string) => oid.split('.').map(Number);
/** a > b in OID order. */
function oidAfter(a: string, b: string): boolean {
  const x = oidParts(a); const y = oidParts(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] > y[i];
  return x.length > y.length;
}

/**
 * Everything the gateway publishes under the standard and vendor trees, for
 * a walk file (utils/snmpWalkFile.ts). Tables left out of the file are
 * stepped over rather than read, so a router with a full routing table
 * doesn't spend the time on it. Small bulk requests: some agents can't fit
 * fifty of their longer rows in a response.
 */
export async function readWalk(c: SourceConfig, budgetMs = 120_000, maxRows = 100_000): Promise<{ rows: WalkRow[]; complete: boolean }> {
  const session = openSession(c);
  const deadline = Date.now() + budgetMs;
  const rows: WalkRow[] = [];
  let complete = true;
  const bulk = (oid: string) => new Promise<snmp.Varbind[]>((resolve, reject) => {
    session.getBulk([oid], 0, 10, (err: Error | null, vbs?: (snmp.Varbind | snmp.Varbind[])[]) => {
      if (err) reject(err); else resolve(((vbs?.[0] ?? []) as snmp.Varbind[]));
    });
  });
  try {
    for (const root of WALK_ROOTS) {
      let next = root;
      for (;;) {
        if (Date.now() > deadline || rows.length >= maxRows) { complete = false; break; }
        let vbs: snmp.Varbind[];
        try { vbs = await bulk(next); } catch (e) {
          if (rows.length === 0 && root === WALK_ROOTS[0]) throw e;
          complete = false; break;
        }
        let moved = false;
        let done = false;
        for (const vb of vbs) {
          if (snmp.isVarbindError(vb) || !vb.oid.startsWith(root + '.')) { done = true; break; }
          if (!oidAfter(vb.oid, next)) { done = true; break; } // an agent going backwards would loop forever
          next = vb.oid; moved = true;
          const out = isLeftOut(vb.oid);
          if (out) { next = `${out}.4294967295`; break; } // step over the whole table
          rows.push({ oid: vb.oid, type: vb.type as number, value: vb.value });
        }
        if (done || !moved) break;
      }
    }
  } finally {
    session.close();
  }
  return { rows, complete };
}

/** The gateway's ARP table, MAC → IPv4. Throws when it can't be read at all. */
export async function readArp(c: SourceConfig): Promise<Map<string, string>> {
  const session = openSession(c);
  const rows: { oid: string; value: Buffer }[] = [];
  const deadline = Date.now() + READ_BUDGET_MS;
  const errors: string[] = [];
  try {
    for (const oid of [IP_NET_TO_PHYSICAL_PHYS, IP_NET_TO_MEDIA_PHYS]) {
      try { await walk(session, oid, rows, deadline); } catch (e) { errors.push((e as Error).message); }
    }
  } finally {
    session.close();
  }
  if (rows.length === 0 && errors.length) {
    // A v2c agent drops a wrong community without a word, so silence is the usual answer to that too.
    if (/timed out/i.test(errors[0])) {
      throw new Error(`no answer: check the address and port, that SNMP is on and allows this manager${c.version === 'v2c' ? ', and the community' : ''}`);
    }
    throw new Error(errors[0]);
  }
  return arpMap(rows);
}

/**
 * The gateway's own IPv4 networks (IP-MIB address table, IF-MIB names), for
 * IPAM: a third-party router's or firewall's VLANs and gateways. Any brand
 * that answers standard SNMP. Empty when the agent doesn't publish them.
 */
export async function readGatewayNetworks(c: SourceConfig): Promise<ReturnType<typeof gatewayNetworks>> {
  const session = openSession(c);
  const deadline = Date.now() + READ_BUDGET_MS;
  const idx: { oid: string; value: Buffer }[] = [];
  const masks: { oid: string; value: Buffer }[] = [];
  const names: { oid: string; value: Buffer }[] = [];
  try {
    await walk(session, IP_AD_ENT_IFINDEX, idx, deadline).catch(() => undefined);
    if (idx.length === 0) return [];
    await walk(session, IP_AD_ENT_NETMASK, masks, deadline).catch(() => undefined);
    await walk(session, IF_NAME, names, deadline).catch(() => undefined);
    if (names.length === 0) await walk(session, IF_DESCR, names, deadline).catch(() => undefined);
  } finally {
    session.close();
  }
  return gatewayNetworks(idx, masks, names);
}

/**
 * The gateway's IPv6 side for IPAM (IP-MIB ipAddressTable and
 * ipNetToPhysicalTable): its own IPv6 networks, and the IPv6 neighbours it
 * sees with their MACs. Empty when the agent publishes neither.
 */
export async function readGateway6(c: SourceConfig): Promise<{ nets: ReturnType<typeof gatewayNetworks6>; neighbors: { ip: string; mac: string }[] }> {
  const session = openSession(c);
  const deadline = Date.now() + READ_BUDGET_MS;
  const idx: { oid: string; value: Buffer }[] = [];
  const prefixes: { oid: string; value: Buffer }[] = [];
  const names: { oid: string; value: Buffer }[] = [];
  const neigh: { oid: string; value: Buffer }[] = [];
  try {
    await walk(session, IP_ADDRESS_IFINDEX, idx, deadline).catch(() => undefined);
    if (idx.length) {
      await walk(session, IP_ADDRESS_PREFIX, prefixes, deadline).catch(() => undefined);
      await walk(session, IF_NAME, names, deadline).catch(() => undefined);
      if (names.length === 0) await walk(session, IF_DESCR, names, deadline).catch(() => undefined);
    }
    await walk(session, IP_NET_TO_PHYSICAL_PHYS, neigh, deadline).catch(() => undefined);
  } finally {
    session.close();
  }
  return { nets: gatewayNetworks6(idx, prefixes, names), neighbors: neighbors6(neigh) };
}

/**
 * The gateway's own status (system, interfaces, CPU and memory), stored with
 * rates from the last read, and graph points written to InfluxDB. Any brand:
 * a table the agent doesn't publish is just missing from the result.
 */
export async function readGatewayStatus(c: SourceConfig, sourceId: number): Promise<GatewayStatus> {
  const session = openSession(c);
  const deadline = Date.now() + READ_BUDGET_MS;
  const rows: { oid: string; value: Buffer }[] = [];
  try {
    // The system values by GET (see getInto).
    await getInto(session, [1, 2, 3, 4, 5, 6].map((n) => `${SYSTEM}.${n}.0`), rows);
    for (const oid of [IF_TABLE, IF_X_TABLE, UCD_MEM, UCD_LOAD, '1.3.6.1.4.1.2021.11', LM_SENSORS]) {
      await walk(session, oid, rows, deadline).catch(() => undefined);
    }
    // HOST-RESOURCES where UCD-SNMP isn't there (Windows, BSD, most appliances).
    if (!rows.some((r) => r.oid === UCD_CPU_IDLE)) await walk(session, HR_PROCESSOR_LOAD, rows, deadline).catch(() => undefined);
    if (!rows.some((r) => r.oid === `${UCD_MEM}.5.0`)) await walk(session, HR_STORAGE, rows, deadline).catch(() => undefined);
    // The maker's own MIB, where we know it: a UniFi access point's radios and SSIDs, and its model.
    const objectId = rows.find((r) => r.oid === `${SYSTEM}.2.0`)?.value;
    const enterprise = enterpriseOf(objectId == null ? null : String(objectId));
    if (enterprise === UNIFI_ENTERPRISE) {
      for (const oid of [UNIFI_WIFI, UNIFI_SYSTEM]) await walk(session, oid, rows, deadline).catch(() => undefined);
    }
    // A Grandstream GWN access point answers as plain net-snmp (#607): one GET of
    // its model tells, and then its radios, SSIDs and clients are read.
    if (enterprise === 8072 || enterprise === GRANDSTREAM_ENTERPRISE) {
      await getInto(session, [GWN_MODEL], rows);
      if (grandstreamModel(rows)) await walk(session, `${GWN}.3`, rows, deadline).catch(() => undefined);
    }
    // Huawei: CPU, memory and temperature per board, in its own MIB (#607). Each
    // column on its own, so the rest of the wide table isn't read; then the
    // names of the boards that have a temperature.
    if (enterprise === HUAWEI_ENTERPRISE) {
      for (const col of HUAWEI_ENTITY_COLUMNS) await walk(session, `${HUAWEI_ENTITY_STATE}.${col}`, rows, deadline).catch(() => undefined);
      const hot = rows.filter((r) => r.oid.startsWith(`${HUAWEI_ENTITY_STATE}.11.`) && Number(r.value) > 0)
        .map((r) => `${ENT_PHYSICAL}.7.${r.oid.slice(`${HUAWEI_ENTITY_STATE}.11.`.length)}`);
      if (hot.length) await getInto(session, hot.slice(0, 16), rows).catch(() => undefined);
    }
    // ENTITY-MIB: the class column to find the chassis, then its model, serial and software version.
    const classes: { oid: string; value: Buffer }[] = [];
    await walk(session, `${ENT_PHYSICAL}.5`, classes, Math.min(deadline, Date.now() + 10_000)).catch(() => undefined);
    const chassis = classes.find((r) => Number(r.value) === ENT_CLASS_CHASSIS);
    if (chassis) {
      rows.push(chassis);
      const idx = chassis.oid.slice(`${ENT_PHYSICAL}.5.`.length);
      await getInto(session, [10, 11, 13].map((col) => `${ENT_PHYSICAL}.${col}.${idx}`), rows);
    }
  } finally {
    session.close();
  }
  if (!rows.length) throw new Error('no answer');
  const prev = await queryOne<{ status: GatewayStatus; read_at: string }>(`SELECT status, read_at FROM gateway_status WHERE source_id = $1`, [sourceId]);
  const now = Date.now();
  const status = gatewayStatus(rows, prev ? { at: new Date(prev.read_at).getTime(), interfaces: prev.status.interfaces ?? [] } : null, now);
  await query(
    `INSERT INTO gateway_status (source_id, status, read_at) VALUES ($1, $2, to_timestamp($3 / 1000.0))
     ON CONFLICT (source_id) DO UPDATE SET status = EXCLUDED.status, read_at = EXCLUDED.read_at`,
    [sourceId, JSON.stringify(status), now]);
  try {
    const w = getWriteApi();
    const at = new Date(now);
    for (const i of status.interfaces) {
      if (i.rxBps === null && i.txBps === null) continue;
      w.writePoint(new Point('gateway_iface').tag('source_id', String(sourceId)).tag('iface', i.name)
        .floatField('rx_bps', i.rxBps ?? 0).floatField('tx_bps', i.txBps ?? 0).timestamp(at));
    }
    const clients = status.wireless?.clients ?? null;
    if (status.cpuPct !== null || status.memPct !== null || clients !== null) {
      const p = new Point('gateway_health').tag('source_id', String(sourceId)).timestamp(at);
      if (status.cpuPct !== null) p.floatField('cpu', status.cpuPct);
      if (status.memPct !== null) p.floatField('mem', status.memPct);
      if (clients !== null) p.floatField('clients', clients);
      w.writePoint(p);
    }
  } catch { /* InfluxDB down: the latest status is still stored */ }
  return status;
}

/** Store a source's networks, replacing what it reported before. */
export async function storeGatewayNetworks(sourceId: number, nets: ReturnType<typeof gatewayNetworks>): Promise<void> {
  await query(`DELETE FROM gateway_networks WHERE source_id = $1 AND NOT (cidr = ANY($2::cidr[]))`, [sourceId, nets.map((n) => n.cidr)]);
  for (const n of nets) {
    await query(
      `INSERT INTO gateway_networks (source_id, cidr, gateway, iface, vlan_id, updated_at) VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (source_id, cidr) DO UPDATE SET gateway = EXCLUDED.gateway, iface = EXCLUDED.iface, vlan_id = EXCLUDED.vlan_id, updated_at = NOW()`,
      [sourceId, n.cidr, n.gateway, n.iface ? n.iface.slice(0, 64) : null, n.vlanId]);
  }
}

/** Addresses filled by a read rather than reported by a MikroTik: the next such read may change them. */
const FILLED = `('snmp', 'firewall', 'unifi')`;

/**
 * A client address a read may set: none yet, one a read filled, or one a
 * MikroTik gave that no MikroTik has confirmed in 15 minutes (#595). A client
 * moved to another VLAN keeps the old address on the switch that saw it
 * before, which only routed traffic would refresh; the firewall's or console's
 * newer one now replaces it. A MikroTik that still reports an address confirms
 * it every poll, so its live DHCP or ARP address is never overwritten, and one
 * it reports again takes the row back. Same 15 minutes as currentIpOrder.
 */
const REPLACEABLE = (c: string, ip: string) =>
  `(${c}.ip_address IS NULL OR ${c}.ip_address = '' OR (${c}.ip_address <> ${ip} AND (${c}.ip_source IN ${FILLED}
     OR ${c}.ip_seen_at IS NULL OR ${c}.ip_seen_at < NOW() - INTERVAL '15 minutes')))`;

/** How many of the site's clients an ARP table would give an address (new, or changed from an earlier read). */
export async function wouldFill(siteId: number, map: Map<string, string>): Promise<number> {
  if (map.size === 0) return 0;
  const row = await queryOne<{ n: string }>(
    `SELECT COUNT(DISTINCT LOWER(c.mac_address)) AS n
       FROM clients c JOIN devices d ON d.id = c.device_id
       JOIN unnest($2::text[], $3::text[]) AS a(mac, ip) ON a.mac = LOWER(c.mac_address)
      WHERE d.site_id = $1
        AND ${REPLACEABLE('c', 'a.ip')}`,
    [siteId, [...map.keys()], [...map.values()]]);
  return Number(row?.n ?? 0);
}

/**
 * Fill the site's clients from the table; returns how many client MACs got an
 * address. `source` is where it came from: an SNMP read, a firewall's API (#595) or a UniFi console.
 */
export async function fillClientIps(siteId: number, map: Map<string, string>, source: 'snmp' | 'firewall' | 'unifi' = 'snmp'): Promise<number> {
  if (map.size === 0) return 0;
  // The addresses it already gave are confirmed again (#628).
  await query(
    `UPDATE clients c SET ip_seen_at = NOW()
       FROM devices d, unnest($2::text[], $3::text[]) AS a(mac, ip)
      WHERE c.device_id = d.id AND d.site_id = $1 AND LOWER(c.mac_address) = a.mac
        AND c.ip_source IN ${FILLED} AND c.ip_address = a.ip`,
    [siteId, [...map.keys()], [...map.values()]]);
  const rows = await query<{ mac: string }>(
    `UPDATE clients c SET ip_address = a.ip, ip_source = $4, ip_seen_at = NOW()
       FROM devices d, unnest($2::text[], $3::text[]) AS a(mac, ip)
      WHERE c.device_id = d.id AND d.site_id = $1 AND LOWER(c.mac_address) = a.mac
        AND ${REPLACEABLE('c', 'a.ip')}
      RETURNING LOWER(c.mac_address) AS mac`,
    [siteId, [...map.keys()], [...map.values()], source]);
  return new Set(rows.map((r) => r.mac)).size;
}

/** Give the site's clients without a host name the one a firewall's DHCP lease has (#595). */
export async function fillClientNames(siteId: number, names: Map<string, string>): Promise<number> {
  if (names.size === 0) return 0;
  const rows = await query<{ mac: string }>(
    `UPDATE clients c SET hostname = LEFT(a.name, 255)
       FROM devices d, unnest($2::text[], $3::text[]) AS a(mac, name)
      WHERE c.device_id = d.id AND d.site_id = $1 AND LOWER(c.mac_address) = a.mac
        AND (c.hostname IS NULL OR c.hostname = '')
      RETURNING LOWER(c.mac_address) AS mac`,
    [siteId, [...names.keys()], [...names.values()]]);
  return new Set(rows.map((r) => r.mac)).size;
}

/**
 * Read a source's firewall API, if it has one, and fill its site's clients:
 * a failure is kept on the source and doesn't stop its SNMP read (#595).
 */
export async function runFirewallApi(r: SourceRow): Promise<{ found: number; filled: number; named: number; error?: string } | null> {
  const api = apiConfigOf(r);
  if (!api) return null;
  try {
    const { arp, leases } = await readFirewall(api);
    const { ips, names } = mergeHosts([...arp, ...leases]);
    const filled = await fillClientIps(r.site_id, ips, 'firewall');
    const named = await fillClientNames(r.site_id, names);
    await query(`UPDATE client_ip_sources SET api_last_read_at = NOW(), api_last_found = $2, api_last_filled = $3, api_last_error = NULL WHERE id = $1`,
      [r.id, ips.size, filled]);
    if (filled > 0 || named > 0) console.log(`[client-ip-sources] ${logSafe(r.name || r.address)} API: ${ips.size} clients, ${filled} address(es) and ${named} name(s) filled`);
    return { found: ips.size, filled, named };
  } catch (err) {
    const error = ((err as Error).message || 'The API read failed').slice(0, 300);
    await query(`UPDATE client_ip_sources SET api_last_read_at = NOW(), api_last_error = $2 WHERE id = $1`, [r.id, error]).catch(() => undefined);
    return { found: 0, filled: 0, named: 0, error };
  }
}

/**
 * Read one source: a gateway or switch fills its site's clients from its ARP
 * table and gives its networks; every role has its status read. Records the
 * outcome on the source, and says so when one stops or starts answering.
 */
export async function runSource(r: SourceRow): Promise<{ found: number; filled: number; error?: string }> {
  const cfg = configOf(r);
  try {
    let map = new Map<string, string>();
    let filled = 0;
    if (readsArp(r.role)) {
      map = await readArp(cfg);
      filled = await fillClientIps(r.site_id, map);
      // Its networks for IPAM, IPv4 and IPv6, and its IPv6 neighbours; a
      // gateway that doesn't publish them just has none.
      const v4 = await readGatewayNetworks(cfg).catch(() => null);
      const v6 = await readGateway6(cfg).catch(() => null);
      // A failed read keeps what was stored: replacing it with nothing would empty IPAM.
      if (v4 !== null) await storeGatewayNetworks(r.id, [...v4, ...(v6?.nets ?? [])]).catch(() => undefined);
      if (v6) await storeNeighbors6({ sourceId: r.id }, r.site_id, v6.neighbors).catch(() => undefined);
    } else {
      // An access point's own bridge (a vendor's 2.2.2.2, #607) is no network of the site's.
      await query(`DELETE FROM gateway_networks WHERE source_id = $1`, [r.id]).catch(() => undefined);
    }
    // Its own status for its device page, read once per device: one
    // firewall serving several sites is a source on each, and the one with
    // the lowest id reads it for all. Without an ARP read, the status read
    // is what says whether it answers.
    const first = await queryOne<{ id: number }>(
      `SELECT MIN(id) AS id FROM client_ip_sources WHERE enabled AND lower(address) = lower($1)`, [r.address]);
    if (!first?.id || first.id === r.id) {
      const status = readGatewayStatus(cfg, r.id);
      if (readsArp(r.role)) await status.catch(() => undefined); else await status;
    } else await query(`DELETE FROM gateway_status WHERE source_id = $1`, [r.id]).catch(() => undefined);
    await query(`UPDATE client_ip_sources SET last_run_at = NOW(), last_found = $2, last_filled = $3, last_error = NULL WHERE id = $1`,
      [r.id, map.size, filled]);
    // The firewall's own API after SNMP, so its fuller table has the last word (#595).
    await runFirewallApi(r);
    if (filled > 0) console.log(`[client-ip-sources] ${logSafe(r.name || r.address)}: ${map.size} ARP entries, ${filled} client address(es) filled`);
    if (r.last_error && r.last_run_at) void answering(r, null);
    return { found: map.size, filled };
  } catch (err) {
    const error = (err as Error).message || 'SNMP read failed';
    await query(`UPDATE client_ip_sources SET last_run_at = NOW(), last_error = $2 WHERE id = $1`, [r.id, error.slice(0, 300)]);
    if (!r.last_error && r.last_run_at) void answering(r, error);
    // The API is read whether SNMP answered or not.
    await runFirewallApi(r);
    return { found: 0, filled: 0, error };
  }
}

/**
 * An SNMP device stopped answering (error) or answers again (null): the same
 * offline and back-online alerts as a MikroTik's, once per device however
 * many sites it's a source in.
 */
async function answering(r: SourceRow, error: string | null): Promise<void> {
  const first = await queryOne<{ id: number }>(
    `SELECT MIN(id) AS id FROM client_ip_sources WHERE enabled AND lower(address) = lower($1)`, [r.address]).catch(() => null);
  if (first?.id && first.id !== r.id) return;
  const name = r.name || r.address;
  const key = `snmp:${r.address.toLowerCase()}`;
  if (error) await alertService.dispatch('device_offline', `${name} isn't answering over SNMP (${error}).`, { siteId: r.site_id, deviceName: name, cooldownKey: `device_offline:${key}` });
  else await alertService.dispatch('device_online', `${name} is answering over SNMP again.`, { siteId: r.site_id, deviceName: name, cooldownKey: `device_online:${key}` });
}

/** sysName and sysDescr, read once: the form's Test for a device whose ARP table isn't read. */
export async function readIdentity(c: SourceConfig): Promise<{ name: string | null; description: string | null }> {
  const session = openSession(c);
  const rows: { oid: string; value: Buffer }[] = [];
  try {
    await getInto(session, [`${SYSTEM}.1.0`, `${SYSTEM}.5.0`], rows);
  } finally {
    session.close();
  }
  if (!rows.length) throw new Error('no answer');
  const text = (oid: string) => rows.find((x) => x.oid === oid)?.value.toString('utf8').trim() || null;
  return { name: text(`${SYSTEM}.5.0`), description: text(`${SYSTEM}.1.0`) };
}

/** Every enabled source; the poller calls this every few minutes. */
export async function runAllSources(): Promise<void> {
  const rows = await query<SourceRow>(`SELECT * FROM client_ip_sources WHERE enabled`).catch(() => []);
  for (const r of rows) await runSource(r);
}

/**
 * Addresses worth offering for a site: gateways neighbour discovery reports
 * as routers the manager doesn't manage (the firewall on the topology map).
 */
export async function suggestedAddresses(siteId: number): Promise<{ address: string; name: string | null }[]> {
  return query<{ address: string; name: string | null }>(
    `SELECT DISTINCT ON (t.neighbor_address) t.neighbor_address AS address, t.neighbor_identity AS name
       FROM topology_links t JOIN devices d ON d.id = t.from_device_id
      WHERE d.site_id = $1 AND t.to_device_id IS NULL AND t.neighbor_address IS NOT NULL
        AND t.neighbor_caps ~* '(^|,)\\s*router\\s*(,|$)'
        AND NOT EXISTS (SELECT 1 FROM client_ip_sources s WHERE s.site_id = $1 AND s.address = t.neighbor_address)
      ORDER BY t.neighbor_address
      LIMIT 5`, [siteId]).catch(() => []);
}

/**
 * Online clients per site, and how many of them no sighting gives an IP
 * address, for the hint on the Clients page. Network equipment is left out,
 * as the Clients list leaves it out.
 */
export async function missingIpCounts(siteIds: number[] | null): Promise<{ site_id: number; missing: number; total: number; sources: number }[]> {
  return query<{ site_id: number; missing: number; total: number; sources: number }>(
    `WITH per AS (
       SELECT d.site_id, LOWER(c.mac_address) AS mac,
              BOOL_OR(c.ip_address IS NOT NULL AND c.ip_address <> '') AS has_ip
         FROM clients c JOIN devices d ON d.id = c.device_id
        WHERE c.active AND d.site_id IS NOT NULL AND NOT ${INFRA_MAC}
          ${siteIds ? 'AND d.site_id = ANY($1::int[])' : ''}
        GROUP BY 1, 2)
     SELECT site_id,
            COUNT(*) FILTER (WHERE NOT has_ip)::int AS missing,
            COUNT(*)::int AS total,
            (SELECT COUNT(*) FROM client_ip_sources s WHERE s.site_id = per.site_id)::int AS sources
       FROM per GROUP BY site_id`, siteIds ? [siteIds] : []).catch(() => []);
}
