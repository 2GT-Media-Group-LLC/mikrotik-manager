import { describe, expect, it } from 'vitest';
import { radioBand, bandOfFreq, coveredChannels, isDfs, planBlocks, planChannels, planWidths } from './channelPlan';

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

  it('lays out the bonded channels of each width, as UniFi does', () => {
    const ch5 = planChannels('5', []);
    expect(planBlocks('5', ch5, 40).slice(0, 3)).toEqual([[36, 40], [44, 48], [52, 56]]);
    expect(planBlocks('5', ch5, 80).map((b) => b[0])).toEqual([36, 52, 100, 116, 132, 149]);
    expect(planBlocks('5', ch5, 160)).toEqual([[36, 40, 44, 48, 52, 56, 60, 64], [100, 104, 108, 112, 116, 120, 124, 128]]);
    // With UNII-4 shown, 165–177 bond too.
    const unii4 = planChannels('5', [{ low: 5815, high: 5895 }]);
    expect(planBlocks('5', unii4, 80).map((b) => b[0])).toContain(165);
    expect(planBlocks('5', unii4, 160).map((b) => b[0])).toEqual([36, 100, 149]);
    expect(planBlocks('2.4', planChannels('2.4', []), 40)).toEqual([]);
    expect(planBlocks('6', planChannels('6', []), 160)[1][0]).toBe(33);
    expect(planWidths('2.4', [40])).toEqual([20, 40]);
    expect(planWidths('5', [80])).toEqual([20, 40, 80, 160]);
  });
});

describe('radioBand', () => {
  it('names a client\'s band from the channel, else the setting', () => {
    expect(radioBand(5180, '5ghz-a/n/ac')).toBe('5 GHz');
    expect(radioBand(2437)).toBe('2.4 GHz');
    expect(radioBand(null, '2ghz-b/g/n')).toBe('2.4 GHz');
    expect(radioBand(null, null)).toBeNull();
  });
});
