import { Router, Request, Response } from 'express';
import { deviceSiteAccess, deviceIdQuery, strictId } from '../utils/siteAccess';
import { deviceWriteLock, deviceIdFromQuery } from '../services/changeGuard/deviceLock';
import { withGuardedChange } from '../services/changeGuard/guardedRoute';
import type { PlannedChange } from '../services/changeGuard/analyzeChange';
import { query, queryOne } from '../config/database';
import { readManagementTunnel, tunnelWriteRule, type ManagementTunnel, type TunnelVerdict } from '../services/changeGuard/wireguardPath';
import { requireAuth, requireWrite } from '../middleware/auth';
import { maskSecretsForReadOnly, canSeeDeviceSecrets } from '../utils/redactSecrets';
import { backToHomeIncompatibility } from '../utils/backToHomeCompat';
import { siteScopeDevices } from '../utils/siteScope';
import { dohServerError } from '../utils/dnsDoh';
import { poolState } from '../utils/dhcpPools';
import { parseCidr } from '../utils/ipv4Renumber';
import { renumberPlan, applyRenumber } from '../services/dhcpRenumber';
import { activeSite, writableScope } from '../middleware/site';
import { liveForDevices } from '../services/liveCache';
import { DeviceCollector, DeviceRow } from '../services/mikrotik/DeviceCollector';
import { wgInterface } from '../utils/wireguardSetup';
import { netflowCollector } from '../services/netflow/NetflowCollector';
import { getLldpStatuses, setLldpForTypes, parseDeviceTypes, LLDP_DEVICE_TYPES } from '../services/lldpApply';
import netinstallRoutes from './netinstall';
import { applySnmpConfig, getSnmpStatuses, getSnmpTemplates, SnmpInputError, type SnmpConfigInput, type SnmpTarget } from '../services/snmpApply';
import { parseLeaseEdit, leaseEditConflict, leaseEditParams } from '../utils/dhcpLeaseEdit';
import { dhcpServerFor } from '../utils/dhcpServerFor';

const router = Router();
router.use(requireAuth);
// A site-scoped account only reaches devices in its own sites, with its role there (P1-7).
router.use(deviceSiteAccess(deviceIdQuery));
// Viewers and read-only tokens never receive device secrets (Wi-Fi keys,
// WireGuard private keys, SNMP communities, hotspot passwords).
router.use(maskSecretsForReadOnly);
// One write at a time per device, so a Change Guard revert can't undo another write.
router.use(deviceWriteLock(deviceIdFromQuery));
// A change made here shows straight away: the device's cached summaries
// (#302) are dropped once the change succeeds, and re-read on next view.
router.use((req, res, next) => {
  if (req.method === 'GET') return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const id = deviceIdFromQuery(req);
    if (id != null) void query(`DELETE FROM device_live_cache WHERE device_id = $1`, [id]).catch(() => {});
  });
  next();
});

// Netinstall (#310): its own file, behind the checks above.
router.use('/netinstall', netinstallRoutes);

// ─── Helper ───────────────────────────────────────────────────────────────────

async function withDevice<T>(
  deviceId: number,
  res: Response,
  fn: (collector: DeviceCollector, device: DeviceRow) => Promise<T>
): Promise<T | void> {
  const rows = await query<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  const device = rows[0];
  if (!device) {
    res.status(404).json({ error: 'Device not found' });
    return;
  }
  const collector = new DeviceCollector(device);
  try {
    await collector.connect();
    return await fn(collector, device);
  } finally {
    collector.disconnect();
  }
}

function deviceIdParam(req: Request, res: Response): number | null {
  // Read as the site check reads it (GHSA-j9x4-qwcj-p8v8): "0x14" is not 20.
  const id = strictId(req.query.deviceId);
  if (!id) { res.status(400).json({ error: 'deviceId query param is required' }); return null; }
  return id;
}

// ─── Overview (all online devices, all services) ──────────────────────────────

// ─── LLDP, fleet-wide ──────────────────────────────────────────────────────────
// Every RouterOS device has neighbour-discovery settings, not only routers and
// switches. ?types= / device_types narrow it (router, switch, wireless_ap, other);
// omitted means every type. Both are scoped to the active site.

router.get('/lldp', async (req, res) => {
  const types = parseDeviceTypes(req.query.types);
  if (!types) return res.status(400).json({ error: `types must be from: ${LLDP_DEVICE_TYPES.join(', ')}` });
  return res.json(await getLldpStatuses(types, activeSite(req)));
});

router.put('/lldp', requireWrite, async (req, res) => {
  const { enabled, device_types } = req.body ?? {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: '"enabled" (boolean) is required' });
  }
  const types = parseDeviceTypes(device_types);
  if (!types) return res.status(400).json({ error: `device_types must be from: ${LLDP_DEVICE_TYPES.join(', ')}` });
  return res.json(await setLldpForTypes(types, enabled, writableScope(req)));
});

// ─── SNMP, fleet-wide ──────────────────────────────────────────────────────────
// Every device type, like LLDP. Changes go only to the devices named in
// device_ids, or to every online device in the site with "all" (optionally
// narrowed by device_types). There is no default: a request that doesn't say
// which devices is refused.

router.get('/snmp', async (req, res) => {
  const types = req.query.types ? parseDeviceTypes(req.query.types) : undefined;
  if (types === null) return res.status(400).json({ error: `types must be from: ${LLDP_DEVICE_TYPES.join(', ')}` });
  return res.json(await getSnmpStatuses(activeSite(req), types));
});

// The contact / location / trap destination last applied, as typed (#164).
router.get('/snmp/templates', async (_req, res) => {
  return res.json(await getSnmpTemplates());
});

