/**
 * Anonymous usage statistics: the rules, without I/O (services/telemetry does
 * the sending).
 *
 * Off unless a fleet admin turns it on. Once a day an install that opted in
 * sends its version and how many devices, sites and clients it has, with a
 * random install id. Nothing else: no names, addresses, MACs or settings.
 */
import { parseMtmVersion } from './mtmVersion';

/** Overridable for testing against a local copy of the endpoint (telemetry/). */
export const TELEMETRY_URL = process.env.MTM_TELEMETRY_URL || 'https://mtm-telemetry.2guystek.tv/v1/report';

export const TELEMETRY_SCHEMA = 1;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Each report goes out a random time within this after the day is up, so installs don't all send at once. */
export const JITTER_MS = 60 * 60 * 1000;

/** What one report carries, exactly. */
export interface TelemetryPayload {
  schema: number;
  install_id: string;
  version: string;
  devices: number;
  sites: number;
  clients: number;
}

/** Kept in app_settings as `telemetry_state`. */
export interface TelemetryState {
  /** The stable release line ("1.2") last asked about; not asked again on it. */
  asked_line?: string;
  last_sent_at?: string;
  /** "ok", or why the last report didn't go through. */
  last_result?: string;
  next_due_at?: string;
}

/**
 * The stable release line a version belongs to: "1.2" for 1.2.0 and 1.2.5,
 * null for a beta or release candidate. Asking once per line means a new
 * stable release asks, and fixes and betas never do.
 */
export function stableLine(version: string): string | null {
  const v = parseMtmVersion(version);
  if (!v || v.rank !== 4) return null;
  return `${v.nums[0]}.${v.nums[1]}`;
}

/** Whether a fleet admin should see the one-time question on this version. */
export function shouldAsk(enabled: boolean, state: TelemetryState, version: string): boolean {
  if (enabled) return false;
  const line = stableLine(version);
  return !!line && state.asked_line !== line;
}

/** When the next report is due after one at `sentAt`. */
export function nextDue(sentAt: number, rand: number = Math.random()): number {
  return sentAt + DAY_MS + Math.floor(rand * JITTER_MS);
}

export function isDue(state: TelemetryState, now: number): boolean {
  if (!state.next_due_at) return true;
  const due = Date.parse(state.next_due_at);
  return !Number.isFinite(due) || due <= now;
}

const count = (n: unknown): number => {
  const v = Number(n);
  return Number.isSafeInteger(v) && v >= 0 ? v : 0;
};

export function buildPayload(installId: string, version: string, counts: { devices: unknown; sites: unknown; clients: unknown }): TelemetryPayload {
  return {
    schema: TELEMETRY_SCHEMA,
    install_id: installId,
    version,
    devices: count(counts.devices),
    sites: count(counts.sites),
    clients: count(counts.clients),
  };
}
