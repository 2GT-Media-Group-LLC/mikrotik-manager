import type { ResourcePoint } from '../types';

const WINDOW_MS = 5 * 60_000;
const WINDOWS_PER_HOUR = 12;

export interface ResourceHistoryPoint {
  time: number;
  percent: number | null;
  memory?: { used: number; total: number };
}

function validPercent(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

/** Resource timestamps mark the end of each five-minute window. */
export function lastHourResourcePeaks(rows: ResourcePoint[], fetchedAt: number): {
  cpu: ResourceHistoryPoint[]; memory: ResourceHistoryPoint[];
} {
  const rowsByTime = new Map(rows.map((row) => [Date.parse(row.time), row]));
  const end = Math.ceil(fetchedAt / WINDOW_MS) * WINDOW_MS;
  const start = end - WINDOWS_PER_HOUR * WINDOW_MS;
  const windows = Array.from({ length: WINDOWS_PER_HOUR + 1 }, (_, index) => {
    const time = start + index * WINDOW_MS;
    return { time, row: rowsByTime.get(time) };
  });

  return {
    cpu: windows.map(({ time, row }) => ({ time, percent: validPercent(row?.cpu_load_peak ?? row?.cpu_load) })),
    memory: windows.map(({ time, row }) => {
      const used = row?.memory_used_peak ?? row?.memory_used;
      const total = row?.memory_total;
      if (used == null || total == null || !Number.isFinite(total) || total <= 0) {
        return { time, percent: null };
      }
      const percent = validPercent(100 * used / total);
      return percent === null ? { time, percent } : { time, percent, memory: { used, total } };
    }),
  };
}
