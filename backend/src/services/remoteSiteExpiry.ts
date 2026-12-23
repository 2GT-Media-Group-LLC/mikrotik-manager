/**
 * Remote sites that never connect expire (#567, S10), and a site's first
 * connection is recorded (S11).
 *
 * Run by the poller's schedule about once a minute (so only where
 * POLLER_ROLE runs the schedule), and only with remote_site_enroll_minutes
 * above 0. Two kinds of site still waiting for their first handshake, their
 * router not added, are looked at:
 *
 * - Due: made more than remote_site_enroll_minutes ago, and not tried too
 *   recently or left alone within the hour (below). Each hub with due sites
 *   is read once, a few hubs at a time.
 * - Waiting: their time not up yet. Their first connection is recorded from
 *   the hub peers the status list keeps (liveCache, as GET /status reads
 *   them), refreshed at most every LOOK_EVERY_MS per hub, so it is seen with
 *   nobody watching, before the site is due. A hub read for due sites anyway
 *   serves its waiting sites too.
 *
 * With neither, or the setting 0, no hub is reached; a site's first
 * connection is also recorded whenever its status is read (routes/remoteSites.ts).
 *
 * A due site the hub has ever had a handshake from is marked connected, with
 * an event, and never expires. Any other has its peer taken off the hub, so an
 * old script can't connect any more: through Change Guard, as removing the
 * site does, with no request behind it (withSafeApply, as scheduled work
 * calls it). It is marked expired only once Change Guard confirms the removal
 * and its revert can't bring the peer back, or once the peer is gone anyway.
 * The site is kept, as expired, until someone removes it.
 *
 * As DELETE does, the peer is found by its public key and taken off only while
 * it is still exactly what was added; a peer someone changed, or one on the
 * tunnel the manager reaches the hub through (#205), is left alone and the
 * site marked so (expiry_refused), and looked at again an hour later: a peer
 * back as it was added is taken off then, one gone expires the site, one still
 * changed or on that tunnel is left for another hour. That isn't a failed try.
 * (A status read that finds a changed peer as it was added clears the mark
 * straight away.) A hub that can't be read, or a removal Change Guard refuses,
 * puts back or doesn't confirm, is a failed try: the site is tried again 2,
 * 4, 8... minutes later, an hour at most, never before Change Guard's revert
 * may have fired, and the third failed try is an event on the hub and shows on
 * the site. One hub never holds up another's sites.
 */
import { query, queryOne, transaction } from '../config/database';
import { redis } from '../config/redis';
import { DeviceCollector } from './mikrotik/DeviceCollector';
import { withSafeApply, type GuardDevice } from './changeGuard/ChangeGuard';
import { readManagementTunnel, tunnelWriteRule } from './changeGuard/wireguardPath';
import { liveForDevices } from './liveCache';
import {
  EXPIRY_FAILING_AFTER, getHub, handshakeSeen, matchPeer, readHubPeers, recordFirstConnection, removeSiteRoutes, siteRoutes, siteStatus,
  type HubDevice, type RemoteSiteRow, type SiteStatus,
} from './remoteSites';
import { ENROLL_MINUTES_KEY, enrollMinutes } from '../utils/remoteSiteEnroll';
import { FLEET_ACTION_CONCURRENCY, settleWithConcurrency } from '../utils/concurrency';
import { logSafe } from '../utils/logSafe';

type Row = Record<string, string>;

/** What a sweep did, by site id: for the log and the tests' curiosity, never needed to act. */
export interface SweepResult {
  expired: number[];
  connected: number[];
  /** Its peer was left alone (changed, or on the manager's tunnel). */
  left: number[];
  /** The hub couldn't be read, or the removal wasn't confirmed: tried again later. */
  retry: number[];
}

const errText = (e: unknown) => logSafe((e as Error)?.message ?? String(e));

/** How often, at most, a hub's peers are read for its waiting sites. */
const LOOK_EVERY_MS = 5 * 60_000;
/** Peers kept younger than this serve the waiting sites without a read (under LOOK_EVERY_MS, so a look every 5 minutes reads). */
const LOOK_MAX_AGE_MS = 4 * 60_000;
/** When a site whose peer was left alone is looked at again. */
const LEFT_LOOK_AGAIN_MIN = 60;

