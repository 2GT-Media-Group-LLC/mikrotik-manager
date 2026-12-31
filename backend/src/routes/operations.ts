import { mapWithConcurrency, settleWithConcurrency, FLEET_ACTION_CONCURRENCY } from '../utils/concurrency';
import { liveForDevices } from '../services/liveCache';
import { securityPosture, type PostureDevice } from './devices';
import { withCurrentUpdates, type Suppression } from '../utils/postureScore';
import { cveMatchesByDevice } from '../services/cveFeed';
import { Router } from 'express';
import { query } from '../config/database';
import { getQueryApi } from '../config/influxdb';
import { requireAuth, requireWrite, fleetOnly } from '../middleware/auth';
import { siteScopeDevices, siteScopeByDevice, siteScopeByNullableDevice, type SiteScope } from '../utils/siteScope';
import { activeSite, writableScope } from '../middleware/site';
import { certExpiryState, needsAttention, describeCert } from '../utils/certExpiry';
import { alertService } from '../services/AlertService';
import { portErrorSummaries } from '../services/interfaceErrors';
import type { PortErrorSummary } from '../utils/interfaceErrors';
import { opticStatuses } from '../services/opticLevels';
import { poolState } from '../utils/dhcpPools';
import { intermittentOverdue } from '../utils/intermittent';
import type { OpticStatus } from '../utils/opticLevels';
import { DeviceCollector, DeviceRow } from '../services/mikrotik/DeviceCollector';
import { BackupService, BackupDevice } from '../services/BackupService';
import { backupFleet, fleetBackupRun, startFleetBackup } from '../services/fleetBackup';
import { fluxString } from '@influxdata/influxdb-client';
import { stpDomains } from '../utils/stpUpstream';
import { latestResources, cpuTrend24h, memoryLow7d } from '../services/latestMetrics';
import { SwrCache } from '../utils/swrCache';
import { phaseTimer } from '../utils/phaseTimer';
import { trendPeak } from '../utils/cpuTrend';
import { channelUsage } from '../services/channelUsage';
import { routeOf } from '../services/jumpHosts';
import { plannedReasons } from '../services/plannedDowntime';
import { plannedOfflineItem } from '../utils/plannedDowntime';
import { outageCountsSql } from '../utils/outageWindow';

const router = Router();

router.use(requireAuth);

/**
 * POST /api/operations/poll-now { kind: 'fast' | 'slow' | 'logs' } — a fleet page's
 * Refresh (Clients, Wireless, Routing peers, Firewall Logs): ask every online device in view
 * for a fresh poll instead of re-reading what the last one stored. 'fast'
 * brings clients and wireless stats, 'slow' interfaces, radios and routing
 * peers, 'logs' the devices' logs (and with them firewall events). Jobs are de-duplicated per device and kind, so a second press queues
 * nothing extra, and a short cooldown per site keeps it from becoming a load
 * generator. The page refetches as the polls land.
 */
const pollNowAt = new Map<string, number>();
const POLL_NOW_COOLDOWN_MS = 20_000;
router.post('/poll-now', async (req, res) => {
  const kind = req.body?.kind;
  if (kind !== 'fast' && kind !== 'slow' && kind !== 'logs') return res.status(400).json({ error: 'kind must be fast, slow or logs' });
  const site = activeSite(req);
  const key = `${kind}:${JSON.stringify(site ?? 'all')}`;
  if (Date.now() - (pollNowAt.get(key) ?? 0) < POLL_NOW_COOLDOWN_MS) return res.json({ queued: 0, recent: true });
  const { pollerService } = await import('../services/pollerRef');
  if (!pollerService) return res.status(503).json({ error: 'The poller isn’t running yet' });
  pollNowAt.set(key, Date.now());
  const scope = siteScopeDevices(site);
  const devices = await query<{ id: number }>(
    `SELECT id FROM devices WHERE status = 'online' AND NOT COALESCE(ssh_only, FALSE) ${scope ? `AND ${scope}` : ''}`);
  for (const d of devices) await pollerService.scheduleDeviceSync(d.id, kind);
  return res.json({ queued: devices.length });
});

const backupService = new BackupService();

const bucket = process.env.INFLUXDB_BUCKET || 'mikrotik';

type Sev = 'error' | 'warn' | 'info';
interface AttentionItem {
  sev: Sev; category: string; title: string; body: string; action: string; path: string;
  /** A device whose outage count this item reports, so it can be reset (#85). */
  resetOutagesDeviceId?: number;
  /** Stable identity for an item that is otherwise recomputed each request (#102). */
  fingerprint?: string;
}

/**
 * Identify an insight by what it is about rather than by its wording.
 *
 * Insights are derived from live state, so they have no id to dismiss. Keying on
 * category plus the target path survives a reworded title — dismissing "sw1 is
 * unreachable" should stay dismissed if the copy changes, but must NOT swallow a
 * different device's outage.
 */
function fingerprintOf(item: AttentionItem, scope: SiteScope): string {
  return `${scopeKey(scope)}|${item.category}|${item.path}|${item.title}`.slice(0, 160);
}

/**
 * The view an insight was dismissed in (J4). Without it, "2 devices offline"
 * dismissed at one site hid the same finding at another. A dismissal now
 * applies to the view it was made in: all sites, one site, or a site-scoped
 * account's set of sites.
 */
export function scopeKey(scope: SiteScope): string {
  if (scope === null) return 'all';
  const ids = (Array.isArray(scope) ? [...scope] : [scope]).sort((a, b) => a - b);
  return `s${ids.join(',')}`;
}

// Latest TX-retry % per radio (from the RF Health series).
async function latestRetries(): Promise<{ device_id: string; device_name: string; interface: string; pct: number }[]> {
  const rows: { device_id: string; device_name: string; interface: string; pct: number }[] = [];
  const flux = `
    from(bucket: "${bucket}")
      |> range(start: -1h)
      |> filter(fn: (r) => r["_measurement"] == "wireless_radio_quality")
      |> filter(fn: (r) => r["_field"] == "tx_retry_pct")
      |> group(columns: ["device_id", "device_name", "interface"])
      |> last()
  `;
  try {
    const api = getQueryApi();
    await new Promise<void>((resolve, reject) => {
      api.queryRows(flux, {
        next(row, tableMeta) {
          const o = tableMeta.toObject(row) as Record<string, unknown>;
          rows.push({
            device_id: String(o['device_id'] || ''),
            device_name: String(o['device_name'] || ''),
            interface: String(o['interface'] || ''),
            pct: Number(o['_value']) || 0,
          });
        },
        error: reject,
        complete: resolve,
      });
    });
  } catch { /* ignore */ }
  return rows;
}

