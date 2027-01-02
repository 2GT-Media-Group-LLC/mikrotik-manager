import { antennaAlignment } from './services/AntennaAlignmentService';
import { clientIpBehindProxy } from './utils/clientIp';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import { Client as SshClient } from 'ssh2';
import { resolveAuth, type SshExecDevice } from './services/sshExec';
import type { ClientChannel } from 'ssh2';
import dotenv from 'dotenv';

dotenv.config();

import { pool, queryOne, query } from './config/database';
import { parseTrustedProxies } from './config/trustedProxies';
import { initOuiDatabase } from './utils/oui';
import { startAsnDatabase } from './utils/asnDatabase';
import { readyLimiterRedis, redis, waitForRedis } from './config/redis';
import { runMigrations } from './db/migrate';
import { checkOidcEnvAtStart } from './services/oidc/oidcConfig';
import { buildEventIndexes } from './db/eventIndexes';
import { startServerHealth } from './services/serverHealth';
import { maintainSessions, stopConversion } from './services/netflow/sessionPartitions';
import { startProxyBackfillsInBackground } from './services/ProxyBackfillService';
import { errorHandler } from './middleware/errorHandler';
import { PollerService } from './services/PollerService';
import { POLLER_ROLE } from './services/pollerRole';
import { setSharedPollerService } from './services/pollerRef';
import {
  setBulkAddPollerService,
  startBulkAddWorker,
  stopBulkAddWorker,
} from './services/DeviceBulkAddWorker';
import { startSshKeyFleetWorker, stopSshKeyFleetWorker } from './services/SshKeyFleetWorker';
import sshKeysRoutes from './routes/sshKeys';
import commandTemplatesRoutes from './routes/commandTemplates';
import commandSecretsRoutes from './routes/commandSecrets';
import { convertConfigTemplates } from './services/convertConfigTemplates';
import { netflowCollector } from './services/netflow/NetflowCollector';
import { verifyToken, highestRole, requestUserId, type AuthPayload } from './middleware/auth';
import { roleOnDevice } from './utils/siteAccess';
import { attachTorch, TORCH_ROLES } from './services/torch';
import { validateSession, onAccessChange } from './utils/sessionState';
import { verifyDeviceIdentity } from './services/identityPins';
import { RouterOSClient } from './services/mikrotik/RouterOSClient';
import { rateLimitRedis } from './middleware/rateLimitRedis';
import { initSecrets, confirmEncryptionKey } from './utils/secrets';
import { countUnreadable, reencryptAll, sealPlaintextSecrets } from './services/encryptedData';
import { reconcileStaleGuards } from './services/changeGuard/ChangeGuard';
import { recoverPendingPasswords } from './services/devicePassword';
import { startTelemetry } from './services/telemetry';
import { corsMiddlewareOptions, socketIoCorsOptions } from './utils/corsOrigins';

