/**
 * Devices added over SSH only (#174). See utils/sshOnly.ts for the pure half.
 *
 * While the API is off the poller calls pollSshOnlyDevice(): it reads the
 * device's basics over SSH (which is also how it knows the device is up), and
 * every so often tries the API. When the API answers, promoteToApi() turns the
 * device into an ordinary one and a full sync starts.
 */
import { query } from '../config/database';
import { fit } from '../utils/fit';
import { logSafe } from '../utils/logSafe';
import { runSshCommand, type SshExecDevice } from './sshExec';
import { pinIdentity } from './identityPins';
import { noteRosVersion } from './rosChanges';
import type { ApiCheck } from './apiCheck';
import {
  SSH_INFO_COMMAND, parseSshInfo, looksLikeRouterOs, type SshInfo,
} from '../utils/sshOnly';

export interface SshOnlyDevice extends SshExecDevice {
  api_port: number;
  api_tls?: boolean | null;
  api_username: string;
  api_password_encrypted: string;
  name_locked?: boolean;
}

/** Read the device's basics over SSH. Throws when SSH fails or the login isn't to RouterOS. */
export async function readSshInfo(
  device: SshExecDevice,
  opts: { timeoutMs?: number; onHostKey?: (fingerprint: string) => void } = {},
): Promise<SshInfo> {
  const { output } = await runSshCommand(device, SSH_INFO_COMMAND, opts.timeoutMs ?? 20_000, { onHostKey: opts.onHostKey });
  const info = parseSshInfo(output);
  if (!looksLikeRouterOs(info)) {
    throw new Error('Logged in over SSH, but the device did not answer like RouterOS.');
  }
  return info;
}

/**
 * The API answers: from now on this is an ordinary device. The certificate seen
 * now is pinned (as when a device is added over the API), and the caller
 * schedules the full sync.
 */
export async function promoteToApi(device: SshOnlyDevice, check: Extract<ApiCheck, { ok: true }>): Promise<void> {
  await query(
    `UPDATE devices SET ssh_only = FALSE, api_port = $2, api_checked_at = NOW(), api_check_error = NULL, updated_at = NOW()
      WHERE id = $1`,
    [device.id, check.port],
  );
  if (check.tlsFingerprint) await pinIdentity(device.id, 'api-tls', check.tlsFingerprint).catch(() => {});
  await query(
    `INSERT INTO events (device_id, event_time, severity, topic, message) VALUES ($1, NOW(), 'info', 'manager', $2)`,
    [device.id, `The RouterOS API now answers (port ${check.port}), so ${device.name.trim()} is managed over the API from now on.`],
  ).catch(() => {});
  console.log(`[sshOnly] ${logSafe(device.name)}: API answers on ${check.port}; no longer SSH only`);
}

/**
 * Keep an SSH-only device's details current: identity, version, model,
 * serial, as the API poll would. Marks it online; throws if SSH fails, which
 * the poller records as offline in the usual way.
 */
export async function refreshOverSsh(device: SshOnlyDevice, checkedInfo?: SshInfo): Promise<SshInfo> {
  const info = checkedInfo ?? await readSshInfo(device);
  const name = !device.name_locked && info.identity ? info.identity : null;
  const [was] = await query<{ was_version: string | null; was_serial: string | null }>(
    `UPDATE devices SET
       status = 'online', last_seen = NOW(), force_add_pending = FALSE,
       name = COALESCE($2, name),
       model = COALESCE($3, model),
       serial_number = COALESCE(
         (SELECT $4::text WHERE NOT EXISTS (SELECT 1 FROM devices o WHERE o.serial_number = $4::text AND o.id <> $1)),
         serial_number),
       firmware_version = COALESCE($5, firmware_version),
       ros_version = COALESCE($6, ros_version),
       architecture = COALESCE($7, architecture),
       ros_identity = COALESCE($8, ros_identity),
       updated_at = NOW()
     FROM (SELECT id AS was_id, ros_version AS was_version, serial_number AS was_serial FROM devices WHERE id = $1 FOR UPDATE) was
     WHERE id = was.was_id
     RETURNING was.was_version, was.was_serial`,
    [device.id, fit(name, 100), fit(info.model, 100), fit(info.serial, 50), fit(info.firmware, 50),
     fit(info.rosVersion, 20), fit(info.architecture, 32), fit(info.identity, 255)],
  );
  if (was) await noteRosVersion(device.id, { version: was.was_version, serial: was.was_serial }, { version: info.rosVersion, serial: info.serial });
  return info;
}