// GET /api/operations/insights — aggregated operational intelligence (no live
// device connections; all from Postgres + InfluxDB so it's fast).
router.get('/insights', async (req, res) => {
  // Where the time goes, in the browser's network panel (Server-Timing, #368).
  const timer = phaseTimer();
  const siteId = activeSite(req);
  const devFilter  = siteScopeDevices(siteId);
  const devFilterD = siteScopeDevices(siteId, 'd');
  const cliFilter  = siteScopeByDevice(siteId, 'device_id');
  const availFilter = siteScopeByDevice(siteId, 'a.device_id');
  const evtFilter  = siteScopeByNullableDevice(siteId, 'device_id');
  const [
    devices, missingBackup, recentOutages, weakWifi, coChannel, eventCounts,
  ] = await Promise.all([
    query<{
      id: number; name: string; status: string; last_seen: string | null;
      device_type: string; ros_version: string | null;
      firmware_update_available: boolean; latest_ros_version: string | null;
      routerboard_upgrade_available: boolean; firmware_version: string | null;
      upgrade_firmware_version: string | null; model: string | null;
      intermittent: boolean; intermittent_alert_after_min: number | null;
    }>(`SELECT id, name, status, last_seen, device_type, ros_version, model, intermittent, intermittent_alert_after_min,
               firmware_update_available, latest_ros_version,
               routerboard_upgrade_available, firmware_version, upgrade_firmware_version
        FROM devices ${devFilter ? `WHERE ${devFilter}` : ''}`),
    // A device whose config is unchanged since its last backup is backed up:
    // the hourly check that found it unchanged counts as fresh (#377).
    query<{ id: number; name: string; last_backup: string | null; config_checked_at: string | null }>(`
      SELECT d.id, d.name, MAX(b.created_at) AS last_backup, d.config_checked_at
      FROM devices d LEFT JOIN backups b ON b.device_id = d.id
      ${devFilterD ? `WHERE ${devFilterD}` : ''}
      GROUP BY d.id
      HAVING MAX(b.created_at) IS NULL
          OR GREATEST(MAX(b.created_at), d.config_checked_at) < NOW() - INTERVAL '7 days'`),
    query<{ device_id: number; name: string; outages: string }>(`
      SELECT a.device_id, d.name, COUNT(*) AS outages
      FROM device_availability a JOIN devices d ON d.id = a.device_id
      WHERE a.went_offline_at > NOW() - INTERVAL '7 days'
        -- Outages before a reset don't count (#85).
        AND (d.outages_reset_at IS NULL OR a.went_offline_at > d.outages_reset_at)
        -- Planned downtime isn't an outage (#674).
        AND ${outageCountsSql('a')}
        ${availFilter ? `AND ${availFilter}` : ''}
      GROUP BY a.device_id, d.name`),
    query<{ count: string }>(`
      SELECT COUNT(*) AS count FROM clients
      WHERE active = TRUE AND client_type = 'wireless'
        AND signal_strength IS NOT NULL AND signal_strength < -75
        ${cliFilter ? `AND ${cliFilter}` : ''}`),
    // The Channel Usage analysis: per location, each radio once (#365).
    channelUsage(siteId),
    query<{ errors: string; warnings: string }>(`
      SELECT COUNT(*) FILTER (WHERE severity = 'error')   AS errors,
             COUNT(*) FILTER (WHERE severity = 'warning') AS warnings
      FROM events WHERE event_time > NOW() - INTERVAL '24 hours'
        ${evtFilter ? `AND ${evtFilter}` : ''}`),
  ]);

  timer.mark('db');

  const [resources, retries, cpuTrend, memLow] = await Promise.all([
    latestResources(), latestRetries(), cpuTrend24h(), memoryLow7d(),
  ]);
  timer.mark('metrics');

  const attention: AttentionItem[] = [];

  // Offline on purpose (#674): in a maintenance window, or a reboot or upgrade MikroMan runs.
  const plannedNow = await plannedReasons(devices.filter((d) => d.status === 'offline').map((d) => d.id)).catch(() => null);
  for (const d of devices) {
    if (d.status !== 'offline') continue;
    const planned = plannedNow?.get(d.id);
    if (planned) { attention.push(plannedOfflineItem(d, planned)); continue; }
    // A device expected to go offline at times is only worth a line once it's
    // been gone longer than its own alert limit, and never with 0 (#672).
    if (d.intermittent) {
      if (!intermittentOverdue(d.intermittent_alert_after_min, d.last_seen)) continue;
      attention.push({
        sev: 'warn', category: 'availability',
        title: `${d.name} has been offline longer than expected`,
        body: `Last seen ${d.last_seen ? timeAgo(d.last_seen) : 'never'}. It's expected to go offline at times, but not for this long.`,
        action: 'View device', path: `/devices/${d.id}`,
      });
      continue;
    }
    attention.push({
      sev: 'error', category: 'availability',
      title: `${d.name} is unreachable`,
      body: `Last seen ${d.last_seen ? timeAgo(d.last_seen) : 'never'}.`,
      action: 'View device', path: `/devices/${d.id}`,
    });
  }
  // The poller's own health belongs here. A fleet outrunning its workers looks
  // exactly like a fleet of broken devices — stale data everywhere and no
  // explanation — and the operator who most needs to know is the one least
  // likely to go reading an API endpoint (#114).
  try {
    const { pollerService } = await import('../services/pollerRef');
    const health = pollerService ? await pollerService.getPollerHealth() : null;
    if (health && health.status !== 'ok') {
      const cap = health.capacity as Record<string, number | null>;
      const backlog = cap.backlog ?? 0;
      const saturated = health.status === 'saturated';
      attention.push({
        sev: saturated ? 'error' : 'warn',
        category: 'poller',
        title: saturated
          ? 'Polling cannot keep up with this fleet'
          : `Polling is behind — ${backlog.toLocaleString()} jobs queued`,
        body: saturated
          ? `Each cycle enqueues ${cap.arrival_per_sec}/s but the workers clear only ${cap.service_per_sec}/s, so devices will go stale. Raise POLLER_CONCURRENCY or lengthen the interval.`
          : `Clearing at the current rate takes ${cap.drain_eta_sec == null ? 'longer than it is accumulating' : `about ${Math.round((cap.drain_eta_sec || 0) / 60)} min`}. Devices poll late until it clears.`,
        action: 'Open poller health', path: '/settings?tab=poller',
      });
    }
  } catch { /* health is advisory — never let it break the dashboard */ }

  for (const d of devices) {
    if (d.firmware_update_available) {
      attention.push({
        sev: 'warn', category: 'updates',
        title: `RouterOS update available for ${d.name}`,
        body: `Running ${d.ros_version}${d.latest_ros_version ? `, ${d.latest_ros_version} available` : ''}.`,
        action: 'Review update', path: `/devices/${d.id}?tab=firmware`,
      });
    }
    if (d.routerboard_upgrade_available) {
      attention.push({
        sev: 'info', category: 'updates',
        title: `RouterBOOT upgrade available for ${d.name}`,
        body: `Firmware ${d.firmware_version}${d.upgrade_firmware_version ? ` → ${d.upgrade_firmware_version}` : ''}.`,
        action: 'Review upgrade', path: `/devices/${d.id}?tab=firmware`,
      });
    }
  }

  // Capacity pressure (CPU / memory)
  // Each row carries the model and the 24h CPU trend, so the card can tell a
  // spike from a steady load (#368).
  // The 7-day memory low lets the card tell memory that grows (a leak) from
  // memory that sits high all week, as some firmware keeps it.
  const capacity: {
    id: number; name: string; model: string | null; cpu: number; mem_pct: number;
    mem_low_7d: number | null; cpu_peak_24h: number | null; cpu_series: (number | null)[];
  }[] = [];
  for (const d of devices) {
    const r = resources.get(String(d.id));
    if (!r) continue;
    const memPct = r.memTotal > 0 ? Math.round((r.memUsed / r.memTotal) * 100) : 0;
    const series = cpuTrend.get(String(d.id)) ?? [];
    const low = memLow.get(String(d.id));
    capacity.push({
      id: d.id, name: d.name, model: d.model || null, cpu: Math.round(r.cpu), mem_pct: memPct,
      mem_low_7d: low !== undefined && r.memTotal > 0 ? Math.min(memPct, Math.round((low / r.memTotal) * 100)) : null,
      cpu_peak_24h: trendPeak(series), cpu_series: series,
    });
    if (r.cpu >= 85) {
      attention.push({
        sev: 'warn', category: 'capacity',
        title: `${d.name} CPU is high (${Math.round(r.cpu)}%)`,
        body: 'Sustained high CPU can drop management responsiveness and routing throughput.',
        action: 'View device', path: `/devices/${d.id}`,
      });
    }
    if (memPct >= 90) {
      attention.push({
        sev: 'warn', category: 'capacity',
        title: `${d.name} memory is high (${memPct}%)`,
        body: 'Low free memory risks instability; check for leaks or oversized tables.',
        action: 'View device', path: `/devices/${d.id}`,
      });
    }
  }

  // Backups
  for (const b of missingBackup) {
    attention.push({
      sev: 'warn', category: 'backups',
      title: `${b.name} has no recent backup`,
      body: !b.last_backup
        ? 'No backup has ever been taken.'
        : b.config_checked_at && new Date(b.config_checked_at).getTime() > new Date(b.last_backup).getTime()
          ? `Last backup ${timeAgo(b.last_backup)}; the configuration was last checked ${timeAgo(b.config_checked_at)}.`
          : `Last backup ${timeAgo(b.last_backup)}.`,
      action: 'Back up', path: '/backups',
    });
  }

  // Reliability — recent outages (device still online now, but flapped)
  for (const o of recentOutages) {
    const dev = devices.find(d => d.id === o.device_id);
    if (dev && dev.status === 'offline') continue; // already covered by the offline item
    if (dev?.intermittent) continue; // its outages are expected (#672)
    attention.push({
      sev: 'info', category: 'reliability',
      title: `${o.name} had ${o.outages} outage${Number(o.outages) !== 1 ? 's' : ''} this week`,
      body: 'Recent connectivity flapping — worth checking power, uplink, or PoE.',
      action: 'View device', path: `/devices/${o.device_id}`,
      resetOutagesDeviceId: o.device_id,
    });
  }

  // Ports with bad frames or link drops in the last hour (#249). Red when over
  // the alert thresholds, yellow when errors are still arriving below them.
  const portErrors = await portErrorSummaries(devices.map((d) => d.id)).catch(() => new Map());
  for (const d of devices) {
    const ports = (portErrors.get(d.id) ?? []).filter((p: PortErrorSummary) => p.state);
    if (ports.length === 0) continue;
    const bad = ports.filter((p: PortErrorSummary) => p.state === 'alert');
    const list = (bad.length ? bad : ports).slice(0, 4).map((p: PortErrorSummary) =>
      p.flapping && p.rate_per_min === 0
        ? `${p.interface} (down ${p.hour.link_downs}× this hour)`
        : `${p.interface} (${p.rate_per_min}/min${p.hour.link_downs ? `, down ${p.hour.link_downs}×` : ''})`);
    const more = (bad.length ? bad : ports).length - list.length;
    attention.push({
      sev: bad.length ? 'error' : 'warn', category: 'reliability',
      title: bad.length
        ? `${d.name}: ${bad.length} port${bad.length !== 1 ? 's' : ''} with errors or flapping`
        : `${d.name}: errors on ${ports.length} port${ports.length !== 1 ? 's' : ''}`,
      body: `${list.join(', ')}${more > 0 ? ` and ${more} more` : ''}. Bad frames on a link that stays up usually mean a failing optic or cable.`,
      action: 'View ports', path: `/devices/${d.id}?tab=ports`,
    });
  }

  // Optics well below their usual light level, or running hot.
  const optics = await opticStatuses(devices.map((d) => d.id)).catch(() => new Map());
  for (const d of devices) {
    const flagged = (optics.get(d.id) ?? []).filter((o: OpticStatus) => o.state);
    if (flagged.length === 0) continue;
    const bad = flagged.filter((o: OpticStatus) => o.state === 'alert');
    const shown = (bad.length ? bad : flagged);
    attention.push({
      sev: bad.length ? 'error' : 'warn', category: 'reliability',
      title: `${d.name}: optic${shown.length !== 1 ? 's' : ''} to check on ${shown.map((o: OpticStatus) => o.interface).slice(0, 3).join(', ')}${shown.length > 3 ? ` and ${shown.length - 3} more` : ''}`,
      body: `${shown.slice(0, 3).map((o: OpticStatus) => `${o.interface}: ${o.reason}`).join('; ')}.`
        + (shown.some((o: OpticStatus) => /light/.test(o.reason ?? '')) ? ' A light level on the move is often a dirty or damaged connector, a damaged fibre or an ageing optic.' : '')
        + (shown.some((o: OpticStatus) => /°C/.test(o.reason ?? '')) ? ' A hot module needs better airflow.' : ''),
      action: 'View ports', path: `/devices/${d.id}?tab=ports`,
    });
  }

  // DHCP pools nearly full (#156): clients would connect and get no address.
  const pools = await query<{ device_id: number; name: string; size: number | null; used: number }>(
    `SELECT device_id, name, size, used FROM dhcp_pool_usage WHERE device_id = ANY($1::int[])`, [devices.map((d) => d.id)]).catch(() => []);
  for (const p of pools) {
    const st = poolState(p.used, p.size);
    if (!st || !p.size) continue;
    const dev = devices.find((d) => d.id === p.device_id);
    attention.push({
      sev: st === 'full' ? 'error' : 'warn', category: 'reliability',
      title: `${dev?.name ?? 'A device'}: address pool "${p.name}" is ${Math.round((p.used / p.size) * 100)}% used`,
      body: `${p.used} of ${p.size} addresses handed out. When it runs out, new clients connect but get no address; widen the range or shorten the lease time.`,
      action: 'Open DHCP', path: '/network-services/dhcp',
    });
  }

  // WiFi — weak clients
  const weakCount = parseInt(weakWifi[0]?.count || '0', 10);
  if (weakCount > 0) {
    attention.push({
      sev: 'warn', category: 'wifi',
      title: `${weakCount} wireless client${weakCount !== 1 ? 's' : ''} on weak signal`,
      body: 'Clients connected below −75 dBm — likely coverage gaps or far-roaming devices.',
      action: 'Open Wireless', path: '/wireless',
    });
  }

  // WiFi — co-channel overlap: radios on the same channel at the same location
  // (a controller, or a site's standalone APs), as Channel Usage shows them.
  // Counting by frequency across the fleet included a controller's copies of
  // its CAPs' radios, and radios at different sites (#365).
  const shared = coChannel.radios.filter((r) => r.clashes.some((c) => c.kind === 'co-channel'));
  if (shared.length > 0) {
    const chans = [...new Set(shared.map((r) => r.channel ?? freqToChannel(r.frequency)).filter(Boolean))];
    const where = [...new Set(shared.map((r) => coChannel.locations.find((l) => l.key === r.location_key)?.name).filter(Boolean))];
    const count = chans.length || shared.length;
    attention.push({
      sev: 'warn', category: 'wifi',
      title: `Co-channel overlap on ${count} channel${count !== 1 ? 's' : ''}`,
      body: `Multiple radios share channel${chans.length !== 1 ? 's' : ''}${chans.length ? ` ${chans.join(', ')}` : ''}`
        + `${where.length ? ` (${where.join(', ')})` : ''}. Overlapping cells reduce airtime — re-plan channels.`,
      action: 'Open Wireless', path: '/wireless',
    });
  }

  // WiFi — high TX retries
  // retries comes from Influx across the whole fleet; keep only radios on
  // devices in this site.
  const scopedIds = new Set(devices.map((d) => String(d.id)));
  const badRetries = retries.filter(r => r.pct >= 15 && scopedIds.has(r.device_id));
  for (const r of badRetries) {
    attention.push({
      sev: 'warn', category: 'wifi',
      title: `High TX retries on ${r.device_name} (${r.interface})`,
      body: `${r.pct.toFixed(0)}% transmit retries — interference or weak clients on this radio.`,
      action: 'Open Wireless', path: '/wireless',
    });
  }

  // Recent error events
  const errCount = parseInt(eventCounts[0]?.errors || '0', 10);
  if (errCount > 0) {
    attention.push({
      sev: 'info', category: 'events',
      title: `${errCount} error-level event${errCount !== 1 ? 's' : ''} in the last 24h`,
      body: 'Recent error logs across the fleet may need a look.',
      action: 'Open Events', path: '/events',
    });
  }

  // Rogue APs — evil twins broadcasting our SSIDs from foreign hardware
  try {
    const { classifyLatestScans } = await import('../services/rogueScan');
    const { rogues } = await classifyLatestScans(siteId);
    for (const r of rogues) {
      attention.push(r.reason === 'bssid' ? {
        sev: 'error', category: 'security',
        title: `Our access point address ${r.bssid} heard on the wrong channel`,
        body: `${r.bssid} is one of our radios, but ${r.seenBy} heard it at ${r.signal} dBm on a channel that radio isn't using — possibly a spoofed copy of our AP.`,
        action: 'Open Wireless', path: '/wireless',
      } : {
        sev: 'error', category: 'security',
        title: `Rogue AP broadcasting "${r.ssid}"`,
        body: `Foreign BSSID ${r.bssid}${r.vendor ? ` (${r.vendor})` : ''} at ${r.signal} dBm, seen by ${r.seenBy} — possible evil twin.`,
        action: 'Open Wireless', path: '/wireless',
      });
    }
  } catch { /* scan data unavailable */ }

  // Config Health — configurations RouterOS accepted but that do not work. These
  // are latent: nothing alerts on them because the device reports no error, so the
  // dashboard is where they surface. Grouped per device to avoid flooding the feed.
  try {
    const findings = await query<{
      device_id: number; name: string; severity: string; title: string; rule: string; count: string;
    }>(`
      SELECT f.device_id, d.name, f.severity, f.title, f.rule,
             COUNT(*) OVER (PARTITION BY f.device_id, f.severity) AS count
      FROM device_config_findings f
      JOIN devices d ON d.id = f.device_id
      WHERE f.severity IN ('critical', 'warning')
        ${siteScopeByDevice(siteId, 'f.device_id') ? `AND ${siteScopeByDevice(siteId, 'f.device_id')}` : ''}
      ORDER BY f.device_id, CASE f.severity WHEN 'critical' THEN 0 ELSE 1 END, f.rule`);

    const seen = new Set<string>();
    for (const f of findings) {
      const key = `${f.device_id}:${f.severity}`;
      if (seen.has(key)) continue;      // one item per device+severity, naming the first
      seen.add(key);
      const extra = parseInt(f.count, 10) - 1;
      attention.push({
        sev: f.severity === 'critical' ? 'error' : 'warn',
        category: 'config',
        title: `${f.name}: ${f.title}`,
        body: (f.rule.startsWith('device-mode')
          ? 'RouterOS device-mode restricts what can be done on this device.'
          : 'RouterOS accepted this configuration without complaint.')
          + (extra > 0 ? ` ${extra} more ${f.severity} finding${extra !== 1 ? 's' : ''} on this device.` : ''),
        action: 'Open Config Health', path: `/devices/${f.device_id}?tab=security`,
      });
    }
  } catch { /* findings table unavailable */ }

  // Certificates at or past expiry (#143).
  //
  // Email alerting covers the moment it crosses the threshold; this covers
  // everyone who does not have alerts configured, and the case where the mail
  // was read and forgotten. An expired certificate does not heal on its own.
  try {
    const certFilter = siteScopeByDevice(siteId, 'c.device_id');
    const certs = await query<{
      device_id: number; device_name: string; name: string; common_name: string | null;
      is_authority: boolean; invalid_after: string; invalid_before: string | null;
    }>(`
      SELECT c.device_id, d.name AS device_name, c.name, c.common_name, c.is_authority,
             c.invalid_after, c.invalid_before
        FROM device_certificates c JOIN devices d ON d.id = c.device_id
       WHERE c.invalid_after IS NOT NULL
         ${certFilter ? `AND ${certFilter}` : ''}`);

    const rule = await alertService.getRule('cert_expiry').catch(() => null);
    const warnDays = rule?.threshold ?? 14;
    const now = new Date();

    for (const c of certs) {
      const verdict = certExpiryState(c.invalid_after, now, warnDays, c.invalid_before);
      if (!needsAttention(verdict)) continue;
      attention.push({
        sev: verdict.state === 'expired' ? 'error' : 'warn',
        category: 'security',
        title: `${c.device_name}: ${describeCert(c, verdict)}`,
        body: verdict.state === 'expired'
          ? 'Anything relying on it is already failing, and will keep failing until it is replaced.'
          : `Expires ${new Date(c.invalid_after).toISOString().slice(0, 10)}. `
            + 'Renewing before it lapses avoids the outage rather than explaining it.',
        action: 'View device', path: `/devices/${c.device_id}`,
      });
    }
  } catch { /* device_certificates unavailable */ }

  // Spanning tree — what the fleet view can see and a single device cannot.
  //
  // A managed switch following a root nobody has added means part of the layer-2
  // topology is decided by equipment outside this tool. That is not necessarily
  // wrong, but it is worth knowing: a topology change there reconverges our
  // network, and we cannot see why.
  try {
    const stpBridges = await query<{
      device_id: number; name: string; bridge_name: string; bridge_id: string | null;
      root_bridge: boolean | null; root_bridge_id: string | null;
      root_port: string | null; root_path_cost: number | null;
    }>(`
      SELECT b.device_id, d.name, b.bridge_name, b.bridge_id, b.root_bridge,
             b.root_bridge_id, b.root_port, b.root_path_cost
        FROM device_bridges b JOIN devices d ON d.id = b.device_id
       ${siteScopeByDevice(siteId, 'b.device_id') ? `WHERE ${siteScopeByDevice(siteId, 'b.device_id')}` : ''}`);

    const owned = new Set(
      stpBridges.map((b) => (b.bridge_id || '').trim().toLowerCase()).filter(Boolean)
    );
    const external = new Map<string, string[]>();
    for (const b of stpBridges) {
      const rootId = (b.root_bridge_id || '').trim().toLowerCase();
      if (!rootId || b.root_bridge === true || owned.has(rootId)) continue;
      if (!external.has(b.root_bridge_id!)) external.set(b.root_bridge_id!, []);
      external.get(b.root_bridge_id!)!.push(b.name);
    }
    // Name it where discovery saw it: a neighbour whose MAC fits the root's bridge id (#260).
    // Only what this view's own devices heard: a name can come from another site's.
    const heardBy = siteScopeByDevice(siteId, 'from_device_id');
    const seenNeighbours = external.size
      ? await query<{ neighbor_mac: string | null; neighbor_identity: string | null }>(
        `SELECT DISTINCT neighbor_mac, neighbor_identity FROM topology_links
          WHERE neighbor_mac IS NOT NULL ${heardBy ? `AND ${heardBy}` : ''}`).catch(() => [])
      : [];
    for (const [rootId, names] of external) {
      const devices = [...new Set(names)].sort();
      const named = stpDomains([{ device_id: -1, bridge_name: '', bridge_id: null, root_bridge: false, root_bridge_id: rootId, root_port: null, root_path_cost: null }],
        seenNeighbours.map((n) => ({ from_device_id: null, to_device_id: null, neighbor_mac: n.neighbor_mac, neighbor_identity: n.neighbor_identity })))[0]?.guessedName;
      attention.push({
        sev: 'info', category: 'topology',
        title: `Spanning-tree root ${rootId}${named ? ` (probably ${named})` : ''} is not a managed device`,
        body:
          `${devices.join(', ')} ${devices.length === 1 ? 'follows' : 'follow'} a root bridge ` +
          `that no device here owns. Layer-2 decisions for that segment — which links forward ` +
          `and which are blocked — are being made by equipment this tool cannot see. Adding it ` +
          `would complete the topology.`,
        action: 'Open Topology', path: '/topology',
      });
    }
  } catch { /* device_bridges unavailable */ }

  timer.mark('checks');

  // Baseline anomalies (client counts, CPU, error bursts)
  const anomalies = await detectAnomalies(siteId);
  for (const a of anomalies) attention.push(a);
  timer.mark('anomalies');

  // Dismissals (#102). Expired rows are cleared on read, so a dismissal lapses
  // without needing a scheduled job, and an item still true when it lapses simply
  // reappears — which is the intended behaviour of "remind me later".
  await query(`DELETE FROM insight_dismissals WHERE expires_at < NOW()`).catch(() => []);
  const dismissed = new Set(
    (await query<{ fingerprint: string }>(`SELECT fingerprint FROM insight_dismissals`)
      .catch(() => [])).map((r) => r.fingerprint)
  );

  for (const item of attention) item.fingerprint = fingerprintOf(item, siteId);
  const visible = attention.filter((i) => !dismissed.has(i.fingerprint!));

  // Severity ordering: error → warn → info
  const sevRank: Record<Sev, number> = { error: 0, warn: 1, info: 2 };
  visible.sort((a, b) => sevRank[a.sev] - sevRank[b.sev]);

  // Activity feed — recent config changes, user actions, and notable events
  const activity = await buildActivity(siteId);
  timer.mark('activity');

  res.setHeader('Server-Timing', timer.header());
  res.json({ attention: visible, dismissedCount: attention.length - visible.length, capacity, activity });
});

