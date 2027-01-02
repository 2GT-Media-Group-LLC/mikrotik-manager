import type { RosChange } from '../services/api';

/** A release date (YYYY-MM-DD) as a date: no time zone moves it to the day before. */
export function formatReleaseDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
}

/**
 * A device's last change of RouterOS version in the Firmware table (#755):
 * when, by whom, and the rest as the tooltip. An upgrade from outside has only
 * a day: MikroMan knows when it saw the new version, not when it was installed.
 */
export function rosChangeText(c: RosChange, formatDateTime: (v: string) => string): { when: string; who: string; title: string } {
  const outside = c.source === 'outside';
  const day = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(c.at));
  const versions = [c.from_version, c.to_version].filter(Boolean).join(' → ');
  const how = c.source === 'rollout' ? 'In a rollout' : c.source === 'device' ? 'From the device’s page'
    : 'MikroMan saw the new version on this day, and didn’t start it';
  return {
    when: `${c.change === 'downgrade' ? 'Downgraded ' : ''}${outside ? day : formatDateTime(c.at)}`,
    who: outside ? 'outside MikroMan' : c.by ? `by ${c.by}` : 'from MikroMan',
    // An account deleted since, or a rollout from before they kept who made them.
    title: `${versions}. ${how}.${!outside && !c.by ? ' Who started it isn’t known any more.' : ''}`,
  };
}
