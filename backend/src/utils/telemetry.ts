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
  /** The stable release line ("1.2") answered on (yes or no thanks); not asked again on it. */
  asked_line?: string;
  /** The report's schema when last answered: a newer one asks again, yes or no. */
  answered_schema?: number;
  /** Closed without answering on this version: asked again at the next update. */
  later_version?: string;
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

/** The report changed since this install last answered: ask again, whatever the answer was. */
export function reportChanged(state: TelemetryState, schema = TELEMETRY_SCHEMA): boolean {
  // Answered at all: on a stable line, or (a beta, or Settings) with the schema
  // noted. Installs that answered before the schema was noted had schema 1.
  const answered = state.asked_line !== undefined || state.answered_schema !== undefined;
  return answered && (state.answered_schema ?? 1) < schema;
}

/**
 * Whether a fleet admin should see the question on this version:
 *   - sharing already: only when what's sent has changed since they said yes;
 *   - otherwise on a stable release, unless they said no thanks on this
 *     release line (and the report hasn't changed since), or closed it
 *     without answering on this very version (asked again at the next update).
 * Betas never ask, except to tell someone sharing that the report changed.
 */
export function shouldAsk(enabled: boolean, state: TelemetryState, version: string, schema = TELEMETRY_SCHEMA): boolean {
  // Closed without an answer on this version: not again until the next update.
  if (state.later_version === version) return false;
  if (enabled) return reportChanged(state, schema);
  const line = stableLine(version);
  if (!line) return false;
  if (reportChanged(state, schema)) return true;
  return state.asked_line !== line;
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
