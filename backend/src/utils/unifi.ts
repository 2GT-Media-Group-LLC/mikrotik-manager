/**
 * A UniFi console's own API: the official, local UniFi Network Integration
 * API (Network 9.0 and later), at https://<console>/proxy/network/integration/v1
 * with an API key made on the console (Settings → Control Plane → Integrations)
 * in an X-API-KEY header. Pure: what the API answers, turned into MikroTik
 * Manager's shapes. The reads and the two actions are in services/unifi.ts.
 *
 *   GET  /v1/info                                     {applicationVersion}
 *   GET  /v1/sites                                    the console's sites (paged)
 *   GET  /v1/sites/{site}/devices                     adopted devices (paged, no ports or uplink)
 *   GET  /v1/sites/{site}/devices/{id}                one device: ports, radios, uplink, LAGs
 *   GET  /v1/sites/{site}/devices/{id}/statistics/latest   CPU, memory, uptime, uplink rates
 *   GET  /v1/sites/{site}/clients                     connected clients (paged)
 *   GET  networks, wifi/broadcasts, wans, firewall/zones, firewall/policies, vpn/servers (paged)
 *   POST /v1/sites/{site}/devices/{id}/actions        {action: 'RESTART'}
 *   POST /v1/sites/{site}/devices/{id}/interfaces/ports/{idx}/actions   {action: 'POWER_CYCLE'}
 *
 * A page holds at most 200 ({offset, limit, count, totalCount, data}).
 */

export const UNIFI_PAGE = 200;
/** No more than this many rows of one list, however many pages the console offers. */
export const UNIFI_MAX_ROWS = 10_000;

/** What a UniFi device is in MikroTik Manager, as SNMP devices are (#607). */
export type UnifiRole = 'gateway' | 'switch' | 'ap' | 'other';

export interface UnifiPort {
  idx: number;
  /** null: the console doesn't know. */
  up: boolean | null;
  speedMbps: number | null;
  maxSpeedMbps: number | null;
  connector: string | null;
  poe: { enabled: boolean; standard: string | null; state: string | null } | null;
}

export interface UnifiRadio {
  /** 2.4, 5, 6 or 60. */
  ghz: number;
  channel: number | null;
  widthMhz: number | null;
  standard: string | null;
  txPower: string | null;
}

export interface UnifiDevice {
  id: string;
  mac: string | null;
  ip: string | null;
  name: string;
  model: string | null;
  /** The console's word: ONLINE, OFFLINE, UPDATING, ADOPTING... */
  state: string;
  online: boolean;
  firmware: string | null;
  firmwareUpdatable: boolean;
  role: UnifiRole;
  /** The UniFi device this one hangs off, by its id. */
  uplinkId: string | null;
  ports: UnifiPort[];
  radios: UnifiRadio[];
  /** Each LAG's member ports. */
  lags: number[][];
}

export interface UnifiStats {
  cpuPct: number | null;
  memPct: number | null;
  load1: number | null;
  uptimeSec: number | null;
  uplinkRxBps: number | null;
  uplinkTxBps: number | null;
  radioRetries: { ghz: number; pct: number }[];
}

export interface UnifiClient {
  mac: string;
  ip: string | null;
  name: string | null;
  wired: boolean;
  /** The UniFi device it's connected to. */
  uplinkId: string | null;
  connectedAt: string | null;
}

export interface UnifiNetwork { id: string; name: string; vlanId: number | null; enabled: boolean; management: string | null; isDefault: boolean }
export interface UnifiWifi { id: string; name: string; enabled: boolean; security: string | null; networkId: string | null; bands: number[]; hidden: boolean }
export interface UnifiZone { id: string; name: string; networkIds: string[]; system: boolean }
export interface UnifiPolicy {
  id: string; index: number | null; name: string; enabled: boolean; action: string | null;
  fromZoneId: string | null; toZoneId: string | null; logging: boolean; system: boolean;
}
export interface UnifiNamed { id: string; name: string; type: string | null; enabled: boolean | null }

