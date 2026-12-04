/**
 * Make a support file (supout.rif) on a device and bring it back (#483).
 *
 * `/system/sup-output` writes the file to the device's storage; `/file/read`
 * returns it over the API (RouterOS 7.13 and later), and it's removed from
 * the device straight away. The manager doesn't decode or keep it: the
 * browser decodes it, and the copy here is dropped once collected, or after
 * 15 minutes.
 *
 * Making one is heavy work for the device (a few seconds on most hardware,
 * minutes on a slow or emulated one), so it runs as a job: start it, ask how
 * it's going, collect the file.
 */
import { randomBytes } from 'crypto';
import { query } from '../config/database';
import { decrypt } from '../utils/crypto';
import { usesApiTls } from '../utils/apiTls';
import { logSafe } from '../utils/logSafe';
import { RouterOSClient } from './mikrotik/RouterOSClient';
import { routeOf } from './jumpHosts';
import { apiExportSupported, spaceProblem } from './apiExport';

/** Our files only: nothing else on the device is ever removed. */
export const SUPPORT_FILE = /^mtm-supout-[0-9a-f]{12}\.rif$/;
const CHUNK = 32_768;
/** Room asked for: a wAP ax's was 806 KB (7.25.2); most are smaller. */
const ESTIMATE_BYTES = 1.5 * 1024 * 1024;
/** Refused past this: no real support file is near it. */
const MAX_BYTES = 200 * 1024 * 1024;
/** How long making it may take. */
const MAKE_TIMEOUT_MS = 20 * 60_000;
/** How long a finished file waits to be collected. */
const KEEP_MS = 15 * 60_000;
/** Between looks at the file's size while the device finishes writing it; shorter in tests. */
export const timing = { settleMs: 2_000 };

export type SupportFileStatus = 'running' | 'ready' | 'failed';

interface Job {
  deviceId: number;
  status: SupportFileStatus;
  step: string;
  startedAt: number;
  finishedAt?: number;
  data?: Buffer;
  error?: string;
  timer?: ReturnType<typeof setTimeout>;
}

const jobs = new Map<number, Job>();

export interface SupportFileView {
  status: SupportFileStatus | 'none';
  step?: string;
  started_at?: string;
  finished_at?: string;
  bytes?: number;
  error?: string;
}

export function supportFileStatus(deviceId: number): SupportFileView {
  const j = jobs.get(deviceId);
  if (!j) return { status: 'none' };
  return {
    status: j.status, step: j.step, started_at: new Date(j.startedAt).toISOString(),
    ...(j.finishedAt ? { finished_at: new Date(j.finishedAt).toISOString() } : {}),
    ...(j.data ? { bytes: j.data.length } : {}),
    ...(j.error ? { error: j.error } : {}),
  };
}

/** Hand over a finished file, once: the copy here is then dropped. */
export function takeSupportFile(deviceId: number): Buffer | null {
  const j = jobs.get(deviceId);
  if (!j || j.status !== 'ready' || !j.data) return null;
  if (j.timer) clearTimeout(j.timer);
  jobs.delete(deviceId);
  return j.data;
}

interface DeviceRow {
  id: number; name: string; ip_address: string; api_port: number; api_tls: boolean | null;
  api_username: string; api_password_encrypted: string; ssh_only: boolean; ros_version: string | null;
  jump_host_id: number | null;
}

/** Start making one; a job already running for the device is left to finish. */
export async function startSupportFile(deviceId: number): Promise<SupportFileView> {
  const running = jobs.get(deviceId);
  if (running?.status === 'running') return supportFileStatus(deviceId);
  if (running?.timer) clearTimeout(running.timer);
  const [d] = await query<DeviceRow>(
    `SELECT id, name, ip_address, api_port, api_tls, api_username, api_password_encrypted, ssh_only, ros_version, jump_host_id
       FROM devices WHERE id = $1`, [deviceId]);
  if (!d) throw new Error('Device not found');
  const job: Job = { deviceId, status: 'running', step: 'Connecting', startedAt: Date.now() };
  jobs.set(deviceId, job);
  void make(job, d);
  return supportFileStatus(deviceId);
}

