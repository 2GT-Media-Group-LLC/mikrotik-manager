import { parseRoamLine, type RoamEvent } from '../roaming';
import { bandOf, buildJourney, withBursts, type JourneyOptions, type Move } from '../roamJourney';

const MAC = '02:00:00:00:00:01';
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const APS: Record<string, number> = { Lobby: 1, Hall: 2, Attic: 3 };
/** A log line on an AP, `sec` after the window starts. */
const on = (ap: string, sec: number, rest: string): RoamEvent => parseRoamLine(`${MAC}@${rest}`, at(sec), ap, APS[ap])!;
const conn = (ap: string, sec: number, dbm = -60, iface = 'wifi1', mhz = 5180) => on(ap, sec, `${iface}(Home) connected, signal strength ${dbm}, channel ${mhz}/ax/Ceee`);
const gone = (ap: string, sec: number, dbm = -70, iface = 'wifi1', why = 'connection lost') => on(ap, sec, `${iface}(Home) disconnected, ${why}, signal strength ${dbm}, channel 5180/ax`);
const place = (e: RoamEvent, _i: string | null, freq: number | null) => ({ key: String(e.deviceId), ap: e.deviceName!, deviceId: e.deviceId, band: bandOf(freq) });
const run = (events: RoamEvent[], o: Partial<JourneyOptions> = {}) => buildJourney(events, place, { from: new Date(T0), to: new Date(T0 + 86_400_000), online: true, lastSeen: null, ...o });

describe('a move between access points', () => {
  it('is one roam with no gap when the old AP only gives the client up minutes later', () => {
    const j = run([conn('Lobby', 0), conn('Hall', 600, -55), gone('Lobby', 900, -74)]);
    expect(j.items).toHaveLength(2);
    expect(j.items[1]).toMatchObject({
      type: 'move', kind: 'ap', at: at(600), gapSec: 0, outcome: 'smooth', signalBefore: -74, signalAfter: -55, stayedSec: null,
      from: { ap: 'Lobby', band: '5' }, to: { ap: 'Hall', band: '5' },
    });
    expect(j.stays.map((s) => [s.ap, s.from, s.to])).toEqual([['Lobby', at(0), at(600)], ['Hall', at(600), null]]);
    expect(j.summary).toMatchObject({ apMoves: 1, departures: 0, interruptions: 0 });
  });

  it('counts the seconds between when the log shows it was off both', () => {
    const j = run([conn('Lobby', 0), gone('Lobby', 600), conn('Hall', 612)]);
    expect(j.items.map((i) => i.type)).toEqual(['arrival', 'move']);
    expect(j.items[1]).toMatchObject({ gapSec: 12, outcome: 'dropped' });
    expect(run([conn('Lobby', 0), gone('Lobby', 600), conn('Hall', 602)]).items[1]).toMatchObject({ gapSec: 2, outcome: 'smooth' });
  });

  it('is leaving and coming back when it was away longer', () => {
    const j = run([conn('Lobby', 0), gone('Lobby', 600), conn('Hall', 4200)]);
    expect(j.items.slice(1)).toMatchObject([
      { type: 'departure', from: { ap: 'Lobby' }, reason: 'connection lost' }, { type: 'arrival', awaySec: 3600, to: { ap: 'Hall' } }]);
    expect(j.summary).toMatchObject({ apMoves: 0, departures: 1 });
  });

  it('reads a disconnect and reconnect in the same logged second in that order', () => {
    const j = run([conn('Lobby', 0), conn('Lobby', 300), gone('Lobby', 300)]);
    expect(j.items[1]).toMatchObject({ kind: 'rejoin', gapSec: 0 });
    expect(j.summary).toMatchObject({ rejoins: 1, apMoves: 0, outcomes: { smooth: 0 } });
    expect(j.stays[1]!.to).toBeNull();
  });
});

describe('a move inside one access point', () => {
  it('is a band switch, and the line gives the new radio’s signal and channel', () => {
    const j = run([conn('Lobby', 0, -78), on('Lobby', 60, `wifi1(Home) roamed to ${MAC}@wifi2(Home), signal strength -61, channel 2447/ax`)]);
    expect(j.items[1]).toMatchObject({ kind: 'band', from: { band: '5' }, to: { band: '2.4' }, signalAfter: -61 });
    expect(j.summary).toMatchObject({ bandMoves: 1, apMoves: 0 });
  });

  it('is a change of network when only the SSID differs', () => {
    const guest = on('Lobby', 60, 'wifi5(Guest) connected, signal strength -60, channel 5180/ax');
    expect(run([conn('Lobby', 0), guest]).items[1]).toMatchObject({ kind: 'network', to: { ssid: 'Guest' } });
  });
});

