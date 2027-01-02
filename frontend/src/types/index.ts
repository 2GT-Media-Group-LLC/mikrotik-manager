export type UserRole = 'admin' | 'operator' | 'viewer';

export interface User {
  id: number;
  username: string;
  email?: string | null;
  role: UserRole;
  auth_provider?: 'local' | 'oidc';
  created_at?: string;
  /** Still on the default password: must change it before using the app. */
  must_change_password?: boolean;
  /**
   * Per-site roles for an account limited to particular sites (P1-7), by site
   * id. Absent for a fleet-wide account. When set, `role` is the account's
   * highest site role capped at operator, so fleet-admin controls stay hidden.
   */
  siteRoles?: Record<string, UserRole>;
  /** This session's account sees only the topology map (D85). */
  topologyOnly?: boolean;
  /** This session is a display signed in by pairing: read-only, renews itself (#581). */
  display?: boolean;
  /** In Settings → Users: the account is a topology viewer (D85). */
  topology_only?: boolean;
}

export interface IpAddress {
  '.id': string;
  address: string;
  interface: string;
  network?: string;
  disabled?: string;
  invalid?: string;
  dynamic?: string;
  comment?: string;
}

export interface SystemConfig {
  identity: string;
  ntp: {
    enabled?: string;
    'primary-ntp'?: string;
    'secondary-ntp'?: string;
    [key: string]: string | undefined;
  };
  dns: {
    servers?: string;
    'allow-remote-requests'?: string;
    [key: string]: string | undefined;
  };
}

export interface PortVlanConfig {
  pvid?: number;
  tagged_vlans?: number[];
  untagged_vlans?: number[];
  mode?: 'access' | 'trunk';
  /** Trunk only: tagged_vlans is the complete set, so unlisted VLANs are removed. */
  replace_tagged?: boolean;
  /** Trunk only: drop untagged frames rather than put them in the PVID's VLAN. */
  tagged_only?: boolean;
  /** A timed change (#580): the switch changes the port back by itself at this time (ISO). */
  revert_at?: string;
}

/** A port change the switch puts back by itself at a set time (#580). */
export interface TimedChange {
  id: number;
  device_id: number;
  device_name: string;
  site_id: number | null;
  site_name: string | null;
  kind: string;
  port: string;
  summary: string;
  revert_at: string;
  status: 'scheduled' | 'done' | 'failed' | 'missed' | 'cancelled' | 'removed';
  message: string | null;
  created_by: string | null;
  created_at: string;
  checked_at: string | null;
  finished_at: string | null;
}

export type DeviceStatus = 'online' | 'offline' | 'unknown' | 'disabled';
export type DeviceType = 'router' | 'switch' | 'wireless_ap' | 'wisp' | 'other';

