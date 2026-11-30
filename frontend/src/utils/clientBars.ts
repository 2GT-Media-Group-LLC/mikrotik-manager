/**
 * Bars for the Dashboard's Connected Clients chart. The series arrives as
 * five-minute peaks; long ranges hold far more of them than fit as readable
 * bars, so they're grouped into equal slots of time and each bar shows the
 * highest count in its slot. Every sample counts towards a bar: the old
 * chart kept every Nth sample and dropped the rest, peaks and dips included.
 */
export interface ClientPoint { ts: number; value: number }
export interface ClientBar { ts: number; value: number; low: number }

/** Slot widths in minutes, smallest first. */
const WIDTHS = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440];

/** The narrowest slot that fits the range into at most `maxBars` bars. */
export function barMinutes(rangeMinutes: number, maxBars = 60): number {
  return WIDTHS.find((w) => rangeMinutes / w <= maxBars) ?? WIDTHS[WIDTHS.length - 1];
}

/** Group points into slots of `minutes`, aligned to the clock: peak and low per slot. */
export function clientBars(points: ClientPoint[], minutes: number): ClientBar[] {
  const width = minutes * 60_000;
  const bars: ClientBar[] = [];
  for (const p of points) {
    const slot = Math.floor(p.ts / width) * width;
    const bar = bars[bars.length - 1];
    if (bar && bar.ts === slot) {
      bar.value = Math.max(bar.value, p.value);
      bar.low = Math.min(bar.low, p.value);
    } else {
      bars.push({ ts: slot, value: p.value, low: p.value });
    }
  }
  return bars;
}

const RANGE_MINUTES = new Map([['1h', 60], ['6h', 360], ['24h', 1440], ['7d', 10080]]);

export function rangeMinutes(range: string): number {
  return RANGE_MINUTES.get(range) ?? 1440;
}

/** "5-min", "30-min", "3-hour", "1-day": for the chart's caption. */
export function barLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}-min`;
  if (minutes < 1440) return `${minutes / 60}-hour`;
  return `${minutes / 1440}-day`;
}
