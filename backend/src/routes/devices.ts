import { PartialApplyError, applySteps, isPartialApply, stepFailure } from '../services/changeGuard/partialApply';
import { resolveAuth } from '../services/sshExec';
import { sshKeyFromBody } from '../utils/sshKeyInput';
import { readSshInfo, refreshOverSsh, promoteToApi, type SshOnlyDevice } from '../services/sshOnly';
import { checkApi, recordApiCheck } from '../services/apiCheck';
import { describeSshFailure } from '../utils/sshOnly';
import net from 'net';
import { Router, Request, Response } from 'express';
import { parseRevertAt, readPortState, armPortRevert } from '../services/TimedChangeService';
import type { PortVlanState } from '../utils/timedPortRevert';
import { deviceSiteAccess, deviceIdParam, devicesDenied, roleOnDevice, roleAtLeast, strictId, writableSiteIds } from '../utils/siteAccess';
import { bulkUpdateCredentials } from '../services/bulkCredentials';
import { changeDevicePasswords } from '../services/devicePassword';
import { devicePasswordProblem } from '../utils/devicePassword';
import { deviceSettings } from '../services/pollSettings';
import { validateOverrides } from '../utils/pollOverrides';
import { devicePins, pendingIdentityChanges, trustNewIdentity, IDENTITY_KINDS } from '../services/identityPins';
import { enableApiSsl, type ApiSslDevice } from '../services/apiSsl';
import { enableWwwSsl } from '../services/wwwSsl';
import { plainSignIns } from '../utils/plainWeb';
import { deviceWriteLock, deviceIdFromPath, detachHeldLock } from '../services/changeGuard/deviceLock';
import { rosInstallStarted } from '../services/rosChanges';
import { answerWithTask, answerTaskStatus } from '../services/deviceTasks';
import { permissionProblem } from '../utils/devicePermission';
import { randomUUID } from 'crypto';
import { Client as SshClient } from 'ssh2';
import { query, queryOne } from '../config/database';
import { requireAuth, requireWrite, requireAdmin, requireSiteAdmin, isSiteScoped } from '../middleware/auth';
import { maskSecretsForReadOnly } from '../utils/redactSecrets';
import { encrypt, decrypt } from '../utils/crypto';
import { RouterOSClient, isNoSuchCommand } from '../services/mikrotik/RouterOSClient';
import { addTestLogin, removeTestLogin } from '../services/bandwidthTestLogin';
import { usesApiTls, managementService, parseApiTls, checkPort } from '../utils/apiTls';
import { planBridgePortMove, addressesOnPorts, bridgeDeleteRefusal } from '../utils/bridgePortMove';
import { DeviceCollector, DeviceRow } from '../services/mikrotik/DeviceCollector';
import { PollerService } from '../services/PollerService';
import { createDeviceFromBody, loadCredentialPreset, type CreateDeviceInput } from '../services/deviceCreation';
import { chooseJumpHost, routeOf, sshRoute } from '../services/jumpHosts';
import { parsePort } from '../utils/parsePort';
import { safeConnectionError } from '../utils/safeClientError';
import { normalizeDeviceAddress, reconcileAddressPort } from '../utils/deviceAddress';
import { withSafeApply, probeCapability, probeUndoCapability, GuardRequiredError, type GuardDevice } from '../services/changeGuard/ChangeGuard';
import { captureSnapshot, resolveManagementPath, managerIpFromConntrack, type DeviceSnapshot } from '../services/changeGuard/pathModel';
import { readApiConnections } from '../services/changeGuard/targetedReads';
import { planPreset, topAnchor, bfDefaults, QUICK_PRESETS, type QuickOptions, type QuickPreset, type IfaceRef } from '../utils/firewallPresets';
import { parseBulkRequest, planBulk } from '../utils/firewallBulk';
import { portTagChange } from '../utils/portTags';
import { managerAddressFromActive } from '../utils/logNoise';
import { messagesFrom, SMS_ID } from '../utils/lteSms';
import { readRules, analyseRules, routesByTable, parseRuleInput } from '../utils/routingRules';
import {
  readQueueTree, planQueueTreeEntry, entryAsInput, attachmentOf, descendantsOf, describeEntry,
  type QueueTreeEntry, type QueueTreeInput,
} from '../utils/queueTree';
import { tagOf, withTag, tagsIn, tagParams, planTags, freshTagParams } from '../utils/ruleTags';
import {
  parseZoneInput, compileZones, planApply, planMembers, zoneEligibility, zoneDrift, zoneRulesOutdated, unzoned, unzonedWarnings, pairKey, zoneHosts, planHostLists, interfaceZones,
  ROUTER, BUILTIN_LISTS, FORWARD_SERVICES, ROUTER_SERVICES, type ZoneConfig, type CompiledRule,
} from '../utils/zoneFirewall';
import { previewContext } from '../utils/previewContext';
import { analyzeChange, type PlannedChange } from '../services/changeGuard/analyzeChange';
import { runConfigHealth } from '../services/changeGuard/configHealth';
import { fixFor, mlagPeerFix, noFixReason, wifiFixSettings } from '../utils/configHealthFixes';
import { expandVlanIds } from '../utils/vlan';
import { isMultiVlanSpec } from '../utils/vlan';
import { bondMemberIn, bondMemberRefusal, type BondRow } from '../utils/bondMembers';
import { redis } from '../config/redis';
import { enqueueBulkAddJob, getBulkAddJobState } from '../services/DeviceBulkAddWorker';
import { logSafe } from '../utils/logSafe';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import { updateAvailable } from '../utils/rosVersion';
import { withMirrorUpdate } from '../utils/firmwareMirror';
import { mirrorVersions } from '../services/firmwareMirror';
import { DEVICE_BASE_COLUMNS } from '../services/deviceColumns';
import { withEffectiveLocation } from '../services/deviceLocation';
import { SSH_TARGET_COLS } from '../services/SshKeyService';
import { classifyKeyTarget } from '../utils/sshKeyCredentials';
import type { HealthIssue } from '../utils/deviceHealth';
import { runHealthCheck } from '../services/healthCheck';
import { buildSegments, summarise, summariseBands } from '../utils/lteDwell';
import { siteScopeDevices, siteScopeByDevice, siteList, andSite } from '../utils/siteScope';
import { inSubnets } from '../utils/siteSubnets';
import { mayUseRemoteSites } from '../utils/remoteSiteAccess';
import { activeSite, targetSite } from '../middleware/site';
import { resolveSiteChoice } from '../services/deviceSite';
import { removeDevice, RemoteSiteHubError } from '../services/deviceRemoval';
import { romonSettingFor, romonChecks, romonSetParams } from '../services/romon';
import { updateChecks, cveChecks, markAndScore, type PostureCheck } from '../utils/postureScore';
import { cveMatchesByDevice } from '../services/cveFeed';
import { inputDrops, missingIpv6InputFirewall } from '../utils/ipv6InputFirewall';
import { siteSnmpDevices, isGatewayNeighbour } from '../services/topology/siteGateway';

/** Postgres interval text to milliseconds, for the few windows we offer. */
function intervalToMs(interval: string): number {
  const [n, unit] = interval.split(' ');
  const per: Record<string, number> = { hours: 3_600_000, days: 86_400_000 };
  return (Number(n) || 0) * (per[unit] ?? 0);
}
import { parseBandList, uplinkAnchor, totalBandwidthMhz, type LteBandInfo } from '../utils/lte';
import { fluxString } from '@influxdata/influxdb-client';
import { upgradeDecision } from '../utils/firmwarePlan';
import { sshHostCheck, explainSshError } from '../services/sshHostCheck';
import { presetCaller } from '../utils/presetAccess';
import { parseAllowedList, configuredServices, allowedFromKey, managerPeer, addressAllowed, plainApiUsers } from '../utils/ipServices';
import { portErrorSummaries, thresholds } from '../services/interfaceErrors';
import { clientAddressListView } from '../utils/addressLists';
import { l3hwView } from '../utils/l3hw';
import { switchVlanView } from '../utils/switchVlans';
import { webAdminUrl } from '../utils/webAdminUrl';
import { vlanInterfacesView } from '../utils/vlanInterfaces';
import { vlanInterfaceEntry } from '../utils/vlanInterfaceEdit';
import { firewallFamily, managedOverIpv4, type FirewallFamily } from '../utils/firewallFamily';
import { ipv6RoutesView } from '../utils/ipv6Routes';
import { switchVlanEntry, switchPortVlan, validPortName } from '../utils/switchVlanEdit';
import { ipAddressEdit, hostAddressProblem } from '../utils/ipAddressEdit';
import { routeInputProblem, ipv6RouteInputProblem } from '../utils/routeInput';
import { buildFilterRule, filterFieldsProblem, type FilterFields } from '../utils/routeFilterRule';
import { parseBgpConnection, parseBgpInstance, parseOspfInstance, ospfInstanceChange } from '../utils/bgpConnection';
import { parseOspfTemplate, templateParams, templateUnset, templateLabel } from '../utils/ospfTemplate';
import { parseBfdConfig } from '../utils/bfdConfig';
import { parseOspfArea, parseOspfRange, areaParams, areaUnset, rangeParams } from '../utils/ospfArea';
import { parseBridgeCreate, parseBridgeUpdate, parseBridgePortUpdate, bridgeMtuProblem } from '../utils/bridgeEdit';
import { parseDot1xServer, parseDot1xServerBulk, parseDot1xClient, parseRadius, describeDot1xFollow } from '../utils/dot1xEdit';
import { isItemId } from '../utils/userManager';
import { tracerouteHops } from '../utils/traceroute';
import { bridgesView } from '../utils/bridgesView';
import { opticStatuses, opticHistory, dropThreshold, rxLimits } from '../services/opticLevels';
import { queryLimit } from '../utils/queryLimit';

const router = Router();
router.use(requireAuth);
// A site-scoped account only reaches devices in its own sites, with its role there (P1-7).
router.use(deviceSiteAccess(deviceIdParam));

// The :id a handler acts on must be the plain number the site check read
// (GHSA-6xq3-q9m5-7hxp); anything else is answered as not found.
router.param('id', (_req, res, next, id) => {
  if (!/^\d{1,10}$/.test(String(id))) { res.status(404).json({ error: 'Device not found' }); return; }
  next();
});
// Viewers and read-only tokens never receive device secrets (Wi-Fi keys,
// WireGuard private keys, SNMP communities, hotspot passwords).
router.use(maskSecretsForReadOnly);
// One write at a time per device, so a Change Guard revert can't undo another write.
router.use(deviceWriteLock(deviceIdFromPath));

// A change to a device makes what fleet pages cached about it out of date
// (#302): its security checks, services and the rest. Dropped after any
// successful write, so the Security page doesn't show a fixed finding for the
// rest of the cache's 15 minutes.
const dropLiveCache = (id: number): void => {
  void query(`DELETE FROM device_live_cache WHERE device_id = $1`, [id]).catch(() => {});
};
router.use((req, res, next) => {
  if (req.method === 'GET') { next(); return; }
  const m = /^\/(\d+)(?:\/|$)/.exec(req.path);
  const id = m ? Number(m[1]) : null;
  if (id != null) {
    res.on('finish', () => {
      if (res.statusCode < 400) dropLiveCache(id);
    });
  }
  next();
});

let pollerService: PollerService | null = null;
export function setPollerService(p: PollerService): void {
  pollerService = p;
}

// GET /api/devices
router.get('/', async (req, res) => {
  const where = andSite('', siteScopeDevices(activeSite(req)));
  const devices = await query(
    `SELECT ${DEVICE_BASE_COLUMNS},
            -- The Edit dialog opened from the list fills its SSH fields from
            -- these; without them a save wiped the SSH username and port (#261).
            ssh_port, ssh_username,
            latest_ros_version, firmware_update_available,
            routerboard_upgrade_available, upgrade_firmware_version,
            location_address, location_lat::float8 AS location_lat, location_lng::float8 AS location_lng,
            -- The sidebar shows User Manager only where a device runs it.
            rack_name, rack_slot, wifi_role, user_manager, created_at,
            -- Which SSH key it was given (#562), not the key.
            ssh_key_fingerprint
     FROM devices ${where} ORDER BY name ASC`
  );

  // How the manager logs in (#199): a stored password, and an SSH key it has
  // verified (the only state in which SSH uses the key). Asked separately so
  // the device payload query never names a credential column.
  const loginRows = await query<{ id: number; has_password: boolean; has_ssh_key: boolean }>(
    `SELECT id, (COALESCE(api_password_encrypted, '') <> '') AS has_password,
            (ssh_private_key_encrypted IS NOT NULL
             OR EXISTS (SELECT 1 FROM device_ssh_keys k WHERE k.device_id = devices.id AND k.status = 'verified')) AS has_ssh_key
     FROM devices ${where}`
  );
  const loginById = new Map(loginRows.map((r) => [r.id, r]));

  // Attach tags to each device
  const tagRows = await query<{ device_id: number; id: number; name: string; color: string }>(
    `SELECT dt.device_id, t.id, t.name, t.color
     FROM device_tags dt JOIN tags t ON t.id = dt.tag_id`
  );
  const tagsByDevice: Record<number, { id: number; name: string; color: string }[]> = {};
  for (const t of tagRows) {
    if (!tagsByDevice[t.device_id]) tagsByDevice[t.device_id] = [];
    tagsByDevice[t.device_id].push({ id: t.id, name: t.name, color: t.color });
  }
  // Which uplink a router with WAN failover is on (#654); null for the rest.
  const wanRows = await query<{ device_id: number; state: string | null; uplink: string | null; state_since: string | null }>(
    `SELECT device_id, state, uplink, state_since FROM wan_failover`
  ).catch(() => []);
  const wanById = new Map(wanRows.map((w) => [Number(w.device_id), { state: w.state, uplink: w.uplink, since: w.state_since }]));
  const result = (devices as { id: number; site_id: number | null }[]).map((d) => ({
    ...d,
    tags: tagsByDevice[d.id] ?? [],
    has_password: loginById.get(d.id)?.has_password ?? true,
    has_ssh_key: loginById.get(d.id)?.has_ssh_key ?? false,
    wan_failover: wanById.get(d.id) ?? null,
  }));

  res.json(await withEffectiveLocation(result));
});

// ─── Routers overview (router-type devices with route counts) ─────────────────
router.get('/routers/overview', async (req, res) => {
  const siteFilter = siteScopeDevices(activeSite(req), 'd');
  const routers = await query(`
    SELECT d.id, d.name, d.ip_address, d.model, d.device_type, d.status, d.last_seen,
           d.ros_version, d.firmware_version, d.serial_number, d.rack_name, d.rack_slot,
           COUNT(i.id) FILTER (WHERE i.running = true  AND i.disabled = false) AS ifaces_up,
           COUNT(i.id) FILTER (WHERE i.running = false AND i.disabled = false) AS ifaces_down,
           COUNT(i.id) FILTER (WHERE i.disabled = true)                        AS ifaces_disabled,
           COUNT(i.id)                                                          AS ifaces_total
    FROM devices d
    LEFT JOIN interfaces i ON i.device_id = d.id
      AND (i.type ILIKE 'ether%' OR i.type ILIKE 'sfp%'
           OR i.name ILIKE 'ether%' OR i.name ILIKE 'sfp%')
    WHERE d.device_type = 'router' ${siteFilter ? `AND ${siteFilter}` : ''}
    GROUP BY d.id
    ORDER BY d.name ASC
  `);
  res.json(routers);
});

// ─── Security check suppressions (issue #101) ────────────────────────────────

/**
 * A posture check the operator has judged inapplicable — cleartext API on a fleet
 * reachable only over WireGuard, or a missing input firewall on a switch that sits
 * behind one. Suppressed checks stay visible and marked; they simply stop counting
 * against the score, so the posture remains auditable.
 *
 * `device_id` omitted suppresses fleet-wide; supplying one silences that device only.
 */
// A site-scoped account sees and changes only its own sites' device mutes; a
// fleet-wide mute is for fleet accounts (GHSA-j9x4-qwcj-p8v8).
router.get('/security/suppressions', async (req, res) => {
  const own = req.user?.siteRoles ? Object.keys(req.user.siteRoles).map(Number) : null;
  const rows = await query(`
    SELECT s.id, s.check_id, s.device_id, s.reason, s.created_by, s.created_at,
           d.name AS device_name
    FROM security_check_suppressions s
    LEFT JOIN devices d ON d.id = s.device_id
    ${own ? 'WHERE s.device_id IS NULL OR d.site_id = ANY($1::int[])' : ''}
    ORDER BY s.check_id, d.name NULLS FIRST`, own ? [own] : []);
  res.json(rows);
});

/** Whether this account may mute or unmute a check on `deviceId` (null: fleet-wide). */
async function maySuppress(req: Request, deviceId: number | null): Promise<boolean> {
  if (!req.user?.siteRoles) return true;
  if (deviceId === null) return false;
  return roleAtLeast(await roleOnDevice(req.user, deviceId), 'operator');
}