const groupByHub = (sites: RemoteSiteRow[]) => {
  const byHub = new Map<number, RemoteSiteRow[]>();
  for (const s of sites) byHub.set(s.hub_device_id, [...(byHub.get(s.hub_device_id) ?? []), s]);
  return byHub;
};

export async function sweepRemoteSites(): Promise<SweepResult> {
  const out: SweepResult = { expired: [], connected: [], left: [], retry: [] };
  const setting = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [ENROLL_MINUTES_KEY]);
  const minutes = enrollMinutes(setting?.value);
  if (minutes <= 0) return out;
  // A site whose router was added has connected, whatever was recorded. Due:
  // its time is up, and its next try (after a failed one, or an hour after it
  // was left alone) has come. Waiting: its time isn't up yet.
  const rows = await query<RemoteSiteRow & { due: boolean }>(
    `SELECT r.*, (r.created_at < NOW() - make_interval(mins => $1::int)) AS due FROM remote_sites r
      WHERE r.first_connected_at IS NULL AND r.expired_at IS NULL AND r.device_id IS NULL
        AND (r.created_at >= NOW() - make_interval(mins => $1::int) OR r.expiry_next_at IS NULL OR r.expiry_next_at <= NOW())
      ORDER BY r.hub_device_id, r.id`, [minutes]);
  const byHub = groupByHub(rows.filter((r) => r.due));
  const waiting = groupByHub(rows.filter((r) => !r.due));
  await settleWithConcurrency([...byHub], FLEET_ACTION_CONCURRENCY, ([hubId, sites]) => sweepHub(hubId, sites, waiting.get(hubId) ?? [], minutes, out).catch((e) => {
    console.warn(`[remote-sites] expiry sweep of hub ${hubId} failed: ${errText(e)}`);
    out.retry.push(...sites.map((s) => s.id));
  }));
  for (const hubId of byHub.keys()) waiting.delete(hubId);
  await lookAtWaiting(waiting, out).catch((e) => console.warn(`[remote-sites] looking at waiting sites failed: ${errText(e)}`));
  return out;
}

/** Record the first connection of each waiting site the hub's peers show one for. Never throws. */
async function noteWaiting(hub: Pick<HubDevice, 'id' | 'name'>, sites: RemoteSiteRow[], peers: Row[], out: SweepResult): Promise<void> {
  for (const site of sites) {
    try {
      if (await recordFirstConnection(site, siteStatus(site, peers), hub)) out.connected.push(site.id);
    } catch (e) {
      console.warn(`[remote-sites] recording ${logSafe(site.name)}'s first connection failed: ${errText(e)}`);
    }
  }
}

/** Whether a hub's peers may be read for its waiting sites now: once per LOOK_EVERY_MS, across processes. */
async function mayLook(hubId: number): Promise<boolean> {
  try {
    return await redis.set(`remote-sites:look:${hubId}`, '1', 'PX', LOOK_EVERY_MS, 'NX') === 'OK';
  } catch {
    // Without Redis the kept peers' age still keeps reads apart.
    return true;
  }
}

/**
 * The waiting sites of hubs with none due, from the peers the status list
 * keeps (GET /status reads them the same way): refreshed only when older than
 * LOOK_MAX_AGE_MS, and only once per LOOK_EVERY_MS per hub.
 */
async function lookAtWaiting(waiting: Map<number, RemoteSiteRow[]>, out: SweepResult): Promise<void> {
  const ids: number[] = [];
  for (const hubId of waiting.keys()) if (await mayLook(hubId)) ids.push(hubId);
  if (!ids.length) return;
  const hubs = await query<HubDevice>(`SELECT * FROM devices WHERE id = ANY($1::int[])`, [ids]);
  const live = await liveForDevices('remote-site-peers', hubs, (c) => readHubPeers(c), { maxAgeMs: LOOK_MAX_AGE_MS, waitMs: 30_000 });
  for (const hub of hubs) {
    const peers = live.get(hub.id)?.data;
    if (peers) await noteWaiting(hub, waiting.get(hub.id) ?? [], peers, out);
  }
}

