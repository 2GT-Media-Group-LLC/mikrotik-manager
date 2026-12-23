import { query, queryOne } from '../config/database';
import { decrypt } from '../utils/crypto';
import { logSafe } from '../utils/logSafe';
import { RouterOSClient } from './mikrotik/RouterOSClient';
import { usesApiTls } from '../utils/apiTls';
import { createDeviceFromBody } from './deviceCreation';
import type { PollerService } from './PollerService';
import {
  collectCandidates, tempAddressCandidates, validateTargetAddress,
  fetchAuthHeader, setPasswordOp, needsJumpHost, stripPrefix, TEMP_COMMENT,
  jumpInterface, detectDeviceType, hasMac,
  recommendMode, assessFactoryState, validatePlan, buildPlanOps, planInterface, bridgeLists,
  leasedAddress, judgeConflict, arpRowResolved,
  type AdoptionCandidate, type NeighborRow, type RestOp, type ModeRecommendation,
  type AddressPlan,
} from '../utils/adoption';
import {
  portReport, prepareSteps, prepareSummary, portLeftovers, facingPort, neighbourPort, tempVlanName, vlanNaming,
  type PortReport, type VlanNaming,
} from '../utils/adoptionPort';
import { chooseJumpHost, routeOf } from './jumpHosts';
import { withSafeApply, GuardRequiredError } from './changeGuard/ChangeGuard';
import { applySteps, PartialApplyError } from './changeGuard/partialApply';
import { captureSnapshot, resolveManagementPath, type RosRow } from './changeGuard/pathModel';

/**
 * Adopting a factory-default device by borrowing a managed neighbour.
 *
 * The decision-making lives in `utils/adoption.ts` and is unit tested; this is
 * the part that touches hardware. Its central obligation is that the jump host
 * — very possibly a production switch — is left exactly as it was found. Every
 * path out of `adopt()` removes the temporary address, and anything it creates
 * is commented so `cleanupOrphans()` can find it if the process dies first.
 */

export interface AdoptionRequest {
  /** MAC of the device to adopt, as reported by neighbour discovery. */
  mac: string;
  /** Managed device to borrow. Must be one that can see the target. */
  jumpHostId: number;
  /**
   * How the device should be addressed: DHCP or static, optionally on a
   * management VLAN. Asked for rather than inferred — see AddressPlan.
   */
  plan: AddressPlan;
  /** The unique password printed on the unit, or '' for one that has none (#648). */
  password: string;
  /**
   * A password to set before anything else is changed (#648): required when
   * `password` is empty, so a device isn't adopted without one.
   */
  newPassword?: string;
  username?: string;
  identity?: string;
  /** Name to register it under. Defaults to the identity. */
  name?: string;
  /** Remove the factory 192.168.88.1 once the new address is proven. */
  removeFactoryAddress?: boolean;
  /**
   * Proceed even though neighbour discovery suggests the device is already
   * configured. Overrides that pre-connection guess only: the check made
   * after logging in still stops adoption if the device isn't factory-default
   * (outside review C9), as the dialog and docs say.
   */
  force?: boolean;
  siteId?: number | null;
  /**
   * The operator's OK to open the borrowed device's port for the new device,
   * when it wouldn't otherwise be reached, and put it back afterwards (#702).
   */
  preparePort?: boolean;
  userId?: number | null;
}

/**
 * How long the borrowed device waits before putting its port back by itself.
 * A slow adoption (a DHCP lease, a router answering at its timeouts) has to fit.
 */
const PORT_REVERT_SEC = 600;

/** What the dialog shows about the borrowed device (#702). */
export interface HelperReport {
  port: PortReport | null;
  /** What preparing the port would change, in words. */
  changes: string[];
  naming: VlanNaming;
  /** Why the port couldn't be looked at. */
  error?: string;
}

export interface AdoptionStep {
  step: string;
  ok: boolean;
  detail?: string;
}

export interface AdoptionResult {
  ok: boolean;
  steps: AdoptionStep[];
  deviceId?: number;
  error?: string;
}

/** Where the configuring half of an adoption ended: the device's address, or why it stopped. */
type Configured =
  | { error: string }
  | { ip: string; password: string; deviceType: ReturnType<typeof detectDeviceType> | undefined };

export class DeviceAdoptionService {
  constructor(private poller: PollerService | null = null) {}

