import { describe, expect, it } from 'vitest';
import { bandOfFreq, coveredChannels, isDfs, planChannels } from './channelPlan';

describe('channel plan', () => {
  it('knows the band from the frequency', () => {
    expect(bandOfFreq(2437)).toBe('2.4');
    expect(bandOfFreq(5885)).toBe('5');
    expect(bandOfFreq(5955)).toBe('6');
  });

  it('fills the channels a radio really takes up', () => {
    const ch24 = planChannels('2.4', []);
    // Channel 6 at 20 MHz spans 2427–2447: 5, 6 and 7 have their centres inside.
    expect(coveredChannels('2.4', ch24, 2427, 2447)).toEqual([5, 6, 7]);
    // At 40 MHz most of the band.
    expect(coveredChannels('2.4', ch24, 2417, 2457)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    // Channel 11 at 40 MHz stops short of 14 (2484 MHz), which isn't shown.
    expect(planChannels('2.4', [{ low: 2442, high: 2482 }])).not.toContain(14);
    expect(planChannels('2.4', [{ low: 2474, high: 2494 }])).toContain(14);
    const ch5 = planChannels('5', []);
    expect(coveredChannels('5', ch5, 5250, 5330)).toEqual([52, 56, 60, 64]);
    expect(coveredChannels('5', ch5, 5170, 5190)).toEqual([36]);
  });

  it('shows UNII-4 only when a radio is there, and marks radar channels', () => {
    expect(planChannels('5', [{ low: 5250, high: 5330 }])).not.toContain(177);
    expect(planChannels('5', [{ low: 5815, high: 5895 }])).toContain(177);
    expect(isDfs('5', 52)).toBe(true);
    expect(isDfs('5', 149)).toBe(false);
    expect(isDfs('2.4', 6)).toBe(false);
  });
});
