export default function StatusDot({ color = 'var(--good)', size = 6, healthy = false }: {
  color?: string; size?: number;
  /** Everything's healthy: the vibrant green that pulses (index.css). */
  healthy?: boolean;
}) {
  if (healthy) {
    return (
      <span className="health-pulse"
        style={{ width: size, height: size, borderRadius: 999, display: 'inline-block', flexShrink: 0,
          ['--pulse-spread' as string]: `${Math.round(size * 0.8)}px` }} />
    );
  }
  return (
    <span
      style={{
        width: size, height: size, borderRadius: 999, display: 'inline-block',
        background: color, flexShrink: 0,
      }}
    />
  );
}