router.put('/snmp', requireWrite, async (req, res) => {
  const { device_ids, device_types, ...config } = (req.body ?? {}) as Record<string, unknown>;
  let target: SnmpTarget;
  if (device_ids === 'all') {
    const types = device_types === undefined ? undefined : parseDeviceTypes(device_types);
    if (types === null) return res.status(400).json({ error: `device_types must be from: ${LLDP_DEVICE_TYPES.join(', ')}` });
    target = { all: true, deviceTypes: types };
  } else if (Array.isArray(device_ids) && device_ids.every((id) => Number.isInteger(id))) {
    target = { deviceIds: device_ids as number[] };
  } else {
    return res.status(400).json({ error: 'device_ids is required: a list of device ids, or "all"' });
  }
  try {
    return res.json(await applySnmpConfig(target, config as SnmpConfigInput, writableScope(req)));
  } catch (e) {
    if (e instanceof SnmpInputError) return res.status(400).json({ error: e.message });
    throw e;
  }
});

// Cached per device and refreshed a few at a time (#302): this used to open a
// connection to every device on every load and every minute.
const SERVICES_MAX_AGE_MS = 10 * 60_000;
async function servicesSummary(collector: DeviceCollector) {
  const [dhcpV4, dhcpV6, dns, ntp, wg, syslogActions, cloud] = await Promise.allSettled([
    collector.getDhcpServers('ipv4'),
    collector.getDhcpServers('ipv6'),
    collector.getDnsSettings(),
    collector.getNtpSettings(),
    collector.getWireGuardInterfaces(),
    collector.getSyslogActions(),
    collector.getBackToHomeStatus(),
  ]);
  const v4Servers    = dhcpV4.status === 'fulfilled' ? dhcpV4.value : [];
  const v6Servers    = dhcpV6.status === 'fulfilled' ? dhcpV6.value : [];
  const dnsRow       = dns.status === 'fulfilled' ? dns.value : null;
  const ntpRow       = ntp.status === 'fulfilled' ? ntp.value : null;
  // Back To Home is its own real interface under this same menu, with its own
  // page and its own count below — left in here it would count every device
  // that merely has Back To Home as "has WireGuard" too, and an empty card on
  // its WireGuard page besides, for an interface nobody manages from there.
  const wgIfaces     = (wg.status === 'fulfilled' ? wg.value : []).filter((i) => i['name'] !== 'back-to-home-vpn');
  const syslogActs   = syslogActions.status === 'fulfilled' ? syslogActions.value : [];
  const cloudRow     = cloud.status === 'fulfilled' ? cloud.value : null;
  return {
    dhcp_v4: { total: v4Servers.length, enabled: v4Servers.filter(s => s['disabled'] !== 'true').length },
    dhcp_v6: { total: v6Servers.length, enabled: v6Servers.filter(s => s['disabled'] !== 'true').length },
    dns: dnsRow ? { allow_remote: dnsRow['allow-remote-requests'] === 'yes', servers: dnsRow['servers'] || '' } : null,
    ntp: ntpRow ? { server_enabled: ntpRow.server['enabled'] === 'yes', client_enabled: ntpRow.client['enabled'] === 'yes' } : null,
    wireguard: { total: wgIfaces.length, running: wgIfaces.filter(i => i['running'] === 'true').length },
    back_to_home: { enabled: cloudRow?.['back-to-home-vpn'] === 'enabled' },
    // RouterOS calls it `target`; the built-in `remote` action points at
    // 0.0.0.0 until configured, so it isn't a destination (C7).
    syslog: { remote_count: syslogActs.filter(a => a['target'] === 'remote' && !!a['remote'] && a['remote'] !== '0.0.0.0').length },
  };
}

router.get('/overview', async (req, res) => {
  const siteFilter = siteScopeDevices(activeSite(req));
  const devices = await query<DeviceRow>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only
       ${siteFilter ? `AND ${siteFilter}` : ''} ORDER BY name`
  );
  const live = await liveForDevices('services', devices, (c) => servicesSummary(c), {
    maxAgeMs: SERVICES_MAX_AGE_MS, refresh: req.query.refresh === '1', waitMs: 3000,
  });
  res.json(devices.map((device) => {
    const e = live.get(device.id)!;
    const empty = { dhcp_v4: null, dhcp_v6: null, dns: null, ntp: null, wireguard: null, back_to_home: null, syslog: null };
    return {
      id: device.id, name: device.name, ip_address: device.ip_address,
      // The DHCP page warns about other DHCP servers in the same site only (#669).
      site_id: (device as DeviceRow & { site_id?: number | null }).site_id ?? null,
      ...(e.data ?? empty),
      ...(e.error && !e.data ? { error: e.error } : {}),
      fetched_at: e.fetchedAt, refreshing: e.refreshing,
    };
  }));
});

// ─── DHCP ─────────────────────────────────────────────────────────────────────

// GET /api/network-services/dhcp?deviceId=X
router.get('/dhcp', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const [v4, v6, pv4, pv6, ifaces] = await Promise.allSettled([
      collector.getDhcpServers('ipv4'),
      collector.getDhcpServers('ipv6'),
      collector.getDhcpPools('ipv4'),
      collector.getDhcpPools('ipv6'),
      collector.getDhcpInterfaces(),
    ]);
    res.json({
      ipv4: v4.status === 'fulfilled' ? v4.value : [],
      ipv6: v6.status === 'fulfilled' ? v6.value : [],
      pools_v4: pv4.status === 'fulfilled' ? pv4.value : [],
      pools_v6: pv6.status === 'fulfilled' ? pv6.value : [],
      interfaces: ifaces.status === 'fulfilled' ? ifaces.value : [],
    });
  });
});

/**
 * The DHCP server settings these routes write. A lease script runs on the
 * router whenever a lease changes, so it's a command, which needs the admin
 * role on the device (docs/commands.md); an operator's edit here never carries
 * one, nor any other setting not listed.
 */
const DHCP_SERVER_KEYS: Record<'ipv4' | 'ipv6', ReadonlySet<string>> = {
  ipv4: new Set([
    'name', 'interface', 'address-pool', 'lease-time', 'disabled', 'comment', 'authoritative', 'add-arp', 'always-broadcast',
    'bootp-support', 'bootp-lease-time', 'client-mac-limit', 'conflict-detection', 'delay-threshold', 'dhcp-option-set',
    'insert-queue-before', 'parent-queue', 'relay', 'server-address', 'src-address', 'use-framed-as-classless', 'use-radius',
    'use-reconfigure', 'address-lists', 'allow-dual-stack-queue', 'dynamic-lease-identifiers',
  ]),
  ipv6: new Set([
    'name', 'interface', 'address-pool', 'lease-time', 'disabled', 'comment', 'preference', 'rapid-commit', 'route-distance',
    'dhcp-option', 'prefix-pool', 'use-radius', 'allow-dual-stack-queue', 'insert-queue-before', 'parent-queue',
  ]),
};

/** A RouterOS property that holds a script: never written from a settings form. */
const isScriptKey = (k: string) => /script/i.test(k) || /^on-/i.test(k);

/** Why these settings can't be written here, or null if they can. */
function settingsRefusal(params: Record<string, unknown>, allowed?: ReadonlySet<string>): { status: number; error: string } | null {
  const keys = Object.keys(params);
  const script = keys.find(isScriptKey);
  if (script) return { status: 403, error: `${script} runs a script on the router, so it can't be set here. Set it with a command instead (admin role).` };
  const unknown = allowed ? keys.find((k) => !allowed.has(k)) : keys.find((k) => k.startsWith('.'));
  if (unknown) return { status: 400, error: `Unknown setting: ${unknown}` };
  return null;
}

// POST /api/network-services/dhcp/server?deviceId=X — create DHCP server
router.post('/dhcp/server', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { protocol, ...params } = req.body;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol must be "ipv4" or "ipv6"' });
  const refused = settingsRefusal(params, DHCP_SERVER_KEYS[protocol as 'ipv4' | 'ipv6']);
  if (refused) return res.status(refused.status).json({ error: refused.error });
  await withDevice(deviceId, res, async (collector) => {
    await collector.addDhcpServer(params, protocol as 'ipv4' | 'ipv6');
    const updated = await collector.getDhcpServers(protocol as 'ipv4' | 'ipv6');
    res.json(updated);
  });
});