/**
 * POST /api/operations/insights/dismiss — hide one item for a while.
 *
 * Time-boxed on purpose. "Handled" and "not now" look the same to the code, and an
 * item that is genuinely resolved stops being generated anyway — so a dismissal that
 * never lapsed would only ever hide things that are still true.
 */
router.post('/insights/dismiss', requireWrite, fleetOnly, async (req, res) => {
  const { fingerprint, category, title, hours } = req.body as
    { fingerprint?: string; category?: string; title?: string; hours?: number };
  if (!fingerprint) return res.status(400).json({ error: 'fingerprint is required' });

  const h = Math.min(720, Math.max(1, Number(hours) || 24));
  await query(
    `INSERT INTO insight_dismissals (fingerprint, category, title, dismissed_by, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + ($5 || ' hours')::interval)
     ON CONFLICT (fingerprint) DO UPDATE SET
       expires_at = EXCLUDED.expires_at, dismissed_at = NOW(), dismissed_by = EXCLUDED.dismissed_by`,
    [fingerprint.slice(0, 160), category ?? null, title ?? null,
     (req as unknown as { user?: { username?: string } }).user?.username ?? null, String(h)]
  );
  res.status(201).json({ fingerprint, hours: h });
});

/** GET /api/operations/insights/dismissed — what is currently hidden, and until when. */
router.get('/insights/dismissed', async (req, res) => {
  await query(`DELETE FROM insight_dismissals WHERE expires_at < NOW()`).catch(() => []);
  // A site-scoped account sees only dismissals made in its own view, not other
  // sites' findings by title.
  if (req.user?.siteRoles) {
    res.json(await query(
      `SELECT * FROM insight_dismissals WHERE fingerprint LIKE $1 ORDER BY expires_at ASC`,
      [`${scopeKey(activeSite(req))}|%`]));
    return;
  }
  res.json(await query(`SELECT * FROM insight_dismissals ORDER BY expires_at ASC`));
});

