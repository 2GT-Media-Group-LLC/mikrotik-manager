import { NEW_STATE, settle, step, uptimePercent, type Probe, type TargetState, type Verdict } from '../monitorState';

const T0 = new Date('2026-06-01T12:00:00Z').getTime();
const at = (sec: number) => new Date(T0 + sec * 1000);
const OK: Probe = { result: 'ok', latencyMs: 4, via: 'self', viaDeviceId: null };
const FAIL: Probe = { result: 'fail' };
const ALONE: Verdict = { kind: 'alone', planned: false };
const A = '192.0.2.10';

/** Runs probes a minute apart, as the monitor does, and collects what happens. */
function play(rounds: { probe: Probe; verdict?: Verdict; address?: string | null; sec?: number }[], start: TargetState = NEW_STATE, threshold = 3) {
  let s = start;
  const periods: string[] = [];
  const alerts: string[] = [];
  let asked = 0;
  rounds.forEach((r, i) => {
    const o = { now: at(r.sec ?? i * 60), intervalSec: 60, failThreshold: threshold, address: r.address === undefined ? A : r.address };
    const a = step(s, r.probe, o);
    s = a.next;
    const log = (p: { state: string; reason: string | null; at: Date }) => periods.push(`${p.state}${p.reason ? `/${p.reason}` : ''}@${(p.at.getTime() - T0) / 1000}`);
    a.periods.forEach(log);
    if (a.recovered) alerts.push(`up@${i}`);
    if (a.settle) {
      asked++;
      const b = settle(s, r.verdict ?? ALONE, o);
      s = b.next;
      b.periods.forEach(log);
      if (b.alert) alerts.push(`down@${i}`);
    }
  });
  return { s, periods, alerts, asked };
}

describe('threshold and recovery', () => {
  it('goes offline after the set number of misses, dated from the first one', () => {
    const r = play([{ probe: OK }, { probe: FAIL }, { probe: FAIL }, { probe: FAIL }, { probe: FAIL }]);
    expect(r.s.state).toBe('offline');
    expect(r.periods).toEqual(['online@0', 'offline@60']);
    expect(r.alerts).toEqual(['down@3']);
  });

  it('a miss or two changes nothing', () => {
    const r = play([{ probe: OK }, { probe: FAIL }, { probe: FAIL }, { probe: OK }, { probe: FAIL }, { probe: FAIL }]);
    expect(r.s.state).toBe('online');
    expect(r.alerts).toEqual([]);
    expect(r.asked).toBe(0);
  });

  it('tells a recovery once, and only for an outage it told', () => {
    const r = play([{ probe: OK }, { probe: FAIL }, { probe: FAIL }, { probe: FAIL }, { probe: OK }, { probe: OK }]);
    expect(r.alerts).toEqual(['down@3', 'up@4']);
    expect(r.periods).toEqual(['online@0', 'offline@60', 'online@240']);
    expect(r.s).toMatchObject({ state: 'online', failures: 0, alertState: null });
  });

  it('one miss is enough with a threshold of one', () => {
    expect(play([{ probe: OK }, { probe: FAIL }], NEW_STATE, 1).alerts).toEqual(['down@1']);
  });

  it('shows one that never answered as offline, without an alert, and alerts once it has', () => {
    const r = play([FAIL, FAIL, FAIL, FAIL, OK, FAIL, FAIL, FAIL].map((probe) => ({ probe })));
    expect(r.periods).toEqual(['offline/never_answered@0', 'online@240', 'offline@300']);
    expect(r.alerts).toEqual(['down@7']);
  });
});