  /**
   * Devices we can see but do not manage.
   *
   * Neighbour rows already carry everything needed; nothing extra is polled.
   */
  async listCandidates(): Promise<
    (AdoptionCandidate & { reachableDirectly: boolean; recommendation: ModeRecommendation })[]
  > {
    const rows = await query<NeighborRow>(
      `SELECT t.neighbor_mac, t.neighbor_address, t.neighbor_identity,
              t.neighbor_platform, t.from_device_id, t.from_interface, t.discovered_at
         FROM topology_links t
        WHERE t.to_device_id IS NULL
          AND t.neighbor_mac IS NOT NULL`
    );

    const managed = await query<{ ip_address: string }>(`SELECT ip_address FROM devices`);
    const managedIps = managed.map((m) => m.ip_address);

    // A neighbour whose MAC already belongs to a managed device is not a
    // candidate — it is a device we run, seen from an angle we have not matched.
    const knownMacs = new Set(
      (await query<{ mac_address: string }>(
        `SELECT DISTINCT UPPER(mac_address) AS mac_address FROM interfaces WHERE mac_address IS NOT NULL`
      )).map((r) => r.mac_address)
    );

    return collectCandidates(rows)
      .filter((c) => !knownMacs.has(c.mac))
      .map((c) => {
        const reachableDirectly = !needsJumpHost(c.address, managedIps);
        return {
          ...c,
          reachableDirectly,
          // Decided from what the device looks like, not from whether we can
          // reach it. An established switch we have no route to is still an
          // established switch.
          recommendation: recommendMode({
            address: c.address, identity: c.identity, reachableDirectly,
          }),
        };
      });
  }

  /** Free/in-use verdict for one address, seen from a managed device. */
  async checkAddress(jumpHostId: number, address: string): Promise<{ free: boolean; reason?: string }> {
    const jump = await queryOne<DeviceRow>(
      `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id
         FROM devices WHERE id = $1`, [jumpHostId]
    );
    if (!jump) return { free: false, reason: 'jump host not found' };
    let client: RouterOSClient | null = null;
    try {
      client = await this.connect(jump);
      return await this.checkAddressFree(client, address);
    } catch (e) {
      return { free: false, reason: e instanceof Error ? e.message : String(e) };
    } finally {
      client?.disconnect();
    }
  }

  /**
   * The borrowed device's port facing the new one: whether a factory device
   * can be reached through it, and how it names its VLAN interfaces (#702).
   */
  async inspectHelper(jumpHostId: number, mac: string): Promise<HelperReport> {
    const none: VlanNaming = { names: {}, prefix: null };
    const jump = await this.helperRow(jumpHostId);
    if (!jump) return { port: null, changes: [], naming: none, error: 'Device not found' };
    let client: RouterOSClient | null = null;
    try {
      client = await this.connect(jump);
      const { report, naming } = await this.readPort(client, jump, mac);
      return { port: report, changes: report?.state === 'prepare' ? prepareSummary(report) : [], naming };
    } catch (e) {
      return { port: null, changes: [], naming: none, error: e instanceof Error ? e.message : String(e) };
    } finally {
      client?.disconnect();
    }
  }

  private helperRow(id: number): Promise<DeviceRow | null> {
    return queryOne<DeviceRow>(
      `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id
         FROM devices WHERE id = $1`, [id]
    );
  }

  private async readPort(
    client: RouterOSClient, jump: DeviceRow, mac: string,
  ): Promise<{ report: PortReport | null; naming: VlanNaming; before: RosRow | null }> {
    const snap = await captureSnapshot(jump, client);
    const seen = await query<{
      from_interface: string | null; neighbor_mac: string | null; neighbor_address: string | null;
      neighbor_identity: string | null; to_name: string | null;
    }>(
      `SELECT t.from_interface, t.neighbor_mac, t.neighbor_address, t.neighbor_identity, d.name AS to_name
         FROM topology_links t LEFT JOIN devices d ON d.id = t.to_device_id
        WHERE t.from_device_id = $1`, [jump.id]
    );
    // What the device sees now, rather than at the last poll: the new device
    // may have been moved to another port since. The stored one as a fallback.
    const live = await client.execute('/ip/neighbor/print').catch(() => [] as RosRow[]);
    const want = mac.toUpperCase();
    const rows = seen.filter((r) => (r.neighbor_mac || '').toUpperCase() === want);
    const port = facingPort(
      live.filter((n) => (n['mac-address'] || '').toUpperCase() === want).map((n) => n['interface']), snap.bridgePorts,
    ) ?? facingPort(rows.map((r) => r.from_interface), snap.bridgePorts);
    if (!port) return { report: null, naming: vlanNaming(snap.vlanInterfaces), before: null };

    // The new device can be listed twice, by its port's MAC and its bridge's.
    const self = rows[0];
    const others = new Map<string, { name: string }>();
    for (const r of seen) {
      if (neighbourPort(r.from_interface) !== port || (r.neighbor_mac || '').toUpperCase() === want) continue;
      if (!r.to_name && self && r.neighbor_address === self.neighbor_address && r.neighbor_identity === self.neighbor_identity) continue;
      const name = r.to_name || r.neighbor_identity || r.neighbor_mac || 'Another device';
      others.set(name, { name });
    }
    let report = portReport(snap, resolveManagementPath(snap, jump), port, [...others.values()]);
    if (report.state === 'prepare') {
      // The restore without a reboot is for RouterOS 7; on 6 the fallback
      // reboots the device, too much for adopting another one.
      const version = (await client.execute('/system/resource/print'))[0]?.['version'] ?? '';
      if (!/^7\./.test(version)) {
        report = { ...report, state: 'blocked', blocker: `Opening the port needs RouterOS 7, and this device runs ${version || 'an unknown version'}.` };
      }
    }
    return {
      report, naming: vlanNaming(snap.vlanInterfaces, report.bridge),
      before: snap.bridgePorts.find((p) => p['interface'] === port) ?? null,
    };
  }