// PUT /api/network-services/dhcp/server/:id?deviceId=X — update DHCP server
router.put('/dhcp/server/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { protocol, ...params } = req.body;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  const refused = settingsRefusal(params, DHCP_SERVER_KEYS[protocol as 'ipv4' | 'ipv6']);
  if (refused) return res.status(refused.status).json({ error: refused.error });
  await withDevice(deviceId, res, async (collector) => {
    await collector.updateDhcpServer(req.params.id, params, protocol as 'ipv4' | 'ipv6');
    const updated = await collector.getDhcpServers(protocol as 'ipv4' | 'ipv6');
    res.json(updated);
  });
});

// DELETE /api/network-services/dhcp/server/:id?deviceId=X&protocol=X — delete DHCP server
router.delete('/dhcp/server/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = req.query.protocol as string;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol query param required' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeDhcpServer(req.params.id, protocol as 'ipv4' | 'ipv6');
    res.json({ success: true });
  });
});

// PUT /api/network-services/dhcp/server — toggle enable/disable (legacy compat)
router.put('/dhcp/server', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { serverId, disabled, protocol } = req.body;
  if (!serverId) return res.status(400).json({ error: 'serverId is required' });
  if (typeof disabled !== 'boolean') return res.status(400).json({ error: 'disabled (boolean) is required' });
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.setDhcpServerDisabled(serverId, disabled, protocol as 'ipv4' | 'ipv6');
    res.json({ success: true });
  });
});

// A bridge's address moved to a new subnet (#466): what its DHCP server would
// change to follow it (GET), and making those changes (POST, Review changes).
function renumberArgs(src: Record<string, unknown>, res: Response): { iface: string; from: string; to: string } | null {
  const iface = typeof src.interface === 'string' ? src.interface : '';
  const from = typeof src.from === 'string' ? src.from : '';
  const to = typeof src.to === 'string' ? src.to : '';
  if (!iface || iface.length > 128 || !parseCidr(from) || !parseCidr(to) || !from.includes('/') || !to.includes('/')) {
    res.status(400).json({ error: 'interface, and from and to as address/prefix, are required' });
    return null;
  }
  return { iface, from, to };
}

// GET /api/network-services/dhcp/renumber?deviceId=X&interface=bridge1&from=192.168.88.1/24&to=10.0.5.1/24
router.get('/dhcp/renumber', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const args = renumberArgs(req.query as Record<string, unknown>, res); if (!args) return;
  await withDevice(deviceId, res, async (collector) => {
    res.json(await renumberPlan(collector, args.iface, args.from, args.to));
  });
});

// POST /api/network-services/dhcp/renumber?deviceId=X  { interface, from, to }
router.post('/dhcp/renumber', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const args = renumberArgs(req.body ?? {}, res); if (!args) return;
  await withDevice(deviceId, res, async (collector) => {
    const plan = await renumberPlan(collector, args.iface, args.from, args.to);
    if (plan.problems.length > 0) return res.status(400).json({ error: plan.problems.join(' '), plan });
    if (plan.changes.length === 0) return res.status(400).json({ error: 'The DHCP server has nothing in the old subnet to move.', plan });
    await applyRenumber(collector, plan);
    res.json(plan);
  });
});

// GET /api/network-services/dhcp/pool-usage — how full each pool is, across
// the devices in the active site (#156). From the slow poll, not live.
router.get('/dhcp/pool-usage', async (req, res) => {
  const scope = siteScopeDevices(activeSite(req), 'd');
  const rows = await query<{ device_id: number; device_name: string; name: string; ranges: string | null; size: number | null; used: number; updated_at: string }>(
    `SELECT p.device_id, d.name AS device_name, p.name, p.ranges, p.size, p.used, p.updated_at
       FROM dhcp_pool_usage p JOIN devices d ON d.id = p.device_id
      ${scope ? `WHERE ${scope}` : ''}
      ORDER BY (p.used::float / NULLIF(p.size, 0)) DESC NULLS LAST, d.name, p.name`);
  res.json(rows.map((r) => ({ ...r, device_name: r.device_name.trim(), state: poolState(r.used, r.size) })));
});

// GET /api/network-services/dhcp/pools?deviceId=X&protocol=X
router.get('/dhcp/pools', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = req.query.protocol as string;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol query param required' });
  await withDevice(deviceId, res, async (collector) => {
    const pools = await collector.getDhcpPools(protocol as 'ipv4' | 'ipv6');
    res.json(pools);
  });
});