import authRoutes from './routes/auth';
import timeFormatRoutes from './routes/timeFormat';
import oidcRoutes from './routes/oidc';
import displayRoutes from './routes/displays';
import auditLogRoutes from './routes/auditLog';
import tagsRoutes from './routes/tags';
import maintenanceWindowsRoutes from './routes/maintenanceWindows';
import devicesRoutes, { setPollerService as setDevicesPoller } from './routes/devices';
import clientsRoutes, { setPollerService as setClientsPoller } from './routes/clients';
import eventsRoutes from './routes/events';
import sessionsRoutes from './routes/sessions';
import proxyRoutes from './routes/proxy';
import backupsRoutes from './routes/backups';
import guestWifiRoutes from './routes/guestWifi';
import firmwareRoutes from './routes/firmware';
import firmwareMirrorRoutes from './routes/firmwareMirror';
import { startMirrorScheduler } from './services/firmwareMirror';
import automationRoutes from './routes/automation';
import { reportService } from './services/ReportService';
import { commandScheduler } from './services/CommandScheduler';
import { timedChangeService } from './services/TimedChangeService';
import timedChangesRoutes from './routes/timedChanges';
import { firmwareOrchestrator } from './services/FirmwareOrchestrator';
import { commandRunner } from './services/CommandRunner';
import operationsRoutes from './routes/operations';
import metricsRoutes from './routes/metrics';
import monitorRoutes from './routes/monitors';
import { pingMonitor } from './services/PingMonitor';
import topologyRoutes, { setPollerService as setTopologyPoller } from './routes/topology';
import settingsRoutes from './routes/settings';
import certRoutes from './routes/cert';
import searchRoutes from './routes/search';
import switchesRoutes from './routes/switches';
import routersRoutes from './routes/routers';
import alertsRoutes, { ensureDefaultRules } from './routes/alerts';
import configTemplatesRoutes from './routes/configTemplates';
import configHistoryRoutes from './routes/configHistory';
import wirelessRoutes from './routes/wireless';
import networkServicesRoutes from './routes/networkServices';
import userManagerRoutes from './routes/userManager';
import trafficAnalyticsRoutes from './routes/trafficAnalytics';
import dnsSourceRoutes from './routes/dnsSources';
import { dnsLogService } from './services/dns/DnsLogService';
import credentialPresetsRoutes from './routes/credentialPresets';
import jumpHostsRoutes from './routes/jumpHosts';
import commandRoutes from './routes/commands';
import systemRoutes, { setPollerService as setSystemPoller } from './routes/system';
import sitesRoutes from './routes/sites';
import siteGroupsRoutes from './routes/siteGroups';
import supportFilesRoutes from './routes/supportFiles';
import romonRoutes from './routes/romon';
import clientIpSourcesRoutes from './routes/clientIpSources';
import unifiRoutes from './routes/unifi';
import certificatesRoutes from './routes/certificates';
import routingRoutes from './routes/routing';
import platformBackupRoutes from './routes/platformBackup';
import deviceCertsRoutes from './routes/deviceCerts';
import { verifyManagedCertificate, adoptCaCertificate } from './services/deviceCa';
import { APP_VERSION, isRestoring } from './services/platformBackup/service';
import { backupBeforeUpgrade, recordUpgradeBackup } from './services/platformBackup/upgrade';
import cveRoutes from './routes/cves';
import mcpRoutes, { mcpMetadataRoutes } from './routes/mcp';
import reviewRoutes from './routes/review';
import aiConnectionsRoutes from './routes/aiConnections';
import tunnelsRoutes from './routes/tunnels';
import ipsecTunnelsRoutes from './routes/ipsecTunnels';
import wireguardTunnelsRoutes from './routes/wireguardTunnels';
import remoteSitesRoutes from './routes/remoteSites';
import zerotierRoutes from './routes/zerotier';
import wanFailoverRoutes from './routes/wanFailover';
import clientIsolationRoutes from './routes/clientIsolation';
import geoListRoutes from './routes/geoLists';
import gatewayRoutes from './routes/gateways';
import floorPlanRoutes from './routes/floorPlans';
import { resyncStaleLists, sweepRemovals } from './services/geoLists';
import sharedListRoutes from './routes/sharedLists';
import { sweepSharedLists } from './services/sharedLists';
import siteWifiRoutes from './routes/siteWifi';
import siteVlanRoutes from './routes/siteVlans';
import vrfRoutes from './routes/vrf';
import reverseProxyRoutes from './routes/reverseProxy';
import firewallBansRoutes from './routes/firewallBans';
import mlagRoutes from './routes/mlag';
import portTagsRoutes from './routes/portTags';
import vlanColorsRoutes from './routes/vlanColors';
import bridgeColorsRoutes from './routes/bridgeColors';
import ipamRoutes from './routes/ipam';
import adoptionRoutes, { setPollerService as setAdoptionPoller } from './routes/adoption';
import { siteContext } from './middleware/site';
import { changePreview } from './middleware/changePreview';
import { auditMiddleware } from './middleware/auditMiddleware';
import { sshHostCheck, explainSshError } from './services/sshHostCheck';
import { openForwardedChannel, sshRoute, routeOf } from './services/jumpHosts';

// ─── Secret hygiene ───────────────────────────────────────────────────────────
// Self-healing: if JWT_SECRET / ENCRYPTION_KEY aren't set to strong values, we
// auto-generate strong ones and persist them, so a deployment is never left on
// the public repo defaults and never breaks on upgrade. See utils/secrets.ts.
function provisionSecrets(): void {
  const info = initSecrets();
  const sourceLine = `secrets: jwt=${info.jwtSource}, encryption=${info.encSource}`;
  if (info.jwtSource === 'generated' || info.encSource === 'generated') {
    console.log(`[secrets] auto-generated strong secret(s) (${sourceLine})`);
  } else {
    console.log(`[secrets] ${sourceLine}`);
  }
  if (info.envJwtIgnored) {
    console.warn(
      '[secrets] JWT_SECRET in the environment is a placeholder or shorter than 32 characters, ' +
      'so it is ignored and a generated secret is used instead. Remove it from .env or set a long random value.'
    );
  }
  if (info.ephemeral) {
    console.error(
      '[secrets] WARNING: generated secrets could not be persisted (SECRETS_DIR not writable). ' +
      'They will change on restart — users will be logged out and credentials written now may not ' +
      'decrypt later. Mount a writable volume at SECRETS_DIR (default /app/data) or set JWT_SECRET/ENCRYPTION_KEY.'
    );
  }
}