export interface Device {
  id: number;
  /** A stored password (#199). Absent on rows from older endpoints. */
  has_password?: boolean;
  /** A verified SSH key the manager logs in with (#199). */
  has_ssh_key?: boolean;
  name: string;
  /**
   * False: `name` follows the router's own /system/identity on every poll.
   * True: an operator named it deliberately (Add Device, or a rename in Edit
   * Device) and it stays put until "Use the router's identity" clears this.
   */
  name_locked?: boolean;
  /** The router's own name (/system identity), read every poll (#253). */
  ros_identity?: string | null;
  /**
   * Added over SSH only (#174): the RouterOS API isn't enabled yet. Reached
   * over SSH; the API is retried and the flag clears once it answers.
   */
  ssh_only?: boolean;
  /** The SSH jump host it's reached through; null for a direct connection. */
  jump_host_id?: number | null;
  /** When the API was last tried, and why it didn't work (SSH-only devices). */
  api_checked_at?: string | null;
  api_check_error?: string | null;
  ip_address: string;
  api_port: number;
  /** api-ssl on this port (#257). Null: TLS exactly when the port is 8729. */
  api_tls?: boolean | null;
  api_username: string;
  ssh_port?: number;
  ssh_username?: string;
  /** The fingerprint of an SSH key brought for it (#562); the key itself never leaves the server. */
  ssh_key_fingerprint?: string | null;
  model?: string;
  serial_number?: string;
  firmware_version?: string;
  ros_version?: string;
  /** "arm", "arm64", "mipsbe", "tile", etc. — RouterOS's own board architecture name. */
  architecture?: string;
  latest_ros_version?: string;
  /** The channel the device reported at its last update check (#413). */
  reported_update_channel?: string | null;
  firmware_update_available?: boolean;
  routerboard_upgrade_available?: boolean;
  upgrade_firmware_version?: string;
  device_type: DeviceType;
  status: DeviceStatus;
  last_seen?: string;
  notes?: string;
  site_id?: number | null;
  location_address?: string;
  location_lat?: number;
  location_lng?: number;
  /**
   * Where the device is for display: its own location, or its site's when it
   * has none (#167). Computed by the server; never saved on the device.
   */
  effective_location?: {
    address: string | null;
    lat: number | null;
    lng: number | null;
    source: 'device' | 'site';
  } | null;
  rack_name?: string;
  rack_slot?: string;
  /** Hardware health from /system/health (#168). */
  health_status?: 'ok' | 'degraded' | 'unknown' | null;
  health_issues?: { issues?: HealthIssue[]; ignored?: HealthIssue[] } | null;
  health_checked_at?: string | null;
  health_ignored?: string[];
  /** Which uplink a router with WAN failover is on (#654); null without failover. */
  wan_failover?: { state: 'main' | 'backup' | 'none' | 'other' | null; uplink: 'main' | 'backup' | null; since: string | null } | null;
  /** Expected to drop out (solar, battery); see utils/deviceState. */
  intermittent?: boolean;
  intermittent_alert_after_min?: number;
  /** Detected wireless role: none | standalone | cap | controller | controller_cap. */
  wifi_role?: string | null;
  has_lte?: boolean;
  /** When it last booted, from its uptime (#326). */
  boot_at?: string | null;
  /** Reboots in the last 30 days, including ones too quick to show as outages (device detail only). */
  reboots_30d?: number;
  last_reboot_at?: string | null;
  /** Runs User Manager, RouterOS's RADIUS server (#251); null until checked. */
  user_manager?: boolean | null;
  created_at: string;
  updated_at?: string;
  tags?: { id: number; name: string; color: string }[];
}

export interface HealthIssue {
  item: string;
  value: string;
  message: string;
}

export interface Tag {
  id: number;
  name: string;
  color: string;
  device_count?: number;
}

export interface Interface {
  id: number;
  device_id: number;
  name: string;
  type?: string;
  mac_address?: string;
  mtu?: number;
  running: boolean;
  disabled: boolean;
  comment?: string;
  speed?: string;
  full_duplex?: boolean;
  /**
   * RouterOS's factory name for the port, which survives renaming.
   * Absent on bridges, bonds and VLANs, and on rows collected before v0.24.15.
   */
  default_name?: string | null;
  /** Negotiated rate from /interface/ethernet/monitor, e.g. "25Gbps". */
  link_rate?: string | null;
  /**
   * Tri-state. Null means the port is not an SFP cage — RouterOS omits the
   * field on copper. False is an empty cage, true a seated module.
   */
  sfp_present?: boolean | null;
  sfp_type?: string | null;
  sfp_connector?: string | null;
  sfp_vendor?: string | null;
  config_json?: Record<string, string>;
  updated_at?: string;
}

export interface Vlan {
  id: number;
  device_id: number;
  vlan_id: number;
  name?: string;
  bridge?: string;
  /** Raw RouterOS spec this row came from; a range/list means the entry covers several VLANs. */
  vlan_ids?: string | null;
  tagged_ports?: string[];
  untagged_ports?: string[];
  /** The RouterOS row(s) as read: one object, or a list when several rows make up this VLAN. */
  config_json?: Record<string, string> | Record<string, string>[] | null;
}

export interface BridgeVlanEntry {
  device_id: number;
  bridge: string;
  port: string;
  pvid?: number;
  /** Every VLAN this port belongs to, tagged or untagged. */
  vlan_ids?: string[];
  tagged_vlan_ids?: string[];
  untagged_vlan_ids?: string[];
  /** True when the port is a tagged member of at least one VLAN (i.e. a trunk). */
  tagged: boolean;
  /** The bridge-port row as RouterOS printed it: `hw-offload`, `dynamic` and the rest. */
  config_json?: Record<string, string> | null;
  /** The VLAN 802.1X put the port in at the last poll (#656), and how; null when none. */
  dot1x_vlan_id?: number | null;
  dot1x_vlan_source?: 'radius' | 'guest' | 'reject' | 'server-fail' | null;
}

