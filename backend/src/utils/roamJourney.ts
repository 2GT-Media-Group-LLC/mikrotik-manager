/**
 * A wireless client's journey between access points, from the APs' log lines
 * (utils/roaming.ts parses them).
 *
 * RouterOS writes "roamed to" only for a move one router sees whole: between
 * the bands of an AP, or between the CAPs of a controller. Between standalone
 * APs the new one logs "connected" and the old one "disconnected", usually
 * about five minutes later, when it gives the silent client up. Read one line
 * at a time that is two sessions and a dropped connection; it was a roam with
 * no interruption. So the client is wherever it last connected, and a
 * disconnect from anywhere else is that AP noticing late.
 *
 * What the log can't tell: a move's length below a second, and when a client
 * that vanished really left ("connection lost" comes after minutes of
 * silence). A gap here is the time between two log lines, never a roam time.
 */
import type { RoamEvent } from './roaming';
import { inEventOrder } from './roaming';
import { isImpossibleSignal, trustedReadings, type Reading } from './signalReadings';

/** Where a line's interface is: the access point (a CAP, not its controller) and band. */
export interface Place {
  /** Same for every radio of one access point. */
  key: string;
  ap: string;
  deviceId: number | null;
  /** '2.4', '5' or '6'; null when not known. */
  band: string | null;
}

export interface Spot extends Place { ssid: string | null }

/** Time spent on one radio. */
export interface Stay extends Spot {
  from: string;
  /** Null while it's still there. */
  to: string | null;
  /** The signal it had there: the middle of the polled readings, or the log's own when it was too short a stay to be polled. */
  signal: number | null;
  /** The device whose log and polls saw it here: the AP, or its CAPsMAN controller. */
  seenBy: number | null;
}

/** smooth: nothing to note. weak: landed on a poor signal. late: held on to a poor signal, with a much better one near. dropped: offline in between. */
export type MoveOutcome = 'smooth' | 'weak' | 'late' | 'dropped';

export interface Move {
  type: 'move';
  /** ap: another access point. band: another band of the same one. network: another SSID there. rejoin: the same radio again. */
  kind: 'ap' | 'band' | 'network' | 'rejoin';
  at: string;
  from: Spot;
  to: Spot;
  /** Seconds between leaving and arriving, by the log; 0 when the old AP still had it. */
  gapSec: number;
  signalBefore: number | null;
  signalAfter: number | null;
  outcome: MoveOutcome;
  /** The impossible signal the AP it left disconnected it over ("signal too string", 129). */
  kickedAt: number | null;
  /** How long it stayed at the new place; null while it's there. */
  stayedSec: number | null;
}

/** Connected after being away, or for the first time seen. */
export interface Arrival { type: 'arrival'; at: string; to: Spot; signal: number | null; awaySec: number | null; stayedSec: number | null }
export interface Departure { type: 'departure'; at: string; from: Spot; reason: string | null; signal: number | null; kickedAt: number | null }
/** Moves and reconnects in quick succession, told as one. */
export interface Burst { type: 'burst'; at: string; until: string; aps: string[]; moves: Move[]; dropped: number }

export type JourneyItem = Move | Arrival | Departure | Burst;

export interface Journey {
  from: string;
  to: string;
  stays: Stay[];
  /** Oldest first. */
  items: JourneyItem[];
  summary: {
    aps: { key: string; ap: string; deviceId: number | null; seconds: number }[];
    onlineSec: number;
    apMoves: number;
    bandMoves: number;
    rejoins: number;
    departures: number;
    /** Of the moves; a rejoin isn't one. */
    outcomes: Record<MoveOutcome, number>;
    /** Moves and rejoins that left it offline for a few seconds. */
    interruptions: number;
    bursts: number;
    /** The radio most of the moves worth a look were about, when one stands out. */
    trouble: { ap: string; band: string | null; count: number; of: number } | null;
    /** Access points that gave impossible signal readings of this client, with the highest; those and the ones near them are left out. */
    unreadable: { ap: string; reading: number; count: number }[];
    /** Times an access point disconnected it over such a reading. */
    kicks: number;
  };
}