/** DELETE — bring an item back before its dismissal lapses. */
router.delete('/insights/dismiss/:fingerprint', requireWrite, fleetOnly, async (req, res) => {
  await query(`DELETE FROM insight_dismissals WHERE fingerprint = $1`, [req.params.fingerprint]);
  res.status(204).end();
});

// ─── Baseline anomaly detection ────────────────────────────────────────────────
// Mist-style "this is unusual for you" insights: compare the last 30 minutes
// against the same-hour-of-day baseline over the past 14 days (per device) and
// flag deviations of ≥ 2.5 standard deviations. Conservative thresholds — an
// insight should mean something.

/** Values by device id. An unreadable Influx gives an empty map, or with `strict` throws. */
async function influxGroupValues(flux: string, strict = false): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const api = getQueryApi();
    await new Promise<void>((resolve, reject) => {
      api.queryRows(flux, {
        next(row, tableMeta) {
          const o = tableMeta.toObject(row) as Record<string, unknown>;
          const id = String(o['device_id'] || '');
          if (id) out.set(id, Number(o['_value']) || 0);
        },
        error: reject,
        complete: resolve,
      });
    });
  } catch (err) {
    if (strict) throw err;
    /* influx unavailable */
  }
  return out;
}

type Baseline = { mean: Map<string, number>; std: Map<string, number> };
/** Per measurement, field and hour of day; an hour's baseline is refreshed twice within it. */
const baselineCache = new SwrCache<Baseline>({ freshMs: 30 * 60_000, staleMs: 60 * 60_000 });