  /**
   * Put the borrowed device's port back and prove it: on a fresh connection,
   * in the order that closes the port first. Throws a partial-apply error when
   * it can't be proven, which leaves the revert armed on the device to do it.
   */
  private async restorePort(jump: DeviceRow, before: RosRow, vid: number): Promise<void> {
    let last = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await sleep(3000);
      let c: RouterOSClient | null = null;
      try {
        c = await this.connect(jump);
        const read = async () => ({
          ports: await c!.execute('/interface/bridge/port/print'),
          vlans: await c!.execute('/interface/bridge/vlan/print'),
          vlanInterfaces: await c!.execute('/interface/vlan/print'),
        });
        const now = await read();
        if (now.ports.some((p) => p['.id'] === before['.id'])) {
          await c.execute('/interface/bridge/port/set', {
            '.id': before['.id'], pvid: before['pvid'] || '1', 'frame-types': before['frame-types'] || 'admit-all',
          });
        }
        for (const r of now.vlans.filter((v) => v['comment'] === TEMP_COMMENT)) {
          await c.execute('/interface/bridge/vlan/remove', { '.id': r['.id'] });
        }
        for (const r of now.vlanInterfaces.filter((v) => v['name'] === tempVlanName(vid) && v['comment'] === TEMP_COMMENT)) {
          await c.execute('/interface/vlan/remove', { '.id': r['.id'] });
        }
        const left = portLeftovers(before, vid, await read());
        if (!left.length) return;
        last = left.join('; ');
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      } finally {
        c?.disconnect();
      }
    }
    throw new PartialApplyError(`${before['interface']} on ${jump.name} couldn't be put back (${last}).`);
  }

  /** Remove temporary addresses a previous run failed to clean up. */
  /** Adoptions under way: a sweep then would take the temporary address one is using. */
  private running = 0;

  get adopting(): boolean {
    return this.running > 0;
  }

  async cleanupOrphans(): Promise<number> {
    const devices = await query<DeviceRow>(
      `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, jump_host_id FROM devices`
    );
    let removed = 0;
    for (const d of devices) {
      let client: RouterOSClient | null = null;
      try {
        client = await this.connect(d);
        const addrs = await client.execute('/ip/address/print', { detail: '' });
        for (const a of addrs) {
          if ((a.comment || '').includes(TEMP_COMMENT)) {
            await client.execute('/ip/address/remove', { '.id': a['.id'] });
            removed++;
            console.log(`[Adopt] removed orphaned temp address ${a.address} from ${d.name}`);
          }
        }
      } catch {
        // An unreachable device cannot be cleaned now; the next sweep retries.
      } finally {
        client?.disconnect();
      }
    }
    return removed;
  }

  async adopt(req: AdoptionRequest): Promise<AdoptionResult> {
    this.running++;
    try {
      return await this.runAdoption(req);
    } finally {
      this.running--;
    }
  }

  private async runAdoption(req: AdoptionRequest): Promise<AdoptionResult> {
    const steps: AdoptionStep[] = [];
    const note = (step: string, ok: boolean, detail?: string) => {
      steps.push({ step, ok, detail });
      // detail can carry device-reported text (CodeQL alert #97).
      console.log(`[Adopt] ${ok ? 'ok  ' : 'FAIL'} ${logSafe(step)}${detail ? ` — ${logSafe(detail)}` : ''}`);
    };

    const candidate = (await this.listCandidates()).find(
      (c) => c.mac.toUpperCase() === req.mac.toUpperCase()
    );
    if (!candidate) return { ok: false, steps, error: `No unmanaged neighbour with MAC ${req.mac}` };
    if (!candidate.seenBy.includes(req.jumpHostId)) {
      return {
        ok: false, steps,
        error: `Device ${req.jumpHostId} cannot see ${req.mac}; it must be on the same broadcast domain`,
      };
    }

    const jump = await this.helperRow(req.jumpHostId);
    if (!jump) return { ok: false, steps, error: 'Jump host not found' };

    // How the manager will reach the new device, settled before anything is
    // changed and used for every connection to it.
    let via: number | null;
    try {
      via = await this.routeForAdopted(jump, req.siteId ?? null);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode !== 400) throw err;
      return {
        ok: false, steps,
        error: `${jump.name} is reached through a jump host of another site, which devices in this site can't use. ` +
          `Adopt the device into ${jump.name}'s site. Nothing was changed.`,
      };
    }

    const planVerdict = validatePlan(req.plan);
    if (!planVerdict.ok) return { ok: false, steps, error: planVerdict.reason };

    if (candidate.recommendation.mode !== 'adopt' && !req.force) {
      return {
        ok: false, steps,
        error: 'This device looks already configured (' + candidate.recommendation.reasons.join('; ') +
               '). Add it normally with its credentials, or confirm it is factory-default to continue.',
      };
    }

    // Where the jump host sees the target, so the temporary address goes on
    // that segment rather than on a guessed "bridge" (outside review C9).
    const seenOn = (await query<{ from_interface: string }>(
      `SELECT DISTINCT from_interface FROM topology_links
        WHERE from_device_id = $1 AND UPPER(neighbor_mac) = $2 AND from_interface IS NOT NULL`,
      [req.jumpHostId, candidate.mac]
    )).map((r) => r.from_interface);

    // A static address on the manager's own subnet is additionally checked for
    // reachability, since that is the case where a typo strands the device.
    // Addresses on a management VLAN are deliberately not second-guessed: the
    // manager has no visibility into that segment.
    if (req.plan.mode === 'static' && !req.plan.vlanId) {
      const reach = validateTargetAddress(
        req.plan.address, jump.ip_address, req.plan.prefix, [jump.ip_address]
      );
      if (!reach.ok) return { ok: false, steps, error: reach.reason };
    }

    const user = req.username || 'admin';
    const configure = (port: PortReport | null) => this.configureDevice({ req, jump, candidate, seenOn, note, user, port });
    const reach = async (ip: string, pw: string, attempts = 1): Promise<boolean> => {
      const ok = await this.verifyReachable(ip, user, pw, via, attempts);
      note(`manager reached ${ip} over the API${via != null ? ' through its jump host' : ''}`, ok);
      return ok;
    };

    // Can a factory device get through to the borrowed one at all (#702)? Only
    // a bridge with VLAN filtering is worth the look.
    let port: PortReport | null = null;
    let before: RosRow | null = null;
    try {
      const c = await this.connect(jump);
      try {
        const bridges = await c.execute('/interface/bridge/print');
        if (bridges.some((b) => b['vlan-filtering'] === 'true')) {
          ({ report: port, before } = await this.readPort(c, jump, candidate.mac));
        }
      } finally {
        c.disconnect();
      }
    } catch (err) {
      return { ok: false, steps, error: `Couldn't read ${jump.name}: ${(err as Error).message}. Nothing was changed.` };
    }

    let configured: Configured;
    if (!port || port.state === 'ready') {
      configured = await configure(port);
      if (!('error' in configured) && !(await reach(configured.ip, configured.password))) {
        configured = { error: `Configured, but ${configured.ip} is not answering the API from the manager` };
      }
    } else {
      const refusal = this.portRefusal(port, jump, req);
      if (refusal || !before) return { ok: false, steps, error: refusal ?? `Couldn't read ${port.port} on ${jump.name}. Nothing was changed.` };
      const opened = await this.withPortOpen(jump, port, before, req.userId ?? null, note, async () => {
        const r = await configure({ ...port!, access: tempVlanName(port!.tempVlan!) });
        if ('error' in r) return r;
        // Its tagged VLANs go through the port already, so the new address is
        // proven before the port, and with it the way back in, is closed.
        if (await reach(r.ip, r.password)) return r;
        return { error: `Configured, but ${r.ip} is not answering the API from the manager` };
      });
      configured = opened;
      if (!('error' in configured)) {
        const ok = await reach(configured.ip, configured.password, 4);
        if (!ok) {
          configured = {
            error: `${configured.ip} answered while ${port.port} on ${jump.name} was open, and stopped once it was put back. `
              + `Check that ${port.port} carries VLAN ${req.plan.vlanId} tagged. The factory address is still on the device, so it can be adopted again.`,
          };
        }
      }
    }
    if ('error' in configured) return { ok: false, steps, error: configured.error };
    const { ip, password, deviceType } = configured;

    if (req.removeFactoryAddress) {
      const dropped = await this.removeFactoryAddress(ip, user, password, via);
      note('removed factory 192.168.88.1 address', dropped.ok, dropped.detail);
    }

    const created = await createDeviceFromBody(
      {
        name: req.name || req.identity || `mikrotik-${req.mac.slice(-5).replace(':', '')}`,
        ip_address: ip,
        api_username: user,
        api_password: password,
        device_type: deviceType ?? 'router',
        jump_host_id: via,
      },
      this.poller,
      { siteId: req.siteId ?? null }
    );
    if (!created.ok) {
      note('registered in the manager', false, JSON.stringify(created.body));
      return { ok: false, steps, error: `Device configured but registration failed: ${JSON.stringify(created.body)}` };
    }
    note('registered in the manager', true);

    return { ok: true, steps, deviceId: Number(created.body.id) };
  }

  /** Why an adoption that needs the borrowed device's port opened can't go ahead, or null. */
  private portRefusal(port: PortReport, jump: DeviceRow, req: AdoptionRequest): string | null {
    const why = `The new device can't be reached through ${jump.name}: ${port.reason}`;
    if (port.state === 'blocked') return `${why} ${port.blocker} Nothing was changed.`;
    if (!req.plan.vlanId) {
      return `${why} Give it a management VLAN: once the port is put back, only tagged VLANs reach it. Nothing was changed.`;
    }
    if (!port.taggedVlans.includes(req.plan.vlanId)) {
      return `${why} And ${port.port} doesn't carry VLAN ${req.plan.vlanId} tagged, so the device couldn't be managed on it. `
        + `${port.taggedVlans.length ? `It carries ${port.taggedVlans.join(', ')}. ` : ''}Nothing was changed.`;
    }
    if (!req.preparePort) return `${why} Allow the port to be opened for a few minutes to adopt it. Nothing was changed.`;
    return null;
  }

  /**
   * Run part of an adoption with the borrowed device's port open to the new
   * one (#702). All of it, the closing included, is one Change Guard change:
   * a revert is armed on the borrowed device before the port is opened, so if
   * the manager dies or loses it part-way, the device puts the port back
   * itself. Script mode whatever the setting says, since a binary restore
   * would reboot a switch that other things depend on.
   */
  private async withPortOpen(
    jump: DeviceRow, port: PortReport, before: RosRow, userId: number | null,
    note: (step: string, ok: boolean, detail?: string) => void,
    work: () => Promise<Configured>,
  ): Promise<Configured> {
    const vid = port.tempVlan!;
    // Held in an object: the compiler can't see the callback below assign a plain variable.
    const state: { done: Configured | null } = { done: null };
    try {
      const outcome = await withSafeApply(jump, {
        kind: 'adoption.port', summary: `Open ${port.port} to adopt the device behind it`,
        mode: 'script', timeoutSec: PORT_REVERT_SEC, minTimeoutSec: PORT_REVERT_SEC, requireProtection: true, userId,
      }, async () => {
        let client: RouterOSClient | null = null;
        try {
          try {
            client = await this.connect(jump);
            await applySteps(prepareSteps(port.bridge!, port.port, before['.id'], vid), (s) => client!.execute(s.command, s.params));
          } finally {
            client?.disconnect();
          }
          note(`opened ${port.port} on ${jump.name}`, true, `untagged frames go to temporary VLAN ${vid}`);
          state.done = await work();
        } catch (err) {
          note(`opened ${port.port} on ${jump.name}`, false, (err as Error).message);
          state.done = { error: `Couldn't open ${port.port} on ${jump.name}: ${(err as Error).message}` };
        }
        // On every way out. Throws when it can't be proven, and the device then does it.
        await this.restorePort(jump, before, vid);
        note(`put ${port.port} on ${jump.name} back as it was`, true);
        return state.done;
      });
      if (outcome.autoReverting) {
        note(`checked ${jump.name} still answers`, false, 'it restores the port by itself within 10 minutes');
      } else if (outcome.revertMayFireAt) {
        note('removed the safety timer', false, `${jump.name} may restore these ports' settings, unchanged, once more`);
      }
      return state.done ?? { error: `${port.port} on ${jump.name} wasn't opened.` };
    } catch (err) {
      const message = (err as Error).message;
      if (err instanceof GuardRequiredError || !state.done) return { error: message };
      // The port couldn't be put back from here; the device does it itself.
      note(`put ${port.port} on ${jump.name} back as it was`, false, message);
      const set = state.done;
      return {
        error: `${message}${'error' in set ? ` Before that: ${set.error}`
          : ` The new device was set up at ${set.ip}: once the port is back, add it with its credentials.`}`,
      };
    }
  }

  /**
   * The part of an adoption that goes through the borrowed device: from the
   * temporary address to the new device's own. The temporary address is gone
   * again when this returns, whatever happened.
   */
  private async configureDevice(ctx: {
    req: AdoptionRequest; jump: DeviceRow; candidate: AdoptionCandidate; seenOn: string[];
    note: (step: string, ok: boolean, detail?: string) => void; user: string; port: PortReport | null;
  }): Promise<Configured> {
    const { req, jump, candidate, seenOn, note, user, port } = ctx;
    // The device's password as adoption goes: the one it came with, then the
    // new one once that is set and proven (#648).
    let password = req.password;
    let client: RouterOSClient | null = null;
    // Set before the add is sent, so cleanup runs even if the add's reply or
    // the read-back is lost (outside review C9).
    let temp: string | null = null;
    let learnedIp: string | null = null;
    let deviceType: ReturnType<typeof detectDeviceType> | undefined;

    try {
      client = await this.connect(jump);
      note(`connected to jump host ${jump.name}`, true);

      const [addrRows, bridgePorts, ifaces] = await Promise.all([
        client.execute('/ip/address/print', { detail: '' }),
        client.execute('/interface/bridge/port/print'),
        client.execute('/interface/print'),
      ]);
      // On a bridge with VLAN filtering, the interface in the VLAN the port's
      // untagged frames land in; the bridge itself often isn't in it (#702).
      const iface = port?.access ?? jumpInterface(seenOn, bridgePorts, ifaces);
      if (!iface) {
        return {
          error: `Couldn't tell which interface on ${jump.name} faces ${candidate.mac}. Nothing was changed.`,
        };
      }

      // A temporary address nobody on the segment is using (outside review
      // C9): the jump host's own list says nothing about other hosts.
      for (const option of tempAddressCandidates(candidate.address, addrRows.map((a) => a.address)).slice(0, 5)) {
        const check = await this.checkAddressFree(client, option, iface);
        if (check.free) { temp = option; break; }
        note(`temporary address ${option} is in use`, false, check.reason);
      }
      if (!temp) return { error: 'No free temporary address in the target subnet. Nothing was changed.' };

      const tempAddress = temp;
      await client.execute('/ip/address/add', { address: tempAddress, interface: iface, comment: TEMP_COMMENT });
      await sleep(2500);
      note(`temporary address ${tempAddress} on ${jump.name} ${iface}`, true);

      const ping = await client.execute('/ping', { address: candidate.address, count: '3' }, [], { timeoutMs: 20000 });
      const recv = Number((ping[ping.length - 1] || {}).received || 0);
      if (recv === 0) {
        note(`reached ${candidate.address}`, false, '0/3 replies');
        return { error: `${candidate.address} did not answer ping from ${jump.name}` };
      }
      note(`reached ${candidate.address}`, true, `${recv}/3 replies`);

      let headers = fetchAuthHeader(user, password);
      const rest = (op: RestOp) => this.rest(client!, candidate.address, headers, op);

      // A read first: it proves the password before anything is written, so a
      // wrong sticker password fails harmlessly instead of part-way through.
      const probe = await rest({ method: 'get', path: 'system/resource', describe: 'authenticate' });
      if (!probe.ok) {
        note('authenticated to target', false, probe.error);
        return {
          error: password
            ? 'Could not authenticate to the device. Check the password printed on the unit.'
            : "The device didn't accept an empty password. If it has one, enter it: it's printed on the unit.",
        };
      }
      note('authenticated to target', true);

      // The device answering on that address must be the one that was chosen
      // (outside review C9): two factory devices both sit on 192.168.88.1.
      const targetIfaces = await this.readMany(rest, 'interface');
      if (targetIfaces === null || !hasMac(targetIfaces, candidate.mac)) {
        note(`confirmed ${candidate.address} is ${candidate.mac}`, false);
        return {
          error: targetIfaces === null
            ? `Couldn't read the interfaces of the device at ${candidate.address} to confirm it is ${candidate.mac}. Nothing was changed.`
            : `The device answering at ${candidate.address} is not ${candidate.mac}. Nothing was changed. ` +
              'Another unadopted device may be on the same address; adopt one at a time.',
        };
      }
      note(`confirmed ${candidate.address} is ${candidate.mac}`, true);
      const boardName = this.parse(probe.data)?.['board-name'];
      deviceType = detectDeviceType(boardName, targetIfaces);

      // Last harmless moment. Neighbour discovery exposes only an address and
      // an identity, which is enough to *suggest* a flow but not enough to bet
      // someone's production switch on. Now that we are authenticated we can
      // look properly, and decline if this turns out to be a device already in
      // service rather than one out of its box.
      // A read that fails is not evidence of a clean device (outside review
      // C9): unread, the check refuses.
      const identity = await this.readOne(rest, 'system/identity');
      const addresses = await this.readMany(rest, 'ip/address');
      const users = await this.readMany(rest, 'user');
      if (!identity || addresses === null || users === null) {
        note('confirmed factory-default', false, 'could not read identity, addresses and users');
        return {
          error: "Couldn't read the device's identity, addresses and users to confirm it is factory-default. Nothing was changed.",
        };
      }
      const assessment = assessFactoryState({ identity: identity.name, boardName, addresses, users });

      // Authoritative, force or not: force only overrides the guess made
      // from neighbour data before connecting.
      if (!assessment.isFactory) {
        note('confirmed factory-default', false, assessment.warnings.join('; '));
        return {
          error:
            'This device does not look factory-default, so it was not modified: ' +
            assessment.warnings.join('; ') +
            '. Add it normally with its credentials — adoption would overwrite configuration it is already using.',
        };
      }
      note('confirmed factory-default', true, assessment.signals.join(', ') || undefined);

      const vlanName = req.plan.vlanId ? planInterface(req.plan) : null;
      if (vlanName && targetIfaces.some((i) => i.name === vlanName)) {
        note(`checked the name ${vlanName} is free`, false);
        return { error: `The device already has an interface called ${vlanName}. Choose another name. Nothing was changed.` };
      }

      // A new password goes on first (#648), and is proven by logging in with
      // it, so nothing else is changed on a device that would be left without
      // one, or with one nobody can log in with.
      if (req.newPassword) {
        const op = setPasswordOp(user, req.newPassword);
        const set = await rest(op);
        note(op.describe, set.ok, set.error);
        if (!set.ok) return { error: `Couldn't set the new password: ${set.error}. Nothing else was changed.` };
        password = req.newPassword;
        headers = fetchAuthHeader(user, password);
        const check = await rest({ method: 'get', path: 'system/resource', describe: 'log in with the new password' });
        note('logged in with the new password', check.ok, check.error);
        if (!check.ok) {
          return {
            error: 'The new password was set, but logging in with it failed. Nothing else was changed: ' +
                   'try logging in to the device with the new password.',
          };
        }
      }

      // Conflict check, from the jump host's own view of the segment. This is
      // the check whose absence would have let the flow assign an address that
      // was already answering — both halves are needed, see judgeConflict.
      if (req.plan.mode === 'static') {
        const conflict = await this.checkAddressFree(client, req.plan.address);
        if (!conflict.free) {
          note(`checked ${req.plan.address} is free`, false, conflict.reason);
          return {
            error: `${req.plan.address} is not free: ${conflict.reason}. Nothing was changed.`,
          };
        }
        note(`checked ${req.plan.address} is free`, true, 'no ARP entry, no ping reply');
      }

      // A management VLAN goes in the bridge's interface lists, or the
      // factory firewall drops management on it (#633). Unread, nothing is
      // written: adopting it anyway would strand the device.
      let lists: string[] = [];
      if (req.plan.vlanId) {
        const members = await this.readMany(rest, 'interface/list/member');
        if (members === null) {
          note('read interface lists', false);
          return {
            error: "Couldn't read the device's interface lists, which a management VLAN has to join. Nothing was changed.",
          };
        }
        lists = bridgeLists(members);
      }

      for (const op of buildPlanOps({ plan: req.plan, identity: req.identity, bridgeLists: lists })) {
        const r = await rest(op);
        note(op.describe, r.ok, r.error);
        if (!r.ok) return { error: `Failed to ${op.describe}: ${r.error}` };
        await sleep(2000);
      }

      if (req.plan.mode === 'dhcp') {
        // With DHCP the manager does not know where the device landed, so the
        // lease has to be read back before it can be registered. Binding is not
        // instant; a few polls beat one optimistic read.
        for (let attempt = 0; attempt < 6 && !learnedIp; attempt++) {
          await sleep(3000);
          learnedIp = leasedAddress((await this.readMany(rest, 'ip/dhcp-client')) ?? []);
        }
        if (!learnedIp) {
          return {
            error: `DHCP client added on ${planInterface(req.plan)} but no lease arrived. ` +
                   'Check that a DHCP server serves that segment.',
          };
        }
        note('received DHCP lease', true, learnedIp);
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    } finally {
      // Runs on every path, including the early returns above.
      client?.disconnect();
      if (temp) {
        const removed = await this.removeTempAddress(jump, temp);
        note('removed temporary address from jump host', removed.ok, removed.detail);
      }
    }

    return { ip: req.plan.mode === 'static' ? stripPrefix(req.plan.address) : (learnedIp as string), password, deviceType };
  }

  /**
   * Is this address free, as far as the jump host can tell?
   *
   * ARP and ping, because neither settles it alone: on the reference network
   * 192.168.0.64 replied to ping while absent from the ARP cache. A failure to
   * check is reported as "not free" rather than "free" — an unusable address is
   * an inconvenience, a duplicated one is an outage.
   */
  private async checkAddressFree(
    client: RouterOSClient, address: string, iface?: string
  ): Promise<{ free: boolean; reason?: string }> {
    try {
      // Ping first, then read ARP (outside review C9): the ping is what makes
      // a quiet host resolve, so ARP read before it misses that host.
      const ping = await client.execute('/ping', { address: stripPrefix(address), count: '3' }, [], { timeoutMs: 20000 });
      const replies = Number((ping[ping.length - 1] || {}).received || 0);
      const arp = await client.execute('/ip/arp/print', { detail: '' });
      let arpResolved = arp.some(
        (a) => stripPrefix(a.address || '') === stripPrefix(address) && arpRowResolved(a)
      );
      if (iface && !arpResolved) {
        // An address outside the jump host's own subnets isn't reachable by
        // ICMP or in its ARP table; an ARP request sent out the interface
        // still gets an answer from a host holding it.
        const arping = await client.execute('/ping', {
          address: stripPrefix(address), 'arp-ping': 'yes', interface: iface, count: '2',
        }, [], { timeoutMs: 15000 });
        arpResolved = Number((arping[arping.length - 1] || {}).received || 0) > 0;
      }
      return judgeConflict({ arpResolved, pingReplies: replies });
    } catch (e) {
      return {
        free: false,
        reason: `could not verify the address is free (${e instanceof Error ? e.message : String(e)})`,
      };
    }
  }

  /**
   * Remove the temporary address from the jump host, found by its address and
   * comment on a fresh connection, so it goes even when the add's reply was
   * lost or the adoption connection died. If this fails too, the comment lets
   * cleanupOrphans() find it.
   */
  private async removeTempAddress(jump: DeviceRow, temp: string): Promise<{ ok: boolean; detail?: string }> {
    let c: RouterOSClient | null = null;
    try {
      c = await this.connect(jump);
      const rows = (await c.execute('/ip/address/print', { detail: '' }))
        .filter((a) => stripPrefix(a.address || '') === stripPrefix(temp) && (a.comment || '').includes(TEMP_COMMENT));
      for (const r of rows) await c.execute('/ip/address/remove', { '.id': r['.id'] });
      return { ok: true, detail: rows.length ? undefined : 'not present' };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    } finally {
      c?.disconnect();
    }
  }

  private parse(data: string | undefined): Record<string, string> | null {
    if (!data) return null;
    try { return JSON.parse(data) as Record<string, string>; } catch { return null; }
  }

  /** Read a single-object REST menu (`system/identity`), or null if unreadable. */
  private async readOne(
    rest: (op: RestOp) => Promise<{ ok: boolean; data?: string }>,
    path: string
  ): Promise<Record<string, string> | null> {
    const r = await rest({ method: 'get', path, describe: `read ${path}` });
    if (!r.ok || !r.data) return null;
    try { return JSON.parse(r.data) as Record<string, string>; } catch { return null; }
  }

  /** Read a list REST menu (`ip/address`). Null when unreadable, never [] (C9). */
  private async readMany(
    rest: (op: RestOp) => Promise<{ ok: boolean; data?: string }>,
    path: string
  ): Promise<Record<string, string>[] | null> {
    const r = await rest({ method: 'get', path, describe: `read ${path}` });
    if (!r.ok || !r.data) return null;
    try {
      const parsed = JSON.parse(r.data);
      return Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
  }

  /** One REST call to the target, tunnelled through the jump host's `/tool/fetch`. */
  private async rest(
    client: RouterOSClient, target: string, headers: string, op: RestOp
  ): Promise<{ ok: boolean; data?: string; error?: string }> {
    const params: Record<string, string> = {
      url: `http://${target}/rest/${op.path}`,
      'http-method': op.method,
      'http-header-field': headers,
      output: 'user',
    };
    if (op.body) params['http-data'] = JSON.stringify(op.body);

    try {
      const res = await client.execute('/tool/fetch', params, [], { timeoutMs: 25000 });
      const row = res[res.length - 1] || {};
      if (row.status && row.status !== 'finished') {
        return { ok: false, error: `fetch status ${row.status}` };
      }
      return { ok: true, data: row.data };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // RouterOS REST answers a bad password with a 401 carrying no
      // www-authenticate header, which fetch reports as a parse error. Left raw
      // it reads like a protocol bug rather than a wrong password.
      if (/401/.test(msg)) return { ok: false, error: 'authentication rejected (401)' };
      return { ok: false, error: msg };
    }
  }

  /**
   * The route for a device being adopted: the site's default jump host, as
   * for any device added to the site; otherwise the route of the device it is
   * adopted through, whose segment it sits on. Throws when that is a jump host
   * the site may not use.
   */
  private async routeForAdopted(jump: DeviceRow, siteId: number | null): Promise<number | null> {
    const siteDefault = await chooseJumpHost(undefined, siteId, { siteDefault: true });
    if (siteDefault != null) return siteDefault;
    return chooseJumpHost(routeOf(jump), siteId, { siteDefault: false });
  }

  private async verifyReachable(ip: string, user: string, pass: string, via: number | null, attempts = 1): Promise<boolean> {
    for (let i = 0; i < attempts; i++) {
      if (i) await sleep(3000);
      if (await this.answersApi(ip, user, pass, via)) return true;
    }
    return false;
  }

  private async answersApi(ip: string, user: string, pass: string, via: number | null): Promise<boolean> {
    const c = new RouterOSClient(ip, 8728, user, pass, 15000, 30000, false, via);
    try {
      await c.connect();
      await c.execute('/system/resource/print');
      return true;
    } catch {
      return false;
    } finally {
      c.disconnect();
    }
  }

  private async removeFactoryAddress(
    ip: string, user: string, pass: string, via: number | null
  ): Promise<{ ok: boolean; detail?: string }> {
    const c = new RouterOSClient(ip, 8728, user, pass, 15000, 30000, false, via);
    try {
      await c.connect();
      const addrs = await c.execute('/ip/address/print', { detail: '' });
      const factory = addrs.find((a) => stripPrefix(a.address || '') === '192.168.88.1');
      if (!factory) return { ok: true, detail: 'not present' };
      await c.execute('/ip/address/remove', { '.id': factory['.id'] });
      return { ok: true };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    } finally {
      c.disconnect();
    }
  }

  private async connect(d: DeviceRow): Promise<RouterOSClient> {
    const c = new RouterOSClient(
      d.ip_address, d.api_port || 8728, d.api_username,
      decrypt(d.api_password_encrypted), 15000, 30000, usesApiTls(d), routeOf(d),
    );
    await c.connect();
    return c;
  }
}

interface DeviceRow {
  id: number;
  name: string;
  ip_address: string;
  api_port: number;
  api_tls?: boolean | null;
  api_username: string;
  api_password_encrypted: string;
  jump_host_id: number | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const deviceAdoptionService = new DeviceAdoptionService();
