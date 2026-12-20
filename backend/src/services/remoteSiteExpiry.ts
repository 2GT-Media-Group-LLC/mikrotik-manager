/**
 * Remote sites that never connect expire (#567, S10), and a site's first
 * connection is recorded (S11).
 *
 * Run by the poller's schedule about once a minute (so only where
 * POLLER_ROLE runs the schedule). Only sites that are due are looked at: still
 * waiting for their first handshake, their router not added, not left alone
 * before (expiry_refused), made more than remote_site_enrol_minutes ago, and
 * not tried too recently (below). With none due, or the setting 0, no hub is
 * reached: a site's first connection is recorded when its status is read
 * (routes/remoteSites.ts), and here only for a due site, from the read made
 * for it anyway. Each hub with due sites is read once, a few hubs at a time.
 *
 * A due site the hub has had a handshake from is marked connected, with an
 * event, and never expires. Any other has its peer taken off the hub, so an
 * old script can't connect any more: through Change Guard, as removing the
 * site does, with no request behind it (withSafeApply, as scheduled work
 * calls it). It is marked expired only once Change Guard confirms the removal
 * and its revert can't bring the peer back, or once the peer is gone anyway.
 * The site is kept, as expired, until someone removes it.
 *
 * As DELETE does, the peer is found by its public key and taken off only while
 * it is still exactly what was added; a peer someone changed, or one on the
 * tunnel the manager reaches the hub through (#205), is left alone and the
 * site marked so (a status read that finds a changed peer as it was added
 * clears that mark). A hub that can't be read, or a removal Change Guard
 * refuses, puts back or doesn't confirm, is a failed try: the site is tried
 * again 2, 4, 8... minutes later, an hour at most, and the third failed try is
 * an event on the hub and shows on the site. One hub never holds up another's
 * sites.
 */
import { query, queryOne, transaction } from '../config/database';
import { DeviceCollector } from './mikrotik/DeviceCollector';
import { withSafeApply, type GuardDevice } from './changeGuard/ChangeGuard';
import { readManagementTunnel, tunnelWriteRule } from './changeGuard/wireguardPath';
import {
  EXPIRY_FAILING_AFTER, getHub, handshakeSeen, matchPeer, recordFirstConnection, siteStatus,
  type HubDevice, type RemoteSiteRow, type SiteStatus,
} from './remoteSites';
import { ENROL_MINUTES_KEY, enrolMinutes } from '../utils/remoteSiteEnrol';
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

export async function sweepRemoteSites(): Promise<SweepResult> {
  const out: SweepResult = { expired: [], connected: [], left: [], retry: [] };
  const setting = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [ENROL_MINUTES_KEY]);
  const minutes = enrolMinutes(setting?.value);
  if (minutes <= 0) return out;
  // A site whose router was added has connected, whatever was recorded.
  const due = await query<RemoteSiteRow>(
    `SELECT r.* FROM remote_sites r
      WHERE r.first_connected_at IS NULL AND r.expired_at IS NULL AND r.device_id IS NULL AND r.expiry_refused IS NULL
        AND r.created_at < NOW() - make_interval(mins => $1::int)
        AND (r.expiry_next_at IS NULL OR r.expiry_next_at <= NOW())
      ORDER BY r.hub_device_id, r.id`, [minutes]);
  const byHub = new Map<number, RemoteSiteRow[]>();
  for (const s of due) byHub.set(s.hub_device_id, [...(byHub.get(s.hub_device_id) ?? []), s]);
  await settleWithConcurrency([...byHub], FLEET_ACTION_CONCURRENCY, ([hubId, sites]) => sweepHub(hubId, sites, minutes, out).catch((e) => {
    console.warn(`[remote-sites] expiry sweep of hub ${hubId} failed: ${errText(e)}`);
    out.retry.push(...sites.map((s) => s.id));
  }));
  return out;
}

