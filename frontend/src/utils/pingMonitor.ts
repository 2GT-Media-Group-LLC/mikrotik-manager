/** Ping monitoring (#708): the words, and the checks the server makes too. */
import type { MonitorInfo, MonitorPeriod, MonitorReason, MonitorState, NodeMonitor } from '../services/api';
import { formatSpan } from './maintenanceWindows';

export const STATE_LABEL: Record<MonitorState, string> = { online: 'Online', offline: 'Offline', unknown: 'Unknown' };
/** Theme variables, so both themes get their own shade. */
export const STATE_COLOR: Record<MonitorState, string> = { online: 'var(--good)', offline: 'var(--bad)', unknown: 'var(--ink-4)' };

const REASON: Record<MonitorReason, string> = {
  no_address: 'No address is known to ping.',
  not_resolved: 'Its name has no address MikroMan can ping.',
  address_moved: 'Another client has its last address now, so it isn’t pinged until it has one of its own.',
  cannot_ping: 'MikroMan can’t ping this address from here, and no router could do it instead.',
  no_permission: 'Its site’s router would have to ping it, but MikroMan’s account there isn’t allowed to (the “test” policy).',
  behind: 'Something it’s behind is down.',
  site_down: 'Its site isn’t answering.',
  own_network: 'Nothing answers MikroMan, so this may be MikroMan’s own network.',
  not_running: 'MikroMan wasn’t running.',
  never_answered: 'It has never answered ping. Some computers and firewalls don’t.',
};

/** Why it's in the state it's in, when there's more to say than the state. */
export function reasonText(reason: MonitorReason | null, behind?: { name: string | null } | null): string | null {
  if (reason === 'behind' && behind?.name) return `${behind.name}, which it’s behind, is down.`;
  return reason ? REASON[reason] ?? null : null;
}

export function formatLatency(ms: number | null | undefined): string | null {
  if (ms == null) return null;
  return ms < 1 ? '< 1 ms' : ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

/** "99.95%", and never "100%" for less. */
export function formatUptime(pct: number | null | undefined): string {
  if (pct == null) return '—';
  return pct >= 100 ? '100%' : pct <= 0 ? '0%' : `${Math.min(pct, 99.99).toFixed(2)}%`;
}

/** "Online · 3.2 ms" on a map card. */
export function shortStatus(m: NodeMonitor): string {
  return [STATE_LABEL[m.state], m.state === 'online' ? formatLatency(m.latency_ms) : null].filter(Boolean).join(' · ');
}

export const INTERVALS: { sec: number; label: string }[] = [
  { sec: 30, label: '30 seconds' }, { sec: 60, label: '1 minute' }, { sec: 120, label: '2 minutes' }, { sec: 300, label: '5 minutes' },
  { sec: 600, label: '10 minutes' }, { sec: 1800, label: '30 minutes' }, { sec: 3600, label: '1 hour' },
];

/** The choices, with the current one among them when it was set over the API. */
export function intervalChoices(current: number): { sec: number; label: string }[] {
  return INTERVALS.some((i) => i.sec === current) ? INTERVALS
    : [...INTERVALS, { sec: current, label: `${current} seconds` }].sort((a, b) => a.sec - b.sec);
}

export interface MonitorForm { enabled: boolean; intervalSec: number; failThreshold: string }

export const monitorForm = (m?: Pick<MonitorInfo, 'enabled' | 'interval_sec' | 'fail_threshold'> | null): MonitorForm =>
  ({ enabled: !!m?.enabled, intervalSec: m?.interval_sec ?? 60, failThreshold: String(m?.fail_threshold ?? 3) });

/** What the server would refuse; null when it can be saved. */
export function monitorFormError(f: MonitorForm): string | null {
  return !f.enabled || /^([1-9]|10)$/.test(f.failThreshold.trim()) ? null : 'The number of missed pings must be a whole number from 1 to 10.';
}

export const monitorChanged = (f: MonitorForm, m?: MonitorInfo | null): boolean => {
  const was = monitorForm(m);
  return f.enabled !== was.enabled || (f.enabled && (f.intervalSec !== was.intervalSec || f.failThreshold.trim() !== was.failThreshold));
};

/** "offline after about 3 minutes" for what's set. */
export function offlineAfter(f: MonitorForm): string {
  const sec = f.intervalSec * (Number(f.failThreshold) || 1);
  return sec < 120 ? `${sec} seconds` : formatSpan(sec);
}

/** The periods as parts of a strip from `from` to `to`, oldest first; time before the first is a gap. */
export function stripSegments(periods: readonly MonitorPeriod[], from: number, to: number): { state: MonitorState | null; start: number; end: number; pct: number; reason: MonitorReason | null }[] {
  const out: { state: MonitorState | null; start: number; end: number; pct: number; reason: MonitorReason | null }[] = [];
  const add = (state: MonitorState | null, start: number, end: number, reason: MonitorReason | null) => {
    if (end > start) out.push({ state, start, end, reason, pct: ((end - start) / (to - from)) * 100 });
  };
  let at = from;
  for (const p of [...periods].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    const start = Math.max(at, Math.min(to, Date.parse(p.started_at)));
    const end = Math.min(to, p.ended_at ? Date.parse(p.ended_at) : to);
    add(null, at, start, null);
    add(p.state, start, end, p.reason);
    at = Math.max(at, end);
  }
  add(null, at, to, null);
  return out;
}
