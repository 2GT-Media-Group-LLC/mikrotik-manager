import { readFile } from 'node:fs/promises';
import { pool } from '../config/database';
import bcrypt from 'bcryptjs';
import { backfillProxyConnections } from '../services/ProxyLogService';
import { validatePassword } from '../utils/passwordPolicy';
import { fillClientOverrides } from '../utils/clientOverrides';
import { prepareSessions } from '../services/netflow/sessionPartitions';

const MIGRATION_SQL = `
-- Users
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Devices
CREATE TABLE IF NOT EXISTS devices (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  ip_address VARCHAR(45) NOT NULL,
  api_port INTEGER NOT NULL DEFAULT 8728,
  ssh_port INTEGER NOT NULL DEFAULT 22,
  api_username VARCHAR(50) NOT NULL,
  api_password_encrypted TEXT NOT NULL,
  ssh_username VARCHAR(50),
  ssh_password_encrypted TEXT,
  model VARCHAR(100),
  serial_number VARCHAR(50),
  firmware_version VARCHAR(50),
  ros_version VARCHAR(20),
  device_type VARCHAR(20) DEFAULT 'router',
  status VARCHAR(20) DEFAULT 'unknown',
  last_seen TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Device full config snapshots
CREATE TABLE IF NOT EXISTS device_configs (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  config_json JSONB NOT NULL,
  collected_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_device_configs_device ON device_configs(device_id, collected_at DESC);

-- Network interfaces
CREATE TABLE IF NOT EXISTS interfaces (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name VARCHAR(50) NOT NULL,
  type VARCHAR(30),
  mac_address VARCHAR(17),
  mtu INTEGER,
  running BOOLEAN DEFAULT FALSE,
  disabled BOOLEAN DEFAULT FALSE,
  comment TEXT,
  speed VARCHAR(20),
  full_duplex BOOLEAN,
  config_json JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, name)
);

-- VLANs
CREATE TABLE IF NOT EXISTS vlans (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  vlan_id INTEGER NOT NULL,
  name VARCHAR(100),
  bridge VARCHAR(50),
  tagged_ports TEXT[],
  untagged_ports TEXT[],
  config_json JSONB,
  UNIQUE(device_id, vlan_id)
);

-- Bridge VLAN table entries (for switch port VLAN mapping)
CREATE TABLE IF NOT EXISTS bridge_vlan_entries (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  bridge VARCHAR(50) NOT NULL,
  port VARCHAR(50) NOT NULL,
  vlan_ids TEXT[],
  pvid INTEGER,
  tagged BOOLEAN DEFAULT FALSE,
  config_json JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, bridge, port)
);

-- Network clients (ARP/DHCP/wireless leases)
CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  mac_address VARCHAR(17) NOT NULL,
  hostname VARCHAR(255),
  ip_address VARCHAR(45),
  interface_name VARCHAR(50),
  tx_bytes BIGINT DEFAULT 0,
  rx_bytes BIGINT DEFAULT 0,
  signal_strength INTEGER,
  comment TEXT,
  client_type VARCHAR(20) DEFAULT 'wired',
  active BOOLEAN DEFAULT FALSE,
  last_seen TIMESTAMPTZ,
  UNIQUE(device_id, mac_address)
);
CREATE INDEX IF NOT EXISTS idx_clients_mac ON clients(mac_address);

-- Events and alerts
CREATE TABLE IF NOT EXISTS events (
  id SERIAL PRIMARY KEY,
  device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  event_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  severity VARCHAR(20) NOT NULL DEFAULT 'info',
  topic VARCHAR(100),
  message TEXT NOT NULL,
  raw_json JSONB
);
CREATE INDEX IF NOT EXISTS idx_events_device_time ON events(device_id, event_time DESC);
CREATE INDEX IF NOT EXISTS idx_events_time ON events(event_time DESC);
CREATE INDEX IF NOT EXISTS idx_events_severity ON events(severity, event_time DESC);

-- Backups
CREATE TABLE IF NOT EXISTS backups (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL,
  file_path VARCHAR(500) NOT NULL,
  size_bytes INTEGER,
  backup_type VARCHAR(20) DEFAULT 'manual',
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Topology links (discovered via LLDP/CDP/neighbor)
CREATE TABLE IF NOT EXISTS topology_links (
  id SERIAL PRIMARY KEY,
  from_device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  from_interface VARCHAR(50),
  to_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  to_interface VARCHAR(50),
  neighbor_address VARCHAR(45),
  neighbor_identity VARCHAR(255),
  neighbor_platform VARCHAR(255),
  link_type VARCHAR(20) DEFAULT 'lldp',
  discovered_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(from_device_id, from_interface)
);

-- Application settings
CREATE TABLE IF NOT EXISTS app_settings (
  key VARCHAR(100) PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Incremental schema updates
ALTER TABLE clients ADD COLUMN IF NOT EXISTS vendor VARCHAR(255);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS vlan_id INTEGER;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS custom_name VARCHAR(255);
-- first_seen: when this client was first discovered ("connected since"); set once, preserved across polls
ALTER TABLE clients ADD COLUMN IF NOT EXISTS first_seen TIMESTAMPTZ;
UPDATE clients SET first_seen = last_seen WHERE first_seen IS NULL;
-- custom_category: user override of the fingerprinted device category
ALTER TABLE clients ADD COLUMN IF NOT EXISTS custom_category VARCHAR(30);

-- Firmware orchestration: staged fleet upgrades in waves
CREATE TABLE IF NOT EXISTS firmware_rollouts (
  id              SERIAL PRIMARY KEY,
  name            VARCHAR(100) NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending|running|completed|failed|cancelled
  halt_on_failure BOOLEAN NOT NULL DEFAULT TRUE,
  pre_backup      BOOLEAN NOT NULL DEFAULT TRUE,
  scheduled_at    TIMESTAMPTZ,
  started_at      TIMESTAMPTZ,
  finished_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS firmware_rollout_devices (
  id           SERIAL PRIMARY KEY,
  rollout_id   INTEGER NOT NULL REFERENCES firmware_rollouts(id) ON DELETE CASCADE,
  device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  wave         INTEGER NOT NULL DEFAULT 1,
  status       VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending|backing_up|upgrading|rebooting|verifying|success|failed|skipped
  from_version VARCHAR(30),
  to_version   VARCHAR(30),
  error        TEXT,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fw_rollout_devices ON firmware_rollout_devices(rollout_id, wave, id);

-- Platform & automation: scoped API tokens, outbound webhooks, scheduled reports
CREATE TABLE IF NOT EXISTS api_tokens (
  id           SERIAL PRIMARY KEY,
  name         VARCHAR(100) NOT NULL,
  token_hash   VARCHAR(64) NOT NULL UNIQUE,
  prefix       VARCHAR(12) NOT NULL,
  scope        VARCHAR(10) NOT NULL DEFAULT 'read', -- read|write
  created_by   VARCHAR(50),
  last_used_at TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS webhooks (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  url           TEXT NOT NULL,
  secret        VARCHAR(128),
  events        TEXT[] NOT NULL DEFAULT '{}',
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  last_status   INTEGER,
  last_fired_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS report_schedules (
  id           SERIAL PRIMARY KEY,
  name         VARCHAR(100) NOT NULL,
  frequency    VARCHAR(10) NOT NULL DEFAULT 'weekly', -- daily|weekly|monthly
  recipients   TEXT NOT NULL,
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  last_sent_at TIMESTAMPTZ,
  next_run_at  TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE events ADD COLUMN IF NOT EXISTS log_id VARCHAR(20);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_device_log_id ON events(device_id, log_id);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS neighbor_mac VARCHAR(17);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS stp_role VARCHAR(20);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS stp_state VARCHAR(20);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS bridge_name VARCHAR(50);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS location_address TEXT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS location_lat NUMERIC(10,7);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS location_lng NUMERIC(10,7);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS rack_name VARCHAR(100);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS rack_slot VARCHAR(20);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS neighbor_caps VARCHAR(255);
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS discovered_by VARCHAR(50);
-- RouterOS can return a long comma-separated discovered-by list; 50 chars was too small.
ALTER TABLE topology_links ALTER COLUMN discovered_by TYPE VARCHAR(512);
-- Interface names from neighbor discovery can exceed 50 chars (long bridge/bond names).
ALTER TABLE topology_links ALTER COLUMN from_interface TYPE VARCHAR(512);
ALTER TABLE topology_links ALTER COLUMN to_interface TYPE VARCHAR(512);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS firmware_update_available BOOLEAN DEFAULT FALSE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS latest_ros_version VARCHAR(20);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS routerboard_upgrade_available BOOLEAN DEFAULT FALSE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS upgrade_firmware_version VARCHAR(20);

-- Config history / drift detection: each snapshot stores the canonical /export
-- .rsc text (config_text), deduped by content hash, and links to the restorable
-- backup that holds the same .rsc. The snapshot and its backup are one artifact,
-- so deleting the backup cascades to remove the snapshot (kept consistent).
ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS config_hash VARCHAR(64);
ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS change_summary TEXT;
ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS config_text TEXT;
ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS backup_id INTEGER REFERENCES backups(id) ON DELETE SET NULL;
-- Upgrade the backup_id FK from SET NULL to CASCADE so a snapshot and its backup
-- stay in lockstep (deleting the backup removes the now-unrestorable snapshot).
ALTER TABLE device_configs DROP CONSTRAINT IF EXISTS device_configs_backup_id_fkey;
ALTER TABLE device_configs ADD CONSTRAINT device_configs_backup_id_fkey
  FOREIGN KEY (backup_id) REFERENCES backups(id) ON DELETE CASCADE;

-- Cached IPv4/IPv6 addresses from /ip/address (per device) for topology resolution:
-- neighbors seen only by IP (CDP/MNDP) can be matched to managed devices even
-- when the address is not the device's management IP.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ip_addresses_jsonb JSONB;

-- The management address can now be a hostname (DDNS name, public FQDN), not
-- only a LAN IP, so 45 chars (enough for an IPv6 literal) is too narrow —
-- widen to fit a full DNS name. A no-op if already this size or larger.
ALTER TABLE devices ALTER COLUMN ip_address TYPE VARCHAR(253);

-- Whether the name column should keep following the router's own
-- /system/identity on every poll (DeviceCollector.collectSystemInfo), or was
-- set deliberately by an operator and must be left alone until they choose to
-- follow it again. Defaults false for every existing row, so nothing already
-- relying on the old always-follow behaviour changes.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS name_locked BOOLEAN NOT NULL DEFAULT false;

-- Allow multiple neighbors per interface (one row per neighbor, not per port)
ALTER TABLE topology_links DROP CONSTRAINT IF EXISTS topology_links_from_device_id_from_interface_key;

-- Alert rules — one row per event type
CREATE TABLE IF NOT EXISTS alert_rules (
  event_type    VARCHAR(50) PRIMARY KEY,
  enabled       BOOLEAN     NOT NULL DEFAULT false,
  threshold     INTEGER,
  cooldown_min  INTEGER     NOT NULL DEFAULT 15,
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Alert channels — email / Slack / Discord / Telegram
CREATE TABLE IF NOT EXISTS alert_channels (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(100) NOT NULL,
  type        VARCHAR(20)  NOT NULL CHECK (type IN ('email','slack','discord','telegram','ntfy','gotify')),
  enabled     BOOLEAN      NOT NULL DEFAULT true,
  config      JSONB        NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ  DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  DEFAULT NOW()
);

-- Alert send history
CREATE TABLE IF NOT EXISTS alert_history (
  id                  SERIAL PRIMARY KEY,
  event_type          VARCHAR(50) NOT NULL,
  device_id           INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  device_name         VARCHAR(255),
  message             TEXT NOT NULL,
  channels_notified   JSONB,
  sent_at             TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_alert_history_sent ON alert_history(sent_at DESC);

-- Wireless interfaces (radio hardware config + SSID settings)
CREATE TABLE IF NOT EXISTS wireless_interfaces (
  id                 SERIAL PRIMARY KEY,
  device_id          INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name               VARCHAR(50) NOT NULL,
  ssid               VARCHAR(100),
  mode               VARCHAR(30),
  band               VARCHAR(50),
  frequency          INTEGER,
  channel_width      VARCHAR(30),
  tx_power           INTEGER,
  tx_power_mode      VARCHAR(30),
  antenna_gain       INTEGER,
  country            VARCHAR(50),
  installation       VARCHAR(20) DEFAULT 'indoor',
  disabled           BOOLEAN DEFAULT FALSE,
  running            BOOLEAN DEFAULT FALSE,
  mac_address        VARCHAR(17),
  security_profile   VARCHAR(100),
  noise_floor        INTEGER,
  registered_clients INTEGER DEFAULT 0,
  config_json        JSONB,
  updated_at         TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, name)
);

-- Spectral scan snapshots
CREATE TABLE IF NOT EXISTS spectral_scan_data (
  id             SERIAL PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name TEXT NOT NULL,
  scanned_at     TIMESTAMPTZ DEFAULT NOW(),
  data           JSONB NOT NULL,
  scan_type      TEXT DEFAULT 'scheduled'
);
CREATE INDEX IF NOT EXISTS idx_spectral_scan_device
  ON spectral_scan_data(device_id, interface_name, scanned_at DESC);

-- AP scan results (nearby access points discovered by wireless scan)
CREATE TABLE IF NOT EXISTS ap_scan_data (
  id         SERIAL PRIMARY KEY,
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  scanned_at TIMESTAMPTZ DEFAULT NOW(),
  data       JSONB NOT NULL,
  scan_type  TEXT DEFAULT 'scheduled'
);
CREATE INDEX IF NOT EXISTS idx_ap_scan_device
  ON ap_scan_data(device_id, scanned_at DESC);

-- Device credential presets — reusable API/SSH credential sets, referenced
-- by name when adding or editing a managed device. Passwords are stored
-- encrypted at rest (same scheme as devices.api_password_encrypted) so the
-- plaintext never leaves the backend.
CREATE TABLE IF NOT EXISTS credential_presets (
  id                      SERIAL PRIMARY KEY,
  name                    VARCHAR(100) NOT NULL UNIQUE,
  api_username            VARCHAR(50)  NOT NULL,
  api_password_encrypted  TEXT         NOT NULL,
  api_port                INTEGER,
  ssh_username            VARCHAR(50),
  ssh_password_encrypted  TEXT,
  ssh_port                INTEGER,
  notes                   TEXT,
  created_at              TIMESTAMPTZ DEFAULT NOW(),
  updated_at              TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE credential_presets ADD COLUMN IF NOT EXISTS allow_operator_use BOOLEAN NOT NULL DEFAULT TRUE;

-- Maintenance windows — suppress alerts for planned downtime
CREATE TABLE IF NOT EXISTS maintenance_windows (
  id             SERIAL PRIMARY KEY,
  name           VARCHAR(100) NOT NULL,
  device_ids     INTEGER[] NOT NULL DEFAULT '{}',
  start_at       TIMESTAMPTZ NOT NULL,
  end_at         TIMESTAMPTZ NOT NULL,
  recurring_cron VARCHAR(100),
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_maintenance_windows_active ON maintenance_windows(active, start_at, end_at);

-- Device tags
CREATE TABLE IF NOT EXISTS tags (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(50) NOT NULL UNIQUE,
  color      VARCHAR(20) NOT NULL DEFAULT '#6366f1',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_tags (
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  tag_id    INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (device_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_device_tags_tag ON device_tags(tag_id);

-- Audit log — records all write operations performed by authenticated users
CREATE TABLE IF NOT EXISTS audit_log (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER,
  username     VARCHAR(50),
  method       VARCHAR(10) NOT NULL,
  path         TEXT NOT NULL,
  entity_type  VARCHAR(50),
  entity_id    INTEGER,
  summary      TEXT,
  ip_address   VARCHAR(45),
  status_code  INTEGER,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id, created_at DESC);

-- Device availability (offline/online outage tracking)
CREATE TABLE IF NOT EXISTS device_availability (
  id                  SERIAL PRIMARY KEY,
  device_id           INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  went_offline_at     TIMESTAMPTZ NOT NULL,
  came_back_online_at TIMESTAMPTZ,
  duration_seconds    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_device_availability_device ON device_availability(device_id, went_offline_at DESC);

-- Manual topology links — user-drawn connections for devices with no auto-discovery
-- manual_topology_links (links between two managed devices) was replaced by
-- topology_hand_links (#147); its rows are copied there below.

-- Configuration templates (reusable config sets pushed to devices or groups)
CREATE TABLE IF NOT EXISTS config_templates (
  id               SERIAL PRIMARY KEY,
  name             VARCHAR(100) NOT NULL UNIQUE,
  description      TEXT,
  applies_to_type  VARCHAR(20),
  template_json    JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

-- TOTP two-factor authentication
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;

-- OIDC / SSO identity mapping. Local users keep password_hash; SSO users are
-- keyed by (oidc_issuer, oidc_subject) and have a null password_hash.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS oidc_subject VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS oidc_issuer VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(20) NOT NULL DEFAULT 'local';
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email)) WHERE email IS NOT NULL;

-- Per-client daily traffic rollups from the NetFlow collector. mac_address
-- also holds the pseudo-clients 'unknown' (unmapped local IPs) and 'other'
-- (clients folded by the top-N cardinality cap).
CREATE TABLE IF NOT EXISTS client_traffic_daily (
  mac_address    VARCHAR(17) NOT NULL,
  day            DATE        NOT NULL,
  upload_bytes   BIGINT      NOT NULL DEFAULT 0,
  download_bytes BIGINT      NOT NULL DEFAULT 0,
  app_breakdown  JSONB       NOT NULL DEFAULT '{}',
  PRIMARY KEY (mac_address, day)
);
CREATE INDEX IF NOT EXISTS idx_client_traffic_daily_day ON client_traffic_daily(day DESC);

-- Change Guard: in-flight and historical "safe apply" operations. A pending row
-- means a restore point + auto-revert scheduler are armed on the device; the
-- manager either commits (disarms) or leaves the device to restore itself.
CREATE TABLE IF NOT EXISTS device_change_guards (
  id             SERIAL PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  token          VARCHAR(64) NOT NULL,
  mode           VARCHAR(10) NOT NULL DEFAULT 'binary',
  restore_point  VARCHAR(64),
  scheduler_name VARCHAR(64),
  status         VARCHAR(16) NOT NULL DEFAULT 'pending',
  change_kind    VARCHAR(64),
  change_summary TEXT,
  note           TEXT,
  user_id        INTEGER,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  expires_at     TIMESTAMPTZ,
  committed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_change_guards_device ON device_change_guards(device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_guards_pending ON device_change_guards(status, expires_at);

-- CAPsMAN support (github issue #94).
--
-- A CAPsMAN-managed AP holds none of its own wireless configuration, so reading
-- /interface/wifi/print on it yields blank SSID/security/band. Recording the
-- device's role, and marking which interfaces are provisioned rather than local,
-- lets the UI say "managed by CAPsMAN" instead of showing an AP that looks broken.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS wifi_role VARCHAR(16);
ALTER TABLE wireless_interfaces ADD COLUMN IF NOT EXISTS managed_by_capsman BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE wireless_interfaces ADD COLUMN IF NOT EXISTS radio_mac VARCHAR(17);
ALTER TABLE wireless_interfaces ADD COLUMN IF NOT EXISTS capsman_controller_mac VARCHAR(17);

-- Radios a controller manages, local and remote. matched_device_id is resolved by
-- radio MAC against the fleet's interface MACs; it stays NULL for a CAP that is not
-- itself a managed device, which is a legitimate state rather than an error.
CREATE TABLE IF NOT EXISTS capsman_radios (
  id                   SERIAL PRIMARY KEY,
  controller_device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  radio_mac            VARCHAR(17) NOT NULL,
  interface_name       VARCHAR(64),
  local                BOOLEAN NOT NULL DEFAULT FALSE,
  hw_type              VARCHAR(64),
  current_channel      TEXT,
  remote_cap_name      VARCHAR(128),
  matched_device_id    INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  config_json          JSONB,
  updated_at           TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(controller_device_id, radio_mac)
);
CREATE INDEX IF NOT EXISTS idx_capsman_radios_device ON capsman_radios(matched_device_id);

-- Named configurations and the provisioning rules that bind them to radios. Both
-- are read-only for now; editing them would push to every bound AP at once.
CREATE TABLE IF NOT EXISTS capsman_configurations (
  id                   SERIAL PRIMARY KEY,
  controller_device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name                 VARCHAR(128) NOT NULL,
  ssid                 VARCHAR(128),
  mode                 VARCHAR(32),
  band                 VARCHAR(64),
  security             VARCHAR(128),
  authentication_types VARCHAR(128),
  config_json          JSONB,
  updated_at           TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(controller_device_id, name)
);

CREATE TABLE IF NOT EXISTS capsman_provisioning (
  id                   SERIAL PRIMARY KEY,
  controller_device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ros_id               VARCHAR(32) NOT NULL,
  action               VARCHAR(64),
  master_configuration VARCHAR(128),
  slave_configurations TEXT,
  radio_mac            VARCHAR(17),
  comment              TEXT,
  disabled             BOOLEAN NOT NULL DEFAULT FALSE,
  config_json          JSONB,
  updated_at           TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(controller_device_id, ros_id)
);

-- CAPsMAN radio live state (issue #94 follow-up). current-channels from
-- /interface/wifi/radio is the list of channels the radio *supports* — kilobytes of
-- text — not the one it is operating on. The operating channel, link state, peer
-- counts and TX power come from /interface/wifi/monitor instead.
ALTER TABLE capsman_radios ADD COLUMN IF NOT EXISTS state VARCHAR(32);
ALTER TABLE capsman_radios ADD COLUMN IF NOT EXISTS registered_peers INTEGER;
ALTER TABLE capsman_radios ADD COLUMN IF NOT EXISTS authorized_peers INTEGER;
ALTER TABLE capsman_radios ADD COLUMN IF NOT EXISTS tx_power INTEGER;
-- Stored channel is now the operating channel; drop the capability lists already
-- collected so no one is left looking at two kilobytes of text.
UPDATE capsman_radios SET current_channel = NULL WHERE length(current_channel) > 64;

-- A CAP holds no local configuration, so its interface rows carry no SSID. The
-- controller does know it, on its own mirror of the CAP interface (#94).
ALTER TABLE capsman_radios ADD COLUMN IF NOT EXISTS ssid VARCHAR(128);

-- Security check suppressions (github issue #101).
--
-- A heuristic you disagree with and cannot dismiss discredits the whole posture
-- score. Cleartext API is the example: on a fleet reachable only across WireGuard,
-- TLS adds nothing to the threat model, and the warning is permanent noise.
-- device_id NULL means fleet-wide; a row for a specific device silences it there
-- only. Suppressed checks are still reported, marked and excluded from the score,
-- so nothing becomes invisible.
CREATE TABLE IF NOT EXISTS security_check_suppressions (
  id          SERIAL PRIMARY KEY,
  check_id    VARCHAR(64) NOT NULL,
  device_id   INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  reason      TEXT,
  created_by  VARCHAR(50),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
-- Partial indexes because a UNIQUE constraint containing NULL does not dedupe.
CREATE UNIQUE INDEX IF NOT EXISTS idx_seccheck_supp_global
  ON security_check_suppressions (check_id) WHERE device_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_seccheck_supp_device
  ON security_check_suppressions (check_id, device_id) WHERE device_id IS NOT NULL;

-- Which wireless stack a device runs: the RouterOS 7 'wifi' packages or the legacy
-- 'wireless' one. Needed to answer a fleet-wide question — if nothing runs the
-- legacy driver, the TX-retries panel can never have data and should not be shown
-- (github issue #96).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS wifi_package VARCHAR(16);

-- RouterBOOT as a follow-on step in a staged rollout (github issue #113).
-- MikroTik's own guidance is to upgrade the bootloader after RouterOS, which until
-- now meant visiting every device by hand — the exact task staged rollouts exist to
-- remove.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS routerboot_after BOOLEAN NOT NULL DEFAULT FALSE;
-- A new major version (RouterOS 6 to 7) is installed only when the rollout
-- allows it; otherwise such a device is skipped with the reason.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS allow_major BOOLEAN NOT NULL DEFAULT FALSE;
-- What a rollout upgrades (#262): 'routeros' (with RouterBOOT after, if asked),
-- or 'routerboot' alone, for a fleet already on the RouterOS it wants.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'routeros';
-- How many devices in a wave may upgrade at once (issue #135). Default 1 keeps
-- the sequential behaviour every existing rollout was built around; raising it
-- trades canary strictness for wall-clock time, which is the operator's call.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS wave_concurrency INTEGER NOT NULL DEFAULT 1;

-- Temporarily dismissed "Things to handle" items (github issue #102).
--
-- Insights are recomputed from live state on every request and have no natural id,
-- so a dismissal is keyed on a fingerprint of what the item is about. Dismissals
-- expire: the point is "not now", not "never" — an item that is genuinely handled
-- stops being produced, and one that is not should come back and ask again.
CREATE TABLE IF NOT EXISTS insight_dismissals (
  fingerprint  VARCHAR(160) PRIMARY KEY,
  category     VARCHAR(40),
  title        TEXT,
  dismissed_by VARCHAR(50),
  dismissed_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_insight_dismissals_expiry ON insight_dismissals(expires_at);

-- ntfy.sh notification channel (github issue #93), Gotify (#169). The channel
-- type is a CHECK constraint rather than a lookup table, so widening it means
-- replacing it -- here, in this one statement. A second, later replacement would
-- have this one re-add the narrower list first and fail on existing rows.
ALTER TABLE alert_channels DROP CONSTRAINT IF EXISTS alert_channels_type_check;
ALTER TABLE alert_channels ADD CONSTRAINT alert_channels_type_check
  CHECK (type IN ('email','slack','discord','telegram','ntfy','gotify'));

-- Change Guard ledger: committed_at used to be stamped for every terminal status,
-- so an abandoned or failed guard read as though the change had been kept. It now
-- means what it says, and resolved_at records when the guard finished either way.
ALTER TABLE device_change_guards ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
UPDATE device_change_guards
   SET resolved_at = COALESCE(resolved_at, committed_at)
 WHERE status <> 'pending' AND resolved_at IS NULL;
UPDATE device_change_guards SET committed_at = NULL WHERE status <> 'committed';

-- VLAN cache correctness.
--
-- The original key, UNIQUE(device_id, vlan_id), assumed a VID is unique per device.
-- It is not: RouterOS keys the bridge VLAN table on (bridge, vlan-ids), so the same
-- VID on two bridges collapsed onto one row and each poll overwrote the other. The
-- collector also stored only the first VID of a spec like "10-20"; it now expands
-- ranges into one row per VID and records the spec it came from in vlan_ids.
ALTER TABLE vlans ADD COLUMN IF NOT EXISTS vlan_ids TEXT;
ALTER TABLE vlans ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
UPDATE vlans SET bridge = '' WHERE bridge IS NULL;
ALTER TABLE vlans ALTER COLUMN bridge SET DEFAULT '';
ALTER TABLE vlans ALTER COLUMN bridge SET NOT NULL;
ALTER TABLE vlans DROP CONSTRAINT IF EXISTS vlans_device_id_vlan_id_key;
-- Collapse rows the old key could not distinguish, keeping the most recent.
DELETE FROM vlans a USING vlans b
  WHERE a.id < b.id AND a.device_id = b.device_id AND a.bridge = b.bridge AND a.vlan_id = b.vlan_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_vlans_device_bridge_vid ON vlans (device_id, bridge, vlan_id);

-- Per-port VLAN membership. vlan_ids was declared but never written and tagged
-- was hardcoded false, which left the port editor unable to tell a trunk from an
-- access port. Both are now derived from the bridge VLAN table.
ALTER TABLE bridge_vlan_entries ADD COLUMN IF NOT EXISTS tagged_vlan_ids TEXT[];
ALTER TABLE bridge_vlan_entries ADD COLUMN IF NOT EXISTS untagged_vlan_ids TEXT[];

-- Bridge VLAN filtering lived only inside interfaces.config_json, so nothing could
-- query for it. Null for non-bridge interfaces.
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS vlan_filtering BOOLEAN;

-- Config Health: standing audit findings, one row per (device, distinct problem).
-- Rows are refreshed in place so first_seen shows how long a problem has existed,
-- and findings absent from the latest scan are pruned.
CREATE TABLE IF NOT EXISTS device_config_findings (
  id           SERIAL PRIMARY KEY,
  device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  rule         VARCHAR(64)  NOT NULL,
  fingerprint  VARCHAR(160) NOT NULL,
  severity     VARCHAR(16)  NOT NULL,
  title        TEXT         NOT NULL,
  detail       TEXT         NOT NULL,
  remediation  TEXT,
  doc_url      TEXT,
  objects      TEXT[]       NOT NULL DEFAULT '{}',
  first_seen   TIMESTAMPTZ  DEFAULT NOW(),
  last_seen    TIMESTAMPTZ  DEFAULT NOW(),
  UNIQUE(device_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_config_findings_device ON device_config_findings(device_id, severity);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS config_health_checked_at TIMESTAMPTZ;

-- Wireless security profiles (WPA/WPA2/WPA3 config)
CREATE TABLE IF NOT EXISTS wireless_security_profiles (
  id                    SERIAL PRIMARY KEY,
  device_id             INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name                  VARCHAR(100) NOT NULL,
  mode                  VARCHAR(30) DEFAULT 'none',
  authentication_types  TEXT[] DEFAULT '{}',
  unicast_ciphers       TEXT[] DEFAULT '{}',
  group_ciphers         TEXT[] DEFAULT '{}',
  management_protection VARCHAR(20) DEFAULT 'disabled',
  config_json           JSONB,
  updated_at            TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, name)
);

-- LTE / cellular support (discussion #85).
--
-- has_lte is set during interface collection rather than inferred from
-- device_type: a cellular modem turns up on routers, CPE and travel gear alike,
-- and probing every device on every fast poll to find out costs more than
-- remembering the answer.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS has_lte BOOLEAN NOT NULL DEFAULT FALSE;

-- The device's own clock settings (#117).
--
-- RouterOS writes log timestamps in the device's local time and never says so.
-- Without knowing the zone, an event can only be stored at the moment it was
-- collected — which looks right on a live poll and is badly wrong for a backlog.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS time_zone_name VARCHAR(64);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS gmt_offset VARCHAR(16);

-- Latest state of each LTE interface. One row per interface, overwritten on each
-- poll; the time series lives in InfluxDB and the movement history below.
--
-- Almost every column is nullable on purpose. What an LTE interface reports
-- depends on the modem chipset rather than on RouterOS — the Quectel EG18-EA
-- this was built against reports no registration-status, no pin-status and no
-- tracking area, while others do — so absence is a normal state, not an error.
CREATE TABLE IF NOT EXISTS lte_interfaces (
  id                 SERIAL PRIMARY KEY,
  device_id          INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name     VARCHAR(64) NOT NULL,
  status             VARCHAR(32),
  data_class         VARCHAR(32),
  modem_model        VARCHAR(64),
  modem_revision     VARCHAR(64),
  operator           VARCHAR(64),
  cell_id            VARCHAR(32),
  enb_id             VARCHAR(32),
  sector_id          VARCHAR(32),
  phy_cell_id        VARCHAR(32),
  session_uptime_s   BIGINT,
  primary_band       JSONB,
  ca_bands           JSONB NOT NULL DEFAULT '[]'::jsonb,
  rssi               REAL,
  rsrp               REAL,
  rsrq               REAL,
  sinr               REAL,
  cqi                INTEGER,
  rank_indicator     INTEGER,
  mcs                INTEGER,
  dl_modulation      VARCHAR(32),
  quality            VARCHAR(16),
  -- Configured allow-list from /interface/lte, e.g. "1,3,7". Empty means auto.
  allowed_bands      VARCHAR(128),
  network_mode       VARCHAR(64),
  apn_profiles       VARCHAR(128),
  allow_roaming      BOOLEAN,
  config_json        JSONB,
  updated_at         TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, interface_name)
);

-- Tower and band movement, reconstructed by comparing consecutive polls.
--
-- Scanning costs service to run and finds nothing at a site served by a single
-- base station, and the modem may log nothing at all, so polling is the only
-- vantage point that always exists. session-uptime
-- running backwards means the modem re-registered; a changed cell id means it
-- handed over. Neither can be recovered after the fact, so it is recorded live.
CREATE TABLE IF NOT EXISTS lte_cell_history (
  id             SERIAL PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name VARCHAR(64) NOT NULL,
  at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind           VARCHAR(24) NOT NULL,
  detail         TEXT,
  cell_id        VARCHAR(32),
  enb_id         VARCHAR(32),
  bands          VARCHAR(64),
  rsrp           REAL,
  sinr           REAL
);
CREATE INDEX IF NOT EXISTS idx_lte_cell_history_device
  ON lte_cell_history(device_id, at DESC);

-- Bands actually observed serving a device, which is what makes it possible to
-- warn before a band lock. Scanning cannot answer "is this band available here?"
-- dependably: it interrupts service, and comes back empty at exactly the remote
-- sites that most need the warning. A band the modem has already used at this
-- location demonstrably works there, and locking to one never once seen is how a
-- device on a mast is lost.
CREATE TABLE IF NOT EXISTS lte_observed_bands (
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name VARCHAR(64) NOT NULL,
  band           INTEGER NOT NULL,
  first_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  observations   INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (device_id, interface_name, band)
);

-- Per-device polling telemetry (#114).
--
-- last_attempt_at and last_success_at are deliberately separate columns rather
-- than one "last polled" field. Their difference is the only thing that
-- distinguishes a device the poller never reached from one it reached and got no
-- answer from — a distinction the product could not previously make, which left
-- operators unable to tell a monitoring failure from a device failure.
CREATE TABLE IF NOT EXISTS device_poll_stats (
  device_id        INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind             VARCHAR(16) NOT NULL,
  last_attempt_at  TIMESTAMPTZ,
  last_success_at  TIMESTAMPTZ,
  last_duration_ms INTEGER,
  last_error       TEXT,
  attempts         BIGINT NOT NULL DEFAULT 0,
  failures         BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_poll_stats_attempt ON device_poll_stats(last_attempt_at DESC);

-- Cellular data-cap SMS (discussion #85).
--
-- Several EU carriers throttle "unlimited" plans past a daily allowance and lift
-- the throttle when the subscriber texts a short code. period_bytes is our own
-- reconstruction of usage, accumulated from poll to poll, because the interface
-- byte counters do not survive a reboot; last_rx/last_tx hold the previous
-- sample so a counter that goes backwards is read as a reboot rather than as
-- negative usage.
--
-- period_key is a local date string rather than a timestamp. Comparing keys is
-- how a reset is detected without converting local wall-clock back to UTC, which
-- is where daylight saving usually goes wrong.
CREATE TABLE IF NOT EXISTS lte_data_cap_rules (
  id               SERIAL PRIMARY KEY,
  device_id        INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name   VARCHAR(64) NOT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  phone_number     VARCHAR(32) NOT NULL,
  message          TEXT NOT NULL DEFAULT '',
  threshold_bytes  BIGINT NOT NULL,
  -- We fire below the configured allowance on purpose; our count undercounts.
  margin_pct       INTEGER NOT NULL DEFAULT 5,
  reset_hour       INTEGER NOT NULL DEFAULT 0,
  reset_minute     INTEGER NOT NULL DEFAULT 0,
  timezone         VARCHAR(64) NOT NULL DEFAULT 'UTC',
  cooldown_minutes INTEGER NOT NULL DEFAULT 60,
  period_key       VARCHAR(10),
  period_bytes     BIGINT NOT NULL DEFAULT 0,
  last_rx          BIGINT,
  last_tx          BIGINT,
  last_sent_at     TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(device_id, interface_name)
);

-- Every send, with the counter reading at the time, so a misfire is explainable
-- rather than mysterious.
CREATE TABLE IF NOT EXISTS lte_data_cap_sends (
  id             SERIAL PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface_name VARCHAR(64) NOT NULL,
  at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trigger        VARCHAR(16) NOT NULL,
  phone_number   VARCHAR(32),
  period_bytes   BIGINT,
  ok             BOOLEAN NOT NULL,
  error          TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_cap_sends ON lte_data_cap_sends(device_id, at DESC);
-- Clear the carrier's replies to the reset SMS from the modem's inbox
-- (discussion #85): messages from reply_sender, or from the reset number.
ALTER TABLE lte_data_cap_rules ADD COLUMN IF NOT EXISTS delete_replies BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lte_data_cap_rules ADD COLUMN IF NOT EXISTS reply_sender VARCHAR(32);

-- Per-device SSH keypairs (#110).
--
-- One key per device, never a fleet key: a shared key makes any single
-- compromise fleet-wide and makes rotating one device impossible without
-- touching all of them.
--
-- status is deliberately not a boolean. A key that has been generated, a key
-- that has been pushed to the device, and a key that has been *proved* to
-- authenticate on a fresh connection are three different states, and only the
-- last is safe to rely on. Collapsing them is how a device ends up unreachable
-- because something looked applied.
--
-- The password is retained alongside. Key auth falling back to a password is a
-- degraded state worth knowing about; key auth failing with no fallback is an
-- outage.
-- What each bridge says about the spanning tree (#131).
--
-- The root bridge used to be *inferred* from port roles, which never worked: the
-- code compared against 'root' while RouterOS reports 'root-port', so no device
-- ever matched and the topology simply crowned whichever device sorted first.
--
-- RouterOS answers the question directly, so we ask instead of deducing.
-- root_bridge is the device's own verdict; root_bridge_id names the actual root
-- as priority.MAC, which is how a root outside the managed fleet stays
-- identifiable rather than being misattributed to something we do manage.
CREATE TABLE IF NOT EXISTS device_bridges (
  device_id       INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  bridge_name     VARCHAR(64) NOT NULL,
  -- This bridge's own identifier, e.g. "0x8000.F4:1E:57:51:74:1E".
  bridge_id       VARCHAR(64),
  root_bridge     BOOLEAN,
  root_bridge_id  VARCHAR(64),
  root_port       VARCHAR(64),
  root_path_cost  INTEGER,
  protocol_mode   VARCHAR(16),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (device_id, bridge_name)
);
CREATE INDEX IF NOT EXISTS idx_device_bridges_rootid ON device_bridges(root_bridge_id);
-- The bridge at the far end of the root port, from spanning tree: the exact
-- upstream, managed or not (#260).
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS designated_bridge_id VARCHAR(64);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS designated_port_id VARCHAR(16);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS designated_cost INTEGER;

-- Bulk command execution (#118).
--
-- Waves are not a nicety. Running one command across sixty devices in parallel
-- means a mistake reaches all sixty before the first failure is visible, and the
-- whole reason to do this here rather than in a shell loop is that this one can
-- stop. wave_size and halt_on_failure are what make that possible.
CREATE TABLE IF NOT EXISTS command_runs (
  id               SERIAL PRIMARY KEY,
  name             VARCHAR(120) NOT NULL,
  command          TEXT NOT NULL,
  wave_size        INTEGER NOT NULL DEFAULT 1,
  halt_on_failure  BOOLEAN NOT NULL DEFAULT TRUE,
  -- Change Guard restores a device that stops answering after the command.
  -- Defaults on; an operator may turn it off deliberately, per run.
  use_change_guard BOOLEAN NOT NULL DEFAULT TRUE,
  -- pending | running | completed | failed | halted | cancelled
  status           VARCHAR(16) NOT NULL DEFAULT 'pending',
  created_by       VARCHAR(50),
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  started_at       TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ
);

-- Output is kept per device because "it failed" without the device's own words
-- is not actionable, and because some commands exist purely for their output.
CREATE TABLE IF NOT EXISTS command_run_devices (
  id           SERIAL PRIMARY KEY,
  run_id       INTEGER NOT NULL REFERENCES command_runs(id) ON DELETE CASCADE,
  device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  wave         INTEGER NOT NULL DEFAULT 1,
  -- pending | running | success | failed | skipped | reverted
  status       VARCHAR(16) NOT NULL DEFAULT 'pending',
  output       TEXT,
  error        TEXT,
  guarded      BOOLEAN NOT NULL DEFAULT FALSE,
  auto_reverted BOOLEAN NOT NULL DEFAULT FALSE,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_command_run_devices ON command_run_devices(run_id, wave);

-- Scheduled bulk commands (#359). Targets are worked out at each run: devices
-- named, plus every device with one of the tags or in one of the sites.
CREATE TABLE IF NOT EXISTS command_schedules (
  id                 SERIAL PRIMARY KEY,
  name               VARCHAR(120) NOT NULL,
  command            TEXT NOT NULL,
  device_ids         INTEGER[] NOT NULL DEFAULT '{}',
  tag_ids            INTEGER[] NOT NULL DEFAULT '{}',
  site_ids           INTEGER[] NOT NULL DEFAULT '{}',
  wave_size          INTEGER NOT NULL DEFAULT 1,
  halt_on_failure    BOOLEAN NOT NULL DEFAULT TRUE,
  use_change_guard   BOOLEAN NOT NULL DEFAULT TRUE,
  maintenance_only   BOOLEAN NOT NULL DEFAULT FALSE,
  alert_on_failure   BOOLEAN NOT NULL DEFAULT TRUE,
  -- once | simple | cron; simple keeps the choices (for editing) and its cron.
  kind               VARCHAR(8) NOT NULL,
  run_at             TIMESTAMPTZ,
  cron               VARCHAR(100),
  simple             JSONB,
  enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  next_run_at        TIMESTAMPTZ,
  last_run_id        INTEGER REFERENCES command_runs(id) ON DELETE SET NULL,
  last_status        VARCHAR(16),
  created_by         VARCHAR(50),
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_command_schedules_due ON command_schedules(next_run_at) WHERE enabled;
-- A run a schedule made, and why one didn't happen (status 'missed').
ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS schedule_id INTEGER REFERENCES command_schedules(id) ON DELETE SET NULL;
ALTER TABLE command_runs ADD COLUMN IF NOT EXISTS note TEXT;

-- Timed changes (#580): a port change the switch puts back by itself at
-- revert_at, from a one-time scheduler entry MikroMan adds. The row
-- tracks it: scheduled, then done, failed or missed once checked; cancelled
-- or removed (gone from the switch early) otherwise.
CREATE TABLE IF NOT EXISTS timed_changes (
  id                 SERIAL PRIMARY KEY,
  device_id          INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind               VARCHAR(20) NOT NULL DEFAULT 'port.vlan',
  port               VARCHAR(128) NOT NULL,
  summary            TEXT NOT NULL,
  revert_at          TIMESTAMPTZ NOT NULL,
  scheduler_name     VARCHAR(64),
  plan_json          JSONB NOT NULL,
  bridge             VARCHAR(128),
  status             VARCHAR(16) NOT NULL DEFAULT 'scheduled',
  message            TEXT,
  created_by         VARCHAR(50),
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_at         TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_timed_changes_open ON timed_changes(revert_at) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS idx_timed_changes_device ON timed_changes(device_id);

-- Zone-based firewall (#369 phase 2): the matrix, which RouterOS has no
-- notion of, and the rules it compiled to at the last apply (for drift).
CREATE TABLE IF NOT EXISTS firewall_zone_configs (
  device_id    INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  config       JSONB NOT NULL,
  desired      JSONB NOT NULL,
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  applied_at   TIMESTAMPTZ,
  applied_by   VARCHAR(50),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Interface -> zone, as last read from the device (#415): Firewall Logs shows
-- zones instead of interfaces. Refreshed on apply, on opening the Zones tab
-- and by the hourly config-health read.
ALTER TABLE firewall_zone_configs ADD COLUMN IF NOT EXISTS interface_zones JSONB;
-- The IPv6 filter table the last apply wrote, when the zones cover IPv6 too (#565).
ALTER TABLE firewall_zone_configs ADD COLUMN IF NOT EXISTS desired_v6 JSONB;

-- The zone setup of a device that was removed (#713), by its serial number, so
-- the device can have it back when it's added again: its rules are still on it,
-- and nothing on a device says which zones made them. Kept for a year.
CREATE TABLE IF NOT EXISTS firewall_zone_kept (
  serial_number   VARCHAR(64) PRIMARY KEY,
  device_name     VARCHAR(255),
  config          JSONB NOT NULL,
  desired         JSONB NOT NULL,
  desired_v6      JSONB,
  interface_zones JSONB,
  applied_at      TIMESTAMPTZ,
  applied_by      VARCHAR(50),
  removed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The site the device was in: its zones are offered back only there, or to
-- someone who sees every site. No reference, so a removed site leaves the row.
ALTER TABLE firewall_zone_kept ADD COLUMN IF NOT EXISTS site_id INTEGER;

CREATE TABLE IF NOT EXISTS device_ssh_keys (
  device_id        INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  key_type         VARCHAR(24) NOT NULL DEFAULT 'ed25519',
  public_key       TEXT NOT NULL,
  private_key_encrypted TEXT NOT NULL,
  fingerprint      VARCHAR(80),
  ssh_username     VARCHAR(50),
  -- pending | deployed | verified | failed
  status           VARCHAR(16) NOT NULL DEFAULT 'pending',
  last_error       TEXT,
  last_verified_at TIMESTAMPTZ,
  deployed_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

-- Multi-site (issue #130). A site is a named collection of devices whose data
-- is viewed separately. Because ~25 tables hang off devices(id), a single
-- site_id on devices scopes clients, events, topology, backups and the rest
-- transitively -- no other table needs a site column.
CREATE TABLE IF NOT EXISTS sites (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(120) NOT NULL UNIQUE,
  address       TEXT,
  location_lat  NUMERIC(10,7),
  location_lng  NUMERIC(10,7),
  notes         TEXT,
  is_default    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Deliberately NOT "ON DELETE CASCADE": removing a site must never remove the
-- devices in it. The delete endpoint refuses while devices remain.
-- Certificates held on each device (#143).
--
-- An expired certificate does not announce itself: the tunnel simply stops
-- working. The cert_expiry alert has existed, fully wired, since before there
-- was anything to read -- this is the data it was always waiting for.
CREATE TABLE IF NOT EXISTS device_certificates (
  device_id        INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name             VARCHAR(128) NOT NULL,
  common_name      VARCHAR(255),
  serial_number    VARCHAR(64),
  fingerprint      VARCHAR(160),
  key_type         VARCHAR(16),
  key_size         INTEGER,
  invalid_before   TIMESTAMPTZ,
  invalid_after    TIMESTAMPTZ,
  is_authority     BOOLEAN NOT NULL DEFAULT FALSE,
  has_private_key  BOOLEAN NOT NULL DEFAULT FALSE,
  trusted          BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at       TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (device_id, name)
);
CREATE INDEX IF NOT EXISTS idx_device_certs_expiry ON device_certificates(invalid_after);
-- Revocation is not derivable from dates: a revoked certificate keeps a valid
-- invalid-after and would otherwise read as healthy (#143).
ALTER TABLE device_certificates ADD COLUMN IF NOT EXISTS revoked BOOLEAN NOT NULL DEFAULT FALSE;
-- RouterOS keeps the factory port name alongside the current one, and it is the
-- only field that survives a rename. Port classification was keyed on the
-- display name, so renaming ether5 to "starlink1" moved it into the SFP group
-- (#146). Nullable: existing rows have no factory name until the next slow
-- poll, and classification falls back to the display name, which is exactly
-- the old behaviour.
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS default_name VARCHAR(64);
-- Negotiated link rate and SFP module facts, from /interface/ethernet/monitor.
-- The speed column above it was read from /interface/print, which has no such
-- field on any RouterOS version tested -- so it had been null for every
-- interface on every device since it was added (#146).
--
-- sfp_present is deliberately tri-state: NULL means the port is not an SFP cage
-- at all (RouterOS omits the field entirely on copper), false means an empty
-- cage, true means a module is seated. That distinction is what tells copper
-- from fibre, which nothing we collected previously could do.
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS link_rate VARCHAR(24);
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS sfp_present BOOLEAN;
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS sfp_type VARCHAR(48);
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS sfp_connector VARCHAR(48);
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS sfp_vendor VARCHAR(64);
-- A port's usual speed for the link speed drop alert (D85): the fastest it has
-- linked at, and when it last did (a slower speed held for 30 days replaces it).
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS usual_rate_mbps INTEGER;
ALTER TABLE interfaces ADD COLUMN IF NOT EXISTS usual_rate_at TIMESTAMPTZ;
-- RouterOS update channel (#162). update_channel is an override set in the
-- manager (NULL = follow the fleet setting); reported_update_channel is what the
-- device last said it was on, read during each update check.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS update_channel VARCHAR(16);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS reported_update_channel VARCHAR(16);
-- Hardware health (#168): 'ok' | 'degraded' | 'unknown', from /system/health on
-- the slow poll. health_ignored lists readings this device should not be judged
-- on (a dual-PSU switch deliberately fed from one supply).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS health_status VARCHAR(12);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS health_issues JSONB;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS health_checked_at TIMESTAMPTZ;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS health_ignored TEXT[] NOT NULL DEFAULT '{}';
-- Devices expected to drop out, e.g. solar powered (#168). They alert only when
-- offline longer than intermittent_alert_after_min (0 = never).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS intermittent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS intermittent_alert_after_min INTEGER NOT NULL DEFAULT 1440;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS intermittent_alerted_at TIMESTAMPTZ;
-- Saved command templates for Bulk Commands (#163). Post-upgrade commands will
-- use the same library when that work is done.
CREATE TABLE IF NOT EXISTS command_templates (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  description TEXT,
  command     TEXT NOT NULL,
  created_by  VARCHAR(100),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Config Templates are merged into command templates (#163). Rows are converted
-- once at startup (services/convertConfigTemplates.ts) and marked here; the old
-- table is kept rather than dropped so nothing is lost.
ALTER TABLE config_templates ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ;
-- Backups that hold passwords and keys (#172): opted in on v7 (show-sensitive),
-- or any v6 export. Their files are encrypted with ENCRYPTION_KEY and only
-- admins can view or download them.
ALTER TABLE backups ADD COLUMN IF NOT EXISTS contains_secrets BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS encrypted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE device_certificates ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

ALTER TABLE devices ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(id);

-- Credential presets can belong to one site (#228); NULL keeps one fleet-wide.
-- A site's presets go with the site: they must never turn into fleet-wide ones.
ALTER TABLE credential_presets ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE;
-- Names are unique within a site (or fleet-wide), not across every site.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credential_presets_name_key') THEN
    ALTER TABLE credential_presets DROP CONSTRAINT credential_presets_name_key;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_credential_presets_site_name ON credential_presets (COALESCE(site_id, 0), name);
CREATE INDEX IF NOT EXISTS idx_devices_site ON devices(site_id);
-- An SSH key someone brings (#562): pasted on the device, or copied from a
-- credential preset with the rest of its login, so many devices share one key.
-- Encrypted like the passwords; the fingerprint is for showing which key.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ssh_private_key_encrypted TEXT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ssh_key_passphrase_encrypted TEXT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ssh_key_fingerprint VARCHAR(80);
ALTER TABLE credential_presets ADD COLUMN IF NOT EXISTS ssh_private_key_encrypted TEXT;
ALTER TABLE credential_presets ADD COLUMN IF NOT EXISTS ssh_key_passphrase_encrypted TEXT;
ALTER TABLE credential_presets ADD COLUMN IF NOT EXISTS ssh_key_fingerprint VARCHAR(80);
-- Quick maintenance from the top bar (D589): one site (every device in it, also
-- ones added while it's on), who turned it on, and that it's the quick kind.
ALTER TABLE maintenance_windows ADD COLUMN IF NOT EXISTS site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE maintenance_windows ADD COLUMN IF NOT EXISTS quick BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE maintenance_windows ADD COLUMN IF NOT EXISTS created_by VARCHAR(150);

-- Config History snapshots that may hold secrets. RouterOS v6 exported them by
-- default, so snapshots taken from v6 (or a device whose version was unknown)
-- before hide-sensitive was used can contain passwords; only admins may read
-- those. The column is nullable with no default so this classification runs
-- once, on rows that existed before it; new rows always set it.
ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS contains_secrets BOOLEAN;
UPDATE device_configs dc
   SET contains_secrets = (COALESCE(d.ros_version, '') !~ '^7[.]')
  FROM devices d
 WHERE d.id = dc.device_id AND dc.contains_secrets IS NULL;
UPDATE device_configs SET contains_secrets = TRUE WHERE contains_secrets IS NULL;

-- Forced password change (P1-3): the seeded admin/admin must be changed at
-- first login before anything else works.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
-- Topology viewer (D85): sees the topology map and nothing else, read-only.
ALTER TABLE users ADD COLUMN IF NOT EXISTS topology_only BOOLEAN NOT NULL DEFAULT FALSE;

-- NULL inherits the fleet default; an explicit value belongs to this account across browsers.
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_format VARCHAR(10);

-- RouterOS vulnerabilities (#175): from NIST's NVD, refreshed daily, with the
-- ones CISA lists as actively exploited marked. Replaced as a whole on refresh.
CREATE TABLE IF NOT EXISTS ros_cves (
  cve_id            VARCHAR(32) PRIMARY KEY,
  published         TIMESTAMPTZ,
  last_modified     TIMESTAMPTZ,
  summary           TEXT NOT NULL DEFAULT '',
  score             NUMERIC(3,1),
  severity          VARCHAR(16),
  cvss_version      VARCHAR(8),
  ranges            JSONB NOT NULL DEFAULT '[]',
  unranged          BOOLEAN NOT NULL DEFAULT FALSE,
  hardware_specific BOOLEAN NOT NULL DEFAULT FALSE,
  known_exploited   BOOLEAN NOT NULL DEFAULT FALSE
);

-- A scheduled rollout starts only inside its window (P2-9); one that misses it
-- is marked 'missed' rather than started late. NULL means the default window.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS scheduled_until TIMESTAMPTZ;

-- API tokens are recorded as "token:<name>" with names up to 100 characters;
-- at 50 the insert failed and the write went unrecorded.
ALTER TABLE audit_log ALTER COLUMN username TYPE VARCHAR(150);

-- Proxy access logs written by RouterOS containers (3proxy JSON lines), parsed out
-- of the device log so the dashboard can rank clients, users and destinations.
CREATE TABLE IF NOT EXISTS proxy_connections (
  id             BIGSERIAL PRIMARY KEY,
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  log_id         VARCHAR(20) NOT NULL,
  event_time     TIMESTAMPTZ NOT NULL,
  source         VARCHAR(64) NOT NULL,
  proxy_type     VARCHAR(16) NOT NULL,
  proxy_port     INTEGER,
  client_ip      VARCHAR(45) NOT NULL,
  client_port    INTEGER,
  server_ip      VARCHAR(45),
  server_port    INTEGER,
  auth_user      VARCHAR(255),
  hostname       VARCHAR(255),
  method         VARCHAR(16),
  bytes_sent     BIGINT NOT NULL DEFAULT 0,
  bytes_received BIGINT NOT NULL DEFAULT 0,
  error_code     VARCHAR(8),
  status         VARCHAR(8) NOT NULL DEFAULT 'ok'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_proxy_conn_device_log ON proxy_connections(device_id, log_id);
CREATE INDEX IF NOT EXISTS idx_proxy_conn_time ON proxy_connections(event_time DESC);
CREATE INDEX IF NOT EXISTS idx_proxy_conn_client ON proxy_connections(client_ip, event_time DESC);
-- Covering partial indexes tried for the dashboard rankings were never chosen on real
-- (time-ordered) data: the planner kept the plain event_time index, which the retention
-- purge needs anyway. Drop them where an earlier build created them.
DROP INDEX IF EXISTS idx_proxy_conn_ok_cov;
DROP INDEX IF EXISTS idx_proxy_conn_denied_cov;
-- One row per proxy instance per device, kept up to date as logs arrive, so the
-- instance selector does not have to aggregate the whole of proxy_connections.
-- proxy_port is 0 where a log line carried none (a key column cannot be NULL).
CREATE TABLE IF NOT EXISTS proxy_sources (
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  source     VARCHAR(64) NOT NULL,
  proxy_type VARCHAR(16) NOT NULL,
  proxy_port INTEGER NOT NULL DEFAULT 0,
  last_seen  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (device_id, source, proxy_type, proxy_port)
);
-- Hourly rollup behind the proxy usage rankings: one row per (hour, device, source,
-- port, key, peer) for each tab (kind 1 clients, 2 users, 3 destinations, 4 denied).
-- proxy_port is 0 and peer is '' where a log line carried none (key columns cannot be NULL).
CREATE TABLE IF NOT EXISTS proxy_usage_hourly (
  kind       SMALLINT NOT NULL,
  bucket     TIMESTAMPTZ NOT NULL,
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  source     VARCHAR(64) NOT NULL,
  proxy_port INTEGER NOT NULL DEFAULT 0,
  key        VARCHAR(255) NOT NULL,
  peer       VARCHAR(255) NOT NULL DEFAULT '',
  requests   BIGINT NOT NULL,
  bytes_in   BIGINT NOT NULL DEFAULT 0,
  bytes_out  BIGINT NOT NULL DEFAULT 0,
  last_seen  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (kind, bucket, device_id, source, proxy_port, key, peer)
);
CREATE INDEX IF NOT EXISTS idx_proxy_usage_hourly_bucket ON proxy_usage_hourly(bucket);
-- Fold per-worker suffixes (3proxy-b-32 -> 3proxy) on rows stored before they were stripped.
UPDATE proxy_connections SET source = COALESCE(NULLIF(regexp_replace(source, '(-[a-zA-Z])?-[0-9]+$', ''), ''), 'proxy')
  WHERE source ~ '-[0-9]+$';

-- Session revocation (outside review P2-1): every session carries the account's
-- session_version, which goes up when the role or password changes, ending
-- every session issued before.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- Device identity pinning (outside review P1-4): the API-SSL certificate and SSH
-- host key a device presented the first time, so a different one is caught
-- before credentials are sent to it. seen_fingerprint holds a changed one until
-- an admin trusts it.
CREATE TABLE IF NOT EXISTS device_identity_pins (
  device_id        INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind             VARCHAR(16) NOT NULL,          -- 'api-tls' | 'ssh-host'
  fingerprint      VARCHAR(128) NOT NULL,
  pinned_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  seen_fingerprint VARCHAR(128),
  mismatch_at      TIMESTAMPTZ,
  PRIMARY KEY (device_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_devices_ip_address ON devices(ip_address);

-- Per-site roles (outside review P1-7). A user with no rows here has fleet-wide
-- access under users.role, which is every user until an admin assigns sites.
-- A user with rows sees and acts only in those sites, with the role given for each.
CREATE TABLE IF NOT EXISTS user_site_roles (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  role       VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, site_id)
);
CREATE INDEX IF NOT EXISTS idx_user_site_roles_site ON user_site_roles(site_id);

-- TOTP setup in progress (outside review S1): the new secret waits here until a
-- code from it is confirmed, so the active one keeps working meanwhile.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_secret VARCHAR(64);

-- One record per serial number (outside review C3). Skipped, with a notice,
-- if duplicates already exist, so startup never fails on old data; the
-- duplicate-serial check on add still applies either way.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM devices WHERE serial_number IS NOT NULL AND serial_number <> ''
     GROUP BY serial_number HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_serial_unique ON devices(serial_number)
      WHERE serial_number IS NOT NULL AND serial_number <> '';
  ELSE
    RAISE NOTICE 'devices has duplicate serial numbers; idx_devices_serial_unique not created';
  END IF;
END $$;

-- Hot per-device paths (outside review J11): topology_links lost its only
-- index on from_device_id with an old constraint, and per-device event reads
-- by id had none.
CREATE INDEX IF NOT EXISTS idx_topology_links_from_device ON topology_links(from_device_id);
CREATE INDEX IF NOT EXISTS idx_events_device_id_id ON events(device_id, id DESC);

-- Traffic per site (outside review J4, P2-23). A client's daily traffic is kept
-- per site, the site of the exporter that saw it, so the same MAC or a reused
-- address at two customers is never added together. 0 = no site could be
-- determined (an unidentified exporter at a multi-site install) and rows from
-- before this change.
ALTER TABLE client_traffic_daily ADD COLUMN IF NOT EXISTS site_id INTEGER NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'client_traffic_daily'::regclass AND contype = 'p'
       AND array_length(conkey, 1) = 2
  ) THEN
    ALTER TABLE client_traffic_daily DROP CONSTRAINT client_traffic_daily_pkey;
    ALTER TABLE client_traffic_daily ADD PRIMARY KEY (mac_address, day, site_id);
  END IF;
END $$;

-- Local firmware mirror (#193). What the fleet runs, so the mirror fetches only
-- the architecture and package combinations in use.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS architecture VARCHAR(32);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS installed_packages TEXT[];

-- A package server: a RouterOS device the manager keeps stocked with packages
-- that other devices pull through /system/package/local-update (7.17+). One
-- for the whole fleet (site_id NULL), and optionally one per site.
CREATE TABLE IF NOT EXISTS firmware_mirrors (
  id                  SERIAL PRIMARY KEY,
  device_id           INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  site_id             INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  folder              VARCHAR(64) NOT NULL DEFAULT 'mtm-packages',
  -- The address devices reach the package server on, when it isn't the one
  -- the manager uses (NAT, a VPN, another interface). NULL: the device's own.
  serve_address       VARCHAR(255),
  username            VARCHAR(32) NOT NULL DEFAULT 'mtm-mirror',
  password_encrypted  TEXT,
  keep_versions       INTEGER NOT NULL DEFAULT 3,
  auto_sync           BOOLEAN NOT NULL DEFAULT TRUE,
  channel             VARCHAR(16) NOT NULL DEFAULT 'stable',
  status              VARCHAR(16) NOT NULL DEFAULT 'new',
  last_error          TEXT,
  last_sync_at        TIMESTAMPTZ,
  free_bytes          BIGINT,
  total_bytes         BIGINT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_firmware_mirrors_site ON firmware_mirrors (COALESCE(site_id, 0));

-- The files on a package server, as uploaded and verified.
CREATE TABLE IF NOT EXISTS firmware_mirror_files (
  mirror_id    INTEGER NOT NULL REFERENCES firmware_mirrors(id) ON DELETE CASCADE,
  version      VARCHAR(20) NOT NULL,
  package      VARCHAR(40) NOT NULL,
  architecture VARCHAR(32) NOT NULL,
  filename     VARCHAR(100) NOT NULL,
  size_bytes   BIGINT NOT NULL,
  sha256       CHAR(64) NOT NULL,
  uploaded_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (mirror_id, filename)
);

-- Devices pointed at a package server, and how that went.
CREATE TABLE IF NOT EXISTS firmware_mirror_clients (
  device_id   INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  mirror_id   INTEGER NOT NULL REFERENCES firmware_mirrors(id) ON DELETE CASCADE,
  status      VARCHAR(16) NOT NULL DEFAULT 'pending',
  error       TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- WireGuard peers as last polled (#208): the last handshake, in seconds before
-- updated_at (NULL: never), for the stale-peer alert.
CREATE TABLE IF NOT EXISTS wireguard_peers (
  device_id          INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  peer_id            VARCHAR(16) NOT NULL,
  interface          VARCHAR(64),
  name               VARCHAR(128),
  public_key         VARCHAR(64),
  endpoint           VARCHAR(128),
  allowed_address    TEXT,
  last_handshake_sec INTEGER,
  disabled           BOOLEAN NOT NULL DEFAULT FALSE,
  interface_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, peer_id)
);

-- Where a rollout's devices get their packages: 'mirror' or 'mikrotik'.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS package_source VARCHAR(10) NOT NULL DEFAULT 'mikrotik';

-- Interface errors and link flaps (#249): one row per poll interval in which a
-- port's error counters or link-downs grew. Quiet intervals aren't stored.
CREATE TABLE IF NOT EXISTS interface_error_events (
  id           BIGSERIAL PRIMARY KEY,
  device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface    VARCHAR(64) NOT NULL,
  at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  interval_sec INTEGER NOT NULL,
  fcs          BIGINT NOT NULL DEFAULT 0,
  align        BIGINT NOT NULL DEFAULT 0,
  overflow     BIGINT NOT NULL DEFAULT 0,
  other        BIGINT NOT NULL DEFAULT 0,
  link_downs   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_interface_error_events_at ON interface_error_events (at);
CREATE INDEX IF NOT EXISTS idx_interface_error_events_device ON interface_error_events (device_id, at);

-- Optic light levels from each slow poll, for modules that report diagnostics
-- (copper DAC cables don't). rx_lanes holds per-lane receive power when a
-- module reports more than one. Kept two weeks.
CREATE TABLE IF NOT EXISTS optic_readings (
  id         BIGSERIAL PRIMARY KEY,
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface  VARCHAR(64) NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rx_dbm     REAL,
  tx_dbm     REAL,
  temp_c     REAL,
  bias_ma    REAL,
  voltage    REAL,
  rx_lanes   TEXT
);
CREATE INDEX IF NOT EXISTS idx_optic_readings_port ON optic_readings (device_id, interface, at);
CREATE INDEX IF NOT EXISTS idx_optic_readings_at ON optic_readings (at);

-- Legacy CAPsMAN (#250). capsman_flavor says which CAPsMAN a controller runs:
-- 'wifi' (/interface/wifi/capsman) or 'legacy' (/caps-man). wifi_role_probe is
-- the version of the role check a device was last classified with; devices
-- checked by an older version are probed once more, so a legacy controller
-- recorded as 'none' before #250 is found.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS capsman_flavor VARCHAR(8);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS wifi_role_probe SMALLINT NOT NULL DEFAULT 0;
-- When the role was last checked: a device with none is checked again about
-- once a day, so CAPsMAN switched on after it was added is found (#365).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS wifi_role_checked_at TIMESTAMPTZ;

-- The disk a mirror keeps its packages on (Discussion #85): a mount point such
-- as sd1 or usb1. NULL: internal storage.
ALTER TABLE firmware_mirrors ADD COLUMN IF NOT EXISTS disk VARCHAR(64);

-- A Wi-Fi client's link rates (#252), bits per second, from the access point's
-- side: tx is what it sends the client, rx what it receives. NULL for wired.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS tx_rate_bps BIGINT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS rx_rate_bps BIGINT;

-- When this device last had the client registered on its Wi-Fi (#712).
-- client_type turns to wired when only a bridge or ARP entry is left, so a
-- client that has gone offline needs this to show where it was.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS wifi_seen_at TIMESTAMPTZ;
UPDATE clients SET wifi_seen_at = last_seen WHERE wifi_seen_at IS NULL AND client_type = 'wireless';

-- Does the device run User Manager, RouterOS's RADIUS server (#251)? NULL:
-- not checked yet. Rechecked daily; what it holds is read live, not stored.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS user_manager BOOLEAN;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS user_manager_checked_at TIMESTAMPTZ;

-- The router's own name (/system/identity), read every poll whether or not the
-- manager's name is locked (#253), so a mismatch can be shown and fixed.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ros_identity VARCHAR(255);

-- Added over SSH only (#174): the RouterOS API isn't enabled on the device yet.
-- It is reached over SSH, the API is retried, and once it answers the flag is
-- cleared and the device is polled normally. api_check_error says why the last
-- check failed.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ssh_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS api_checked_at TIMESTAMPTZ;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS api_check_error TEXT;

-- api-ssl on a port other than 8729 (#257): behind NAT, or where 8729 is
-- blocked. NULL keeps the old rule, TLS exactly when the port is 8729.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS api_tls BOOLEAN;

-- RouterOS release notes, read for the CVEs they name (discussion #85). NVD can
-- take weeks to give a new CVE its affected versions; MikroTik's notes say which
-- release fixed it at once. A release's notes never change, so found ones are
-- read once; a missing one (not released yet) is tried again the next day.
CREATE TABLE IF NOT EXISTS ros_release_notes (
  version     VARCHAR(20) PRIMARY KEY,
  found       BOOLEAN NOT NULL,
  cves        JSONB NOT NULL DEFAULT '[]',
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The day MikroTik released a version, from the first line of its changelog
-- (#755). NULL: looked for, but not there.
CREATE TABLE IF NOT EXISTS ros_release_dates (
  version     VARCHAR(20) PRIMARY KEY,
  released    DATE,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A device's last change of RouterOS version, as a poll saw it, and who asked
-- for it when MikroMan did it (#755). requested_*: an install started from the
-- device's page, not seen to land yet. Rollouts keep their own history.
CREATE TABLE IF NOT EXISTS device_ros_changes (
  device_id          INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  change             VARCHAR(10),
  from_version       VARCHAR(30),
  to_version         VARCHAR(30),
  changed_at         TIMESTAMPTZ,
  source             VARCHAR(10),
  changed_by         VARCHAR(150),
  requested_version  VARCHAR(30),
  requested_by       VARCHAR(150),
  requested_at       TIMESTAMPTZ
);

-- Your own topology nodes (#147): an ISP modem, a server, a NAS, an unmanaged
-- switch... anything the manager doesn't manage but belongs on the map. Linked
-- to a managed device or to another node; deleting either removes the link.
CREATE TABLE IF NOT EXISTS topology_nodes (
  id          SERIAL PRIMARY KEY,
  site_id     INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  name        VARCHAR(100) NOT NULL,
  kind        VARCHAR(20) NOT NULL DEFAULT 'other',
  address     VARCHAR(255),
  notes       TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
-- Links drawn by hand (#147). Each end is a managed device, one of your nodes,
-- or a neighbour discovery saw but the manager doesn't manage (by the id the map
-- gives it, with its name kept in case discovery stops seeing it). Deleting a
-- device or node removes its links.
CREATE TABLE IF NOT EXISTS topology_hand_links (
  id              SERIAL PRIMARY KEY,
  site_id         INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  a_device_id     INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  a_node_id       INTEGER REFERENCES topology_nodes(id) ON DELETE CASCADE,
  a_external      VARCHAR(160),
  a_external_name VARCHAR(255),
  b_device_id     INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  b_node_id       INTEGER REFERENCES topology_nodes(id) ON DELETE CASCADE,
  b_external      VARCHAR(160),
  b_external_name VARCHAR(255),
  label           VARCHAR(100),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  CHECK (num_nonnulls(a_device_id, a_node_id, a_external) = 1),
  CHECK (num_nonnulls(b_device_id, b_node_id, b_external) = 1)
);
-- One link per pair of ends, whichever way round it was drawn.
CREATE UNIQUE INDEX IF NOT EXISTS uq_topology_hand_links_pair ON topology_hand_links (
  LEAST(COALESCE('d' || a_device_id::text, 'n' || a_node_id::text, 'e' || a_external),
        COALESCE('d' || b_device_id::text, 'n' || b_node_id::text, 'e' || b_external)),
  GREATEST(COALESCE('d' || a_device_id::text, 'n' || a_node_id::text, 'e' || a_external),
           COALESCE('d' || b_device_id::text, 'n' || b_node_id::text, 'e' || b_external))
);
-- Carry over links drawn before, then retire the old tables.
DO $$ BEGIN
  IF to_regclass('public.manual_topology_links') IS NOT NULL THEN
    INSERT INTO topology_hand_links (site_id, a_device_id, b_device_id, label, created_at)
      SELECT d.site_id, ml.from_device_id, ml.to_device_id, ml.label, ml.created_at
        FROM manual_topology_links ml JOIN devices d ON d.id = ml.from_device_id
      ON CONFLICT DO NOTHING;
    DROP TABLE manual_topology_links;
  END IF;
  IF to_regclass('public.topology_node_links') IS NOT NULL THEN
    INSERT INTO topology_hand_links (site_id, a_node_id, b_device_id, b_node_id, label, created_at)
      SELECT n.site_id, nl.node_id, nl.device_id, nl.other_node_id, nl.label, nl.created_at
        FROM topology_node_links nl JOIN topology_nodes n ON n.id = nl.node_id
      ON CONFLICT DO NOTHING;
    DROP TABLE topology_node_links;
  END IF;
END $$;

-- Where each node sits on the topology map, and which side of a node each link
-- attaches to, when someone has arranged it (#147). Shared by everyone: the map
-- is the network's drawing, not a personal view. Keyed by the ids the map uses
-- ("12", "node-3", "ext-…", "cable:…"); a missing entry is placed automatically.
CREATE TABLE IF NOT EXISTS topology_positions (
  node_key    VARCHAR(200) PRIMARY KEY,
  x           DOUBLE PRECISION NOT NULL,
  y           DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS topology_edge_anchors (
  edge_key       VARCHAR(400) PRIMARY KEY,
  source_handle  VARCHAR(8),
  target_handle  VARCHAR(8),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);

-- Secret values for commands (#259): {{secret:name}} is filled in on the
-- server when a command runs, so a password in a command never shows.
CREATE TABLE IF NOT EXISTS command_secrets (
  id               SERIAL PRIMARY KEY,
  name             VARCHAR(64) NOT NULL UNIQUE,
  value_encrypted  TEXT NOT NULL,
  created_by       VARCHAR(100),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Settings a site or a device overrides (#261): poll intervals, MAC scan,
-- config snapshots, secrets in backups. Global, then site, then device.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS poll_overrides JSONB;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS poll_overrides JSONB;
-- Outages before this don't count toward "had N outages this week" (#85).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS outages_reset_at TIMESTAMPTZ;
-- Platform backup of MikroMan itself: the schedule (one row), the
-- off-box destinations, and the backups made. Never part of a platform
-- backup's restore: each server keeps its own.
CREATE TABLE IF NOT EXISTS platform_backup_settings (
  id                   INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled              BOOLEAN NOT NULL DEFAULT FALSE,
  frequency            VARCHAR(10) NOT NULL DEFAULT 'daily',
  time_of_day          VARCHAR(5) NOT NULL DEFAULT '02:30',
  weekday              INTEGER NOT NULL DEFAULT 0,
  monthday             INTEGER NOT NULL DEFAULT 1,
  contents             VARCHAR(20) NOT NULL DEFAULT 'config',
  keep                 INTEGER NOT NULL DEFAULT 14,
  passphrase_encrypted TEXT,
  destination_ids      INTEGER[] NOT NULL DEFAULT '{}',
  last_run_at          TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS platform_backup_destinations (
  id               SERIAL PRIMARY KEY,
  type             VARCHAR(10) NOT NULL,
  name             VARCHAR(100) NOT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  keep             INTEGER NOT NULL DEFAULT 14,
  config           JSONB NOT NULL DEFAULT '{}',
  secret_encrypted TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS platform_backups (
  id           SERIAL PRIMARY KEY,
  file_name    VARCHAR(200) NOT NULL UNIQUE,
  contents     VARCHAR(20) NOT NULL,
  trigger      VARCHAR(20) NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'running',
  size_bytes   BIGINT,
  app_version  VARCHAR(40),
  error        TEXT,
  destinations JSONB NOT NULL DEFAULT '[]',
  created_by   INTEGER,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_platform_backups_created ON platform_backups (created_at DESC);
-- The version that last ran on this database, so an update to a new minor
-- version is known as one and backed up first, and what an admin is told
-- about that backup until they dismiss it (services/platformBackup/upgrade).
ALTER TABLE platform_backup_settings ADD COLUMN IF NOT EXISTS installed_version VARCHAR(40);
ALTER TABLE platform_backup_settings ADD COLUMN IF NOT EXISTS upgrade_notice JSONB;

-- Where a poll's time went (#301): opening or reusing the API session, and the work.
ALTER TABLE device_poll_stats ADD COLUMN IF NOT EXISTS last_connect_ms INTEGER;
ALTER TABLE device_poll_stats ADD COLUMN IF NOT EXISTS last_collect_ms INTEGER;
ALTER TABLE device_poll_stats ADD COLUMN IF NOT EXISTS last_session_reused BOOLEAN;
-- Of the collecting, the time spent waiting on the device's answers; the rest is the database and processing.
ALTER TABLE device_poll_stats ADD COLUMN IF NOT EXISTS last_device_ms INTEGER;

-- When each device last booted, worked out from its uptime on every fast
-- poll, and the reboots that implies (#326): a reboot quicker than the poll
-- interval never shows as an outage, so availability alone missed it.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS boot_at TIMESTAMPTZ;
-- The newest log line seen on the device, kept on the device rather than read
-- back from events, so clearing events (or firewall logs) doesn't make the
-- next poll re-import the router's whole log buffer (#361).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS log_watermark_id BIGINT;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS log_watermark_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS device_reboots (
  id          BIGSERIAL PRIMARY KEY,
  device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  boot_at     TIMESTAMPTZ NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_device_reboots_device ON device_reboots(device_id, boot_at DESC);

-- Groups of sites (#306): a customer with several sites. A site belongs to at
-- most one group; devices belong through their site. Access can be given per
-- group, which reaches every site in it, including sites added later.
CREATE TABLE IF NOT EXISTS site_groups (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(120) NOT NULL UNIQUE,
  notes      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES site_groups(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sites_group ON sites(group_id);
-- An account with rows here or in user_site_roles is limited to those sites.
CREATE TABLE IF NOT EXISTS user_group_roles (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id   INTEGER NOT NULL REFERENCES site_groups(id) ON DELETE CASCADE,
  role       VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, group_id)
);
CREATE INDEX IF NOT EXISTS idx_user_group_roles_group ON user_group_roles(group_id);

-- RoMON per site or group, with a fleet default (#311): keep it on, and the
-- secret devices use (encrypted; NULL leaves devices' secrets alone).
CREATE TABLE IF NOT EXISTS romon_settings (
  id               SERIAL PRIMARY KEY,
  site_id          INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  group_id         INTEGER REFERENCES site_groups(id) ON DELETE CASCADE,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  secret_encrypted TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (site_id IS NULL OR group_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_romon_site ON romon_settings(site_id) WHERE site_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_romon_group ON romon_settings(group_id) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_romon_fleet ON romon_settings((TRUE)) WHERE site_id IS NULL AND group_id IS NULL;


-- What fleet pages show per device that only the device can tell (#302):
-- the last answer and when it was read, refreshed a few at a time in the
-- background instead of contacting every device on every page load.
CREATE TABLE IF NOT EXISTS device_live_cache (
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind       VARCHAR(40) NOT NULL,
  data       JSONB,
  fetched_at TIMESTAMPTZ,
  error      TEXT,
  PRIMARY KEY (device_id, kind)
);

-- The manager's own certificate authority (#200): one row, made here or
-- imported, with the device-certificate defaults. The key is encrypted with
-- the manager's key. Devices carrying a certificate it issued are listed in
-- managed_device_certs; no row means the device isn't enrolled.
CREATE TABLE IF NOT EXISTS device_ca (
  id                INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cert_pem          TEXT NOT NULL,
  key_encrypted     TEXT NOT NULL,
  imported          BOOLEAN NOT NULL DEFAULT FALSE,
  default_days      INTEGER NOT NULL DEFAULT 365,
  renew_before_days INTEGER NOT NULL DEFAULT 30,
  auto_renew        BOOLEAN NOT NULL DEFAULT TRUE,
  default_www       BOOLEAN NOT NULL DEFAULT TRUE,
  created_by        VARCHAR(100),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS managed_device_certs (
  device_id         INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  cert_name         VARCHAR(64) NOT NULL,
  ca_cert_name      VARCHAR(64),
  serial            VARCHAR(64) NOT NULL,
  fingerprint       CHAR(64) NOT NULL,
  ca_fingerprint    CHAR(64) NOT NULL,
  sans              TEXT[] NOT NULL DEFAULT '{}',
  -- Names beyond the management address, kept for renewals.
  extra_names       TEXT[] NOT NULL DEFAULT '{}',
  days              INTEGER NOT NULL,
  apply_www         BOOLEAN NOT NULL DEFAULT TRUE,
  not_before        TIMESTAMPTZ NOT NULL,
  not_after         TIMESTAMPTZ NOT NULL,
  previous_api_cert VARCHAR(128),
  previous_www_cert VARCHAR(128),
  last_error        TEXT,
  last_attempt_at   TIMESTAMPTZ,
  issued_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  renewed_at        TIMESTAMPTZ
);

-- BGP peers and OSPF neighbours across the fleet, for the Routing page and
-- the routing-peer-down alert (#279). An OSPF neighbour that drops vanishes
-- from RouterOS, so its last row is kept and marked down.
CREATE TABLE IF NOT EXISTS routing_peers (
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  protocol       VARCHAR(8) NOT NULL,
  peer_key       VARCHAR(160) NOT NULL,
  name           VARCHAR(128),
  remote_address VARCHAR(64),
  remote_as      VARCHAR(16),
  remote_id      VARCHAR(64),
  instance       VARCHAR(64),
  detail         VARCHAR(160),
  state          VARCHAR(32) NOT NULL,
  up             BOOLEAN NOT NULL DEFAULT FALSE,
  disabled       BOOLEAN NOT NULL DEFAULT FALSE,
  uptime         VARCHAR(32),
  prefix_count   INTEGER,
  last_up_at     TIMESTAMPTZ,
  last_change_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, protocol, peer_key)
);

-- Editing the map by hand (#260): a name and type for a neighbour discovery
-- found (a PC it labelled a switch), the ports at each end of a hand-drawn
-- link, and a color for any link.
CREATE TABLE IF NOT EXISTS topology_neighbour_overrides (
  ext_id      VARCHAR(160) PRIMARY KEY,
  name        VARCHAR(255),
  kind        VARCHAR(32),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE topology_hand_links ADD COLUMN IF NOT EXISTS a_port VARCHAR(64);
ALTER TABLE topology_hand_links ADD COLUMN IF NOT EXISTS b_port VARCHAR(64);
ALTER TABLE topology_edge_anchors ADD COLUMN IF NOT EXISTS color VARCHAR(16);

-- Discovered links hidden by hand (discussion #85): discovery can be wrong (a
-- switch heard through forwarded LLDP), and someone who knows the cabling can
-- hide a link it reports. Keyed by the link's stable id, so a hidden link stays
-- hidden across polls; label is what the list of hidden links shows.
CREATE TABLE IF NOT EXISTS topology_hidden_links (
  edge_key   TEXT PRIMARY KEY,
  label      TEXT,
  hidden_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  hidden_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- NVD's entry for a CVE only the release notes name, looked up by id: it often
-- has a description and score well before it lists affected versions.
CREATE TABLE IF NOT EXISTS ros_cve_details (
  cve_id      VARCHAR(32) PRIMARY KEY,
  found       BOOLEAN NOT NULL,
  summary     TEXT,
  score       NUMERIC(3,1),
  severity    VARCHAR(16),
  published   TIMESTAMPTZ,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- How full each IPv4 address pool is (#156), from the slow poll. An exhausted
-- pool is the quiet DHCP failure: clients connect and get no address.
-- Post-upgrade commands (#163): a command template run on each device after
-- its upgrade is verified. The command is copied in when the rollout is made,
-- so editing the template later doesn't change a scheduled rollout.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS post_command TEXT;
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS post_template_name VARCHAR(100);
-- Who made a rollout, re-checked when a scheduled one comes due (GHSA-mcr6-fpx6-h5p9).
-- No foreign key: a removed account must read as removed, not as a rollout from
-- before this column, which has none and runs as it always did.
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER;
-- When Cancel was pressed, so the page still says so after it's reloaded (#586).
ALTER TABLE firmware_rollouts ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
ALTER TABLE firmware_rollout_devices ADD COLUMN IF NOT EXISTS post_status VARCHAR(12);
ALTER TABLE firmware_rollout_devices ADD COLUMN IF NOT EXISTS post_output TEXT;
ALTER TABLE firmware_rollout_devices ADD COLUMN IF NOT EXISTS post_error TEXT;
-- How far the image download has got (#503): what RouterOS reports as it goes,
-- "Downloaded 86% (11.6MiB)". Null until a download reports progress.
ALTER TABLE firmware_rollout_devices ADD COLUMN IF NOT EXISTS download_percent REAL;
ALTER TABLE firmware_rollout_devices ADD COLUMN IF NOT EXISTS download_mib REAL;

CREATE TABLE IF NOT EXISTS dhcp_pool_usage (
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name       VARCHAR(64) NOT NULL,
  ranges     TEXT,
  size       INTEGER,
  used       INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, name)
);

-- When the configuration was last read and found already backed up (#377).
-- A snapshot is only stored when the config changes, so an unchanged device's
-- newest backup gets old while it's still current.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS config_checked_at TIMESTAMPTZ;

-- Jump hosts: devices the manager can't reach directly, reached through an SSH
-- connection to a router that can. Credentials are encrypted like a device's;
-- the login comes from the row itself or from a credential preset. The host
-- key is pinned on the row, on first connect unless entered up front. A
-- device's route is its own jump_host_id (null = direct); a site's default
-- only pre-fills new devices. A jump host still in use can't be deleted, so
-- removing one never quietly turns its devices into direct connections, and
-- neither can a preset one logs in with. These references, and a site's
-- default (sites and jump hosts refer to each other), are checked at the end
-- of a configuration restore (DEFERRABLE), which replaces both sides.
CREATE TABLE IF NOT EXISTS jump_hosts (
  id                            SERIAL PRIMARY KEY,
  name                          VARCHAR(100) NOT NULL,
  site_id                       INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  host                          VARCHAR(253) NOT NULL,
  port                          INTEGER NOT NULL DEFAULT 22,
  username                      VARCHAR(50),
  password_encrypted            TEXT,
  private_key_encrypted         TEXT,
  passphrase_encrypted          TEXT,
  credential_preset_id          INTEGER REFERENCES credential_presets(id) DEFERRABLE,
  host_key_fingerprint          VARCHAR(128),
  seen_host_key_fingerprint     VARCHAR(128),
  host_key_mismatch_at          TIMESTAMPTZ,
  notes                         TEXT,
  created_at                    TIMESTAMPTZ DEFAULT NOW(),
  updated_at                    TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jump_hosts_site_name ON jump_hosts (COALESCE(site_id, 0), name);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS jump_host_id INTEGER REFERENCES jump_hosts(id) DEFERRABLE;
CREATE INDEX IF NOT EXISTS idx_devices_jump_host ON devices(jump_host_id) WHERE jump_host_id IS NOT NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS default_jump_host_id INTEGER REFERENCES jump_hosts(id) ON DELETE SET NULL DEFERRABLE;
-- What a neighbour says it is in LLDP (#367): a Cisco AP whose platform is only
-- "Cisco" says "Cisco AP Software, C9120AXI..." here.
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS neighbor_description TEXT;
-- AI connection tokens (scope 'review') can be limited to some sites; NULL is
-- the whole fleet. Other API tokens leave it NULL.
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS site_ids INTEGER[];
-- Tunnels and PPP across the fleet (#310), from the slow poll: IPsec peers,
-- PPPoE servers and clients, active PPP sessions, EoIP, GRE and IPIP.
CREATE TABLE IF NOT EXISTS device_tunnels (
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind           VARCHAR(16) NOT NULL,
  tunnel_key     VARCHAR(200) NOT NULL,
  name           VARCHAR(128) NOT NULL,
  local_address  VARCHAR(128),
  remote_address VARCHAR(128),
  detail         VARCHAR(200),
  status         VARCHAR(12) NOT NULL,
  state          VARCHAR(32) NOT NULL,
  uptime         VARCHAR(32),
  last_up_at     TIMESTAMPTZ,
  last_change_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, kind, tunnel_key)
);
CREATE INDEX IF NOT EXISTS idx_device_tunnels_status ON device_tunnels(status, kind);
-- The interface an OSPF neighbour is on, so the map can draw it as a link (#373).
ALTER TABLE routing_peers ADD COLUMN IF NOT EXISTS local_interface VARCHAR(64);
-- IS-IS (#564): the neighbour's MAC on the link (RouterOS's snpa), for topology links.
ALTER TABLE routing_peers ADD COLUMN IF NOT EXISTS remote_mac VARCHAR(17);
-- MLAG (#376): each bridge's MLAG settings and live state, from the slow poll.
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_peer_port VARCHAR(64);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_priority INTEGER;
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_heartbeat VARCHAR(16);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_init_delay VARCHAR(16);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_lacp_fallback BOOLEAN;
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_state VARCHAR(32);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_role VARCHAR(16);
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_state_changed_at TIMESTAMPTZ;
-- VLANs on an MLAG bond the peer link doesn't carry: the host-sync storm (#376).
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_missing_vlans INTEGER[];
-- MLAG bonds and the peer-link bond, with their LACP state (#376).
CREATE TABLE IF NOT EXISTS mlag_bonds (
  device_id      INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  bond           VARCHAR(64) NOT NULL,
  bridge         VARCHAR(64),
  mlag_id        INTEGER,
  is_peer_link   BOOLEAN NOT NULL DEFAULT FALSE,
  slaves         TEXT,
  running        BOOLEAN,
  active_ports   TEXT,
  inactive_ports TEXT,
  partner_sys_id VARCHAR(17),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, bond)
);

-- Netinstall (#310): packages still on a device but disabled. installed_packages
-- keeps listing them (the firmware mirror still needs their files), so this
-- says which ones aren't running.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS disabled_packages TEXT[];

-- MLAG (#376): when a bond was last up, so one never cabled reads "unused".
ALTER TABLE mlag_bonds ADD COLUMN IF NOT EXISTS last_running_at TIMESTAMPTZ;

-- MLAG configuration checks (Discussion #85): each MLAG bond's settings both
-- peers should share (mode, LACP rate, VLANs, spanning-tree port settings),
-- and the bridge's own STP priority, which MikroTik says both peers set alike.
ALTER TABLE mlag_bonds ADD COLUMN IF NOT EXISTS config JSONB;
ALTER TABLE device_bridges ADD COLUMN IF NOT EXISTS mlag_bridge_priority VARCHAR(16);

-- Let's Encrypt (ACME) certificates RouterOS requests and renews itself (#358).
ALTER TABLE device_certificates ADD COLUMN IF NOT EXISTS acme_managed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE device_certificates ADD COLUMN IF NOT EXISTS acme_status TEXT;
ALTER TABLE device_certificates ADD COLUMN IF NOT EXISTS acme_directory VARCHAR(255);

-- Brute-force bans (#405): each device's mtm-banned address list, from the slow poll.
CREATE TABLE IF NOT EXISTS firewall_bans (
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  address    VARCHAR(64) NOT NULL,
  time_left  VARCHAR(32),
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, address)
);
-- Why it was banned (#405 step 2): the entry's comment, e.g. failed logins.
ALTER TABLE firewall_bans ADD COLUMN IF NOT EXISTS reason TEXT;

-- Reverse proxy (#358): each device's /ip/reverse-proxy rules and the two
-- services that share port 443, from the slow poll.
CREATE TABLE IF NOT EXISTS reverse_proxy_rules (
  device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  rule_id     VARCHAR(16) NOT NULL,
  sni         VARCHAR(255) NOT NULL,
  ip_address  VARCHAR(64),
  port        INTEGER,
  certificate VARCHAR(128),
  vrf         VARCHAR(64),
  comment     TEXT,
  disabled    BOOLEAN NOT NULL DEFAULT FALSE,
  dynamic     BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, rule_id)
);
CREATE TABLE IF NOT EXISTS reverse_proxy_service (
  device_id        INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  port             INTEGER,
  certificate      VARCHAR(128),
  disabled         BOOLEAN NOT NULL DEFAULT TRUE,
  invalid          BOOLEAN NOT NULL DEFAULT FALSE,
  www_ssl_port     INTEGER,
  www_ssl_disabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Certificates the manager's CA issued for reverse-proxy host names, renewed
-- like device certificates.
CREATE TABLE IF NOT EXISTS proxy_certs (
  device_id       INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  sni             VARCHAR(255) NOT NULL,
  cert_name       VARCHAR(128) NOT NULL,
  ca_cert_name    VARCHAR(128),
  serial          VARCHAR(64),
  fingerprint     VARCHAR(160),
  ca_fingerprint  VARCHAR(160),
  days            INTEGER NOT NULL,
  not_before      TIMESTAMPTZ,
  not_after       TIMESTAMPTZ,
  last_error      TEXT,
  last_attempt_at TIMESTAMPTZ,
  issued_at       TIMESTAMPTZ,
  renewed_at      TIMESTAMPTZ,
  PRIMARY KEY (device_id, sni)
);

-- Session log from NetFlow (#415 step 2): one row per connection, both
-- directions paired, client to server. Off until turned on per device.
-- Made as a plain table, then put in partitions by day (#771) by
-- services/netflow/sessionPartitions.ts, which copies the columns and indexes
-- from here. A new index here would be built on every partition at the start:
-- add it in the background instead.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS netflow_sessions BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS force_add_pending BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS netflow_sessions (
  id              BIGSERIAL PRIMARY KEY,
  device_id       INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  -- The source address, when the exporting router couldn't be identified.
  exporter        VARCHAR(64),
  protocol        SMALLINT NOT NULL,
  client_addr     VARCHAR(45) NOT NULL,
  client_port     INTEGER NOT NULL,
  server_addr     VARCHAR(45) NOT NULL,
  server_port     INTEGER NOT NULL,
  client_nat_addr VARCHAR(45),
  client_nat_port INTEGER,
  server_nat_addr VARCHAR(45),
  server_nat_port INTEGER,
  client_mac      VARCHAR(17),
  app             VARCHAR(32),
  started_at      TIMESTAMPTZ NOT NULL,
  ended_at        TIMESTAMPTZ NOT NULL,
  bytes_out       BIGINT NOT NULL DEFAULT 0,
  bytes_in        BIGINT NOT NULL DEFAULT 0,
  packets_out     BIGINT NOT NULL DEFAULT 0,
  packets_in      BIGINT NOT NULL DEFAULT 0,
  flags_out       SMALLINT,
  flags_in        SMALLINT,
  end_reason      VARCHAR(16) NOT NULL,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_netflow_sessions_ended ON netflow_sessions(ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_netflow_sessions_device ON netflow_sessions(device_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_netflow_sessions_client ON netflow_sessions(client_addr, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_netflow_sessions_server ON netflow_sessions(server_addr, ended_at DESC);
-- The zoom a site's map opens at (#362): 1 (world) to 19 (a building). NULL
-- fits the map to what's on it, as before.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS map_zoom SMALLINT;
-- Fast polls failed in a row, and when the last one failed: a device goes
-- offline only after offline_after_failed_polls of them (utils/pollFailures).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS poll_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS last_poll_failure_at TIMESTAMPTZ;
-- Until when a reboot the manager sent may keep the device away, without
-- alerting (#442: the Reboot button, RouterBOOT upgrades, firmware rollouts).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS reboot_expected_until TIMESTAMPTZ;
-- How the device's going offline was announced, so its recovery matches:
-- 'device', 'site' (one alert for the site), or 'deferred' (down on purpose,
-- not alerted unless it stays down after the reason has passed).
ALTER TABLE devices ADD COLUMN IF NOT EXISTS offline_alert VARCHAR(10);
-- Alert dependencies (D507): the managed device this one reaches the manager
-- through, kept from when it was last online.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS upstream_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL;
-- Checked at the end of a configuration restore, which brings the devices in
-- by the thousand: one can be behind another that isn't in yet.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_upstream_device_id_fkey' AND NOT condeferrable) THEN
    ALTER TABLE devices ALTER CONSTRAINT devices_upstream_device_id_fkey DEFERRABLE INITIALLY IMMEDIATE;
  END IF;
END $$;
-- Where clients' traffic goes (#366 step 2): per hour, client and application,
-- the remote addresses that carried the most (top 20 a minute; the rest summed
-- under remote ''). site_id 0 is traffic with no site. Organisation names are
-- looked up when read, so a refreshed ASN list renames old rows too.
CREATE TABLE IF NOT EXISTS client_destinations (
  hour        TIMESTAMPTZ NOT NULL,
  site_id     INTEGER NOT NULL DEFAULT 0,
  mac         VARCHAR(17) NOT NULL,
  app         VARCHAR(32) NOT NULL,
  remote      VARCHAR(45) NOT NULL,
  upload_bytes   BIGINT NOT NULL DEFAULT 0,
  download_bytes BIGINT NOT NULL DEFAULT 0,
  packets     BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, site_id, mac, app, remote)
);
CREATE INDEX IF NOT EXISTS idx_client_destinations_app ON client_destinations(site_id, app, hour);
CREATE INDEX IF NOT EXISTS idx_client_destinations_mac ON client_destinations(site_id, mac, hour);
CREATE INDEX IF NOT EXISTS idx_client_destinations_remote ON client_destinations(remote, hour);
-- DNS query logs from AdGuard Home (#366 step 3). A source belongs to a site,
-- whose clients its queries are matched to by address. The password is sealed.
CREATE TABLE IF NOT EXISTS dns_sources (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  site_id       INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url           VARCHAR(500) NOT NULL,
  username      VARCHAR(200) NOT NULL DEFAULT '',
  password      TEXT NOT NULL DEFAULT '',
  tls_verify    BOOLEAN NOT NULL DEFAULT TRUE,
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  -- The newest query already counted, so each poll takes only newer ones.
  cursor_at     TIMESTAMPTZ,
  last_polled_at TIMESTAMPTZ,
  last_error    TEXT,
  queries_counted BIGINT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Lookups per hour, client address and name, allowed and blocked.
CREATE TABLE IF NOT EXISTS dns_name_counts (
  hour       TIMESTAMPTZ NOT NULL,
  site_id    INTEGER NOT NULL,
  client_ip  VARCHAR(45) NOT NULL,
  name       VARCHAR(255) NOT NULL,
  allowed    INTEGER NOT NULL DEFAULT 0,
  blocked    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, site_id, client_ip, name)
);
CREATE INDEX IF NOT EXISTS idx_dns_name_counts_client ON dns_name_counts(site_id, client_ip, hour);
-- Which name answered with which address, per client: how a destination gets
-- the domain its client actually asked for.
CREATE TABLE IF NOT EXISTS dns_answers (
  site_id    INTEGER NOT NULL,
  client_ip  VARCHAR(45) NOT NULL,
  ip         VARCHAR(45) NOT NULL,
  name       VARCHAR(255) NOT NULL,
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen  TIMESTAMPTZ NOT NULL,
  count      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (site_id, ip, client_ip, name)
);
CREATE INDEX IF NOT EXISTS idx_dns_answers_seen ON dns_answers(last_seen);
-- Pi-hole as well as AdGuard Home (#366).
ALTER TABLE dns_sources ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'adguard';
-- NextDNS (#710) sees clients from the internet: the site's public addresses
-- as entered, the lookups no client could be tied to, and why.
ALTER TABLE dns_sources ADD COLUMN IF NOT EXISTS public_addresses VARCHAR(1000) NOT NULL DEFAULT '';
ALTER TABLE dns_sources ADD COLUMN IF NOT EXISTS queries_unmatched BIGINT NOT NULL DEFAULT 0;
ALTER TABLE dns_sources ADD COLUMN IF NOT EXISTS last_note TEXT;
ALTER TABLE dns_sources ADD COLUMN IF NOT EXISTS last_matched_at TIMESTAMPTZ;
-- Routers that answer DNS for their network, and the names their caches hold
-- (#366): what names addresses wherever the clients' resolver sits.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS dns_resolver BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS dns_cache_names (
  site_id    INTEGER NOT NULL,
  ip         VARCHAR(45) NOT NULL,
  name       VARCHAR(255) NOT NULL,
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (site_id, ip, name)
);
CREATE INDEX IF NOT EXISTS idx_dns_cache_names_seen ON dns_cache_names(last_seen);

-- Client rows are rewritten on every fast poll (last_seen, counters). With
-- last_seen in idx_clients_active (active, last_seen) none of those updates
-- could be HOT, so each one also wrote a new entry into every index on the
-- table, and the table and its indexes bloated. Nothing needs that index: reads
-- by device and MAC use the (device_id, mac_address) key, and the hourly prune
-- of inactive clients reads the whole table either way. Room left on each page
-- lets an update stay on its page, which a HOT update also needs.
DROP INDEX IF EXISTS idx_clients_active;
ALTER TABLE clients SET (fillfactor = 70);

-- Neighbours the New device discovered alert has reported (#521): one row per
-- site and neighbour (its MAC, else its address), so each is reported once
-- instead of every time the rule's cooldown ran out and after every restart.
-- Made with the neighbours already heard, so updating doesn't report them all
-- once more.
DO $$ BEGIN
  IF to_regclass('public.discovered_alerted') IS NULL THEN
    CREATE TABLE discovered_alerted (
      site_id      INTEGER NOT NULL,
      neighbor_key VARCHAR(45) NOT NULL,
      alerted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (site_id, neighbor_key)
    );
    INSERT INTO discovered_alerted (site_id, neighbor_key)
      SELECT DISTINCT COALESCE(d.site_id, 0),
             COALESCE(NULLIF(LOWER(tl.neighbor_mac), ''), tl.neighbor_address)
        FROM topology_links tl JOIN devices d ON d.id = tl.from_device_id
       WHERE tl.to_device_id IS NULL AND tl.neighbor_address IS NOT NULL
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- New client alert (#549). The devices a rule is limited to; empty or NULL
-- means every device. Only the new-client rule offers the choice so far.
ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS device_ids INTEGER[];

-- Every client MAC a site has had, and when it first turned up there, so a
-- new client is reported once (settled_at) and a client back after its rows
-- were pruned isn't new. Made with the clients already known, settled.
DO $$ BEGIN
  IF to_regclass('public.client_macs_seen') IS NULL THEN
    CREATE TABLE client_macs_seen (
      site_id    INTEGER NOT NULL,
      mac        VARCHAR(17) NOT NULL,
      first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      settled_at TIMESTAMPTZ,
      PRIMARY KEY (site_id, mac)
    );
    INSERT INTO client_macs_seen (site_id, mac, first_seen, settled_at)
      SELECT COALESCE(d.site_id, 0), LOWER(c.mac_address), MIN(COALESCE(c.first_seen, NOW())), NOW()
        FROM clients c JOIN devices d ON d.id = c.device_id
       GROUP BY 1, 2
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- ZeroTier networks set up by MTM (#465): hosted on one of the routers or by
-- ZeroTier Central, the routers in it and their addresses.
CREATE TABLE IF NOT EXISTS zerotier_networks (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('hosted', 'central')),
  network_id TEXT,
  controller_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  config JSONB NOT NULL,
  configured JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Site-to-site IPsec tunnels set up by MTM (#469): the two ends and the
-- form's settings, never the pre-shared key. The devices hold the rest.
CREATE TABLE IF NOT EXISTS ipsec_tunnels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('policy', 'route')),
  a_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  b_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  config JSONB NOT NULL,
  configured JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Site-to-site WireGuard tunnels MTM set up (#626): which devices a tunnel
-- joins, the form's settings and both ends' public keys. A private key is
-- kept, encrypted, only until its end has been set up. Locked by hand, or
-- found carrying MTM's own connection to an end (managed_via).
CREATE TABLE IF NOT EXISTS wireguard_tunnels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  a_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  b_device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  config JSONB NOT NULL,
  public_keys JSONB NOT NULL DEFAULT '{}'::jsonb,
  pending_keys JSONB NOT NULL DEFAULT '{}'::jsonb,
  configured JSONB NOT NULL DEFAULT '{}'::jsonb,
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  managed_via JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Config snapshots only after a logged change (#461): when the device's log
-- was last read, and the newest stored log line when the last export began.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS logs_read_at TIMESTAMPTZ;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS config_log_mark BIGINT;

-- Changing the manager's own device password: the new one, kept while the
-- change is in flight so a restart can still log in.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS api_password_pending_encrypted TEXT;

-- Blocked clients: one active block per MAC, where it was written, and when
-- it ends (NULL: until unblocked). The devices carry the entries, commented
-- "mtm-block <mac>"; this is what the manager lifts and lists.
CREATE TABLE IF NOT EXISTS client_blocks (
  id SERIAL PRIMARY KEY,
  mac VARCHAR(17) NOT NULL,
  site_id INTEGER,
  until TIMESTAMPTZ,
  reason TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lifted_at TIMESTAMPTZ,
  lifted_by TEXT,
  devices JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS client_blocks_active_mac ON client_blocks (mac) WHERE lifted_at IS NULL;

-- Client IPs from a gateway that isn't a MikroTik: its ARP table over SNMP,
-- per site. Secrets encrypted; the last run's counts for the settings card.
CREATE TABLE IF NOT EXISTS client_ip_sources (
  id SERIAL PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT,
  address TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 161,
  version VARCHAR(4) NOT NULL CHECK (version IN ('v2c', 'v3')),
  community_encrypted TEXT,
  v3_user TEXT,
  v3_auth_protocol VARCHAR(8),
  v3_auth_key_encrypted TEXT,
  v3_priv_protocol VARCHAR(8),
  v3_priv_key_encrypted TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  last_found INTEGER,
  last_filled INTEGER,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Where a client's address came from, when not from a MikroTik: 'snmp' may be
-- replaced by the next SNMP read; a MikroTik's own reading clears it.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS ip_source VARCHAR(16);
-- When this row's address was last reported, by the device or a fill (#628).
-- A switch row keeps an address its device never reports again, and a
-- client's current address is the one confirmed most recently.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS ip_seen_at TIMESTAMPTZ;
-- What an SNMP device is (#607): only a gateway is a site's way out (internet,
-- WAN, the client's path) and has its ARP read; every role is monitored. A
-- source from before roles was a gateway.
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS role VARCHAR(8) NOT NULL DEFAULT 'gateway'
  CHECK (role IN ('gateway', 'switch', 'ap', 'other'));
-- A firewall's own API (#595), read alongside SNMP: OPNsense (key and
-- secret), pfSense 26.07's built-in API (username and password) or the pfSense
-- REST API package (key). Its ARP table and DHCP leases fill client addresses
-- ('firewall' in clients.ip_source) and names. Secrets encrypted.
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_kind VARCHAR(16)
  CHECK (api_kind IS NULL OR api_kind IN ('opnsense', 'pfsense', 'pfrest'));
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_url TEXT;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_username TEXT;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_key_encrypted TEXT;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_secret_encrypted TEXT;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_tls_verify BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_last_read_at TIMESTAMPTZ;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_last_found INTEGER;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_last_filled INTEGER;
ALTER TABLE client_ip_sources ADD COLUMN IF NOT EXISTS api_last_error TEXT;

-- Site Wi-Fi (1.2): the SSIDs MTM writes onto every access point in a site.
-- The password is encrypted like a device password.
CREATE TABLE IF NOT EXISTS site_wifi_networks (
  id SERIAL PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  ssid TEXT NOT NULL,
  passphrase_encrypted TEXT NOT NULL,
  band VARCHAR(8) NOT NULL DEFAULT 'both' CHECK (band IN ('both', '2ghz', '5ghz')),
  vlan_id INTEGER CHECK (vlan_id BETWEEN 1 AND 4094),
  security VARCHAR(12) NOT NULL DEFAULT 'wpa2-wpa3' CHECK (security IN ('wpa2', 'wpa2-wpa3')),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (site_id, ssid)
);
-- More security choices for older and newer devices (Rich, 2026-12-08). The
-- CHECK is replaced in this one statement; see alert_channels_type_check.
ALTER TABLE site_wifi_networks DROP CONSTRAINT IF EXISTS site_wifi_networks_security_check;
ALTER TABLE site_wifi_networks ADD CONSTRAINT site_wifi_networks_security_check
  CHECK (security IN ('wpa', 'wpa-wpa2', 'wpa2', 'wpa2-wpa3', 'wpa3'));
-- Site Wi-Fi radio settings: the channel width per band, set on every radio
-- that carries the site's SSIDs. NULL leaves the radios as they are.
CREATE TABLE IF NOT EXISTS site_wifi_settings (
  site_id INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  width_2ghz VARCHAR(16) CHECK (width_2ghz IN ('20', '20/40')),
  width_5ghz VARCHAR(16) CHECK (width_5ghz IN ('20', '20/40', '20/40/80', '20/40/80/160')),
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Roaming without CAPsMAN: band steering on the site's SSIDs, a signal
-- below which a client is disconnected once so it can pick a nearer AP,
-- 2.4 GHz spread over 1/6/11, and 5 GHz off radar channels.
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS band_steering BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS roam_signal SMALLINT CHECK (roam_signal BETWEEN -90 AND -60);
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS channels_2ghz VARCHAR(16) CHECK (channels_2ghz IN ('spread'));
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS avoid_dfs BOOLEAN NOT NULL DEFAULT FALSE;
-- Fast roaming (802.11r) on the site's SSIDs, off unless chosen: without a
-- controller it works only between one AP's own radios, and some older devices
-- won't join a network that offers it. And the 5.9 GHz channels (169-177),
-- left out unless chosen: most clients can't use them.
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS fast_roaming BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS allow_unii4 BOOLEAN NOT NULL DEFAULT FALSE;
-- The network that goes on the radio itself in each band, replacing the SSID
-- it has (#705). NULL, the default, leaves the radios' own SSIDs alone.
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS primary_2ghz_id INTEGER REFERENCES site_wifi_networks(id) ON DELETE SET NULL;
ALTER TABLE site_wifi_settings ADD COLUMN IF NOT EXISTS primary_5ghz_id INTEGER REFERENCES site_wifi_networks(id) ON DELETE SET NULL;
-- One access point's own choice: keep its radios' own SSIDs whatever the site says.
CREATE TABLE IF NOT EXISTS site_wifi_aps (
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  keep_primary BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- What a radio had before a site network replaced its SSID, its password
-- included, to put back later (utils/siteWifiPrimary).
CREATE TABLE IF NOT EXISTS site_wifi_originals (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  radio TEXT NOT NULL,
  settings_encrypted TEXT NOT NULL,
  recorded_by TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (device_id, radio)
);

-- VPN users as clients (Discussion #486): client_type 'vpn', keyed
-- vpn-<hash> instead of a MAC; what the VPN server says about the session.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS vpn JSONB;

-- SSIDs a site also broadcasts from APs MTM doesn't manage (UniFi next to
-- MikroTik, say): foreign APs on them are listed as trusted, not rogue.
CREATE TABLE IF NOT EXISTS rogue_trusted_ssids (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  ssid TEXT NOT NULL,
  trusted_by TEXT,
  trusted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (site_id, ssid)
);

-- Alert channels per site (Discussion #589): a channel limited to some sites
-- gets only their alerts. Empty or NULL is every alert, as before.
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS site_ids INTEGER[];
-- Alert channels per alert type (Discussion #589): a channel limited to some
-- alert types gets only those. Empty or NULL is every type, as before.
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS event_types TEXT[];

-- Port tags (#590): named, colored tags kept in the manager, put on ports of
-- any device. Nothing is written to the router. port_color_mode chooses what
-- the device's faceplate colors its ports by: off, their tags, or their VLANs.
CREATE TABLE IF NOT EXISTS port_tags (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS port_tag_assignments (
  tag_id INTEGER NOT NULL REFERENCES port_tags(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  interface TEXT NOT NULL,
  PRIMARY KEY (tag_id, device_id, interface)
);
CREATE INDEX IF NOT EXISTS port_tag_assignments_device ON port_tag_assignments (device_id);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS port_color_mode TEXT NOT NULL DEFAULT 'off'
  CHECK (port_color_mode IN ('off', 'tags', 'vlans'));
-- Bridges and 802.1X as port colors too (#631), and link speed.
ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_port_color_mode_check;
ALTER TABLE devices ADD CONSTRAINT devices_port_color_mode_check
  CHECK (port_color_mode IN ('off', 'tags', 'vlans', 'bridges', 'dot1x', 'speed'));
-- Client isolation (#590): the bridge horizon every port with this tag gets,
-- so clients on them can't reach each other. Turned off, the horizon stays
-- here so the ports still carrying it can be cleared, and only those.
ALTER TABLE port_tags ADD COLUMN IF NOT EXISTS isolation_horizon BIGINT
  CHECK (isolation_horizon IS NULL OR isolation_horizon BETWEEN 1 AND 4294967295);
ALTER TABLE port_tags ADD COLUMN IF NOT EXISTS isolation_on BOOLEAN NOT NULL DEFAULT FALSE;
-- VLAN colors (#590): a color picked for a VLAN ID, used for it on every
-- device's faceplate instead of the one worked out from the ID.
CREATE TABLE IF NOT EXISTS vlan_colors (
  vlan_id INTEGER PRIMARY KEY CHECK (vlan_id BETWEEN 1 AND 4094),
  color TEXT NOT NULL
);
-- Bridge colors (#642): the same for bridges, by name, so "bridge" has the
-- color picked for it on every device.
CREATE TABLE IF NOT EXISTS bridge_colors (
  name TEXT PRIMARY KEY CHECK (char_length(name) BETWEEN 1 AND 64),
  color TEXT NOT NULL
);
-- Client isolation by VLAN (#590): every access port whose untagged VLAN is
-- this one gets the horizon, like a port tag's. Written from the Client
-- Isolation page, one device at a time.
CREATE TABLE IF NOT EXISTS vlan_isolation (
  vlan_id INTEGER PRIMARY KEY CHECK (vlan_id BETWEEN 1 AND 4094),
  isolation_horizon BIGINT CHECK (isolation_horizon IS NULL OR isolation_horizon BETWEEN 1 AND 4294967295),
  isolation_on BOOLEAN NOT NULL DEFAULT FALSE
);

-- UniFi consoles (1.2): a UniFi OS console's own Network API, read with an
-- API key made on the console. One row per console and UniFi site; it brings
-- its adopted devices (unifi_devices) and their clients (unifi_clients). The
-- site's networks, Wi-Fi, WANs, VPN servers and firewall are kept as read.
CREATE TABLE IF NOT EXISTS unifi_consoles (
  id SERIAL PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT,
  url TEXT NOT NULL,
  unifi_site_id TEXT NOT NULL,
  unifi_site_name TEXT,
  key_encrypted TEXT NOT NULL,
  tls_verify BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  app_version TEXT,
  config JSONB,
  config_read_at TIMESTAMPTZ,
  last_read_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (url, unifi_site_id)
);
-- One adopted device as its console last reported it. "quiet": offline when
-- first seen, so it raises no alert until it has been online once.
CREATE TABLE IF NOT EXISTS unifi_devices (
  id SERIAL PRIMARY KEY,
  console_id INTEGER NOT NULL REFERENCES unifi_consoles(id) ON DELETE CASCADE,
  unifi_id TEXT NOT NULL,
  mac VARCHAR(17),
  ip TEXT,
  name TEXT NOT NULL,
  model TEXT,
  role VARCHAR(8) NOT NULL CHECK (role IN ('gateway', 'switch', 'ap', 'other')),
  state TEXT NOT NULL,
  online BOOLEAN NOT NULL DEFAULT FALSE,
  quiet BOOLEAN NOT NULL DEFAULT FALSE,
  firmware TEXT,
  firmware_updatable BOOLEAN NOT NULL DEFAULT FALSE,
  uplink_unifi_id TEXT,
  ports JSONB NOT NULL DEFAULT '[]'::jsonb,
  radios JSONB NOT NULL DEFAULT '[]'::jsonb,
  lags JSONB NOT NULL DEFAULT '[]'::jsonb,
  stats JSONB,
  clients INTEGER NOT NULL DEFAULT 0,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  online_changed_at TIMESTAMPTZ,
  UNIQUE (console_id, unifi_id)
);
CREATE INDEX IF NOT EXISTS unifi_devices_mac ON unifi_devices (mac);
-- The clients a console reports connected now, replaced on every read.
CREATE TABLE IF NOT EXISTS unifi_clients (
  console_id INTEGER NOT NULL REFERENCES unifi_consoles(id) ON DELETE CASCADE,
  mac VARCHAR(17) NOT NULL,
  ip TEXT,
  name TEXT,
  wired BOOLEAN NOT NULL,
  uplink_unifi_id TEXT,
  connected_at TIMESTAMPTZ,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (console_id, mac)
);
CREATE INDEX IF NOT EXISTS unifi_clients_mac ON unifi_clients (mac);

-- IPAM: subnets and reservations. Subnets are mostly discovered (managed
-- routers' interface addresses, SNMP gateways); a row here is one added by
-- hand, or a discovered one's name, VLAN and notes. site_id NULL is "no site".
CREATE TABLE IF NOT EXISTS ipam_subnets (
  id SERIAL PRIMARY KEY,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  cidr CIDR NOT NULL,
  name TEXT,
  vlan_id INTEGER CHECK (vlan_id BETWEEN 1 AND 4094),
  gateway INET,
  notes TEXT,
  manual BOOLEAN NOT NULL DEFAULT TRUE,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ipam_subnets_site_cidr ON ipam_subnets (COALESCE(site_id, 0), cidr);
-- Reservations: MTM's own (a printer with a fixed address), and a copy of
-- every static DHCP lease on a managed router, kept even if the lease goes,
-- so a change on the router shows as a difference.
CREATE TABLE IF NOT EXISTS ipam_reservations (
  id SERIAL PRIMARY KEY,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  address INET NOT NULL,
  mac TEXT,
  name TEXT,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'mtm' CHECK (source IN ('mtm', 'dhcp')),
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  dhcp_server TEXT,
  on_router BOOLEAN,
  router_mac TEXT,
  router_name TEXT,
  seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ipam_reservations_site_address ON ipam_reservations (COALESCE(site_id, 0), address);
-- The networks an SNMP gateway reports (IP-MIB address table): a third-party
-- firewall's VLANs and their gateways.
CREATE TABLE IF NOT EXISTS gateway_networks (
  source_id INTEGER NOT NULL REFERENCES client_ip_sources(id) ON DELETE CASCADE,
  cidr CIDR NOT NULL,
  gateway INET,
  iface TEXT,
  vlan_id INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_id, cidr)
);

-- IPv6 for IPAM: routers' own IPv6 addresses (like ip_addresses_jsonb), and
-- the IPv6 neighbours (clients) routers and SNMP gateways see, address and
-- MAC. Link-local ones aren't kept. A day unseen and a neighbour is dropped.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ipv6_addresses_jsonb JSONB;
CREATE TABLE IF NOT EXISTS ipv6_neighbors (
  site_id     INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  address     INET NOT NULL,
  mac         VARCHAR(17) NOT NULL,
  device_id   INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  source_id   INTEGER REFERENCES client_ip_sources(id) ON DELETE CASCADE,
  iface       VARCHAR(64),
  seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ipv6_neighbors_key ON ipv6_neighbors (COALESCE(device_id, 0), COALESCE(source_id, 0), address, mac);
CREATE INDEX IF NOT EXISTS ipv6_neighbors_site ON ipv6_neighbors (site_id, seen_at);

-- An SNMP gateway's own status (any brand): system information, interfaces
-- with their counters and rates, CPU and memory, as last read. Graphs go to
-- InfluxDB (gateway_iface, gateway_health).
CREATE TABLE IF NOT EXISTS gateway_status (
  source_id   INTEGER PRIMARY KEY REFERENCES client_ip_sources(id) ON DELETE CASCADE,
  status      JSONB NOT NULL,
  read_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Country and AS address lists (#594): a RouterOS address-list MikroTik
-- Manager fills from its IP-to-ASN database on the chosen routers. Entries it
-- adds carry the comment mtm-geo; others in the same list are left alone.
CREATE TABLE IF NOT EXISTS geo_address_lists (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(63) NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('country', 'asn')),
  codes       TEXT[] NOT NULL,
  family      TEXT NOT NULL DEFAULT 'ipv4' CHECK (family IN ('ipv4', 'ipv6', 'both')),
  notes       TEXT,
  -- Being deleted: its entries are coming off its routers first.
  deleting    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS geo_address_list_devices (
  list_id     INTEGER NOT NULL REFERENCES geo_address_lists(id) ON DELETE CASCADE,
  device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  -- pending: not written yet; removing: taking its entries off before it goes.
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'done', 'failed', 'removing')),
  entries     INTEGER,
  added       INTEGER,
  removed     INTEGER,
  progress    INTEGER,
  total       INTEGER,
  error       TEXT,
  started_at  TIMESTAMPTZ,
  synced_at   TIMESTAMPTZ,
  PRIMARY KEY (list_id, device_id)
);

-- Shared address lists (#709): address lists kept here and written to the
-- chosen routers. replace_others: entries on the router that aren't in the
-- list are taken off too; without it they're left alone.
CREATE TABLE IF NOT EXISTS shared_address_lists (
  id             SERIAL PRIMARY KEY,
  name           VARCHAR(63) NOT NULL,
  family         TEXT NOT NULL DEFAULT 'ipv4' CHECK (family IN ('ipv4', 'ipv6')),
  replace_others BOOLEAN NOT NULL DEFAULT FALSE,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name, family)
);
CREATE TABLE IF NOT EXISTS shared_address_list_entries (
  list_id   INTEGER NOT NULL REFERENCES shared_address_lists(id) ON DELETE CASCADE,
  address   TEXT NOT NULL,
  comment   TEXT NOT NULL DEFAULT '',
  disabled  BOOLEAN NOT NULL DEFAULT FALSE,
  position  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (list_id, address)
);
CREATE TABLE IF NOT EXISTS shared_address_list_devices (
  list_id     INTEGER NOT NULL REFERENCES shared_address_lists(id) ON DELETE CASCADE,
  device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  -- pending: to be written; failed: tried again by itself; refused: waits for a
  -- person (it could cut the manager off, or the router put it back); drifted:
  -- changed on the router since; removing: its entries are coming off.
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'done', 'failed', 'refused', 'drifted', 'removing')),
  -- The addresses the manager keeps there, so one dropped from the list comes off.
  owned       TEXT[] NOT NULL DEFAULT '{}',
  added       INTEGER,
  changed     INTEGER,
  removed     INTEGER,
  others      INTEGER,
  error       TEXT,
  checked_at  TIMESTAMPTZ,
  synced_at   TIMESTAMPTZ,
  PRIMARY KEY (list_id, device_id)
);

-- Floor plans: a site's floors, each an uploaded plan (PNG or JPEG) or a
-- satellite view (the centre and zoom it opens at), with things placed on them.
CREATE TABLE IF NOT EXISTS floor_plans (
  id            SERIAL PRIMARY KEY,
  site_id       INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name          VARCHAR(100) NOT NULL,
  position      INTEGER NOT NULL DEFAULT 0,
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'satellite')),
  image         BYTEA,
  image_type    TEXT CHECK (image_type IN ('image/png', 'image/jpeg')),
  image_width   INTEGER,
  image_height  INTEGER,
  center_lat    NUMERIC(10,7),
  center_lng    NUMERIC(10,7),
  zoom          NUMERIC(4,2),
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_floor_plans_site ON floor_plans(site_id, position);
-- What's placed on a floor, once per site: a managed device, an SNMP gateway
-- (by address, as the Gateways page shows it), a node drawn on the topology,
-- a neighbour discovery saw (by its topology id, name kept), or a label.
-- x and y: a fraction of the plan's width and height, or longitude and latitude.
CREATE TABLE IF NOT EXISTS floor_plan_pins (
  id              SERIAL PRIMARY KEY,
  floor_id        INTEGER NOT NULL REFERENCES floor_plans(id) ON DELETE CASCADE,
  site_id         INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('device', 'gateway', 'node', 'external', 'label')),
  device_id       INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  gateway_address VARCHAR(255),
  node_id         INTEGER REFERENCES topology_nodes(id) ON DELETE CASCADE,
  external_ref    VARCHAR(160),
  name            VARCHAR(255),
  x               DOUBLE PRECISION NOT NULL,
  y               DOUBLE PRECISION NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_floor_plan_pins_floor ON floor_plan_pins(floor_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_pin_device ON floor_plan_pins(device_id) WHERE device_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_pin_gateway ON floor_plan_pins(site_id, lower(gateway_address)) WHERE gateway_address IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_pin_node ON floor_plan_pins(node_id) WHERE node_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_pin_external ON floor_plan_pins(site_id, external_ref) WHERE external_ref IS NOT NULL;

-- Binary RouterOS backups next to the .rsc exports (#641). A binary backup
-- holds the whole configuration, so it's always encrypted on disk and only
-- admins can download it; it can't be shown, compared or restored from MTM.
ALTER TABLE backups ADD COLUMN IF NOT EXISTS format VARCHAR(10) NOT NULL DEFAULT 'rsc';
ALTER TABLE backups ADD COLUMN IF NOT EXISTS password_protected BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS backup_binary_settings (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  password_encrypted TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Variables in command templates (#655): {{var:name}}, filled in from a form
-- when the template runs. Each variable's label, type and default, in the
-- order the command first uses them.
ALTER TABLE command_templates ADD COLUMN IF NOT EXISTS variables JSONB NOT NULL DEFAULT '[]'::jsonb;
-- The values a template last ran with on one device, to fill its form when it
-- runs there again.
CREATE TABLE IF NOT EXISTS command_template_values (
  template_id INTEGER NOT NULL REFERENCES command_templates(id) ON DELETE CASCADE,
  device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  var_values  JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by  VARCHAR(100),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (template_id, device_id)
);

-- The VLAN 802.1X put a bridge port in (#656), from the authenticator's
-- active session at each poll: RADIUS's VLAN, or the guest, reject or
-- server-fail one (source). NULL when nothing is authenticated there.
ALTER TABLE bridge_vlan_entries ADD COLUMN IF NOT EXISTS dot1x_vlan_id INTEGER;
ALTER TABLE bridge_vlan_entries ADD COLUMN IF NOT EXISTS dot1x_vlan_source TEXT;

-- WAN failover (#654): the main and backup uplink MTM set up on a router,
-- the default routes it switched off (put back on removal), and which uplink
-- the poll last found in use. uplink is the last of main or backup seen, so
-- a moment with no default route isn't taken for a switch.
CREATE TABLE IF NOT EXISTS wan_failover (
  device_id       INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  config          JSONB NOT NULL,
  disabled_routes JSONB NOT NULL DEFAULT '[]'::jsonb,
  state           TEXT CHECK (state IN ('main', 'backup', 'none', 'other')),
  uplink          TEXT CHECK (uplink IN ('main', 'backup')),
  state_since     TIMESTAMPTZ,
  checked_at      TIMESTAMPTZ,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Each change of uplink the poll saw, newest first on the device page.
CREATE TABLE IF NOT EXISTS wan_failover_events (
  id         BIGSERIAL PRIMARY KEY,
  device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  state      TEXT NOT NULL,
  previous   TEXT,
  gateway    TEXT
);
CREATE INDEX IF NOT EXISTS idx_wan_failover_events_device ON wan_failover_events(device_id, at DESC);

-- Security state that must hold while Redis is down: a logged-out
-- session stays refused, and a second-factor account's lockout and used codes
-- stay known. Redis had them alone, and a failed lookup let them through.
CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti        TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revoked_sessions_user ON revoked_sessions(user_id, expires_at);
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_failures_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;

-- Site VLANs (#662): a site's VLAN IDs and names, put on its devices' bridges.
CREATE TABLE IF NOT EXISTS site_vlans (
  id          SERIAL PRIMARY KEY,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  vlan_id     INTEGER NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
  name        VARCHAR(100) NOT NULL,
  description VARCHAR(255),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (site_id, vlan_id)
);

-- Planned downtime (#674): an outage that began in a maintenance window, or
-- while MikroMan was rebooting or upgrading the device (or the one it is
-- behind), is planned up to planned_until and doesn't count against
-- availability. maintenance_window_id has no foreign key: outage history
-- outlives the window, and a configuration restore replaces windows without
-- touching history. planned_reason keeps the window's name as it was.
ALTER TABLE device_availability ADD COLUMN IF NOT EXISTS planned_until TIMESTAMPTZ;
ALTER TABLE device_availability ADD COLUMN IF NOT EXISTS planned_kind VARCHAR(20);
ALTER TABLE device_availability ADD COLUMN IF NOT EXISTS planned_reason TEXT;
ALTER TABLE device_availability ADD COLUMN IF NOT EXISTS maintenance_window_id INTEGER;
ALTER TABLE maintenance_windows ADD COLUMN IF NOT EXISTS note TEXT;

-- The interface RouterOS reported a neighbour on, when the link's port was
-- worked out from it: a VLAN interface, or a bridge (#676).
ALTER TABLE topology_links ADD COLUMN IF NOT EXISTS from_interface_via VARCHAR(64);

-- The managed router a jump host is (#567): a device reached through it, its
-- own or its site's default, with no way up of its own on the map, has that
-- router as its way up for alerts, so a hub that's down is one alert rather
-- than one per site. Deleting the router just forgets it. Checked at the end
-- of a configuration restore (DEFERRABLE): jump hosts go in before devices.
ALTER TABLE jump_hosts ADD COLUMN IF NOT EXISTS device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL DEFERRABLE;

-- Remote sites (#567): a router behind NAT that dials a hub over WireGuard.
-- One row per site: the peer MikroMan added on the hub (found again
-- by its public key; the site's private key is never stored), the tunnel
-- address it was given, and the device once it is added. A hub with sites
-- can't be deleted (no ON DELETE): its peers would be left behind untracked,
-- so the sites are removed first, each taking its peer off the hub. Removing
-- the site's device, its jump host or its site just forgets them here. All
-- checked at the end of a configuration restore (DEFERRABLE).
CREATE TABLE IF NOT EXISTS remote_sites (
  id                 SERIAL PRIMARY KEY,
  name               VARCHAR(100) NOT NULL,
  hub_device_id      INTEGER NOT NULL REFERENCES devices(id) DEFERRABLE,
  wg_interface       VARCHAR(64) NOT NULL,
  tunnel_address     VARCHAR(18) NOT NULL,
  hub_tunnel_address VARCHAR(18) NOT NULL,
  hub_endpoint       VARCHAR(255),
  public_key         VARCHAR(44) NOT NULL UNIQUE,
  site_id            INTEGER REFERENCES sites(id) ON DELETE SET NULL DEFERRABLE,
  jump_host_id       INTEGER REFERENCES jump_hosts(id) ON DELETE SET NULL DEFERRABLE,
  device_id          INTEGER UNIQUE REFERENCES devices(id) ON DELETE SET NULL DEFERRABLE,
  created_by         VARCHAR(150),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Two sites on one hub interface never share an address, even when two
-- admins add them at once.
CREATE UNIQUE INDEX IF NOT EXISTS uq_remote_sites_address
  ON remote_sites (hub_device_id, wg_interface, (split_part(tunnel_address, '/', 1)));
-- When a request started adding the site's router as a device (#567), so a
-- second one is refused meanwhile without holding a lock through the router's
-- login check. Cleared when it ends; one left by a crash lapses after five
-- minutes.
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS adding_since TIMESTAMPTZ;
-- Expiry and first connection (#567): when the hub was first seen to have
-- the site's handshake (null until then; set once, with an event), and when a
-- site that never connected had its peer taken off the hub because its
-- script wasn't run within remote_site_enroll_minutes (expired_after_min: the
-- minutes it waited, for the reason it shows). expiry_refused: why the expiry
-- left the peer alone (peer_changed, management_tunnel), so it is logged once;
-- such a site is looked at again hourly (expiry_next_at).
-- A site from before first_connected_at was there whose router was added is
-- taken as connected (its time of creation): only when the column is made, so
-- a site made since still waits for its handshake. One whose router wasn't
-- added is looked at as any other: a hub that ever had its handshake keeps it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'remote_sites' AND column_name = 'first_connected_at') THEN
    ALTER TABLE remote_sites ADD COLUMN first_connected_at TIMESTAMPTZ;
    UPDATE remote_sites SET first_connected_at = created_at WHERE device_id IS NOT NULL;
  END IF;
END $$;
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS expired_after_min INTEGER;
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS expiry_refused VARCHAR(32);
-- The site router's commands also route the NetFlow collector to the hub (#711).
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS netflow_via_hub BOOLEAN NOT NULL DEFAULT FALSE;
-- Tries at taking an expired site's peer off the hub that failed (the hub
-- couldn't be read, Change Guard refused, put it back or didn't confirm), and
-- when the next may run: 2, 4, 8... minutes after the last, an hour at most,
-- and never before Change Guard's revert may have fired. Both start over once
-- it expires or connects; a site left alone is looked at again an hour later.
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS expiry_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS expiry_next_at TIMESTAMPTZ;
-- The networks behind the site's router that its hub routes to it (#711), as
-- "192.168.62.0/24"; empty: the router only.
ALTER TABLE remote_sites ADD COLUMN IF NOT EXISTS lan_subnets TEXT[] NOT NULL DEFAULT '{}';
-- The remote site setting's beta name, spelled the British way, is carried
-- over to remote_site_enroll_minutes; when both are there, the new one wins.
UPDATE app_settings SET key = 'remote_site_enroll_minutes'
  WHERE key = 'remote_site_enrol_minutes'
    AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'remote_site_enroll_minutes');
DELETE FROM app_settings WHERE key = 'remote_site_enrol_minutes';
-- The note on a backup saved before a bulk command held the command's text,
-- passwords included, for everyone who may see backups. Now it names the run.
UPDATE backups SET notes = 'Before change: Bulk command' WHERE notes LIKE 'Before change: Bulk command: %';
UPDATE device_change_guards SET change_summary = 'Bulk command' WHERE change_summary LIKE 'Bulk command: %';

-- Monitoring (#708): what MikroMan checks by itself, outside its managed
-- devices: a node on the map, or a client, followed by its MAC address within
-- a site. check_type is 'icmp' now; a TCP or web check adds a value, with its
-- port or path in settings, and no column. One ping per node or client; other
-- checks may be several. Turned off keeps the row, so its history stays.
CREATE TABLE IF NOT EXISTS monitor_targets (
  id              SERIAL PRIMARY KEY,
  check_type      VARCHAR(16) NOT NULL DEFAULT 'icmp',
  node_id         INTEGER REFERENCES topology_nodes(id) ON DELETE CASCADE,
  client_mac      VARCHAR(17),
  site_id         INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  settings        JSONB NOT NULL DEFAULT '{}',
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  interval_sec    INTEGER NOT NULL DEFAULT 60,
  fail_threshold  INTEGER NOT NULL DEFAULT 3,
  created_by      VARCHAR(150),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(node_id, client_mac) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_monitor_targets_node ON monitor_targets (node_id) WHERE check_type = 'icmp' AND node_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_monitor_targets_client ON monitor_targets (client_mac, COALESCE(site_id, 0)) WHERE check_type = 'icmp' AND client_mac IS NOT NULL;
-- Where each target stands now. No row: not checked yet. via says what the
-- last answer came through: 'self' (MikroMan) or 'router' (via_device_id).
-- alert_state: null (nothing to say), 'deferred' (down during maintenance,
-- alerted after it if still down) or 'sent' (alerted, so recovery is too).
CREATE TABLE IF NOT EXISTS monitor_state (
  target_id         INTEGER PRIMARY KEY REFERENCES monitor_targets(id) ON DELETE CASCADE,
  state             VARCHAR(10) NOT NULL DEFAULT 'unknown',
  reason            VARCHAR(32),
  behind_device_id  INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  address           VARCHAR(64),
  last_checked_at   TIMESTAMPTZ,
  last_ok_at        TIMESTAMPTZ,
  latency_ms        REAL,
  failures          INTEGER NOT NULL DEFAULT 0,
  failing_since     TIMESTAMPTZ,
  via               VARCHAR(10),
  via_device_id     INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  alert_state       VARCHAR(10)
);
-- History, kept small: a row per change of state, not per ping, and latency in
-- 15-minute buckets.
CREATE TABLE IF NOT EXISTS monitor_periods (
  id          BIGSERIAL PRIMARY KEY,
  target_id   INTEGER NOT NULL REFERENCES monitor_targets(id) ON DELETE CASCADE,
  state       VARCHAR(10) NOT NULL,
  reason      VARCHAR(32),
  started_at  TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_monitor_periods_target ON monitor_periods (target_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_monitor_periods_open ON monitor_periods (target_id) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS monitor_samples (
  target_id   INTEGER NOT NULL REFERENCES monitor_targets(id) ON DELETE CASCADE,
  bucket      TIMESTAMPTZ NOT NULL,
  sent        INTEGER NOT NULL DEFAULT 0,
  answered    INTEGER NOT NULL DEFAULT 0,
  latency_sum REAL NOT NULL DEFAULT 0,
  latency_min REAL,
  latency_max REAL,
  PRIMARY KEY (target_id, bucket)
);
`;