async function sweepHub(hubId: number, sites: RemoteSiteRow[], minutes: number, out: SweepResult): Promise<void> {
  const hub = await getHub(hubId);
  if (!hub) return;
  let peers: Row[];
  const c = new DeviceCollector(hub);
  try {
    await c.connect();
    peers = await c.getWireGuardPeers();
  } catch (e) {
    for (const site of sites) await failedTry(hub, site, `${hub.name} couldn't be read: ${errText(e)}`, out);
    return;
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
  }
  for (const site of sites) {
    try {
      await sweepSite(hub, site, peers, minutes, out);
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

async function sweepSite(hub: HubDevice, site: RemoteSiteRow, peers: Row[], minutes: number, out: SweepResult): Promise<void> {
  const status = siteStatus(site, peers);
  if (handshakeSeen(status)) {
    if (await recordFirstConnection(site, status, hub)) out.connected.push(site.id);
    return;
  }
  const m = matchPeer(site, peers);
  if (m.state === 'missing') return expire(hub, site, minutes, out);
  if (m.state === 'changed') return leave(hub, site, 'peer_changed', m.reason, out);
  const tunnel = await readManagementTunnel(hub);
  if (tunnel?.interface && tunnelWriteRule(tunnel, { peerId: m.peer['.id'] })) return leave(hub, site, 'management_tunnel', tunnel.reason, out);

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
        if (now.state === 'missing') return { done: 'missing' };
        if (now.state === 'changed') return { done: 'changed', reason: now.reason };
        if (now.peer['.id'] !== m.peer['.id']) return { done: 'changed', reason: 'The peer with its key was replaced on the hub meanwhile.' };
        const latest = siteStatus(site, peersNow);
        if (handshakeSeen(latest)) return { done: 'connected', status: latest };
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
    return failedTry(hub, site, outcome.unprotectedReason
      ? `the removal ran without Change Guard's check (${outcome.unprotectedReason}), so it isn't confirmed`
      : `Change Guard may still put ${hub.name} back as it was`, out);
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
 * 8... minutes, an hour at most, and the EXPIRY_FAILING_AFTER-th is an event
 * on the hub, once. Never throws: the next site is still tried.
 */
async function failedTry(hub: HubDevice, site: RemoteSiteRow, detail: string, out: SweepResult): Promise<void> {
  out.retry.push(site.id);
  console.warn(`[remote-sites] couldn't take ${logSafe(site.name)}'s peer off ${logSafe(hub.name)}; trying again later: ${logSafe(detail)}`);
  await transaction(async (client) => {
    const set = await client.query<{ expiry_attempts: number }>(
      `UPDATE remote_sites SET expiry_attempts = expiry_attempts + 1,
              expiry_next_at = NOW() + make_interval(mins => LEAST(power(2, expiry_attempts + 1), 60)::int)
        WHERE id = $1 AND expired_at IS NULL RETURNING expiry_attempts`, [site.id]);
    if (set.rows[0]?.expiry_attempts !== EXPIRY_FAILING_AFTER) return;
    await client.query(
      `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'warning', 'manager,remote-site', $2)`,
      [hub.id, `Remote site ${site.name} didn't connect in time, but its peer couldn't be removed from ${hub.name} after ${EXPIRY_FAILING_AFTER} tries `
        + `(${detail}). Trying again; until then an old script can still connect.`]);
  }).catch((e) => console.warn(`[remote-sites] recording a failed expiry of ${logSafe(site.name)} failed: ${errText(e)}`));
}

/** Leave the site's peer alone, saying why in the log once (expiry_refused): the sweep doesn't try it again. */
async function leave(hub: HubDevice, site: RemoteSiteRow, why: 'peer_changed' | 'management_tunnel', detail: string, out: SweepResult): Promise<void> {
  out.left.push(site.id);
  const marked = await query(
    `UPDATE remote_sites SET expiry_refused = $2 WHERE id = $1 AND expired_at IS NULL AND expiry_refused IS DISTINCT FROM $2 RETURNING id`,
    [site.id, why]);
  if (marked.length) {
    console.warn(`[remote-sites] ${logSafe(site.name)} didn't connect in time, but its peer on ${logSafe(hub.name)} was left alone: ${logSafe(detail)}`);
  }
}