router.post('/security/suppressions', requireWrite, async (req, res) => {
  const { check_id, device_id: rawDeviceId, reason } = req.body as
    { check_id?: string; device_id?: unknown; reason?: string };
  if (!check_id) return res.status(400).json({ error: 'check_id is required' });
  const device_id = rawDeviceId === undefined || rawDeviceId === null ? null : strictId(rawDeviceId);
  if (rawDeviceId != null && device_id === null) return res.status(400).json({ error: 'device_id must be a device id' });
  if (!(await maySuppress(req, device_id))) {
    return res.status(device_id === null ? 403 : 404).json({
      error: device_id === null ? 'Only a fleet-wide account can mute a check for every device.' : 'Device not found',
    });
  }

  const rows = await query(
    `INSERT INTO security_check_suppressions (check_id, device_id, reason, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [check_id, device_id ?? null, reason ?? null,
     (req as unknown as { user?: { username?: string } }).user?.username ?? null]
  );
  // ON CONFLICT DO NOTHING returns no row when it already existed, which is not an
  // error — the caller asked for a state that now holds either way.
  // The dashboard's cached posture (#302) is recomputed with the mute applied.
  await query(`DELETE FROM device_live_cache WHERE kind = 'posture'${device_id ? ' AND device_id = $1' : ''}`, device_id ? [device_id] : []);
  res.status(201).json(rows[0] ?? { check_id, device_id: device_id ?? null, already: true });
});

router.delete('/security/suppressions/:id', requireWrite, async (req, res) => {
  const mute = await queryOne<{ device_id: number | null }>(`SELECT device_id FROM security_check_suppressions WHERE id = $1`, [req.params.id]);
  if (mute && !(await maySuppress(req, mute.device_id))) return res.status(404).json({ error: 'Not found' });
  const gone = await query<{ device_id: number | null }>(`DELETE FROM security_check_suppressions WHERE id = $1 RETURNING device_id`, [req.params.id]);
  const deviceId = gone[0]?.device_id;
  await query(`DELETE FROM device_live_cache WHERE kind = 'posture'${deviceId ? ' AND device_id = $1' : ''}`, deviceId ? [deviceId] : []);
  res.status(204).end();
});

// GET /api/devices/discovered — unresolved MikroTik neighbors from topology_links.
// Only what the devices in view heard: a site-scoped account isn't told about
// other sites' devices, their neighbours or their clients (P1-7).
router.get('/discovered', async (req, res) => {
  const scope = activeSite(req);
  const heardIn = siteScopeDevices(scope, 'd');
  const clientIn = siteScopeByDevice(scope, 'c.device_id');
  const rows = await query<{
    neighbor_identity: string | null;
    neighbor_address: string | null;
    neighbor_mac: string | null;
    neighbor_platform: string | null;
    discovered_at: string;
    seen_by: string;
    heard_site: number | null;
    heard_route: number | null;
    heard_by: number;
  }>(`
    SELECT tl.neighbor_identity,
           COALESCE(NULLIF(tl.neighbor_address, ''), c.ip_address) AS neighbor_address,
           tl.neighbor_mac,
           tl.neighbor_platform, tl.discovered_at, d.name AS seen_by,
           d.site_id AS heard_site, d.jump_host_id AS heard_route, d.id AS heard_by
    FROM topology_links tl
    JOIN devices d ON d.id = tl.from_device_id
    LEFT JOIN clients c ON LOWER(c.mac_address) = LOWER(tl.neighbor_mac)
                        AND c.ip_address IS NOT NULL AND c.ip_address != ''
                        ${clientIn ? `AND ${clientIn}` : ''}
    WHERE tl.to_device_id IS NULL
      AND tl.neighbor_platform ILIKE '%mikrotik%'
      AND (tl.neighbor_address IS NULL OR tl.neighbor_address = '' OR tl.neighbor_address NOT LIKE '%:%')
      ${heardIn ? `AND ${heardIn}` : ''}
    ORDER BY tl.discovered_at DESC
  `);

  // Build lookup tables for "is this actually a managed device we already know?"
  // We match a discovered neighbor to a managed device by any of:
  //   - its MAC matching any interface MAC of a managed device,
  //   - its IP matching the managed device's primary ip_address,
  //   - its identity matching the managed device's name.
  const [managedByMac, managedByIp, managedByName] = await Promise.all([
    query<{ device_id: number; device_name: string; site_id: number | null; mac: string }>(
      `SELECT i.device_id AS device_id, d.name AS device_name, d.site_id, LOWER(i.mac_address) AS mac
         FROM interfaces i
         JOIN devices d ON d.id = i.device_id
        WHERE i.mac_address IS NOT NULL AND i.mac_address <> ''`
    ),
    query<{ id: number; name: string; site_id: number | null; ip_address: string; jump_host_id: number | null }>(
      `SELECT id, name, site_id, ip_address, jump_host_id FROM devices WHERE ip_address IS NOT NULL AND ip_address <> ''`
    ),
    query<{ id: number; name: string; site_id: number | null; jump_host_id: number | null }>(
      `SELECT id, name, site_id, jump_host_id FROM devices WHERE name IS NOT NULL AND name <> ''`
    ),
  ]);
  type Managed = { id: number; name: string; site_id: number | null; route?: number | null };
  // A MAC is the device's own anywhere. An address or a name isn't (#640): sites
  // behind their own jump hosts reuse the same private addressing, and a
  // neighbour only matches a managed device with its address or name when that
  // device is in the same site, or reached the same way (the same jump host,
  // or both directly), where the address can only be the same device.
  const macToDevice = new Map<string, Managed>();
  for (const r of managedByMac) macToDevice.set(r.mac, { id: r.device_id, name: r.device_name, site_id: r.site_id });
  const ipToDevices = new Map<string, Managed[]>();
  for (const r of managedByIp) ipToDevices.set(r.ip_address, [...(ipToDevices.get(r.ip_address) ?? []), { id: r.id, name: r.name, site_id: r.site_id, route: r.jump_host_id }]);
  const nameToDevices = new Map<string, Managed[]>();
  for (const r of managedByName) {
    const k = r.name.toLowerCase();
    nameToDevices.set(k, [...(nameToDevices.get(k) ?? []), { id: r.id, name: r.name, site_id: r.site_id, route: r.jump_host_id }]);
  }
  const sameNetwork = (heard: { heard_site: number | null; heard_route: number | null }) =>
    (m: Managed) => (heard.heard_site !== null && m.site_id === heard.heard_site) || (m.route ?? null) === (heard.heard_route ?? null);
  const nearest = (list: Managed[] | undefined, heard: { heard_site: number | null; heard_route: number | null }): Managed | null => {
    const near = (list ?? []).filter(sameNetwork(heard));
    // One in the same site first, else one reached the same way.
    return near.find((m) => heard.heard_site !== null && m.site_id === heard.heard_site) ?? near[0] ?? null;
  };
  // A neighbour already managed in a site this account can't see is left out,
  // rather than named: it can't be added here, and its name isn't ours to tell.
  const mySites = isSiteScoped(req.user) ? siteList(scope) ?? [] : null;
  const outOfReach = (m: Managed | null) => !!m && !!mySites && (m.site_id === null || !mySites.includes(m.site_id));

  // Deduplicate across all three identifiers so that a neighbor seen by multiple managed
  // devices — some via LLDP (has MAC), others via MNDP (no MAC) — merges into one entry.
  // Three indexes cross-reference mac/ip/identity to the canonical dedup key.
  const seen = new Map<string, typeof rows[0] & { seen_by_list: string[] }>();
  const macIdx = new Map<string, string>();      // normalised-mac  → canonical key
  const ipIdx  = new Map<string, string>();      // ip              → canonical key
  const nameIdx = new Map<string, string>();     // lower-identity  → canonical key

  for (const row of rows) {
    const mac      = (row.neighbor_mac  || '').toLowerCase();
    // Addresses and names merge within the network they were heard in (#640):
    // the same private address in two sites behind their own jump hosts is two devices.
    const net      = `${row.heard_site ?? ''}/${row.heard_route ?? ''}`;
    const ip       = row.neighbor_address ? `${net}|${row.neighbor_address}` : '';
    const identity = row.neighbor_identity ? `${net}|${row.neighbor_identity.toLowerCase()}` : '';

    // Find whether any identifier matches something already in the map
    const existingKey =
      (mac      && macIdx.get(mac))   ||
      (ip       && ipIdx.get(ip))     ||
      (identity && nameIdx.get(identity));

    if (existingKey) {
      const existing = seen.get(existingKey)!;
      if (row.seen_by && !existing.seen_by_list.includes(row.seen_by)) {
        existing.seen_by_list.push(row.seen_by);
      }
      // Register any newly-learned identifiers against the same key
      if (mac      && !macIdx.has(mac))       macIdx.set(mac,      existingKey);
      if (ip       && !ipIdx.has(ip))          ipIdx.set(ip,        existingKey);
      if (identity && !nameIdx.has(identity)) nameIdx.set(identity, existingKey);
    } else {
      const key = mac || ip || identity;
      if (!key) continue;
      seen.set(key, { ...row, seen_by_list: row.seen_by ? [row.seen_by] : [] });
      if (mac)      macIdx.set(mac,      key);
      if (ip)       ipIdx.set(ip,        key);
      if (identity) nameIdx.set(identity, key);
    }
  }

  // A neighbour already added over SNMP (a SwOS switch, say: no RouterOS API)
  // is known too, by its address or system name, as the map matches it (#607).
  const snmpDevices = await siteSnmpDevices(mySites).catch(() => []);
  const snmpMatch = (r: { neighbor_address: string | null; neighbor_identity: string | null }) =>
    snmpDevices.find((g) => isGatewayNeighbour(g, { address: r.neighbor_address, name: r.neighbor_identity })
      || (!!r.neighbor_identity && !!g.name && g.name.toLowerCase() === r.neighbor_identity.toLowerCase())) ?? null;

  // One heard behind a remote site's router, at an address its hub sends there
  // (#711), is reached the way the router is: Add Device starts with that route.
  const siteLans = await query<{ device_id: number; jump_host_id: number; lan_subnets: string[] }>(
    `SELECT device_id, jump_host_id, lan_subnets FROM remote_sites
      WHERE device_id IS NOT NULL AND jump_host_id IS NOT NULL AND lan_subnets <> '{}'`);
  const routeBehind = (r: { neighbor_address: string | null; heard_by: number; heard_route: number | null }) =>
    siteLans.find((s) => (s.device_id === r.heard_by || s.jump_host_id === r.heard_route) && inSubnets(r.neighbor_address ?? '', s.lan_subnets))?.jump_host_id ?? null;

  const results = Array.from(seen.values()).flatMap((r) => {
    const mac = (r.neighbor_mac || '').toLowerCase();
    const match =
      (mac && macToDevice.get(mac)) ||
      (r.neighbor_address && nearest(ipToDevices.get(r.neighbor_address), r)) ||
      (r.neighbor_identity && nearest(nameToDevices.get(r.neighbor_identity.toLowerCase()), r)) ||
      null;
    if (outOfReach(match)) return [];
    const snmp = match ? null : snmpMatch(r);
    return [{
      identity: r.neighbor_identity || '',
      address: r.neighbor_address || '',
      mac_address: r.neighbor_mac || '',
      platform: r.neighbor_platform || '',
      discovered_at: r.discovered_at,
      seen_by: r.seen_by_list.join(', '),
      duplicate_of_device_id: match ? match.id : null,
      duplicate_of_device_name: match ? match.name : null,
      snmp_device_id: snmp ? snmp.sourceId : null,
      snmp_device_name: snmp ? snmp.name : null,
      jump_host_id: match || snmp ? null : routeBehind(r),
    }];
  });

  res.json(results);
});

// POST /api/devices
router.post('/', requireWrite, async (req, res) => {
  // A device added while viewing a site joins that site (issue #130), unless
  // the request names one, existing or new (#306); a site-scoped account can
  // only add to its own sites (P1-7).
  const chosen = await resolveSiteChoice(req.user ?? {}, req.body ?? {});
  if (!chosen.ok) return res.status(chosen.status).json({ error: chosen.error });
  const target = chosen.named ? { ok: true as const, siteId: chosen.siteId } : targetSite(req);
  if (!target.ok) return res.status(target.status).json({ error: target.error });
  const deviceBody = { ...(req.body ?? {}) };
  delete deviceBody.site_id; delete deviceBody.site_name; delete deviceBody.group_name;
  const result = await createDeviceFromBody(deviceBody, pollerService, {
    // Admin-only credential presets are fleet objects: a site admin uses them as an operator would (P1-7).
    requestingUserRole: isSiteScoped(req.user) ? 'operator' : req.user?.role,
    presetCaller: presetCaller(req.user),
    siteId: target.siteId,
    allowedSites: writableSiteIds(req.user?.siteRoles),
  });
  return res.status(result.status).json(result.body);
});

const BULK_ADD_META_TTL_SEC = 86400;

// POST /api/devices/credentials/bulk — change the login the manager uses for
// several devices (#259). Each device is logged in to with the new login first
// and only updated if that works. The devices themselves are not changed.
router.post('/credentials/bulk', requireWrite, async (req, res) => {
  const ids = Array.isArray(req.body?.device_ids) ? (req.body.device_ids as unknown[]).map(Number) : [];
  if (ids.length === 0 || ids.length > 500 || !ids.every((n) => Number.isSafeInteger(n) && n > 0)) {
    return res.status(400).json({ error: 'device_ids must be a list of up to 500 device ids.' });
  }
  const presetId = req.body?.credential_preset_id == null ? null : Number(req.body.credential_preset_id);
  if (presetId !== null && (!Number.isSafeInteger(presetId) || presetId <= 0)) {
    return res.status(400).json({ error: 'credential_preset_id must be a preset id.' });
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const input = {
    credential_preset_id: presetId,
    api_username: str(req.body?.api_username)?.trim(),
    api_password: str(req.body?.api_password),
    ssh_username: req.body?.ssh_username === undefined ? undefined : (str(req.body.ssh_username)?.trim() || null),
    ssh_password: req.body?.ssh_password === undefined ? undefined : (str(req.body.ssh_password) || null),
  };
  if (presetId === null && (!input.api_username || !input.api_password)) {
    return res.status(400).json({ error: 'Pick a preset, or give both a username and a password.' });
  }
  // Every device must be one the account may change; one outside its sites
  // refuses the lot rather than quietly skipping it.
  const denied = await devicesDenied(req.user!, ids, 'operator');
  if (denied.length) return res.status(404).json({ error: `Device${denied.length === 1 ? '' : 's'} not found: ${denied.join(', ')}` });

  const results = await bulkUpdateCredentials(ids, input, { role: req.user?.role, presetCaller: presetCaller(req.user) });
  return res.json({ results, updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

// POST /api/devices/password — change the password of the RouterOS user the
// manager logs in as, on the devices and in the manager (services/devicePassword).
router.post('/password', requireWrite, async (req, res) => {
  const ids = Array.isArray(req.body?.device_ids) ? (req.body.device_ids as unknown[]).map(Number) : [];
  if (ids.length === 0 || ids.length > 500 || !ids.every((n) => Number.isSafeInteger(n) && n > 0)) {
    return res.status(400).json({ error: 'device_ids must be a list of up to 500 device ids.' });
  }
  const password = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
  const problem = devicePasswordProblem(password);
  if (problem) return res.status(400).json({ error: problem });
  // It changes the devices themselves: site admins only, on every device asked for.
  const unique = [...new Set(ids)];
  const hidden = await devicesDenied(req.user!, unique, 'viewer');
  if (hidden.length) return res.status(404).json({ error: `Device${hidden.length === 1 ? '' : 's'} not found: ${hidden.join(', ')}` });
  const denied = await devicesDenied(req.user!, unique, 'admin');
  if (denied.length) return res.status(403).json({ error: 'Changing a device password needs the admin role on the device\'s site.' });

  const results = await changeDevicePasswords(unique, password);
  return res.json({ results, changed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

// POST /api/devices/bulk-add/jobs — enqueue Try-All style adds (survives tab close)
router.post('/bulk-add/jobs', requireWrite, async (req, res) => {
  const { items } = req.body as { items?: unknown };
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'items must be a non-empty array' });
  }
  if (items.length > 500) {
    return res.status(400).json({ error: 'items array exceeds maximum of 500' });
  }
  // Rows naming a site (#306) join it, made if it's new; the rest join the
  // active site as before. Sites are resolved here, before anything is
  // queued, so an import naming a site the account can't use is refused whole.
  const bySiteName = new Map<string, number | null>();
  const unnamed: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = (items[i] ?? {}) as Record<string, unknown>;
    const key = it.site_id != null && it.site_id !== '' ? `id:${String(it.site_id)}` : `name:${String(it.site_name ?? '').trim().toLowerCase()}`;
    if (key === 'name:') { unnamed.push(i); continue; }
    if (!bySiteName.has(key)) {
      const r = await resolveSiteChoice(req.user ?? {}, it);
      if (!r.ok) return res.status(r.status).json({ error: `Row ${i + 1}: ${r.error}` });
      bySiteName.set(key, r.siteId);
    }
    it.site_id = bySiteName.get(key);
    delete it.site_name; delete it.group_name;
  }
  const bulkTarget = unnamed.length ? targetSite(req) : { ok: true as const, siteId: null };
  if (!bulkTarget.ok) return res.status(bulkTarget.status).json({ error: bulkTarget.error });
  const jobId = randomUUID();
  const ownerUserId = req.user!.userId;
  await redis.set(
    `device-bulk-add:${jobId}:meta`,
    JSON.stringify({
      status: 'queued',
      total: items.length,
      processed: 0,
      owner_user_id: ownerUserId,
      created_at: new Date().toISOString(),
    }),
    'EX',
    BULK_ADD_META_TTL_SEC
  );
  await redis.set(`device-bulk-add:${jobId}:results`, '[]', 'EX', BULK_ADD_META_TTL_SEC);
  await enqueueBulkAddJob(jobId, items as CreateDeviceInput[], bulkTarget.siteId, isSiteScoped(req.user) ? 'operator' : req.user!.role,
    writableSiteIds(req.user?.siteRoles), presetCaller(req.user));
  return res.status(202).json({ job_id: jobId, total: items.length });
});

// POST /api/devices/bulk-add/jobs/:jobId/cancel — request cooperative cancel
router.post('/bulk-add/jobs/:jobId/cancel', requireWrite, async (req, res) => {
  const state = await getBulkAddJobState(req.params.jobId);
  if (!state.found) {
    return res.status(404).json({ error: 'Job not found or expired' });
  }
  const ownerId = state.meta.owner_user_id;
  if (typeof ownerId !== 'number' || ownerId !== req.user!.userId) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  await redis.set(`device-bulk-add:${req.params.jobId}:cancel`, '1', 'EX', BULK_ADD_META_TTL_SEC);
  return res.json({ message: 'Cancel requested' });
});

// GET /api/devices/bulk-add/jobs/:jobId — poll job status and incremental results
router.get('/bulk-add/jobs/:jobId', requireWrite, async (req, res) => {
  const state = await getBulkAddJobState(req.params.jobId);
  if (!state.found) {
    return res.status(404).json({ error: 'Job not found or expired' });
  }
  const ownerId = state.meta.owner_user_id;
  if (typeof ownerId !== 'number' || ownerId !== req.user!.userId) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return res.json({
    job_id: req.params.jobId,
    ...state.meta,
    results: state.results,
  });
});

// GET /api/devices/:id
router.get('/:id', async (req, res) => {
  const device = await queryOne(
    `SELECT ${DEVICE_BASE_COLUMNS},
            ssh_port, ssh_username, ssh_key_fingerprint, latest_ros_version, reported_update_channel,
            firmware_update_available, routerboard_upgrade_available, upgrade_firmware_version,
            location_address,
            location_lat::float8 AS location_lat,
            location_lng::float8 AS location_lng,
            rack_name, rack_slot, wifi_role, has_lte, user_manager, created_at, updated_at
     FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const [withLoc] = await withEffectiveLocation([device as { site_id: number | null }]);
  // Reboots in the last 30 days, worked out from the uptime counter (#326).
  const reboots = await queryOne<{ n: string; last: string | null }>(
    `SELECT COUNT(*)::text AS n, MAX(boot_at) AS last FROM device_reboots
      WHERE device_id = $1 AND boot_at > NOW() - INTERVAL '30 days'`, [req.params.id]).catch(() => null);
  return res.json({ ...withLoc, reboots_30d: Number(reboots?.n ?? 0), last_reboot_at: reboots?.last ?? null });
});

// PATCH /api/devices/:id/monitoring — health and intermittent settings (#168)
//   intermittent: expected to drop out (solar, battery); no alert per outage
//   intermittent_alert_after_min: alert once if offline longer (0 = never)
//   health_ignored: /system/health readings this device is not judged on
router.patch('/:id/monitoring', requireWrite, async (req, res) => {
  const body = (req.body ?? {}) as {
    intermittent?: unknown; intermittent_alert_after_min?: unknown; health_ignored?: unknown;
  };
  const sets: string[] = [];
  const params: unknown[] = [req.params.id];
  if (body.intermittent !== undefined) {
    if (typeof body.intermittent !== 'boolean') return res.status(400).json({ error: 'intermittent must be true or false' });
    params.push(body.intermittent); sets.push(`intermittent = $${params.length}`);
    // Turning it off must not leave a stale "already alerted" mark behind.
    if (!body.intermittent) sets.push('intermittent_alerted_at = NULL');
  }
  if (body.intermittent_alert_after_min !== undefined) {
    const n = Number(body.intermittent_alert_after_min);
    if (!Number.isInteger(n) || n < 0 || n > 60 * 24 * 90) {
      return res.status(400).json({ error: 'intermittent_alert_after_min must be 0 (never) to 129600 minutes' });
    }
    params.push(n); sets.push(`intermittent_alert_after_min = $${params.length}`);
  }
  if (body.health_ignored !== undefined) {
    const list = Array.isArray(body.health_ignored) ? body.health_ignored.map(String) : null;
    if (!list || list.some((x) => !/^[a-z0-9-]{1,64}$/.test(x))) {
      return res.status(400).json({ error: 'health_ignored must be a list of health reading names' });
    }
    params.push([...new Set(list)]); sets.push(`health_ignored = $${params.length}::text[]`);
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  const [row] = await query(
    `UPDATE devices SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1
     RETURNING id, intermittent, intermittent_alert_after_min, health_ignored`,
    params
  );
  if (!row) return res.status(404).json({ error: 'Device not found' });

  // Re-sort the stored problems under the new ignore list now, rather than
  // leaving the device amber until the next slow poll.
  if (body.health_ignored !== undefined) {
    const [cur] = await query<{ health_status: string | null; health_issues: { issues?: HealthIssue[]; ignored?: HealthIssue[] } | null }>(
      `SELECT health_status, health_issues FROM devices WHERE id = $1`, [req.params.id]
    );
    if (cur?.health_issues && cur.health_status !== 'unknown') {
      const all = [...(cur.health_issues.issues ?? []), ...(cur.health_issues.ignored ?? [])];
      const ignore = new Set((row as { health_ignored: string[] }).health_ignored);
      const issues = all.filter((i) => !ignore.has(i.item));
      const ignored = all.filter((i) => ignore.has(i.item));
      await query(
        `UPDATE devices SET health_status = $2, health_issues = $3 WHERE id = $1`,
        [req.params.id, issues.length ? 'degraded' : 'ok', JSON.stringify({ issues, ignored })]
      );
    }
  }
  return res.json(row);
});

// PATCH /api/devices/:id/location — save physical location & rack info
router.patch('/:id/location', requireWrite, async (req, res) => {
  const existing = await queryOne(`SELECT id FROM devices WHERE id = $1`, [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Device not found' });

  // Only the fields sent are changed (outside review C2). Every omitted field
  // used to be set to null, so saving just the rack erased the coordinates
  // and notes. Sending a field as null still clears it.
  const fields = ['location_address', 'location_lat', 'location_lng', 'rack_name', 'rack_slot', 'notes'] as const;
  const body = req.body as Record<string, unknown>;
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const f of fields) {
    if (!Object.prototype.hasOwnProperty.call(body, f)) continue;
    params.push(new Map(Object.entries(body)).get(f) ?? null);
    sets.push(`${f} = $${params.length}`);
  }
  if (sets.length > 0) {
    params.push(req.params.id);
    // Column names come from the fixed list above.
    await query(`UPDATE devices SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`, params);
  }

  const updated = await queryOne(
    `SELECT ${DEVICE_BASE_COLUMNS},
            ssh_port, ssh_username, location_address,
            location_lat::float8 AS location_lat,
            location_lng::float8 AS location_lng,
            rack_name, rack_slot, wifi_role, has_lte, user_manager, created_at, updated_at
     FROM devices WHERE id = $1`,
    [req.params.id]
  );
  const [withLoc] = await withEffectiveLocation([updated as { site_id: number | null }]);
  return res.json(withLoc);
});

// PUT /api/devices/:id
router.put('/:id', requireWrite, async (req, res) => {
  const {
    name, ip_address: rawIpAddress, device_type, notes, credential_preset_id,
    unlock_name,
  } = req.body as {
    name?: string;
    ip_address?: string;
    device_type?: string;
    notes?: string;
    credential_preset_id?: number | null;
    /** "Use the router's identity" in Edit Device — see name_locked below. */
    unlock_name?: boolean;
  };

  // Accepts an IPv4/IPv6 literal or a hostname, same as device creation.
  let ip_address: string | undefined;
  let addressPort: number | undefined;
  if (typeof rawIpAddress === 'string' && rawIpAddress) {
    const normalized = normalizeDeviceAddress(rawIpAddress);
    if (!normalized.ok) return res.status(400).json({ error: normalized.reason });
    ip_address = normalized.address;
    addressPort = normalized.port;
  }

  const existing = await queryOne<{
    id: number;
    name: string;
    ip_address: string;
    api_port: number;
    api_tls: boolean | null;
    api_username: string;
    api_password_encrypted: string;
    ssh_port: number | null;
    site_id: number | null;
    ssh_only: boolean;
    ssh_username: string | null;
    ssh_password_encrypted: string | null;
    jump_host_id: number | null;
  }>(
    `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, ssh_port, site_id,
            ssh_only, ssh_username, ssh_password_encrypted, jump_host_id
       FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!existing) return res.status(404).json({ error: 'Device not found' });

  // name_locked: false only on an explicit "use the router's identity" request
  // (unlock_name, sent alone); true the moment a rename is actually given here
  // (Edit Device is a deliberate action, unlike the placeholder names CSV
  // import/Try All fall back to); otherwise left untouched (COALESCE below) —
  // e.g. saving the form again without touching the name must not re-lock it.
  const nameLockedUpdate: boolean | null =
    unlock_name === true
      ? false
      : (typeof name === 'string' && name && name !== existing.name) ? true : null;

  let preset: Awaited<ReturnType<typeof loadCredentialPreset>>;
  try {
    // The same rules as adding (#228): a site's preset only on that site's
    // devices, and admin-only fleet presets kept from site admins (P1-7). Here
    // the role had been the device's site role, which let a site admin apply
    // an admin-only fleet preset by editing a device.
    preset = await loadCredentialPreset(credential_preset_id ?? null, {
      requestingUserRole: req.user?.role,
      presetCaller: presetCaller(req.user),
    }, existing.site_id ?? null);
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
    return res.status(status).json({ error: (err as Error).message });
  }

  // Out-of-range ports used to be stored as given (#257).
  for (const [field, label] of [['api_port', 'API port'], ['ssh_port', 'SSH port']] as const) {
    const pc = checkPort(req.body[field], label);
    if (!pc.ok) return res.status(400).json({ error: pc.error });
  }

  // When a preset is applied, its values take precedence over anything else
  // in the body so "apply preset" has a single unambiguous meaning.
  const portCheck = reconcileAddressPort(addressPort, preset?.api_port ?? req.body.api_port);
  if (!portCheck.ok) return res.status(400).json({ error: portCheck.reason });
  const api_port = portCheck.port ?? preset?.api_port ?? parsePort(req.body.api_port, existing.api_port);
  const api_username = preset?.api_username ?? req.body.api_username;
  const api_password = preset?.api_password ?? req.body.api_password;
  const ssh_port = preset?.ssh_port ?? parsePort(req.body.ssh_port, existing.ssh_port ?? 22);
  const ssh_username = preset ? preset.ssh_username : req.body.ssh_username;
  const ssh_password = preset ? preset.ssh_password : req.body.ssh_password;

  // An empty username was stored as given and broke every later login, while
  // the save reported success (outside review C1).
  if (typeof api_username === 'string' && api_username.trim() === '') {
    return res.status(400).json({ error: 'The API username cannot be empty.' });
  }

  // If the user is changing the IP (or port / username / password), verify the
  // RouterOS API is still reachable with the new values before persisting —
  // otherwise we could silently brick the device record.
  const ipChanged = typeof ip_address === 'string' && ip_address && ip_address !== existing.ip_address;
  const portChanged = typeof api_port === 'number' && api_port !== existing.api_port;
  // api-ssl on any port (#257): an explicit choice is kept; a new port without
  // one goes back to the default for that port (TLS on 8729).
  const api_tls: boolean | null = Object.prototype.hasOwnProperty.call(req.body, 'api_tls')
    ? parseApiTls(req.body.api_tls)
    : portChanged ? null : existing.api_tls;
  const tlsChanged = usesApiTls({ api_port, api_tls }) !== usesApiTls(existing);
  const userChanged = typeof api_username === 'string' && api_username && api_username !== existing.api_username;
  const presetReplacesApiCreds = !!preset;

  // The route is kept unless the body names one (null: direct).
  let jump_host_id = existing.jump_host_id;
  if (Object.prototype.hasOwnProperty.call(req.body, 'jump_host_id')) {
    try {
      jump_host_id = await chooseJumpHost(req.body.jump_host_id, existing.site_id, { siteDefault: false });
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
  }
  // Behind another jump host, the same address can be another router: as far
  // as the saved password is concerned, a new route is a new address.
  const routeChanged = jump_host_id !== existing.jump_host_id;

  // Verifying a new address means logging in there, and the RouterOS API login
  // sends the password in the clear. With the stored password, anyone who could
  // edit a device could point it at a host they run and collect that device's
  // admin password, which is exactly what encrypting it at rest is meant to
  // prevent. So a non-admin moving a device must supply the password; admins
  // already hold full control and may reuse the stored one.
  // Fleet admins only: this sends the saved password to the new address (P1-6, P1-7).
  // A port is part of the address: another port can be forwarded to another
  // host, and no pinned certificate or host key covers it. Turning API-SSL off
  // counts too, since the password would then cross the network in the clear.
  const mayMoveSaved = req.user?.role === 'admin' && !isSiteScoped(req.user);
  const sshPortChanged = ssh_port !== (existing.ssh_port ?? 22);
  const tlsTurnedOff = tlsChanged && usesApiTls(existing);
  const restrictedMove = !!(ipChanged || routeChanged || portChanged || sshPortChanged || tlsTurnedOff) && !mayMoveSaved;
  if (restrictedMove && !api_password && !presetReplacesApiCreds) {
    return res.status(400).json({
      error: "Enter the device's API password to change its address or ports, or to turn API-SSL off. The saved password is only sent where it was saved for.",
      code: 'password_required_for_address_change',
    });
  }

  // Nor does any other saved password follow the device there: entering some
  // API password used to be enough, and the saved SSH password then went to
  // the new address, at once for an SSH-only device and at the next backup or
  // terminal session otherwise (GHSA-63v6-w7qf-349f). After such a move the
  // device has only the passwords given now; SSH uses the API one unless an
  // SSH password was given too. Moving only the API port leaves SSH where it was.
  const keepSavedSshPassword = !(restrictedMove && (ipChanged || routeChanged || sshPortChanged));

  // Added over SSH only (#174): there is no API to log in to yet, so a new
  // address or SSH login is checked over SSH instead.
  const sshLoginChanged = (typeof ssh_username === 'string' && ssh_username !== '' && ssh_username !== existing.ssh_username)
    || !!ssh_password || sshPortChanged;
  if (existing.ssh_only && (ipChanged || routeChanged || sshLoginChanged || presetReplacesApiCreds)) {
    try {
      await readSshInfo({
        id: existing.id, name: existing.name,
        ip_address: ip_address ?? existing.ip_address,
        ssh_port,
        ssh_username: ssh_username || existing.ssh_username || existing.api_username,
        ssh_password_encrypted: ssh_password ? encrypt(ssh_password)
          : !keepSavedSshPassword ? encrypt(api_password)
          : existing.ssh_password_encrypted || existing.api_password_encrypted,
        jump_host_id,
      });
    } catch (err) {
      return res.status(422).json({ error: describeSshFailure(err, ssh_port) });
    }
  } else if (!existing.ssh_only && (ipChanged || routeChanged || portChanged || tlsChanged || userChanged || api_password || presetReplacesApiCreds)) {
    if (api_port === 0) {
      return res.status(400).json({ error: 'Specify an API port to change the connection settings before the first successful poll.' });
    }
    const testIp = ip_address ?? existing.ip_address;
    const testPort = api_port;
    const testUser = api_username ?? existing.api_username;
    const testPass = api_password ? api_password : decrypt(existing.api_password_encrypted);
    const testClient = new RouterOSClient(testIp, testPort, testUser, testPass, 10_000, 30_000, usesApiTls({ api_port, api_tls }), jump_host_id);
    try {
      await testClient.connect();
      testClient.disconnect();
    } catch (err) {
      return res.status(422).json({
        error: safeConnectionError('PUT /devices/:id', err),
      });
    }
  }

  // An SSH key the user brings (#562): pasted here, or the preset's. Checked
  // before anything is saved. Unlike a password it can follow the device to a
  // new address: a key login sends a signature for that session, not the key.
  const sshKey = preset ? null : sshKeyFromBody(req.body);
  if (sshKey && 'error' in sshKey) return res.status(400).json({ error: sshKey.error, field: 'ssh_private_key' });

  const encPass = api_password ? encrypt(api_password) : existing.api_password_encrypted;
  const encSshPass = ssh_password ? encrypt(ssh_password) : null;
  // Applying a preset replaces the SSH login wholesale, including clearing it
  // when the preset has none (C1). Merging kept the old password with a new
  // username, a pair that matches no account.
  const replaceSsh = !!preset;
  // An emptied SSH username clears the separate SSH login, so SSH uses the API
  // login again; its password belonged to that user and goes with it (unless a
  // new one is given now). An empty field used to read as "unchanged", so the
  // old login could never be removed. Not for an SSH-only device: there the
  // SSH login is the only one.
  const clearSsh = !preset && !existing.ssh_only && !!existing.ssh_username
    && Object.prototype.hasOwnProperty.call(req.body, 'ssh_username')
    && (req.body.ssh_username === null || (typeof req.body.ssh_username === 'string' && req.body.ssh_username.trim() === ''));

  await query(
    `UPDATE devices SET
       -- "Use the router's identity" switches the name at once to the identity
       -- last read (#253), rather than leaving the old one until the resync.
       name=CASE WHEN $2::boolean IS FALSE AND ros_identity IS NOT NULL THEN ros_identity ELSE COALESCE($1,name) END,
       name_locked=COALESCE($2,name_locked),
       ip_address=COALESCE($3,ip_address),
       api_port=COALESCE($4,api_port),
       api_username=COALESCE($5,api_username), api_password_encrypted=$6,
       ssh_port=COALESCE($7,ssh_port),
       ssh_username=CASE WHEN $13 THEN $8 WHEN $17 THEN NULL ELSE COALESCE($8,ssh_username) END,
       ssh_password_encrypted=CASE WHEN $13 OR $15 OR $17 THEN $9 ELSE COALESCE($9,ssh_password_encrypted) END,
       device_type=COALESCE($10,device_type), notes=COALESCE($11,notes),
       api_tls=$14,
       jump_host_id=$16,
       updated_at=NOW()
     WHERE id = $12`,
    [name, nameLockedUpdate, ip_address, api_port, api_username, encPass, ssh_port, ssh_username, encSshPass, device_type, notes, req.params.id, replaceSsh, api_tls, !keepSavedSshPassword,
     jump_host_id, clearSsh]
  );

  if (preset) {
    // A preset replaces the SSH login wholesale, its key included (or none).
    await query(`UPDATE devices SET ssh_private_key_encrypted = $2, ssh_key_passphrase_encrypted = $3, ssh_key_fingerprint = $4 WHERE id = $1`,
      [req.params.id, preset.ssh_key?.privateKey ?? null, preset.ssh_key?.passphrase ?? null, preset.ssh_key?.fingerprint ?? null]);
  } else if (sshKey) {
    const k = 'set' in sshKey ? sshKey.set : null;
    await query(`UPDATE devices SET ssh_private_key_encrypted = $2, ssh_key_passphrase_encrypted = $3, ssh_key_fingerprint = $4 WHERE id = $1`,
      [req.params.id, k?.privateKey ?? null, k?.passphrase ?? null, k?.fingerprint ?? null]);
  }

  // Unlocking asks to follow the router's identity again — resync promptly
  // rather than leaving the old name showing until the next slow poll (up to
  // 5 minutes away).
  if (nameLockedUpdate === false && pollerService) {
    await pollerService.scheduleDeviceSync(Number(req.params.id), 'full');
  }

  const updated = await queryOne(
    `SELECT ${DEVICE_BASE_COLUMNS} FROM devices WHERE id = $1`,
    [req.params.id]
  );
  return res.json(updated);
});

// DELETE /api/devices/:id
router.delete('/:id', requireWrite, async (req, res) => {
  // A remote site's router, or a hub sites dial (#567), goes through the site's
  // removal, which also takes its peer off the hub: deleted here, the peer
  // would stay on the hub with nothing in the manager to remove it.
  const site = await queryOne<{ id: number; name: string; hub_name: string }>(
    `SELECT r.id, r.name, h.name AS hub_name FROM remote_sites r JOIN devices h ON h.id = r.hub_device_id WHERE r.device_id = $1`,
    [req.params.id]);
  if (site) {
    // An account that isn't shown the remote sites (#707) hears whom to ask, not the hub.
    if (!await mayUseRemoteSites(req.user)) {
      return res.status(409).json({ error: "This device is reached through a tunnel it dials, which goes with it. Ask a fleet admin to remove it.", code: 'remote_site_device' });
    }
    return res.status(409).json({
      error: `This device is the remote site ${site.name}. Remove the site instead (Devices → Remote sites), which also removes its peer on ${site.hub_name}.`,
      code: 'remote_site_device', remote_site_id: site.id,
    });
  }
  const hubOf = await queryOne<{ n: number }>(`SELECT COUNT(*)::int AS n FROM remote_sites WHERE hub_device_id = $1`, [req.params.id]);
  if (hubOf?.n) {
    if (!await mayUseRemoteSites(req.user)) {
      return res.status(409).json({ error: 'Other devices are reached through this one. Ask a fleet admin to remove it.', code: 'remote_site_hub' });
    }
    return res.status(409).json({
      error: `${hubOf.n === 1 ? '1 remote site connects' : `${hubOf.n} remote sites connect`} through this device. `
        + 'Remove them first (Devices → Remote sites), so their peers come off it.',
      code: 'remote_site_hub',
    });
  }
  let removed: boolean;
  try {
    removed = await removeDevice(req.params.id);
  } catch (err) {
    // A remote site was connected through it since the check. Any other
    // table's refusal is its own error, not this one.
    if (err instanceof RemoteSiteHubError) return res.status(409).json({ error: err.message, code: 'remote_site_hub' });
    throw err;
  }
  if (!removed) return res.status(404).json({ error: 'Device not found' });
  return res.json({ message: 'Device deleted' });
});

// POST /api/devices/:id/sync - run a full resync and wait for it to complete
// POST /api/devices/:id/outages/reset — start the "had N outages this week"
// count again from now (#85), e.g. after a known run of LTE reconnects. The
// availability history and uptime figures are left alone.
router.post('/:id/outages/reset', requireWrite, async (req, res) => {
  const row = await queryOne<{ outages_reset_at: string }>(
    `UPDATE devices SET outages_reset_at = NOW() WHERE id = $1 RETURNING outages_reset_at`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Device not found' });
  return res.json({ message: 'Outage count reset', outages_reset_at: row.outages_reset_at });
});

router.post('/:id/sync', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(
    `SELECT * FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  if (deviceRow.force_add_pending) {
    return res.status(409).json({ error: 'This force-added device is awaiting its first successful poll. Retry sync after it connects.' });
  }

  // Without its API yet (#174), a sync is the SSH read the poller does.
  if (deviceRow.ssh_only) {
    try {
      await refreshOverSsh(deviceRow as unknown as SshOnlyDevice);
      return res.json({ message: 'Read over SSH. The API is not enabled yet, so only the basics are available.' });
    } catch (err) {
      return res.status(500).json({ error: `Sync failed: ${describeSshFailure(err, deviceRow.ssh_port ?? 22)}` });
    }
  }

  // { scope } syncs just what one tab shows (its Refresh button); none is everything.
  const scope = req.body?.scope;
  if (scope !== undefined && scope !== 'vlans' && scope !== 'wireless') {
    return res.status(400).json({ error: 'scope must be vlans or wireless' });
  }
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    if (scope) {
      await collector.collectScope(scope);
    } else {
      await collector.collectAll();
      await runHealthCheck(collector, deviceRow);
    }
    return res.json({ message: 'Sync completed' });
  } catch (err) {
    return res.status(500).json({ error: `Sync failed: ${(err as Error).message}` });
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/check-api — for a device added over SSH only (#174):
// does the API answer now? If it does, the device is managed over the API from
// now on and a full sync starts. The poller checks too, every minute.
router.post('/:id/check-api', requireWrite, async (req, res) => {
  const device = await queryOne<SshOnlyDevice & { ssh_only: boolean; force_add_pending: boolean }>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  if (!device.ssh_only) return res.json({ api: true, message: 'This device is already managed over the API.' });
  if (device.force_add_pending) {
    return res.status(409).json({ error: 'This force-added device must complete its first SSH poll before checking the API.' });
  }
  const check = await checkApi(device);
  if (!check.ok) {
    await recordApiCheck(device.id, check.message);
    return res.json({ api: false, reason: check.message });
  }
  await promoteToApi(device, check);
  if (pollerService) await pollerService.scheduleDeviceSync(device.id, 'full');
  return res.json({
    api: true, port: check.port,
    message: `The API answers on port ${check.port}${usesApiTls({ api_port: check.port, api_tls: device.api_tls }) ? ' (api-ssl)' : ''}. ${device.name.trim()} is now managed over the API; a full sync has started.`,
  });
});

// GET /api/devices/:id/interfaces
router.get('/:id/interfaces', async (req, res) => {
  const ifaces = await query(
    `SELECT * FROM interfaces WHERE device_id = $1 ORDER BY name ASC`,
    [req.params.id]
  );
  return res.json(ifaces);
});

// GET /api/devices/:id/interface-errors
//
// Ports with frame errors or link drops in the last hour (#249), with the
// state used for the yellow/red markers and the thresholds behind it.
router.get('/:id/interface-errors', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid device id' });
  const [summaries, t] = await Promise.all([portErrorSummaries([id]), thresholds()]);
  return res.json({
    ports: summaries.get(id) ?? [],
    errors_per_min: t.errorsPerMin,
    flaps_per_hour: t.flapsPerHour,
  });
});

// GET /api/devices/:id/optics
//
// Light levels and temperature of the optics that report them, each against
// its usual level, for the port markers and the port card.
router.get('/:id/optics', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid device id' });
  const [statuses, dropDb, limits] = await Promise.all([opticStatuses([id]), dropThreshold(), rxLimits()]);
  return res.json({ ports: statuses.get(id) ?? [], drop_db: dropDb, rx_low_dbm: limits.rxLow, rx_high_dbm: limits.rxHigh });
});

// GET /api/devices/:id/optics/:port/history?days=7
router.get('/:id/optics/:port/history', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid device id' });
  const days = Math.min(14, Math.max(1, Number(req.query.days) || 7));
  return res.json(await opticHistory(id, String(req.params.port), days));
});

// PUT /api/devices/:id/interfaces/:name
//
// Anything that can take the link down (disabling it, MTU, FEC, flow control,
// speed, PoE) runs under Change Guard: disabling is simulated, the rest counts as
// an unsimulated change to whatever the management path runs through. Only a
// comment edit skips the guard. These used to run unguarded even though the
// analyser already modelled interface.disable (outside review P2-8).
router.put('/:id/interfaces/:name', requireWrite, async (req, res) => {
  const name = req.params.name;
  const { disabled, comment, mtu, poe_out, fec_mode, tx_flow_control, rx_flow_control, auto_negotiation, speed } = req.body;
  // An MTU the port can't take used to be dropped without a word (outside
  // 576–9216), or clamped by RouterOS to the hardware's max-l2mtu (2028 on a
  // CRS510's management port) while the save reported success.
  if (mtu !== undefined) {
    const row = await queryOne<{ config_json: Record<string, string> | null }>(
      `SELECT config_json FROM interfaces WHERE device_id = $1 AND name = $2`, [req.params.id, name]);
    const max = Number(row?.config_json?.['max-l2mtu']) || 65535;
    if (!Number.isInteger(mtu) || mtu < 576 || mtu > max) {
      return res.status(400).json({ error: max < 65535
        ? `MTU on ${name}: 576 to ${max}. ${max} is the most its hardware takes.`
        : `MTU on ${name}: a whole number from 576 to 65535.` });
    }
  }

  const changes: PlannedChange[] = [];
  if (typeof disabled === 'boolean') changes.push({ kind: 'interface.disable', name, disabled });
  const linkChange = (what: string) => changes.push({ kind: 'path-object.change', name, what });
  if (typeof mtu === 'number') linkChange('Changing the MTU');
  if (fec_mode) linkChange('Changing FEC');
  if (tx_flow_control !== undefined || rx_flow_control !== undefined) linkChange('Changing flow control');
  if (typeof auto_negotiation === 'boolean') linkChange('Changing speed or auto-negotiation');
  if (poe_out) linkChange('Changing PoE output');

  const apply = async (collector: DeviceCollector) => {
    if (typeof disabled === 'boolean') {
      await collector.setInterfaceEnabled(req.params.name, !disabled);
    }
    if (comment !== undefined) {
      await collector.setInterfaceComment(req.params.name, comment);
    }
    if (typeof mtu === 'number') {
      await collector.setInterfaceMtu(req.params.name, mtu);
    }
    if (poe_out && ['auto-on', 'forced-on', 'off'].includes(poe_out)) {
      await collector.setPoeOut(req.params.name, poe_out as 'auto-on' | 'forced-on' | 'off');
    }
    if (fec_mode && ['clause-74', 'clause-91', 'off'].includes(fec_mode)) {
      await collector.setFecMode(req.params.name, fec_mode);
    }
    if (tx_flow_control !== undefined || rx_flow_control !== undefined) {
      // Only the direction(s) given; a missing one is left as it is.
      const ok = (v: unknown) => v === undefined || ['on', 'off', 'auto'].includes(String(v));
      if (ok(tx_flow_control) && ok(rx_flow_control)) {
        await collector.setFlowControl(req.params.name, tx_flow_control, rx_flow_control);
      }
    }
    if (typeof auto_negotiation === 'boolean') {
      await collector.setAutoNegotiation(req.params.name, auto_negotiation, speed);
    }
    return { message: 'Interface updated' };
  };

  if (changes.length === 0) {
    await withCollector(req.params.id, res, async (c) => {
      const out = await apply(c);
      await c.collectInterfaces();
      return out;
    });
    return;
  }
  const summary = typeof disabled === 'boolean' && changes.length === 1
    ? `${disabled ? 'Disable' : 'Enable'} interface ${name}`
    : `Change interface ${name}`;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'interface.set', summary, change: changes.length === 1 ? changes[0] : { kind: 'batch', changes } },
    apply,
    async (c) => { await c.collectInterfaces(); });
});

// PUT /api/devices/:id/ports/:name/vlan - configure VLAN for a switch port
// Guarded: changing a port's PVID or its tagged/untagged membership is one of the
// most common ways to strand the management VLAN on a switch.
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Refusal text when a VLAN change names a bond member: VLANs go on the bond (utils/bondMembers). */
async function bondMemberHit(deviceId: string, ports: unknown[]): Promise<string | null> {
  const bonds = await query<BondRow>(
    `SELECT name, config_json->>'slaves' AS slaves FROM interfaces WHERE device_id = $1 AND type = 'bond'`, [deviceId]);
  const hit = bondMemberIn(bonds, ports);
  return hit ? bondMemberRefusal(hit) : null;
}

router.put('/:id/ports/:name/vlan', requireWrite, async (req, res) => {
  const { pvid, tagged_vlans = [], untagged_vlans = [], mode, replace_tagged, tagged_only } = req.body;
  if (pvid !== undefined && (typeof pvid !== 'number' || pvid < 1 || pvid > 4094)) {
    return res.status(400).json({ error: 'pvid must be 1-4094' });
  }
  const member = await bondMemberHit(req.params.id, [req.params.name]);
  if (member) return res.status(400).json({ error: member });
  // A timed change (#580): the switch changes the port back by itself at this time.
  let revertAt: Date | null = null;
  if (req.body.revert_at !== undefined && req.body.revert_at !== null && req.body.revert_at !== '') {
    const parsed = parseRevertAt(req.body.revert_at);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    revertAt = parsed.at;
  }
  let before: PortVlanState | null = null;
  // Optional and explicit. Without it only the PVID and membership change and
  // frame admission is left alone, which is the pre-0.24.20 behaviour and what
  // an existing API caller expects.
  const role = mode === 'access' || mode === 'trunk' ? mode : undefined;
  // Also opt-in: the tagged list becomes the port's complete tagged set, so
  // VLANs left out are removed. Only meaningful for a trunk (#165). An access
  // port always leaves every VLAN but its PVID's.
  const replaceTagged = role === 'trunk' && replace_tagged === true;
  // A trunk admits untagged frames into its native VLAN (the PVID) unless this
  // says otherwise; the page calls that one hybrid (#735). Before 1.0.11 every
  // trunk was tagged-only.
  const taggedOnly = role === 'trunk' && tagged_only === true;

  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'port.vlan',
      summary: `VLAN config on port ${req.params.name} (pvid ${pvid ?? 1}${role ? `, ${role === 'trunk' && !taggedOnly ? 'hybrid' : role}` : ''})`,
      change: {
        kind: 'port.vlan',
        port: req.params.name,
        pvid: pvid ?? 1,
        tagged: tagged_vlans as number[],
        untagged: untagged_vlans as number[],
        // Surfaced to the guard: setting frame-types on the management port is
        // a far bigger change than a PVID edit, and the summary should say so.
        mode: role,
        replaceTagged,
        taggedOnly,
      },
    },
    async (c) => {
      if (revertAt) before = await readPortState(c, req.params.name);
      const { notRemoved, mvrp, dot1x } = await c.setPortVlanConfig(
        req.params.name,
        pvid ?? 1,
        tagged_vlans as number[],
        untagged_vlans as number[],
        role,
        replaceTagged,
        taggedOnly,
        // A timed change goes back on the switch by a script that puts back
        // only the port, so its 802.1X fallback VLANs stay as they are (#656).
        { followDot1x: !revertAt },
      );
      const moved = dot1x?.length ? describeDot1xFollow(dot1x, pvid ?? 1) : null;
      const base = (mvrp ? 'VLAN configuration applied. The bridge runs MVRP, so its VLAN table was left to MVRP' : 'VLAN configuration applied')
        + (moved ? `. ${moved}` : '');
      return {
        message: notRemoved.length
          ? `${base}. Not removed: ${notRemoved.join(', ')} — they share a bridge VLAN row (a range) with VLANs this port keeps. Edit that row under VLANs to remove them.`
          : base,
        not_removed: notRemoved,
        ...(mvrp ? { mvrp: true } : {}),
      };
    },
    async (c) => { await c.collectVlans(); },
    {
      afterApplied: async (c) => {
        if (!revertAt || !before) return {};
        try {
          const armed = await armPortRevert(c, {
            deviceId: Number(req.params.id), port: req.params.name, before, at: revertAt,
            user: { userId: req.user?.userId, username: req.user?.username },
          });
          if (!armed) return { timed_change: null, timed_change_note: 'The port was already set this way, so there is nothing to change back.' };
          return { timed_change: { id: armed.id, revert_at: revertAt.toISOString(), summary: armed.summary }, timed_change_note: armed.note };
        } catch (err) {
          return { timed_change_error: `The change was applied, but the change back was not scheduled: ${(err as Error).message}` };
        }
      },
    },
  );
});

// GET /api/devices/:id/vlans
router.get('/:id/vlans', async (req, res) => {
  const vlans = await query(`SELECT * FROM vlans WHERE device_id = $1 ORDER BY vlan_id ASC`, [req.params.id]);
  return res.json(vlans);
});

// GET /api/devices/:id/ports/:name/monitor — live ethernet monitor + SFP DDM
router.get('/:id/ports/:name/monitor', async (req, res) => {
  const deviceRow = await queryOne<{ id: number; ip_address: string; api_port: number; api_username: string; api_password_encrypted: string }>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow as unknown as DeviceRow);
  try {
    await collector.connect();
    const monitor = await collector.getPortMonitor(req.params.name);
    return res.json(monitor);
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/ports/:name/clients — clients on this port.
//
// The bridge FDB lists every MAC *reachable through* a port, so on an
// uplink/trunk it shows the whole network. We classify the port and, by
// default, only return clients that are genuinely *physically* connected
// (a single access VLAN, no infra neighbour, not an aggregation point).
// Pass ?all=true to get the raw FDB list regardless (the "view MAC table"
// disclosure in the UI).
const UPLINK_MAC_THRESHOLD = 8;
router.get('/:id/ports/:name/clients', async (req, res) => {
  const all = req.query.all === 'true';
  const rows = await query<{
    mac_address: string; hostname: string | null; custom_name: string | null;
    vendor: string | null; ip_address: string | null; client_type: string;
    vlan_id: number | null; signal_strength: number | null;
    first_seen: string | null; last_seen: string | null;
  }>(`
    SELECT mac_address, hostname, custom_name, vendor, ip_address, client_type,
           vlan_id, signal_strength, first_seen, last_seen
    FROM clients
    WHERE device_id = $1 AND interface_name = $2 AND active = TRUE
    ORDER BY COALESCE(NULLIF(custom_name, ''), hostname, mac_address) ASC
  `, [req.params.id, req.params.name]);

  // A discovered LLDP/MNDP neighbour on this interface means it links to
  // another managed device → definitively an uplink.
  const neighbor = await queryOne<{ neighbor_identity: string | null; neighbor_platform: string | null }>(
    `SELECT neighbor_identity, neighbor_platform FROM topology_links
     WHERE from_device_id = $1 AND from_interface = $2
     ORDER BY (neighbor_identity IS NOT NULL) DESC LIMIT 1`,
    [req.params.id, req.params.name]
  );

  const macCount = rows.length;
  const vlanCount = new Set(rows.filter(r => r.vlan_id != null).map(r => r.vlan_id)).size;

  let classification: 'access' | 'uplink' = 'access';
  let reason = '';
  if (neighbor) {
    classification = 'uplink';
    reason = `Links to ${neighbor.neighbor_identity || 'another device'}`;
  } else if (vlanCount > 1) {
    classification = 'uplink';
    reason = `MACs seen across ${vlanCount} VLANs — carrying tagged/trunk traffic`;
  } else if (macCount > UPLINK_MAC_THRESHOLD) {
    classification = 'uplink';
    reason = `${macCount} MAC addresses reachable through this port`;
  }

  res.json({
    classification,
    reason,
    mac_count: macCount,
    vlan_count: vlanCount,
    neighbor: neighbor || null,
    // Physically-connected view hides everything on an uplink; ?all=true returns the raw FDB.
    clients: all || classification === 'access' ? rows : [],
  });
});

// GET /api/devices/:id/ports (switch port layout with VLAN info)
router.get('/:id/ports', async (req, res) => {
  const [ifaces, bridgePorts, vlans] = await Promise.all([
    query(`SELECT * FROM interfaces WHERE device_id = $1 ORDER BY name`, [req.params.id]),
    query(`SELECT * FROM bridge_vlan_entries WHERE device_id = $1`, [req.params.id]),
    query(`SELECT * FROM vlans WHERE device_id = $1`, [req.params.id]),
  ]);

  // Enrich interface data with VLAN info
  const bridgePortMap = new Map(bridgePorts.map((bp: Record<string, unknown>) => [bp['port'], bp]));

  const ports = ifaces
    .filter((i: Record<string, unknown>) =>
      String(i['type'] || '').match(/^(ether|sfp|combo|bridge|bond)/i) ||
      String(i['name'] || '').match(/^(ether|sfp|combo|bridge|bond|lag)/i)
    )
    .map((i: Record<string, unknown>) => ({
      ...i,
      bridgeInfo: bridgePortMap.get(i['name']) || null,
    }));

  return res.json({ ports, vlans });
});

// GET /api/devices/:id/routing
router.get('/:id/routing', async (req, res) => {
  const deviceRow = await queryOne<{ id: number; ip_address: string; api_port: number; api_username: string; api_password_encrypted: string }>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow as any);
  try {
    await collector.connect();
    const routes = await collector.getRoutingTable();
    return res.json(routes);
  } finally {
    collector.disconnect();
  }
});

// ─── IPv6 firewall (#312) ─────────────────────────────────────────────────────
// The firewall, NAT and address-list routes take ?family=ipv6 for the
// /ipv6/firewall menus, the same tables as IPv4. Change Guard's model is IPv4
// only: an IPv6 change can't cut a manager that connects over IPv4, so it runs
// with the usual auto-revert and no prediction; on a device the manager
// reaches by IPv6 address or hostname, auto-revert is required instead.

/** The family a request names, or a 400 sent and null. */
function familyOf(req: Request, res: Response): FirewallFamily | null {
  const family = firewallFamily(req.query.family);
  if (!family) res.status(400).json({ error: 'family must be ipv4 or ipv6' });
  return family;
}

/** Change Guard settings for an IPv6 firewall write. */
async function ipv6WriteMeta(id: string, kind: string, summary: string): Promise<{ kind: string; summary: string; requireProtection: boolean }> {
  const row = await queryOne<{ ip_address: string }>(`SELECT ip_address FROM devices WHERE id = $1`, [id]);
  return { kind: `ipv6-${kind}`, summary, requireProtection: !row || !managedOverIpv4(row.ip_address) };
}

/** An IPv6 read the device refused because the menu isn't there. */
function ipv6Unavailable(res: Response, err: unknown, what: string): boolean {
  if (!isNoSuchCommand(err)) return false;
  res.status(404).json({
    code: 'ipv6_unavailable',
    error: what === 'nat'
      ? "This device has no IPv6 NAT. RouterOS 7 has it; RouterOS 6 doesn't."
      : "IPv6 isn't available on this device: on RouterOS 6, the ipv6 package is disabled.",
  });
  return true;
}

// GET /api/devices/:id/firewall[?family=ipv6]
router.get('/:id/firewall', async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getFirewallRules(family));
  } catch (err) {
    if (family === 'ipv6' && ipv6Unavailable(res, err, 'filter')) return;
    throw err;
  } finally {
    collector.disconnect();
  }
});