/** Everything read from one console's site at once. */
export interface UnifiSiteConfig {
  networks: UnifiNetwork[];
  wifi: UnifiWifi[];
  wans: UnifiNamed[];
  vpnServers: UnifiNamed[];
  zones: UnifiZone[];
  policies: UnifiPolicy[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 255): string | null => {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return t ? t.slice(0, max) : null;
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => { const n = num(v); return n !== null && Number.isInteger(n) ? n : null; };
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
/** An id the console made: a UUID, or something close; never anything that could leave the path. */
const ID = /^[0-9A-Za-z-]{1,64}$/;

export const unifiMac = (v: unknown): string | null => {
  const m = str(v, 17)?.toLowerCase().replace(/-/g, ':') ?? null;
  return m && MAC.test(m) && m !== '00:00:00:00:00:00' ? m : null;
};
const ip = (v: unknown): string | null => { const s = str(v, 45); return s && (IPV4.test(s) || /^[0-9a-f:]+$/i.test(s)) ? s : null; };
export const unifiId = (v: unknown): string | null => { const s = str(v, 64); return s && ID.test(s) ? s : null; };

/** The rows of one page, and how many there are in all. */
export function pageOf(body: unknown): { rows: Obj[]; total: number | null } {
  const data = isObj(body) ? body.data : body;
  return {
    rows: arr(data).filter(isObj),
    total: isObj(body) ? int(body.totalCount) : null,
  };
}

/**
 * The role of a UniFi device. A gateway first (a Dream Machine or Dream
 * Router also switches and may have Wi-Fi), then power gear (a UPS reports
 * switching), then access points, then switches.
 */
export function unifiRole(model: string | null, features: string[]): UnifiRole {
  const m = model ?? '';
  if (/gateway|dream|^ud(m|r|w)\b|^u(c|x)g\b|^uxg|^efg|^ux\b|security gateway|^usg\b/i.test(m)) return 'gateway';
  if (/\bups\b|\bpdu\b|smartpower|power distribution|^usp\b/i.test(m)) return 'other';
  if (features.includes('accessPoint')) return 'ap';
  if (features.includes('switching')) return 'switch';
  return 'other';
}

function portOf(v: unknown): UnifiPort | null {
  if (!isObj(v)) return null;
  const idx = int(v.idx);
  if (idx === null || idx < 0 || idx > 1024) return null;
  const state = str(v.state, 16);
  const poe = isObj(v.poe) ? {
    enabled: v.poe.enabled === true,
    standard: str(v.poe.standard, 16),
    state: str(v.poe.state, 16),
  } : null;
  return {
    idx,
    up: state === 'UP' ? true : state === 'DOWN' ? false : null,
    // A port that's down reports 10 Mb/s on some models: no speed then.
    speedMbps: state === 'UP' ? int(v.speedMbps) : null,
    maxSpeedMbps: int(v.maxSpeedMbps),
    connector: str(v.connector, 16),
    poe,
  };
}

function radioOf(v: unknown): UnifiRadio | null {
  if (!isObj(v)) return null;
  const ghz = num(v.frequencyGHz);
  if (ghz === null) return null;
  return {
    ghz, channel: int(v.channel), widthMhz: int(v.channelWidthMHz),
    standard: str(v.wlanStandard, 16), txPower: str(v.txPowerMode, 16),
  };
}

/** One device, from the list (no ports or uplink) or its own details. */
export function unifiDevice(v: unknown): UnifiDevice | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id);
  if (!id) return null;
  const featureObj = v.features;
  const features = Array.isArray(featureObj) ? featureObj.filter((f): f is string => typeof f === 'string')
    : isObj(featureObj) ? Object.keys(featureObj) : [];
  const model = str(v.model, 64);
  const ifaces = isObj(v.interfaces) ? v.interfaces : {};
  const switching = isObj(featureObj) && isObj(featureObj.switching) ? featureObj.switching : {};
  const state = str(v.state, 32) ?? 'UNKNOWN';
  return {
    id,
    mac: unifiMac(v.macAddress),
    ip: ip(v.ipAddress),
    name: str(v.name, 128) ?? model ?? id,
    model,
    state,
    online: state === 'ONLINE',
    firmware: str(v.firmwareVersion, 32),
    firmwareUpdatable: v.firmwareUpdatable === true,
    role: unifiRole(model, features),
    uplinkId: isObj(v.uplink) ? unifiId(v.uplink.deviceId) : null,
    ports: arr(ifaces.ports).map(portOf).filter((p): p is UnifiPort => !!p).sort((a, b) => a.idx - b.idx),
    radios: arr(ifaces.radios).map(radioOf).filter((r): r is UnifiRadio => !!r),
    lags: arr(switching.lags).filter(isObj)
      .map(l => arr(l.portIdxs).map(int).filter((n): n is number => n !== null))
      .filter(l => l.length > 0),
  };
}

export function unifiStats(v: unknown): UnifiStats {
  const o = isObj(v) ? v : {};
  const up = isObj(o.uplink) ? o.uplink : {};
  const ifaces = isObj(o.interfaces) ? o.interfaces : {};
  const pct = (x: unknown) => { const n = num(x); return n !== null && n >= 0 && n <= 100 ? n : null; };
  return {
    cpuPct: pct(o.cpuUtilizationPct),
    memPct: pct(o.memoryUtilizationPct),
    load1: num(o.loadAverage1Min),
    uptimeSec: int(o.uptimeSec),
    uplinkRxBps: int(up.rxRateBps),
    uplinkTxBps: int(up.txRateBps),
    radioRetries: arr(ifaces.radios).filter(isObj)
      .map(r => ({ ghz: num(r.frequencyGHz), pct: pct(r.txRetriesPct) }))
      .filter((r): r is { ghz: number; pct: number } => r.ghz !== null && r.pct !== null),
  };
}