/** Back within this is one move with a gap; longer is having been away. */
export const MOVE_GAP_SEC = 30;
/** A gap under this is a normal reconnect at the log's one-second steps. */
const DROPPED_SEC = 4;
/** dBm at or under which a client is hanging on by a thread. */
export const WEAK_SIGNAL = -80;
/** Fewer impossible readings than this are left out without a word. */
const UNREADABLE_MIN = 3;
/** dB better the next AP has to be for a move to have come late. */
const LATE_GAIN = 10;
/** Moves each within this of the last are one burst, from BURST_MIN of them. */
const BURST_STEP_SEC = 180;
const BURST_MIN = 4;

export function bandOf(mhz: number | null | undefined): string | null {
  if (!mhz) return null;
  if (mhz >= 2400 && mhz < 2500) return '2.4';
  if (mhz >= 4900 && mhz < 5925) return '5';
  return mhz >= 5925 && mhz <= 7125 ? '6' : null;
}

const ms = (iso: string) => new Date(iso).getTime();
const secs = (a: string, b: string) => Math.max(0, Math.round((ms(b) - ms(a)) / 1000));

function outcomeOf(m: Pick<Move, 'gapSec' | 'signalBefore' | 'signalAfter'>): MoveOutcome {
  if (m.gapSec >= DROPPED_SEC) return 'dropped';
  if (m.signalAfter != null && m.signalAfter <= WEAK_SIGNAL) return 'weak';
  if (m.signalBefore != null && m.signalAfter != null && m.signalBefore <= WEAK_SIGNAL
    && m.signalAfter - m.signalBefore >= LATE_GAIN) return 'late';
  return 'smooth';
}

export interface JourneyOptions {
  /** The window asked for; earlier events only say where the client was at its start. */
  from: Date;
  to: Date;
  /**
   * Polled signal readings. The log's reading at the moment of connecting
   * can be far too low (9 dB in the median on one radio measured), which
   * would call a good roam weak.
   */
  signals?: Reading[];
  /** Whether an AP has the client now, and when one last did, from the poller. */
  online: boolean;
  lastSeen: Date | null;
}

