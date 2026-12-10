/** Usage peaks on a fixed 0–100 scale, with gaps where polling missed a window. */
export default function ResourceTrend({ points = [], w = 96, h = 22, label, warningAt, activeIndex }: {
  points?: (number | null)[]; w?: number; h?: number; label?: string; warningAt?: number; activeIndex?: number;
}) {
  const known = points.filter((v): v is number => v !== null);
  if (known.length < 2) return <span style={{ display: 'block', width: w, height: h }} />;
  const x = (i: number) => 1 + (i * (w - 2)) / (points.length - 1);
  const y = (v: number) => h - 2 - (Math.min(100, v) / 100) * (h - 4);
  let line = '';
  let area = '';
  let run: [number, number][] = [];
  const close = () => {
    if (run.length > 1) area += `M${x(run[0][0]).toFixed(1)},${h} ${run.map(([i, v]) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} L${x(run[run.length - 1][0]).toFixed(1)},${h}Z `;
    run = [];
  };
  points.forEach((v, i) => {
    if (v === null) { close(); return; }
    line += `${run.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    run.push([i, v]);
  });
  close();
  const peak = Math.max(...known);
  const pk = points.indexOf(peak);
  const active = activeIndex == null ? null : points[activeIndex];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block max-w-full overflow-visible"
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {warningAt != null && <line x1={0} x2={w} y1={y(warningAt)} y2={y(warningAt)} stroke="var(--warn)" strokeOpacity={0.35} strokeDasharray="2 2" />}
      <path d={area} fill="var(--accent)" fillOpacity={0.08} />
      <path d={line} fill="none" stroke="var(--accent)" strokeOpacity={0.7} strokeWidth={1.3} />
      <circle cx={x(pk)} cy={y(peak)} r={2} fill="var(--ink-3)" />
      {activeIndex != null && (
        <line x1={x(activeIndex)} x2={x(activeIndex)} y1={0} y2={h} stroke="var(--ink-3)" strokeDasharray="2 2" />
      )}
      {activeIndex != null && active != null && (
        <circle cx={x(activeIndex)} cy={y(active)} r={3} fill="var(--accent)" />
      )}
    </svg>
  );
}