// POST /api/network-services/dhcp/pool?deviceId=X — add pool
router.post('/dhcp/pool', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { protocol, ...params } = req.body;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  const refused = settingsRefusal(params);
  if (refused) return res.status(refused.status).json({ error: refused.error });
  await withDevice(deviceId, res, async (collector) => {
    await collector.addDhcpPool(params, protocol as 'ipv4' | 'ipv6');
    const updated = await collector.getDhcpPools(protocol as 'ipv4' | 'ipv6');
    res.json(updated);
  });
});

// DELETE /api/network-services/dhcp/pool/:id?deviceId=X&protocol=X — remove pool
router.delete('/dhcp/pool/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = req.query.protocol as string;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol query param required' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeDhcpPool(req.params.id, protocol as 'ipv4' | 'ipv6');
    res.json({ success: true });
  });
});

// GET /api/network-services/dhcp/leases?deviceId=X&protocol=X
router.get('/dhcp/leases', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = (req.query.protocol as string) || 'ipv4';
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol must be ipv4 or ipv6' });
  await withDevice(deviceId, res, async (collector) => {
    const leases = await collector.getDhcpLeases(protocol as 'ipv4' | 'ipv6');
    res.json(leases);
  });
});

// POST /api/network-services/dhcp/static-lease?deviceId=X — add static lease
router.post('/dhcp/static-lease', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { protocol, ...params } = req.body;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  if (protocol === 'ipv6' && params['mac-address'] !== undefined) {
    return res.status(400).json({ error: 'An IPv6 binding is matched by the client DUID, not a MAC address.' });
  }
  const refused = settingsRefusal(params);
  if (refused) return res.status(refused.status).json({ error: refused.error });
  await withDevice(deviceId, res, async (collector) => {
    // No server named: the one whose pool covers the address, not "all",
    // which put IPAM's reservations under another VLAN's server (#683).
    let server = params.server as string | undefined;
    if (protocol === 'ipv4' && !server && typeof params.address === 'string') {
      const [servers, pools] = await Promise.all([collector.getDhcpServers('ipv4'), collector.getDhcpPools('ipv4')]);
      server = dhcpServerFor(params.address, servers as Record<string, unknown>[], pools as Record<string, unknown>[]) ?? undefined;
      if (server) params.server = server;
    }
    await collector.addStaticDhcpLease(params, protocol as 'ipv4' | 'ipv6');
    res.json({ success: true, server: server ?? null });
  });
});

// PUT /api/network-services/dhcp/static-lease/:id?deviceId=X { protocol, address,
// mac-address | duid, server?, comment? } — a static lease edited in place (#665),
// refused if another lease on the server has the address or the MAC.
router.put('/dhcp/static-lease/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = (req.body as { protocol?: unknown })?.protocol;
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  if (!/^\*[0-9A-Fa-f]+$/.test(req.params.id)) return res.status(400).json({ error: 'Not a lease id' });
  const edit = parseLeaseEdit(req.body as Record<string, unknown>, protocol);
  if ('error' in edit) return res.status(400).json({ error: edit.error });
  await withDevice(deviceId, res, async (collector) => {
    const leases = await collector.getDhcpLeases(protocol);
    const conflict = leaseEditConflict(leases, req.params.id, edit, protocol);
    if (conflict) return res.status(409).json({ error: conflict });
    const params = leaseEditParams(leases.find((l) => l['.id'] === req.params.id)!, edit, protocol);
    if (params) await collector.setStaticDhcpLease(params, protocol);
    res.json({ success: true, changed: !!params });
  });
});

// DELETE /api/network-services/dhcp/static-lease/:id?deviceId=X&protocol=X
router.delete('/dhcp/static-lease/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = (req.query.protocol as string) || 'ipv4';
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol required' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeStaticDhcpLease(req.params.id, protocol as 'ipv4' | 'ipv6');
    res.json({ success: true });
  });
});

// POST /api/network-services/dhcp/lease/:id/make-static?deviceId=X&protocol=X —
// a dynamic lease made static, keeping its address, as WinBox's Make Static (#555).
router.post('/dhcp/lease/:id/make-static', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const protocol = (req.query.protocol as string) || 'ipv4';
  if (protocol !== 'ipv4' && protocol !== 'ipv6') return res.status(400).json({ error: 'protocol must be ipv4 or ipv6' });
  if (!/^\*[0-9A-Fa-f]+$/.test(req.params.id)) return res.status(400).json({ error: 'Not a lease id' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.makeDhcpLeaseStatic(req.params.id, protocol);
    res.json({ success: true });
  });
});

// ─── DNS ──────────────────────────────────────────────────────────────────────

// GET /api/network-services/dns?deviceId=X
router.get('/dns', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const [settings, statics, builtinTrust] = await Promise.allSettled([
      collector.getDnsSettings(),
      collector.getDnsStaticEntries(),
      collector.dnsUsesBuiltinTrust(),
    ]);
    res.json({
      settings: settings.status === 'fulfilled' ? settings.value : {},
      statics: statics.status === 'fulfilled' ? statics.value : [],
      dohBuiltinTrust: builtinTrust.status === 'fulfilled' ? builtinTrust.value : null,
    });
  });
});

// PUT /api/network-services/dns?deviceId=X
router.put('/dns', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.use_doh_server !== undefined) {
    const err = dohServerError(body.use_doh_server);
    if (err) return res.status(400).json({ error: err });
  }
  if (body.verify_doh_cert !== undefined && typeof body.verify_doh_cert !== 'boolean') {
    return res.status(400).json({ error: 'verify_doh_cert must be true or false.' });
  }
  await withDevice(deviceId, res, async (collector) => {
    await collector.setDnsSettings(req.body);
    const updated = await collector.getDnsSettings();
    res.json(updated);
  });
});

// POST /api/network-services/dns/flush?deviceId=X
router.post('/dns/flush', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.flushDnsCache();
    res.json({ success: true });
  });
});