describe('how a move went', () => {
  const polled = (deviceId: number, from: number, to: number, dbm: number) =>
    Array.from({ length: Math.floor((to - from) / 60) }, (_, i) => ({ at: T0 + (from + i * 60) * 1000, deviceId, dbm }));

  it('goes by the measured signal, not the low reading at the moment of connecting', () => {
    const events = [conn('Lobby', 0), conn('Hall', 600, -90), gone('Lobby', 900, -70)];
    expect(run(events).items[1]).toMatchObject({ outcome: 'weak', signalAfter: -90 });
    expect(run(events, { signals: polled(2, 600, 1800, -64) }).items[1]).toMatchObject({ outcome: 'smooth', signalAfter: -64 });
    // Readings from another AP say nothing about this one.
    expect(run(events, { signals: polled(3, 600, 1800, -64) }).items[1]).toMatchObject({ outcome: 'weak' });
  });

  it('leaves out impossible readings and those near them, and keeps the AP’s others', () => {
    // An hour of true readings, then ten minutes of nonsense, on the same AP.
    const signals = [...polled(2, 0, 3600, -47), ...polled(2, 7200, 7800, -31).map((p, i) => (i % 3 === 0 ? { ...p, dbm: 129 } : p))];
    const j = run([conn('Hall', 0, -50), conn('Lobby', 3600), conn('Hall', 7200, -95), conn('Lobby', 7800)], { signals });
    expect(j.stays.map((s) => s.signal)).toEqual([-47, -60, null, -60]);
    expect(j.items[2]).toMatchObject({ outcome: 'smooth', signalAfter: null });
    expect(j.summary.unreadable).toEqual([{ ap: 'Hall', reading: 129, count: 4 }]);
  });

  it('keeps a reading of a client right beside the AP', () => {
    const j = run([conn('Hall', 0, -50)], { signals: polled(2, 0, 3600, -20) });
    expect(j.stays[0]!.signal).toBe(-20);
    expect(j.summary.unreadable).toEqual([]);
  });

  it('says when the AP disconnected it over an impossible reading', () => {
    const kick = (ap: string, sec: number) => on(ap, sec, 'wifi1(Home) disconnected, signal too string, signal strength 129, channel 5180/ax');
    const j = run([conn('Hall', 0), kick('Hall', 60), conn('Hall', 61), kick('Hall', 120)]);
    expect(j.items).toMatchObject([{ type: 'arrival' }, { type: 'move', kind: 'rejoin', kickedAt: 129 }, { type: 'departure', kickedAt: 129, signal: null }]);
    expect(j.summary.kicks).toBe(2);
    // A signal that is real, over a limit someone set, isn't one.
    expect(run([conn('Hall', 0), on('Hall', 60, 'wifi1(Home) disconnected, signal too weak, signal strength -88')]).summary.kicks).toBe(0);
  });

  it('is late when it held on to a poor signal with a much better AP near', () => {
    expect(run([conn('Lobby', 0), conn('Hall', 600, -58), gone('Lobby', 900, -84)]).items[1]).toMatchObject({ outcome: 'late' });
    expect(run([conn('Lobby', 0), conn('Hall', 600, -76), gone('Lobby', 900, -82)]).items[1]).toMatchObject({ outcome: 'smooth' });
  });

  it('names the radio most of the poor moves landed on, only when one stands out', () => {
    const hop = (n: number) => Array.from({ length: n }, (_, i) => [conn('Lobby', i * 1200), conn('Hall', i * 1200 + 600, -88)]).flat();
    // Four landings on it, and three times holding on to it with Lobby near.
    expect(run(hop(4)).summary.trouble).toEqual({ ap: 'Hall', band: '5', count: 7, of: 7 });
    expect(run(hop(1)).summary.trouble).toBeNull();
  });
});

describe('quick moves back and forth', () => {
  const pingpong = (n: number, step: number) => Array.from({ length: n }, (_, i) => conn(i % 2 ? 'Hall' : 'Lobby', i * step));
  it('are told as one', () => {
    const j = run(pingpong(7, 20));
    expect(j.items.map((i) => i.type)).toEqual(['arrival', 'burst']);
    expect(j.items[1]).toMatchObject({ at: at(20), until: at(120), aps: ['Lobby', 'Hall'] });
    expect(j.summary).toMatchObject({ bursts: 1, apMoves: 6 });
  });
  it('are single moves when there are few, or far apart', () => {
    expect(run(pingpong(4, 20)).summary.bursts).toBe(0);
    expect(run(pingpong(9, 600)).summary.bursts).toBe(0);
    expect(run(pingpong(9, 170)).summary.bursts).toBe(1);
    expect(withBursts([])).toEqual([]);
  });
});

describe('the edges of the window', () => {
  it('knows where the client already was from the day before', () => {
    const j = run([conn('Lobby', -7200), conn('Hall', 600)]);
    expect(j.items).toHaveLength(1);
    expect(j.stays[0]).toMatchObject({ ap: 'Lobby', from: at(0), to: at(600) });
  });
  it('takes a first line that isn’t a connect as having been there from before', () => {
    expect(run([gone('Lobby', 600)]).stays).toMatchObject([{ ap: 'Lobby', from: at(0), to: at(600) }]);
    const roam = on('Lobby', 60, `wifi1(Home) roamed to ${MAC}@wifi2(Home), signal strength -61, channel 2447/ax`);
    expect(run([roam]).items).toMatchObject([{ type: 'move', kind: 'band' }]);
  });
  it('ends the last stay when no AP has the client, at when one last did', () => {
    const j = run([conn('Lobby', 0)], { online: false, lastSeen: new Date(T0 + 500_000) });
    expect(j.stays[0]!.to).toBe(at(500));
    expect(j.items[1]).toMatchObject({ type: 'departure', reason: null });
    expect(run([conn('Lobby', 0)], { online: false }).stays[0]!.to).toBe(at(0));
  });
  it('has nothing to say without events', () => {
    expect(run([])).toMatchObject({ stays: [], items: [], summary: { aps: [], onlineSec: 0, trouble: null } });
  });
  it('adds up the time on each access point', () => {
    const j = run([conn('Lobby', 0), conn('Hall', 600), conn('Lobby', 700), gone('Lobby', 1000)]);
    expect(j.summary.aps.map((a) => [a.ap, a.seconds])).toEqual([['Lobby', 900], ['Hall', 100]]);
    expect((j.items[1] as Move).stayedSec).toBe(100);
  });
});

it('reads a band from the channel', () => {
  expect([2412, 5180, 5825, 5955, 7115, 900, null].map(bandOf)).toEqual(['2.4', '5', '5', '6', '6', null, null]);
});