/** A connected client. VPN and Teleport clients have no MAC and are left out. */
export function unifiClient(v: unknown): UnifiClient | null {
  if (!isObj(v)) return null;
  const mac = unifiMac(v.macAddress);
  if (!mac) return null;
  const type = str(v.type, 16);
  if (type !== 'WIRED' && type !== 'WIRELESS') return null;
  const at = str(v.connectedAt, 40);
  return {
    mac,
    ip: ip(v.ipAddress),
    name: str(v.name, 255),
    wired: type === 'WIRED',
    uplinkId: unifiId(v.uplinkDeviceId),
    connectedAt: at && Number.isFinite(Date.parse(at)) ? at : null,
  };
}

const system = (v: Obj) => isObj(v.metadata) && v.metadata.origin === 'SYSTEM_DEFINED';

export function unifiNetwork(v: unknown): UnifiNetwork | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id); const name = str(v.name);
  if (!id || !name) return null;
  const vlan = int(v.vlanId);
  return {
    id, name, vlanId: vlan !== null && vlan >= 1 && vlan <= 4094 ? vlan : null,
    enabled: v.enabled !== false, management: str(v.management, 16), isDefault: v.default === true,
  };
}

export function unifiWifi(v: unknown): UnifiWifi | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id); const name = str(v.name, 64);
  if (!id || !name) return null;
  const net = isObj(v.network) ? v.network : {};
  return {
    id, name, enabled: v.enabled !== false,
    security: isObj(v.securityConfiguration) ? str(v.securityConfiguration.type, 32) : null,
    networkId: unifiId(net.networkId),
    bands: arr(v.broadcastingFrequenciesGHz).map(num).filter((n): n is number => n !== null),
    hidden: v.hideName === true,
  };
}

export function unifiZone(v: unknown): UnifiZone | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id); const name = str(v.name);
  if (!id || !name) return null;
  return { id, name, networkIds: arr(v.networkIds).map(unifiId).filter((x): x is string => !!x), system: system(v) };
}

export function unifiPolicy(v: unknown): UnifiPolicy | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id); const name = str(v.name);
  if (!id || !name) return null;
  const zone = (x: unknown) => (isObj(x) ? unifiId(x.zoneId) : null);
  return {
    id, index: int(v.index), name, enabled: v.enabled !== false,
    action: isObj(v.action) ? str(v.action.type, 16) : null,
    fromZoneId: zone(v.source), toZoneId: zone(v.destination),
    logging: v.loggingEnabled === true, system: system(v),
  };
}

export function unifiNamed(v: unknown): UnifiNamed | null {
  if (!isObj(v)) return null;
  const id = unifiId(v.id); const name = str(v.name);
  if (!id || !name) return null;
  return { id, name, type: str(v.type, 32), enabled: bool(v.enabled) };
}

/** Each parser over a list's rows, dropping what doesn't parse. */
export function parseAll<T>(rows: unknown[], parse: (v: unknown) => T | null): T[] {
  return rows.map(parse).filter((x): x is T => x !== null);
}

/**
 * A console's address as stored: https, a host and maybe a port, nothing
 * after. Accepts "192.168.1.1", "https://unifi.lan:8443/" and the like; the
 * API path is added when reading.
 */
export function consoleUrl(v: unknown): string | null {
  const s = str(v, 255);
  if (!s) return null;
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  if (u.pathname !== '/' && u.pathname !== '' ) return null;
  if (u.search || u.hash) return null;
  return `https://${u.host}`;
}

/** An API key as the console makes them: letters, digits and a few marks, no spaces. */
export const apiKeyOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_\-.]{16,128}$/.test(v);

/** A short, readable line for a console's refusal. */
export function unifiError(status: number): string {
  if (status === 401) return 'The console refused the API key (HTTP 401). Make the key on the console itself (Settings → Control Plane → Integrations); a key from unifi.ui.com won\'t work here.';
  if (status === 403) return 'The console accepted the key but refused this (HTTP 403). A key from a View Only admin can read but can\'t restart devices or power-cycle ports.';
  if (status === 404) return 'No UniFi Network API there (HTTP 404). It needs a UniFi OS console with UniFi Network 9.0 or later.';
  if (status === 429) return 'The console asked us to slow down (HTTP 429).';
  return `The console answered HTTP ${status}.`;
}