// GET /api/network-services/dns/static?deviceId=X
router.get('/dns/static', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const entries = await collector.getDnsStaticEntries();
    res.json(entries);
  });
});

// POST /api/network-services/dns/static?deviceId=X
router.post('/dns/static', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.addDnsStaticEntry(req.body);
    const updated = await collector.getDnsStaticEntries();
    res.json(updated);
  });
});

// PUT /api/network-services/dns/static/:id?deviceId=X
router.put('/dns/static/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.updateDnsStaticEntry(req.params.id, req.body);
    const updated = await collector.getDnsStaticEntries();
    res.json(updated);
  });
});

// DELETE /api/network-services/dns/static/:id?deviceId=X
router.delete('/dns/static/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeDnsStaticEntry(req.params.id);
    res.json({ success: true });
  });
});

// ─── NTP ──────────────────────────────────────────────────────────────────────

// GET /api/network-services/ntp?deviceId=X
router.get('/ntp', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const settings = await collector.getNtpSettings();
    res.json(settings);
  });
});

// PUT /api/network-services/ntp?deviceId=X
router.put('/ntp', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.setNtpSettings(req.body);
    const updated = await collector.getNtpSettings();
    res.json(updated);
  });
});

// ─── WireGuard ────────────────────────────────────────────────────────────────

// GET /api/network-services/wireguard?deviceId=X
router.get('/wireguard', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const [interfaces, peers] = await Promise.allSettled([
      collector.getWireGuardInterfaces(),
      collector.getWireGuardPeers(),
    ]);
    // Which interface and peers carry the manager's own connection, so the
    // page can mark them and not offer to delete or disable them (#205).
    const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
    const tunnel = device ? await readManagementTunnel(device) : null;
    res.json({
      interfaces: interfaces.status === 'fulfilled' ? interfaces.value : [],
      peers: peers.status === 'fulfilled' ? peers.value : [],
      management: tunnel?.interface
        ? { interface: tunnel.interface, interface_id: tunnel.interfaceId, peer_ids: tunnel.peerIds, peer_certain: tunnel.peerCertain,
            manager_ip: tunnel.managerIp, reason: tunnel.reason }
        : null,
    });
  });
});

// WireGuard writes run under Change Guard (outside review P2-8). On top of that,
// the tunnel the manager arrives through is protected (#205): it and every peer
// on it are left alone from here, so any write to them is refused. The page
// shows them read-only.

/**
 * Look up the management tunnel and apply the rule to it. Returns false when
 * the write was refused (the 409 is already sent). A device that can't be read
 * falls back to the ordinary Change Guard checks.
 */
async function tunnelGate(deviceId: number, res: Response, rule: (t: ManagementTunnel) => TunnelVerdict): Promise<boolean> {
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  const tunnel = device ? await readManagementTunnel(device) : null;
  if (!tunnel?.interface) return true;
  const verdict = rule(tunnel);
  if (verdict) {
    res.status(409).json({ lockout: true, reason: `${verdict.refuse} ${tunnel.reason}`, management_tunnel: true });
    return false;
  }
  return true;
}

/**
 * A site-to-site tunnel set up by the WireGuard wizard and locked (#626, Ron):
 * by hand, or because MikroMan reaches the router through it. Its
 * interface and peer are the wizard's to change, and here only the peer's
 * allowed addresses may. Returns false when the write was refused.
 */
async function lockedTunnelGate(deviceId: number, res: Response,
  target: { ifaceIdOrName?: string; peerId?: string; targetIface?: string | null; body?: Record<string, unknown>; remove?: boolean }): Promise<boolean> {
  const rows = await query<{ name: string; locked: boolean; managed_via: Record<string, boolean> | null }>(
    `SELECT name, locked, managed_via FROM wireguard_tunnels WHERE $1 IN (a_device_id, b_device_id)`, [deviceId]).catch(() => []);
  const locked = rows.filter((r) => r.locked || Object.values(r.managed_via ?? {}).some(Boolean));
  if (!locked.length) return true;
  const names = new Map(locked.map((r) => [wgInterface(r.name), r.name]));
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
  if (!device) return true;
  const c = new DeviceCollector(device);
  let read: [Record<string, string>[], Record<string, string>[]];
  try { await c.connect(); read = await Promise.all([c.getWireGuardInterfaces(), c.getWireGuardPeers()]); } catch { return true; } finally { c.disconnect(); }
  const [ifaces, peers] = read;
  const ifaceName = (idOrName: string | null | undefined) => (idOrName ? ifaces.find((i) => i['.id'] === idOrName || i.name === idOrName)?.name ?? idOrName : null);
  const refuse = (tunnel: string, what: string) => {
    res.status(409).json({ error: `${what} is part of the locked site-to-site tunnel ${tunnel}: only its allowed addresses can change. Edit or unlock it under Network Services → Tunnels.` });
    return false;
  };
  const iface = ifaceName(target.ifaceIdOrName);
  if (iface && names.has(iface)) return refuse(names.get(iface)!, `The interface ${iface}`);
  const into = ifaceName(target.targetIface);
  if (!target.peerId && into && names.has(into)) return refuse(names.get(into)!, `The interface ${into}`);
  if (target.peerId) {
    const peer = peers.find((p) => p['.id'] === target.peerId);
    const tunnel = peer ? names.get(peer.interface) : undefined;
    if (!tunnel) return true;
    if (target.remove) return refuse(tunnel, 'This peer');
    const changed = Object.entries(target.body ?? {}).filter(([k, v]) => k !== '.id' && k !== 'allowed-address' && String(v ?? '') !== (peer![k] ?? ''));
    if (changed.length) return refuse(tunnel, 'This peer');
  }
  return true;
}

const bodyIface = (req: Request): string | null => {
  const v = (req.body as { interface?: unknown } | undefined)?.interface;
  return v === undefined || v === null || v === '' ? null : String(v);
};

// POST /api/network-services/wireguard?deviceId=X — add interface
router.post('/wireguard', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withGuardedChange(deviceId, req, res, { kind: 'wireguard.add', summary: 'Add WireGuard interface' },
    async (c) => { await c.addWireGuardInterface(req.body); return { success: true }; });
});