export interface SwitchPort extends Interface {
  bridgeInfo?: BridgeVlanEntry | null;
}

export interface PortClient {
  mac_address: string;
  hostname: string | null;
  custom_name: string | null;
  vendor: string | null;
  ip_address: string | null;
  client_type: string;
  vlan_id: number | null;
  signal_strength: number | null;
  first_seen: string | null;
  last_seen: string | null;
}

export interface PortClientsResult {
  classification: 'access' | 'uplink';
  reason: string;
  mac_count: number;
  vlan_count: number;
  neighbor: { neighbor_identity: string | null; neighbor_platform: string | null } | null;
  clients: PortClient[];
}

export interface PortMonitorData {
  // Link state
  status?: string;
  'auto-negotiation'?: string;
  rate?: string;
  'full-duplex'?: string;
  'tx-flow-control'?: string;
  'rx-flow-control'?: string;
  'fec-mode'?: string;
  // SFP
  'sfp-module-present'?: string;
  'sfp-type'?: string;
  'sfp-connector-type'?: string;
  'sfp-vendor-name'?: string;
  'sfp-vendor-part-number'?: string;
  'sfp-vendor-revision'?: string;
  'sfp-vendor-serial'?: string;
  'sfp-manufacturing-date'?: string;
  'sfp-wavelength'?: string;
  'sfp-temperature'?: string;
  'sfp-supply-voltage'?: string;
  'sfp-tx-bias-current'?: string;
  'sfp-tx-power'?: string;
  'sfp-rx-power'?: string;
  'sfp-link-length-50um'?: string;
  'sfp-link-length-62um'?: string;
  'sfp-link-length-copper'?: string;
  'sfp-link-length-multimode'?: string;
  'sfp-link-length-singlemode'?: string;
  [key: string]: string | undefined;
}

export type EventSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface DeviceEvent {
  id: number;
  device_id?: number;
  device_name?: string;
  event_time: string;
  severity: EventSeverity;
  topic?: string;
  message: string;
}

export interface Client {
  id: number;
  device_id: number;
  /**
   * Where a filled-in address came from: 'snmp' (a gateway's ARP table),
   * 'firewall' (its API, #595) or 'unifi' (a UniFi console). Null: a MikroTik's own.
   */
  ip_source?: string | null;
  /** Where a UniFi console sees it (1.2): the access point or switch it's really on. */
  unifi?: { device_id: number | null; device_name: string | null; role: 'gateway' | 'switch' | 'ap' | 'other' | null; wired: boolean; ip: string | null } | null;
  device_name?: string;
  mac_address: string;
  custom_name?: string;
  /** Effective device category: user override if set, else the fingerprint. */
  device_category?: string;
  /** What the fingerprint engine detected (before any user override). */
  auto_category?: string;
  /** User's manual category override, if any. */
  custom_category?: string | null;
  hostname?: string;
  vendor?: string;
  ip_address?: string;
  interface_name?: string;
  vlan_id?: number;
  tx_bytes: number;
  rx_bytes: number;
  signal_strength?: number;
  /** Link rates from the access point's side, bits per second (#252); wireless only. */
  tx_rate_bps?: number | string | null;
  rx_rate_bps?: number | string | null;
  client_type: 'wired' | 'wireless' | 'vpn';
  /** A VPN user (client_type 'vpn'): what the VPN server says about the session. */
  vpn?: ClientVpnInfo | null;
  active: boolean;
  last_seen?: string;
  /** Today's NetFlow upload+download total (0 when NetFlow is not collecting). */
  traffic_today_bytes?: number;
}

export interface ClientVpnInfo {
  service: 'l2tp' | 'sstp' | 'ovpn' | 'pptp' | 'pppoe' | 'wireguard' | 'ipsec';
  user: string;
  /** Where the user connected from. */
  remote: string | null;
  /** When the session started, ISO (PPP and IPsec). */
  since?: string | null;
  /** WireGuard: when the peer last handshook, ISO. */
  handshake_at?: string | null;
  /** PPP encryption, or the IPsec state. */
  detail: string | null;
}

