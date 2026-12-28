/**
 * Port colors by link speed: one color per speed band, for the strip under
 * each port and the legend beside the switch.
 */
export interface SpeedBand { label: string; color: string }

/** Slowest first; a link is in the last band whose `from` (Mbps) it reaches. */
const BANDS: (SpeedBand & { from: number })[] = [
  { from: 0, label: '10M/100M', color: '#f59e0b' },
  { from: 1_000, label: '1G', color: '#22c55e' },
  { from: 2_500, label: '2.5G/5G', color: '#06b6d4' },
  { from: 10_000, label: '10G', color: '#3b82f6' },
  { from: 25_000, label: '25G', color: '#a855f7' },
  { from: 40_000, label: '40G+', color: '#ec4899' },
];

export interface PortSpeed { running?: boolean; disabled?: boolean; link_rate?: string | null; speed?: string | null }

/** The negotiated rate as RouterOS reports it ("1Gbps", "2.5Gbps"), or null for a port with no link. */
export function portRate(p: PortSpeed): string | null {
  return p.running && !p.disabled ? p.link_rate || p.speed || null : null;
}

/** The band a port's link is in, or null with no link or a rate that isn't known. */
export function speedBand(p: PortSpeed): SpeedBand | null {
  const m = /^([\d.]+)\s*([GM])/i.exec(portRate(p) ?? '');
  const mbps = m ? parseFloat(m[1]) * (m[2].toUpperCase() === 'G' ? 1000 : 1) : 0;
  if (!(mbps > 0)) return null;
  return BANDS.filter((b) => mbps >= b.from).pop() ?? null;
}

/** The bands in use on these ports, slowest first, with how many ports are in each. */
export function speedLegend(ports: PortSpeed[]): (SpeedBand & { count: number })[] {
  const bands = ports.map((p) => speedBand(p)?.label);
  return BANDS.map(({ label, color }) => ({ label, color, count: bands.filter((l) => l === label).length }))
    .filter((b) => b.count > 0);
}

/** What a port's strip says, for its hover text. */
export function speedTitle(p: PortSpeed): string {
  if (p.disabled) return 'Disabled';
  if (!p.running) return 'No link';
  return portRate(p) ? `Linked at ${portRate(p)}` : 'No speed reported';
}