// Every API-SSL connection checks the device's certificate against the one it
// presented first, before sending the login (outside review P1-4); a device
// carrying a certificate from the manager's CA must also present one the CA
// signed (#200).
RouterOSClient.tlsVerifier = async (host, port, fingerprint, raw, jumpHostId) => {
  // First, take up a certificate the CA issued that isn't on record (after
  // restoring an older platform backup), so it isn't reported as a change.
  await adoptCaCertificate(host, port, raw, jumpHostId).catch((e) => console.error('[device-ca] adopt check failed:', (e as Error).message));
  await verifyDeviceIdentity('api-tls', host, port, fingerprint, jumpHostId);
  await verifyManagedCertificate(host, port, raw, jumpHostId);
};
// Devices behind a jump host are reached through a channel it opens.
RouterOSClient.channelOpener = openForwardedChannel;

const app = express();
// Compose's nginx sits exactly one hop in front, so the historical behaviour
// trusts one hop. Behind a multi-hop proxy chain, name the proxies with
// BACKEND_TRUSTED_PROXIES and only they may set the client address and scheme.
// Parsing throws on a malformed entry, so a typo cannot silently widen what the
// API believes.
const trustedProxies = parseTrustedProxies(process.env.BACKEND_TRUSTED_PROXIES);
app.set(
  'trust proxy',
  trustedProxies.enabled ? (address: string) => trustedProxies.matches(address) : 1
);

// Express uses the same trust rule for req.ip and req.secure; the Socket.IO
// namespaces resolve their client address through this helper so the audit log
// and rate limits agree with the HTTP side.
function resolveClientIp(
  forwardedFor: string | string[] | undefined,
  peer: string | undefined
): string {
  return trustedProxies.enabled
    ? trustedProxies.clientIp(forwardedFor, peer)
    : clientIpBehindProxy(forwardedFor, peer);
}
// Express 5 parses query strings with Node's simple parser; keep the qs
// parser Express 4 used, so `ids[]=1&ids[]=2` (axios' array form) and nested
// keys still arrive as arrays and objects.
app.set('query parser', 'extended');
const httpServer = createServer(app);
const PORT = parseInt(process.env.PORT || '3001', 10);

// ─── Socket.io ────────────────────────────────────────────────────────────────
const io = new SocketServer(httpServer, {
  cors: socketIoCorsOptions(),
  path: '/socket.io',
});

// The default namespace broadcasts fleet-activity events (device/client/event
// updates); require a valid JWT so unauthenticated clients can't subscribe.
/**
 * A socket's session as the account stands now, or null. Checked when the
 * socket connects and again every minute, so an expired, logged-out, demoted
 * or deleted session is disconnected instead of streaming on (P2-1).
 */
async function socketSession(token: string | undefined): Promise<AuthPayload | null> {
  if (!token) return null;
  try {
    const user = await validateSession(verifyToken(token));
    // A site-scoped account's socket carries its highest site role; opening a
    // shell then checks its role in that device's site (P1-7).
    if (user?.siteRoles) user.role = highestRole(Object.values(user.siteRoles));
    return user;
  } catch {
    return null;
  }
}

/** The live-update rooms an account belongs in: 'fleet', or one per site (P1-7). */
function socketRooms(user: AuthPayload): string[] {
  return user.siteRoles ? Object.keys(user.siteRoles).sort().map((id) => `site:${id}`) : ['fleet'];
}

io.use((socket, next) => {
  const token = (socket.handshake.auth as { token?: string })?.token;
  void socketSession(token).then((user) => {
    if (!user) return next(new Error('Invalid or expired token'));
    // A session that must change the default password gets nothing else.
    if (user.mustChangePassword) return next(new Error('Change the default password first'));
    // Live updates carry device details a topology viewer doesn't see (D85); its map refreshes on a timer.
    if (user.topologyOnly) return next(new Error('Not for topology viewers'));
    socket.data.user = user;
    socket.data.token = token;
    next();
  });
});

io.on('connection', (socket) => {
  console.log(`Socket connected: ${socket.id}`);
  // Device updates are sent to 'fleet' and to the device's site room only, so
  // a site-scoped account hears nothing about other sites (P1-7).
  const rooms = socketRooms(socket.data.user as AuthPayload);
  socket.data.rooms = rooms.join(',');
  void socket.join(rooms);
  socket.on('disconnect', () => {
    console.log(`Socket disconnected: ${socket.id}`);
  });
});

// ─── Torch namespace (#416) ────────────────────────────────────────────────────
const torchNs = attachTorch(io, {
  socketSession,
  roleOnDevice,
  clientIp: (socket) => resolveClientIp(socket.handshake.headers['x-forwarded-for'], socket.handshake.address),
});

// ─── SSH Terminal namespace ────────────────────────────────────────────────────
const terminalNs = io.of('/terminal');

// Roles allowed to open an interactive device shell. The stored SSH account is
// the router's admin and a shell bypasses Change Guard, previews and the audit
// of each change, so only admins get one (#411); operators keep the guarded
// edits and bulk commands.
const TERMINAL_ROLES = new Set(['admin']);