const FW_FIELD_MAP: Record<string, string> = {
  chain: 'chain', action: 'action', protocol: 'protocol', comment: 'comment', disabled: 'disabled',
  src_address: 'src-address', dst_address: 'dst-address',
  src_port: 'src-port', dst_port: 'dst-port',
  in_interface: 'in-interface', out_interface: 'out-interface',
  in_interface_list: 'in-interface-list', out_interface_list: 'out-interface-list',
  connection_state: 'connection-state', jump_target: 'jump-target',
  log: 'log', log_prefix: 'log-prefix',
  src_address_list: 'src-address-list', dst_address_list: 'dst-address-list',
};

/**
 * Map a firewall form body to RouterOS properties. When editing (keepEmpty),
 * an empty value is kept, meaning "clear this" (DeviceCollector.setItem
 * unsets it); dropping it left the old value on the device (P2-10).
 */
function bodyToRosParams(body: Record<string, unknown>, keepEmpty = false): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [jsKey, rosKey] of Object.entries(FW_FIELD_MAP)) {
    const val = body[jsKey];
    if (val === undefined || val === null) continue;
    if (val === '' && !keepEmpty) continue;
    params[rosKey] = String(val);
  }
  return params;
}

// Firewall filter writes run under Change Guard with a simulated change, so the
// lockout check sees the rule as it will be: a toggle that sends only
// disabled=no, a move or a delete used to skip the check (outside review P2-8).
// `force` is the older name for confirm_lockout and is still accepted.

/**
 * Rule tags (#369): a filter or NAT rule that logs gets a tag in its log
 * prefix, unique across the device's filter and NAT rules, so its log lines
 * lead back to it. An edited rule keeps the tag it had.
 */
async function withRuleTag(c: DeviceCollector, params: Record<string, string>, family: FirewallFamily,
  edit?: { table: 'filter' | 'nat'; id: string }): Promise<Record<string, string>> {
  const sent = tagOf(params['log-prefix']);
  if (!(params.log === 'yes' || params.log === 'true') || (sent && edit)) return params;
  const [filter, nat] = await Promise.all([
    c.getFirewallRules(family).catch(() => [] as Record<string, string>[]),
    c.getNatRules(family).catch(() => [] as Record<string, string>[]),
  ]);
  // A new rule that comes with a tag another rule has (a Duplicate, #701) gets its own.
  if (sent) return freshTagParams(params, tagsIn(filter, nat));
  const current = edit ? (edit.table === 'filter' ? filter : nat).find((r) => r['.id'] === edit.id) : undefined;
  const had = tagOf(current?.['log-prefix']);
  // Only log-prefix sent leaves the device's prefix as it is: tag that.
  const prefix = 'log-prefix' in params ? params['log-prefix'] : current?.['log-prefix'];
  if (had) return { ...params, 'log-prefix': withTag(prefix, had) };
  return tagParams({ ...params, 'log-prefix': prefix ?? '' }, tagsIn(filter, nat));
}

// ─── Zone-based firewall (#369 phase 2) ──────────────────────────────────────
// A zone is an interface list; the matrix (deny, allow, or some services from
// each zone to each other zone and to the router) is kept here and compiled
// into the whole IPv4 filter table, and the IPv6 one too when chosen (#565).
// See utils/zoneFirewall.ts.

interface ZoneRow { config: ZoneConfig; desired: CompiledRule[]; desired_v6: CompiledRule[] | null; enabled: boolean; applied_at: string | null; applied_by: string | null }
const zoneRow = (id: string) => queryOne<ZoneRow>(
  `SELECT config, desired, desired_v6, enabled, applied_at, applied_by FROM firewall_zone_configs WHERE device_id = $1`, [id]);
/** The zones manage the IPv6 table too. */
const zonesCoverV6 = (row: ZoneRow | null | undefined) => !!row?.enabled && row.config?.ipv6 === true;
const isYes = (v: string | undefined) => v === 'true' || v === 'yes';

/** Refuse a hand edit to a filter table while zones manage it: IPv4, or IPv6 when they cover it (#565). */
async function zoneManaged(req: Request, res: Response, family: FirewallFamily): Promise<boolean> {
  const row = await zoneRow(String(req.params.id));
  if (!row?.enabled || (family === 'ipv6' && !zonesCoverV6(row))) return false;
  res.status(409).json({
    error: 'Zones manage this firewall, so its rules change from the Zones card. Turn zones off to edit rules by hand.',
    zone_managed: true,
  });
  return true;
}

type ZoneLiveContext = Awaited<ReturnType<DeviceCollector['getZoneContext']>>;
const zoneLists = (live: ZoneLiveContext) => live.lists
  .filter((l) => l.name && !isYes(l.builtin) && !BUILTIN_LISTS.includes(l.name))
  .map((l) => l.name);

/** Errors, warnings and the compiled rules for a zone request, against what the device has now. */
function zonePlan(body: unknown, live: ZoneLiveContext, managerIp: string | null, row: ZoneRow | null | undefined) {
  const enabled = !!row?.enabled;
  const { input, errors } = parseZoneInput(body, { lists: zoneLists(live), interfaces: live.interfaces.map((i) => i.name).filter(Boolean) });
  const elig = zoneEligibility(live.filter);
  if (!enabled && !elig.ok) {
    errors.eligibility = `This device has ${elig.foreign} filter rule${elig.foreign === 1 ? '' : 's'} that ${elig.foreign === 1 ? "isn't" : "aren't"} MikroTik's defaults. `
      + 'Zones replace the whole filter table, so they can only start from an empty table or the defaults.';
  }
  // IPv6 (#565): the same, for the IPv6 table, the first time it's included.
  if (input?.config.ipv6) {
    if (live.filter6 === null) errors.ipv6 = "This device has no IPv6 firewall (the ipv6 package is off), so the zones can't cover IPv6.";
    else if (!zonesCoverV6(row)) {
      const e6 = zoneEligibility(live.filter6);
      if (!e6.ok) {
        errors.eligibility = `The IPv6 firewall has ${e6.foreign} filter rule${e6.foreign === 1 ? '' : 's'} that ${e6.foreign === 1 ? "isn't" : "aren't"} MikroTik's defaults. `
          + 'Zones replace the whole IPv6 filter table too, so it can only start from an empty table or the defaults. Untick IPv6, or clear those rules first.';
      }
    }
  }
  if (!input || errors.eligibility || errors.ipv6) return { input: null, errors, warnings: [] as string[], loose: [] };
  const warnings: string[] = [];
  const loose = unzonedWarnings(unzoned(live.addresses, input.members, live.members));
  warnings.push(...loose.map((l) => l.warning));
  const ports = new Set(live.interfaces.filter((i) => isYes(i.slave)).map((i) => i.name));
  for (const z of input.config.zones) {
    const inZone = (input.members[z] ?? []).filter((i) => ports.has(i));
    if (inZone.length) {
      const many = inZone.length > 1;
      warnings.push(`${z} has bridge ports (${inZone.slice(0, 3).join(', ')}${inZone.length > 3 ? ', …' : ''}), so its rules won't match `
        + `traffic through ${many ? 'them' : 'it'}: traffic between bridge ports is switched past the firewall, and routed traffic shows up on the bridge. `
        + `Put the bridge or a VLAN interface in ${z} instead, or take ${many ? 'the ports' : 'the port'} out of the bridge to route ${many ? 'them' : 'it'} on ${many ? 'their' : 'its'} own.`);
    }
  }
  const empty = input.config.zones.filter((z) => !(input.members[z] ?? []).length && !live.members.some((m) => m.list === z && isYes(m.dynamic)));
  if (empty.length) warnings.push(`${empty.join(', ')} ${empty.length === 1 ? 'has' : 'have'} no interfaces yet.`);
  if (!managerIp) warnings.push("MikroMan couldn't see its own address on this device, so there's no rule that always lets it in. Change Guard still checks the change before it sticks.");
  const hosts = zoneHosts(input.config);
  if (hosts.length) {
    warnings.push(`The router looks up ${hosts.join(', ')} with its own DNS (IP > DNS) and keeps ${hosts.length === 1 ? 'an address list' : 'address lists'} `
      + `of what ${hosts.length === 1 ? 'it resolves' : 'they resolve'} to. If it can't resolve a name, rules using it match nothing.`);
  }
  if (!input.config.zones.some((z) => input.config.policies[pairKey(z, ROUTER)])) {
    warnings.push('No zone can reach the router. Only the manager and replies to the router\'s own connections get in.');
  }
  const hasLoopback = live.interfaces.some((i) => i.name === 'lo' && i.type === 'loopback');
  const zctx = { services: live.services, rosMajor: live.rosMajor, fasttrackHwOffload: live.fasttrackHwOffload, managerIp, hasLoopback };
  const desired = compileZones(input.config, zctx);
  const desired6 = input.config.ipv6 ? compileZones(input.config, { ...zctx, family: 'ipv6' }) : null;
  if (desired6 && enabled && !zonesCoverV6(row)) warnings.push('The IPv6 filter table will be replaced by the zones\' rules, as the IPv4 one was.');
  return { input, errors, warnings, loose, desired, desired6 };
}

/** The zones this device had when it was last removed from the manager (#713), while it has no setup of its own that is on. */
interface KeptZones { config: ZoneConfig; desired: CompiledRule[]; desired_v6: CompiledRule[] | null; applied_at: string | null; removed_at: string }
/** Whether an account may have zones back that were kept in this site (k) for this device (d): the same site, or an account that sees them all. */
const KEPT_HERE = '($2::boolean OR k.site_id IS NOT DISTINCT FROM d.site_id)';
const keptZones = (device: DeviceRow, row: ZoneRow | null | undefined, everySite: boolean) => {
  const serial = (device as unknown as { serial_number?: string | null }).serial_number;
  return row?.enabled || !serial ? Promise.resolve(null)
    : queryOne<KeptZones>(`SELECT k.config, k.desired, k.desired_v6, k.applied_at, k.removed_at
        FROM devices d JOIN firewall_zone_kept k ON k.serial_number = d.serial_number WHERE d.id = $1 AND ${KEPT_HERE}`, [device.id, everySite]);
};

// GET /api/devices/:id/firewall/zones — the zone setup, what the device has
// to build it from, and whether the device still matches the last apply.
router.get('/:id/firewall/zones', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const row = await zoneRow(req.params.id);
  const c = new DeviceCollector(deviceRow);
  try {
    await c.connect();
    const live = await c.getZoneContext();
    const managerIp = await managerAddressOf(c, deviceRow);
    const elig = zoneEligibility(live.filter);
    const kept = await keptZones(deviceRow, row, !isSiteScoped(req.user));
    // By interface: a router with thousands of sessions has as many addresses (#748).
    const addressesOf = new Map<string, string[]>();
    for (const a of live.addresses) {
      if (isYes(a.disabled)) continue;
      const name = a['actual-interface'] || a.interface;
      const list = addressesOf.get(name);
      if (list) list.push(a.address); else addressesOf.set(name, [a.address]);
    }
    // Firewall Logs' zone columns (#415) follow what the device has now.
    if (row?.enabled && row.config?.zones) {
      await query(`UPDATE firewall_zone_configs SET interface_zones = $2 WHERE device_id = $1`,
        [req.params.id, JSON.stringify(interfaceZones(row.config.zones, live.members))]);
    }
    return res.json({
      enabled: !!row?.enabled,
      config: row?.config ?? null,
      applied_at: row?.applied_at ?? null,
      applied_by: row?.applied_by ?? null,
      // Its zones from before it was removed and added again (#713), and whether the device still matches them.
      kept: kept ? {
        zones: kept.config.zones, applied_at: kept.applied_at, removed_at: kept.removed_at,
        matches: !zoneDrift(live.filter, kept.desired) && !(kept.desired_v6 && live.filter6 && zoneDrift(live.filter6, kept.desired_v6)),
      } : null,
      eligible: elig.ok,
      foreign_rules: elig.foreign,
      lists: zoneLists(live).map((name) => ({
        name,
        members: live.members.filter((m) => m.list === name).map((m) => ({ interface: m.interface, dynamic: isYes(m.dynamic) })),
      })),
      interfaces: live.interfaces.filter((i) => i.name).map((i) => ({
        name: i.name, type: i.type ?? '', running: isYes(i.running), disabled: isYes(i.disabled), bridge_port: isYes(i.slave),
        addresses: addressesOf.get(i.name) ?? [], comment: i.comment ?? '',
      })),
      manager_ip: managerIp,
      drift: row?.enabled ? zoneDrift(live.filter, row.desired) : null,
      // IPv6 (#565): whether the device has it, can start, and still matches.
      ipv6_available: live.filter6 !== null,
      eligible_v6: live.filter6 ? zonesCoverV6(row) || zoneEligibility(live.filter6).ok : false,
      foreign_rules_v6: live.filter6 ? zoneEligibility(live.filter6).foreign : 0,
      drift_v6: zonesCoverV6(row) && row?.desired_v6 && live.filter6 ? zoneDrift(live.filter6, row.desired_v6) : null,
      outdated: row?.enabled ? zoneRulesOutdated(row.desired, live.interfaces.some((i) => i.name === 'lo' && i.type === 'loopback')) : [],
      services: { forward: Object.entries(FORWARD_SERVICES).map(([key, s]) => ({ key, label: s.label })), router: Object.entries(ROUTER_SERVICES).map(([key, s]) => ({ key, label: s.label })) },
    });
  } finally {
    c.disconnect();
  }
});

// POST /api/devices/:id/firewall/zones/plan { config, members } — what an
// apply would do: errors, warnings, the rules and the counts. Changes nothing.
router.post('/:id/firewall/zones/plan', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const row = await zoneRow(req.params.id);
  const c = new DeviceCollector(deviceRow);
  try {
    await c.connect();
    const live = await c.getZoneContext();
    const managerIp = await managerAddressOf(c, deviceRow);
    const p = zonePlan(req.body, live, managerIp, row);
    if (!p.input || !p.desired) return res.json({ errors: p.errors, warnings: p.warnings, rules: [], changes: null });
    const rules = planApply(live.filter, p.desired);
    const rules6 = p.desired6 && live.filter6 ? planApply(live.filter6, p.desired6) : null;
    const members = planMembers(zoneLists(live), live.members, p.input.members);
    const hostLists = planHostLists(live.hostEntries, zoneHosts(p.input.config));
    return res.json({
      errors: p.errors, warnings: p.warnings,
      // The warnings about interfaces in no zone, with the names they leave out (#748): the form shows them when asked.
      unzoned: p.loose,
      rules: p.desired.map((r) => ({ ...r.params, hidden: r.hidden, description: r.description })),
      rules_v6: p.desired6 ? p.desired6.map((r) => ({ ...r.params, hidden: r.hidden, description: r.description })) : null,
      changes: {
        add: rules.add.length, remove: rules.remove.length, keep: rules.keep,
        ...(rules6 ? { v6: { add: rules6.add.length, remove: rules6.remove.length, keep: rules6.keep } } : {}),
        host_lists_added: hostLists.add.map((e) => e.list), host_lists_removed: hostLists.remove.map((e) => e.list),
        lists: members.createLists, members_added: members.addMembers, members_removed: members.removeMembers.map(({ list, interface: i }) => ({ list, interface: i })),
      },
    });
  } finally {
    c.disconnect();
  }
});

// PUT /api/devices/:id/firewall/zones { config, members, confirm_lockout? }
// Applies the zones in one guarded change: lists and members, then the filter
// table made to match (rules already right stay, with their counters).
router.put('/:id/firewall/zones', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const row = await zoneRow(req.params.id);
  const reader = new DeviceCollector(deviceRow);
  let live: ZoneLiveContext;
  let managerIp: string | null;
  try {
    await reader.connect();
    live = await reader.getZoneContext();
    managerIp = await managerAddressOf(reader, deviceRow);
  } finally {
    reader.disconnect();
  }
  const p = zonePlan(req.body, live, managerIp, row);
  if (!p.input || !p.desired) return res.status(400).json({ error: Object.values(p.errors)[0], errors: p.errors });
  const { config } = p.input;
  const desired = p.desired;
  const rules = planApply(live.filter, desired);
  const members = planMembers(zoneLists(live), live.members, p.input.members);
  // Hostnames in rules (#369): their address lists go in before the rules
  // that match them, and lists no rule uses any more go after.
  const hostLists = planHostLists(live.hostEntries, zoneHosts(config));
  // IPv6 (#565): the same for the IPv6 table and its host lists.
  const desired6 = p.desired6 ?? null;
  const rules6 = desired6 && live.filter6 ? planApply(live.filter6, desired6) : null;
  const hostLists6 = desired6 ? planHostLists(live.hostEntries6, zoneHosts(config)) : null;
  const changes: PlannedChange[] = [
    ...members.createLists.map((name): PlannedChange => ({ kind: 'interface-list.add', name })),
    ...members.addMembers.map((m): PlannedChange => ({ kind: 'interface-list.member.add', list: m.list, interface: m.interface })),
    ...hostLists.add.map((fields): PlannedChange => ({ kind: 'address-list.add', fields })),
    ...(rules.hotspotToTop ? [{ kind: 'firewall.move', ruleId: rules.hotspotToTop.id, destination: rules.hotspotToTop.before } as PlannedChange] : []),
    ...rules.add.map((a): PlannedChange => ({ kind: 'firewall.add', fields: a.params, ...(a.placeBefore ? { placeBefore: a.placeBefore } : {}) })),
    ...rules.remove.map((r): PlannedChange => ({ kind: 'firewall.remove', ruleId: r.id })),
    ...members.removeMembers.map((m): PlannedChange => ({ kind: 'interface-list.member.remove', memberId: m.id })),
    ...hostLists.remove.map((e): PlannedChange => ({ kind: 'address-list.remove', entryId: e.id })),
  ];
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const summary = `Zones: ${n(config.zones.length, 'zone')}; ${n(rules.add.length, 'rule')} added, ${rules.remove.length} removed`
    + (rules6 ? `; IPv6 ${rules6.add.length} added, ${rules6.remove.length} removed` : '');
  // Change Guard doesn't simulate the IPv6 firewall: a device it manages over
  // IPv6 needs auto-revert armed, as for any IPv6 firewall change.
  const requireProtection = !!rules6 && !managedOverIpv4(deviceRow.ip_address);
  await withGuardedChange(req.params.id, req, res, { kind: 'firewall.zones', summary, change: { kind: 'batch', changes }, ...(requireProtection ? { requireProtection } : {}) }, async (c) => {
    let wrote = false;
    try {
      for (const name of members.createLists) { await c.addInterfaceList(name); wrote = true; }
      for (const m of members.addMembers) { await c.addInterfaceListMember(m.list, m.interface); wrote = true; }
      for (const e of hostLists.add) { await c.addAddressListEntry(e); wrote = true; }
      // A hotspot's rules go just above RouterOS's placeholder: at the top,
      // ahead of the zones' drops (#517). It moves before anything is added.
      if (rules.hotspotToTop) { await c.moveFirewallRule(rules.hotspotToTop.id, rules.hotspotToTop.before); wrote = true; }
      // New rules go in disabled, then are turned on with the drops last, so
      // no step in between drops more than before: a final drop added ahead
      // of the accepts in its zone's chain cut the manager's new connections.
      const preview = !!previewContext();
      for (const a of rules.add) {
        const params = { ...a.params, ...(preview ? {} : { disabled: 'yes' }), ...(a.placeBefore ? { 'place-before': a.placeBefore } : {}) };
        await c.addFirewallRule(params);
        wrote = true;
      }
      if (!preview && rules.add.length) {
        const before = new Set(live.filter.map((r) => r['.id']));
        const added = (await c.getFirewallRules()).filter((r) => !before.has(r['.id']) && isYes(r.disabled) && !isYes(r.dynamic));
        const drop = (r: Record<string, string>) => ['drop', 'reject', 'tarpit'].includes(r.action);
        for (const r of [...added.filter((r) => !drop(r)), ...added.filter(drop)]) await c.updateFirewallRule(r['.id'], { disabled: 'no' });
      }
      for (const r of rules.remove) { await c.deleteFirewallRule(r.id); wrote = true; }
      // The IPv6 table the same way (#565): host lists, rules in disabled and
      // turned on with the drops last, then what's no longer wanted.
      if (rules6 && hostLists6 && live.filter6) {
        for (const e of hostLists6.add) { await c.addAddressListEntry(e, 'ipv6'); wrote = true; }
        for (const a of rules6.add) {
          await c.addFirewallRule({ ...a.params, ...(preview ? {} : { disabled: 'yes' }), ...(a.placeBefore ? { 'place-before': a.placeBefore } : {}) }, 'ipv6');
          wrote = true;
        }
        if (!preview && rules6.add.length) {
          const before6 = new Set(live.filter6.map((r) => r['.id']));
          const added6 = (await c.getFirewallRules('ipv6')).filter((r) => !before6.has(r['.id']) && isYes(r.disabled) && !isYes(r.dynamic));
          const drop = (r: Record<string, string>) => ['drop', 'reject', 'tarpit'].includes(r.action);
          for (const r of [...added6.filter((r) => !drop(r)), ...added6.filter(drop)]) await c.updateFirewallRule(r['.id'], { disabled: 'no' }, 'ipv6');
        }
        for (const r of rules6.remove) { await c.deleteFirewallRule(r.id, 'ipv6'); wrote = true; }
        for (const e of hostLists6.remove) { await c.removeAddressListEntry(e.id, 'ipv6'); wrote = true; }
      }
      for (const m of members.removeMembers) { await c.removeInterfaceListMember(m.id); wrote = true; }
      for (const e of hostLists.remove) { await c.removeAddressListEntry(e.id); wrote = true; }
    } catch (err) {
      throw stepFailure(err, wrote);
    }
    if (!previewContext()) {
      await query(
        `INSERT INTO firewall_zone_configs (device_id, config, desired, enabled, applied_at, applied_by, updated_at, interface_zones, desired_v6)
         VALUES ($1, $2, $3, TRUE, NOW(), $4, NOW(), $5, $6)
         ON CONFLICT (device_id) DO UPDATE SET config = $2, desired = $3, enabled = TRUE, applied_at = NOW(), applied_by = $4, updated_at = NOW(),
           interface_zones = $5, desired_v6 = $6`,
        [req.params.id, JSON.stringify(config), JSON.stringify(desired), req.user?.username ?? null,
          // The members as this apply leaves them: its static ones, plus the dynamic ones it doesn't touch.
          JSON.stringify(interfaceZones(config.zones, [
            ...live.members.filter((m) => isYes(m.dynamic)),
            ...Object.entries(p.input.members).flatMap(([list, ifaces]) => ifaces.map((i) => ({ list, interface: i }))),
          ])),
          // Unticking IPv6 stops managing that table; its rules stay as they are.
          desired6 ? JSON.stringify(desired6) : null]);
    }
    const nothing = !rules.add.length && !rules.remove.length && !changes.length && !rules6?.add.length && !rules6?.remove.length;
    const v6text = rules6 ? ` IPv6: ${n(rules6.add.length, 'rule')} added, ${rules6.remove.length} removed, ${rules6.keep} kept.` : '';
    return {
      message: nothing ? 'The firewall already matches the zones.' : `Applied: ${n(rules.add.length, 'rule')} added, ${rules.remove.length} removed, ${rules.keep} kept.${v6text}`,
      added: rules.add.length, removed: rules.remove.length, kept: rules.keep,
    };
  });
});

// POST /api/devices/:id/firewall/zones/restore — take back the zones the device
// had when it was last removed (#713). Nothing is written to the device: what
// has changed on it since shows as a change from the zones, as any hand edit does.
router.post('/:id/firewall/zones/restore', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const taken = await query<{ device_id: number }>(
    `INSERT INTO firewall_zone_configs (device_id, config, desired, desired_v6, interface_zones, enabled, applied_at, applied_by, updated_at)
     SELECT d.id, k.config, k.desired, k.desired_v6, k.interface_zones, TRUE, k.applied_at, k.applied_by, NOW()
       FROM devices d JOIN firewall_zone_kept k ON k.serial_number = d.serial_number WHERE d.id = $1 AND ${KEPT_HERE}
     ON CONFLICT (device_id) DO UPDATE SET config = EXCLUDED.config, desired = EXCLUDED.desired, desired_v6 = EXCLUDED.desired_v6,
       interface_zones = EXCLUDED.interface_zones, enabled = TRUE, applied_at = EXCLUDED.applied_at, applied_by = EXCLUDED.applied_by, updated_at = NOW()
       WHERE NOT firewall_zone_configs.enabled
     RETURNING device_id`, [req.params.id, !isSiteScoped(req.user)]);
  if (!taken.length) return res.status(409).json({ error: 'There are no saved zones for this device, or its zones are already on.' });
  await query(`DELETE FROM firewall_zone_kept k USING devices d WHERE d.id = $1 AND k.serial_number = d.serial_number`, [req.params.id]);
  return res.json({ message: 'Zones are on again. Nothing on the device was changed.' });
});

// DELETE /api/devices/:id/firewall/zones — stop managing the firewall with
// zones. The rules stay on the device as ordinary rules; nothing is written.
router.delete('/:id/firewall/zones', requireWrite, async (req, res) => {
  const r = await query(`UPDATE firewall_zone_configs SET enabled = FALSE, updated_at = NOW() WHERE device_id = $1 AND enabled RETURNING device_id`, [req.params.id]);
  if (!r.length) return res.status(404).json({ error: 'Zones are not on for this device.' });
  return res.json({ message: 'Zones are off. The rules stay on the device and can be edited by hand.' });
});

// POST /api/devices/:id/firewall/tag-logging[?family=ipv6] — tag every logging
// rule that has no tag yet, filter and NAT (#369). Only log prefixes change.
router.post('/:id/firewall/tag-logging', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'firewall.tag-logging', summary: `Tag the ${family === 'ipv6' ? 'IPv6 ' : ''}firewall rules that log` },
    async (c) => {
      const [filter, nat] = await Promise.all([c.getFirewallRules(family), c.getNatRules(family).catch(() => [] as Record<string, string>[])]);
      const taken = tagsIn(filter, nat);
      const forFilter = planTags(filter, taken);
      for (const t of forFilter) taken.add(tagOf(t.to)!);
      const forNat = planTags(nat, taken);
      for (const t of forFilter) await c.updateFirewallRule(t.id, { 'log-prefix': t.to }, family);
      for (const t of forNat) await c.updateNatRule(t.id, { 'log-prefix': t.to }, family);
      const n = forFilter.length + forNat.length;
      return { tagged: n, message: n ? `Tagged ${n} rule${n === 1 ? '' : 's'}` : 'Every rule that logs already has a tag' };
    });
});

// POST /api/devices/:id/firewall[?family=ipv6]
router.post('/:id/firewall', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  const { chain, action } = req.body;
  if (!chain || !action) return res.status(400).json({ error: 'chain and action are required' });
  // Where it goes (a Duplicate goes right after its original, #701): before this rule, else at the end.
  const placeBefore = req.body.place_before === undefined || req.body.place_before === '' ? undefined : String(req.body.place_before);
  if (placeBefore !== undefined && !/^\*[0-9A-Fa-f]{1,8}$/.test(placeBefore)) {
    return res.status(400).json({ error: 'place_before must be a rule id such as *1A' });
  }
  const params = bodyToRosParams(req.body);
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'firewall.add', `Add ${chain} ${action} IPv6 firewall rule`)
    : { kind: 'firewall.add', summary: `Add ${chain} ${action} firewall rule`, change: { kind: 'firewall.add', fields: params, placeBefore } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => {
      const tagged = await withRuleTag(c, params, family);
      await c.addFirewallRule(placeBefore ? { ...tagged, 'place-before': placeBefore } : tagged, family);
      return { message: 'Rule added' };
    });
});

// PUT /api/devices/:id/firewall/:ruleId[?family=ipv6]
router.put('/:id/firewall/:ruleId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  const params = bodyToRosParams(req.body, true);
  const ruleId = req.params.ruleId;
  const summary = (Object.keys(params).length === 1 && 'disabled' in params
    ? `${params.disabled === 'yes' || params.disabled === 'true' ? 'Disable' : 'Enable'} firewall rule`
    : 'Edit firewall rule').replace('firewall', family === 'ipv6' ? 'IPv6 firewall' : 'firewall');
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'firewall.set', summary)
    : { kind: 'firewall.set', summary, change: { kind: 'firewall.set', ruleId, fields: params } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.updateFirewallRule(ruleId, await withRuleTag(c, params, family, { table: 'filter', id: ruleId }), family); return { message: 'Rule updated' }; });
});

// POST /api/devices/:id/firewall/move[?family=ipv6]  { id, destination? }
router.post('/:id/firewall/move', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  const { id, destination } = req.body;
  if (!id) return res.status(400).json({ error: 'id is required' });
  const ruleId = String(id);
  const dest = destination ? String(destination) : undefined;
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'firewall.move', 'Move IPv6 firewall rule')
    : { kind: 'firewall.move', summary: 'Move firewall rule', change: { kind: 'firewall.move', ruleId, destination: dest } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.moveFirewallRule(ruleId, dest, family); return { message: 'Rule moved' }; });
});

// POST /api/devices/:id/firewall/bulk[?family=ipv6]  { ids, action, position?, destination?, comment? }
// Several filter rules at once (#591): enable, disable, delete, move or
// comment them, as one change under Change Guard.
router.post('/:id/firewall/bulk', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  const parsed = parseBulkRequest(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  // Planned against the rules as they are now, read once over a short connection.
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const reader = new DeviceCollector(deviceRow);
  let rules: Record<string, string>[];
  try {
    await reader.connect();
    rules = await reader.getFirewallRules(family);
  } catch (err) {
    return res.status(502).json({ error: `Couldn't read the firewall rules: ${(err as Error).message}` });
  } finally {
    reader.disconnect();
  }
  const plan = planBulk(rules, parsed, family);
  if ('error' in plan) return res.status(409).json({ error: plan.error });
  if (plan.steps.length === 0) return res.json({ message: 'Nothing to change: the rules are already that way.', changed: 0 });
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, `firewall.bulk-${parsed.action}`, plan.summary)
    : { kind: `firewall.bulk-${parsed.action}`, summary: plan.summary, change: { kind: 'batch', changes: plan.changes } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta, async (c) => {
    let wrote = false;
    try {
      for (const s of plan.steps) {
        if (s.op === 'set') await c.updateFirewallRule(s.id, s.fields, family);
        else if (s.op === 'remove') await c.deleteFirewallRule(s.id, family);
        else await c.moveFirewallRule(s.id, s.destination, family);
        wrote = true;
      }
    } catch (err) {
      throw stepFailure(err, wrote);
    }
    return { message: plan.done, changed: plan.steps.length };
  });
});

// ─── Port tags (#590) ─────────────────────────────────────────────────────────
// Kept in the manager only: nothing here is sent to the device.

// GET /api/devices/:id/port-tags — what the faceplate colors ports by (Port colors) and the tags on each port.
router.get('/:id/port-tags', async (req, res) => {
  const dev = await queryOne<{ port_color_mode: string }>(`SELECT port_color_mode FROM devices WHERE id = $1`, [req.params.id]);
  if (!dev) return res.status(404).json({ error: 'Device not found' });
  const rows = await query<{ interface: string; tag_id: number }>(
    `SELECT a.interface, a.tag_id FROM port_tag_assignments a JOIN port_tags t ON t.id = a.tag_id
      WHERE a.device_id = $1 ORDER BY lower(t.name)`, [req.params.id]);
  const ports: Record<string, number[]> = {};
  for (const r of rows) (ports[r.interface] ??= []).push(r.tag_id);
  return res.json({ mode: dev.port_color_mode, ports });
});

// PUT /api/devices/:id/port-tags { ports[], add?: tagId[], remove?: tagId[] }
router.put('/:id/port-tags', requireWrite, async (req, res) => {
  const change = portTagChange(req.body);
  if ('error' in change) return res.status(400).json({ error: change.error });
  const ids = [...change.add, ...change.remove];
  const known = await query<{ id: number }>(`SELECT id FROM port_tags WHERE id = ANY($1::int[])`, [ids]);
  if (known.length !== ids.length) return res.status(409).json({ error: 'One of the tags no longer exists. Refresh and try again.' });
  if (change.add.length) {
    await query(
      `INSERT INTO port_tag_assignments (tag_id, device_id, interface)
       SELECT t, $1, p FROM unnest($2::int[]) t CROSS JOIN unnest($3::text[]) p
       ON CONFLICT DO NOTHING`, [req.params.id, change.add, change.ports]);
  }
  if (change.remove.length) {
    await query(`DELETE FROM port_tag_assignments WHERE device_id = $1 AND tag_id = ANY($2::int[]) AND interface = ANY($3::text[])`,
      [req.params.id, change.remove, change.ports]);
  }
  return res.json({ message: 'Tags saved' });
});