const DEFAULT_SETTINGS = [
  { key: 'time_format_default', value: '24h' },
  { key: 'polling_fast_interval', value: 30 },
  { key: 'polling_slow_interval', value: 300 },
  { key: 'polling_logs_interval', value: 60 },
  { key: 'retention_events_days', value: 30 },
  { key: 'retention_firewall_events_days', value: 7 },
  { key: 'retention_proxy_days', value: 30 },
  { key: 'backup_schedule_enabled', value: false },
  { key: 'backup_schedule_cron', value: '0 2 * * *' },
  // Devices backed up at once by Backup all and the schedule (services/fleetBackup.ts).
  { key: 'backup_concurrency', value: 4 },
  // Scheduled work was evaluated against the container clock, which is UTC in
  // the shipped image. A "02:00" backup therefore fired at 02:00 UTC regardless
  // of where the operator was — seven hours out on the US west coast (#117).
  { key: 'app_timezone', value: 'UTC' },
  { key: 'mac_scan_enabled', value: true },
  { key: 'mac_scan_interval', value: 300 },
  { key: 'reverse_dns_enabled', value: false },
  { key: 'retention_clients_days', value: 7 },
  // History tables that used to grow without limit (outside review J11).
  { key: 'retention_scan_days', value: 30 },
  { key: 'retention_lte_history_days', value: 90 },
  { key: 'retention_alert_history_days', value: 180 },
  { key: 'retention_audit_days', value: 365 },
  { key: 'retention_availability_days', value: 400 },
  { key: 'spectral_scan_enabled', value: false },
  { key: 'spectral_scan_interval_hours', value: 24 },
  { key: 'ap_scan_enabled', value: false },
  { key: 'ap_scan_interval_hours', value: 24 },
  { key: 'login_rate_limit_window_sec', value: 60 },
  { key: 'login_rate_limit_max', value: 10 },
  { key: 'config_snapshot_enabled', value: true },
  { key: 'config_snapshot_interval_min', value: 60 },
  { key: 'config_snapshot_retention', value: 30 },
  // Export only after the device logs a change, and at least daily (#461).
  { key: 'config_snapshot_on_change', value: true },
  { key: 'netflow_enabled', value: false },
  { key: 'netflow_collector_address', value: '' },
  { key: 'netflow_collector_port', value: 2055 },
  { key: 'netflow_version', value: '9' },
  { key: 'netflow_active_timeout', value: '1m' },
  { key: 'netflow_inactive_timeout', value: '15s' },
  { key: 'netflow_topn_clients', value: 50 },
  // New installs only accept flows from managed devices (outside review P2-23).
  // Existing installs keep the value they have; see docs/traffic.md.
  { key: 'netflow_accept_unknown', value: false },
  { key: 'netflow_retention_days', value: 30 },
  { key: 'netflow_daily_retention_days', value: 365 },
  // Session log (#415 step 2): sessions from routers that can't be identified
  // are kept only when this is on, and sessions are kept this many days.
  { key: 'netflow_sessions_unidentified', value: false },
  { key: 'retention_sessions_days', value: 3 },
  // Seconds a Sessions search may run (#684, utils/sessionSearchLimit.ts).
  { key: 'sessions_search_timeout_sec', value: 25 },
  // Traffic destinations (#366): kept this many days.
  { key: 'retention_destinations_days', value: 7 },
  // DNS query counts and answers from AdGuard Home (#366 step 3).
  { key: 'retention_dns_days', value: 7 },
  // A device is marked offline after this many failed fast polls in a row.
  { key: 'offline_after_failed_polls', value: 2 },
  { key: 'change_guard_enabled', value: true },
  { key: 'change_guard_mode', value: 'binary' },
  { key: 'change_guard_timeout_sec', value: 120 },
  // A listed backup before each guarded change (#515).
  { key: 'change_guard_pre_backup', value: true },
  // Firmware timeouts. Hardcoded until a user pointed out that CRS switches can
  // take a full 12 minutes to come back, which is exactly the old ceiling, and
  // that MikroTik's download servers intermittently stall (#141).
  { key: 'firmware_download_timeout_min', value: 10 },
  { key: 'firmware_reboot_timeout_min', value: 12 },
  // Collector toggles. A fleet doing firmware and configuration management has
  // no use for per-client tracking, and every collector is a round trip per
  // device per cycle -- the lever that matters at scale (#85, henkb-gh).
  { key: 'poll_clients_enabled', value: true },
  { key: 'poll_neighbors_enabled', value: true },
  { key: 'poll_logs_enabled', value: true },
  { key: 'poll_certificates_enabled', value: true },
  { key: 'poll_dns_cache_enabled', value: true },
  { key: 'config_health_enabled', value: true },
  { key: 'config_health_interval_min', value: 60 },
  // Geocoding and map tiles are third-party requests that also disclose device
  // locations. Off-switch for isolated networks (issue #106).
  { key: 'maps_enabled', value: true },
  // Local-Only Mode: every other feature that reaches the internet. All on by
  // default; an isolated site turns off what it needs to (#159).
  { key: 'update_check_enabled', value: true },
  { key: 'device_update_check_enabled', value: true },
  { key: 'firmware_changelog_enabled', value: true },
  { key: 'oui_download_enabled', value: true },
  { key: 'asn_download_enabled', value: true },
  { key: 'docs_link_enabled', value: true },
  // A remote site that hasn't connected this many minutes after it was made
  // has its hub peer removed (#567); 0 never expires one.
  { key: 'remote_site_enroll_minutes', value: 30 },
];