// PUT /api/network-services/wireguard/toggle — enable/disable (must be before /:id)
router.put('/wireguard/toggle', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { interfaceId, disabled } = req.body;
  if (!interfaceId) return res.status(400).json({ error: 'interfaceId is required' });
  if (typeof disabled !== 'boolean') return res.status(400).json({ error: 'disabled (boolean) is required' });
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { ifaceIdOrName: String(interfaceId) }))) return;
  if (!await lockedTunnelGate(deviceId, res, { ifaceIdOrName: String(interfaceId) })) return;
  await withGuardedChange(deviceId, req, res,
    { kind: 'wireguard.toggle', summary: `${disabled ? 'Disable' : 'Enable'} WireGuard interface`,
      change: { kind: 'interface.disable', name: String(interfaceId), disabled } },
    async (c) => { await c.setWireGuardInterfaceDisabled(interfaceId, disabled); return { success: true }; });
});

// PUT /api/network-services/wireguard/:id?deviceId=X — update interface
router.put('/wireguard/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { ifaceIdOrName: req.params.id }))) return;
  if (!await lockedTunnelGate(deviceId, res, { ifaceIdOrName: req.params.id })) return;
  await withGuardedChange(deviceId, req, res,
    { kind: 'wireguard.set', summary: 'Edit WireGuard interface',
      change: { kind: 'path-object.change', name: String(req.body?.name ?? req.params.id), what: 'Changing this WireGuard interface' } },
    async (c) => { await c.updateWireGuardInterface(req.params.id, req.body); return { success: true }; });
});

// DELETE /api/network-services/wireguard/:id?deviceId=X — delete interface
router.delete('/wireguard/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { ifaceIdOrName: req.params.id }))) return;
  if (!await lockedTunnelGate(deviceId, res, { ifaceIdOrName: req.params.id })) return;
  await withGuardedChange(deviceId, req, res,
    // For reachability, a deleted tunnel is a disabled one.
    { kind: 'wireguard.remove', summary: 'Delete WireGuard interface',
      change: { kind: 'interface.disable', name: req.params.id, disabled: true } },
    async (c) => { await c.removeWireGuardInterface(req.params.id); return { success: true }; });
});

// Peers change what the tunnel carries; a peer on the manager's tunnel is flagged.
const peerChange = (req: Request): PlannedChange | undefined => {
  const iface = bodyIface(req);
  return iface ? { kind: 'path-object.change', name: iface, what: 'Changing a WireGuard peer' } : undefined;
};

// POST /api/network-services/wireguard/peer?deviceId=X — add peer
router.post('/wireguard/peer', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { targetIface: bodyIface(req) }))) return;
  if (!await lockedTunnelGate(deviceId, res, { targetIface: bodyIface(req) })) return;
  await withGuardedChange(deviceId, req, res, { kind: 'wireguard.peer.add', summary: 'Add WireGuard peer', change: peerChange(req) },
    async (c) => { await c.addWireGuardPeer(req.body); return { success: true }; });
});

// PUT /api/network-services/wireguard/peer/:id?deviceId=X — update peer
router.put('/wireguard/peer/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { peerId: req.params.id, targetIface: bodyIface(req) }))) return;
  if (!await lockedTunnelGate(deviceId, res, { peerId: req.params.id, body: req.body as Record<string, unknown> })) return;
  await withGuardedChange(deviceId, req, res, { kind: 'wireguard.peer.set', summary: 'Edit WireGuard peer', change: peerChange(req) },
    async (c) => { await c.updateWireGuardPeer(req.params.id, req.body); return { success: true }; });
});

// DELETE /api/network-services/wireguard/peer/:id?deviceId=X — delete peer
router.delete('/wireguard/peer/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  if (!await tunnelGate(deviceId, res, (t) => tunnelWriteRule(t, { peerId: req.params.id }))) return;
  if (!await lockedTunnelGate(deviceId, res, { peerId: req.params.id, remove: true })) return;
  // tunnelGate above already refuses this when it's confident the peer carries
  // the manager's own tunnel; no requireProtection here, so a delete it's sure
  // is unrelated still goes through even with Change Guard off or unable to arm.
  await withGuardedChange(deviceId, req, res, { kind: 'wireguard.peer.remove', summary: 'Delete WireGuard peer' },
    async (c) => { await c.removeWireGuardPeer(req.params.id); return { success: true }; });
});

// ─── Back To Home VPN ──────────────────────────────────────────────────────────
// MikroTik's own WireGuard VPN for remote access (ARM/ARM64/TILE boards only,
// RouterOS 7.12+). It lives under /ip/cloud — a different menu from
// /interface/wireguard, so it can't carry the manager's own management tunnel
// and doesn't need the tunnelGate() checks WireGuard writes use.

// GET /api/network-services/back-to-home?deviceId=X
router.get('/back-to-home', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const [status, users, peers] = await Promise.allSettled([
      collector.getBackToHomeStatus(),
      collector.getBackToHomeUsers(),
      collector.getWireGuardPeers(),
    ]);
    // Each user is a real WireGuard peer under the hood, carrying the live
    // traffic figures RouterOS tracks there, not on the /ip/cloud record
    // itself — matched by public key, the one field both sides share.
    const peerByKey = new Map(
      (peers.status === 'fulfilled' ? peers.value : [])
        .filter((p) => p['interface'] === 'back-to-home-vpn')
        .map((p) => [p['public-key'], p]),
    );
    const userList = (users.status === 'fulfilled' ? users.value : []).map((u) => {
      const peer = peerByKey.get(u['public-key']);
      return peer ? { ...u, tx: peer['tx'], rx: peer['rx'], 'last-handshake': peer['last-handshake'] } : u;
    });
    res.json({
      status: status.status === 'fulfilled' ? status.value : null,
      users: userList,
    });
  });
});

// GET /api/network-services/back-to-home/user/:id/config?deviceId=X — WireGuard
// client config + QR for one user. Carries a private key embedded in plain
// text (not just under a `private-key` field), so the generic secret masker
// can't catch it — gated explicitly instead of relying on that.
router.get('/back-to-home/user/:id/config', async (req, res) => {
  if (!canSeeDeviceSecrets(req.user)) return res.status(403).json({ error: 'Not allowed to view device secrets' });
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const config = await collector.getBackToHomeClientConfig(req.params.id);
    if (!config) return res.status(404).json({ error: 'No client config for this user' });
    res.json(config);
  });
});