// PUT /api/devices/:id/port-colors { mode: off | tags | vlans | bridges | dot1x | speed } — what this device's faceplate colors ports by.
const PORT_COLOR_MODES = ['off', 'tags', 'vlans', 'bridges', 'dot1x', 'speed'];
router.put('/:id/port-colors', requireWrite, async (req, res) => {
  const mode = req.body?.mode;
  if (!PORT_COLOR_MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${PORT_COLOR_MODES.join(', ')}` });
  const rows = await query(`UPDATE devices SET port_color_mode = $1 WHERE id = $2 RETURNING id`, [mode, req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Device not found' });
  return res.json({ mode });
});

// ─── Quick rules (#330) ───────────────────────────────────────────────────────

function quickOptions(src: Record<string, unknown>): { preset: QuickPreset | null; options: QuickOptions } {
  const str = (k: string) => (src[k] === undefined || src[k] === null ? '' : String(src[k]).trim());
  const ref = (k: string): IfaceRef | undefined => {
    const name = str(k);
    if (!name) return undefined;
    return { kind: str(`${k}_kind`) === 'interface' ? 'interface' : 'list', name };
  };
  const listOf = (k: string) => {
    const v = src[k];
    const items = Array.isArray(v) ? v.map(String) : str(k).split(',');
    return items.map((x) => x.trim()).filter(Boolean);
  };
  const preset = str('preset') as QuickPreset;
  return {
    preset: QUICK_PRESETS.includes(preset) ? preset : null,
    options: {
      wan: ref('wan'), lan: ref('lan'),
      fasttrack: src.fasttrack === true || str('fasttrack') === '1' || str('fasttrack') === 'true',
      list: str('list') || undefined, addresses: listOf('addresses'), services: listOf('services'),
      banTime: (str('ban_time') || undefined) as QuickOptions['banTime'],
    },
  };
}

/** The manager's own address as the device sees it, or null. */
async function managerAddressOf(collector: DeviceCollector, device: DeviceRow): Promise<string | null> {
  const deviceIp = collector.apiRemoteAddress() || device.ip_address;
  const conns = await readApiConnections(collector.batchReader(), deviceIp, device.api_port).catch(() => []);
  const managerIp = managerIpFromConntrack({ mgmtConnections: conns, managerLocalPort: collector.apiLocalPort() ?? null } as unknown as DeviceSnapshot, device.api_port);
  if (managerIp) return managerIp;
  // Conntrack is off on most switches: the manager's API session in
  // /user/active says the same, when it's the only address for that login.
  const active = await collector.commandRunner().execute('/user/active/print', { '.proplist': 'name,address,via' }).catch(() => null);
  return active ? managerAddressFromActive(active, device.api_username) : null;
}

/** Read what a preset plans against, including the manager's own address as the device sees it. */
async function quickPlanFor(collector: DeviceCollector, device: DeviceRow, family: FirewallFamily, preset: QuickPreset, options: QuickOptions) {
  const live = await collector.getQuickRuleContext(family);
  const managerIp = preset === 'management-access' || preset === 'brute-force' ? await managerAddressOf(collector, device) : null;
  // How the manager reaches the device: IPv6 rules can't cut off a manager on IPv4.
  const managerFamily = net.isIP(collector.apiRemoteAddress() || device.ip_address) === 6 ? 'ipv6' as const : 'ip' as const;
  const plan = planPreset(preset, options, { family, ...live, managerIp, managerFamily });
  // Only an address of this family is added for it, so only that one is named.
  return { live, managerIp: managerIp && net.isIP(managerIp) === (family === 'ipv6' ? 6 : 4) ? managerIp : null, plan };
}

// GET /api/devices/:id/firewall/interfaces — interface and interface-list names
// for the rule editors' pickers (#600). Changes nothing.
router.get('/:id/firewall/interfaces', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getInterfaceNames());
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/firewall/quick?family=&preset=&lan=&lan_kind=&wan=&wan_kind=&fasttrack=&list=&addresses=&services=
// The plan, and what the form offers (interface lists, interfaces, services). Changes nothing.
router.get('/:id/firewall/quick', async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const { preset, options } = quickOptions(req.query as Record<string, unknown>);
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const { live, managerIp, plan } = await quickPlanFor(collector, deviceRow, family, preset ?? 'input-basics', options);
    return res.json({
      ...(preset ? plan : { steps: [], errors: { preset: 'Choose a preset.' }, notes: [] }),
      interface_lists: live.interfaceLists.filter((n) => !['all', 'none', 'dynamic', 'static'].includes(n)),
      interfaces: live.interfaces,
      services: live.services.filter((s) => s.name).map((s) => ({ name: s.name, port: s.port, disabled: s.disabled === 'true' })),
      manager_ip: managerIp,
      // Brute-force protection: what's running, so the form starts with it ticked.
      vpn: live.vpn,
      bf_defaults: bfDefaults({ family, ...live, managerIp }),
    });
  } catch (err) {
    if (family === 'ipv6' && ipv6Unavailable(res, err, 'filter')) return;
    throw err;
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/firewall/quick[?family=ipv6] { preset, lan, lan_kind, wan, wan_kind, fasttrack, list, addresses, services }
// Adds what the plan doesn't skip, in one guarded change: Change Guard checks the
// whole preset against the manager's connection before anything is added.
router.post('/:id/firewall/quick', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const { preset, options } = quickOptions((req.body ?? {}) as Record<string, unknown>);
  if (!preset) return res.status(400).json({ error: 'Choose a preset.', errors: { preset: 'Choose a preset.' } });
  // Masquerade is NAT only; the rest add filter rules, which zones own.
  if (preset !== 'masquerade' && await zoneManaged(req, res, family)) return;
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  let plan: Awaited<ReturnType<typeof quickPlanFor>>;
  const reader = new DeviceCollector(deviceRow);
  try {
    await reader.connect();
    plan = await quickPlanFor(reader, deviceRow, family, preset, options);
  } catch (err) {
    if (family === 'ipv6' && ipv6Unavailable(res, err, 'filter')) return;
    throw err;
  } finally {
    reader.disconnect();
  }
  const { plan: p, live } = plan;
  if (Object.keys(p.errors).length) return res.status(400).json({ error: Object.values(p.errors)[0], errors: p.errors });
  const todo = p.steps.filter((s) => !s.skip);
  if (!todo.length) return res.json({ message: 'Everything in this preset is already there, so nothing was added.', added: 0 });

  const anchor = topAnchor(live.filter);
  // Address lists first (the accept rule names them), then the top rules in order, the bottom ones, NAT.
  const ordered = [
    ...todo.filter((s) => s.table === 'address-list'),
    ...todo.filter((s) => s.table === 'filter' && s.placement === 'top'),
    ...todo.filter((s) => s.table === 'filter' && s.placement === 'bottom'),
    ...todo.filter((s) => s.table === 'nat'),
  ];
  const changes: PlannedChange[] = ordered.flatMap((s): PlannedChange[] => {
    if (s.table === 'address-list') return [{ kind: 'address-list.add', fields: s.params }];
    if (s.table === 'filter') return [{ kind: 'firewall.add', fields: s.params, ...(s.placement === 'top' && anchor ? { placeBefore: anchor } : {}) }];
    return [];
  });
  const label = { 'input-basics': 'input basics', 'management-access': 'management access', 'forward-basics': 'forward basics', masquerade: 'masquerade', 'brute-force': 'brute-force protection' }[preset];
  const summary = `Quick rules: ${label} (${ordered.length} ${ordered.length === 1 ? 'item' : 'items'})${family === 'ipv6' ? ', IPv6' : ''}`;
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'firewall.quick', summary)
    : { kind: 'firewall.quick', summary, change: { kind: 'batch', changes } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta, async (c) => {
    let wrote = false;
    try {
      for (const s of ordered) {
        if (s.table === 'address-list') await c.addAddressListEntry(s.params, family);
        else if (s.table === 'nat') await c.addNatRule(s.params, family);
        else await c.addFirewallRule(s.placement === 'top' && anchor ? { ...s.params, 'place-before': anchor } : s.params, family);
        wrote = true;
      }
    } catch (err) {
      // Some of the preset may be in: the restore point puts it all back.
      throw stepFailure(err, wrote);
    }
    return { message: `Added ${ordered.length} of ${p.steps.length}; ${p.steps.length - ordered.length} already there.`, added: ordered.length };
  });
});

// POST /api/devices/:id/firewall/reset-counters[?family=ipv6]
router.post('/:id/firewall/reset-counters', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    await collector.resetFirewallCounters(family);
    return res.json(await collector.getFirewallRules(family));
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
});

// DELETE /api/devices/:id/firewall/:ruleId[?family=ipv6]  (?confirm_lockout=true to override a warning)
router.delete('/:id/firewall/:ruleId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (await zoneManaged(req, res, family)) return;
  const ruleId = req.params.ruleId;
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'firewall.remove', 'Delete IPv6 firewall rule')
    : { kind: 'firewall.remove', summary: 'Delete firewall rule', change: { kind: 'firewall.remove', ruleId } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.deleteFirewallRule(ruleId, family); return { message: 'Rule deleted' }; });
});

// ─── NAT Rules ────────────────────────────────────────────────────────────────
const NAT_FIELD_MAP: Record<string, string> = {
  chain: 'chain', action: 'action', protocol: 'protocol', comment: 'comment', disabled: 'disabled',
  src_address: 'src-address', dst_address: 'dst-address',
  src_port: 'src-port', dst_port: 'dst-port',
  in_interface: 'in-interface', out_interface: 'out-interface',
  in_interface_list: 'in-interface-list', out_interface_list: 'out-interface-list',
  to_addresses: 'to-addresses', to_ports: 'to-ports',
  log: 'log', log_prefix: 'log-prefix',
};

function natBodyToRosParams(body: Record<string, unknown>, keepEmpty = false): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [jsKey, rosKey] of Object.entries(NAT_FIELD_MAP)) {
    const val = body[jsKey];
    if (val !== undefined && val !== null && (val !== '' || keepEmpty)) {
      params[rosKey] = String(val);
    }
  }
  return params;
}

// GET /api/devices/:id/nat[?family=ipv6]
router.get('/:id/nat', async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getNatRules(family));
  } catch (err) {
    if (family === 'ipv6' && ipv6Unavailable(res, err, 'nat')) return;
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
});

// NAT writes run under Change Guard. There is no model of NAT, so nothing is
// predicted, but a dst-nat or redirect that catches the manager's own traffic
// is undone automatically instead of stranding the device (outside review P2-8).

// POST /api/devices/:id/nat
router.post('/:id/nat', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const { chain, action } = req.body;
  if (!chain || !action) return res.status(400).json({ error: 'chain and action are required' });
  const params = natBodyToRosParams(req.body);
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'nat.add', `Add ${chain} ${action} IPv6 NAT rule`)
    : { kind: 'nat.add', summary: `Add ${chain} ${action} NAT rule` };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.addNatRule(await withRuleTag(c, params, family), family); return { message: 'NAT rule added' }; });
});

// PUT /api/devices/:id/nat/:ruleId[?family=ipv6]
router.put('/:id/nat/:ruleId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const params = natBodyToRosParams(req.body, true);
  const meta = family === 'ipv6' ? await ipv6WriteMeta(req.params.id, 'nat.set', 'Edit IPv6 NAT rule') : { kind: 'nat.set', summary: 'Edit NAT rule' };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.updateNatRule(req.params.ruleId, await withRuleTag(c, params, family, { table: 'nat', id: req.params.ruleId }), family); return { message: 'NAT rule updated' }; });
});

// DELETE /api/devices/:id/nat/:ruleId[?family=ipv6]
router.delete('/:id/nat/:ruleId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const meta = family === 'ipv6' ? await ipv6WriteMeta(req.params.id, 'nat.remove', 'Delete IPv6 NAT rule') : { kind: 'nat.remove', summary: 'Delete NAT rule' };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.deleteNatRule(req.params.ruleId, family); return { message: 'NAT rule deleted' }; });
});

// POST /api/devices/:id/nat/move[?family=ipv6]  { id, destination? }
router.post('/:id/nat/move', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const { id, destination } = req.body;
  if (!id) return res.status(400).json({ error: 'id is required' });
  const meta = family === 'ipv6' ? await ipv6WriteMeta(req.params.id, 'nat.move', 'Move IPv6 NAT rule') : { kind: 'nat.move', summary: 'Move NAT rule' };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.moveNatRule(String(id), destination ? String(destination) : undefined, family); return { message: 'NAT rule moved' }; });
});

// ─── Firewall Address Lists ─────────────────────────────────────────────────────
// Shared helper for the security-feature routes below (DRYs the device fetch +
// connect/disconnect lifecycle the rest of this file uses inline).
async function withCollector<T>(
  id: string,
  res: Response,
  fn: (c: DeviceCollector) => Promise<T>
): Promise<void> {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!deviceRow) { res.status(404).json({ error: 'Device not found' }); return; }
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const result = await fn(collector);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
}

// GET /api/devices/:id/management-path — how the manager reaches this device, and
// which objects are therefore load-bearing. Read-only; useful on its own and as the
// explanation behind a lockout warning.
router.get('/:id/management-path', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  try {
    const snap = await captureSnapshot(deviceRow as unknown as GuardDevice);
    const path = resolveManagementPath(snap, deviceRow as unknown as GuardDevice);
    return res.json(path);
  } catch (err) {
    return res.status(502).json({ error: `Could not read device state: ${(err as Error).message}` });
  }
});

// POST /api/devices/:id/preflight — analyse a change WITHOUT applying it, so the UI
// can warn while the user is still editing. Body: { change: PlannedChange }.
router.post('/:id/preflight', requireWrite, async (req, res) => {
  const change = req.body?.change as PlannedChange | undefined;
  if (!change || typeof change !== 'object' || !('kind' in change)) {
    return res.status(400).json({ error: 'change (with a kind) is required' });
  }
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  try {
    const snap = await captureSnapshot(deviceRow as unknown as GuardDevice);
    return res.json(analyzeChange(snap, deviceRow as unknown as GuardDevice, change));
  } catch (err) {
    return res.status(502).json({ error: `Could not read device state: ${(err as Error).message}` });
  }
});

// POST /api/devices/:id/change-guard/probe — what safety mechanisms this device
// actually supports. Non-destructive: both probes create and remove a harmless
// scheduler, and neither leaves anything behind.
router.post('/:id/change-guard/probe', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const device = deviceRow as unknown as GuardDevice;
  try {
    // Sequential, not parallel: both add a scheduler, and overlapping them would
    // make each one's history diff ambiguous.
    const scheduler = await probeCapability(device);
    const undo = await probeUndoCapability(device);
    return res.json({ scheduler, undo });
  } catch (err) {
    return res.status(502).json({ error: `Could not probe device: ${(err as Error).message}` });
  }
});

// POST /api/devices/:id/change-guard/check — can this device arm auto-revert right
// now? Shown in the lockout dialog before the user confirms, so it never promises
// protection the device cannot give. Saves and removes a throwaway restore point
// and scheduler, exactly as a real guard would.
router.post('/:id/change-guard/check', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const r = await probeCapability(deviceRow as unknown as GuardDevice);
  return res.json({ ready: r.ok, mode: r.mode, reason: r.reason ?? null });
});

// GET /api/devices/:id/config-health — the standing audit's latest findings, read
// from cache so the page loads without touching the device.
router.get('/:id/config-health', async (req, res) => {
  const device = await queryOne<{ config_health_checked_at: string | null }>(
    `SELECT config_health_checked_at FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!device) return res.status(404).json({ error: 'Device not found' });

  const findings = await query<{ rule: string; objects: string[] }>(
    `SELECT rule, severity, title, detail, remediation, doc_url, objects, first_seen, last_seen
     FROM device_config_findings
     WHERE device_id = $1
     ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, rule`,
    [req.params.id]
  );
  return res.json({ findings: findings.map(withFix), checked_at: device.config_health_checked_at });
});

/** A finding with its one-click fix (#239), or the reason it has none. */
function withFix<T extends { rule: string; objects: string[] }>(f: T): T & { fix: ReturnType<typeof fixFor>; no_fix_reason: string | null } {
  const fix = fixFor(f.rule, f.objects ?? []);
  return { ...f, fix, no_fix_reason: fix ? null : noFixReason(f.rule) };
}

// POST /api/devices/:id/config-health/fix { rule, objects } — apply a finding's
// one-click fix (#239). Only a finding recorded for this device, only one with
// a fix, and always under Change Guard; the audit runs again afterwards so the
// finding clears.
router.post('/:id/config-health/fix', requireWrite, async (req, res) => {
  const { rule, objects } = req.body as { rule?: string; objects?: unknown };
  if (typeof rule !== 'string' || !Array.isArray(objects) || !objects.every((o) => typeof o === 'string')) {
    return res.status(400).json({ error: 'rule and objects are required' });
  }
  const recorded = await queryOne(
    `SELECT 1 FROM device_config_findings WHERE device_id = $1 AND rule = $2 AND objects = $3::text[]`,
    [req.params.id, rule, objects]);
  if (!recorded) return res.status(404).json({ error: 'That finding isn\u2019t current for this device. Run the check again.' });
  const plan = fixFor(rule, objects as string[]);
  if (!plan) return res.status(400).json({ error: noFixReason(rule) });
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const rescan = async () => { await runConfigHealth(deviceRow as unknown as GuardDevice).catch(() => {}); };

  if (rule === 'stp-disabled' || rule === 'stp-legacy-mode') {
    const bridge = (objects as string[])[0];
    return withGuardedChange(req.params.id, req, res,
      { kind: 'config-health.fix', summary: plan.summary,
        // Spanning tree reconverges when it starts; if the management path runs
        // through this bridge, the change must be able to undo itself.
        change: { kind: 'path-object.change', name: bridge, what: 'Changing the bridge\u2019s spanning tree mode' } },
      async (c) => { await c.setBridgeProtocolMode(bridge, 'rstp'); return { message: `${plan.summary}: done` }; },
      rescan);
  }

  // The MLAG peer port tagged in the VLANs its bonds carry (Discussion #85).
  // Added to what each entry has, never anything taken away.
  const mlagFix = rule === 'mlag-peer-port-missing-vlans' ? mlagPeerFix(objects as string[]) : null;
  if (mlagFix) {
    const { bridge, peer, vids } = mlagFix;
    const writes: { vid: number; entry: Record<string, string> | undefined }[] = [];
    const reader = new DeviceCollector(deviceRow);
    try {
      await reader.connect();
      const entries = (await reader.getBridgeVlanEntries(bridge)).filter((e) => e['dynamic'] !== 'true');
      for (const vid of vids) {
        const matches = entries.filter((e) => expandVlanIds(e['vlan-ids']).includes(vid));
        if (matches.some((e) => expandVlanIds(e['vlan-ids']).length > 1)) {
          return res.status(409).json({ error: `VLAN ${vid} on ${bridge} is part of a multi-VLAN entry; add ${peer} as tagged there on the device.` });
        }
        writes.push({ vid, entry: matches[0] });
      }
    } catch (err) {
      return res.status(502).json({ error: `Could not read the bridge VLAN table: ${(err as Error).message}` });
    } finally {
      reader.disconnect();
    }
    const list = (v: string | undefined) => (v || '').split(',').map((x) => x.trim()).filter(Boolean);
    return withGuardedChange(req.params.id, req, res,
      { kind: 'config-health.fix', summary: plan.summary,
        change: { kind: 'path-object.change', name: peer, what: 'Tagging the MLAG peer port in more VLANs' } },
      async (c) => {
        await applySteps(writes, async ({ vid, entry }) => {
          const tagged = [...new Set([...list(entry?.['tagged']), peer])];
          const untagged = list(entry?.['untagged']).filter((p) => p !== peer);
          if (!entry) { await c.addBridgeVlan(bridge, vid, tagged, []); return; }
          // A set on the entry, not remove-and-add: the VLAN stays up on every other port meanwhile.
          await c.exec('/interface/bridge/vlan/set', {
            '.id': entry['.id'], tagged: tagged.join(','),
            ...(untagged.length !== list(entry['untagged']).length ? { untagged: untagged.join(',') } : {}),
          });
        });
        return { message: `${plan.summary}: done. Do the same on the other peer.` };
      },
      async (c) => { await c.collectVlans().catch(() => {}); await rescan(); });
  }

  if (rule === 'vlan-iface-not-tagged-on-bridge') {
    const [, bridge, vidRaw] = objects as string[];
    const vid = Number(vidRaw);
    // Read the entry as it stands, so the bridge is added to what's there.
    let entry: Record<string, string> | undefined;
    const reader = new DeviceCollector(deviceRow);
    try {
      await reader.connect();
      const entries = (await reader.getBridgeVlanEntries(bridge)).filter((e) => e['dynamic'] !== 'true');
      const matches = entries.filter((e) => expandVlanIds(e['vlan-ids']).includes(vid));
      if (matches.some((e) => expandVlanIds(e['vlan-ids']).length > 1)) {
        return res.status(409).json({ error: `VLAN ${vid} on ${bridge} is part of a multi-VLAN entry; add ${bridge} as tagged there on the device.` });
      }
      entry = matches[0];
    } catch (err) {
      return res.status(502).json({ error: `Could not read the bridge VLAN table: ${(err as Error).message}` });
    } finally {
      reader.disconnect();
    }
    const list = (v: string | undefined) => (v || '').split(',').map((x) => x.trim()).filter(Boolean);
    const tagged = [...new Set([...list(entry?.['tagged']), bridge])];
    const untagged = list(entry?.['untagged']).filter((p) => p !== bridge);
    return withGuardedChange(req.params.id, req, res,
      { kind: 'config-health.fix', summary: plan.summary,
        change: entry
          ? { kind: 'vlan.update', bridge, vlanId: vid, tagged, untagged }
          : { kind: 'vlan.add', bridge, vlanId: vid, tagged, untagged } },
      async (c) => {
        if (entry) await c.updateBridgeVlan(bridge, vid, tagged, untagged);
        else await c.addBridgeVlan(bridge, vid, tagged, untagged);
        return { message: `${plan.summary}: done` };
      },
      async (c) => { await c.collectVlans().catch(() => {}); await rescan(); });
  }

  if (rule === 'access-port-in-other-vlans') {
    // Exactly what saving the port as access in the port editor does since
    // 1.0.4, guarded the same way: the port might be the management uplink.
    const [port, , pvidRaw] = objects as string[];
    const pvid = Number(pvidRaw);
    return withGuardedChange(req.params.id, req, res,
      { kind: 'config-health.fix', summary: plan.summary,
        change: { kind: 'port.vlan', port, pvid, tagged: [], untagged: [pvid], mode: 'access', replaceTagged: false } },
      async (c) => {
        const { notRemoved } = await c.setPortVlanConfig(port, pvid, [], [pvid], 'access', false);
        return {
          message: notRemoved.length
            ? `${plan.summary}: done, except VLAN${notRemoved.length > 1 ? 's' : ''} ${notRemoved.join(', ')}, which share a bridge VLAN row (a range) with VLAN ${pvid}. Split that row under VLANs to remove them.`
            : `${plan.summary}: done`,
          not_removed: notRemoved,
        };
      },
      async (c) => { await c.collectVlans().catch(() => {}); await rescan(); });
  }

  const wifiFix = wifiFixSettings(rule, objects as string[]);
  if (wifiFix) {
    // Guarded like any wireless edit: an AP managed over its own wireless
    // link loses it for a moment, and the change undoes itself if it doesn't
    // come back.
    return withGuardedChange(req.params.id, req, res,
      { kind: 'config-health.fix', summary: plan.summary,
        change: { kind: 'path-object.change', name: wifiFix.iface, what: 'Changing this wireless interface' } },
      async (c) => {
        await c.assertNotCapsmanManaged(wifiFix.iface);
        await c.exec('/interface/wifi/set', { numbers: wifiFix.iface, ...wifiFix.set });
        return { message: `${plan.summary}: done` };
      },
      async (c) => { await c.collectWirelessInterfaces().catch(() => {}); await rescan(); });
  }

  return res.status(400).json({ error: noFixReason(rule) });
});

// POST /api/devices/:id/config-health/scan — audit now instead of waiting for the
// scheduled pass. Read-only on the device, but it opens a connection.
router.post('/:id/config-health/scan', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  try {
    const { findings, checkedAt } = await runConfigHealth(deviceRow as unknown as GuardDevice);
    // Same shape as the cached GET, so the UI has one contract for both.
    return res.json({
      findings: findings.map((f) => withFix({
        rule: f.rule, severity: f.severity, title: f.title, detail: f.detail,
        remediation: f.remediation, doc_url: f.docUrl, objects: f.objects,
        first_seen: null, last_seen: checkedAt.toISOString(),
      })),
      checked_at: checkedAt.toISOString(),
    });
  } catch (err) {
    return res.status(502).json({ error: `Could not read device state: ${(err as Error).message}` });
  }
});

router.get('/:id/address-lists', async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  if (family === 'ip') return withCollector(req.params.id, res, (c) => c.getAddressLists());
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getAddressLists('ipv6'));
  } catch (err) {
    if (ipv6Unavailable(res, err, 'address-list')) return;
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/l3hw — L3 hardware offloading on the switch chip
// (#254), read live: whether it's supported and on, the VLANs routed, and the
// firewall and NAT rules that would stop applying to routed traffic.
router.get('/:id/l3hw', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => {
    const run = c.commandRunner();
    const none = () => [] as Record<string, string>[];
    const [switches, ports, settings, vlans, addresses, filter, nat, bridges] = await Promise.all([
      run.execute('/interface/ethernet/switch/print').catch(none),
      run.execute('/interface/ethernet/switch/port/print').catch(none),
      run.execute('/interface/ethernet/switch/l3hw-settings/print').catch(none),
      run.execute('/interface/vlan/print').catch(none),
      run.execute('/ip/address/print').catch(none),
      run.execute('/ip/firewall/filter/print').catch(none),
      run.execute('/ip/firewall/nat/print').catch(none),
      run.execute('/interface/bridge/print').catch(none),
    ]);
    const chipOn = switches.some((s) => s['l3-hw-offloading'] === 'true');
    const monitor = chipOn
      ? (await run.execute('/interface/ethernet/switch/l3hw-settings/monitor', { once: '' }).catch(none))[0]
      : undefined;
    return l3hwView(switches, ports, settings[0], monitor, vlans, addresses, filter, nat, bridges);
  });
});

// GET /api/devices/:id/switch-vlans — the switch chip's own VLAN table and
// port VLAN settings (#278), read live. Only older chips (Atheros 8327,
// QCA8337 and similar) have them; elsewhere the menu doesn't exist and
// supported is false. Read-only.
router.get('/:id/switch-vlans', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => {
    const run = c.commandRunner();
    const none = () => [] as Record<string, string>[];
    const [switches, vlanTable, ports, bridges] = await Promise.all([
      run.execute('/interface/ethernet/switch/print').catch(none),
      // null, not [], when the menu doesn't exist on this chip.
      run.execute('/interface/ethernet/switch/vlan/print').catch(() => null),
      run.execute('/interface/ethernet/switch/port/print').catch(none),
      run.execute('/interface/bridge/print').catch(none),
    ]);
    return switchVlanView(switches, vlanTable, ports, bridges);
  });
});

// GET /api/devices/:id/vlan-interfaces — /interface/vlan entries (#309), the
// router-on-a-stick VLANs a bridge VLAN table doesn't show, with their parent
// and addresses. Read live, read-only.
router.get('/:id/vlan-interfaces', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => {
    const run = c.commandRunner();
    const none = () => [] as Record<string, string>[];
    const [vlans, bridges, interfaces, ipv4, ipv6] = await Promise.all([
      run.execute('/interface/vlan/print'),
      run.execute('/interface/bridge/print', { '.proplist': 'name,vlan-filtering' }).catch(none),
      run.execute('/interface/print', { '.proplist': 'name,type' }).catch(none),
      run.execute('/ip/address/print', { '.proplist': 'address,interface,disabled,invalid' }).catch(none),
      // Absent when the ipv6 package is off (RouterOS 6) or disabled.
      run.execute('/ipv6/address/print', { '.proplist': 'address,interface,disabled,invalid' }).catch(none),
    ]);
    return vlanInterfacesView(vlans, bridges, interfaces, ipv4, ipv6);
  });
});

// GET /api/devices/:id/routing/ipv6 — the IPv6 routing table (#312), read-only.
// supported is false when the device has no /ipv6/route menu (the ipv6
// package off on RouterOS 6), which is different from an empty table.
router.get('/:id/routing/ipv6', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => {
    const run = c.commandRunner();
    const [rows, settings] = await Promise.all([
      run.execute('/ipv6/route/print', { detail: '' }).catch(() => null),
      run.execute('/ipv6/settings/print').catch(() => [] as Record<string, string>[]),
    ]);
    // disable-ipv6=yes (RouterOS 7) leaves an empty table that isn't "no routes".
    const off = settings[0]?.['disable-ipv6'] === 'true' || settings[0]?.['disable-ipv6'] === 'yes';
    return rows ? { supported: true, disabled: off, routes: ipv6RoutesView(rows) } : { supported: false, disabled: false, routes: [] };
  });
});

// POST /api/devices/:id/routing/ipv6 { dst_address, gateway, distance?, comment?, routing_table? }
// DELETE /api/devices/:id/routing/ipv6/:routeId
// Static IPv6 routes, like IPv4's (#565 parity). Guarded as every IPv6 write
// is: Change Guard doesn't simulate IPv6, so a device managed over IPv6 needs
// auto-revert armed before anything changes.
router.post('/:id/routing/ipv6', requireWrite, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const dst = String(body.dst_address ?? '').trim();
  const gateway = String(body.gateway ?? '').trim();
  const problem = ipv6RouteInputProblem(dst, gateway);
  if (problem) return res.status(400).json({ error: problem });
  const table = typeof body.routing_table === 'string' ? body.routing_table.trim() : '';
  if (table && !ROUTING_TABLE_NAME.test(table)) return res.status(400).json({ error: 'routing_table contains characters that are not allowed' });
  const distance = body.distance === undefined || body.distance === null || body.distance === '' ? undefined : Number(body.distance);
  if (distance !== undefined && !(Number.isInteger(distance) && distance >= 1 && distance <= 255)) {
    return res.status(400).json({ error: 'Distance must be a whole number from 1 to 255.' });
  }
  const comment = typeof body.comment === 'string' ? body.comment.slice(0, 255) : undefined;
  const meta = await ipv6WriteMeta(req.params.id, 'route.add', `Add IPv6 route ${dst} via ${gateway}${table && table !== 'main' ? ` in table ${table}` : ''}`);
  await withGuardedChange(req.params.id, req, res, meta, async (c) => {
    if (table && table !== 'main' && !(await c.routingTableExists(table))) throw new Error(`Routing table "${table}" does not exist on this device`);
    await c.addIpv6Route({ dst, gateway, distance, comment, table: table && table !== 'main' ? table : undefined });
    return { message: 'IPv6 route added' };
  });
});

router.delete('/:id/routing/ipv6/:routeId', requireWrite, async (req, res) => {
  const routeId = req.params.routeId;
  if (!ROS_ID.test(routeId)) return res.status(400).json({ error: 'Not a route id' });
  const meta = await ipv6WriteMeta(req.params.id, 'route.remove', `Remove IPv6 route ${routeId}`);
  await withGuardedChange(req.params.id, req, res, meta, async (c) => {
    await c.removeIpv6Route(routeId);
    return { message: 'IPv6 route removed' };
  });
});

// Switch chip VLAN edits (#278). Change Guard can't simulate the switch chip,
// so it can't predict a lockout here: every change requires auto-revert, and
// is refused rather than run unprotected when the device can't arm it.
const ROS_ID = /^\*[0-9A-Fa-f]+$/;

// POST /api/devices/:id/switch-vlans { switch, vlan_id, ports[], independent_learning?, disabled? }
router.post('/:id/switch-vlans', requireWrite, async (req, res) => {
  const parsed = switchVlanEntry(req.body ?? {}, true);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'switch-vlan.add', summary: `Add switch VLAN ${f['vlan-id']} on ${f.switch}`, requireProtection: true },
    async (c) => { await c.addSwitchVlan(f); return { message: `Switch VLAN ${f['vlan-id']} added` }; });
});

// PUT /api/devices/:id/switch-vlans/:entryId { vlan_id?, ports?, independent_learning?, disabled? }
router.put('/:id/switch-vlans/:entryId', requireWrite, async (req, res) => {
  if (!ROS_ID.test(req.params.entryId)) return res.status(400).json({ error: 'Not a switch VLAN entry id' });
  const parsed = switchVlanEntry(req.body ?? {}, false);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'switch-vlan.set', summary: `Edit switch VLAN entry ${req.params.entryId}`, requireProtection: true },
    async (c) => { await c.updateSwitchVlan(req.params.entryId, parsed.fields); return { message: 'Switch VLAN updated' }; });
});

// DELETE /api/devices/:id/switch-vlans/:entryId
router.delete('/:id/switch-vlans/:entryId', requireWrite, async (req, res) => {
  if (!ROS_ID.test(req.params.entryId)) return res.status(400).json({ error: 'Not a switch VLAN entry id' });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'switch-vlan.remove', summary: `Remove switch VLAN entry ${req.params.entryId}`, requireProtection: true },
    async (c) => { await c.removeSwitchVlan(req.params.entryId); return { message: 'Switch VLAN removed' }; });
});

// PUT /api/devices/:id/switch-ports/:name/vlan { vlan_mode?, vlan_header?, default_vlan_id? }
router.put('/:id/switch-ports/:name/vlan', requireWrite, async (req, res) => {
  const name = req.params.name;
  if (!validPortName(name)) return res.status(400).json({ error: 'Not a valid port name' });
  const parsed = switchPortVlan(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'switch-port.vlan', summary: `Set switch VLAN settings on ${name}`, requireProtection: true },
    async (c) => { await c.setSwitchPortVlan(name, parsed.fields); return { message: `VLAN settings on ${name} updated` }; });
});

// VLAN interface edits (#309), predicted by Change Guard: a new VLAN ID or
// parent on the interface management rides, or removing or disabling it, is
// a predicted lockout. An MTU change on it isn't simulated, so it requires
// auto-revert. A rename moves nothing: RouterOS renames every reference.

// POST /api/devices/:id/vlan-interfaces { vlan_id, interface, name?, mtu?, comment?, disabled?, address? }
router.post('/:id/vlan-interfaces', requireWrite, async (req, res) => {
  const parsed = vlanInterfaceEntry(req.body ?? {}, true);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const { fields, address } = parsed;
  const name = fields.name;
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'vlan-iface.add',
      summary: `Add VLAN interface ${name} (VLAN ${fields['vlan-id']} on ${fields.interface})${address ? ` with ${address}` : ''}`,
      change: { kind: 'vlan-iface.add', name, vlanId: Number(fields['vlan-id']), parent: fields.interface, disabled: fields.disabled === 'yes' },
    },
    async (c) => {
      await c.addVlanInterface(fields);
      if (!address) return { message: `VLAN interface ${name} added` };
      try {
        await c.addIpAddress(address, name);
      } catch (err) {
        return { message: `VLAN interface ${name} added, but its address wasn't: ${(err as Error).message}`, address_error: true };
      }
      return { message: `VLAN interface ${name} added with ${address}` };
    },
    async (c) => { await c.collectIpAddressesCache(); });
});