/**
 * This hour's 14-day baseline. When the hour turns, the last hour's stands in
 * while the new one loads in the background, so no request waits for it; with
 * neither cached (just after start-up), the request waits once.
 */
async function baselineFor(metric: string, hour: number, load: () => Promise<Baseline>): Promise<Baseline> {
  const empty: Baseline = { mean: new Map(), std: new Map() };
  const previous = baselineCache.peek(`${metric}|${(hour + 23) % 24}`);
  const key = `${metric}|${hour}`;
  try {
    return await (previous ? baselineCache.getOr(key, load, previous) : baselineCache.get(key, load));
  } catch {
    return empty;
  }
}

async function detectAnomalies(siteId: SiteScope): Promise<AttentionItem[]> {
  const items: AttentionItem[] = [];
  const hour = new Date().getUTCHours();
  const nameById = new Map<string, { id: number; name: string }>();
  const devFilter = siteScopeDevices(siteId);
  // Influx series are matched back to this map by device id, so scoping the map
  // scopes the metric anomalies too -- an unknown id is skipped.
  const devices = await query<{ id: number; name: string }>(
    `SELECT id, name FROM devices ${devFilter ? `WHERE ${devFilter}` : ''}`
  );
  for (const d of devices) nameById.set(String(d.id), d);

  const metric = async (measurement: string, field: string) => {
    const base = `
      from(bucket: "${bucket}")
        |> range(start: -14d)
        |> filter(fn: (r) => r["_measurement"] == ${fluxString(String(measurement))})
        |> filter(fn: (r) => r["_field"] == ${fluxString(String(field))})
        |> hourSelection(start: ${hour}, stop: ${hour})
        |> group(columns: ["device_id"])`;
    // The baseline is 14 days of this hour, the slowest query on the
    // dashboard by far, and it changes only when the hour does: cached per
    // hour, shared by every site (#368). Only the last 30 minutes run live.
    const [cur, baseline] = await Promise.all([
      influxGroupValues(`
        from(bucket: "${bucket}")
          |> range(start: -30m)
          |> filter(fn: (r) => r["_measurement"] == ${fluxString(String(measurement))})
          |> filter(fn: (r) => r["_field"] == ${fluxString(String(field))})
          |> group(columns: ["device_id"])
          |> mean()`),
      baselineFor(`${measurement}|${field}`, hour, async () => {
        const [mean, std] = await Promise.all([
          influxGroupValues(`${base}\n  |> mean()`, true),
          influxGroupValues(`${base}\n  |> stddev()`, true),
        ]);
        return { mean, std };
      }),
    ]);
    return { cur, mean: baseline.mean, std: baseline.std };
  };

  // Both metrics at once.
  const [cc, cpu] = await Promise.all([
    metric('client_counts', 'total_clients'),
    metric('device_resources', 'cpu_load'),
  ]);

  // Client-count deviations (device dropped clients / unusual surge)
  for (const [id, current] of cc.cur) {
    const m = cc.mean.get(id), s = cc.std.get(id);
    const dev = nameById.get(id);
    if (!dev || m === undefined || s === undefined || s < 1) continue;
    const z = (current - m) / s;
    if (Math.abs(z) >= 2.5 && Math.abs(current - m) >= 5) {
      items.push({
        sev: 'warn', category: 'anomaly',
        title: `Client count on ${dev.name} is unusually ${z < 0 ? 'low' : 'high'}`,
        body: `${Math.round(current)} clients now vs ~${Math.round(m)} typical for this hour (14-day baseline).`,
        action: 'View device', path: `/devices/${dev.id}`,
      });
    }
  }

  // Sustained CPU deviations (only flag high — idle is not a problem)
  for (const [id, current] of cpu.cur) {
    const m = cpu.mean.get(id), s = cpu.std.get(id);
    const dev = nameById.get(id);
    if (!dev || m === undefined || s === undefined || s < 1) continue;
    const z = (current - m) / s;
    if (z >= 2.5 && current >= 50) {
      items.push({
        sev: 'warn', category: 'anomaly',
        title: `CPU on ${dev.name} is far above its baseline`,
        body: `${Math.round(current)}% for the last 30m vs ~${Math.round(m)}% typical for this hour.`,
        action: 'View device', path: `/devices/${dev.id}`,
      });
    }
  }

  // Error-log bursts (Postgres, hourly rate vs 7-day average)
  const bursts = await query<{ device_id: number; name: string; cur: string; avg_hourly: string }>(`
    WITH cur AS (
      SELECT device_id, COUNT(*) AS n FROM events
      WHERE severity = 'error' AND event_time > NOW() - INTERVAL '1 hour'
        ${siteScopeByNullableDevice(siteId, 'device_id') ? `AND ${siteScopeByNullableDevice(siteId, 'device_id')}` : ''}
      GROUP BY device_id
    ), hist AS (
      SELECT device_id, COUNT(*) / 168.0 AS avg_hourly FROM events
      WHERE severity = 'error' AND event_time > NOW() - INTERVAL '7 days'
      GROUP BY device_id
    )
    SELECT c.device_id, d.name, c.n AS cur, COALESCE(h.avg_hourly, 0) AS avg_hourly
    FROM cur c JOIN devices d ON d.id = c.device_id
    LEFT JOIN hist h ON h.device_id = c.device_id
    WHERE c.n >= 10 AND c.n > 5 * GREATEST(COALESCE(h.avg_hourly, 0), 0.5)`);
  for (const b of bursts) {
    items.push({
      sev: 'warn', category: 'anomaly',
      title: `Error-log burst on ${b.name}`,
      body: `${b.cur} error entries in the last hour (typically ~${Number(b.avg_hourly).toFixed(1)}/h).`,
      action: 'Open Events', path: '/events',
    });
  }

  return items;
}