async function getInitialAdminPassword(): Promise<string | undefined> {
  const { INITIAL_ADMIN_PASSWORD: password, INITIAL_ADMIN_PASSWORD_FILE: passwordFile } = process.env;
  if (passwordFile !== undefined && password !== undefined) {
    throw new Error('Set only one of INITIAL_ADMIN_PASSWORD and INITIAL_ADMIN_PASSWORD_FILE');
  }

  let value = password;
  let source = 'INITIAL_ADMIN_PASSWORD';
  if (passwordFile !== undefined) {
    source = 'INITIAL_ADMIN_PASSWORD_FILE';
    try {
      value = (await readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '');
    } catch {
      throw new Error('Could not read the file specified by INITIAL_ADMIN_PASSWORD_FILE');
    }
  }
  if (value !== undefined) {
    const error = validatePassword(value);
    if (error) throw new Error(`Invalid ${source}: ${error}`);
  }
  return value;
}

export async function runMigrations(): Promise<void> {
  console.log('Running database migrations...');
  const client = await pool.connect();
  try {
    await client.query(MIGRATION_SQL);
    console.log('Schema created/verified');

    // Insert default settings
    for (const setting of DEFAULT_SETTINGS) {
      await client.query(
        `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
        [setting.key, JSON.stringify(setting.value)]
      );
    }

    // The session log by day (#771): at once for a new install. An older one's
    // log is changed over in the background once the server is up.
    await prepareSessions(client);

    // Multi-site backfill. Existing single-network installs must come out of
    // this indistinguishable from how they went in: one site, every device in
    // it, nothing moved. Idempotent -- reruns are a no-op.
    const siteCount = await client.query('SELECT COUNT(*) FROM sites');
    if (parseInt(siteCount.rows[0].count, 10) === 0) {
      await client.query(
        `INSERT INTO sites (name, is_default) VALUES ($1, TRUE)`,
        ['Default Site']
      );
      console.log('Default Site created');
    }
    // Adopt any device without a site (covers both the initial backfill and
    // devices added by an older build mid-upgrade).
    const adopted = await client.query(
      `UPDATE devices SET site_id = (SELECT id FROM sites WHERE is_default = TRUE ORDER BY id LIMIT 1)
       WHERE site_id IS NULL`
    );
    if (adopted.rowCount) console.log(`Assigned ${adopted.rowCount} device(s) to the default site`);

    // Bootstrap the admin account only when no users exist.
    const userCount = await client.query('SELECT COUNT(*) FROM users');
    if (parseInt(userCount.rows[0].count, 10) === 0) {
      const password = await getInitialAdminPassword();
      const mustChange = password === undefined;
      const hash = await bcrypt.hash(password ?? 'admin', 12);
      const seeded = await client.query(
        `INSERT INTO users (username, password_hash, role, must_change_password) VALUES ($1, $2, $3, $4)
         ON CONFLICT (username) DO NOTHING`,
        ['admin', hash, 'admin', mustChange]
      );
      if (seeded.rowCount) {
        console.log('Initial admin account created');
        if (mustChange) console.log('The default password must be changed at first login.');
      }
    }

    // Existing installs still on admin/admin get the same forced change. Checked
    // against the hash, so it clears itself once the password is changed.
    const admin = await client.query<{ id: number; password_hash: string | null; must_change_password: boolean }>(
      `SELECT id, password_hash, must_change_password FROM users WHERE username = 'admin' LIMIT 1`
    );
    const a = admin.rows[0];
    if (a?.password_hash && !a.must_change_password && (await bcrypt.compare('admin', a.password_hash))) {
      await client.query(`UPDATE users SET must_change_password = TRUE WHERE id = $1`, [a.id]);
      console.log('The admin account still uses the default password; it must be changed at next login.');
    }

    // A client's custom name and category on every row of it, not only the
    // rows there were when it was renamed (utils/clientOverrides). Fills
    // blanks only; after the first run there are normally none left.
    try {
      const n = await fillClientOverrides(client);
      if (n > 0) console.log(`Gave ${n} client row(s) the custom name or category set on another of the client's rows`);
    } catch (err) {
      console.error('Client name backfill failed (non-fatal):', err);
    }

    // One-time backfill of proxy connections from events already collected.
    try {
      const n = await backfillProxyConnections(client);
      if (n > 0) console.log(`Backfilled ${n} proxy connection(s) from events`);
    } catch (err) {
      console.error('Proxy connection backfill failed (non-fatal):', err);
    }

    // The proxy_sources and proxy_usage_hourly backfills scan proxy_connections, which
    // can take minutes on a large install, so they run in the background after startup
    // (ProxyBackfillService) rather than holding up the health check here.

    console.log('Database migrations completed successfully');
  } finally {
    client.release();
  }
}

// Run directly if called as script
if (require.main === module) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