function finish(job: Job, patch: Partial<Job>): void {
  Object.assign(job, patch, { finishedAt: Date.now() });
  job.timer = setTimeout(() => { if (jobs.get(job.deviceId) === job) jobs.delete(job.deviceId); }, KEEP_MS);
  job.timer.unref?.();
}

async function make(job: Job, d: DeviceRow): Promise<void> {
  if (d.ssh_only) {
    finish(job, { status: 'failed', error: 'This device is managed over SSH only. Make the file in Winbox (Files → Make Supout.rif) and open it here.' });
    return;
  }
  if (!apiExportSupported(d.ros_version)) {
    finish(job, { status: 'failed', error: `RouterOS ${d.ros_version} can't hand files over the API (it needs 7.13 or later). Make the file in Winbox (Files → Make Supout.rif) and open it here.` });
    return;
  }
  let password: string;
  try { password = decrypt(d.api_password_encrypted); } catch { finish(job, { status: 'failed', error: "The device's stored password couldn't be read." }); return; }
  const c = new RouterOSClient(d.ip_address, d.api_port, d.api_username, password, 10_000, MAKE_TIMEOUT_MS, usesApiTls(d), routeOf(d));
  const file = `mtm-supout-${randomBytes(6).toString('hex')}`;
  const name = `${file}.rif`;
  try {
    await c.connect();
    // Ours left behind by a run that stopped: they take the room this one needs.
    const files = await c.execute('/file/print', {}, []).catch(() => [] as Record<string, string>[]);
    for (const f of files) {
      if (SUPPORT_FILE.test(f['name'] ?? '')) await c.execute('/file/remove', { numbers: f['name'] }).catch(() => {});
    }
    const [res] = await c.execute('/system/resource/print');
    const problem = spaceProblem(Number(res?.['free-hdd-space']), Number(res?.['total-hdd-space']), ESTIMATE_BYTES,
      { factor: 1, what: 'making a support file' });
    if (problem) throw new Error(`Not made: ${problem}.`);

    job.step = 'Making the support file on the device';
    await c.execute('/system/sup-output', { name: file }, [], { timeoutMs: MAKE_TIMEOUT_MS });

    // Written in the background on some versions: wait until its size settles.
    job.step = 'Waiting for the device to finish writing it';
    let size = -1;
    for (let i = 0, last = -2; i < 30; i++) {
      const [entry] = await c.execute('/file/print', {}, [`?name=${name}`]);
      size = Number(entry?.['size'] ?? -1);
      if (size > 0 && size === last) break;
      last = size;
      await new Promise((r) => setTimeout(r, timing.settleMs));
    }
    if (!(size > 0)) throw new Error('The support file did not appear on the device.');
    if (size > MAX_BYTES) throw new Error(`The support file is ${Math.round(size / 1048576)} MB, larger than the ${MAX_BYTES / 1048576} MB the manager reads.`);

    const parts: Buffer[] = [];
    let offset = 0;
    while (offset < size) {
      job.step = `Reading it back (${Math.round((offset / size) * 100)}%)`;
      const chunk = await c.readFileChunk(name, offset, CHUNK);
      if (chunk.length === 0) break;
      parts.push(chunk);
      offset += chunk.length;
    }
    if (offset !== size) throw new Error(`Read ${offset} of the support file's ${size} bytes.`);
    finish(job, { status: 'ready', step: 'Ready', data: Buffer.concat(parts) });
    console.log(`[support-file] ${logSafe(d.name)}: support file made and read (${size} bytes)`);
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    finish(job, {
      status: 'failed',
      error: /no such command/i.test(msg) ? 'This RouterOS has no way to hand files over the API (it needs 7.13 or later).'
        : /permission|not allowed|policy/i.test(msg) ? `The API user isn't allowed to make or read files (${msg}).`
        : msg,
    });
    console.warn(`[support-file] ${logSafe(d.name)}: ${logSafe(msg)}`);
  } finally {
    // Removed from the device whatever happened: it describes the whole router.
    await c.execute('/file/remove', { numbers: name }).catch(() => {});
    c.disconnect();
  }
}

/** For tests. */
export function resetSupportFileJobs(): void {
  for (const j of jobs.values()) if (j.timer) clearTimeout(j.timer);
  jobs.clear();
}