// Recent activity merged from config snapshots, audit log, and events.
//
// When a site is selected the audit log is left out entirely. Audit rows record
// who did what to the install -- they carry no device and so belong to no site,
// and repeating "admin changed a setting" into every site would misattribute it.
// Device-scoped history (config changes, events) is filtered normally.
async function buildActivity(siteId: SiteScope) {
  const cfgFilter = siteScopeByDevice(siteId, 'dc.device_id');
  const evtFilter = siteScopeByNullableDevice(siteId, 'e.device_id');
  const [configs, audits, events] = await Promise.all([
    query<{ at: string; name: string; summary: string | null }>(`
      SELECT dc.collected_at AS at, d.name, dc.change_summary AS summary
      FROM device_configs dc JOIN devices d ON d.id = dc.device_id
      WHERE dc.change_summary IS NOT NULL AND dc.change_summary != ''
        ${cfgFilter ? `AND ${cfgFilter}` : ''}
      ORDER BY dc.collected_at DESC LIMIT 8`),
    siteId !== null ? Promise.resolve([]) :
    query<{ at: string; username: string | null; method: string; summary: string | null }>(`
      SELECT created_at AS at, username, method, summary
      FROM audit_log
      WHERE method <> 'GET' AND status_code < 400
        AND path NOT ILIKE '%login%' AND path NOT ILIKE '%logout%' AND path NOT ILIKE '%/auth/%'
      ORDER BY created_at DESC LIMIT 8`),
    query<{ at: string; severity: string; message: string; name: string | null }>(`
      SELECT e.event_time AS at, e.severity, e.message, d.name
      FROM events e LEFT JOIN devices d ON d.id = e.device_id
      WHERE e.severity IN ('error', 'warning')
        ${evtFilter ? `AND ${evtFilter}` : ''}
      ORDER BY e.event_time DESC LIMIT 8`),
  ]);

  type Act = { at: string; kind: 'config' | 'audit' | 'alert'; sev?: string; title: string; sub: string };
  const items: Act[] = [];
  for (const c of configs) items.push({ at: c.at, kind: 'config', title: c.summary || 'Configuration changed', sub: c.name });
  for (const a of audits) items.push({ at: a.at, kind: 'audit', title: a.summary || `${a.method} request`, sub: a.username || 'system' });
  for (const e of events) items.push({ at: e.at, kind: 'alert', sev: e.severity, title: e.message, sub: e.name || 'fleet' });
  items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return items.slice(0, 14);
}