export function buildJourney(
  events: RoamEvent[],
  place: (e: RoamEvent, iface: string | null, freq: number | null) => Place,
  opts: JourneyOptions,
): Journey {
  type Open = Stay & { radio: string; signalIn: number | null; signalOut: number | null };
  const stays: Open[] = [];
  const items: (Move | Arrival | Departure)[] = [];
  const stayOf = new Map<Move | Arrival, Open>();
  /** The stay each move left. */
  const leftBy = new Map<Move, Open>();
  let here: Open | null = null;
  const radioOf = (e: RoamEvent, iface: string | null) => `${e.deviceId ?? e.deviceName ?? ''}|${iface ?? ''}`;
  const spot = ({ key, ap, deviceId, band, ssid }: Spot): Spot => ({ key, ap, deviceId, band, ssid });

  const arrive = (e: RoamEvent, iface: string | null, ssid: string | null, signal: number | null) => {
    const next: Open = {
      ...place(e, iface, e.freq), ssid, from: e.at, to: null, signal: null,
      signalIn: signal, signalOut: null, radio: radioOf(e, iface), seenBy: e.deviceId,
    };
    const prev = here ?? stays[stays.length - 1] ?? null;
    const gapSec = here || !prev ? 0 : secs(prev.to!, e.at);
    if (prev && gapSec <= MOVE_GAP_SEC) {
      let kickedAt: number | null = null;
      if (here) here.to = e.at;
      else kickedAt = (items.pop() as Departure).kickedAt; // the departure: it only moved
      const m: Move = {
        type: 'move', at: e.at, from: spot(prev), to: spot(next), gapSec,
        kind: prev.key !== next.key ? 'ap' : prev.radio === next.radio ? 'rejoin' : prev.band !== next.band ? 'band' : 'network',
        signalBefore: null, signalAfter: null, outcome: 'smooth', kickedAt, stayedSec: null,
      };
      leftBy.set(m, prev);
      stayOf.set(m, next);
      items.push(m);
    } else {
      const a: Arrival = { type: 'arrival', at: e.at, to: spot(next), signal, awaySec: prev ? gapSec : null, stayedSec: null };
      stayOf.set(a, next);
      items.push(a);
    }
    stays.push(next);
    here = next;
  };

  /** Seen somewhere before its arrival was logged: it was there from before. */
  const assume = (e: RoamEvent, iface: string | null, ssid: string | null) => {
    const start = opts.from.toISOString();
    here = {
      ...place(e, iface, null), ssid, from: ms(e.at) < ms(start) ? e.at : start, to: null, signal: null,
      signalIn: null, signalOut: null, radio: radioOf(e, iface), seenBy: e.deviceId,
    };
    stays.push(here);
  };

  for (const e of inEventOrder(events)) {
    if (e.kind === 'connected') {
      arrive(e, e.interfaceName, e.ssid, e.signal);
    } else if (e.kind === 'roamed' && e.toInterface) {
      if (!here && stays.length === 0) assume(e, e.interfaceName, e.ssid);
      // The signal and channel on this line are the new radio's.
      arrive(e, e.toInterface, e.toSsid ?? e.ssid, e.signal);
    } else if (e.kind === 'disconnected') {
      const radio = radioOf(e, e.interfaceName);
      if (!here && stays.length === 0) assume(e, e.interfaceName, e.ssid);
      const now = here as Open | null;
      if (now && now.radio === radio) {
        now.to = e.at;
        now.signalOut = e.signal;
        items.push({ type: 'departure', at: e.at, from: spot(now), reason: e.reason, signal: e.signal, kickedAt: kickOf(e) });
        here = null;
      } else {
        // An AP it had already left, giving it up: its last signal there.
        const past = [...stays].reverse().find((s) => s.radio === radio);
        if (past) past.signalOut ??= e.signal;
      }
    }
  }

  // The log can miss the end (an AP that restarted): the poller knows.
  const open = here as Open | null;
  if (open && !opts.online) {
    open.to = opts.lastSeen && ms(open.from) < opts.lastSeen.getTime() ? opts.lastSeen.toISOString() : open.from;
    items.push({ type: 'departure', at: open.to, from: spot(open), reason: null, signal: null, kickedAt: null });
  }

  const unreadable = settleSignals(stays, opts.signals ?? [], opts.to.getTime());
  for (const [i, s] of stayOf) {
    if (i.type === 'move') {
      const left = leftBy.get(i)!;
      i.signalBefore = left.signal === null ? null : left.signalOut ?? left.signal;
      i.signalAfter = s.signal;
      i.outcome = outcomeOf(i);
    } else i.signal = s.signal;
    i.stayedSec = s.to ? secs(s.from, s.to) : null;
  }

  const [from, to] = [opts.from.toISOString(), opts.to.toISOString()];
  const inWindow = items.filter((i) => ms(i.at) >= ms(from) && ms(i.at) <= ms(to));
  const seen = stays
    .filter((s) => ms(s.to ?? to) >= ms(from) && ms(s.from) <= ms(to))
    .map(({ radio: _r, signalIn: _i, signalOut: _o, ...s }): Stay => ({ ...s, from: ms(s.from) < ms(from) ? from : s.from }));
  return { from, to, stays: seen, items: withBursts(inWindow), summary: { ...summarize(seen, inWindow, to), unreadable } };
}

/** An AP's own words for a disconnect over a signal out of range, when that signal can't be real. */
const kickOf = (e: RoamEvent): number | null =>
  e.rawSignal !== null && isImpossibleSignal(e.rawSignal) && /^signal too /.test(e.reason ?? '') ? e.rawSignal : null;

/**
 * Give each stay the signal it really had, from readings in time order that
 * can be believed (utils/signalReadings.ts). Where a stay has none of those
 * but had others, its signal is left unknown rather than taken from the log,
 * which has the same nonsense.
 */
