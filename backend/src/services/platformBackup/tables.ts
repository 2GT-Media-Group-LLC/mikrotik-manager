/**
 * What a platform backup holds.
 *
 * Configuration: how MikroTik Manager is set up, in dependency order (parents
 * first). These tables only reference each other, so a configuration restore
 * can replace them without touching history.
 *
 * Database: every table, except this server's own platform-backup setup
 * (NEVER_RESTORED below), which a restore leaves as it is.
 */
export const CONFIG_TABLES = [
  'site_groups',
  'sites',
  'romon_settings',
  'users',
  'tags',
  'credential_presets',
  'jump_hosts',
  'devices',
  'device_ca',
  'managed_device_certs',
  'user_site_roles',
  'user_group_roles',
  'api_tokens',
  'device_tags',
  'device_ssh_keys',
  'device_identity_pins',
  'alert_channels',
  'alert_rules',
  'app_settings',
  'webhooks',
  'report_schedules',
  'maintenance_windows',
  'command_templates',
  'command_secrets',
  'config_templates',
  'firmware_mirrors',
  'firmware_mirror_clients',
  'lte_data_cap_rules',
  'security_check_suppressions',
  'insight_dismissals',
  'topology_nodes',
  'topology_positions',
  'topology_hand_links',
  'topology_hidden_links',
  'topology_neighbour_overrides',
  'topology_edge_anchors',
  // Settings MikroMan keeps that a fresh install can't read back from the
  // devices; they were missing from configuration backups.
  'dns_sources',
  'firewall_zone_configs',
  'command_schedules',
] as const;

/**
 * Columns a configuration restore leaves out: they point into history, which
 * a configuration restore doesn't bring (a schedule's last run).
 */
export const CONFIG_SKIPPED_COLUMNS: Record<string, readonly string[]> = {
  command_schedules: ['last_run_id'],
};

/**
 * History and what MikroMan reads from devices, in a database backup only:
 * a configuration restore leaves them as they are, and polling fills them in
 * again. Every table is in exactly one of CONFIG_TABLES, STATE_TABLES and
 * NEVER_RESTORED, which a test holds new tables to.
 */
export const STATE_TABLES = new Set([
  // History and records of what happened.
  'alert_history', 'audit_log', 'events', 'backups', 'command_runs', 'command_run_devices', 'device_change_guards',
  'device_reboots', 'device_availability', 'device_poll_stats', 'interface_error_events', 'lte_cell_history',
  'lte_data_cap_sends', 'firmware_rollouts', 'firmware_rollout_devices', 'firmware_mirror_files',
  'optic_readings', 'discovered_alerted', 'dhcp_pool_usage', 'client_traffic_daily', 'netflow_sessions',
  'proxy_connections', 'proxy_usage_hourly',
  // Logged-out sessions: this server's own, and expired within a day.
  'revoked_sessions',
  // Read from the devices, other sources and feeds; polling reads them again.
  'ap_scan_data', 'bridge_vlan_entries', 'capsman_configurations', 'capsman_provisioning', 'capsman_radios',
  'client_destinations', 'clients', 'device_bridges', 'device_certificates', 'device_config_findings',
  'device_configs', 'device_live_cache', 'device_tunnels', 'dns_answers', 'dns_cache_names', 'dns_name_counts',
  'firewall_bans', 'interfaces', 'lte_interfaces', 'lte_observed_bands', 'mlag_bonds', 'proxy_certs', 'proxy_sources',
  'reverse_proxy_rules', 'reverse_proxy_service', 'ros_cve_details', 'ros_cves', 'ros_release_notes', 'routing_peers',
  'spectral_scan_data', 'topology_links', 'vlans', 'wireguard_peers', 'wireless_interfaces', 'wireless_security_profiles',
]);

/**
 * Never exported or restored: this server's platform-backup setup and list.
 * A full restore TRUNCATEs every other table, which Postgres refuses while a
 * table left alone has a foreign key into one of them, so these must never
 * reference another table.
 */
export const NEVER_RESTORED = new Set([
  'platform_backups',
  'platform_backup_destinations',
  'platform_backup_settings',
]);

/** app_settings rows that are state, not settings: kept as they are on restore. */
export const APP_SETTINGS_STATE_KEYS = new Set([
  'cve_feed_fetched_at',
  'cve_feed_last_error',
  'version_check_cache',
  'proxy_backfill_done',
  'proxy_sources_ready',
  'proxy_usage_ready',
]);
