import { pauseBelow, shouldPause } from '../diskSpace';

const GB = 1024 ** 3;
const disk = (total: number, free: number) => ({ total: total * GB, free: free * GB, usedPercent: 0 });

describe('when recording pauses for want of disk space (#771)', () => {
  it('keeps 5% free, at least 2 GB and at most 10 GB', () => {
    expect(pauseBelow(20 * GB)).toBe(2 * GB);
    expect(pauseBelow(100 * GB)).toBe(5 * GB);
    expect(pauseBelow(4000 * GB)).toBe(10 * GB);
  });

  it('pauses below the line and starts again only once there is half as much again', () => {
    expect(shouldPause(disk(100, 5.1), false)).toBe(false);
    expect(shouldPause(disk(100, 4.9), false)).toBe(true);
    expect(shouldPause(disk(100, 7.4), true)).toBe(true);
    expect(shouldPause(disk(100, 7.6), true)).toBe(false);
  });
});