export interface Backup {
  id: number;
  device_id: number;
  device_name?: string;
  filename: string;
  size_bytes?: number;
  backup_type: 'manual' | 'scheduled' | 'config-snapshot' | 'pre-upgrade' | 'pre-change';
  notes?: string;
  created_at: string;
  /** Holds passwords and keys; encrypted on disk, admin-only to view (#172). */
  contains_secrets?: boolean;
  /** 'binary' for a RouterOS .backup file (#641): download only. */
  format?: 'rsc' | 'binary';
  /** A binary backup saved with the binary backup password. */
  password_protected?: boolean;
  /** The device's type and tags, for the table (#219). */
  device_type?: string;
  device_tags?: { id: number; name: string; color: string }[];
}

export interface TopologyDevice {
  id: number;
  name: string;
  ip_address: string;
  model?: string;
  device_type: DeviceType;
  status: DeviceStatus;
  ros_version?: string;
  /** Cached /ip/address rows from the device (set by backend sync). */
  ip_addresses_jsonb?: { address: string; interface?: string; dynamic?: boolean }[];
  /** CAPsMAN: 'controller', 'cap', 'controller_cap', 'standalone' or 'none' (#367 role chip). */
  wifi_role?: string | null;
}

export interface TopologyLink {
  id: number;
  from_device_id?: number;
  from_interface?: string;
  to_device_id?: number;
  to_interface?: string;
  neighbor_address?: string;
  neighbor_identity?: string;
  neighbor_platform?: string;
  neighbor_mac?: string;
  stp_role?: string;
  /** With stp_role root on a cable both ends reported: which end's root port it is. */
  root_end?: 'from' | 'to' | 'both';
  stp_state?: string;
  bridge_name?: string;
  neighbor_caps?: string;
  link_type?: string;
  discovered_by?: string;
  from_device_name?: string;
  to_device_name?: string;
  /** RouterOS type of the reporting port (ether, vlan, wg...), when known (#367). */
  from_interface_type?: string | null;
  /** The bond the reporting port is in, from the device's own bonds (#367). */
  from_interface_bond?: string | null;
  /** The unmanaged node at the far end, when the link names it (OSPF #373, IS-IS #564). */
  external_id?: string | null;
  /** OSPF or IS-IS adjacency state (#373, #564). */
  link_state?: 'up' | 'down' | null;
  /** The neighbor sent no name or capabilities, so it's a computer (#750): what is known about it, or null when nothing is. */
  host?: { name: string | null; address: string | null; computer: boolean } | null;
  discovered_at: string;
}

/** A node the manager doesn't manage, added by hand (#147): ISP modem, server, NAS... */
export interface TopologyNode {
  id: number;
  site_id: number | null;
  name: string;
  kind: string;
  address: string | null;
  notes: string | null;
  /** Ping monitoring (#708); null when it's off. */
  monitor?: import('../services/api').NodeMonitor | null;
}

/** One end of a hand-drawn link: a managed device, your own node, or a discovered neighbour. */
export interface HandLinkEnd {
  kind: 'device' | 'node' | 'external';
  /** Device or node id, or the neighbour's map id ("ext-…"). */
  ref: number | string;
  /** For a neighbour: its name when the link was drawn, in case discovery stops seeing it. */
  name?: string | null;
}

/** A link drawn by hand (#147). */
export interface HandLink {
  id: number;
  label: string | null;
  /** The port at each end, as typed (#260). */
  aPort?: string | null;
  bPort?: string | null;
  a: HandLinkEnd;
  b: HandLinkEnd;
}

/** A client device, attached where it really connects (#147). */
export interface TopologyClient {
  mac: string;
  name: string;
  ip: string | null;
  deviceId: number;
  interface: string | null;
  wireless: boolean;
  /** False when only ARP or an uplink saw it, so the attachment is a guess. */
  portKnown: boolean;
  /** Seen on a port facing an unmanaged neighbour: drawn behind that neighbour. */
  behindNeighbour?: boolean;
  /** The VLAN it was seen in, labelled ("VLAN 1212 · guest" or a VLAN interface name), for grouping (#296). */
  vlan?: string | null;
  vendor?: string | null;
  lastSeen?: string | null;
}

export interface ExternalTopologyNode {
  id: string;
  name: string;
  address: string;
  platform: string;
  mac: string;
  caps?: string;
  /** Its LLDP system description, when it sent one (#367). */
  description?: string;
  /** Sent no name and no capabilities: a computer that speaks LLDP (#367). */
  host?: boolean;
}

