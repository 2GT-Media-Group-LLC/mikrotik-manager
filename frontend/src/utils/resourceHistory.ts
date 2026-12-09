import type { ResourcePoint } from '../types';

const WINDOW_MS = 5 * 60_000;
const WINDOWS_PER_HOUR = 12;

function validPercent(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

/** Resource timestamps mark the end of each five-minute window. */
export function lastHourResourcePeaks(rows: ResourcePoint[], fetchedAt: number) {
  const rowsByTime = new Map(rows.map((row) => [Date.parse(row.time), row]));
  const end = Math.ceil(fetchedAt / WINDOW_MS) * WINDOW_MS;
  const start = end - WINDOWS_PER_HOUR * WINDOW_MS;
  const windows = Array.from({ length: WINDOWS_PER_HOUR + 1 }, (_, index) =>
    rowsByTime.get(start + index * WINDOW_MS),
  );

  return {
    cpu: windows.map((row) => validPercent(row?.cpu_load_peak ?? row?.cpu_load)),
    memory: windows.map((row) => {
      const used = row?.memory_used_peak ?? row?.memory_used;
      const total = row?.memory_total;
      return used != null && total != null && total > 0 ? validPercent(100 * used / total) : null;
    }),
  };
}
