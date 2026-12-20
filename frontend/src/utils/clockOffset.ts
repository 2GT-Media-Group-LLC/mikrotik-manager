/** An exporter's clock offset as the NetFlow page says it (#671): "3 h behind", "2 days ahead". */
export function clockOffsetText(sec: number): string {
  const abs = Math.abs(sec);
  const [n, unit] = abs >= 2 * 86_400 ? [Math.round(abs / 86_400), 'days']
    : abs >= 2 * 3600 ? [Math.round(abs / 3600), 'h']
      : [Math.max(1, Math.round(abs / 60)), 'min'];
  const amount = abs >= 365 * 86_400 ? `${Math.round(abs / (365.25 * 86_400))} years` : `${n} ${unit}`;
  return `${amount} ${sec < 0 ? 'behind' : 'ahead'}`;
}
