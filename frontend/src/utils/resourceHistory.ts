import type { ResourcePoint } from '../types';

const WINDOW_MS = 5 * 60_000;
const WINDOWS_PER_HOUR = 12;

export interface ResourceHistoryPoint {
  windowEnd: number;
  time: number;
  percent: number | null;
  memory?: { used: number; total: number };
}

function validPercent(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

/**
 * Place samples on the five-minute grid while keeping their timestamps.
 * The current window's sample is timestamped at query time.
 */
export function lastHourResourcePeaks(rows: ResourcePoint[], fetchedAt: number): {
  cpu: ResourceHistoryPoint[]; memory: ResourceHistoryPoint[];
} {
  const rowsByWindowEnd = new Map(rows.map((row) => {
    const time = Date.parse(row.time);
    return [Math.ceil(time / WINDOW_MS) * WINDOW_MS, { row, time }];
  }));
  const end = Math.ceil(fetchedAt / WINDOW_MS) * WINDOW_MS;
  const start = end - WINDOWS_PER_HOUR * WINDOW_MS;
  const windows = Array.from({ length: WINDOWS_PER_HOUR + 1 }, (_, index) => {
    const windowEnd = start + index * WINDOW_MS;
    const sample = rowsByWindowEnd.get(windowEnd);
    return { windowEnd, time: sample?.time ?? windowEnd, row: sample?.row };
  });

  return {
    cpu: windows.map(({ row, ...window }) => ({
      ...window, percent: validPercent(row?.cpu_load_peak ?? row?.cpu_load),
    })),
    memory: windows.map(({ row, ...window }) => {
      const used = row?.memory_used_peak ?? row?.memory_used;
      const total = row?.memory_total;
      if (used == null || total == null || !Number.isFinite(total) || total <= 0) {
        return { ...window, percent: null };
      }
      const percent = validPercent(100 * used / total);
      return percent === null ? { ...window, percent } : { ...window, percent, memory: { used, total } };
    }),
  };
}