// PUT /api/devices/:id/vlan-interfaces/:entryId { vlan_id?, interface?, name?, mtu?, comment?, disabled? }
router.put('/:id/vlan-interfaces/:entryId', requireWrite, async (req, res) => {
  if (!ROS_ID.test(req.params.entryId)) return res.status(400).json({ error: 'Not a VLAN interface id' });
  const parsed = vlanInterfaceEntry(req.body ?? {}, false);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const { fields } = parsed;
  const label = typeof req.body?.current_name === 'string' && validPortName(req.body.current_name)
    ? req.body.current_name : req.params.entryId;
  const changes: PlannedChange[] = [{ kind: 'vlan-iface.set', id: req.params.entryId, fields }];
  if (fields.mtu !== undefined) changes.push({ kind: 'path-object.change', name: label, what: 'MTU' });
  if (fields['use-service-tag'] !== undefined) changes.push({ kind: 'path-object.change', name: label, what: 'The tag type (802.1ad service tag)' });
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'vlan-iface.set',
      summary: `Edit VLAN interface ${label}`,
      change: changes.length === 1 ? changes[0] : { kind: 'batch', changes },
    },
    async (c) => { await c.updateVlanInterface(req.params.entryId, fields); return { message: `VLAN interface ${fields.name ?? label} updated` }; },
    async (c) => { await c.collectIpAddressesCache(); });
});

// DELETE /api/devices/:id/vlan-interfaces/:entryId[?name=] — with its addresses
router.delete('/:id/vlan-interfaces/:entryId', requireWrite, async (req, res) => {
  if (!ROS_ID.test(req.params.entryId)) return res.status(400).json({ error: 'Not a VLAN interface id' });
  const label = typeof req.query.name === 'string' && validPortName(req.query.name) ? req.query.name : req.params.entryId;
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'vlan-iface.remove',
      summary: `Remove VLAN interface ${label}`,
      change: { kind: 'vlan-iface.remove', id: req.params.entryId },
    },
    async (c) => {
      const addresses = await c.removeVlanInterface(req.params.entryId);
      return { message: `VLAN interface ${label} removed${addresses.length ? `, with ${addresses.join(', ')}` : ''}` };
    },
    async (c) => { await c.collectIpAddressesCache(); });
});

// PUT /api/devices/:id/l3hw { enabled, acknowledge_firewall? } — turn L3
// hardware offloading on or off (#254), under Change Guard: the switch chip
// reprograms its tables, which can interrupt forwarding briefly. Turning it on
// while forward-chain or NAT rules exist needs acknowledge_firewall, because
// offloaded traffic no longer passes them.
router.put('/:id/l3hw', requireWrite, async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  let switchId: string;
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const run = collector.commandRunner();
    const none = () => [] as Record<string, string>[];
    const [switches, filter, nat] = await Promise.all([
      run.execute('/interface/ethernet/switch/print').catch(none),
      run.execute('/ip/firewall/filter/print').catch(none),
      run.execute('/ip/firewall/nat/print').catch(none),
    ]);
    const view = l3hwView(switches, [], undefined, undefined, [], [], filter, nat);
    if (!view.supported || !view.switch) return res.status(400).json({ error: 'This device has no switch chip that supports L3 hardware offloading' });
    if (view.enabled === enabled) return res.json({ message: `L3 hardware offloading is already ${enabled ? 'on' : 'off'}`, already: true });
    if (enabled && (view.forwardRules > 0 || view.natRules > 0) && req.body?.acknowledge_firewall !== true) {
      return res.status(409).json({
        needs_acknowledgement: true, forward_rules: view.forwardRules, nat_rules: view.natRules,
        error: `${view.forwardRules} forward-chain firewall rule${view.forwardRules === 1 ? '' : 's'} and ${view.natRules} NAT rule${view.natRules === 1 ? '' : 's'} ` +
          `would no longer apply to routed traffic once it's offloaded. Confirm you don't rely on them for traffic between these VLANs.`,
      });
    }
    switchId = view.switch.id;
  } catch (err) {
    return res.status(502).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
  await withGuardedChange(req.params.id, req, res,
    { kind: 'l3hw.toggle', summary: `${enabled ? 'Turn on' : 'Turn off'} L3 hardware offloading` },
    async (c) => {
      await c.commandRunner().execute('/interface/ethernet/switch/set', { '.id': switchId, 'l3-hw-offloading': enabled ? 'yes' : 'no' });
      return { message: `L3 hardware offloading is ${enabled ? 'on' : 'off'}` };
    });
});

// GET /api/devices/:id/address-lists/client?address=IP — one client's view
// (#145): every list on this router, which the address is in (entries a
// firewall rule added are marked dynamic and can't be changed), the lists
// firewall rules reference (changing those runs through lockout prediction),
// and whether the address is a static DHCP lease here (a dynamic one can move
// to another device, and the list entry would follow the address).
router.get('/:id/address-lists/client', async (req, res) => {
  const address = String(req.query.address || '').trim();
  if (!net.isIP(address)) return res.status(400).json({ error: 'address must be an IP address' });
  await withCollector(req.params.id, res, async (c) => {
    const run = c.commandRunner();
    const none = () => [] as Record<string, string>[];
    const [entries, filter, nat, mangle, raw, leases] = await Promise.all([
      c.getAddressLists(),
      run.execute('/ip/firewall/filter/print').catch(none),
      run.execute('/ip/firewall/nat/print').catch(none),
      run.execute('/ip/firewall/mangle/print').catch(none),
      run.execute('/ip/firewall/raw/print').catch(none),
      run.execute('/ip/dhcp-server/lease/print').catch(none),
    ]);
    return clientAddressListView(entries as Record<string, string>[], [...filter, ...nat, ...mangle, ...raw], leases, address);
  });
});

// Address-list writes are guarded too: the manager may be accepted by a list,
// and removing it from that list locks it out (P2-8).
router.post('/:id/address-lists', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const { list, address } = req.body;
  if (!list || !address) return res.status(400).json({ error: 'list and address are required' });
  const params: Record<string, string> = { list: String(list), address: String(address) };
  if (req.body.comment) params.comment = String(req.body.comment);
  if (req.body.timeout) params.timeout = String(req.body.timeout);
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'address-list.add', `Add ${params.address} to IPv6 address list ${params.list}`)
    : { kind: 'address-list.add', summary: `Add ${params.address} to address list ${params.list}`,
        change: { kind: 'address-list.add', fields: params } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.addAddressListEntry(params, family); return { message: 'Entry added' }; });
});

router.put('/:id/address-lists/:entryId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const params: Record<string, string> = {};
  for (const k of ['list', 'address', 'comment'] as const) if (req.body[k] !== undefined) params[k] = String(req.body[k]);
  if (params.list?.trim() === '' || params.address?.trim() === '') return res.status(400).json({ error: 'list and address are required' });
  if (req.body.timeout) params.timeout = String(req.body.timeout);
  if (req.body.disabled !== undefined) params.disabled = req.body.disabled ? 'yes' : 'no';
  const entryId = req.params.entryId;
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'address-list.set', 'Edit IPv6 address list entry')
    : { kind: 'address-list.set', summary: 'Edit address list entry', change: { kind: 'address-list.set', entryId, fields: params } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.updateAddressListEntry(entryId, params, family); return { message: 'Entry updated' }; });
});

router.delete('/:id/address-lists/:entryId', requireWrite, async (req, res) => {
  const family = familyOf(req, res);
  if (!family) return;
  const entryId = req.params.entryId;
  const meta = family === 'ipv6'
    ? await ipv6WriteMeta(req.params.id, 'address-list.remove', 'Remove IPv6 address list entry')
    : { kind: 'address-list.remove', summary: 'Remove address list entry', change: { kind: 'address-list.remove', entryId } as PlannedChange };
  await withGuardedChange(req.params.id, req, res, meta,
    async (c) => { await c.removeAddressListEntry(entryId, family); return { message: 'Entry removed' }; });
});

// ─── Active Connections (read-only) ─────────────────────────────────────────────
router.get('/:id/connections', async (req, res) => {
  const limit = queryLimit(req.query.limit, 200, 2000);
  const protocol = String(req.query.protocol ?? '').toLowerCase();
  if (protocol && !/^[a-z0-9-]{1,16}$/.test(protocol)) return res.status(400).json({ error: 'protocol must be a protocol name' });
  await withCollector(req.params.id, res, async (c) => {
    // Never the whole table (#300): the total comes from conntrack's own
    // counter, and only the first `limit` rows are read.
    const tracking = await c.getConnectionTracking();
    const rows = await c.getConnectionsPage(limit, protocol || undefined);
    const counted = Number(tracking['total-entries']);
    return {
      total: Number.isFinite(counted) && !protocol ? Math.max(counted, rows.length) : null,
      connections: rows,
      limit,
      truncated: rows.length >= limit,
      tracking,
    };
  });
});

// ─── Simple Queues (bandwidth control) ──────────────────────────────────────────
const QUEUE_FIELD_MAP: Record<string, string> = {
  name: 'name', target: 'target', max_limit: 'max-limit', burst_limit: 'burst-limit',
  burst_threshold: 'burst-threshold', burst_time: 'burst-time', priority: 'priority',
  comment: 'comment', parent: 'parent',
};
function queueBodyToRos(body: Record<string, unknown>, keepEmpty = false): Record<string, string> {
  const p: Record<string, string> = {};
  for (const [js, ros] of Object.entries(QUEUE_FIELD_MAP)) {
    const v = body[js];
    if (v !== undefined && v !== null && (v !== '' || keepEmpty)) p[ros] = String(v);
  }
  if (body.disabled !== undefined) p.disabled = body.disabled ? 'yes' : 'no';
  return p;
}

router.get('/:id/queues', async (req, res) => {
  await withCollector(req.params.id, res, (c) => c.getSimpleQueues());
});

const SIMPLE_QUEUE_ID = /^\*[0-9A-F]{1,8}$/i;

/** Change Guard's view of a simple queue as it will be; none for a disabled one. */
function simpleQueueChange(p: Record<string, string>): PlannedChange | undefined {
  if (p.disabled === 'yes' || p.disabled === 'true') return undefined;
  const limit = p['max-limit'] ? ` (max ${p['max-limit']})` : '';
  return { kind: 'simple-queue.change', target: p.target ?? '', dst: p.dst ?? '', what: `Simple queue "${p.name ?? ''}"${limit}` };
}

async function readSimpleQueue(id: string, queueId: string): Promise<Record<string, string> | null | undefined> {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!deviceRow) return undefined;
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return (await collector.getSimpleQueues()).find((q) => q['.id'] === queueId) ?? null;
  } finally { collector.disconnect(); }
}

// Simple queues run under Change Guard: one whose target matches the
// manager's own connection can starve it.
router.post('/:id/queues', requireWrite, async (req, res) => {
  const { name, target, max_limit } = req.body;
  if (!name || !target || !max_limit) return res.status(400).json({ error: 'name, target and max_limit are required' });
  const p = queueBodyToRos(req.body);
  await withGuardedChange(req.params.id, req, res,
    { kind: 'simple-queue.add', summary: `Add simple queue "${p.name}"`, change: simpleQueueChange(p) },
    async (c) => { await c.addSimpleQueue(p); return { message: 'Queue added' }; });
});

router.put('/:id/queues/:queueId', requireWrite, async (req, res) => {
  const queueId = req.params.queueId;
  if (!SIMPLE_QUEUE_ID.test(queueId)) return res.status(400).json({ error: 'Unknown queue' });
  let current: Record<string, string> | null | undefined;
  try { current = await readSimpleQueue(req.params.id, queueId); } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  if (current === undefined) return res.status(404).json({ error: 'Device not found' });
  if (!current) return res.status(404).json({ error: 'That queue is no longer on the device. Refresh and try again.' });
  const p = queueBodyToRos(req.body, true);
  await withGuardedChange(req.params.id, req, res,
    { kind: 'simple-queue.set', summary: `Edit simple queue "${p.name ?? current.name}"`, change: simpleQueueChange({ ...current, ...p }) },
    async (c) => { await c.updateSimpleQueue(queueId, p); return { message: 'Queue updated' }; });
});

router.delete('/:id/queues/:queueId', requireWrite, async (req, res) => {
  const queueId = req.params.queueId;
  if (!SIMPLE_QUEUE_ID.test(queueId)) return res.status(400).json({ error: 'Unknown queue' });
  await withGuardedChange(req.params.id, req, res, { kind: 'simple-queue.remove', summary: 'Remove simple queue' },
    async (c) => { await c.removeSimpleQueue(queueId); return { message: 'Queue removed' }; });
});

// ─── Queue Tree (#675) ──────────────────────────────────────────────────────────
// Read fresh before every write: the checks (names, parents, loops) are against
// the device as it is, and the guard needs to know where the entry hangs.
async function loadQueueTree(id: string) {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!deviceRow) return null;
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const data = await collector.getQueueTreeData();
    return { ...data, entries: readQueueTree(data.rows) };
  } finally { collector.disconnect(); }
}

const QUEUE_TREE_ID = /^\*[0-9A-F]{1,8}$/i;
const QUEUE_TREE_KEYS = new Set(['name', 'parent', 'packet_marks', 'limit_at', 'max_limit', 'burst_limit', 'burst_threshold',
  'burst_time', 'priority', 'queue', 'comment', 'disabled']);

function queueTreeInput(body: unknown): QueueTreeInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(b).filter(([k, v]) => QUEUE_TREE_KEYS.has(k) && v !== undefined));
}

/** Change Guard's view: an enabled entry on global or the management path is a warning. */
function queueTreeChange(entries: QueueTreeEntry[], p: Record<string, string>, disabled: boolean): PlannedChange | undefined {
  if (disabled) return undefined;
  return { kind: 'queue-tree.change', attachedTo: attachmentOf(entries, p.name, p.parent) ?? p.parent, what: describeEntry(p) };
}

router.get('/:id/queue-tree', async (req, res) => {
  try {
    const t = await loadQueueTree(req.params.id);
    if (!t) return res.status(404).json({ error: 'Device not found' });
    res.json({ entries: t.entries, interfaces: t.interfaces, queue_types: t.queueTypes, packet_marks: t.packetMarks, ros_major: t.rosMajor });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

router.post('/:id/queue-tree', requireWrite, async (req, res) => {
  let t: Awaited<ReturnType<typeof loadQueueTree>>;
  try { t = await loadQueueTree(req.params.id); } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  if (!t) return res.status(404).json({ error: 'Device not found' });
  const plan = planQueueTreeEntry(queueTreeInput(req.body), { entries: t.entries, interfaces: t.interfaces, queueTypes: t.queueTypes, rosMajor: t.rosMajor });
  if (plan.errors) return res.status(400).json({ error: Object.values(plan.errors)[0], errors: plan.errors });
  const p = plan.params;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'queue-tree.add', summary: `Add ${describeEntry(p)}`, change: queueTreeChange(t.entries, p, p.disabled === 'yes') },
    async (c) => { await c.addQueueTreeEntry(p); return { message: 'Queue added' }; });
});

// Edit, or enable/disable with { disabled } alone: the request is laid over
// the entry as it is and checked whole.
router.put('/:id/queue-tree/:entryId', requireWrite, async (req, res) => {
  const entryId = req.params.entryId;
  if (!QUEUE_TREE_ID.test(entryId)) return res.status(400).json({ error: 'Unknown queue' });
  let t: Awaited<ReturnType<typeof loadQueueTree>>;
  try { t = await loadQueueTree(req.params.id); } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  if (!t) return res.status(404).json({ error: 'Device not found' });
  const current = t.entries.find((e) => e.id === entryId);
  if (!current) return res.status(404).json({ error: 'That queue is no longer on the device. Refresh and try again.' });
  if (current.dynamic) return res.status(400).json({ error: 'A dynamic queue is managed by RouterOS and can\'t be edited.' });
  const input = queueTreeInput(req.body);
  const plan = planQueueTreeEntry({ ...entryAsInput(current), ...input },
    { entries: t.entries, interfaces: t.interfaces, queueTypes: t.queueTypes, rosMajor: t.rosMajor, editing: current });
  if (plan.errors) return res.status(400).json({ error: Object.values(plan.errors)[0], errors: plan.errors });
  const p = plan.params;
  const toggleOnly = Object.keys(input).length === 1 && input.disabled !== undefined;
  const summary = toggleOnly ? `${p.disabled === 'yes' ? 'Disable' : 'Enable'} Queue Tree entry "${current.name}"` : `Edit ${describeEntry(p)}`;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'queue-tree.set', summary, change: queueTreeChange(t.entries, p, p.disabled === 'yes') },
    async (c) => {
      await c.updateQueueTreeEntry(entryId, toggleOnly ? { disabled: p.disabled } : p);
      return { message: 'Queue updated' };
    });
});

// A removed parent leaves its children pointing at nothing, and RouterOS marks
// them invalid; they go with it, deepest first.
router.delete('/:id/queue-tree/:entryId', requireWrite, async (req, res) => {
  const entryId = req.params.entryId;
  if (!QUEUE_TREE_ID.test(entryId)) return res.status(400).json({ error: 'Unknown queue' });
  let t: Awaited<ReturnType<typeof loadQueueTree>>;
  try { t = await loadQueueTree(req.params.id); } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  if (!t) return res.status(404).json({ error: 'Device not found' });
  const current = t.entries.find((e) => e.id === entryId);
  if (!current) return res.status(404).json({ error: 'That queue is no longer on the device. Refresh and try again.' });
  const below = descendantsOf(t.entries, current.name)
    .map((n) => t.entries.find((e) => e.name === n)?.id)
    .filter((id): id is string => !!id)
    .reverse();
  const summary = `Remove Queue Tree entry "${current.name}"${below.length ? ` and the ${below.length} queue${below.length === 1 ? '' : 's'} below it` : ''}`;
  await withGuardedChange(req.params.id, req, res, { kind: 'queue-tree.remove', summary },
    async (c) => {
      await applySteps([...below, entryId], (id) => c.removeQueueTreeEntry(id));
      return { message: 'Queue removed', removed: below.length + 1 };
    });
});

// ─── IP Services + Security Posture audit ────────────────────────────────────────
router.get('/:id/services', async (req, res) => {
  await withCollector(req.params.id, res, (c) => c.getServices());
});

// GET /api/devices/:id/web-admin — where WebFig answers (#335): HTTPS when
// www-ssl is on, else plain www, each on its configured port.
router.get('/:id/web-admin', async (req, res) => {
  const row = await queryOne<{ ip_address: string }>(`SELECT ip_address FROM devices WHERE id = $1`, [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Device not found' });
  await withCollector(req.params.id, res, async (c) => webAdminUrl(row.ip_address, await c.getServices()));
});

router.put('/:id/services/:serviceId', requireWrite, async (req, res) => {
  if (req.body.allowed_from !== undefined) return setServiceAllowedFrom(req, res);
  if (typeof req.body.disabled !== 'boolean') return res.status(400).json({ error: 'disabled (boolean) is required' });

  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  // Disabling the very service MikroMan talks to is an immediate, certain
  // self-lockout — and unlike other changes there is no legitimate way to do it
  // from here, so it is refused outright rather than merely guarded.
  if (req.body.disabled === true) {
    const mgmtService = managementService(deviceRow);
    const collector = new DeviceCollector(deviceRow);
    try {
      await collector.connect();
      const services = await collector.getServices();
      const target = (services as Record<string, string>[]).find((s) => s['.id'] === req.params.serviceId);
      if (target && target['name'] === mgmtService) {
        return res.status(409).json({
          lockout: true,
          reason: `'${mgmtService}' is the service MikroMan uses to reach this device. `
            + `Disabling it would make the device unmanageable from here.`,
        });
      }
    } catch { /* fall through to the guarded path */ } finally {
      collector.disconnect();
    }
  }

  await withGuardedChange(
    req.params.id,
    req,
    res,
    { kind: 'service.toggle', summary: `${req.body.disabled ? 'Disable' : 'Enable'} IP service` },
    async (c) => {
      await c.setServiceDisabled(req.params.serviceId, req.body.disabled);
      return { services: await c.getServices() };
    }
  );
});

/**
 * Change which addresses a service accepts connections from (#192). On the
 * service the manager connects through, a list that leaves out the manager's
 * own address is refused: it would cut the manager off at once. Change Guard
 * still undoes the change if the manager loses the device anyway.
 */
async function setServiceAllowedFrom(req: Request<{ id: string; serviceId: string }>, res: Response) {
  const parsed = parseAllowedList(req.body.allowed_from);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });

  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const mgmtService = managementService(deviceRow);

  let key: 'available-from' | 'address';
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const rows = await collector.getServicesWithConnections();
    const target = configuredServices(rows).find((s) => s['.id'] === req.params.serviceId);
    if (!target) return res.status(404).json({ error: 'Service not found on the device' });
    key = allowedFromKey(target);
    if (target['name'] === mgmtService && parsed.list.length > 0) {
      const peer = managerPeer(rows, mgmtService, collector.apiLocalPort());
      if (!peer) {
        return res.status(409).json({
          lockout: true,
          reason: `'${mgmtService}' is the service MikroMan uses to reach this device, and the manager ` +
            `couldn't tell which address the device sees it connecting from, so it can't check this list keeps it in.`,
        });
      }
      if (!addressAllowed(peer, parsed.list)) {
        return res.status(409).json({
          lockout: true,
          reason: `The device sees MikroMan connecting from ${peer}, which this list leaves out. ` +
            `'${mgmtService}' is the service the manager uses, so saving it would cut the manager off. Add ${peer} or its subnet.`,
        });
      }
    }
  } catch (err) {
    return res.status(502).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }

  await withGuardedChange(
    req.params.id,
    req,
    res,
    { kind: 'service.allowed-from', summary: `Set allowed addresses on IP service to ${parsed.list.join(', ') || 'any'}` },
    async (c) => {
      await c.setServiceAllowedFrom(req.params.serviceId, key, parsed.list);
      return { services: await c.getServices() };
    }
  );
}

// ─── Device identity (certificate and host key pinning, outside review P1-4) ──

// GET /api/devices/identity/pending — devices whose certificate or host key
// changed and wait for an admin, for the Security page.
router.get('/identity/pending', async (req, res) => {
  res.json(await pendingIdentityChanges(activeSite(req)));
});

// GET /api/devices/:id/identity — the pinned certificate and host key, and any change seen.
router.get('/:id/identity', async (req, res) => {
  res.json(await devicePins(parseInt(req.params.id, 10)));
});

// POST /api/devices/:id/identity/:kind/trust — accept the changed one. Admin
// only: this is the decision that the device, not an impostor, changed.
router.post('/:id/identity/:kind/trust', requireSiteAdmin, async (req, res) => {
  const kind = IDENTITY_KINDS.find((k) => k === req.params.kind);
  if (!kind) return res.status(400).json({ error: 'kind must be api-tls, ssh-host or serial' });
  const trusted = await trustNewIdentity(parseInt(req.params.id, 10), kind);
  if (!trusted) return res.status(404).json({ error: 'No changed certificate, host key or serial number is waiting for this device' });
  const message = kind === 'serial' ? 'New device accepted. Polling resumes on the next cycle.'
    : kind === 'api-tls' ? 'New certificate trusted.' : 'New host key trusted.';
  return res.json({ message });
});

// POST /api/devices/:id/plain-api/off — turn off the plain API once the
// manager is on API-SSL (#201). Refused unless the device is managed over
// API-SSL and a login over it works right now, and skipped while anything else
// is connected to the plain API (a script or monitoring tool would be cut off).
// The change itself runs under Change Guard.
router.post('/:id/plain-api/off', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const name = deviceRow.name.trim();
  if (!usesApiTls(deviceRow)) {
    return res.status(409).json({ error: `${name} is managed over the plain API. Switch it to API-SSL first; plain API can be turned off after that.` });
  }
  let serviceId: string | null = null;
  const collector = new DeviceCollector(deviceRow);
  try {
    // A fresh login over API-SSL: proof the manager won't need plain API.
    await collector.connect();
    const rows = await collector.getServicesWithConnections();
    const api = configuredServices(rows).find((s) => s['name'] === 'api');
    if (!api || api['disabled'] === 'true') return res.json({ already: true, message: `Plain API is already off on ${name}` });
    const users = plainApiUsers(rows);
    if (users.length > 0) {
      return res.status(409).json({
        error: `Plain API is in use on ${name} right now, from ${users.join(', ')}. Move ` +
          `${users.length === 1 ? 'it' : 'them'} to API-SSL (8729), then turn plain API off.`,
        in_use_by: users,
      });
    }
    serviceId = api['.id'];
  } catch (err) {
    return res.status(502).json({ error: `Couldn’t log in to ${name} over API-SSL just now, so plain API stays on: ${safeConnectionError('api-ssl', err)}` });
  } finally {
    collector.disconnect();
  }

  await withGuardedChange(
    req.params.id, req, res,
    { kind: 'service.toggle', summary: 'Turn off plain API (api); the manager uses API-SSL' },
    async (c) => {
      await c.setServiceDisabled(serviceId!, true);
      return { message: `Plain API is off on ${name}; the manager keeps using API-SSL` };
    },
  );
});

// POST /api/devices/:id/api-ssl — turn on API-SSL on the device and move the
// manager's connection to it once a login over it works (outside review P1-4).
// Signing a certificate can take minutes, longer than a proxy in front of the
// manager will wait, so a switch still going after a short wait is answered
// 202 and followed with GET .../api-ssl/status (#417).
router.post('/:id/api-ssl', requireWrite, async (req, res) => {
  const device = await queryOne<ApiSslDevice>(
    `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`, [req.params.id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  await answerWithTask(res, `api-ssl:${device.id}`, () => enableApiSsl(device), {
    failure: (err) => {
      // Connection failures get the usual safe wording; anything the device
      // itself said, or a step that explains itself, is shown as it is.
      const msg = (err as Error).message ?? String(err);
      const connectionProblem = !!(err as NodeJS.ErrnoException).code
        || /timeout|connection|invalid user name or password/i.test(msg);
      // In the log too, for when the reply never reaches the browser (#417).
      if (!connectionProblem) console.warn(`[api-ssl] ${device.name}: ${msg}${(err as { during?: string }).during ? ` (${(err as { during?: string }).during})` : ''}`);
      const denied = permissionProblem(err, device.api_username);
      return { httpStatus: 502, error: `Could not enable API-SSL: ${denied ?? (connectionProblem ? safeConnectionError('api-ssl', err) : msg)}` };
    },
    // Read by a page loaded before this change, which expects a result.
    stillRunning: { switched: false, steps: [], message: `Still working on ${device.name.trim()} (signing a certificate can take a few minutes). Reload the page shortly to see the outcome.` },
    detach: () => detachHeldLock(device.id),
    onSettled: () => dropLiveCache(device.id),
  });
});

router.get('/:id/api-ssl/status', (req, res) => {
  answerTaskStatus(res, `api-ssl:${parseInt(req.params.id, 10)}`, 'a switch to API-SSL');
});

// POST /api/devices/:id/www-ssl — WebFig over HTTPS (#234): certificate, www-ssl
// on, and plain www off only once HTTPS answers.
router.post('/:id/www-ssl', requireWrite, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const apiUser = (await queryOne<{ api_username: string }>(`SELECT api_username FROM devices WHERE id = $1`, [id]))?.api_username;
  // Same as API-SSL above: it may sign a certificate, so it may answer 202 (#417).
  await answerWithTask(res, `www-ssl:${id}`, () => enableWwwSsl(id), {
    failure: (err) => {
      const msg = (err as Error).message ?? String(err);
      if (msg === 'Device not found') return { httpStatus: 404, error: msg };
      const connectionProblem = !!(err as NodeJS.ErrnoException).code
        || /timeout|connection|invalid user name or password/i.test(msg);
      const denied = permissionProblem(err, apiUser);
      return { httpStatus: 502, error: `Could not switch WebFig to HTTPS: ${denied ?? (connectionProblem ? safeConnectionError('api', err) : msg)}` };
    },
    stillRunning: { switched: false, steps: [], message: 'Still working on the device (signing a certificate can take a few minutes). Reload the page shortly to see the outcome.' },
    detach: () => detachHeldLock(id),
    onSettled: () => dropLiveCache(id),
  });
});

router.get('/:id/www-ssl/status', (req, res) => {
  answerTaskStatus(res, `www-ssl:${parseInt(req.params.id, 10)}`, 'a switch to HTTPS');
});

// POST /api/devices/:id/romon — apply the device's RoMON setting (#311): its
// site's, its group's or the fleet default. Under Change Guard like any other
// write, though RoMON doesn't touch the IP path the manager uses.
router.post('/:id/romon', requireWrite, async (req, res) => {
  const device = await queryOne<DeviceRow & { site_id: number | null }>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const setting = await romonSettingFor(device.site_id ?? null);
  if (!setting) return res.status(400).json({ error: 'No RoMON setting applies to this device. Set one on the Sites page first.' });
  // Said as it applies to any device: RoMON may already be on, wanting only the secret.
  const summary = setting.enabled
    ? `Apply the RoMON setting (on${setting.secret != null ? ', with the site\u2019s secret' : ''})`
    : 'Apply the RoMON setting (off)';
  return withGuardedChange(req.params.id, req, res, { kind: 'romon.set', summary },
    async (c) => {
      await c.commandRunner().execute('/tool/romon/set', romonSetParams(setting));
      return { message: `${summary}: done` };
    },
    async () => {
      // The security score reads it again on the next look.
      await query(`DELETE FROM device_live_cache WHERE kind = 'posture' AND device_id = $1`, [device.id]).catch(() => {});
    });
});

// GET /api/devices/:id/security-posture — computes a hardening checklist.
// Heuristic, not standards-based: graduated weighting that won't saturate to 0,
// de-duplicated services, and it never proposes disabling the management
// service MikroMan itself connects through (that would self-lockout).
router.get('/:id/security-posture', async (req, res) => {
  const device = await queryOne<DeviceRow & {
    firmware_update_available?: boolean;
    latest_ros_version?: string | null;
    routerboard_upgrade_available?: boolean;
    firmware_version?: string | null;
    upgrade_firmware_version?: string | null;
  }>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  await withCollector(req.params.id, res, (c) => securityPosture(c, device));
});

/** The posture device type: the device row with its update columns. */
export type PostureDevice = DeviceRow & {
    firmware_update_available?: boolean;
    latest_ros_version?: string | null;
    routerboard_upgrade_available?: boolean;
    firmware_version?: string | null;
    upgrade_firmware_version?: string | null;
  };

/**
 * A device's hardening checklist and score (live: services, firewall, SNMP).
 * Shared by the device's Security tab and the dashboard's fleet rollup, which
 * caches it (#302).
 */
export async function securityPosture(c: DeviceCollector, device: PostureDevice) {
  // Which RouterOS service the platform uses to reach this device. Default api
  // (8728), or api-ssl where the device uses it (8729 or as set, #257). Never offered for disabling.
  const mgmtService = managementService(device);
  const isRouter = device.device_type === 'router';

    const [servicesRaw, fwRules, snmp, romonRow, romonSetting, v6Addresses, v6Rules, webserver] = await Promise.all([
      c.getServices().catch(() => [] as Record<string, string>[]),
      c.getFirewallRules().catch(() => [] as Record<string, string>[]),
      c.getSnmpConfig().catch(() => ({} as Record<string, string>)),
      // RoMON against its site's (or group's, or the fleet's) setting (#311).
      c.commandRunner().execute('/tool/romon/print').then((r) => r[0] ?? null).catch(() => null),
      romonSettingFor((device as { site_id?: number | null }).site_id ?? null).catch(() => null),
      // IPv6 has its own filter (#312); null where the menus can't be read.
      c.commandRunner().execute('/ipv6/address/print').catch(() => null),
      c.commandRunner().execute('/ipv6/firewall/filter/print').catch(() => null),
      // Which parts of the web server answer (#736); null on a RouterOS without the menu.
      c.commandRunner().execute('/ip/service/webserver/print').then((r) => r[0] ?? null).catch(() => null),
    ]);

    // De-duplicate /ip/service rows by name (some devices report duplicates,
    // e.g. api/route_BFD twice) so a service is only ever counted once.
    const services = Array.from(new Map(servicesRaw.map(s => [s['name'] ?? s['.id'], s])).values());

    const checks: PostureCheck[] = [];

    for (const s of services) {
      const name = s['name'] ?? '';
      if (s['disabled'] === 'true') continue;

      if (name === 'telnet' || name === 'ftp') {
        checks.push({ id: `service-${name}`, severity: 'high', serviceId: s['.id'],
          title: `Cleartext service "${name}" is enabled`,
          detail: `${name} sends credentials and data unencrypted. Disable it; use SSH/SFTP instead.` });
      } else if (name === 'www') {
        const plain = plainSignIns(webserver);
        // Nothing to sign in to: on for certificate renewals, say (#736).
        if (!plain.webfig && !plain.rest) continue;
        const what = plain.webfig ? 'WebFig' : 'REST API';
        checks.push({ id: 'service-www', severity: 'medium', serviceId: s['.id'], fix: 'www-ssl',
          title: `Unencrypted ${what} (www) is enabled`,
          detail: `The HTTP ${plain.webfig ? 'WebFig interface' : 'REST API'} is unencrypted. Switch to HTTPS: the manager enables "www-ssl" ` +
            '(with a self-signed certificate if it has none) and turns "www" off only once HTTPS answers.' });
      } else if (name === 'www-ssl' && (!s['certificate'] || s['certificate'] === 'none')) {
        // Enabled without a certificate it can't complete a TLS handshake, so
        // WebFig over HTTPS doesn't work at all (#234).
        checks.push({ id: 'www-ssl-no-cert', severity: 'low', fix: 'www-ssl',
          title: 'HTTPS WebFig (www-ssl) has no certificate',
          detail: '"www-ssl" is enabled but has no certificate, so it can\u2019t answer HTTPS. Switching to HTTPS ' +
            'assigns one (api-ssl\u2019s, or a new self-signed certificate).' });
      } else if (name === 'api' && mgmtService !== 'api') {
        // Plaintext API is on but the platform connects via api-ssl — safe to flag/disable.
        checks.push({ id: 'service-api', severity: 'medium', serviceId: s['.id'], fix: 'api-off',
          title: 'Unencrypted API (api) is enabled',
          detail: 'The plaintext RouterOS API is exposed, and the manager already uses API-SSL. Turn plain API off: ' +
            'the manager first checks it can log in over API-SSL and that nothing else is connected to plain API.' });
      } else if (name === mgmtService && name === 'api') {
        // The platform is connected through cleartext API — advise, but do NOT
        // offer to disable it (that would cut MikroMan off the device).
        checks.push({ id: 'mgmt-api-cleartext', severity: 'medium', fix: 'api-ssl',
          title: 'MikroMan connects over the plain API',
          detail: 'This device is managed over the unencrypted API (8728), which sends its login in the clear on every poll. ' +
            'Switch to API-SSL: the manager enables it on the device (with a self-signed certificate if it has none) ' +
            'and moves over only once it has logged in over it.' });
      }
    }

    // Input-chain firewall: a real concern on routers; switches/APs commonly
    // (and legitimately) rely on an upstream router's firewall, so it's only
    // informational there rather than a high-severity hit.
    const drops = inputDrops(fwRules);
    // Dropping only invalid packets, a blacklist or some ports is less than a
    // firewall but more than none, so it is said more softly (#726).
    const someOnly = (v6: string) => (isRouter
      ? `The ${v6}input chain drops only some traffic, such as invalid packets, a blocklist or certain ports, so the router's own services are still open${v6 ? ' over IPv6' : ''} to everything else. Add a rule that drops what isn't allowed, or mute this if it's on purpose.`
      : `The ${v6}input chain drops only some traffic. If this device relies on an upstream router's firewall, that is fine.`);
    if (drops !== 'general') {
      checks.push({
        id: 'no-input-firewall', severity: !isRouter ? 'low' : drops === 'some' ? 'medium' : 'high', fix: 'firewall-quick',
        title: drops === 'some' ? 'The input firewall drops only some traffic' : 'No input-chain firewall rule',
        detail: drops === 'some' ? someOnly('') : isRouter
          ? 'This router has no enabled drop/reject rule on the input chain, leaving its own services exposed. Add a baseline input firewall.'
          : 'No input-chain firewall on this device. Switches/APs often rely on an upstream router firewall — confirm that is the case.',
      });
    }

    const drops6 = missingIpv6InputFirewall(v6Addresses, v6Rules);
    if (drops6) {
      checks.push({
        id: 'no-input-firewall-v6', severity: !isRouter ? 'low' : drops6 === 'some' ? 'medium' : 'high', fix: 'firewall-quick',
        title: drops6 === 'some' ? 'The IPv6 input firewall drops only some traffic' : 'No IPv6 input-chain firewall rule',
        detail: drops6 === 'some' ? someOnly('IPv6 ') : isRouter
          ? 'This router has a routable IPv6 address but no enabled drop/reject rule on the IPv6 input chain, so its own services are open over IPv6 whatever the IPv4 firewall says. Add a baseline IPv6 input firewall (/ipv6/firewall/filter).'
          : 'This device has a routable IPv6 address and no IPv6 input-chain firewall. If it relies on an upstream router, confirm that router filters IPv6 too.',
      });
    }

    if (snmp && snmp['enabled'] === 'true') {
      checks.push({ id: 'snmp-enabled', severity: 'low', title: 'SNMP is enabled',
        detail: 'Ensure SNMP uses a non-default community string and is restricted to trusted addresses.' });
    }

    // Pending RouterOS / RouterBOOT updates, from the device row (#371).
    checks.push(...updateChecks(device));
    // Known CVEs for its RouterOS version, from the stored vulnerability list.
    checks.push(...cveChecks(device.ros_version, (await cveMatchesByDevice([device.id])).get(device.id) ?? []));

    checks.push(...romonChecks(romonRow, romonSetting));

    // Suppressions (issue #101). A finding the operator has judged inapplicable is
    // marked rather than hidden: it stays visible, greyed, and stops counting
    // against the score. Hiding it outright would make the posture unauditable.
    const supp = await query<{ check_id: string; device_id: number | null; reason: string | null }>(
      `SELECT check_id, device_id, reason FROM security_check_suppressions
       WHERE device_id IS NULL OR device_id = $1`,
      [device.id]
    ).catch(() => []);
    return markAndScore(checks, device.id, supp);
}


// GET /api/devices/:id/resources (live resource usage)
router.get('/:id/resources', async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const resource = await collector.getSystemResource();
    return res.json(resource);
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/system-config
router.get('/:id/system-config', async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const config = await collector.getSystemConfig();
    return res.json(config);
  } finally {
    collector.disconnect();
  }
});