/** A gateway's WAN: the interface it reports a public address on. */
export interface GatewayWan {
  iface: string | null;
  /** Empty for a topology viewer. */
  address: string;
  up: boolean | null;
  speedMbps: number | null;
  /** The ISP: who owns the address, from the IP-to-ASN database. A topology viewer gets the name only. */
  isp?: { asn: number | null; org: string | null; country: string | null } | null;
}

/** The internet above a site's SNMP gateway, where discovery put the gateway on the map. */
export interface TopologyInternet {
  /** The neighbour node that is the gateway. */
  extId: string;
  /** One of its sources: opens its device page (#607). */
  sourceId?: number;
  /** A UniFi gateway (1.2): opens its page. */
  unifiId?: number;
  gateway: string;
  /** Its last SNMP read worked. */
  ok: boolean;
  wan: GatewayWan[];
}

/** A neighbour node that is an SNMP device (#607): its name, role and device page. */
export interface TopologySnmpDevice {
  extId: string;
  /** One of its sources: opens its device page. */
  sourceId?: number;
  /** The UniFi device it is (1.2): opens that page when there's no SNMP one. */
  unifiId?: number;
  /** A UniFi device offline since it was added: no alerts, shown grey. */
  quiet?: boolean;
  name: string;
  role: 'gateway' | 'switch' | 'ap' | 'other';
  ok: boolean;
}

export interface MetricsSummary {
  devices: { total: number; online: number; offline: number; degraded?: number; intermittent_offline?: number };
  clients: { total: number; active: number };
  alerts: { critical: number; warning: number };
  availability?: { fleetUptimePct30d: number; reboots30d?: number; intermittentExcluded?: number };
}

/** Why a device is down on purpose (#674). */
export interface PlannedReason {
  kind: 'window' | 'reboot' | 'rollout' | 'upstream';
  reason: string;
  until: string;
  windowId: number | null;
  byDeviceId: number | null;
}

export interface DeviceAvailability {
  uptimePct: number;
  /** Outages that counted: planned ones (#674) aren't in it. */
  totalOutages: number;
  plannedOutages?: number;
  plannedOutageSec?: number;
  longestOutageSec: number;
  totalOutageSec: number;
  outages: {
    id: number;
    went_offline_at: string;
    came_back_online_at: string | null;
    duration_seconds: number | null;
    /** Planned up to here (#674); null when it wasn't planned. */
    planned_until?: string | null;
    planned_kind?: PlannedReason['kind'] | null;
    planned_reason?: string | null;
    maintenance_window_id?: number | null;
  }[];
  range: string;
  /** Planned downtime on now: a maintenance window, or a reboot or upgrade MikroMan runs. */
  plannedNow?: PlannedReason | null;
}

export interface TimeSeriesPoint {
  time: string;
  value: number;
  deviceId?: string;
}

export interface TrafficPoint {
  time: string;
  rx: number;
  tx: number;
}

export interface ResourcePoint {
  time: string;
  cpu_load?: number;
  memory_used?: number;
  memory_total?: number;
  /** The highest reading in the window (#402). */
  cpu_load_peak?: number;
  memory_used_peak?: number;
}

// ─── Wireless ─────────────────────────────────────────────────────────────────

export interface WirelessInterface {
  id: number;
  device_id: number;
  name: string;
  ssid?: string;
  mode?: string;
  band?: string;
  frequency?: number;
  channel_width?: string;
  tx_power?: number;
  tx_power_mode?: string;
  antenna_gain?: number;
  country?: string;
  installation?: string;
  disabled: boolean;
  running: boolean;
  mac_address?: string;
  security_profile?: string;
  noise_floor?: number;
  registered_clients: number;
  /** Configuration is owned by a CAPsMAN controller, not by this device. */
  managed_by_capsman?: boolean;
  radio_mac?: string | null;
  capsman_controller_mac?: string | null;
  config_json?: Record<string, string>;
  updated_at?: string;
}

export interface WirelessSecurityProfile {
  id?: number;
  '.id'?: string;
  device_id?: number;
  name: string;
  mode: string;
  authentication_types?: string[];
  'authentication-types'?: string;
  unicast_ciphers?: string[];
  'unicast-ciphers'?: string;
  group_ciphers?: string[];
  'group-ciphers'?: string;
  management_protection?: string;
  'management-protection'?: string;
  config_json?: Record<string, string>;
}

