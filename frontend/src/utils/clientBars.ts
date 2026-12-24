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

const DAY = 86_400_000;

export interface TrendPoint { ts: number; value: number | null; low: number | null; before: number | null }

/**
 * The Connected Clients line: each slot's peak, beside the peak 24 hours
 * earlier. A stretch without polls gets an empty point, so the line breaks
 * there instead of drawing clients nobody counted.
 */
export function clientTrend(points: ClientPoint[], earlier: ClientPoint[], minutes: number): TrendPoint[] {
  const before = new Map(clientBars(earlier, minutes).map((b) => [b.ts + DAY, b.value]));
  const gap = Math.max(2 * minutes, 30) * 60_000;
  const trend: TrendPoint[] = [];
  for (const bar of clientBars(points, minutes)) {
    const last = trend[trend.length - 1];
    if (last && bar.ts - last.ts > gap) trend.push({ ts: last.ts + minutes * 60_000, value: null, low: null, before: null });
    trend.push({ ...bar, before: before.get(bar.ts) ?? null });
  }
  return trend;
}

const TICK_MINUTES = new Map([['1h', 10], ['6h', 60], ['24h', 240], ['7d', 1440]]);

/** Round local times for the axis: 16:00, 20:00, and midnights on the week. */
export function timeTicks(from: number, to: number, range: string): number[] {
  const step = TICK_MINUTES.get(range) ?? 240;
  const at = new Date(from);
  at.setHours(0, 0, 0, 0);
  const ticks: number[] = [];
  for (; at.getTime() <= to; at.setMinutes(at.getMinutes() + step)) {
    if (at.getTime() >= from) ticks.push(at.getTime());
  }
  return ticks;
}

/** Whole, round steps from zero to just above the highest count. */
export function countTicks(max: number): number[] {
  const rough = Math.max(1, (max * 1.1) / 4);
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= rough) ?? rough;
  const ticks = [0];
  while (ticks[ticks.length - 1] < max * 1.1) ticks.push(ticks.length * step);
  return ticks;
}