// PUT /api/network-services/back-to-home/toggle — enable/disable
router.put('/back-to-home/toggle', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { enabled, confirm_wipe } = req.body as { enabled?: unknown; confirm_wipe?: unknown };
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });
  if (enabled) {
    const device = await queryOne<{ model: string | null; architecture: string | null; ros_version: string | null }>(
      `SELECT model, architecture, ros_version FROM devices WHERE id = $1`, [deviceId]);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    const incompatible = backToHomeIncompatibility(device.model, device.architecture, device.ros_version);
    if (incompatible) return res.status(400).json({ error: incompatible });
  }
  if (!enabled && confirm_wipe !== true) {
    // The page's own confirm() dialog says this already, but that's the
    // browser, not the server: a direct API call (curl, a script, a future
    // automation) could otherwise disable this with no acknowledgment at all
    // that every user below is about to be revoked and have its key deleted.
    const userCount = await withDevice(deviceId, res, async (c) => (await c.getBackToHomeUsers()).length);
    if (userCount === undefined) return; // device not found; withDevice already answered
    if (userCount > 0) {
      return res.status(409).json({
        confirm_wipe_required: true,
        error: `Disabling Back To Home revokes and deletes the key for ${userCount} user${userCount === 1 ? '' : 's'} immediately. Resend with confirm_wipe: true to proceed.`,
      });
    }
  }
  await withGuardedChange(deviceId, req, res,
    { kind: 'back-to-home.toggle', summary: `${enabled ? 'Enable' : 'Disable'} Back To Home VPN`,
      change: { kind: 'path-object.change', name: 'back-to-home-vpn', what: enabled ? 'Enabling Back To Home VPN' : 'Disabling Back To Home VPN (revokes every user)' } },
    async (c) => { await c.setBackToHomeEnabled(enabled); return { success: true }; });
});

// A Back To Home user is a peer on /ip/cloud's own tunnel, never the one the
// manager reaches the device through (the toggle route above is the only
// genuinely risky one — it can wipe every user's key). Adding, editing or
// removing one user plainly can't cut the manager off, so unlike the toggle
// these go through withDevice, same as Syslog/DNS/NTP's equally non-risky
// writes just below — not withGuardedChange, whose snapshot-and-verify
// round trip was adding seconds of silent wait to a one-field change with
// nothing real to protect against. The router-level deviceWriteLock above
// still serializes these like every other write here.

// POST /api/network-services/back-to-home/user?deviceId=X — add user
router.post('/back-to-home/user', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (c) => { await c.addBackToHomeUser(req.body); res.json({ success: true }); });
});

// PUT /api/network-services/back-to-home/user/:id?deviceId=X — update user
router.put('/back-to-home/user/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (c) => { await c.updateBackToHomeUser(req.params.id, req.body); res.json({ success: true }); });
});

// DELETE /api/network-services/back-to-home/user/:id?deviceId=X — remove user
router.delete('/back-to-home/user/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (c) => { await c.removeBackToHomeUser(req.params.id); res.json({ success: true }); });
});

// ─── Syslog ───────────────────────────────────────────────────────────────────

// GET /api/network-services/syslog?deviceId=X
router.get('/syslog', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    const [actions, rules] = await Promise.allSettled([
      collector.getSyslogActions(),
      collector.getSyslogRules(),
    ]);
    res.json({
      actions: actions.status === 'fulfilled' ? actions.value : [],
      rules: rules.status === 'fulfilled' ? rules.value : [],
    });
  });
});

// POST /api/network-services/syslog/action?deviceId=X
router.post('/syslog/action', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.addSyslogAction(req.body);
    const updated = await collector.getSyslogActions();
    res.json(updated);
  });
});

// PUT /api/network-services/syslog/action/:id?deviceId=X
router.put('/syslog/action/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.updateSyslogAction(req.params.id, req.body);
    const updated = await collector.getSyslogActions();
    res.json(updated);
  });
});

// DELETE /api/network-services/syslog/action/:id?deviceId=X
router.delete('/syslog/action/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeSyslogAction(req.params.id);
    res.json({ success: true });
  });
});

// PUT /api/network-services/syslog/rule/toggle?deviceId=X — must be before /:id
router.put('/syslog/rule/toggle', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { ruleId, disabled } = req.body;
  if (!ruleId) return res.status(400).json({ error: 'ruleId is required' });
  if (typeof disabled !== 'boolean') return res.status(400).json({ error: 'disabled (boolean) is required' });
  await withDevice(deviceId, res, async (collector) => {
    await collector.toggleSyslogRule(ruleId, disabled);
    res.json({ success: true });
  });
});

// POST /api/network-services/syslog/rule?deviceId=X
router.post('/syslog/rule', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.addSyslogRule(req.body);
    const updated = await collector.getSyslogRules();
    res.json(updated);
  });
});

// PUT /api/network-services/syslog/rule/:id?deviceId=X
router.put('/syslog/rule/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.updateSyslogRule(req.params.id, req.body);
    const updated = await collector.getSyslogRules();
    res.json(updated);
  });
});

// DELETE /api/network-services/syslog/rule/:id?deviceId=X
router.delete('/syslog/rule/:id', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  await withDevice(deviceId, res, async (collector) => {
    await collector.removeSyslogRule(req.params.id);
    res.json({ success: true });
  });
});

// ─── NetFlow / Traffic Flow ───────────────────────────────────────────────────