export interface WirelessAP {
  id: number;
  device_type?: DeviceType;
  name: string;
  ip_address: string;
  model?: string;
  status: string;
  last_seen?: string;
  ros_version?: string;
  rack_name?: string;
  rack_slot?: string;
  radio_count: number;
  client_count: number;
  ssid_count: number;
  wifi_role?: string | null;
  /** False for a CAPsMAN controller with no radios of its own: listed, not an AP (#365). */
  has_radios?: boolean;
}

export interface WirelessMetricPoint {
  time: string;
  interface: string;
  ssid?: string;
  registered_clients?: number;
  noise_floor?: number;
}

// ─── Rogue AP detection ─────────────────────────────────────────────────────

export interface RogueAp {
  ssid: string; bssid: string; vendor: string; signal: number; band: string;
  seenBy: string; scannedAt: string;
  /** Site of the AP that heard it. */
  siteId?: number | null;
  /** 'ssid': a foreign AP on the site's SSID; 'bssid': a copy of one of ours. */
  reason?: 'ssid' | 'bssid';
}
export interface NeighborAp extends RogueAp { security: string }
export interface RogueTrustedSsid { site_id: number; ssid: string; trusted_by: string | null; trusted_at: string }
export interface RogueApReport {
  rogues: RogueAp[];
  neighbors: NeighborAp[];
  /** Foreign APs on SSIDs the site trusts (its own non-MikroTik APs). */
  trusted?: RogueAp[];
  trustedSsids?: RogueTrustedSsid[];
  /** Sites whose trusted SSIDs this account may change. */
  canTrust?: number[];
  lastScanAt: string | null;
  scannedDevices: number;
}

// ─── RF Health ──────────────────────────────────────────────────────────────

/** How one radio's spectrum relates to every other radio at the same location. */
export type RfOverlapKind = 'clear' | 'co-channel' | 'partial';

export interface RfClash {
  kind: 'co-channel' | 'partial';
  overlap_mhz: number;
  device_name: string | null;
  interface_name: string | null;
  channel: number | null;
}

export interface RfChannelRow {
  device_id: number;
  device_name: string;
  name: string;
  ssid?: string;
  band?: string;
  frequency: number;
  channel_width?: string;
  registered_clients: number;
  /** Spectrum actually occupied, computed and tested server-side. */
  low_mhz: number;
  high_mhz: number;
  width_mhz: number;
  channel: number | null;
  overlap: RfOverlapKind;
  clashes: RfClash[];
  controller_device_id: number | null;
  controller_name: string | null;
  /** The RfLocation this radio is analysed in: a controller, or a site's standalone APs. */
  location_key: string;
}

export interface RfLocation {
  key: string;
  name: string;
  controller_device_id: number | null;
  radios: number;
  summary: { radios: number; clear: number; coChannel: number; partial: number };
}

export interface RfBandRange {
  band: '2.4' | '5' | '6';
  label: string;
  startMhz: number;
  endMhz: number;
}

export interface RfChannelUsage {
  radios: RfChannelRow[];
  locations: RfLocation[];
  bands: RfBandRange[];
}

export interface RfSignalRow {
  mac_address: string;
  signal_strength: number;
  device_id: number;
  device_name: string;
  custom_name?: string | null;
  hostname?: string | null;
}

export interface RfTxQualityRow {
  device_id: string;
  device_name?: string;
  interface: string;
  band: string;
  tx_retry_pct: number;
}


export interface ConfigSnapshotMeta {
  id: number;
  device_id: number;
  config_hash: string | null;
  change_summary: string | null;
  backup_id: number | null;
  has_backup: boolean;
  contains_secrets?: boolean | null;
  collected_at: string;
}

export interface ConfigSnapshotFull extends ConfigSnapshotMeta {
  config_text: string | null;
  text: string;
}

export interface ConfigDiffSide {
  id: number;
  text: string;
  collected_at: string;
}

export interface ConfigDiffResponse {
  from: ConfigDiffSide;
  to: ConfigDiffSide;
}

export interface ConfigCaptureResult {
  created: boolean;
  message: string;
  snapshot: ConfigSnapshotMeta;
}