// Per-user rate limit on shell starts (in-memory; sliding window).
const TERMINAL_START_LIMIT = 5;
const TERMINAL_START_WINDOW_MS = 60_000;
const terminalStartHistory = new Map<number, number[]>();

function terminalStartAllowed(userId: number): boolean {
  const now = Date.now();
  const recent = (terminalStartHistory.get(userId) ?? []).filter(
    (t) => now - t < TERMINAL_START_WINDOW_MS
  );
  if (recent.length >= TERMINAL_START_LIMIT) {
    terminalStartHistory.set(userId, recent);
    return false;
  }
  recent.push(now);
  terminalStartHistory.set(userId, recent);
  return true;
}

function auditTerminal(user: AuthPayload, ip: string, summary: string, deviceId?: number): void {
  query(
    `INSERT INTO audit_log (user_id, username, method, path, entity_type, entity_id, summary, ip_address, status_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [user.userId, user.username, 'SSH', '/terminal', 'device', deviceId ?? null, summary, ip, 200]
  ).catch(() => {});
}

terminalNs.use((socket, next) => {
  const token = (socket.handshake.auth as { token?: string })?.token;
  void socketSession(token).then((user) => {
    if (!user) return next(new Error('Invalid or expired token'));
    if (user.mustChangePassword) return next(new Error('Change the default password first'));
    if (!TERMINAL_ROLES.has(user.role)) {
      return next(new Error('Console access denied for this role'));
    }
    socket.data.user = user;
    socket.data.token = token;
    next();
  });
});

// Re-check every open socket's session once a minute. Sockets used to keep the
// payload they connected with, so a terminal stayed open after its session had
// expired, been logged out or lost its role.
//
// An open shell or Torch is also checked against the device it's on: a
// role taken away in that site, or the device moved to a site the account
// can't use, closes it even while the account keeps access elsewhere.
const SOCKET_RECHECK_MS = 60_000;
async function checkSocket(socket: import('socket.io').Socket, allowed?: Set<string>): Promise<void> {
  const user = await socketSession(socket.data.token as string | undefined);
  // Site access changed: reconnecting puts the socket in the right rooms.
  const roomsChanged = !allowed && !!user && socketRooms(user).join(',') !== socket.data.rooms;
  if (!user || user.mustChangePassword || roomsChanged || (allowed && !allowed.has(user.role))) {
    socket.emit('error', 'Your session has ended. Please sign in again.');
    socket.disconnect(true);
    return;
  }
  const deviceId = socket.data.activeDeviceId as number | undefined;
  if (allowed && deviceId != null) {
    const role = await roleOnDevice(user, deviceId);
    if (!role || !allowed.has(role)) {
      socket.emit('error', 'You no longer have access to this device, so the session was closed.');
      socket.disconnect(true);
      return;
    }
  }
  socket.data.user = user;
}
function recheckSockets(userId: number | null): void {
  const mine = (s: import('socket.io').Socket) => userId === null || (s.data.user as AuthPayload | undefined)?.userId === userId;
  for (const s of io.sockets.sockets.values()) if (mine(s)) checkSocket(s).catch(() => {});
  for (const s of terminalNs.sockets.values()) if (mine(s)) checkSocket(s, TERMINAL_ROLES).catch(() => {});
  for (const s of torchNs.sockets.values()) if (mine(s)) checkSocket(s, TORCH_ROLES).catch(() => {});
}
setInterval(() => recheckSockets(null), SOCKET_RECHECK_MS).unref();
// When an account's roles change, its open sockets are checked straight away
// (after the change has been written).
onAccessChange((userId) => { setTimeout(() => recheckSockets(userId), 250).unref(); });

terminalNs.on('connection', (socket) => {
  let sshClient: SshClient | null = null;
  let shellStream: ClientChannel | null = null;
  const user = socket.data.user as AuthPayload;
  // The user's address, not nginx's (P2-33).
  const clientIp = resolveClientIp(socket.handshake.headers['x-forwarded-for'], socket.handshake.address);

  socket.on('start', async (payload: { deviceId: number; cols?: number; rows?: number }) => {
    const { deviceId, cols = 80, rows = 24 } = payload;
    try {
      // Re-check the session and role as they are now, right before opening a
      // shell, not as they were when the socket connected (P2-1).
      const current = await socketSession(socket.data.token as string | undefined);
      if (!current || !TERMINAL_ROLES.has(current.role)) {
        socket.emit('error', current ? 'Console access denied for this role' : 'Your session has ended. Please sign in again.');
        return;
      }
      if (!terminalStartAllowed(user.userId)) {
        auditTerminal(user, clientIp, `terminal start rate-limited for device ${deviceId}`, deviceId);
        socket.emit('error', 'Too many terminal sessions started. Please wait a moment and try again.');
        return;
      }
      const device = await queryOne<SshExecDevice>(
        `SELECT id, name, ip_address, ssh_port, ssh_username, ssh_password_encrypted,
                api_username, api_password_encrypted, jump_host_id
           FROM devices WHERE id = $1`,
        [deviceId]
      );

      if (!device) { socket.emit('error', 'Device not found'); return; }
      // Its role in this device's site, not just anywhere (P1-7); a device in
      // another site is "not found".
      const roleHere = await roleOnDevice(current, deviceId);
      if (!roleHere) { socket.emit('error', 'Device not found'); return; }
      if (!TERMINAL_ROLES.has(roleHere)) { socket.emit('error', 'Console access denied for this role'); return; }

      // Resolve credentials the same way every other SSH consumer does, so a
      // deployed key works here too. Doing this locally, and looking only at
      // the stored password, is what broke the console once a key replaced the
      // password (#133).
      let auth: Awaited<ReturnType<typeof resolveAuth>>;
      try {
        auth = await resolveAuth(device);
      } catch (e) {
        socket.emit('error',
          `${(e as Error).message}. Add an SSH username and password in device settings, ` +
          `or deploy an SSH key for this device.`);
        return;
      }
      const sshPort = device.ssh_port ?? 22;
      let route: Awaited<ReturnType<typeof sshRoute>>;
      try {
        route = await sshRoute(device, sshPort);
      } catch (e) {
        socket.emit('error', `SSH error: ${(e as Error).message}`);
        return;
      }
      // Closed meanwhile: nothing would end the session, or free the jump host's channel.
      if (socket.disconnected) { route.sock?.destroy(); return; }
      sshClient = new SshClient();

      sshClient.on('ready', () => {
        sshClient!.shell(
          { term: 'xterm-256color', cols, rows },
          (err, stream) => {
            if (err) { socket.emit('error', err.message); return; }
            shellStream = stream;
            socket.data.activeDeviceId = deviceId;
            auditTerminal(user, clientIp, `opened SSH shell on device ${deviceId} (${device.ip_address}) using ${auth.kind} auth`, deviceId);
            socket.emit('ready');

            stream.on('data', (data: Buffer) => {
              socket.emit('data', data.toString('binary'));
            });
            stream.stderr.on('data', (data: Buffer) => {
              socket.emit('data', data.toString('binary'));
            });
            stream.on('close', () => {
              socket.data.activeDeviceId = undefined;
              socket.emit('close');
              sshClient?.end();
            });
          }
        );
      });

      sshClient.on('error', (err) => {
        socket.emit('error', `SSH error: ${explainSshError(err, device.ip_address, sshPort, routeOf(device)).message}`);
      });

      sshClient.connect({
        host: device.ip_address,
        port: sshPort,
        username: auth.username,
        ...auth.auth,
        ...route,
        ...sshHostCheck(device.ip_address, sshPort, routeOf(device)),
        readyTimeout: 10_000,
        algorithms: {
          kex: [
            'ecdh-sha2-nistp256',
            'ecdh-sha2-nistp384',
            'ecdh-sha2-nistp521',
            'diffie-hellman-group-exchange-sha256',
            'diffie-hellman-group14-sha256',
            'diffie-hellman-group14-sha1',
            'diffie-hellman-group1-sha1',
          ],
          serverHostKey: [
            'ssh-rsa',
            'ecdsa-sha2-nistp256',
            'ecdsa-sha2-nistp384',
            'ssh-ed25519',
          ],
        },
      });
    } catch (err) {
      socket.emit('error', `Connection failed: ${(err as Error).message}`);
    }
  });

  socket.on('data', (data: string) => {
    shellStream?.write(data);
  });

  socket.on('resize', ({ cols, rows }: { cols: number; rows: number }) => {
    shellStream?.setWindow(rows, cols, 0, 0);
  });

  socket.on('disconnect', () => {
    shellStream?.end();
    sshClient?.end();
    shellStream = null;
    sshClient = null;
  });
});

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors(corsMiddlewareOptions()));
app.use(compression());
// While a platform backup is being restored the data is being replaced:
// nothing else may read or write it until MikroMan restarts.
app.use('/api', (req, res, next) => {
  if (!isRestoring() || req.path === '/health' || req.path === '/platform-backup/restore/progress') return next();
  res.status(503).json({ error: 'MikroMan is restoring a platform backup and will restart in a moment.', restoring: true });
});
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
// Express 5 leaves req.body undefined when no parser ran (a POST or DELETE
// with no body). Express 4 gave {}, and handlers destructure it.
app.use((req, _res, next) => { if (req.body === undefined) req.body = {}; next(); });

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined'));
}
app.use(auditMiddleware);

// Global backstop rate limit on mutating API requests: per user, or per IP when
// nobody is signed in. Endpoints with stricter needs add their own limiter.
app.use('/api', rateLimitRedis({ windowSec: 60, max: 120, keyPrefix: 'api-global', userOf: requestUserId }));
// Resolve the active site once, before any route reads it (issue #130).
app.use('/api', siteContext);
// "Review changes" (#255): an edit request with X-Preview-Changes runs without applying.
app.use('/api', changePreview);

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/auth/oidc', oidcRoutes);
app.use('/api/auth/display', displayRoutes);
app.use(mcpMetadataRoutes);
app.use('/api/mcp', mcpRoutes);
app.use('/api/review', reviewRoutes);
app.use('/api/ai-connections', aiConnectionsRoutes);
app.use('/api/tunnels', tunnelsRoutes);
app.use('/api/ipsec-tunnels', ipsecTunnelsRoutes);
app.use('/api/wireguard-tunnels', wireguardTunnelsRoutes);
app.use('/api/remote-sites', remoteSitesRoutes);
app.use('/api/zerotier', zerotierRoutes);
app.use('/api/wan-failover', wanFailoverRoutes);
app.use('/api/client-isolation', clientIsolationRoutes);
app.use('/api/geo-lists', geoListRoutes);
app.use('/api/shared-lists', sharedListRoutes);
app.use('/api/gateways', gatewayRoutes);
app.use('/api/floor-plans', floorPlanRoutes);
app.use('/api/site-wifi', siteWifiRoutes);
app.use('/api/site-vlans', siteVlanRoutes);
app.use('/api/vrf', vrfRoutes);
app.use('/api/reverse-proxy', reverseProxyRoutes);
app.use('/api/firewall-bans', firewallBansRoutes);
app.use('/api/mlag', mlagRoutes);
app.use('/api/port-tags', portTagsRoutes);
app.use('/api/vlan-colors', vlanColorsRoutes);
app.use('/api/bridge-colors', bridgeColorsRoutes);
app.use('/api/ipam', ipamRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/auth/time-format', timeFormatRoutes);
app.use('/api/devices', devicesRoutes);
app.use('/api/adoption', adoptionRoutes);
app.use('/api/clients', clientsRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/sessions', sessionsRoutes);
app.use('/api/proxy', proxyRoutes);
app.use('/api/backups', backupsRoutes);
app.use('/api/operations', operationsRoutes);
app.use('/api/guest-wifi', guestWifiRoutes);
// Before /api/firmware, whose router would otherwise see these paths first (#193).
app.use('/api/firmware/mirrors', firmwareMirrorRoutes);
app.use('/api/firmware', firmwareRoutes);
app.use('/api/automation', automationRoutes);
app.use('/api/metrics', metricsRoutes);
app.use('/api/topology', topologyRoutes);
app.use('/api/monitors', monitorRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/cert', certRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/switches', switchesRoutes);
app.use('/api/routers', routersRoutes);
app.use('/api/alerts', alertsRoutes);
app.use('/api/wireless', wirelessRoutes);
app.use('/api/network-services', networkServicesRoutes);
app.use('/api/user-manager', userManagerRoutes);
app.use('/api/traffic', trafficAnalyticsRoutes);
app.use('/api/dns-sources', dnsSourceRoutes);
app.use('/api/credential-presets', credentialPresetsRoutes);
app.use('/api/jump-hosts', jumpHostsRoutes);
app.use('/api/audit-log', auditLogRoutes);
app.use('/api/tags', tagsRoutes);
app.use('/api/maintenance-windows', maintenanceWindowsRoutes);
app.use('/api/config-templates', configTemplatesRoutes);
app.use('/api/config-history', configHistoryRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/commands', commandRoutes);
app.use('/api/timed-changes', timedChangesRoutes);
app.use('/api/sites', sitesRoutes);
app.use('/api/site-groups', siteGroupsRoutes);
app.use('/api/support-files', supportFilesRoutes);
app.use('/api/romon', romonRoutes);
app.use('/api/client-ip-sources', clientIpSourcesRoutes);
app.use('/api/unifi', unifiRoutes);
app.use('/api/ssh-keys', sshKeysRoutes);
app.use('/api/command-templates', commandTemplatesRoutes);
app.use('/api/command-secrets', commandSecretsRoutes);
app.use('/api/certificates', certificatesRoutes);
app.use('/api/routing', routingRoutes);
app.use('/api/platform-backup', platformBackupRoutes);
app.use('/api/device-certs', deviceCertsRoutes);
app.use('/api/security/cves', cveRoutes);

// ─── Error Handler ────────────────────────────────────────────────────────────
app.use(errorHandler);

// ─── Startup ─────────────────────────────────────────────────────────────────
/**
 * POLLER_ROLE=worker (#301): poll workers only, against the shared Redis and
 * Postgres. Live updates go to the API container through Redis; a small
 * health endpoint answers the container healthcheck. Started after the API
 * container is healthy (docker-compose), so the schema is current and the
 * secrets file it made is there to read.
 */
async function startPollWorker(): Promise<void> {
  await waitForRedis();
  const poller = new PollerService();
  setSharedPollerService(poller);
  await poller.start();
  const health = createServer((req, res) => {
    const ok = req.url === '/api/health';
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? { status: 'ok', role: 'worker' } : { error: 'Not found' }));
  });
  health.listen(PORT, () => console.log(`✓ Poll worker running (health on port ${PORT})`));
  const stop = async () => {
    console.log('Shutting down poll worker...');
    health.close();
    await poller.stop();
    await redis.quit().catch(() => {});
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

async function start(): Promise<void> {
  provisionSecrets();

  // SSO settings from OIDC_* variables (#508): an invalid one stops the API at
  // start, as an invalid INITIAL_ADMIN_PASSWORD does, and before the wait for
  // the database so it fails fast. Names only, never values. Poll workers
  // don't sign anyone in, so they don't check.
  checkOidcEnvAtStart(POLLER_ROLE);

  // Wait for DB to be ready
  for (let i = 0; i < 10; i++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (err) {
      if (i === 9) throw err;
      console.log(`Waiting for database... (${i + 1}/10)`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  // A worker container (#301) polls and nothing else: the API container has
  // run the migrations and owns the schedule and every other timer.
  if (POLLER_ROLE === 'worker') {
    await startPollWorker();
    return;
  }

  // An update to a new minor version is backed up before the database changes.
  const upgrade = await backupBeforeUpgrade(APP_VERSION);
  // Run migrations
  await runMigrations();
  await recordUpgradeBackup(APP_VERSION, upgrade).catch((e) => console.warn('[upgrade] recording the update:', (e as Error).message));
  await ensureDefaultRules().catch((e) => console.warn('[startup] default alert rules:', (e as Error).message));
  await convertConfigTemplates().catch((e) => console.warn('[startup] config template conversion:', (e as Error).message));

  // Before anything new is encrypted: is there stored data no known key opens?
  // Then the key was lost, and a freshly generated one must not be saved over
  // the problem (outside review P2-29). Otherwise save any new key and move
  // old ciphertext forward to the current key in the background.
  try {
    const unreadable = await countUnreadable();
    const { lost } = confirmEncryptionKey(unreadable);
    if (lost) {
      console.error(
        `[secrets] ${unreadable} stored credential(s) can't be decrypted with any known key. The encryption key ` +
        'is missing: restore secrets.json to the app_data volume, or set ENCRYPTION_KEY (or ENCRYPTION_KEY_PREVIOUS) ' +
        'to the original key, then restart. Saving new credentials is refused until then.');
    } else {
      // Seal any alert channel / webhook secret still in plaintext (S7), then
      // move everything to the current key.
      sealPlaintextSecrets()
        .then(() => reencryptAll())
        .catch((e) => console.warn('[secrets] re-encryption sweep failed:', (e as Error).message));
    }
  } catch (e) {
    console.warn('[secrets] could not check stored credentials:', (e as Error).message);
  }

  // Guards left 'pending' belong to a manager that stopped mid-change; the device
  // has since restored itself, so settle those rows.
  reconcileStaleGuards().catch(() => {});

  // A device password change that stopped half-way, or whose outcome wasn't
  // known: keep whichever password logs in. Again every few minutes, so one
  // left pending while running doesn't wait for a restart.
  recoverPendingPasswords().catch(() => {});
  setInterval(() => { void recoverPendingPasswords().catch(() => {}); }, 5 * 60_000).unref();

  // Anonymous usage statistics: a daily report, only when a fleet admin turned it on.
  startTelemetry();

  // Reset vendor entries that were previously set to '' due to API rate-limiting,
  // so they get re-resolved by the new local OUI database.
  await query(`UPDATE clients SET vendor = NULL WHERE vendor = ''`).catch(() => {});

  // Start loading the OUI database in the background (doesn't block startup)
  // Local-Only Mode: read before the first download attempt, which happens here.
  const ouiAllowed = await query<{ value: unknown }>(
    `SELECT value FROM app_settings WHERE key = 'oui_download_enabled'`
  ).then((r) => r[0]?.value !== false).catch(() => true);
  initOuiDatabase(ouiAllowed).catch(() => {});
  // Who owns an IP address, for naming traffic destinations (#366). Local-Only
  // Mode is read before each download, so turning it off takes effect at once.
  startAsnDatabase(() => query<{ value: unknown }>(
    `SELECT value FROM app_settings WHERE key = 'asn_download_enabled'`
  ).then((r) => r[0]?.value !== false).catch(() => false));
  // Country and AS lists (#594) follow the database: synced again when it's
  // newer, or a week on. Checked every six hours, first ten minutes in.
  setTimeout(() => { void resyncStaleLists().catch(() => {}); }, 600_000).unref();
  setInterval(() => { void resyncStaleLists().catch(() => {}); }, 6 * 3_600_000).unref();
  // Routers taken off a list while unreachable: cleared once they're back (#715).
  setInterval(() => { void sweepRemovals().catch(() => {}); }, 5 * 60_000).unref();
  // Shared address lists (#709): routers that were unreachable are written
  // once they're back, and each is looked at hourly for changes made there.
  setInterval(() => { void sweepSharedLists().catch(() => {}); }, 5 * 60_000).unref();

  // This server's CPU, memory, swap and disk, for Settings → MikroMan Health (#771).
  startServerHealth();

  // Wait for Redis: queues made before it answers never recover (D507)
  await waitForRedis();
  await readyLimiterRedis();

  // Start poller
  const pollerService = new PollerService();
  pollerService.setSocketServer(io);
  setAdoptionPoller(pollerService);
  setDevicesPoller(pollerService);
  setSystemPoller(pollerService);
  setSharedPollerService(pollerService);
  setBulkAddPollerService(pollerService);
  setTopologyPoller(pollerService);
  setClientsPoller(pollerService);
  await pollerService.start();

  // Trim job history left over from before retention limits existed. Runs in the
  // background: an installation with millions of retained jobs would otherwise
  // hold up startup, and nothing depends on it having finished.
  void pollerService.cleanupJobHistory().catch((e) =>
    console.error('[Poller] Job history cleanup failed:', e));

  // Pending work accumulated before dedup existed is dropped too, not just
  // finished-job history. An upgrade that leaves hundreds of thousands of stale
  // polls queued has not actually fixed anything the operator can see (#114).
  void pollerService.dropStalePending().catch((e) =>
    console.error('[Poller] Stale-pending sweep failed:', e));
  await startBulkAddWorker();
  await startSshKeyFleetWorker();

  // NetFlow/IPFIX collector (binds its UDP socket only when netflow_enabled)
  await netflowCollector.start();
  // DNS query logs from AdGuard Home (#366 step 3).
  dnsLogService.start();

  // Firmware rollout scheduler (starts rollouts whose scheduled_at has arrived)
  // Close out any rollout or command run left mid-flight by a previous process
  // (#140). Must happen before the scheduler starts, so a stale 'running' row
  // cannot block a due rollout from starting.
  await firmwareOrchestrator.reconcileInterrupted().catch((e: unknown) =>
    console.error('[Firmware] could not reconcile interrupted rollouts:', e));
  await commandRunner.reconcileInterrupted().catch((e: unknown) =>
    console.error('[Command] could not reconcile interrupted runs:', e));

  firmwareOrchestrator.startScheduler();
  startMirrorScheduler();

  // Scheduled report mailer (hourly check)
  reportService.startScheduler();
  // Scheduled bulk commands (#359), after interrupted runs are reconciled above.
  commandScheduler.start();
  timedChangeService.start();
  // Ping monitoring of map nodes and clients (#708).
  pingMonitor.start();

  // Start HTTP server. No host given, Node listens on :: (IPv4 and IPv6) where
  // the kernel has IPv6 and falls back to 0.0.0.0 where it doesn't (#231).
  // IPv4 peers then appear as ::ffff:a.b.c.d; clientIpBehindProxy and the audit
  // log strip that prefix.
  httpServer.listen(PORT, () => {
    console.log(`✓ MikroMan backend running on port ${PORT}`);

    // The Events partial indexes are built concurrently once the server is up:
    // on a large log table the first build can take minutes, and the compose
    // health check only waits ~105 s. Startup and writes are not blocked; the
    // Events pages stay on their previous plans until the indexes are ready.
    void buildEventIndexes().catch((e) =>
      console.error('[events] index build failed:', e));
    // The session log by day (#771): an old table is checked in the background first.
    void maintainSessions();
  });

  // Scan-heavy proxy backfills (instance list, hourly rollup) run now that the server is
  // up, so a large install does not hold up the health check; readers fall back to the
  // raw rows until they finish.
  void startProxyBackfillsInBackground();

  // Graceful shutdown
  const shutdown = async () => {
    console.log('Shutting down...');
    antennaAlignment.close();
    await stopBulkAddWorker();
    await stopSshKeyFleetWorker();
    await netflowCollector.stop();
    await stopConversion();
    dnsLogService.stop();
    await pingMonitor.stop();
    await pollerService.stop();
    await redis.quit().catch(() => {});
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// A promise rejection nobody handled ends a Node process by default. One
// missed .catch() (a database restart under a background task, say) would then
// take down the API, every poll, and any rollout or bulk job in flight. Log it
// loudly instead, with enough to find the missing handler.
process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error('[unhandledRejection] a promise failed with no handler:', err.stack || err.message);
});

start().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
