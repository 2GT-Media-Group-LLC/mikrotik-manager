/**
 * Remote sites that never connect expire (#567, S10), and a site's first
 * connection is recorded (S11).
 *
 * Run by the poller's schedule about once a minute (so only where
 * POLLER_ROLE runs the schedule). Each hub with sites still waiting for their
 * first handshake is read once. A site the hub has had a handshake from is
 * marked connected, with an event, and never expires. One still waiting
 * remote_site_enrol_minutes after it was made has its peer taken off the hub,
 * so an old script can't connect any more: through Change Guard, as removing
 * the site does, with no request behind it (withSafeApply, as scheduled work
 * calls it). The site is kept, as expired, until someone removes it.
 *
 * As DELETE does, the peer is found by its public key and taken off only while
 * it is still exactly what was added; a peer someone changed, or one on the
 * tunnel the manager reaches the hub through (#205), is left alone and the
 * site marked so. A hub that can't be read, or a change Change Guard refuses
 * or puts back, is tried again on the next sweep; one hub never holds up
 * another's sites.
 */
import { query, queryOne, transaction } from '../config/database';
import { DeviceCollector } from './mikrotik/DeviceCollector';
import { withSafeApply, type GuardDevice } from './changeGuard/ChangeGuard';
import { readManagementTunnel, tunnelWriteRule } from './changeGuard/wireguardPath';
import {
  getHub, handshakeSeen, matchPeer, recordFirstConnection, siteStatus, type HubDevice, type RemoteSiteRow, type SiteStatus,
} from './remoteSites';
import { ENROL_MINUTES_KEY, enrolMinutes } from '../utils/remoteSiteEnrol';
import { logSafe } from '../utils/logSafe';

type Row = Record<string, string>;
/** A site still waiting for its first handshake; `due`: its time is up. */
type Waiting = RemoteSiteRow & { due: boolean };

/** What a sweep did, by site id: for the log and the tests' curiosity, never needed to act. */
export interface SweepResult {
  expired: number[];
  connected: number[];
  /** Due, but its peer was left alone (changed, or on the manager's tunnel). */
  left: number[];
  /** Due, but the hub couldn't be read or changed: tried again next sweep. */
  retry: number[];
}

const errText = (e: unknown) => logSafe((e as Error)?.message ?? String(e));

export async function sweepRemoteSites(): Promise<SweepResult> {
  const out: SweepResult = { expired: [], connected: [], left: [], retry: [] };
  const setting = await queryOne<{ value: unknown }>(`SELECT value FROM app_settings WHERE key = $1`, [ENROL_MINUTES_KEY]);
  const minutes = enrolMinutes(setting?.value);
  // A site whose router was added has connected, whatever was recorded.
  const waiting = await query<Waiting>(
    `SELECT r.*, ($1::int > 0 AND r.created_at <= NOW() - make_interval(mins => $1::int)) AS due
       FROM remote_sites r
      WHERE r.first_connected_at IS NULL AND r.expired_at IS NULL AND r.device_id IS NULL
      ORDER BY r.hub_device_id, r.id`, [minutes]);
  const byHub = new Map<number, Waiting[]>();
  for (const s of waiting) byHub.set(s.hub_device_id, [...(byHub.get(s.hub_device_id) ?? []), s]);
  await Promise.all([...byHub].map(([hubId, sites]) => sweepHub(hubId, sites, minutes, out).catch((e) => {
    console.warn(`[remote-sites] expiry sweep of hub ${hubId} failed: ${errText(e)}`);
    out.retry.push(...sites.filter((s) => s.due).map((s) => s.id));
  })));
  return out;
}

async function sweepHub(hubId: number, sites: Waiting[], minutes: number, out: SweepResult): Promise<void> {
  const hub = await getHub(hubId);
  if (!hub) return;
  let peers: Row[];
  const c = new DeviceCollector(hub);
  try {
    await c.connect();
    peers = await c.getWireGuardPeers();
  } catch (e) {
    const due = sites.filter((s) => s.due);
    if (due.length) {
      console.warn(`[remote-sites] couldn't read ${logSafe(hub.name)} to expire ${due.map((s) => logSafe(s.name)).join(', ')}; trying again next sweep: ${errText(e)}`);
      out.retry.push(...due.map((s) => s.id));
    }
    return;
  } finally {
    try { c.disconnect(); } catch { /* gone */ }
  }
  for (const site of sites) {
    try {
      await sweepSite(hub, site, peers, minutes, out);
    } catch (e) {
      console.warn(`[remote-sites] expiring ${logSafe(site.name)} on ${logSafe(hub.name)} failed; trying again next sweep: ${errText(e)}`);
      out.retry.push(site.id);
    }
  }
}

type Removal =
  | { done: 'removed' }
  | { done: 'missing' }
  | { done: 'changed'; reason: string }
  | { done: 'connected'; status: SiteStatus };

async function sweepSite(hub: HubDevice, site: Waiting, peers: Row[], minutes: number, out: SweepResult): Promise<void> {
  const status = siteStatus(site, peers);
  if (handshakeSeen(status)) {
    if (await recordFirstConnection(site, status, hub)) out.connected.push(site.id);
    return;
  }
  if (!site.due) return;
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
  if (outcome.autoReverting) {
    // The peer comes back with the hub's configuration.
    console.warn(`[remote-sites] Change Guard is putting ${logSafe(hub.name)} back, so ${logSafe(site.name)}'s peer stays; trying again next sweep.`);
    out.retry.push(site.id);
    return;
  }
  const r = outcome.result;
  if (r.done === 'connected') {
    if (await recordFirstConnection(site, r.status, hub)) out.connected.push(site.id);
  } else if (r.done === 'changed') {
    await leave(hub, site, 'peer_changed', r.reason, out);
  } else {
    await expire(hub, site, minutes, out);
  }
}

/** Mark the site expired, with an event on the hub: once, and only while it still never connected. */
async function expire(hub: HubDevice, site: Waiting, minutes: number, out: SweepResult): Promise<void> {
  const message = `Remote site ${site.name} expired: the script wasn't run within ${minutes} minutes, so its peer was removed from ${hub.name}.`;
  const done = await transaction(async (client) => {
    const set = await client.query(
      `UPDATE remote_sites SET expired_at = NOW(), expired_after_min = $2, expiry_refused = NULL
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

/** Leave the site's peer alone, saying why in the log once (expiry_refused). */
async function leave(hub: HubDevice, site: Waiting, why: 'peer_changed' | 'management_tunnel', detail: string, out: SweepResult): Promise<void> {
  out.left.push(site.id);
  const marked = await query(
    `UPDATE remote_sites SET expiry_refused = $2 WHERE id = $1 AND expired_at IS NULL AND expiry_refused IS DISTINCT FROM $2 RETURNING id`,
    [site.id, why]);
  if (marked.length) {
    console.warn(`[remote-sites] ${logSafe(site.name)} didn't connect in time, but its peer on ${logSafe(hub.name)} was left alone: ${logSafe(detail)}`);
  }
}
