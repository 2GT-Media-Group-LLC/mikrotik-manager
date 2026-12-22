/** A wireless client's moves in words (backend/src/utils/roamJourney.ts finds them). */
import type { JourneyItem, RoamJourney, RoamMove, RoamMoveOutcome, RoamSpot, UnreadableSignal } from '../services/api';

export const bandLabel = (band: string | null): string => (band ? `${band} GHz` : '');

/** "45 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const h = Math.round(min / 60);
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** RouterOS's reasons, as what they mean. */
const REASONS = new Map([
  ['connection lost', 'the access point stopped hearing it'],
  ['not responding', 'it stopped answering'],
  ['signal too string', 'its signal was too strong'], // as RouterOS spells it
  ['extensive data loss', 'too much data was lost'],
]);
export const reasonText = (reason: string | null): string =>
  reason === null ? 'no MikroTik access point has it now' : REASONS.get(reason) ?? reason;

/** Why an access point threw it off, when that was over a signal reading that can't be real. */
export const kickText = (dbm: number): string => `disconnected over an impossible signal reading (${dbm} dBm)`;

/** What a card says about readings it leaves out. */
export const unreadableText = (u: UnreadableSignal): string =>
  `${u.ap} sometimes reports a signal for this client that can't be real, such as ${u.reading} dBm. Those readings, and any within 10 minutes of one, are left out.`;

/** A sentence in parts, so the page can make the access points stand out. */
export type Part = string | { ap: string; deviceId: number | null };
const ap = (s: RoamSpot): Part => ({ ap: s.ap, deviceId: s.deviceId });

export function sentence(i: JourneyItem): Part[] {
  switch (i.type) {
    case 'arrival':
      return i.awaySec === null ? ['Connected to ', ap(i.to)] : ['Back on ', ap(i.to), ` after ${span(i.awaySec)}`];
    case 'departure':
      return ['Left ', ap(i.from)];
    case 'burst': {
      const length = span((Date.parse(i.until) - Date.parse(i.at)) / 1000);
      const last = i.moves[i.moves.length - 1]!.to;
      if (i.aps.length === 1 && i.moves.every((m) => m.kind === 'rejoin')) return ['Kept reconnecting to ', ap(last), `: ${i.moves.length} times in ${length}`];
      if (i.aps.length === 1) return ['Kept switching bands on ', ap(last), `: ${i.moves.length} changes in ${length}`];
      return [`Bounced between ${i.aps.length === 2 ? i.aps.join(' and ') : `${i.aps.length} access points`}: ${i.moves.length} moves in ${length}, ending on `, ap(last)];
    }
    case 'move':
      if (i.kind === 'ap') return ['Roamed to ', ap(i.to), ' from ', ap(i.from)];
      if (i.kind === 'band') return [i.to.band ? `Switched to ${bandLabel(i.to.band)} on ` : 'Switched radio on ', ap(i.to)];
      if (i.kind === 'network') return [`Changed to ${i.to.ssid ?? 'another network'} on `, ap(i.to)];
      return ['Reconnected to ', ap(i.to)];
  }
}

export const OUTCOMES: Record<RoamMoveOutcome, { label: string; title: string }> = {
  smooth: { label: 'Smooth', title: 'No break in the log, and no sign of a poor signal' },
  weak: { label: 'Weak signal', title: 'It landed on a radio it hears at -80 dBm or less' },
  late: { label: 'Late', title: 'It held on to a signal of -80 dBm or less while a much better one was near' },
  dropped: { label: 'Dropped', title: 'It was off every access point for 4 seconds or more in between' },
};

/** The facts under a move: band, signal, the gap and how long it stayed. */
export function details(m: RoamMove): string[] {
  const out: string[] = [];
  if (m.kind === 'ap' && m.to.band) out.push(m.from.band && m.from.band !== m.to.band ? `${m.from.band} → ${bandLabel(m.to.band)}` : bandLabel(m.to.band));
  if (m.signalAfter !== null) out.push(m.kind !== 'rejoin' && m.signalBefore !== null ? `${m.signalBefore} → ${m.signalAfter} dBm` : `${m.signalAfter} dBm`);
  if (m.kickedAt !== null) out.push(`${m.kind === 'rejoin' ? '' : `${m.from.ap} `}${kickText(m.kickedAt)}`);
  if (m.gapSec >= 1) out.push(`offline ${span(m.gapSec)}`);
  if (m.stayedSec !== null) out.push(`stayed ${span(m.stayedSec)}`);
  return out;
}

/** Whether an entry is one to look at: a rough move, or many at once. */
export const needsLook = (i: JourneyItem): boolean =>
  i.type === 'burst' || (i.type === 'move' && (i.kind === 'rejoin' ? i.outcome === 'dropped' : i.outcome !== 'smooth'));

const times = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** What the card says first: where it was and how much it moved. */
export function headline(j: RoamJourney): string {
  const { aps, onlineSec, apMoves, bandMoves } = j.summary;
  if (!aps.length || !onlineSec) return '';
  const top = aps[0]!;
  const switched = bandMoves ? `, and switched bands ${times(bandMoves, 'time')}` : '';
  if (aps.length === 1) return `On ${top.ap} the whole time it was connected${switched}.`;
  const share = Math.round((top.seconds / onlineSec) * 100);
  return `Mostly on ${top.ap} (${share}% of its time connected). It moved between ${aps.length} access points ${times(apMoves, 'time')}${switched}.`;
}
