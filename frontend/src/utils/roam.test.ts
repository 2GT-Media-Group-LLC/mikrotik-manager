import { describe, expect, it } from 'vitest';
import type { JourneyItem, RoamJourney, RoamMove, RoamSpot } from '../services/api';
import { allMoves, markers, offline, ticks, toneOf } from './roamChart';
import { details, headline, needsLook, reasonText, sentence, span, unreadableText } from './roamText';

const T0 = Date.UTC(2026, 11, 1, 12);
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const spot = (ap: string, band: string | null = '5'): RoamSpot => ({ key: ap, ap, deviceId: 1, band, ssid: 'Home' });
const move = (o: Partial<RoamMove> = {}): RoamMove => ({
  type: 'move', kind: 'ap', at: at(0), from: spot('Lobby'), to: spot('Hall'), gapSec: 0, signalBefore: -74, signalAfter: -58, outcome: 'smooth', kickedAt: null, stayedSec: 180, ...o,
});
const text = (i: JourneyItem) => sentence(i).map((p) => (typeof p === 'string' ? p : p.ap)).join('');
const burst = (moves: RoamMove[], aps: string[]): JourneyItem => ({ type: 'burst', at: at(0), until: at(5), aps, moves, dropped: 0 });

describe('a roam in words', () => {
  it('says where the client went', () => {
    expect(text(move())).toBe('Roamed to Hall from Lobby');
    expect(text(move({ kind: 'band', from: spot('Hall'), to: spot('Hall', '2.4') }))).toBe('Switched to 2.4 GHz on Hall');
    expect(text(move({ kind: 'rejoin', to: spot('Hall') }))).toBe('Reconnected to Hall');
    expect(text(move({ kind: 'network', to: { ...spot('Hall'), ssid: 'Guest' } }))).toBe('Changed to Guest on Hall');
    expect(text({ type: 'arrival', at: at(0), to: spot('Hall'), signal: null, awaySec: 13_260, stayedSec: null })).toBe('Back on Hall after 3 h 41 min');
    expect(text({ type: 'arrival', at: at(0), to: spot('Hall'), signal: null, awaySec: null, stayedSec: null })).toBe('Connected to Hall');
  });
  it('tells many quick moves as one', () => {
    expect(text(burst(Array(6).fill(move()), ['Lobby', 'Hall']))).toBe('Bounced between Lobby and Hall: 6 moves in 5 min, ending on Hall');
    expect(text(burst(Array(4).fill(move({ kind: 'rejoin' })), ['Hall']))).toBe('Kept reconnecting to Hall: 4 times in 5 min');
    expect(text(burst(Array(4).fill(move()), ['Lobby', 'Hall', 'Attic']))).toContain('Bounced between 3 access points');
  });
  it('gives the facts it has, and none it lacks', () => {
    expect(details(move({ to: spot('Hall', '2.4'), gapSec: 2 }))).toEqual(['5 → 2.4 GHz', '-74 → -58 dBm', 'offline 2 s', 'stayed 3 min']);
    expect(details(move({ signalBefore: null, signalAfter: null, stayedSec: null, to: spot('Hall', null) }))).toEqual([]);
  });
  it('says when an access point threw it off over an impossible reading', () => {
    expect(details(move({ kickedAt: 129, gapSec: 1, stayedSec: null, to: spot('Hall', null), signalAfter: null }))).toEqual(['Lobby disconnected over an impossible signal reading (129 dBm)', 'offline 1 s']);
    expect(details(move({ kind: 'rejoin', kickedAt: 129, stayedSec: null, signalAfter: null }))).toEqual(['disconnected over an impossible signal reading (129 dBm)']);
    expect(unreadableText({ ap: 'Hall', reading: 153, count: 9 })).toContain('such as 153 dBm');
  });
  it('explains RouterOS’s reasons, and passes on one it doesn’t know', () => {
    expect(reasonText('connection lost')).toBe('the access point stopped hearing it');
    expect(reasonText('constructor')).toBe('constructor');
    expect(reasonText(null)).toBe('no MikroTik access point has it now');
  });
  it('writes a length of time', () => {
    expect([5, 59, 60, 3600, 11_100, 172_800, 190_000].map(span)).toEqual(['5 s', '59 s', '1 min', '1 h', '3 h 5 min', '2 d', '2 d 5 h']);
  });
  it('sums the journey up', () => {
    const j = (aps: [string, number][], apMoves: number, bandMoves: number) => ({
      summary: { aps: aps.map(([ap, seconds]) => ({ key: ap, ap, deviceId: 1, seconds })), onlineSec: aps.reduce((n, a) => n + a[1], 0), apMoves, bandMoves },
    }) as RoamJourney;
    expect(headline(j([['Hall', 750], ['Lobby', 250]], 4, 1))).toBe('Mostly on Hall (75% of its time connected). It moved between 2 access points 4 times, and switched bands 1 time.');
    expect(headline(j([['Hall', 750]], 0, 0))).toBe('On Hall the whole time it was connected.');
    expect(headline(j([], 0, 0))).toBe('');
  });
  it('knows which entries are worth a look', () => {
    expect([move(), move({ outcome: 'weak' }), move({ kind: 'rejoin', outcome: 'weak' }), move({ kind: 'rejoin', outcome: 'dropped' }), burst([], [])].map(needsLook))
      .toEqual([false, true, false, true, true]);
  });
});

describe('the chart', () => {
  it('never puts markers on top of each other', () => {
    const m = markers(Array.from({ length: 200 }, (_, i) => ({ x: i * 2.5, move: move() })), 20);
    expect(m.reduce((n, k) => n + k.moves.length, 0)).toBe(200);
    for (let i = 1; i < m.length; i++) expect(m[i].x - m[i - 1].x).toBeGreaterThanOrEqual(16);
    expect(markers([{ x: 33, move: move() }], 20)[0].x).toBe(33);
  });
  it('colors a marker by its roughest move', () => {
    expect(toneOf([move(), move({ outcome: 'late' })])).toBe('warn');
    expect(toneOf([move({ outcome: 'weak' }), move({ outcome: 'dropped' })])).toBe('bad');
    expect(toneOf([move({ kind: 'rejoin', outcome: 'weak' })])).toBe('good');
  });
  it('takes moves out of bursts', () => {
    expect(allMoves([move(), burst([move(), move()], ['Hall'])])).toHaveLength(3);
  });
  it('finds when no access point had the client', () => {
    const stay = (from: number, to: number | null) => ({ ...spot('Hall'), from: at(from), to: to === null ? null : at(to), signal: null });
    const v = { from: T0, to: T0 + 100 * 60_000 };
    expect(offline([stay(0, 10), stay(10, 20), stay(30, 40)], v)).toEqual([{ from: T0 + 20 * 60_000, to: T0 + 30 * 60_000 }, { from: T0 + 40 * 60_000, to: v.to }]);
    expect(offline([stay(0, null)], v)).toEqual([]);
  });
  it('has round, few axis times', () => {
    const t = ticks({ from: T0 + 60_000, to: T0 + 86_400_000 }, 8);
    expect(t.length).toBeGreaterThan(3);
    expect(t.length).toBeLessThanOrEqual(9);
    expect(t.every((x) => x % 3_600_000 === 0 || new Date(x).getMinutes() === 0)).toBe(true);
    expect(ticks({ from: T0, to: T0 + 30 * 86_400_000 }, 1).length).toBeLessThanOrEqual(5);
  });
});