async function sweepHub(hubId: number, sites: RemoteSiteRow[], waiting: RemoteSiteRow[], minutes: number, out: SweepResult): Promise<void> {
  const hub = await getHub(hubId);
  if (!hub) return;
  let peers: Row[];
  // The sites with no peer left but routes of theirs still on the hub (#711).
  const routed = new Set<number>();
  const c = new DeviceCollector(hub);
  try {
    await c.connect();
    peers = await c.getWireGuardPeers();
    for (const s of sites) if (s.lan_subnets.length && (await siteRoutes(c, s.id)).length) routed.add(s.id);
  } catch (e) {
    for (const site of sites) await failedTry(hub, site, `${hub.name} couldn't be read: ${errText(e)}`, out);
    return;
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
  }
  await noteWaiting(hub, waiting, peers, out);
  for (const site of sites) {
    try {
      await sweepSite(hub, site, peers, routed.has(site.id), minutes, out);
    } catch (e) {
      await failedTry(hub, site, errText(e), out);
    }
  }
}

type Removal =
  | { done: 'removed' }
  | { done: 'missing' }
  | { done: 'changed'; reason: string }
  | { done: 'connected'; status: SiteStatus };

async function sweepSite(hub: HubDevice, site: RemoteSiteRow, peers: Row[], routed: boolean, minutes: number, out: SweepResult): Promise<void> {
  const status = siteStatus(site, peers);
  if (handshakeSeen(status)) {
    if (await recordFirstConnection(site, status, hub)) out.connected.push(site.id);
    return;
  }
  const m = matchPeer(site, peers);
  if (m.state === 'missing' && !routed) return expire(hub, site, minutes, out);
  if (m.state === 'changed') return leave(hub, site, 'peer_changed', m.reason, out);
  const peerId = m.state === 'ok' ? m.peer['.id'] : null;
  const tunnel = peerId === null ? null : await readManagementTunnel(hub);
  if (peerId !== null && tunnel?.interface && tunnelWriteRule(tunnel, { peerId })) return leave(hub, site, 'management_tunnel', tunnel.reason, out);

  const c = new DeviceCollector(hub);
  let outcome;
  try {
    outcome = await withSafeApply(hub as unknown as GuardDevice,
      { kind: 'remote-site.expire', summary: `Remove expired remote site ${site.name} from ${hub.name}`, userId: null },
      async (): Promise<Removal> => {
        await c.connect();
        // Matched again just before it goes, as DELETE does: the read above may be out of date.
        const peersNow = await c.getWireGuardPeers();
        const now = matchPeer(site, peersNow);
        if (now.state === 'missing') {
          return await removeSiteRoutes(c, site.id) ? { done: 'removed' } : { done: 'missing' };
        }
        if (now.state === 'changed') return { done: 'changed', reason: now.reason };
        if (now.peer['.id'] !== peerId) return { done: 'changed', reason: 'The peer with its key was replaced on the hub meanwhile.' };
        const latest = siteStatus(site, peersNow);
        if (handshakeSeen(latest)) return { done: 'connected', status: latest };
        await removeSiteRoutes(c, site.id);
        await c.removeWireGuardPeer(now.peer['.id']);
        return { done: 'removed' };
      });
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
  }
  // Nothing was written for these, whatever Change Guard says.
  const r = outcome.result as Removal | undefined;
  if (r?.done === 'connected') {
    if (await recordFirstConnection(site, r.status, hub)) out.connected.push(site.id);
    return;
  }
  if (r?.done === 'changed') return leave(hub, site, 'peer_changed', r.reason, out);
  // The peer comes back with the hub's configuration, or may: tried again later.
  if (outcome.autoReverting) return failedTry(hub, site, `Change Guard is putting ${hub.name} back as it was`, out);
  if (!outcome.confirmed || outcome.revertMayFireAt) {
    // Not tried again before the revert may have fired: it may yet bring the peer back.
    return failedTry(hub, site, outcome.unprotectedReason
      ? `the removal ran without Change Guard's check (${outcome.unprotectedReason}), so it isn't confirmed`
      : `Change Guard may still put ${hub.name} back as it was`, out, outcome.revertMayFireAt ?? null);
  }
  await expire(hub, site, minutes, out);
}