// PUT /api/devices/:id/system-config
router.put('/:id/system-config', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const { identity, ntp_enabled, ntp_primary, ntp_secondary, dns_servers, dns_allow_remote } = req.body;

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    // Each setting is applied only when it is in the request (the form sends
    // only what changed). NTP and DNS used to be rewritten whenever the form was
    // saved, and turning NTP on or off alone did nothing at all.
    if (identity !== undefined) {
      await collector.setSystemIdentity(identity);
    }
    if (ntp_enabled !== undefined || ntp_primary !== undefined || ntp_secondary !== undefined) {
      await collector.setNtpConfig({
        enabled: ntp_enabled === undefined ? undefined : ntp_enabled !== false,
        primary: ntp_primary,
        secondary: ntp_secondary,
      });
    }
    if (dns_servers !== undefined || dns_allow_remote !== undefined) {
      await collector.setDnsConfig({
        servers: dns_servers,
        allowRemote: dns_allow_remote === undefined ? undefined : dns_allow_remote === true,
      });
    }
    return res.json({ message: 'System configuration updated' });
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/ip-addresses
router.get('/:id/ip-addresses', async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const addresses = await collector.getIpAddresses();
    // ?include=ipv6 adds the IPv6 addresses, for the Edit form's address
    // picker (#178). Not by default: this list also backs the IPv4 address
    // tab, whose add and remove act on /ip/address.
    if (req.query.include === 'ipv6') {
      const v6 = await collector.getIpv6Addresses();
      return res.json([...addresses, ...v6.map((a) => ({ ...a, family: 'ipv6' }))]);
    }
    return res.json(addresses);
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/ip-addresses
router.post('/:id/ip-addresses', requireWrite, async (req, res) => {
  const { address, interface: iface } = req.body;
  if (!address || !iface) {
    return res.status(400).json({ error: 'address and interface are required' });
  }
  const notHost = hostAddressProblem(String(address));
  if (notHost) return res.status(400).json({ error: notHost });

  await withGuardedChange(
    req.params.id,
    req,
    res,
    { kind: 'ip.add', summary: `Add ${address} on ${iface}` },
    async (c) => {
      await c.addIpAddress(address, iface);
      return { message: `Address ${address} added` };
    },
    async (c) => { await c.collectIpAddressesCache(); }
  );
});

// PUT /api/devices/:id/ip-addresses/:addrId { address?, interface?, comment?, disabled? }
// Edit an address in place (#285). Guarded and predicted: changing, moving or
// disabling the address the manager connects to cuts it off.
router.put('/:id/ip-addresses/:addrId', requireWrite, async (req, res) => {
  const parsed = ipAddressEdit(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const fields = parsed.fields;
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'ip.set',
      summary: `Edit IP address ${fields.address ?? req.params.addrId}`,
      change: { kind: 'ip.set', addressId: req.params.addrId, fields },
    },
    async (c) => {
      await c.updateIpAddress(req.params.addrId, fields);
      return { message: 'IP address updated' };
    },
    async (c) => { await c.collectIpAddressesCache(); }
  );
});

// DELETE /api/devices/:id/ip-addresses/:addrId
// Guarded: removing the address the manager connects to is an immediate, total cut.
router.delete('/:id/ip-addresses/:addrId', requireWrite, async (req, res) => {
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'ip.remove',
      summary: `Remove IP address ${req.params.addrId}`,
      change: { kind: 'ip.remove', addressId: req.params.addrId },
    },
    async (c) => {
      await c.removeIpAddress(req.params.addrId);
      return { message: 'IP address removed' };
    },
    async (c) => { await c.collectIpAddressesCache(); }
  );
});

// POST /api/devices/:id/check-update
router.post('/:id/check-update', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const updateInfo = await collector.checkForUpdates();

    // Persist results so the UI reflects the latest check immediately
    const ownLatest = (updateInfo['latest-version'] ?? '').trim();
    const installedVersion = (updateInfo['installed-version'] ?? '').trim();
    const statusText = (updateInfo['status'] ?? '').toLowerCase();
    // Compared as versions, not as strings: "different" is not "newer", and
    // reading it that way offered an older release as an update (#144). What
    // the device's package mirror holds counts too (#482).
    const mirrorVersion = (await mirrorVersions([deviceRow.id]).catch(() => new Map<number, string>())).get(deviceRow.id);
    const merged = withMirrorUpdate(installedVersion, {
      available: updateAvailable({ installed: installedVersion, latest: ownLatest, status: statusText }),
      latest: ownLatest || null,
    }, mirrorVersion);

    await query(
      `UPDATE devices SET firmware_update_available = $1, latest_ros_version = $2, updated_at = NOW() WHERE id = $3`,
      [merged.available, merged.latest, deviceRow.id]
    );

    return res.json(merged.latest && merged.latest !== ownLatest
      ? { ...updateInfo, 'latest-version': merged.latest, 'status': `New version is available on the package mirror` }
      : updateInfo);
  } finally {
    collector.disconnect();
  }
});

// ─── Per-device SSH keys (#110) ──────────────────────────────────────────────


/**
 * GET /api/devices/:id/ssh-key — key status.
 *
 * The private half is never returned. Not here, not anywhere: it exists so that
 * nobody has to hold a credential, and handing it back through the API would
 * defeat the point while widening the surface at the same time.
 */
router.get('/:id/ssh-key', async (req, res) => {
  try {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT device_id, key_type, public_key, fingerprint, ssh_username, status,
              last_error, last_verified_at, deployed_at, created_at
         FROM device_ssh_keys WHERE device_id = $1`,
      [req.params.id]
    );
    res.json({ key: row ?? null });
  } catch (error) {
    console.error('Error fetching SSH key:', error);
    res.status(500).json({ error: 'Failed to fetch SSH key' });
  }
});

// POST /api/devices/:id/ssh-key — generate, deploy and verify (rotates if one exists)
router.post('/:id/ssh-key', requireWrite, async (req, res) => {
  const target = await queryOne<any>(`SELECT ${SSH_TARGET_COLS} FROM devices WHERE id = $1`, [req.params.id]);
  if (!target) return res.status(404).json({ error: 'Device not found' });

  try {
    const { sshKeyService } = await import('../services/SshKeyService');
    const rotate = (req.body as { rotate?: boolean })?.rotate === true;
    const key = await sshKeyService.deploy(target, { rotate });
    res.json({
      // Not "password access is unchanged" — that was wrong, and testing on
      // hardware proved it. RouterOS refuses password SSH for a user once a key
      // is bound to them, so this is a real trade the operator must know about.
      message: rotate
        ? 'New key deployed and verified; the previous one has been removed.'
        : 'Key deployed and verified. Note that RouterOS now requires this key for SSH — '
          + 'password SSH is disabled for this user until the key is revoked. '
          + 'The API and WinBox are unaffected.',
      key: { fingerprint: key.fingerprint, status: key.status, public_key: key.public_key },
    });
  } catch (error) {
    // Deployment failures leave password auth untouched by design, and the
    // message says so — otherwise the natural fear is that access was lost.
    console.error('SSH key deployment failed:', (error as Error).message);
    res.status(502).json({ error: (error as Error).message });
  }
});

// POST /api/devices/:id/ssh-key/verify — re-prove an existing key
router.post('/:id/ssh-key/verify', requireWrite, async (req, res) => {
  const target = await queryOne<any>(`SELECT ${SSH_TARGET_COLS} FROM devices WHERE id = $1`, [req.params.id]);
  if (!target) return res.status(404).json({ error: 'Device not found' });

  const { sshKeyService } = await import('../services/SshKeyService');
  const result = await sshKeyService.verify(target);
  res.status(result.ok ? 200 : 502).json(
    result.ok
      ? { message: 'Key authenticated successfully.' }
      : { error: `Key did not authenticate: ${result.error}` }
  );
});

// DELETE /api/devices/:id/ssh-key — stop using the key, and remove it if reachable
router.delete('/:id/ssh-key', requireWrite, async (req, res) => {
  const target = await queryOne<any>(`SELECT ${SSH_TARGET_COLS} FROM devices WHERE id = $1`, [req.params.id]);
  if (!target) return res.status(404).json({ error: 'Device not found' });

  const { sshKeyService } = await import('../services/SshKeyService');
  const result = await sshKeyService.revoke(target);
  res.json({
    message: result.removedFromDevice
      ? 'Key revoked and removed from the device.'
      : `Key forgotten here, but it could not be removed from the device (${result.error}). Remove it manually via /user/ssh-keys.`,
    removed_from_device: result.removedFromDevice,
  });
});

/**
 * POST /api/devices/ssh-keys/deploy-all — retroactively key every device missing one.
 *
 * Sequential rather than parallel: each deployment opens two SSH sessions and
 * ends by proving the key, and running sixty of those at once would be a
 * thundering herd against the fleet for no wall-clock gain worth having.
 */
router.post('/ssh-keys/deploy-all', requireAdmin, async (req, res) => {
  // This is the most consequential call in the feature: it disables password SSH
  // across an entire fleet in one request. The per-device path asks for an
  // acknowledgement in the UI, and an endpoint that can do it sixty times over
  // should not be easier to trigger than the one that does it once.
  if ((req.body as { confirm?: boolean })?.confirm !== true) {
    return res.status(400).json({
      error: 'Refusing to deploy fleet-wide without confirmation. This disables password ' +
             'SSH for the configured user on every device it touches; the API and WinBox ' +
             'are unaffected. Repeat with {"confirm": true} once that is understood.',
    });
  }

  // Same eligibility as the fleet job (/api/ssh-keys/fleet), including the
  // API-login fallback. Kept for API callers; it runs inside one request, so
  // large fleets should use the job instead.
  const candidates = await query<any>(
    `SELECT ${SSH_TARGET_COLS}, d.status,
            EXISTS (SELECT 1 FROM device_ssh_keys k WHERE k.device_id = d.id AND k.status = 'verified')
              AS has_verified_key
       FROM devices d
      WHERE d.status != 'disabled'
      ORDER BY d.name`
  );
  const targets = candidates.filter((t) => classifyKeyTarget(t).kind === 'eligible');

  const { sshKeyService } = await import('../services/SshKeyService');
  const results: { device_id: number; name: string; ok: boolean; error?: string }[] = [];
  for (const t of targets) {
    try {
      await sshKeyService.deploy(t);
      results.push({ device_id: t.id, name: t.name, ok: true });
    } catch (e) {
      results.push({ device_id: t.id, name: t.name, ok: false, error: (e as Error).message });
    }
  }
  res.json({ considered: targets.length, succeeded: results.filter((r) => r.ok).length, results });
});

/**
 * POST /api/devices/:id/install-update — install a pending RouterOS update.
 *
 * The check on the line below is load-bearing, not a courtesy. RouterOS installs
 * the version discovered by `check-for-updates` **in the same API session**;
 * issued on its own, `/system/package/update/install` replies `!done` and does
 * nothing at all. This route used to do exactly that, so the button reported
 * "Update installation initiated. Device will reboot." while the device sat
 * untouched — verified against a switch that ignored this endpoint and then
 * upgraded two minutes later through the rollout path, which does check first.
 *
 * The flag is likewise not cleared here. An upgrade takes minutes and a reboot,
 * neither of which an HTTP request can wait for, so claiming the device is
 * current the moment the command is sent puts a false "up to date" on every
 * screen until the poller contradicts it. The poller owns that transition; this
 * route reports only what it actually knows.
 */
router.post('/:id/install-update', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();

    const status = await collector.checkForUpdates();
    const installed = (status['installed-version'] || '').trim();
    const latest = (status['latest-version'] || '').trim();

    // Only a genuinely newer version: a channel offering an older release would
    // otherwise install it, a downgrade (P2-9).
    // A new major version (RouterOS 6 to 7) only when asked for in so many words.
    const decision = upgradeDecision(installed, latest, { allowMajor: req.body?.allow_major === true });
    if (decision.action === 'skip' && decision.code === 'major') {
      return res.status(409).json({
        error: decision.reason, code: 'major_upgrade', installed_version: installed || null, latest_version: latest,
      });
    }
    // Nothing from MikroTik, but the device's package mirror has a newer
    // version (#482): this button installs from MikroTik's servers, so say
    // where the mirror's upgrade is, and don't call the device up to date.
    if (decision.action === 'skip') {
      const mirrorVersion = (await mirrorVersions([deviceRow.id]).catch(() => new Map<number, string>())).get(deviceRow.id);
      if (mirrorVersion && withMirrorUpdate(installed, { available: false, latest: null }, mirrorVersion).available) {
        return res.json({
          started: false, installed_version: installed || null, mirror_version: mirrorVersion,
          message: `RouterOS ${mirrorVersion} is on this device's package mirror, not offered by MikroTik's servers. ` +
            'Upgrade it from Firmware with a rollout, choosing Packages from: Local mirror.',
        });
      }
    }
    if (decision.action === 'skip' && decision.reason !== 'Already up to date') {
      return res.json({ started: false, installed_version: installed || null, message: decision.reason });
    }
    if (decision.action === 'skip') {
      // Nothing to do is a real answer, not a failure — and it is the one state
      // in which the device genuinely is current, so the flag can be trusted.
      await query(
        `UPDATE devices SET firmware_update_available = FALSE,
                latest_ros_version = NULLIF($2,''), updated_at = NOW() WHERE id = $1`,
        [deviceRow.id, latest]
      );
      return res.json({
        started: false,
        installed_version: installed || null,
        message: `Already running ${installed || 'the latest version'} — nothing to install.`,
      });
    }

    await collector.installUpdate();
    await rosInstallStarted(deviceRow.id, latest, req.user?.username ?? null);
    await query(
      `UPDATE devices SET latest_ros_version = NULLIF($2,''), updated_at = NOW() WHERE id = $1`,
      [deviceRow.id, latest]
    );
    return res.json({
      started: true,
      installed_version: installed || null,
      target_version: latest,
      message: `Installing ${latest}. The device will reboot; the new version appears once it is back and polled.`,
    });
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/check-routerboard
router.post('/:id/check-routerboard', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const info = await collector.checkRouterboardUpgrade();
    await query(
      `UPDATE devices SET routerboard_upgrade_available = $1, upgrade_firmware_version = $2, updated_at = NOW() WHERE id = $3`,
      [info.upgradeAvailable, info.upgradeFirmware || null, deviceRow.id]
    );
    return res.json(info);
  } finally {
    collector.disconnect();
  }
});

/**
 * POST /api/devices/:id/install-routerboard — apply a pending RouterBOOT upgrade.
 *
 * Same shape as install-update above, and it had the same two faults: no check
 * that anything was pending, and the flag cleared before the reboot it depends
 * on had happened. `/system/routerboard/upgrade` on a current bootloader is a
 * no-op, so the reboot that followed accomplished nothing while the UI reported
 * an upgrade — and rebooting a device to achieve nothing is worse here than in
 * the RouterOS case, because it costs an outage.
 */
router.post('/:id/install-routerboard', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();

    const info = await collector.checkRouterboardUpgrade();
    if (!info.upgradeAvailable) {
      await query(
        `UPDATE devices SET routerboard_upgrade_available = FALSE,
                upgrade_firmware_version = NULLIF($2,''), updated_at = NOW() WHERE id = $1`,
        [deviceRow.id, info.upgradeFirmware]
      );
      return res.json({
        started: false,
        current_firmware: info.currentFirmware || null,
        message: `RouterBOOT is already at ${info.currentFirmware || 'the current version'} — nothing to upgrade.`,
      });
    }

    await collector.installRouterboardUpgrade();
    await query(
      `UPDATE devices SET upgrade_firmware_version = NULLIF($2,''), updated_at = NOW() WHERE id = $1`,
      [deviceRow.id, info.upgradeFirmware]
    );
    return res.json({
      started: true,
      current_firmware: info.currentFirmware || null,
      target_firmware: info.upgradeFirmware,
      message: `Upgrading RouterBOOT to ${info.upgradeFirmware}. The device will reboot.`,
    });
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/reboot
router.post('/:id/reboot', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    await collector.reboot();
    return res.json({ message: 'Reboot command sent. Device will restart shortly.' });
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/poe — the ports that can supply PoE, read live (#291):
// where the power-cycle button belongs, whether or not anything is drawing
// power right now. Empty on a device without PoE-out.
router.get('/:id/poe', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => ({
    ports: (await c.getAllPoEStatus()).map((p) => ({ name: p['name'] ?? '', poeOut: p['poe-out'] ?? null })).filter((p) => p.name),
  }));
});

// POST /api/devices/:id/ports/:name/poe-power-cycle { seconds?, confirm_management? }
// Cut a port's PoE output briefly and restore it (#291). Nothing to revert, so
// not under Change Guard; but when management arrives on this port, the device
// it powers may carry the manager's connection, so that asks first (409).
router.post('/:id/ports/:name/poe-power-cycle', requireWrite, async (req, res) => {
  const name = req.params.name;
  if (!IFACE_NAME.test(name)) return res.status(400).json({ error: 'Invalid port name.' });
  const seconds = req.body?.seconds === undefined ? 5 : Number(req.body.seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) return res.status(400).json({ error: 'seconds must be a whole number from 1 to 60' });
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  if (req.body?.confirm_management !== true) {
    try {
      const path = resolveManagementPath(await captureSnapshot(deviceRow as unknown as GuardDevice), deviceRow as unknown as GuardDevice);
      if (path.ingressPort === name) {
        return res.status(409).json({
          needs_confirmation: true,
          error: `Management traffic reaches this device through ${name}. If the device it powers carries that traffic, the manager will lose contact for about ${seconds} seconds plus its boot time.`,
        });
      }
    } catch { /* can't tell; the power-cycle itself is harmless to this device */ }
  }
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    await collector.poePowerCycle(name, seconds);
    console.log(`[poe] ${logSafe(deviceRow.name)}: power-cycled ${logSafe(name)} for ${seconds}s`);
    return res.json({ message: `PoE on ${name} is off for ${seconds} seconds, then back on.` });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/clock
router.get('/:id/clock', async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const clock = await collector.getClockConfig();
    return res.json(clock);
  } finally {
    collector.disconnect();
  }
});

// PUT /api/devices/:id/clock
router.put('/:id/clock', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    await collector.setClockConfig(req.body);
    return res.json({ message: 'Clock updated' });
  } finally {
    collector.disconnect();
  }
});

// POST /api/devices/:id/routing (add static route)
// Guarded: a new low-distance default route can re-point the path back to the manager.
// Optional routing_table places the route in a VRF / routing table; omitted = main.
const ROUTING_TABLE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
router.post('/:id/routing', requireWrite, async (req, res) => {
  const { dst_address, gateway, distance, comment } = req.body;
  const routingTable = typeof req.body.routing_table === 'string' ? req.body.routing_table.trim() : '';
  if (!dst_address || !gateway) {
    return res.status(400).json({ error: 'dst_address and gateway are required' });
  }
  const routeProblem = routeInputProblem(String(dst_address), String(gateway));
  if (routeProblem) return res.status(400).json({ error: routeProblem });
  if (req.body.routing_table !== undefined && req.body.routing_table !== null && typeof req.body.routing_table !== 'string') {
    return res.status(400).json({ error: 'routing_table must be a string' });
  }
  if (routingTable && !ROUTING_TABLE_NAME.test(routingTable)) {
    return res.status(400).json({ error: 'routing_table contains characters that are not allowed' });
  }
  const dist = distance === undefined || distance === null || distance === '' ? undefined : Number(distance);
  const tableName = routingTable && routingTable !== 'main' ? routingTable : undefined;

  // Checked before the guard arms anything: a typo'd table is a 400, not a failed apply.
  if (tableName) {
    const deviceRow = await queryOne<any>(
      `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
      [req.params.id]
    );
    if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
    const probe = new DeviceCollector(deviceRow);
    try {
      await probe.connect();
      if (!(await probe.routingTableExists(tableName))) {
        return res.status(400).json({ error: `Routing table "${tableName}" does not exist on this device` });
      }
    } catch (err) {
      return res.status(502).json({ error: `Could not verify routing table: ${(err as Error).message}` });
    } finally {
      probe.disconnect();
    }
  }

  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'route.add',
      summary: `Add route ${dst_address} via ${gateway}${routingTable ? ` in table ${routingTable}` : ''}`,
      change: {
        kind: 'route.add',
        dstAddress: String(dst_address),
        gateway: String(gateway),
        distance: dist !== undefined && Number.isFinite(dist) ? dist : undefined,
        table: routingTable || undefined,
      },
    },
    async (c) => {
      await c.addRoute(dst_address, gateway, distance, comment, tableName);
      return { message: 'Route added' };
    }
  );
});

// DELETE /api/devices/:id/routing/:routeId
// Guarded: removing the default route cuts off any manager that isn't on-subnet.
router.delete('/:id/routing/:routeId', requireWrite, async (req, res) => {
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'route.remove',
      summary: `Remove route ${req.params.routeId}`,
      change: { kind: 'route.remove', routeId: req.params.routeId },
    },
    async (c) => {
      await c.removeRoute(req.params.routeId);
      return { message: 'Route removed' };
    }
  );
});

// ─── OSPF ─────────────────────────────────────────────────────────────────────
router.get('/:id/routing/ospf', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getOspfData());
  } finally { collector.disconnect(); }
});

// IS-IS (#564), read-only: instances, interfaces, adjacencies and LSPs.
router.get('/:id/routing/isis', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getIsisData());
  } finally { collector.disconnect(); }
});

// OSPF, BGP, routing tables and filters run under Change Guard. None of it is
// simulated, but deleting the instance that carries the route back to the
// manager is undone automatically instead of stranding the device (P2-8).
router.post('/:id/routing/ospf/instance', requireWrite, async (req, res) => {
  // Checked, not passed to RouterOS as it came (#629).
  const inst = parseOspfInstance(req.body ?? {});
  if ('error' in inst) return res.status(400).json({ error: inst.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.instance.post', summary: `Add OSPF instance ${inst.name}` },
    async (collector) => { await collector.addOspfInstance(inst); return { success: true }; });
});

// Change an instance's router ID, filters, default route and redistribution (#659).
router.put('/:id/routing/ospf/instance/:itemId', requireWrite, async (req, res) => {
  const change = ospfInstanceChange(req.body ?? {});
  if ('error' in change) return res.status(400).json({ error: change.error });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 64) : '';
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.instance.put', summary: `Change OSPF instance${name ? ` ${name}` : ''}` },
    async (collector) => { await collector.setOspfInstance(decodeURIComponent(req.params.itemId), change.set, change.unset); return { success: true }; });
});

router.delete('/:id/routing/ospf/instance/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.instance.delete', summary: 'Remove routing ospf instance' },
    async (collector) => { await collector.removeOspfInstance(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

router.post('/:id/routing/ospf/area', requireWrite, async (req, res) => {
  const a = parseOspfArea(req.body ?? {});
  if ('error' in a) return res.status(400).json({ error: a.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.area.post', summary: `Add OSPF area ${a.name} (${a.areaId})` },
    async (collector) => { await collector.addOspfArea(areaParams(a, false)); return { success: true }; });
});

// Edit an area, and add, edit or remove its ranges (#606).
router.put('/:id/routing/ospf/area/:itemId', requireWrite, async (req, res) => {
  const a = parseOspfArea(req.body ?? {});
  if ('error' in a) return res.status(400).json({ error: a.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.area.put', summary: `Change OSPF area ${a.name} (${a.areaId})` },
    async (collector) => { await collector.setOspfArea(decodeURIComponent(req.params.itemId), areaParams(a, true), areaUnset(a)); return { success: true }; });
});

router.post('/:id/routing/ospf/area-range', requireWrite, async (req, res) => {
  const r = parseOspfRange(req.body ?? {});
  if ('error' in r) return res.status(400).json({ error: r.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.range.post', summary: `Add OSPF range ${r.prefix} to area ${r.area}` },
    async (collector) => { await collector.addOspfRange(rangeParams(r, false)); return { success: true }; });
});

router.put('/:id/routing/ospf/area-range/:itemId', requireWrite, async (req, res) => {
  const r = parseOspfRange(req.body ?? {});
  if ('error' in r) return res.status(400).json({ error: r.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.range.put', summary: `Change OSPF range ${r.prefix} in area ${r.area}` },
    async (collector) => { await collector.setOspfRange(decodeURIComponent(req.params.itemId), rangeParams(r, true), r.cost === null); return { success: true }; });
});

router.delete('/:id/routing/ospf/area-range/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.range.delete', summary: 'Remove OSPF area range' },
    async (collector) => { await collector.removeOspfRange(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

router.delete('/:id/routing/ospf/area/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.area.delete', summary: 'Remove routing ospf area' },
    async (collector) => { await collector.removeOspfArea(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

// Interface templates (#659): which interfaces or networks run OSPF, in which area, and how.
router.post('/:id/routing/ospf/template', requireWrite, async (req, res) => {
  const t = parseOspfTemplate(req.body ?? {});
  if ('error' in t) return res.status(400).json({ error: t.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.template.post', summary: `Run OSPF on ${templateLabel(t)}` },
    async (collector) => { await collector.addOspfTemplate(templateParams(t, false)); return { success: true }; });
});

router.put('/:id/routing/ospf/template/:itemId', requireWrite, async (req, res) => {
  const t = parseOspfTemplate(req.body ?? {});
  if ('error' in t) return res.status(400).json({ error: t.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.template.put', summary: `Change OSPF on ${templateLabel(t)}` },
    async (collector) => { await collector.setOspfTemplate(decodeURIComponent(req.params.itemId), templateParams(t, true), templateUnset(t)); return { success: true }; });
});

// Passive on every PPPoE session (#659): a list the PPPoE profiles fill, and one passive template on it.
router.post('/:id/routing/ospf/pppoe-passive', requireWrite, async (req, res) => {
  const area = typeof req.body?.area === 'string' ? req.body.area.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(area)) return res.status(400).json({ error: 'Choose the area' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.pppoe-passive', summary: `Run OSPF passive on all PPPoE sessions (area ${area})` },
    async (collector) => {
      const done = await collector.setupOspfPppoePassive(area);
      return { success: true, steps: done.steps, profiles: done.profiles };
    });
});

router.delete('/:id/routing/ospf/template/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.ospf.template.delete', summary: 'Remove OSPF interface template' },
    async (collector) => { await collector.removeOspfTemplate(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

// ─── BGP ──────────────────────────────────────────────────────────────────────
router.get('/:id/routing/bgp', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getBgpData());
  } finally { collector.disconnect(); }
});

router.post('/:id/routing/bgp/connection', requireWrite, async (req, res) => {
  const parsed = parseBgpConnection(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'routing.bgp.connection.post', summary: `Add BGP connection ${parsed.name} to ${parsed.remoteAddress}${parsed.remoteAs ? ` (AS ${parsed.remoteAs})` : ''}` },
    async (collector) => {
      const r = await collector.addBgpConnection(parsed);
      return { success: true, ...(r.instanceCreated ? { instance_created: r.instanceCreated } : {}) };
    });
});

// PUT /api/devices/:id/routing/bgp/connection/:itemId — change a connection's
// peer, role and options (#629); its instance and local AS stay.
router.put('/:id/routing/bgp/connection/:itemId', requireWrite, async (req, res) => {
  const parsed = parseBgpConnection(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-Fa-f]+$/.test(itemId)) return res.status(400).json({ error: 'Not a connection id' });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'routing.bgp.connection.put', summary: `Change BGP connection ${parsed.name} to ${parsed.remoteAddress}${parsed.remoteAs ? ` (AS ${parsed.remoteAs})` : ''}` },
    async (collector) => { await collector.editBgpConnection(itemId, parsed); return { success: true }; });
});

// BGP instances (#629): add, change and remove, on RouterOS 7.20 and later.
router.post('/:id/routing/bgp/instance', requireWrite, async (req, res) => {
  const inst = parseBgpInstance(req.body ?? {});
  if ('error' in inst) return res.status(400).json({ error: inst.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bgp.instance.post', summary: `Add BGP instance ${inst.name} (AS ${inst.as})` },
    async (collector) => { await collector.addBgpInstance(inst); return { success: true }; });
});

router.put('/:id/routing/bgp/instance/:itemId', requireWrite, async (req, res) => {
  const inst = parseBgpInstance(req.body ?? {});
  if ('error' in inst) return res.status(400).json({ error: inst.error });
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-Fa-f]+$/.test(itemId)) return res.status(400).json({ error: 'Not an instance id' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bgp.instance.put', summary: `Change BGP instance ${inst.name} (AS ${inst.as})` },
    async (collector) => { await collector.setBgpInstance(itemId, inst); return { success: true }; });
});

router.delete('/:id/routing/bgp/instance/:itemId', requireWrite, async (req, res) => {
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-Fa-f]+$/.test(itemId)) return res.status(400).json({ error: 'Not an instance id' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bgp.instance.delete', summary: 'Remove a BGP instance' },
    async (collector) => { await collector.removeBgpInstance(itemId); return { success: true }; });
});

router.delete('/:id/routing/bgp/connection/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bgp.connection.delete', summary: 'Remove routing bgp connection' },
    async (collector) => { await collector.removeBgpConnection(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

// ─── BFD (#629) ───────────────────────────────────────────────────────────────
router.get('/:id/routing/bfd', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getBfdData());
  } finally { collector.disconnect(); }
});

router.post('/:id/routing/bfd', requireWrite, async (req, res) => {
  const parsed = parseBfdConfig(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bfd.post', summary: `Run BFD on ${parsed.interfaces}` },
    async (collector) => { await collector.addBfdConfiguration(parsed); return { success: true }; });
});

router.put('/:id/routing/bfd/:itemId', requireWrite, async (req, res) => {
  const parsed = parseBfdConfig(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-Fa-f]+$/.test(itemId)) return res.status(400).json({ error: 'Not a BFD configuration id' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bfd.put', summary: `Change BFD on ${parsed.interfaces}` },
    async (collector) => { await collector.setBfdConfiguration(itemId, parsed); return { success: true }; });
});

router.delete('/:id/routing/bfd/:itemId', requireWrite, async (req, res) => {
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-Fa-f]+$/.test(itemId)) return res.status(400).json({ error: 'Not a BFD configuration id' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.bfd.delete', summary: 'Remove a BFD configuration' },
    async (collector) => { await collector.removeBfdConfiguration(itemId); return { success: true }; });
});

// ─── Routing Tables ───────────────────────────────────────────────────────────
router.get('/:id/routing/tables', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getRoutingTablesData());
  } finally { collector.disconnect(); }
});

router.post('/:id/routing/tables', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.tables.post', summary: 'Add routing tables' },
    async (collector) => { await collector.addRoutingTable(req.body); return { success: true }; });
});

router.delete('/:id/routing/tables/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.tables.delete', summary: 'Remove routing tables' },
    async (collector) => { await collector.removeRoutingTable(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

// ─── Routing Rules (#370) ─────────────────────────────────────────────────────
router.get('/:id/routing/rules', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const data = await collector.getRoutingRulesData();
    const byTable = routesByTable(data.routes);
    const rules = analyseRules(readRules(data.rules), data.tables, byTable);
    // Each table a rule looks up, with its routes, for showing next to the rule.
    const used = new Set(rules.map((r) => r.table).filter((t): t is string => !!t));
    const tables = [...used].map((t) => byTable.get(t) ?? { table: t, routes: [] });
    return res.json({ ros6: data.ros6, rules, tables, table_names: data.tables });
  } finally { collector.disconnect(); }
});

router.post('/:id/routing/rules', requireWrite, async (req, res) => {
  const parsed = parseRuleInput(req.body ?? {});
  if ('errors' in parsed) return res.status(400).json({ error: Object.values(parsed.errors)[0], errors: parsed.errors });
  const r = parsed.rule;
  const what = [r['src-address'] && `from ${r['src-address']}`, r['dst-address'] && `to ${r['dst-address']}`,
    r['routing-mark'] && `mark ${r['routing-mark']}`, r.interface && `in ${r.interface}`].filter(Boolean).join(' ') || 'all traffic';
  await withGuardedChange(req.params.id, req, res,
    { kind: 'routing.rules.post', summary: `Add routing rule: ${what} → ${r.action}${r.table ? ` ${r.table}` : ''}` },
    async (collector) => { await collector.addRoutingRule({ ...r } as Record<string, string>); return { success: true }; });
});

router.delete('/:id/routing/rules/:itemId', requireWrite, async (req, res) => {
  const itemId = decodeURIComponent(req.params.itemId);
  if (!/^\*[0-9A-F]{1,8}$/i.test(itemId)) return res.status(400).json({ error: 'Unknown rule' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.rules.delete', summary: 'Remove routing rule' },
    async (collector) => { await collector.removeRoutingRule(itemId); return { success: true }; });
});

// ─── Route Filters ────────────────────────────────────────────────────────────
router.get('/:id/routing/filters', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getRouteFiltersData());
  } finally { collector.disconnect(); }
});

/**
 * A filter rule from a request (#544): `fields` (built into a v7 rule, every
 * value checked) or the rule's own `rule` text, with its chain, comment and
 * whether it's disabled. An error, or the params to send.
 */
function filterRuleParams(body: unknown): { params: Record<string, string> } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const params: Record<string, string> = {};
  if (typeof b.chain === 'string') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(b.chain.trim())) return { error: 'Name the chain with letters, digits, dots, dashes and underscores.' };
    params.chain = b.chain.trim();
  }
  if (b.fields && typeof b.fields === 'object') {
    const f = b.fields as FilterFields;
    const problem = filterFieldsProblem(f);
    if (problem) return { error: problem };
    params.rule = buildFilterRule(f);
  } else if (typeof b.rule === 'string') {
    if (!b.rule.trim() || b.rule.length > 4000) return { error: 'Enter the rule.' };
    params.rule = b.rule.trim();
  }
  for (const k of ['action', 'prefix'] as const) if (typeof b[k] === 'string') params[k] = b[k] as string;
  if (typeof b.comment === 'string') params.comment = b.comment.slice(0, 255);
  if (typeof b.disabled === 'boolean') params.disabled = b.disabled ? 'yes' : 'no';
  return { params };
}