// POST /api/operations/backup-all — back up every online device, a few at a
// time (Settings, "Backups at Once"). Answers when all are done, or at once
// with a run to follow when the body has `background: true`: with a low limit
// a large fleet takes longer than a browser or proxy waits.
router.post('/backup-all', requireWrite, async (req, res) => {
  // Scoped to the active site. A bulk action that silently spans customers is
  // exactly the blast radius the bulk-command guards exist to contain (#130).
  const siteFilter = siteScopeDevices(writableScope(req));
  const devices = await query<DeviceRow>(
    `SELECT * FROM devices WHERE status = 'online'
       ${siteFilter ? `AND ${siteFilter}` : ''}`
  );
  const backup = (d: DeviceRow) => {
    const dev: BackupDevice = {
      id: d.id, name: d.name, ip_address: d.ip_address,
      ssh_port: d.ssh_port ?? 22, ssh_username: d.ssh_username,
      ssh_password_encrypted: d.ssh_password_encrypted,
      api_username: d.api_username, api_password_encrypted: d.api_password_encrypted,
      jump_host_id: routeOf(d),
    };
    return backupService.createBackup(dev, 'Operations: backup all');
  };
  if (req.body?.background === true) {
    return res.status(202).json(startFleetBackup(devices, backup, req.user?.userId));
  }
  return res.json({ total: devices.length, results: await backupFleet(devices, backup) });
});