/** Mark the site expired, with an event on the hub: once, and only while it still never connected. */
async function expire(hub: HubDevice, site: RemoteSiteRow, minutes: number, out: SweepResult): Promise<void> {
  const message = `Remote site ${site.name} expired: the script wasn't run within ${minutes} minutes, so its peer was removed from ${hub.name}.`;
  const done = await transaction(async (client) => {
    const set = await client.query(
      `UPDATE remote_sites SET expired_at = NOW(), expired_after_min = $2, expiry_refused = NULL, expiry_attempts = 0, expiry_next_at = NULL
        WHERE id = $1 AND expired_at IS NULL AND first_connected_at IS NULL AND device_id IS NULL RETURNING id`, [site.id, minutes]);
    if (!set.rows.length) return false;
    await client.query(
      `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'warning', 'manager,remote-site', $2)`,
      [hub.id, message]);
    return true;
  });
  if (!done) return;
  out.expired.push(site.id);
  console.log(`[remote-sites] ${logSafe(message)}`);
}

/**
 * A try that didn't take the site's peer off the hub: the next waits 2, 4,
 * 8... minutes, an hour at most, and not before a minute after `notBefore`
 * (when Change Guard's revert may fire), and the EXPIRY_FAILING_AFTER-th is an
 * event on the hub, once. It is trying again, so a mark that the peer was left
 * alone goes. Never throws: the next site is still tried.
 */
async function failedTry(hub: HubDevice, site: RemoteSiteRow, detail: string, out: SweepResult, notBefore: string | null = null): Promise<void> {
  out.retry.push(site.id);
  console.warn(`[remote-sites] couldn't take ${logSafe(site.name)}'s peer off ${logSafe(hub.name)}; trying again later: ${logSafe(detail)}`);
  await transaction(async (client) => {
    // The exponent is capped, so no count of tries overflows (2^6 minutes is past the hour already).
    const set = await client.query<{ expiry_attempts: number }>(
      `UPDATE remote_sites SET expiry_attempts = expiry_attempts + 1, expiry_refused = NULL,
              expiry_next_at = GREATEST(NOW() + make_interval(mins => LEAST(power(2, LEAST(expiry_attempts + 1, 6)), 60)::int),
                                        $2::timestamptz + interval '1 minute')
        WHERE id = $1 AND expired_at IS NULL RETURNING expiry_attempts`, [site.id, notBefore]);
    if (set.rows[0]?.expiry_attempts !== EXPIRY_FAILING_AFTER) return;
    await client.query(
      `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'warning', 'manager,remote-site', $2)`,
      [hub.id, `Remote site ${site.name} didn't connect in time, but its peer couldn't be removed from ${hub.name} after ${EXPIRY_FAILING_AFTER} tries `
        + `(${detail}). Trying again; until then an old script can still connect.`]);
  }).catch((e) => console.warn(`[remote-sites] recording a failed expiry of ${logSafe(site.name)} failed: ${errText(e)}`));
}

/**
 * Leave the site's peer alone (expiry_refused), saying why in the log once, and
 * look at it again in LEFT_LOOK_AGAIN_MIN minutes. Not a failed try: the
 * count of those starts over, so the site doesn't show as failing.
 */
async function leave(hub: HubDevice, site: RemoteSiteRow, why: 'peer_changed' | 'management_tunnel', detail: string, out: SweepResult): Promise<void> {
  out.left.push(site.id);
  await query(
    `UPDATE remote_sites SET expiry_refused = $2, expiry_attempts = 0, expiry_next_at = NOW() + make_interval(mins => $3::int)
      WHERE id = $1 AND expired_at IS NULL AND first_connected_at IS NULL`, [site.id, why, LEFT_LOOK_AGAIN_MIN]);
  if (site.expiry_refused !== why) {
    console.warn(`[remote-sites] ${logSafe(site.name)} didn't connect in time, but its peer on ${logSafe(hub.name)} was left alone: ${logSafe(detail)}`);
  }
}