describe('something above it is down', () => {
  const behind: Verdict = { kind: 'outside', reason: 'behind', deviceId: 7 };

  it('is Unknown, without an alert, for as long as that lasts', () => {
    const r = play([{ probe: OK }, ...Array(6).fill({ probe: FAIL, verdict: behind })]);
    expect(r.s).toMatchObject({ state: 'unknown', reason: 'behind', behindDeviceId: 7, failures: 0 });
    expect(r.periods).toEqual(['online@0', 'unknown/behind@60']);
    expect(r.alerts).toEqual([]);
  });

  it('gets its full number of misses again once that is back', () => {
    const r = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL, verdict: behind }), ...Array(3).fill({ probe: FAIL })]);
    // Misses 4 and 5 are its own but too few; the third is the outage.
    expect(r.alerts).toEqual(['down@6']);
    expect(r.periods).toEqual(['online@0', 'unknown/behind@60', 'offline@240']);
  });

  it('comes back without a word', () => {
    const r = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL, verdict: behind }), { probe: OK }]);
    expect(r.alerts).toEqual([]);
    expect(r.s).toMatchObject({ state: 'online', behindDeviceId: null });
  });

  it('waits while the one above is being checked', () => {
    const r = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL, verdict: { kind: 'wait' } }), { probe: FAIL }]);
    expect(r.alerts).toEqual(['down@4']);
    expect(r.periods).toEqual(['online@0', 'offline@60']);
  });

  it('an outage from before stays an outage', () => {
    const r = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL }), { probe: FAIL, verdict: behind }]);
    expect(r.s.state).toBe('offline');
  });
});

describe('maintenance', () => {
  const planned: Verdict = { kind: 'alone', planned: true };
  it('is offline without an alert, and alerts after it if still down', () => {
    const during = play([{ probe: OK }, ...Array(4).fill({ probe: FAIL, verdict: planned })]);
    expect(during.s).toMatchObject({ state: 'offline', alertState: 'deferred' });
    expect(during.alerts).toEqual([]);
    const after = play([{ probe: FAIL, sec: 300 }, { probe: FAIL, sec: 360 }], during.s);
    expect(after.alerts).toEqual(['down@0']);
  });
  it('is back in time: no recovery either', () => {
    expect(play([{ probe: OK }, ...Array(3).fill({ probe: FAIL, verdict: planned }), { probe: OK }]).alerts).toEqual([]);
  });
});

describe('addresses', () => {
  it('misses at an old address don\'t count towards a new one', () => {
    const r = play([{ probe: OK }, { probe: FAIL }, { probe: FAIL }, { probe: FAIL, address: '192.0.2.99' }, { probe: FAIL, address: '192.0.2.99' }]);
    expect(r.s).toMatchObject({ state: 'online', failures: 2, address: '192.0.2.99', via: null });
    expect(r.asked).toBe(0);
  });

  it('no address, or one somebody else has now, is Unknown', () => {
    const r = play([{ probe: OK }, { probe: FAIL }, { probe: { result: 'unknown', reason: 'address_moved' }, address: null }]);
    expect(r.s).toMatchObject({ state: 'unknown', reason: 'address_moved', failures: 0, address: A, via: 'self' });
    expect(r.periods).toEqual(['online@0', 'unknown/address_moved@120']);
  });

  it('an alerted outage that loses its address still tells the recovery', () => {
    const r = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL }), { probe: { result: 'unknown', reason: 'no_address' }, address: null }, { probe: OK, address: '192.0.2.99' }]);
    expect(r.alerts).toEqual(['down@3', 'up@5']);
  });
});

describe('time MikroMan wasn\'t running', () => {
  it('is Unknown, not online or offline', () => {
    const r = play([{ probe: OK }, { probe: OK, sec: 3600 }]);
    expect(r.periods).toEqual(['online@0', 'unknown/not_running@0', 'online@3600']);
  });
  it('starts the misses over, and doesn\'t alert an outage twice', () => {
    const first = play([{ probe: OK }, ...Array(3).fill({ probe: FAIL })]);
    const later = play([{ probe: FAIL, sec: 9000 }, { probe: FAIL, sec: 9060 }, { probe: OK, sec: 9120 }], first.s);
    expect(later.periods).toEqual(['unknown/not_running@180', 'offline@9000', 'online@9120']);
    expect(later.alerts).toEqual(['up@2']);
    const up = play([{ probe: OK }]);
    const gone = play([{ probe: FAIL, sec: 9000 }, { probe: FAIL, sec: 9060 }], up.s);
    expect(gone.s).toMatchObject({ state: 'unknown', reason: 'not_running' });
    expect(gone.periods).toEqual(['unknown/not_running@0']);
  });
});

test('uptime leaves out what isn\'t known', () => {
  expect(uptimePercent(0, 0)).toBeNull();
  expect(uptimePercent(3600, 0)).toBe(100);
  expect(uptimePercent(2, 1)).toBe(66.67);
});