// GET /api/operations/backup-all/:runId — how far a background run is, for whoever started it.
router.get('/backup-all/:runId', async (req, res) => {
  const run = fleetBackupRun(req.params.runId, req.user?.userId);
  if (!run) return res.status(404).json({ error: "This backup run isn't known any more. MikroMan may have restarted; check the Backups page." });
  return res.json(run);
});

// GET /api/operations/security-posture — every online device's hardening score,
// for the dashboard (#302). Read through the live cache: the dashboard used to
// ask each device separately, opening a connection to every one.
router.get('/security-posture', async (req, res) => {
  const scope = siteScopeDevices(activeSite(req));
  const devices = await query<PostureDevice>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only ${scope ? `AND ${scope}` : ''} ORDER BY name`);
  const live = await liveForDevices('posture', devices as unknown as DeviceRow[], (c, d) => securityPosture(c, d as unknown as PostureDevice),
    { maxAgeMs: 15 * 60_000, refresh: req.query.refresh === '1', waitMs: 3000 });
  // The update findings come from the device row, not the device, so they are
  // rebuilt from it here: the cached copy can be from before an upgrade (#371).
  const supp = await query<Suppression>(`SELECT check_id, device_id, reason FROM security_check_suppressions`).catch(() => []);
  // So do the CVE findings, from the stored vulnerability list.
  const cves = await cveMatchesByDevice(devices.map((d) => d.id));
  res.json({
    // Every device in view: one not read yet, or that couldn't be, comes with
    // no score and its error, so the Security page can say which (#302).
    devices: devices.map((d) => {
      const e = live.get(d.id)!;
      const current = e.data ? withCurrentUpdates(e.data.checks, d, supp, cves.get(d.id) ?? []) : null;
      return current
        ? { id: d.id, name: d.name, ip_address: d.ip_address, device_type: d.device_type, score: current.score, checks: current.checks, fetched_at: e.fetchedAt, error: null }
        : { id: d.id, name: d.name, ip_address: d.ip_address, device_type: d.device_type, score: null, checks: [], fetched_at: null, error: e.error ?? (e.refreshing ? 'Reading now' : null) };
    }),
    refreshing: [...live.values()].filter((e) => e.refreshing).length,
  });
});

// POST /api/operations/sync-all — pull latest config/state from every online device
router.post('/sync-all', requireWrite, async (req, res) => {
  // Scoped to the active site. A bulk action that silently spans customers is
  // exactly the blast radius the bulk-command guards exist to contain (#130).
  const siteFilter = siteScopeDevices(writableScope(req));
  const devices = await query<DeviceRow>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only AND NOT force_add_pending
       ${siteFilter ? `AND ${siteFilter}` : ''}`
  );
  // Bounded like backup-all (J10): sync-all used to open a session to every
  // device at once through a 20-connection database pool.
  const settled = await settleWithConcurrency(devices, FLEET_ACTION_CONCURRENCY, async (d) => {
    const c = new DeviceCollector(d);
    try { await c.connect(); await c.collectAll(); }
    finally { c.disconnect(); }
  });
  res.json({
    total: devices.length,
    results: settled.map((s, i) => ({
      id: devices[i].id,
      name: devices[i].name,
      ok: s.status === 'fulfilled',
      error: s.status === 'rejected' ? (s.reason as Error)?.message : undefined,
    })),
  });
});

// ─── helpers ──────────────────────────────────────────────────────────────────

function timeAgo(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

function freqToChannel(freq: number): number | null {
  if (freq >= 2400 && freq < 2500) return freq === 2484 ? 14 : Math.round((freq - 2407) / 5);
  if (freq >= 4900 && freq < 5925) return Math.round((freq - 5000) / 5);
  if (freq >= 5925 && freq <= 7125) return Math.round((freq - 5950) / 5);
  return null;
}

export default router;
