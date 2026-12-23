// The channel plan grid on Wireless → Overview: channels as columns, widths as
// rows, each radio filling the channels it actually covers (UniFi's channel
// plan, for the whole site rather than one AP).

export type PlanBand = '2.4' | '5' | '6';

export function bandOfFreq(mhz: number): PlanBand {
  return mhz < 2500 ? '2.4' : mhz < 5925 ? '5' : '6';
}

/** "5 GHz" for the radio a client is on: from its frequency, else RouterOS's band ("5ghz-a/n/ac"). */
export function radioBand(frequency?: number | null, band?: string | null): string | null {
  if (frequency) return `${bandOfFreq(frequency)} GHz`;
  const m = /^([256])ghz/i.exec(band ?? '');
  return m ? `${m[1] === '2' ? '2.4' : m[1]} GHz` : null;
}

/** Centre frequency of a channel number in a band. */
export function channelCentre(band: PlanBand, ch: number): number {
  // Channel 14 is the odd one: 12 MHz past 13, not 5.
  if (band === '2.4') return ch === 14 ? 2484 : 2407 + 5 * ch;
  return band === '5' ? 5000 + 5 * ch : 5950 + 5 * ch;
}

const CH_24 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const CH_5 = [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165];
/** UNII-4, shown only when a radio is on it. */
const CH_5_UNII4 = [169, 173, 177];
const CH_6 = Array.from({ length: 59 }, (_, i) => 1 + 4 * i);

/** Radar channels: a radio there may have to move. */
export function isDfs(band: PlanBand, ch: number): boolean {
  return band === '5' && ch >= 52 && ch <= 144;
}

/** The band's channels; the rarely used ones only when a radio needs them. */
export function planChannels(band: PlanBand, ranges: { low: number; high: number }[]): number[] {
  if (band === '2.4') {
    return ranges.some((r) => covers(r, channelCentre('2.4', 14))) ? [...CH_24, 14] : CH_24;
  }
  if (band === '5') {
    const unii4 = CH_5_UNII4.filter((c) => ranges.some((r) => covers(r, channelCentre('5', c))));
    return unii4.length ? [...CH_5, ...CH_5_UNII4] : CH_5;
  }
  return CH_6;
}

/** True when a channel's centre is inside the spectrum a radio takes up. */
function covers(r: { low: number; high: number }, centre: number): boolean {
  return centre > r.low && centre < r.high;
}

/** The channels of `channels` a radio occupying low..high MHz covers. */
export function coveredChannels(band: PlanBand, channels: number[], low: number, high: number): number[] {
  return channels.filter((c) => covers({ low, high }, channelCentre(band, c)));
}

/**
 * The channels of each standard width as blocks (the 20 MHz channels they
 * bond), for the bands that bond on a fixed grid: 5 and 6 GHz. A block is
 * left out when one of its channels isn't shown (UNII-4 hidden, say).
 * 2.4 GHz has none: a 40 MHz channel there is any control channel plus the
 * one four up or down.
 */
export function planBlocks(band: PlanBand, channels: number[], width: number): number[][] {
  if (band === '2.4') return width === 20 ? channels.map((c) => [c]) : [];
  const per = width / 20;
  if (!Number.isInteger(per) || per < 1) return [];
  const shown = new Set(channels);
  const blocks: number[][] = [];
  if (band === '6') {
    // 6 GHz: channel 1 starts every block of every width.
    for (let i = 0; i + per <= CH_6.length; i += per) blocks.push(CH_6.slice(i, i + per));
  } else {
    // 5 GHz: bonding never crosses a gap in the plan (64→100, 144→149).
    const runs = [CH_5.slice(0, 8), CH_5.slice(8, 20), [...CH_5.slice(20), ...CH_5_UNII4]];
    for (const run of runs) for (let i = 0; i + per <= run.length; i += per) blocks.push(run.slice(i, i + per));
  }
  return blocks.filter((b) => b.every((c) => shown.has(c)));
}

/** The widths a band's plan shows, plus any a radio uses. */
export function planWidths(band: PlanBand, used: number[]): number[] {
  const base = band === '2.4' ? [20, 40] : [20, 40, 80, 160];
  return [...new Set([...base, ...used])].sort((a, b) => a - b);
}