router.post('/:id/routing/filters/rule', requireWrite, async (req, res) => {
  const parsed = filterRuleParams(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  if (!parsed.params.chain) return res.status(400).json({ error: 'Name the chain.' });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'routing.filters.rule.post', summary: `Add routing filter rule to ${parsed.params.chain}${parsed.params.rule ? `: ${parsed.params.rule}` : ''}` },
    async (collector) => { await collector.addFilterRule(parsed.params); return { success: true, rule: parsed.params.rule ?? null }; });
});

router.put('/:id/routing/filters/rule/:itemId', requireWrite, async (req, res) => {
  const parsed = filterRuleParams(req.body);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  await withGuardedChange(req.params.id, req, res,
    { kind: 'routing.filters.rule.put', summary: `Edit routing filter rule${parsed.params.rule ? `: ${parsed.params.rule}` : ''}` },
    async (collector) => { await collector.updateFilterRule(decodeURIComponent(req.params.itemId), parsed.params); return { success: true, rule: parsed.params.rule ?? null }; });
});

// POST /api/devices/:id/routing/filters/rule/:itemId/move { before?: itemId } — RouterOS 7: order decides within a chain.
router.post('/:id/routing/filters/rule/:itemId/move', requireWrite, async (req, res) => {
  const itemId = decodeURIComponent(req.params.itemId);
  const before = typeof req.body?.before === 'string' && req.body.before ? req.body.before : undefined;
  if (!/^\*[0-9A-F]{1,8}$/i.test(itemId) || (before && !/^\*[0-9A-F]{1,8}$/i.test(before))) return res.status(400).json({ error: 'Unknown rule' });
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.filters.rule.move', summary: 'Move a routing filter rule' },
    async (collector) => { await collector.moveFilterRule(itemId, before); return { success: true }; });
});

router.delete('/:id/routing/filters/rule/:itemId', requireWrite, async (req, res) => {
  await withGuardedChange(req.params.id, req, res, { kind: 'routing.filters.rule.delete', summary: 'Remove routing filters rule' },
    async (collector) => { await collector.removeFilterRule(decodeURIComponent(req.params.itemId)); return { success: true }; });
});

// ─── Router IDs ───────────────────────────────────────────────────────────────
router.get('/:id/routing/router-id', async (req, res) => {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    return res.json(await collector.getRouterIds());
  } finally { collector.disconnect(); }
});

// POST /api/devices/:id/vlans (add bridge VLAN)
/**
 * MVRP forbidden ports for a bridge VLAN (#449): undefined when not given (an
 * edit keeps what the entry has), else a list of interface names.
 */
function mvrpForbiddenOf(v: unknown): { ports?: string[]; error?: string } {
  if (v === undefined) return {};
  if (!Array.isArray(v) || v.length > 512
    || !v.every((p) => typeof p === 'string' && /^[^\s,"'=;\\]{1,64}$/.test(p))) {
    return { error: 'mvrp_forbidden must be a list of interface names' };
  }
  return { ports: [...new Set(v as string[])] };
}
/**
 * A single RouterOS bridge VLAN row can cover a range or list ("10-20"), which the
 * cache expands into one row per VLAN. Editing or deleting one of those rows would
 * rewrite the whole entry, silently taking the other VLANs with it — so refuse, and
 * refuse *before* arming the guard, since a mid-apply failure would cost a reboot.
 */
function multiVlanRefusal(vlan: { vlan_id: number; bridge: string; vlan_ids: string | null }): string | null {
  if (!isMultiVlanSpec(vlan.vlan_ids ?? undefined)) return null;
  return `VLAN ${vlan.vlan_id} on ${vlan.bridge} is part of the multi-VLAN entry "${vlan.vlan_ids}". `
    + `Changing it here would affect every VLAN in that entry, so split the entry on the device first.`;
}

// Guarded: bridge VLAN table edits decide which ports (and the bridge/CPU port
// itself) may carry the management VLAN.
router.post('/:id/vlans', requireWrite, async (req, res) => {
  const { bridge, vlan_id, tagged_ports = [], untagged_ports = [] } = req.body;
  // A whole number: 10.5 used to pass and become VLAN 10 on the device (U14).
  if (!bridge || !Number.isInteger(vlan_id) || vlan_id < 1 || vlan_id > 4094) {
    return res.status(400).json({ error: 'bridge and vlan_id (a whole number, 1-4094) are required' });
  }
  const forbidden = mvrpForbiddenOf(req.body.mvrp_forbidden);
  if (forbidden.error) return res.status(400).json({ error: forbidden.error });
  const memberPort = await bondMemberHit(req.params.id, [...asArray(tagged_ports), ...asArray(untagged_ports)]);
  if (memberPort) return res.status(400).json({ error: memberPort });

  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'vlan.add',
      summary: `Add VLAN ${vlan_id} on ${bridge}`,
      change: { kind: 'vlan.add', bridge, vlanId: vlan_id, tagged: tagged_ports, untagged: untagged_ports },
    },
    async (c) => {
      await c.addBridgeVlan(bridge, vlan_id, tagged_ports, untagged_ports, { mvrpForbidden: forbidden.ports });
      return { message: `VLAN ${vlan_id} added` };
    },
    async (c) => { await c.collectVlans(); }
  );
});

// PUT /api/devices/:id/vlans/:vlanDbId (update tagged/untagged ports)
router.put('/:id/vlans/:vlanDbId', requireWrite, async (req, res) => {
  const vlan = await queryOne<{ id: number; vlan_id: number; bridge: string; vlan_ids: string | null }>(
    `SELECT id, vlan_id, bridge, vlan_ids FROM vlans WHERE id = $1 AND device_id = $2`,
    [req.params.vlanDbId, req.params.id]
  );
  if (!vlan) return res.status(404).json({ error: 'VLAN not found' });
  const multi = multiVlanRefusal(vlan);
  if (multi) return res.status(409).json({ error: multi, reason: multi });

  const { tagged_ports = [], untagged_ports = [] } = req.body;
  const forbidden = mvrpForbiddenOf(req.body.mvrp_forbidden);
  if (forbidden.error) return res.status(400).json({ error: forbidden.error });
  const memberPort = await bondMemberHit(req.params.id, [...asArray(tagged_ports), ...asArray(untagged_ports)]);
  if (memberPort) return res.status(400).json({ error: memberPort });

  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'vlan.update',
      summary: `Update VLAN ${vlan.vlan_id} membership on ${vlan.bridge}`,
      change: {
        kind: 'vlan.update', bridge: vlan.bridge, vlanId: vlan.vlan_id,
        tagged: tagged_ports, untagged: untagged_ports,
      },
    },
    async (c) => {
      await c.updateBridgeVlan(vlan.bridge, vlan.vlan_id, tagged_ports, untagged_ports, { mvrpForbidden: forbidden.ports });
      return { message: `VLAN ${vlan.vlan_id} updated` };
    },
    async (c) => { await c.collectVlans(); }
  );
});

// DELETE /api/devices/:id/vlans/:vlanDbId
router.delete('/:id/vlans/:vlanDbId', requireWrite, async (req, res) => {
  const vlan = await queryOne<{ vlan_id: number; bridge: string; vlan_ids: string | null }>(
    `SELECT vlan_id, bridge, vlan_ids FROM vlans WHERE id = $1 AND device_id = $2`,
    [req.params.vlanDbId, req.params.id]
  );
  if (!vlan) return res.status(404).json({ error: 'VLAN not found' });
  const multi = multiVlanRefusal(vlan);
  if (multi) return res.status(409).json({ error: multi, reason: multi });

  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'vlan.delete',
      summary: `Remove VLAN ${vlan.vlan_id} from ${vlan.bridge}`,
      change: { kind: 'vlan.delete', bridge: vlan.bridge, vlanId: vlan.vlan_id },
    },
    async (c) => {
      await c.removeBridgeVlan(vlan.bridge, vlan.vlan_id);
      return { message: 'VLAN removed' };
    },
    // Only drop the local row once the device is confirmed reachable — if the
    // change auto-reverts, the VLAN still exists on the device.
    async () => { await query(`DELETE FROM vlans WHERE id = $1`, [req.params.vlanDbId]); }
  );
});

// POST /api/devices/:id/vlans/copy (bulk copy VLANs from another switch)
//
// Guarded, and simulated as the batch of VLAN writes it performs: copying can
// overwrite the membership of the management VLAN, which the single-VLAN routes
// already checked (outside review P2-8).
router.post('/:id/vlans/copy', requireWrite, async (req, res) => {
  const { operations } = req.body as {
    operations: Array<{
      action: 'add' | 'update';
      vlan_id: number;
      bridge: string;
      tagged_ports: string[];
      untagged_ports: string[];
    }>;
  };

  if (!Array.isArray(operations) || operations.length === 0) {
    return res.status(400).json({ error: 'operations array is required and must not be empty' });
  }
  const memberPort = await bondMemberHit(req.params.id,
    operations.flatMap((op) => [...asArray(op?.tagged_ports), ...asArray(op?.untagged_ports)]));
  if (memberPort) return res.status(400).json({ error: memberPort });

  const changes: PlannedChange[] = operations.map((op) => ({
    kind: op.action === 'add' ? 'vlan.add' : 'vlan.update',
    bridge: op.bridge,
    vlanId: op.vlan_id,
    tagged: op.tagged_ports,
    untagged: op.untagged_ports,
  }));

  await withGuardedChange(req.params.id, req, res,
    { kind: 'vlan.copy', summary: `Copy ${operations.length} VLAN(s)`, change: { kind: 'batch', changes } },
    async (collector) => {
      const results: Array<{ vlan_id: number; action: string; success: boolean; error?: string }> = [];
      let partial: string | null = null;
      for (const op of operations) {
        try {
          if (op.action === 'add') {
            await collector.addBridgeVlan(op.bridge, op.vlan_id, op.tagged_ports, op.untagged_ports);
          } else {
            await collector.updateBridgeVlan(op.bridge, op.vlan_id, op.tagged_ports, op.untagged_ports);
          }
          results.push({ vlan_id: op.vlan_id, action: op.action, success: true });
        } catch (err) {
          // An update that removed the old row and could not add the new one
          // is a half-applied VLAN. Reporting it per-operation is not enough:
          // Change Guard must see it, or it disarms the revert.
          if (isPartialApply(err)) partial = (err as Error).message;
          results.push({ vlan_id: op.vlan_id, action: op.action, success: false, error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (partial) {
        const failed = results.filter((r) => !r.success).map((r) => `VLAN ${r.vlan_id}: ${r.error}`).join('; ');
        throw new PartialApplyError(`Copying VLANs left the switch half-changed (${failed}).`);
      }
      return { results };
    },
    async (c) => { await c.collectVlans(); });
});

// ─── Bond (LAG / LACP) routes ────────────────────────────────────────────────

// POST /api/devices/:id/bonds
router.post('/:id/bonds', requireWrite, async (req, res) => {
  const { name, mode, slaves, lacp_rate, transmit_hash_policy, mtu, min_links } = req.body;
  if (!name || !mode || !Array.isArray(slaves) || slaves.length < 2) {
    return res.status(400).json({ error: 'name, mode, and at least 2 slaves are required' });
  }
  // Guarded: creating a bond pulls its member ports out of their bridge first, so a
  // failure part-way through can strand the uplink.
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'bond.create',
      summary: `Create bond '${name}' over ${slaves.join(', ')}`,
      // Not simulated, but a member port the manager arrives on makes
      // auto-revert mandatory rather than best-effort.
      change: { kind: 'batch', changes: (slaves as string[]).map((sl) => ({ kind: 'path-object.change', name: sl, what: `Moving it into bond '${name}'` })) },
    },
    async (c) => {
      await c.createBond(name, slaves, mode, {
        lacpRate: lacp_rate, hashPolicy: transmit_hash_policy, mtu, minLinks: min_links,
      });
      return { message: 'Bond created' };
    },
    async (c) => { await c.collectInterfaces(); }
  );
});

// PUT /api/devices/:id/bonds/:bondName
// Guarded like create and delete: changing an uplink bond's members or mode can
// take the device off the network (outside review P2-8).
router.put('/:id/bonds/:bondName', requireWrite, async (req, res) => {
  const { mode, slaves, lacp_rate, transmit_hash_policy, mtu, min_links } = req.body;
  if (!mode || !Array.isArray(slaves) || slaves.length < 1) {
    return res.status(400).json({ error: 'mode and slaves are required' });
  }
  const bond = req.params.bondName;
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'bond.update',
      summary: `Change bond '${bond}'`,
      change: { kind: 'path-object.change', name: bond, what: 'Changing its members or settings' },
    },
    async (c) => {
      await c.updateBond(bond, slaves, mode, {
        lacpRate: lacp_rate, hashPolicy: transmit_hash_policy, mtu, minLinks: min_links,
      });
      return { message: 'Bond updated' };
    },
    async (c) => { await c.collectInterfaces(); });
});

// DELETE /api/devices/:id/bonds/:bondName
// Guarded: removing a bond releases its member ports, which can take the device
// off the network even when the bond looks unused.
router.delete('/:id/bonds/:bondName', requireWrite, async (req, res) => {
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'bond.delete',
      summary: `Delete bond '${req.params.bondName}'`,
      change: { kind: 'bond.delete', name: req.params.bondName },
    },
    async (c) => {
      await c.deleteBond(req.params.bondName);
      return { message: 'Bond deleted' };
    },
    async (c) => {
      await query(`DELETE FROM interfaces WHERE device_id = $1 AND name = $2`, [req.params.id, req.params.bondName]);
      await c.collectInterfaces();
    }
  );
});

// PUT /api/devices/:id/bridge/:bridgeName/vlan-filtering
router.put('/:id/bridge/:bridgeName/vlan-filtering', requireWrite, async (req, res) => {
  const { enabled } = req.body as { enabled: boolean };
  // Guarded: turning on vlan-filtering with untagged management on the bridge is
  // the single most common way to lock yourself out of a MikroTik.
  await withGuardedChange(
    req.params.id,
    req,
    res,
    {
      kind: 'bridge.vlan-filtering',
      summary: `${enabled ? 'Enable' : 'Disable'} VLAN filtering on bridge '${req.params.bridgeName}'`,
      change: {
        kind: 'bridge.vlan-filtering',
        bridge: req.params.bridgeName,
        enabled: Boolean(enabled),
      },
    },
    async (c) => {
      await c.setBridgeVlanFiltering(req.params.bridgeName, Boolean(enabled));
      return { success: true, vlan_filtering: enabled };
    },
    async (c) => { await c.collectInterfaces(); }
  );
});

// ─── Settings this device overrides (#261) ──────────────────────────────────
// GET shows each setting's effective value and where it comes from (device,
// site, global); PUT sets or (with null) clears the device's own overrides.

router.get('/:id/poll-settings', async (req, res) => {
  const s = await deviceSettings(Number(req.params.id));
  if (!s) return res.status(404).json({ error: 'Device not found' });
  return res.json({ overrides: s.device, site: { id: s.siteId, name: s.siteName, overrides: s.site }, effective: s.effective, inherited: s.inherited });
});

router.put('/:id/poll-settings', requireSiteAdmin, async (req, res) => {
  const current = await deviceSettings(Number(req.params.id));
  if (!current) return res.status(404).json({ error: 'Device not found' });
  const v = validateOverrides(current.device, req.body);
  if (!v.ok) return res.status(400).json({ error: v.error });
  await query(`UPDATE devices SET poll_overrides = $2, updated_at = NOW() WHERE id = $1`,
    [Number(req.params.id), Object.keys(v.value).length ? JSON.stringify(v.value) : null]);
  const s = await deviceSettings(Number(req.params.id));
  return res.json({ overrides: s!.device, site: { id: s!.siteId, name: s!.siteName, overrides: s!.site }, effective: s!.effective, inherited: s!.inherited });
});

// ─── Bridge membership for any port (#258) ──────────────────────────────────

/** Reads the device's bridge state for a pre-flight check; null when it answered with an error. */
async function bridgeStateFor(id: string, res: Response, opts: { forDelete?: boolean } = {}) {
  const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
  if (!deviceRow) { res.status(404).json({ error: 'Device not found' }); return null; }
  const c = new DeviceCollector(deviceRow);
  try {
    await c.connect();
    return await c.readBridgeState(opts);
  } catch (err) {
    res.status(502).json({ error: `Couldn't read the device's bridges: ${(err as Error).message}` });
    return null;
  } finally {
    c.disconnect();
  }
}

/** An interface name as RouterOS allows it, without commas (list separators) or control characters. */
const IFACE_NAME = { test: (v: string): boolean => v.length >= 1 && v.length <= 64 && ![...v].some((ch) => ch === ',' || ch.charCodeAt(0) < 32) };

// POST /api/devices/:id/bridge-ports/move — put ports into a bridge (creating
// it if asked), or take them out of any bridge. Guarded: moving the port the
// manager arrives on out of its bridge cuts it off, and Change Guard predicts it.
router.post('/:id/bridge-ports/move', requireWrite, async (req, res) => {
  const { ports, bridge, create_bridge, confirm_addresses } = req.body ?? {};
  if (!Array.isArray(ports) || ports.length === 0 || ports.length > 128
    || !ports.every((p) => typeof p === 'string' && IFACE_NAME.test(p))) {
    return res.status(400).json({ error: 'ports must be a list of interface names.' });
  }
  if (bridge !== null && (typeof bridge !== 'string' || !IFACE_NAME.test(bridge))) {
    return res.status(400).json({ error: 'bridge must be a bridge name, or null for no bridge.' });
  }
  const create = create_bridge === true;

  const t0 = Date.now();
  const state = await bridgeStateFor(req.params.id, res);
  if (!state) return;
  console.log(`[bridge-move] device ${logSafe(req.params.id)}: read bridge state in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const planned = planBridgePortMove({
    ports, target: bridge, createTarget: create,
    bridgePorts: state.bridgePorts, interfaces: state.interfaces, bridgeVlans: state.bridgeVlans,
  });
  if (!planned.ok) return res.status(400).json({ error: planned.error });
  const moving = planned.plan.ops.map((o) => o.port);

  if (bridge && confirm_addresses !== true) {
    const found = addressesOnPorts(moving, state.addresses, state.dhcpClients);
    if (found.length) {
      return res.status(409).json({
        code: 'ports_have_addresses',
        error: `${found.join('; ')}. An address on a port stops working once the port is in a bridge.`,
        details: found,
      });
    }
  }

  const list = moving.join(', ');
  const summary = !bridge ? `Take ${list} out of their bridge`
    : create ? `Create bridge '${bridge}' and move ${list} into it`
      : `Move ${list} to bridge '${bridge}'`;
  await withGuardedChange(
    req.params.id, req, res,
    {
      kind: 'bridge-port.move', summary, change: { kind: 'bridge-port.move', ports: moving, bridge: bridge ?? null },
      // The user confirmed past "an address on this port stops working": the
      // dialog promises auto-revert, so it is not optional.
      requireProtection: !!bridge && confirm_addresses === true,
    },
    async (c) => {
      const r = await c.moveBridgePorts(ports, bridge ?? null, { create, state });
      return { message: summary, ...r };
    },
    async (c) => { await c.collectInterfaces(); await c.collectVlans().catch(() => {}); },
  );
});

// DELETE /api/devices/:id/bridges/:bridgeName — only an empty, unused bridge.
// GET /api/devices/:id/bridges — every bridge, its ports (hardware or CPU),
// VLAN entries and addresses, for the Bridges tab (#284). Read live.
router.get('/:id/bridges', async (req, res) => {
  await withCollector(req.params.id, res, async (c) => bridgesView(await c.getBridgesDetail()));
});

// POST /api/devices/:id/bridges { name, protocol_mode?, priority?, vlan_filtering?, comment? }
// A new, empty bridge changes nothing that's forwarding; it still runs under
// Change Guard like every write.
router.post('/:id/bridges', requireWrite, async (req, res) => {
  const parsed = parseBridgeCreate(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'bridge.add', summary: `Create bridge '${f.name}'` },
    async (c) => { await c.addBridge(f); return { message: `Bridge ${f.name} created` }; },
    async (c) => { await c.collectInterfaces(); });
});

// PUT /api/devices/:id/bridges/:bridgeName { name?, protocol_mode?, priority?, comment?, disabled?, mtu?, ether_type?, mvrp?, arp? }
// Renaming, changing spanning tree or the MTU on the bridge management runs
// through can't be simulated, so it requires auto-revert; disabling it is predicted
// as a lockout. VLAN filtering has its own route with its own analysis.
router.put('/:id/bridges/:bridgeName', requireWrite, async (req, res) => {
  const name = req.params.bridgeName;
  if (!IFACE_NAME.test(name)) return res.status(400).json({ error: 'Invalid bridge name.' });
  const parsed = parseBridgeUpdate(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  // An MTU the ports can't carry is refused by RouterOS with no reason given,
  // so it's checked here first against each port's L2 MTU.
  if (f.mtu && f.mtu !== 'auto') {
    const deviceRow = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
    if (!deviceRow) return res.status(404).json({ error: 'Device not found' });
    const reader = new DeviceCollector(deviceRow);
    let bridge: ReturnType<typeof bridgesView>[number] | undefined;
    try {
      await reader.connect();
      bridge = bridgesView(await reader.getBridgesDetail()).find((b) => b.name === name);
    } catch (err) {
      return res.status(502).json({ error: `Couldn't read the device's bridges: ${(err as Error).message}` });
    } finally {
      reader.disconnect();
    }
    if (!bridge) return res.status(404).json({ error: `There is no bridge called ${name} on this device.` });
    const problem = bridgeMtuProblem(f.mtu, bridge.ports);
    if (problem) return res.status(400).json({ error: problem });
  }
  const changes: PlannedChange[] = [];
  if (f.name && f.name !== name) changes.push({ kind: 'path-object.change', name, what: `Renaming the bridge to ${f.name}` });
  if (f.mtu) changes.push({ kind: 'path-object.change', name, what: 'Changing the MTU' });
  if (f['protocol-mode'] || f.priority) changes.push({ kind: 'path-object.change', name, what: 'Changing spanning tree' });
  if (f['ether-type']) changes.push({ kind: 'path-object.change', name, what: 'Changing which tag the bridge reads as a VLAN' });
  if (f.mvrp) changes.push({ kind: 'path-object.change', name, what: `Turning MVRP ${f.mvrp === 'yes' ? 'on' : 'off'}` });
  // reply-only answers only addresses with static ARP entries, and disabled
  // answers none: on the bridge the manager comes in by, either can cut it off (#485).
  if (f.arp) changes.push({ kind: 'path-object.change', name, what: `Changing ARP to ${f.arp}` });
  if (f.disabled) changes.push({ kind: 'interface.disable', name, disabled: f.disabled === 'yes' });
  const what = [f.name && f.name !== name ? `rename to '${f.name}'` : '', f['protocol-mode'] ? `protocol ${f['protocol-mode']}` : '',
    f.priority ? `priority ${f.priority}` : '', f.mtu ? `MTU ${f.mtu}` : '',
    f['ether-type'] ? `EtherType ${f['ether-type']}` : '', f.mvrp ? `MVRP ${f.mvrp === 'yes' ? 'on' : 'off'}` : '', f.arp ? `ARP ${f.arp}` : '', f.disabled ? (f.disabled === 'yes' ? 'disable' : 'enable') : '',
    f.comment !== undefined ? 'comment' : ''].filter(Boolean).join(', ');
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'bridge.set', summary: `Bridge '${name}': ${what}`,
      ...(changes.length ? { change: changes.length === 1 ? changes[0] : { kind: 'batch', changes } } : {}),
    },
    async (c) => { await c.updateBridge(name, f); return { message: `Bridge ${f.name ?? name} updated` }; },
    // Spanning tree too: a new priority or mode shows at once, not at the next slow poll.
    async (c) => { await c.collectInterfaces(); await c.collectVlans().catch(() => {}); await c.collectStp().catch(() => {}); });
});

// PUT /api/devices/:id/bridge-ports/:iface { tag_stacking?, mvrp_applicant_state?, mvrp_registrar_state?,
//   stp_priority?, path_cost?, edge?, point_to_point?, bpdu_guard?, restricted_role?, restricted_tcn?, trusted?, horizon? }
// Q-in-Q, MVRP and spanning tree on one port (#449). Tag stacking changes which
// VLAN the port's frames land in, and spanning tree can block or shut a port
// (BPDU guard on an uplink shuts it), so on the port management comes in by
// either runs with auto-revert.
router.put('/:id/bridge-ports/:iface', requireWrite, async (req, res) => {
  const iface = req.params.iface;
  if (!IFACE_NAME.test(iface)) return res.status(400).json({ error: 'Invalid interface name.' });
  const parsed = parseBridgePortUpdate(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  const f = parsed.fields;
  const changes: PlannedChange[] = [];
  if (f['tag-stacking']) changes.push({ kind: 'path-object.change', name: iface, what: `Turning tag stacking ${f['tag-stacking'] === 'yes' ? 'on' : 'off'}` });
  if (f['mvrp-applicant-state'] || f['mvrp-registrar-state']) changes.push({ kind: 'path-object.change', name: iface, what: 'Changing how the port takes part in MVRP' });
  const stp = [f.priority ? `priority ${f.priority}` : '', f['path-cost'] !== undefined ? `path cost ${f['path-cost'] || 'back to default'}` : '',
    f.edge ? `edge ${f.edge}` : '', f['point-to-point'] ? `point-to-point ${f['point-to-point']}` : '',
    f['bpdu-guard'] ? `BPDU guard ${f['bpdu-guard'] === 'yes' ? 'on' : 'off'}` : '',
    f['restricted-role'] ? `restricted role ${f['restricted-role'] === 'yes' ? 'on' : 'off'}` : '',
    f['restricted-tcn'] ? `restricted TCN ${f['restricted-tcn'] === 'yes' ? 'on' : 'off'}` : ''].filter(Boolean);
  if (stp.length) changes.push({ kind: 'path-object.change', name: iface, what: `Changing spanning tree on the port: ${stp.join(', ')}` });
  // A horizon stops the port forwarding to others with the same one, and an
  // untrusted port drops DHCP server replies with snooping on (#506).
  if (f.horizon) changes.push({ kind: 'path-object.change', name: iface, what: `Setting the port's horizon to ${f.horizon}` });
  if (f.trusted) changes.push({ kind: 'path-object.change', name: iface, what: `Marking the port ${f.trusted === 'yes' ? 'trusted' : 'untrusted'} for DHCP snooping` });
  const what = [f['tag-stacking'] ? `tag stacking ${f['tag-stacking'] === 'yes' ? 'on' : 'off'}` : '',
    f['mvrp-applicant-state'] ? `MVRP applicant ${f['mvrp-applicant-state']}` : '',
    f['mvrp-registrar-state'] ? `MVRP registrar ${f['mvrp-registrar-state']}` : '', ...stp,
    f.trusted ? (f.trusted === 'yes' ? 'trusted' : 'untrusted') : '', f.horizon ? `horizon ${f.horizon}` : ''].filter(Boolean).join(', ');
  await withGuardedChange(req.params.id, req, res,
    {
      kind: 'bridge-port.set', summary: `Bridge port ${iface}: ${what}`,
      change: changes.length === 1 ? changes[0] : { kind: 'batch', changes },
    },
    async (c) => { await c.updateBridgePort(iface, f); return { message: `Bridge port ${iface} updated` }; },
    async (c) => { await c.collectInterfaces(); await c.collectVlans().catch(() => {}); await c.collectStp().catch(() => {}); });
});

// ─── 802.1X (#360) ───────────────────────────────────────────────────────────

/** A RouterOS row without its secret: whether there is one, never the value. */
function withoutSecret(row: Record<string, string>, key: 'password' | 'secret'): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(row)) if (k !== key) out[k] = v;
  out[`has_${key}`] = !!row[key];
  return out;
}

// GET /api/devices/:id/dot1x — authenticators, port states, who's authenticated,
// supplicants and RADIUS servers. Passwords and shared secrets are never returned.
router.get('/:id/dot1x', async (req, res) => {
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const c = new DeviceCollector(device);
  try {
    await c.connect();
    const d = await c.getDot1x();
    res.json({
      supported: d.supported, servers: d.servers, state: d.state, active: d.active, ports: d.ports,
      clients: d.clients.map((r) => withoutSecret(r, 'password')),
      radius: d.radius.map((r) => withoutSecret(r, 'secret')),
    });
  } catch (e) {
    res.status(502).json({ error: `Couldn't read 802.1X on ${device.name.trim()}: ${(e as Error).message}` });
  } finally {
    c.disconnect();
  }
});

const DOT1X_MENUS = {
  servers: { menu: '/interface/dot1x/server', kind: 'dot1x.server', parse: parseDot1xServer, noun: '802.1X on' },
  clients: { menu: '/interface/dot1x/client', kind: 'dot1x.client', parse: parseDot1xClient, noun: '802.1X supplicant on' },
  radius: { menu: '/radius', kind: 'radius.set', parse: parseRadius, noun: 'RADIUS server' },
} as const;
type Dot1xMenu = keyof typeof DOT1X_MENUS;
const isDot1xMenu = (m: string): m is Dot1xMenu => m === 'servers' || m === 'clients' || m === 'radius';

/**
 * What a change to an authenticator or supplicant can do to the way in: a port
 * with 802.1X on drops everything until a client authenticates, and a
 * supplicant that's refused upstream loses its uplink. Flagged on the port, so
 * Change Guard asks for auto-revert when it's the management path.
 */
function dot1xChange(menu: Dot1xMenu, iface: string | undefined, what: string): PlannedChange | undefined {
  if (menu === 'radius' || !iface) return undefined;
  return { kind: 'path-object.change', name: iface, what };
}

// POST /api/devices/:id/dot1x/servers/bulk — authenticators on many ports at
// once (#670), as one guarded change. Each port is flagged, so Change Guard
// asks first when the port management comes in by is among them. RouterOS
// adds them one by one; if one is refused, the ones before it stay and the
// message says how far it got.
router.post('/:id/dot1x/servers/bulk', requireWrite, async (req, res) => {
  const p = parseDot1xServerBulk((req.body ?? {}) as Record<string, unknown>);
  if ('error' in p) return res.status(400).json({ error: p.error, field: p.field });
  const ports = p.servers.map((f) => f.interface);
  const changes: PlannedChange[] = ports.map((name) => ({ kind: 'path-object.change', name, what: 'Turning on 802.1X, which blocks the port until a client authenticates' }));
  const label = ports.length === 1 ? `802.1X on ${ports[0]}` : `802.1X on ${ports.length} ports`;
  await withGuardedChange(req.params.id, req, res,
    { kind: 'dot1x.server', summary: `Add ${label}: ${ports.slice(0, 12).join(', ')}${ports.length > 12 ? ` and ${ports.length - 12} more` : ''}`, change: changes.length === 1 ? changes[0] : { kind: 'batch', changes } },
    async (c) => {
      let added = 0;
      for (const f of p.servers) {
        try {
          await c.addMenuItem('/interface/dot1x/server', f);
        } catch (e) {
          throw new Error(`${added ? `Added ${added} of ${ports.length} ports, then ` : ''}${f.interface} was refused: ${(e as Error).message}`, { cause: e });
        }
        added++;
      }
      return { message: `Added ${label}` };
    });
});

// POST /api/devices/:id/dot1x/:menu — add an authenticator, supplicant or RADIUS server.
router.post('/:id/dot1x/:menu', requireWrite, async (req, res) => {
  const menu = String(req.params.menu);
  if (!isDot1xMenu(menu)) return res.status(404).json({ error: 'Not found' });
  const m = DOT1X_MENUS[menu];
  const p = m.parse(req.body ?? {}, true);
  if ('error' in p) return res.status(400).json({ error: p.error, field: p.field });
  const label = menu === 'radius' ? `${m.noun} ${p.fields.address}` : `${m.noun} ${p.fields.interface}`;
  await withGuardedChange(req.params.id, req, res,
    { kind: m.kind, summary: `Add ${label}`, change: dot1xChange(menu, p.fields.interface, 'Turning on 802.1X, which blocks the port until a client authenticates') },
    async (c) => { await c.addMenuItem(m.menu, p.fields); return { message: `Added ${label}` }; });
});

// PUT /api/devices/:id/dot1x/:menu/:rid — change one. The port it's on is sent
// with it (body.interface), so the change can be flagged on the right port.
router.put('/:id/dot1x/:menu/:rid', requireWrite, async (req, res) => {
  const menu = String(req.params.menu);
  const rid = String(req.params.rid);
  if (!isDot1xMenu(menu)) return res.status(404).json({ error: 'Not found' });
  if (!isItemId(rid)) return res.status(400).json({ error: 'That isn’t an item id' });
  const m = DOT1X_MENUS[menu];
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (menu !== 'radius' && typeof body.interface !== 'string') return res.status(400).json({ error: 'Send the port it’s on as interface.', field: 'interface' });
  const p = m.parse(body, false);
  if ('error' in p) return res.status(400).json({ error: p.error, field: p.field });
  const label = menu === 'radius' ? m.noun : `${m.noun} ${String(body.interface)}`;
  await withGuardedChange(req.params.id, req, res,
    { kind: m.kind, summary: `Change ${label}`, change: dot1xChange(menu, body.interface as string | undefined, 'Changing 802.1X on the port') },
    async (c) => { await c.setMenuItem(m.menu, rid, p.fields); return { message: `Changed ${label}` }; });
});

// DELETE /api/devices/:id/dot1x/:menu/:rid?interface=ether5
router.delete('/:id/dot1x/:menu/:rid', requireWrite, async (req, res) => {
  const menu = String(req.params.menu);
  const rid = String(req.params.rid);
  if (!isDot1xMenu(menu)) return res.status(404).json({ error: 'Not found' });
  if (!isItemId(rid)) return res.status(400).json({ error: 'That isn’t an item id' });
  const m = DOT1X_MENUS[menu];
  const iface = typeof req.query.interface === 'string' && IFACE_NAME.test(req.query.interface) ? req.query.interface : undefined;
  await withGuardedChange(req.params.id, req, res,
    { kind: m.kind, summary: `Remove ${m.noun}${iface ? ` ${iface}` : ''}`, change: dot1xChange(menu, iface, 'Removing 802.1X from the port') },
    async (c) => { await c.removeMenuItem(m.menu, rid); return { message: 'Removed' }; });
});

router.delete('/:id/bridges/:bridgeName', requireWrite, async (req, res) => {
  const name = req.params.bridgeName;
  if (!IFACE_NAME.test(name)) return res.status(400).json({ error: 'Invalid bridge name.' });
  const state = await bridgeStateFor(req.params.id, res, { forDelete: true });
  if (!state) return;
  if (!state.interfaces.some((i) => i['name'] === name && i['type'] === 'bridge')) {
    return res.status(404).json({ error: `There is no bridge called ${name} on this device.` });
  }
  const refusal = bridgeDeleteRefusal(name, state);
  if (refusal) return res.status(409).json({ error: refusal });
  await withGuardedChange(
    req.params.id, req, res,
    { kind: 'bridge.delete', summary: `Delete bridge '${name}'`, change: { kind: 'bridge.delete', bridge: name } },
    async (c) => { await c.deleteBridge(name, { state }); return { message: `Bridge ${name} deleted` }; },
    async (c) => { await c.collectInterfaces(); await c.collectVlans().catch(() => {}); },
  );
});

// GET /api/devices/:id/hardware (live health: temps, voltages, fans, PSU)
router.get('/:id/hardware', async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT id, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const collector = new DeviceCollector(deviceRow);
  try {
    await collector.connect();
    const health = await collector.getHardware();
    return res.json(health);
  } finally {
    collector.disconnect();
  }
});

// GET /api/devices/:id/wireless — cached wireless interfaces from postgres (for Radios tab)
router.get('/:id/wireless', async (req, res) => {
  const rows = await query(
    `SELECT * FROM wireless_interfaces WHERE device_id = $1 ORDER BY name ASC`,
    [req.params.id]
  );
  return res.json(rows);
});

// ─── LTE / cellular (discussion #85) ─────────────────────────────────────────