async function getNetflowAppSettings(): Promise<{
  address: string; port: number; version: string; activeTimeout: string; inactiveTimeout: string;
}> {
  const rows = await query<{ key: string; value: unknown }>(
    `SELECT key, value FROM app_settings
     WHERE key IN ('netflow_collector_address', 'netflow_collector_port', 'netflow_version',
                   'netflow_active_timeout', 'netflow_inactive_timeout')`
  );
  const map: Record<string, unknown> = {};
  for (const row of rows) map[row.key] = row.value;
  return {
    address: String(map['netflow_collector_address'] || ''),
    port: Number(map['netflow_collector_port']) || 2055,
    version: String(map['netflow_version'] || '9'),
    activeTimeout: String(map['netflow_active_timeout'] || '1m'),
    inactiveTimeout: String(map['netflow_inactive_timeout'] || '15s'),
  };
}

function targetMatchesCollector(
  targets: Record<string, string>[],
  collector: { address: string; port: number }
): boolean {
  return targets.some(
    (t) => t['dst-address'] === collector.address && Number(t['port']) === collector.port && t['disabled'] !== 'true'
  );
}

// GET /api/network-services/netflow/fleet — traffic-flow state for all online devices
router.get('/netflow/fleet', async (req, res) => {
  const settings = await getNetflowAppSettings();
  const stats = netflowCollector.getStats();
  const statsByDevice = new Map(stats.exporters.map((e) => [e.deviceId, e]));
  const siteFilter = siteScopeDevices(activeSite(req));
  const devices = await query<DeviceRow>(
    `SELECT * FROM devices WHERE status = 'online' AND NOT ssh_only
       ${siteFilter ? `AND ${siteFilter}` : ''} ORDER BY name`
  );
  // The device's traffic-flow settings, cached (#302): this page used to read
  // them from every device every 10 seconds. Flow counts are live, from the
  // collector, as before. A change made here refreshes the device's entry.
  const live = await liveForDevices('traffic-flow', devices, async (c) => {
    const [tfSettings, targets] = await Promise.all([c.getTrafficFlowSettings(), c.getTrafficFlowTargets()]);
    return { tfSettings, targets };
  }, { maxAgeMs: SERVICES_MAX_AGE_MS, refresh: req.query.refresh === '1', waitMs: 3000 });

  res.json({
    collector: { ...settings, listening: stats.listening },
    devices: devices.map((device) => {
      const e = live.get(device.id)!;
      const exporterStats = statsByDevice.get(device.id);
      const base = { id: device.id, name: device.name, ip_address: device.ip_address, fetched_at: e.fetchedAt, refreshing: e.refreshing,
        flows_received: exporterStats?.flows || 0, last_flow_at: exporterStats?.lastSeen || null,
        clock_offset_sec: exporterStats?.clockOffsetSec ?? null,
        sessions: (device as DeviceRow & { netflow_sessions?: boolean }).netflow_sessions === true };
      if (!e.data) {
        return { ...base, enabled: null, interfaces: '', targets: [], target_matches_collector: false, ...(e.error ? { error: e.error } : {}) };
      }
      const { tfSettings, targets } = e.data as { tfSettings: Record<string, string> | null; targets: Record<string, string>[] };
      return {
        ...base,
        enabled: tfSettings?.['enabled'] === 'true' || tfSettings?.['enabled'] === 'yes',
        interfaces: tfSettings?.['interfaces'] || '',
        targets: targets.map((t) => ({
          id: t['.id'], dst_address: t['dst-address'], port: Number(t['port']) || 0,
          version: t['version'] || '', disabled: t['disabled'] === 'true',
        })),
        target_matches_collector: targetMatchesCollector(targets, settings),
      };
    }),
  });
});

// GET /api/network-services/netflow?deviceId=X — single device traffic-flow state
router.get('/netflow', async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const settings = await getNetflowAppSettings();
  await withDevice(deviceId, res, async (collector) => {
    const [tfSettings, targets] = await Promise.all([
      collector.getTrafficFlowSettings(),
      collector.getTrafficFlowTargets(),
    ]);
    res.json({
      settings: tfSettings,
      targets,
      target_matches_collector: targetMatchesCollector(targets, settings),
    });
  });
});

// PUT /api/network-services/netflow?deviceId=X — body { enabled: boolean }
// Enable: upsert our export target (matched by dst-address + port) and turn
// traffic-flow on. Disable: remove our target; only turn traffic-flow off if
// no other (user-managed) targets remain.
router.put('/netflow', requireWrite, async (req, res) => {
  const deviceId = deviceIdParam(req, res); if (!deviceId) return;
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });

  const settings = await getNetflowAppSettings();
  if (enabled && !settings.address) {
    return res.status(400).json({ error: 'Set the collector address in NetFlow settings before enabling devices' });
  }

  await withDevice(deviceId, res, async (collector) => {
    const targets = await collector.getTrafficFlowTargets();
    const ours = targets.find(
      (t) => t['dst-address'] === settings.address && Number(t['port']) === settings.port
    );

    if (enabled) {
      const targetParams: Record<string, string> = {
        'dst-address': settings.address,
        port: String(settings.port),
        version: settings.version === 'ipfix' ? 'ipfix' : '9',
      };
      if (settings.version !== 'ipfix') {
        // Re-send templates frequently so the collector can decode data
        // promptly after a backend restart clears its template cache.
        targetParams['v9-template-refresh'] = '20';
        targetParams['v9-template-timeout'] = '1m';
      }
      if (ours) {
        await collector.updateTrafficFlowTarget(ours['.id'], targetParams);
      } else {
        await collector.addTrafficFlowTarget(targetParams);
      }
      await collector.setTrafficFlowSettings({
        enabled: 'yes',
        interfaces: 'all',
        'active-flow-timeout': settings.activeTimeout,
        'inactive-flow-timeout': settings.inactiveTimeout,
      });
    } else {
      if (ours) await collector.removeTrafficFlowTarget(ours['.id']);
      const remaining = (await collector.getTrafficFlowTargets()).filter((t) => t['.id'] !== ours?.['.id']);
      if (remaining.length === 0) {
        await collector.setTrafficFlowSettings({ enabled: 'no' });
      }
    }

    const [tfSettings, updatedTargets] = await Promise.all([
      collector.getTrafficFlowSettings(),
      collector.getTrafficFlowTargets(),
    ]);
    res.json({
      settings: tfSettings,
      targets: updatedTargets,
      target_matches_collector: targetMatchesCollector(updatedTargets, settings),
    });
  });
});

export default router;
