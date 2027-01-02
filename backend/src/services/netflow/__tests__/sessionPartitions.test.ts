import { missingPartitions, partitionDays, roomToChangeOver } from '../sessionPartitions';

const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
const show = (r: { from: number; to: number }[]) => r.map((x) => `${new Date(x.from).toISOString().slice(0, 10)}..${new Date(x.to).toISOString().slice(0, 10)}`);

describe('partitions of the session log (#771)', () => {
  it('makes one a day, in UTC, whatever the time of day', () => {
    expect(show(missingPartitions([], Date.parse('2027-01-02T23:59:59Z'), Date.parse('2027-01-04T00:00:01Z'), 1)))
      .toEqual(['2027-01-02..2027-01-03', '2027-01-03..2027-01-04', '2027-01-04..2027-01-05']);
  });

  it('fills only what is missing, without overlapping', () => {
    const have = [{ from: -Infinity, to: at('2027-01-04') }, { from: at('2027-01-06'), to: at('2027-01-07') }];
    expect(show(missingPartitions(have, at('2027-01-01'), at('2027-01-09'), 1)))
      .toEqual(['2027-01-04..2027-01-05', '2027-01-05..2027-01-06', '2027-01-07..2027-01-08', '2027-01-08..2027-01-09']);
    expect(missingPartitions([{ from: -Infinity, to: at('2027-01-09') }], at('2027-01-01'), at('2027-01-09'), 1)).toEqual([]);
  });

  it('carries on when the span changes, either way', () => {
    const week = missingPartitions([{ from: at('2027-01-01'), to: at('2027-01-03') }], at('2027-01-02'), at('2027-01-12'), 7);
    expect(show(week)).toEqual(['2027-01-03..2027-01-07', '2027-01-07..2027-01-14']);
    expect(show(missingPartitions(week, at('2027-01-08'), at('2027-01-16'), 1))).toEqual(['2027-01-14..2027-01-15', '2027-01-15..2027-01-16']);
  });

  it('never leaves a gap, an overlap or an endless list', () => {
    for (let n = 0; n < 300; n++) {
      const rnd = (k: number) => Math.floor(Math.random() * k);
      const base = at('2027-01-01');
      const have = [] as { from: number; to: number }[];
      for (let d = rnd(5); d < 40; d += 1 + rnd(6)) { const len = 1 + rnd(4); have.push({ from: base + d * 86_400_000, to: base + (d + len) * 86_400_000 }); d += len; }
      const from = base + rnd(30) * 86_400_000 + rnd(86_400_000); const to = from + rnd(20) * 86_400_000;
      const all = [...have, ...missingPartitions(have, from, to, [1, 7, 30][rnd(3)])].sort((a, b) => a.from - b.from);
      for (let i = 1; i < all.length; i++) expect(all[i].from).toBeGreaterThanOrEqual(all[i - 1].to);
      for (let t = from; t < to; t += 86_400_000) expect(all.some((r) => r.from <= t && t < r.to)).toBe(true);
    }
  });

  it('uses longer ones for a long retention, so there are never hundreds', () => {
    for (const days of [1, 3, 31, 32, 180, 181, 365, 3650]) expect(days / partitionDays(days)).toBeLessThan(125);
    expect(partitionDays(3)).toBe(1);
  });
});

describe('room to change an old session log over', () => {
  const GB = 1024 ** 3;
  const disk = (total: number, free: number) => ({ total: total * GB, free: free * GB, usedPercent: 0 });
  it('needs as much again, over what recording keeps free', () => {
    expect(roomToChangeOver({ bytes: 102 * GB, rows: 230e6 }, disk(250, 6), true)).toBe(false);
    expect(roomToChangeOver({ bytes: 102 * GB, rows: 230e6 }, disk(500, 110), true)).toBe(false);
    expect(roomToChangeOver({ bytes: 102 * GB, rows: 230e6 }, disk(500, 130), true)).toBe(true);
    // Never analyzed: all of the table counts.
    expect(roomToChangeOver({ bytes: 50 * GB, rows: 0 }, disk(500, 60), true)).toBe(false);
  });
  it('counts the rows, not the empty space a lowered retention left', () => {
    expect(roomToChangeOver({ bytes: 100 * GB, rows: 20e6 }, disk(500, 40), true)).toBe(true);
  });
  it('only takes on a small one when the disk of the database is out of sight', () => {
    expect(roomToChangeOver({ bytes: 5 * GB, rows: 1e6 }, disk(500, 400), false)).toBe(false);
    expect(roomToChangeOver({ bytes: 0.5 * GB, rows: 1e6 }, null, true)).toBe(true);
    expect(roomToChangeOver({ bytes: 1024, rows: 2 }, disk(20, 0.1), true)).toBe(true);
  });
});