function settleSignals(
  stays: (Stay & { signalIn: number | null; signalOut: number | null })[], signals: Reading[], until: number,
): Journey['summary']['unreadable'] {
  const { kept, dropped } = trustedReadings(signals);
  const byDevice = (list: Reading[]) => {
    const m = new Map<number, Reading[]>();
    for (const p of list) { const l = m.get(p.deviceId); if (l) l.push(p); else m.set(p.deviceId, [p]); }
    const next = new Map<number, number>(); // stays are in time order too, so each list is walked once
    return (device: number | null, from: number, to: number): Reading[] => {
      const l = device === null ? undefined : m.get(device);
      if (!l) return [];
      let i = next.get(device!) ?? 0;
      while (i < l.length && l[i]!.at < from) i++;
      const first = i;
      while (i < l.length && l[i]!.at <= to) i++;
      next.set(device!, i);
      return l.slice(first, i);
    };
  };
  const good = byDevice(kept);
  const bad = byDevice(dropped);
  const unreadable = new Map<string, { reading: number; count: number }>();
  for (const s of stays) {
    const [from, to] = [ms(s.from), s.to ? ms(s.to) : until];
    const read = good(s.seenBy, from, to).map((p) => p.dbm).sort((x, y) => x - y);
    const doubted = bad(s.seenBy, from, to);
    for (const p of doubted) {
      if (!isImpossibleSignal(p.dbm)) continue;
      const u = unreadable.get(s.ap) ?? { reading: p.dbm, count: 0 };
      unreadable.set(s.ap, { reading: Math.max(u.reading, p.dbm), count: u.count + 1 });
    }
    const logged = doubted.length ? [] : [s.signalIn, s.signalOut].filter((v): v is number => v != null);
    s.signal = read.length ? read[Math.floor(read.length / 2)]! : logged.length ? Math.max(...logged) : null;
  }
  return [...unreadable].filter(([, u]) => u.count >= UNREADABLE_MIN).map(([ap, u]) => ({ ap, ...u }));
}

/** Fold runs of quick moves into bursts. */
export function withBursts(items: (Move | Arrival | Departure)[]): JourneyItem[] {
  const out: JourneyItem[] = [];
  let run: Move[] = [];
  const flush = () => {
    if (run.length >= BURST_MIN) {
      out.push({
        type: 'burst', at: run[0]!.at, until: run[run.length - 1]!.at, moves: run,
        aps: [...new Set(run.flatMap((m) => [m.from.ap, m.to.ap]))], dropped: run.filter((m) => m.outcome === 'dropped').length,
      });
    } else out.push(...run);
    run = [];
  };
  for (const i of items) {
    if (i.type !== 'move') { flush(); out.push(i); continue; }
    if (run.length && secs(run[run.length - 1]!.at, i.at) > BURST_STEP_SEC) flush();
    run.push(i);
  }
  flush();
  return out;
}

function summarize(stays: Stay[], items: (Move | Arrival | Departure)[], to: string): Omit<Journey['summary'], 'unreadable'> {
  const aps = new Map<string, { key: string; ap: string; deviceId: number | null; seconds: number }>();
  let onlineSec = 0;
  for (const s of stays) {
    const n = secs(s.from, s.to ?? to);
    onlineSec += n;
    const a = aps.get(s.key) ?? { key: s.key, ap: s.ap, deviceId: s.deviceId, seconds: 0 };
    a.seconds += n;
    aps.set(s.key, a);
  }
  const moves = items.filter((i): i is Move => i.type === 'move');
  const outcomes: Record<MoveOutcome, number> = { smooth: 0, weak: 0, late: 0, dropped: 0 };
  const spots = new Map<string, { ap: string; band: string | null; count: number }>();
  let rough = 0;
  for (const m of moves) {
    if (m.kind === 'rejoin') continue; // the same radio again: not a roam
    outcomes[m.outcome]++;
    if (m.outcome === 'smooth') continue;
    rough++;
    // A late move is about the AP it held on to, the others about where it landed.
    const spot = m.outcome === 'late' ? m.from : m.to;
    const k = `${spot.key}|${spot.band}`;
    const t = spots.get(k) ?? { ap: spot.ap, band: spot.band, count: 0 };
    t.count++;
    spots.set(k, t);
  }
  const worst = [...spots.values()].sort((a, b) => b.count - a.count)[0];
  return {
    aps: [...aps.values()].sort((a, b) => b.seconds - a.seconds),
    onlineSec,
    apMoves: moves.filter((m) => m.kind === 'ap').length,
    bandMoves: moves.filter((m) => m.kind === 'band').length,
    rejoins: moves.filter((m) => m.kind === 'rejoin').length,
    departures: items.filter((i) => i.type === 'departure').length,
    outcomes,
    kicks: items.filter((i) => i.type !== 'arrival' && i.kickedAt !== null).length,
    interruptions: moves.filter((m) => m.outcome === 'dropped').length,
    bursts: withBursts(items).filter((i) => i.type === 'burst').length,
    trouble: worst && worst.count >= 3 && worst.count * 2 >= rough ? { ...worst, of: rough } : null,
  };
}
