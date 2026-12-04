/**
 * Anonymous usage statistics: turning them on and off, the one-time question,
 * and the daily report (rules in utils/telemetry).
 *
 * Settings (app_settings):
 *   telemetry_enabled     true only when a fleet admin turned it on
 *   telemetry_install_id  random UUID, made when turned on, deleted when turned off
 *   telemetry_state       asked_line, answered_schema, later_version, last_sent_at, last_result, next_due_at
 *
 * The API container runs this; poll workers don't. A report that fails isn't
 * retried until the next day, so an isolated network never sees an error.
 */
import { randomUUID } from 'crypto';
import { query } from '../config/database';
import { APP_VERSION } from '../utils/appVersion';
import { INFRA_MAC } from '../utils/clientPorts';
import { logSafe } from '../utils/logSafe';
import {
  TELEMETRY_URL, TELEMETRY_SCHEMA, buildPayload, isDue, nextDue, shouldAsk, stableLine, reportChanged,
  type TelemetryPayload, type TelemetryState,
} from '../utils/telemetry';

const KEYS = ['telemetry_enabled', 'telemetry_install_id', 'telemetry_state'];
/** How often to look whether a report is due. */
const CHECK_MS = 60 * 60 * 1000;
/** The first look after a start, so a restart loop doesn't send a burst. */
const FIRST_CHECK_MS = 10 * 60 * 1000;
const SEND_TIMEOUT_MS = 10_000;

interface Stored {
  enabled: boolean;
  installId: string | null;
  state: TelemetryState;
}

async function readStored(): Promise<Stored> {
  const rows = await query<{ key: string; value: unknown }>(
    `SELECT key, value FROM app_settings WHERE key = ANY($1::text[])`, [KEYS]);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const id = map.get('telemetry_install_id');
  const state = map.get('telemetry_state');
  return {
    enabled: map.get('telemetry_enabled') === true,
    installId: typeof id === 'string' && id ? id : null,
    state: state && typeof state === 'object' ? (state as TelemetryState) : {},
  };
}

async function put(key: string, value: unknown): Promise<void> {
  await query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [key, JSON.stringify(value)]);
}

async function patchState(patch: Partial<TelemetryState>): Promise<void> {
  const { state } = await readStored();
  await put('telemetry_state', { ...state, ...patch });
}

/** The counts a report carries. Clients: distinct MACs seen in the last day, not network equipment. */
export async function currentCounts(): Promise<{ devices: number; sites: number; clients: number }> {
  const row = await query<{ devices: string; sites: string; clients: string }>(
    `SELECT (SELECT COUNT(*) FROM devices) AS devices,
            (SELECT COUNT(*) FROM sites) AS sites,
            (SELECT COUNT(DISTINCT LOWER(c.mac_address)) FROM clients c
              WHERE c.last_seen > NOW() - INTERVAL '24 hours' AND NOT ${INFRA_MAC}) AS clients`);
  return {
    devices: Number(row[0]?.devices ?? 0),
    sites: Number(row[0]?.sites ?? 0),
    clients: Number(row[0]?.clients ?? 0),
  };
}

export interface TelemetryView {
  enabled: boolean;
  /** Ask this fleet admin the one-time question now. */
  ask: boolean;
  /** Sharing, and asked because what's sent has changed since they said yes. */
  changed: boolean;
  /** Exactly what the next report sends. Before it's turned on, the id is a placeholder. */
  preview: TelemetryPayload;
  endpoint: string;
  last_sent_at: string | null;
  last_result: string | null;
}

const PLACEHOLDER_ID = '(a random id, made when you turn this on)';

export async function telemetryView(): Promise<TelemetryView> {
  const s = await readStored();
  return {
    enabled: s.enabled,
    ask: shouldAsk(s.enabled, s.state, APP_VERSION),
    changed: s.enabled && reportChanged(s.state),
    preview: buildPayload(s.installId ?? PLACEHOLDER_ID, APP_VERSION, await currentCounts()),
    endpoint: TELEMETRY_URL,
    last_sent_at: s.state.last_sent_at ?? null,
    last_result: s.state.last_result ?? null,
  };
}

/**
 * Turn it on or off. Either answers the one-time question for this stable
 * line. On: a new install id, and the first report straight away. Off: the id
 * is deleted, so turning it on again later starts as a new install.
 */
export async function setTelemetryEnabled(on: boolean): Promise<void> {
  const line = stableLine(APP_VERSION);
  if (on) {
    const { installId } = await readStored();
    if (!installId) await put('telemetry_install_id', randomUUID());
    await put('telemetry_enabled', true);
    await patchState({ ...(line ? { asked_line: line } : {}), answered_schema: TELEMETRY_SCHEMA, later_version: undefined, next_due_at: undefined });
    console.log('[telemetry] anonymous usage statistics turned on');
    sendTelemetryIfDue().catch(() => {});
  } else {
    await put('telemetry_enabled', false);
    await query(`DELETE FROM app_settings WHERE key = 'telemetry_install_id'`);
    await patchState({ ...(line ? { asked_line: line } : {}), answered_schema: TELEMETRY_SCHEMA, later_version: undefined, next_due_at: undefined });
    console.log('[telemetry] anonymous usage statistics turned off; install id deleted');
  }
}

/**
 * "No thanks": not asked again on this stable release line (unless what's
 * sent changes). `later` (the question closed without an answer): asked again
 * at the next update.
 */
export async function dismissTelemetryQuestion(later = false): Promise<void> {
  if (later) { await patchState({ later_version: APP_VERSION }); return; }
  const line = stableLine(APP_VERSION);
  await patchState({ ...(line ? { asked_line: line } : {}), answered_schema: TELEMETRY_SCHEMA, later_version: undefined });
}

let sending = false;

/** Send a report when it's on and one is due. */
export async function sendTelemetryIfDue(now: number = Date.now()): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    const s = await readStored();
    if (!s.enabled || !s.installId || !isDue(s.state, now)) return;
    const payload = buildPayload(s.installId, APP_VERSION, await currentCounts());
    let result: string;
    try {
      const res = await fetch(TELEMETRY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      result = res.ok ? 'ok' : `HTTP ${res.status}`;
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      result = e.name === 'TimeoutError' ? 'timed out' : (e.cause?.code ?? e.message ?? 'failed');
    }
    await patchState({
      last_sent_at: new Date(now).toISOString(),
      last_result: result,
      next_due_at: new Date(nextDue(now)).toISOString(),
    });
    console.log(`[telemetry] usage report ${result === 'ok' ? 'sent' : `not sent (${logSafe(result)})`}: `
      + `${payload.devices} devices, ${payload.sites} sites, ${payload.clients} clients, version ${payload.version}`);
  } catch (err) {
    console.warn(`[telemetry] usage report skipped: ${logSafe((err as Error).message)}`);
  } finally {
    sending = false;
  }
}

/** The hourly look, from the API container's startup. */
export function startTelemetry(): void {
  setTimeout(() => {
    sendTelemetryIfDue().catch(() => {});
    setInterval(() => { sendTelemetryIfDue().catch(() => {}); }, CHECK_MS).unref();
  }, FIRST_CHECK_MS).unref();
}