// GET /api/devices/:id/lte — current state of every LTE interface
router.get('/:id/lte', async (req, res) => {
  try {
    const interfaces = await query<Record<string, unknown>>(
      `SELECT interface_name, status, data_class, modem_model, modem_revision, operator,
              cell_id, enb_id, sector_id, phy_cell_id, session_uptime_s,
              primary_band, ca_bands, rssi, rsrp, rsrq, sinr, cqi, rank_indicator, mcs,
              dl_modulation, quality, allowed_bands, network_mode, apn_profiles,
              allow_roaming, updated_at
         FROM lte_interfaces WHERE device_id = $1 ORDER BY interface_name`,
      [req.params.id],
    );

    // Bands seen serving this device. This is what a band lock gets checked
    // against, since a scan interrupts service and finds nothing at a site with
    // a single base station.
    const observed = await query<{ interface_name: string; band: number; observations: number; last_seen: string }>(
      `SELECT interface_name, band, observations, last_seen
         FROM lte_observed_bands WHERE device_id = $1 ORDER BY band`,
      [req.params.id],
    );

    res.json({
      interfaces: interfaces.map(i => {
        const carriers = {
          primaryBand: (i.primary_band as LteBandInfo | null) ?? null,
          caBands: (i.ca_bands as LteBandInfo[] | null) ?? [],
        };
        return {
          ...i,
          // Reconstruct the interpreted view so the client never re-derives it.
          allowed_bands: parseBandList(i.allowed_bands as string | null),
          total_bandwidth_mhz: totalBandwidthMhz(carriers),
          // Uplink rides the primary carrier alone, so an anchor narrower than
          // what is being aggregated caps upload however wide the downlink is.
          uplink_anchor: uplinkAnchor(carriers),
          observed_bands: observed
            .filter(o => o.interface_name === i.interface_name)
            .map(o => ({ band: o.band, observations: o.observations, last_seen: o.last_seen })),
        };
      }),
    });
  } catch (error) {
    console.error('Error fetching LTE state:', error);
    res.status(500).json({ error: 'Failed to fetch LTE state' });
  }
});

// ─── Cellular data-cap SMS (discussion #85) ──────────────────────────────────

// GET /api/devices/:id/lte/data-cap — rules and recent sends
router.get('/:id/lte/data-cap', async (req, res) => {
  try {
    const rules = await query(
      `SELECT id, interface_name, enabled, phone_number, message, threshold_bytes,
              margin_pct, reset_hour, reset_minute, timezone, cooldown_minutes,
              period_key, period_bytes, last_sent_at, updated_at, delete_replies, reply_sender
         FROM lte_data_cap_rules WHERE device_id = $1 ORDER BY interface_name`,
      [req.params.id]
    );
    const sends = await query(
      `SELECT interface_name, at, trigger, phone_number, period_bytes, ok, error
         FROM lte_data_cap_sends WHERE device_id = $1 ORDER BY at DESC LIMIT 20`,
      [req.params.id]
    );
    res.json({ rules, sends });
  } catch (error) {
    console.error('Error fetching data-cap rules:', error);
    res.status(500).json({ error: 'Failed to fetch data-cap rules' });
  }
});

// PUT /api/devices/:id/lte/data-cap/:iface — create or update a rule
router.put('/:id/lte/data-cap/:iface', requireWrite, async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const phone = String(b.phone_number ?? '').trim();
  if (!phone) return res.status(400).json({ error: 'phone_number is required' });

  const threshold = Number(b.threshold_bytes);
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return res.status(400).json({ error: 'threshold_bytes must be a positive number' });
  }
  // An unknown zone would silently park the counter in the wrong day, so reject
  // it here rather than discovering it at midnight.
  const tz = String(b.timezone ?? 'UTC');
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); }
  catch { return res.status(400).json({ error: `Unknown timezone "${tz}"` }); }

  const replySender = String(b.reply_sender ?? '').trim();
  if (replySender.length > 32) return res.status(400).json({ error: 'The reply sender is at most 32 characters.' });

  const clamp = (v: unknown, lo: number, hi: number, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : dflt;
  };

  try {
    await query(
      `INSERT INTO lte_data_cap_rules
         (device_id, interface_name, enabled, phone_number, message, threshold_bytes,
          margin_pct, reset_hour, reset_minute, timezone, cooldown_minutes, delete_replies, reply_sender)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (device_id, interface_name) DO UPDATE SET
         enabled = EXCLUDED.enabled, phone_number = EXCLUDED.phone_number,
         message = EXCLUDED.message, threshold_bytes = EXCLUDED.threshold_bytes,
         margin_pct = EXCLUDED.margin_pct, reset_hour = EXCLUDED.reset_hour,
         reset_minute = EXCLUDED.reset_minute, timezone = EXCLUDED.timezone,
         cooldown_minutes = EXCLUDED.cooldown_minutes, delete_replies = EXCLUDED.delete_replies,
         reply_sender = EXCLUDED.reply_sender, updated_at = NOW()`,
      [req.params.id, req.params.iface, b.enabled === true, phone,
       String(b.message ?? ''), Math.floor(threshold),
       clamp(b.margin_pct, 0, 50, 5), clamp(b.reset_hour, 0, 23, 0),
       clamp(b.reset_minute, 0, 59, 0), tz, clamp(b.cooldown_minutes, 1, 1440, 60),
       b.delete_replies === true, replySender || null]
    );
    res.json({ message: 'Data-cap rule saved' });
  } catch (error) {
    console.error('Error saving data-cap rule:', error);
    res.status(500).json({ error: 'Failed to save rule' });
  }
});

/**
 * POST /api/devices/:id/lte/data-cap/:iface/send — send the SMS now.
 *
 * Deliberately independent of the rule being enabled, or of any threshold. This
 * is the half of the feature that is trustworthy: the automatic trigger depends
 * on a usage figure we reconstruct and therefore undercount, whereas pressing
 * the button does exactly one thing for a reason the operator already knows.
 */
router.post('/:id/lte/data-cap/:iface/send', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const rule = await queryOne<{ phone_number: string; message: string; period_bytes: string }>(
    `SELECT phone_number, message, period_bytes FROM lte_data_cap_rules
      WHERE device_id = $1 AND interface_name = $2`,
    [req.params.id, req.params.iface]
  );
  const phone = String((req.body as { phone_number?: string })?.phone_number || rule?.phone_number || '').trim();
  if (!phone) return res.status(400).json({ error: 'No phone number configured for this interface' });

  // Construction is inside the try on purpose: DeviceCollector decrypts the
  // stored credential in its constructor, so a corrupted or missing one throws
  // before a single line of the body runs. Left outside, that surfaced as a raw
  // 500 with an internal message and no record of the attempt.
  let collector: DeviceCollector | null = null;
  try {
    collector = new DeviceCollector(deviceRow);
    await collector.connect();
    await collector.sendSms(req.params.iface, phone, rule?.message ?? '');
    await query(
      `INSERT INTO lte_data_cap_sends (device_id, interface_name, trigger, phone_number, period_bytes, ok)
       VALUES ($1,$2,'manual',$3,$4,TRUE)`,
      [deviceRow.id, req.params.iface, phone, rule ? Number(rule.period_bytes) : null]
    ).catch(() => {});
    // The counter restarts with the carrier's, for the same reason the automatic
    // path resets it: the message is what zeroes their allowance.
    await query(
      `UPDATE lte_data_cap_rules SET last_sent_at = NOW(), period_bytes = 0
        WHERE device_id = $1 AND interface_name = $2`,
      [deviceRow.id, req.params.iface]
    ).catch(() => {});
    res.json({ message: `SMS sent to ${phone}.` });
  } catch (error) {
    const raw = (error as Error).message;
    // Credential problems are ours, not the modem's, and saying "could not send
    // SMS: invalid encrypted text format" would send someone hunting the wrong
    // fault entirely.
    const msg = /encrypt|decrypt/i.test(raw)
      ? 'stored credentials for this device could not be read'
      : raw;
    await query(
      `INSERT INTO lte_data_cap_sends (device_id, interface_name, trigger, phone_number, ok, error)
       VALUES ($1,$2,'manual',$3,FALSE,$4)`,
      [deviceRow.id, req.params.iface, phone, msg]
    ).catch(() => {});
    console.error('Error sending data-cap SMS:', raw);
    res.status(502).json({ error: `Could not send SMS: ${msg}` });
  } finally {
    collector?.disconnect();
  }
});

// ─── SMS inbox (discussion #85) ──────────────────────────────────────────────
// Read live from the modem and never stored. Messages can hold anything sent
// to the SIM (codes included), so reading them needs write access, like
// deleting them.

// GET /api/devices/:id/lte/sms
router.get('/:id/lte/sms', requireWrite, async (req, res) => {
  await withCollector(req.params.id, res, async (c) => {
    const { settings, messages } = await c.readSms();
    return {
      receive_enabled: settings ? settings['receive-enabled'] === 'true' || settings['receive-enabled'] === 'yes' : null,
      port: settings?.port || null,
      messages,
    };
  });
});

// POST /api/devices/:id/lte/sms/delete  { ids?: string[], phone?: string, all?: true }
router.post('/:id/lte/sms/delete', requireWrite, async (req, res) => {
  const b = (req.body ?? {}) as { ids?: unknown; phone?: unknown; all?: unknown };
  const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
  if (ids.some((x) => !SMS_ID.test(x))) return res.status(400).json({ error: 'ids must be RouterOS item ids' });
  const phone = typeof b.phone === 'string' ? b.phone.trim() : '';
  if (!ids.length && !phone && b.all !== true) return res.status(400).json({ error: 'Choose messages, a sender, or all' });
  await withCollector(req.params.id, res, async (c) => {
    let targets = ids;
    if (!targets.length) {
      const { messages } = await c.readSms();
      targets = (phone ? messagesFrom(messages, phone) : messages).map((m) => m.id);
    }
    const removed = await c.removeSms(targets);
    return { removed, message: removed === 1 ? '1 message deleted' : `${removed} messages deleted` };
  });
});

// GET /api/devices/:id/lte/history — handovers, re-registrations and band changes
router.get('/:id/lte/history', async (req, res) => {
  const { range = '24h', limit = '200', iface } = req.query as { range?: string; limit?: string; iface?: string };
  const windows: Record<string, string> = {
    '1h': '1 hour', '24h': '24 hours', '7d': '7 days', '30d': '30 days',
  };
  const window = windows[range] || '24 hours';
  const cap = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);

  try {
    const events = await query(
      `SELECT interface_name, at, kind, detail, cell_id, enb_id, bands, rsrp, sinr
         FROM lte_cell_history
        WHERE device_id = $1 AND at > NOW() - $2::interval
          AND ($4::text IS NULL OR interface_name = $4)
        ORDER BY at DESC LIMIT $3`,
      // One modem's history on a device with several (outside review U14).
      [req.params.id, window, cap, iface ?? null],
    );
    res.json({ events });
  } catch (error) {
    console.error('Error fetching LTE history:', error);
    res.status(500).json({ error: 'Failed to fetch LTE history' });
  }
});

/**
 * GET /api/devices/:id/lte/dwell — time spent on each band and each cell.
 *
 * The history panel lists every handover and grows without bound; this answers
 * the question that list cannot, which is what the pattern actually is (#120).
 */
router.get('/:id/lte/dwell', async (req, res) => {
  const { range = '7d', iface } = req.query as { range?: string; iface?: string };
  const windows: Record<string, string> = {
    '24h': '24 hours', '7d': '7 days', '30d': '30 days',
  };
  const window = windows[range] || '7 days';

  try {
    const rows = await query<{
      interface_name: string; at: string; cell_id: string | null;
      enb_id: string | null; bands: string | null;
    }>(
      `SELECT interface_name, at, cell_id, enb_id, bands
         FROM lte_cell_history
        WHERE device_id = $1 AND at > NOW() - $2::interval
          AND ($3::text IS NULL OR interface_name = $3)
        ORDER BY at ASC`,
      [req.params.id, window, iface ?? null]
    );

    // The state in force when the window opened. Without it, a link that changed
    // once yesterday would report a few minutes of dwell across seven days,
    // having silently dropped everything before the first change in range.
    // Per modem (outside review J7): one modem's last state, not whichever
    // modem's change came last.
    const priors = await query<{
      interface_name: string; at: string; cell_id: string | null;
      enb_id: string | null; bands: string | null;
    }>(
      `SELECT DISTINCT ON (interface_name) interface_name, at, cell_id, enb_id, bands
         FROM lte_cell_history
        WHERE device_id = $1 AND at <= NOW() - $2::interval
          AND ($3::text IS NULL OR interface_name = $3)
        ORDER BY interface_name, at DESC`,
      [req.params.id, window, iface ?? null]
    );

    const [bounds] = await query<{ earliest: string | null }>(
      `SELECT MIN(at) AS earliest FROM lte_cell_history WHERE device_id = $1`,
      [req.params.id]
    );

    const now = new Date();
    const windowStart = new Date(now.getTime() - intervalToMs(window));
    const toEvent = (r: { at: string; cell_id: string | null; enb_id: string | null; bands: string | null }) =>
      ({ at: new Date(r.at), cellId: r.cell_id, enbId: r.enb_id, bands: r.bands });

    // Segments are built per modem: interleaving two modems' changes into one
    // timeline cut each modem's stretches at the other's changes (J7).
    const modems = new Set([...rows.map((r) => r.interface_name), ...priors.map((p) => p.interface_name)]);
    const segments = [...modems].flatMap((m) => {
      const prior = priors.find((p) => p.interface_name === m);
      return buildSegments(rows.filter((r) => r.interface_name === m).map(toEvent), now, windowStart, prior ? toEvent(prior) : null);
    });
    const measuredSeconds = segments.reduce((n, s) => n + s.seconds, 0);

    res.json({
      range,
      // Stated so the UI can be honest about a window longer than our records.
      measured_seconds: measuredSeconds,
      earliest_record: bounds?.earliest ?? null,
      truncated: Boolean(bounds?.earliest && new Date(bounds.earliest) > windowStart),
      changes: rows.length,
      bands: summariseBands(segments, measuredSeconds),
      cells: summarise(
        segments,
        (s) => s.cellId,
        (key, s) => (s.enbId ? `Cell ${key} · eNB ${s.enbId}` : `Cell ${key}`)
      ),
    });
  } catch (error) {
    console.error('Error building LTE dwell stats:', error);
    res.status(500).json({ error: 'Failed to build dwell statistics' });
  }
});

// GET /api/devices/:id/lte/metrics — InfluxDB lte_signal time series
router.get('/:id/lte/metrics', async (req, res) => {
  const { iface, range = '6h' } = req.query as { iface?: string; range?: string };

  const ranges: Record<string, string> = {
    '1h': '1h', '6h': '6h', '24h': '24h', '7d': '7d', '30d': '30d',
  };
  const fluxRange = ranges[range] || '6h';
  // Keep roughly 200 points regardless of window, so a month is as readable as an hour.
  const windows: Record<string, string> = {
    '1h': '30s', '6h': '2m', '24h': '10m', '7d': '1h', '30d': '4h',
  };

  const { getQueryApi } = await import('../config/influxdb');
  const queryApi = getQueryApi();
  const bucket = process.env.INFLUXDB_BUCKET || 'mikrotik';

  const ifaceFilter = iface
    ? `|> filter(fn: (r) => r["interface"] == ${fluxString(String(iface))})`
    : '';

  const flux = `
    from(bucket: "${bucket}")
      |> range(start: -${fluxRange})
      |> filter(fn: (r) => r["_measurement"] == "lte_signal")
      |> filter(fn: (r) => r["device_id"] == ${fluxString(String(req.params.id))})
      ${ifaceFilter}
      |> filter(fn: (r) => r["_field"] == "rsrp" or r["_field"] == "rsrq"
                        or r["_field"] == "sinr" or r["_field"] == "rssi"
                        or r["_field"] == "cqi"  or r["_field"] == "carriers")
      |> aggregateWindow(every: ${windows[fluxRange] || '2m'}, fn: mean, createEmpty: false)
      // Drop the tag columns before pivoting. Serving band is a tag, so leaving
      // it in splits the result into one table per band — which streams back as
      // a run of B1 rows followed by a run of B3 rows, and draws a chart that
      // jumps backwards in time at the seam.
      |> keep(columns: ["_time", "_field", "_value", "interface"])
      |> group(columns: ["interface"])
      |> pivot(rowKey:["_time","interface"], columnKey: ["_field"], valueColumn: "_value")
      |> sort(columns: ["_time"])
  `;

  try {
    const num = (v: unknown) => (v == null ? undefined : Math.round(Number(v) * 10) / 10);
    const rows: Record<string, unknown>[] = [];
    await new Promise<void>((resolve, reject) => {
      queryApi.queryRows(flux, {
        next(row, tableMeta) {
          const obj = tableMeta.toObject(row) as Record<string, unknown>;
          rows.push({
            time: String(obj['_time'] || ''),
            interface: String(obj['interface'] || ''),
            rsrp: num(obj['rsrp']), rsrq: num(obj['rsrq']),
            sinr: num(obj['sinr']), rssi: num(obj['rssi']),
            cqi: num(obj['cqi']), carriers: num(obj['carriers']),
          });
        },
        error: reject,
        complete: resolve,
      });
    });
    // One table per interface still streams sequentially, so order globally.
    rows.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    res.json({ metrics: rows });
  } catch (error) {
    console.error('Error fetching LTE metrics:', error);
    res.status(500).json({ error: 'Failed to fetch LTE metrics' });
  }
});

// GET /api/devices/:id/wireless/metrics — InfluxDB wireless_stats time series
router.get('/:id/wireless/metrics', async (req, res) => {
  const { iface, range = '6h' } = req.query as { iface?: string; range?: string };

  const ranges: Record<string, string> = {
    '1h': '1h', '3h': '3h', '6h': '6h', '12h': '12h', '24h': '24h', '7d': '7d',
  };
  const fluxRange = ranges[range] || '6h';

  const { getQueryApi } = await import('../config/influxdb');
  const queryApi = getQueryApi();

  const org = process.env.INFLUXDB_ORG || 'mikrotik';
  const bucket = process.env.INFLUXDB_BUCKET || 'mikrotik';

  const ifaceFilter = iface
    ? `|> filter(fn: (r) => r["interface"] == ${fluxString(String(iface))})`
    : '';

  const flux = `
    from(bucket: "${bucket}")
      |> range(start: -${fluxRange})
      |> filter(fn: (r) => r["_measurement"] == "wireless_stats")
      |> filter(fn: (r) => r["device_id"] == ${fluxString(String(req.params.id))})
      ${ifaceFilter}
      |> filter(fn: (r) => r["_field"] == "registered_clients" or r["_field"] == "noise_floor")
      |> aggregateWindow(every: 5m, fn: mean, createEmpty: false)
      |> pivot(rowKey:["_time","interface","ssid"], columnKey: ["_field"], valueColumn: "_value")
      |> sort(columns: ["_time"])
  `;

  try {
    const rows: { time: string; interface: string; ssid?: string; registered_clients?: number; noise_floor?: number }[] = [];
    await new Promise<void>((resolve, reject) => {
      queryApi.queryRows(flux, {
        next(row, tableMeta) {
          const obj = tableMeta.toObject(row) as Record<string, unknown>;
          rows.push({
            time: String(obj['_time'] || obj['time'] || ''),
            interface: String(obj['interface'] || ''),
            ssid: obj['ssid'] ? String(obj['ssid']) : undefined,
            registered_clients: obj['registered_clients'] != null ? Number(obj['registered_clients']) : undefined,
            noise_floor: obj['noise_floor'] != null ? Number(obj['noise_floor']) : undefined,
          });
        },
        error: reject,
        complete: resolve,
      });
    });
    return res.json(rows);
  } catch (err) {
    console.error('Wireless metrics InfluxDB error:', err);
    return res.json([]);
  }
});

// POST /api/devices/:id/test
router.post('/:id/test', requireWrite, async (req, res) => {
  const deviceRow = await queryOne<any>(
    `SELECT ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices WHERE id = $1`,
    [req.params.id]
  );
  if (!deviceRow) return res.status(404).json({ error: 'Device not found' });

  const client = new RouterOSClient(
    deviceRow.ip_address, deviceRow.api_port,
    deviceRow.api_username, decrypt(deviceRow.api_password_encrypted), 8000, 30000, usesApiTls(deviceRow),
    routeOf(deviceRow),
  );
  try {
    await client.connect();
    const identity = await client.execute('/system/identity/print');
    client.disconnect();
    return res.json({ success: true, identity: identity[0]?.['name'] });
  } catch (err) {
    client.disconnect();
    return res.status(422).json({ success: false, error: (err as Error).message });
  }
});

// ─── Network Tools ─────────────────────────────────────────────────────────
// Tools use a long read-timeout (120s) since ping/traceroute/ip-scan can take time.

/** Devices with a packet capture in progress (C4). */
const capturesRunning = new Set<number>();

async function getToolDevice(id: string) {
  return queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [id]);
}

function makeToolClient(device: DeviceRow): RouterOSClient {
  return new RouterOSClient(
    device.ip_address, device.api_port, device.api_username,
    decrypt(device.api_password_encrypted),
    15_000,   // connect timeout
    120_000,  // read timeout — traceroute/ip-scan can take a while
    usesApiTls(device),
    routeOf(device),
  );
}

// POST /api/devices/:id/tools/ping
router.post('/:id/tools/ping', requireWrite, async (req, res) => {
  const { address, count, interface: iface } = req.body as { address?: string; count?: number; interface?: string };
  if (!address) return res.status(400).json({ error: 'address is required' });

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  const client = makeToolClient(device);
  try {
    await client.connect();
    const params: Record<string, string> = {
      address,
      count: String(Math.min(Math.max(1, Number(count) || 4), 20)),
    };
    if (iface) params['interface'] = iface;
    // /ping: the API path on RouterOS 6 and 7. /tool/ping is 7 only, so RouterOS 6
    // answered "no such command" (#460).
    const results = await client.execute('/ping', params);
    return res.json(results);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    client.disconnect();
  }
});

// POST /api/devices/:id/tools/traceroute
router.post('/:id/tools/traceroute', requireWrite, async (req, res) => {
  const { address } = req.body as { address?: string };
  if (!address) return res.status(400).json({ error: 'address is required' });

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  const client = makeToolClient(device);
  try {
    await client.connect();
    const raw = await client.execute('/tool/traceroute', { address, count: '3', timeout: '1' });
    // A snapshot of the whole route per round of probes; the last is the fullest (#460).
    return res.json(tracerouteHops(raw));
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    client.disconnect();
  }
});

// POST /api/devices/:id/tools/ip-scan
router.post('/:id/tools/ip-scan', requireWrite, async (req, res) => {
  const { addressRange, interface: iface, rdns } = req.body as {
    addressRange?: string;
    interface?: string;
    rdns?: boolean;
  };
  if (!addressRange) return res.status(400).json({ error: 'addressRange is required' });
  if (!iface) return res.status(400).json({ error: 'interface is required' });

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  const client = makeToolClient(device);
  try {
    await client.connect();
    // /tool/ip-scan is a generator — it never sends !done on its own.
    // Use executeStreaming to collect results for up to 30s then cancel.
    const raw = await client.executeStreaming('/tool/ip-scan', {
      'address-range': addressRange,
      interface: iface,
    }, 30_000);

    // ip-scan re-emits the same host on every rescan cycle — deduplicate by address,
    // keeping the last-seen entry (RouterOS updates fields like status over time).
    const seen = new Map<string, Record<string, string>>();
    for (const entry of raw) {
      const key = entry['address'] ?? JSON.stringify(entry);
      seen.set(key, entry);
    }
    const results = Array.from(seen.values());

    if (!rdns) return res.json(results);

    // Perform reverse DNS lookups concurrently on all discovered IPs.
    const { reverse } = await import('dns/promises');
    const enriched = await Promise.all(
      results.map(async (r) => {
        const ip = r['address'];
        if (!ip) return { ...r, hostname: '' };
        try {
          const names = await reverse(ip);
          return { ...r, hostname: names[0] ?? '' };
        } catch {
          return { ...r, hostname: '' };
        }
      })
    );
    return res.json(enriched);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    client.disconnect();
  }
});

// POST /api/devices/:id/tools/wol
router.post('/:id/tools/wol', requireWrite, async (req, res) => {
  const { mac, interface: iface } = req.body as { mac?: string; interface?: string };
  if (!mac) return res.status(400).json({ error: 'mac is required' });
  if (!iface) return res.status(400).json({ error: 'interface is required' });

  // Basic MAC validation
  if (!/^([0-9A-Fa-f]{2}[-:]){5}[0-9A-Fa-f]{2}$/.test(mac)) {
    return res.status(400).json({ error: 'Invalid MAC address format' });
  }

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  const client = makeToolClient(device);
  try {
    await client.connect();
    await client.execute('/tool/wol', { mac, interface: iface });
    return res.json({ success: true, message: `WoL magic packet sent to ${mac} on ${iface}` });
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    client.disconnect();
  }
});

// POST /api/devices/:id/tools/capture — packet capture via RouterOS sniffer + SFTP download
router.post('/:id/tools/capture', requireWrite, async (req, res) => {
  const { interface: iface, filter_ip, duration } = req.body as {
    interface?: string; filter_ip?: string; duration?: number;
  };
  const captureSec = Math.min(Math.max(5, Number(duration) || 10), 60);

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  // The file comes back over SFTP with the device's SSH key when it has one,
  // otherwise its password (outside review C4). It used to need the password,
  // which a keyed device no longer accepts.
  let sshLogin: Awaited<ReturnType<typeof resolveAuth>>;
  try {
    sshLogin = await resolveAuth(device);
  } catch {
    return res.status(400).json({ error: 'SSH credentials required for packet capture. Add an SSH login or deploy an SSH key.' });
  }

  // One capture per device: the sniffer is a single shared tool on the device,
  // so a second capture reconfigured and stopped the first (C4).
  if (capturesRunning.has(device.id)) {
    return res.status(409).json({ error: 'A packet capture is already running on this device. Try again when it finishes.' });
  }
  capturesRunning.add(device.id);

  const fileName = `cap-${Date.now()}`;
  const client = makeToolClient(device);

  try {
    console.log(`[capture] connecting to device ${device.id} (${device.ip_address})`);
    await client.connect();
    // Stop any in-progress capture before reconfiguring
    await client.execute('/tool/sniffer/stop').catch(() => {});
    const setParams: Record<string, string> = { 'file-name': fileName, 'file-limit': '10240' };
    if (iface) setParams['filter-interface'] = iface;
    if (filter_ip) setParams['filter-ip-address'] = filter_ip;
    // Filters not given this time are cleared: the sniffer keeps its settings,
    // so a capture meant to be unfiltered inherited the last one's (C4). The
    // sniffer menu has no `unset`; an empty value is how it clears one.
    for (const name of ['filter-interface', 'filter-ip-address'] as const) {
      if (!setParams[name]) setParams[name] = '';
    }
    await client.execute('/tool/sniffer/set', setParams);
    console.log(`[capture] starting ${captureSec}s capture`);
    await client.execute('/tool/sniffer/start');
    await new Promise((r) => setTimeout(r, captureSec * 1000));
    await client.execute('/tool/sniffer/stop').catch(() => {});

    // Poll /file/print until the capture file appears (up to 10s)
    // RouterOS reports the exact SFTP-accessible path in the 'name' field
    let remotePath: string | null = null;
    for (let i = 0; i < 20 && !remotePath; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const files = await client.execute('/file/print');
      const hit = files.find((f) => (f['name'] ?? '').includes(fileName));
      if (hit) remotePath = hit['name'];
    }
    client.disconnect();

    if (!remotePath) {
      throw new Error(`Sniffer did not create file "${fileName}.pcap" — check device storage`);
    }
    // RouterOS SFTP root is the device filesystem root; 'name' from /file/print is the path
    const sftpPath = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
    console.log(`[capture] file found: ${remotePath}; downloading via SFTP`);

    // Download PCAP via SFTP then delete remote file
    const sshRouteOpts = await sshRoute(device, device.ssh_port ?? 22);
    const pcapBuffer = await new Promise<Buffer>((resolve, reject) => {
      const ssh = new SshClient();
      ssh.on('ready', () => {
        ssh.sftp((err, sftp) => {
          if (err) { ssh.end(); return reject(new Error(`SFTP init failed: ${err.message}`)); }
          const chunks: Buffer[] = [];
          const stream = sftp.createReadStream(sftpPath);
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            sftp.unlink(sftpPath, () => { ssh.end(); });
            resolve(Buffer.concat(chunks));
          });
          stream.on('error', (e: Error) => {
            // Try without leading slash in case RouterOS SFTP is rooted differently
            if (sftpPath.startsWith('/') && e.message.includes('No such file')) {
              const altPath = sftpPath.slice(1);
              console.log(`[capture] retrying SFTP with path: ${altPath}`);
              const chunks2: Buffer[] = [];
              const stream2 = sftp.createReadStream(altPath);
              stream2.on('data', (c: Buffer) => chunks2.push(c));
              stream2.on('end', () => { sftp.unlink(altPath, () => { ssh.end(); }); resolve(Buffer.concat(chunks2)); });
              stream2.on('error', (e2: Error) => { ssh.end(); reject(new Error(`SFTP read failed (tried ${sftpPath} and ${altPath}): ${e2.message}`)); });
            } else {
              ssh.end();
              reject(new Error(`SFTP read failed (path=${sftpPath}): ${e.message}`));
            }
          });
        });
      });
      ssh.on('error', (e) => reject(new Error(`SSH connect failed: ${explainSshError(e, device.ip_address, device.ssh_port ?? 22, routeOf(device)).message}`)));
      ssh.connect({
        host: device.ip_address,
        port: device.ssh_port ?? 22,
        username: sshLogin.username,
        ...sshLogin.auth,
        readyTimeout: 10_000,
        ...sshRouteOpts,
        ...sshHostCheck(device.ip_address, device.ssh_port ?? 22, routeOf(device)),
      });
    });

    res.setHeader('Content-Type', 'application/vnd.tcpdump.pcap');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}.pcap"`);
    return res.send(pcapBuffer);
  } catch (err) {
    client.disconnect();
    console.error('[capture]', (err as Error).message);
    return res.status(500).json({ error: (err as Error).message });
  } finally {
    capturesRunning.delete(device.id);
  }
});

// POST /api/devices/:id/tools/btest — bandwidth test via RouterOS
// If target_device_id is provided: automatically enable/disable btest server on the target device.
// The test sends the target's login to :id, so the target gets a temporary one for it.
// If only address is provided: manual mode — user must ensure the btest server is already running.
const btestTargets = new Set<number>();

/** A target that can't be reached right after the test is tried again: 30 seconds, 2, 10 and 60 minutes later. */
const BTEST_RETRY_MS = [30_000, 120_000, 600_000, 3_600_000];

/** Take the test's login off its target, and leave the bandwidth server as it was. Never throws. */
async function putBtestTargetBack(
  targetId: number, client: RouterOSClient, prior: { enabled: string; authenticate: string } | null, attempt = 0,
): Promise<void> {
  try {
    await client.connect();
    await removeTestLogin(client);
    if (prior) await client.execute('/tool/bandwidth-server/set', prior);
  } catch (err) {
    const wait = BTEST_RETRY_MS[attempt];
    console.warn(`[btest] couldn't put device ${logSafe(targetId)} back after the test${wait ? `; trying again in ${wait / 1000} seconds` : ''}: ${logSafe((err as Error).message)}`);
    if (wait) {
      setTimeout(() => {
        // Another test took over, and cleans up after itself.
        if (!btestTargets.has(targetId)) void putBtestTargetBack(targetId, client, prior, attempt + 1);
      }, wait).unref();
    }
  } finally {
    client.disconnect();
  }
}
router.post('/:id/tools/btest', requireWrite, async (req, res) => {
  const { target_device_id, address, direction = 'both', duration = 5, protocol = 'tcp' } = req.body as {
    target_device_id?: number; address?: string; direction?: string; duration?: number; protocol?: string;
  };
  if (!target_device_id && !address) {
    return res.status(400).json({ error: 'target_device_id or address is required' });
  }
  const testSec = Math.min(Math.max(1, Number(duration) || 5), 30);

  const device = await getToolDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });

  // Resolve target: either a managed device (auto server management) or a manual IP
  let targetAddress = address ?? '';
  let targetId: number | null = null;
  let targetLogin: { user: string; password: string } | null = null;
  let targetUsername: string | undefined;
  let serverClient: RouterOSClient | null = null;

  if (target_device_id) {
    // The target is written to: the account has to operate it too, not only
    // :id (GHSA-5jc2-p9wg-hm93).
    targetId = strictId(target_device_id);
    const target = targetId !== null && (await devicesDenied(req.user!, [targetId], 'operator')).length === 0
      ? await getToolDevice(String(targetId)) : null;
    if (!target) return res.status(404).json({ error: 'Target device not found' });
    targetAddress = target.ip_address;
    targetUsername = target.api_username;
    serverClient = new RouterOSClient(
      target.ip_address, target.api_port, target.api_username, decrypt(target.api_password_encrypted), 15_000, 20_000, usesApiTls(target),
      routeOf(target),
    );
  }

  const client = new RouterOSClient(
    device.ip_address, device.api_port, device.api_username,
    decrypt(device.api_password_encrypted),
    15_000,
    (testSec + 15) * 1000,
    usesApiTls(device),
    routeOf(device),
  );

  // A second test would remove the first one's login, and read the server as it
  // is during the test as the state to go back to.
  if (targetId !== null) {
    if (btestTargets.has(targetId)) {
      return res.status(409).json({ error: 'A bandwidth test against this device is already running. Try again when it has finished.' });
    }
    btestTargets.add(targetId);
  }

  let serverPrior: { enabled: string; authenticate: string } | null = null;
  let loginTouched = false;
  try {
    // Enable bandwidth-test server on target device before running test. Its
    // prior state is recorded first and put back afterwards (outside review
    // C5): a server the operator had enabled used to be switched off.
    if (serverClient) {
      try {
        await serverClient.connect();
        loginTouched = true;
        targetLogin = await addTestLogin(serverClient);
        const [prior] = await serverClient.execute('/tool/bandwidth-server/print');
        serverPrior = {
          enabled: prior?.['enabled'] === 'true' || prior?.['enabled'] === 'yes' ? 'yes' : 'no',
          authenticate: prior?.['authenticate'] === 'false' || prior?.['authenticate'] === 'no' ? 'no' : 'yes',
        };
        await serverClient.execute('/tool/bandwidth-server/set', { enabled: 'yes', authenticate: 'yes' });
      } finally {
        serverClient.disconnect();
      }
    }

    await client.connect();
    const btestParams: Record<string, string> = {
      address: targetAddress,
      direction: ['receive', 'transmit', 'both'].includes(direction) ? direction : 'both',
      duration: String(testSec),
      protocol: ['tcp', 'udp'].includes(protocol) ? protocol : 'tcp',
    };
    if (targetLogin) Object.assign(btestParams, targetLogin);

    const rows = await client.executeStreaming('/tool/bandwidth-test', btestParams, (testSec + 15) * 1000);
    client.disconnect();

    // These end without an error, so they used to read as a result of 0 Mbps.
    const failed = ({
      'authentication failed': 'The target device refused the login for the bandwidth test.',
      'can not connect': 'The device couldn\'t connect to the target. Check that a firewall between them, or on the target, allows port 2000.',
    } as Record<string, string>)[rows.at(-1)?.['status'] ?? ''];
    if (failed) return res.status(502).json({ error: failed });

    const lastRow = rows.filter((r) => r['tx-total-average'] !== undefined || r['rx-total-average'] !== undefined).at(-1);
    const toMbps = (v: string | undefined) => v ? Math.round(parseInt(v) / 1_000_000) : 0;

    return res.json({
      tx_mbps: toMbps(lastRow?.['tx-total-average']),
      rx_mbps: toMbps(lastRow?.['rx-total-average']),
      direction,
      protocol,
      duration: testSec,
      target_ip: targetAddress,
      raw: lastRow ?? rows.at(-1) ?? null,
    });
  } catch (err) {
    return res.status(500).json({ error: (targetLogin ? null : permissionProblem(err, targetUsername)) ?? (err as Error).message });
  } finally {
    client.disconnect();
    // Take the login off the target and put its btest server back as it was
    // (success or failure). Nothing was changed if it was never reached.
    if (serverClient && loginTouched && targetId !== null) await putBtestTargetBack(targetId, serverClient, serverPrior);
    if (targetId !== null) btestTargets.delete(targetId);
  }
});

export default router;
