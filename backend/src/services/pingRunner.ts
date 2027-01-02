/**
 * Sending the pings (#708): MikroMan's own, and a router's over the API.
 *
 * MikroMan's image has a ping that opens an unprivileged ICMP socket, which
 * Docker allows by default (net.ipv4.ping_group_range), or a raw one with the
 * NET_RAW the compose file grants. Where a platform allows neither, ping says
 * so and the target is Unknown, never Offline.
 */
import { execFile } from 'child_process';
import { queryOne } from '../config/database';
import { DeviceCollector, type DeviceRow } from './mikrotik/DeviceCollector';
import { RouterOSTrapError } from './mikrotik/RouterOSClient';
import { pingArgs, readPing, readRouterPing, type PingResult } from '../utils/pingOutput';

const CANNOT: PingResult = { result: 'unknown', reason: 'cannot_ping' };

/** One ping from MikroMan. The address is an argument of its own, checked to be an IP address. */
export function pingAddress(address: string): Promise<PingResult> {
  const args = pingArgs(address);
  if (!args) return Promise.resolve(CANNOT);
  return new Promise((resolve) => {
    execFile('ping', args, { timeout: 5_000, maxBuffer: 64 * 1024, env: { PATH: process.env.PATH, LC_ALL: 'C' } }, (err, stdout, stderr) => {
      // No such program, or killed at the time limit: no verdict.
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve(code === null ? CANNOT : readPing({ code, stdout, stderr }));
    });
  });
}

/**
 * Pings from one router, over one API session, one after the other until the
 * deadline; addresses it didn't get to are left out. /ping only sends echoes:
 * nothing on the router changes. It needs the account's `test` policy.
 */
export async function pingFromRouter(deviceId: number, addresses: readonly string[], deadline: number): Promise<Map<string, PingResult>> {
  const out = new Map<string, PingResult>();
  const device = await queryOne<DeviceRow>(`SELECT * FROM devices WHERE id = $1`, [deviceId]).catch(() => null);
  if (!device) return new Map(addresses.map((a) => [a, CANNOT]));
  let collector: DeviceCollector | null = null;
  try {
    // Throws for a saved password that can't be read.
    collector = new DeviceCollector(device, { connectTimeoutMs: 8_000, readTimeoutMs: 8_000 });
    await collector.connect();
    for (const address of addresses) {
      if (Date.now() > deadline) break;
      try {
        out.set(address, readRouterPing(await collector.exec('/ping', { address, count: '1' })));
      } catch (e) {
        // The router refused this one; the session is fine.
        if (!(e instanceof RouterOSTrapError)) throw e;
        if (!/permission|not permitted|policy/i.test(e.message)) { out.set(address, CANNOT); continue; }
        for (const a of addresses) out.set(a, { result: 'unknown', reason: 'no_permission' });
        break;
      }
    }
  } catch {
    // Not reachable, or the session broke: nothing is known from here.
    for (const a of addresses) if (!out.has(a)) out.set(a, CANNOT);
  } finally {
    collector?.disconnect();
  }
  return out;
}
