/**
 * A custom time range on the Sessions page (#666), from two datetime-local
 * values (local time, no zone). Null without a valid start, or when the end
 * isn't after the start. An empty end means "until now".
 */
export function customWindow(from: string, to: string): { since: string; until: string | null } | null {
  if (!from) return null;
  const since = new Date(from);
  if (Number.isNaN(since.getTime())) return null;
  if (!to) return { since: since.toISOString(), until: null };
  const until = new Date(to);
  if (Number.isNaN(until.getTime()) || until <= since) return null;
  return { since: since.toISOString(), until: until.toISOString() };
}
