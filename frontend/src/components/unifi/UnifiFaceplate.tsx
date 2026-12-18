import PortGlyph, { GLYPH_SCALE, GLYPH_WIDTH, type GlyphKind } from '../ports/PortGlyph';
import type { UnifiPort } from '../../services/api';
import { speedLabel } from '../../utils/unifiDevices';

/** The console's connector word, as a glyph. */
const kindOf = (p: UnifiPort): GlyphKind =>
  p.connector === 'RJ45' ? 'rj45' : p.connector === 'QSFP28' ? 'qsfp' : p.connector ? 'sfp' : 'rj45';

/**
 * Copper ports in two rows, odd above even, as most switches number them;
 * a handful in one. Cages go to the right, in their own group.
 */
export function faceplateRows(ports: UnifiPort[]): { copper: UnifiPort[][]; cages: UnifiPort[][] } {
  const copper = ports.filter((p) => kindOf(p) === 'rj45');
  const cages = ports.filter((p) => kindOf(p) !== 'rj45');
  const split = (list: UnifiPort[], from: number) => (list.length > from
    ? [list.filter((_, i) => i % 2 === 0), list.filter((_, i) => i % 2 === 1)]
    : list.length ? [list] : []);
  return { copper: split(copper, 10), cages: split(cages, 4) };
}

export function portTitle(p: UnifiPort, lagOf: Map<number, number>): string {
  const lines = [`Port ${p.idx}${p.connector ? ` (${p.connector})` : ''}`,
    p.up ? `Up, ${speedLabel(p.speedMbps)}` : p.up === false ? 'Down' : 'State unknown',
    p.maxSpeedMbps ? `Up to ${speedLabel(p.maxSpeedMbps)}` : null,
    p.poe ? `PoE ${p.poe.standard ?? ''}: ${p.poe.enabled ? (p.poe.state === 'UP' ? 'powering a device' : 'on, nothing drawing') : 'off'}` : null,
    lagOf.has(p.idx) ? `In LAG ${lagOf.get(p.idx)}` : null];
  return lines.filter(Boolean).join('\n');
}

/**
 * A UniFi device's ports as its console reports them (1.2): up or down,
 * speed, cage or jack, and PoE. A port that supplies PoE can be clicked to
 * power-cycle it, where the account may.
 */
export default function UnifiFaceplate({ ports, lags, onPort }: {
  ports: UnifiPort[];
  lags: number[][];
  /** Click on a PoE port; none: not clickable. */
  onPort?: (p: UnifiPort) => void;
}) {
  if (!ports.length) return null;
  const lagOf = new Map<number, number>();
  lags.forEach((l, i) => l.forEach((idx) => lagOf.set(idx, i + 1)));
  const { copper, cages } = faceplateRows(ports);
  const tile = (p: UnifiPort) => {
    const kind = kindOf(p);
    const clickable = !!onPort && !!p.poe?.enabled;
    const body = (
      <>
        <PortGlyph kind={kind} state={p.up ? 'up' : 'down'} poe={!!p.poe?.enabled} powering={p.poe?.state === 'UP'} />
        <span className="mono text-[10px]" style={{ color: 'var(--ink-3)' }}>{p.idx}{lagOf.has(p.idx) ? '·L' : ''}</span>
      </>
    );
    const style = { width: GLYPH_WIDTH[kind] * GLYPH_SCALE };
    return clickable ? (
      <button key={p.idx} type="button" title={`${portTitle(p, lagOf)}\nClick to power-cycle its PoE`} onClick={() => onPort!(p)}
        className="flex flex-col items-center gap-0.5 rounded hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" style={style}>
        {body}
      </button>
    ) : (
      <div key={p.idx} title={portTitle(p, lagOf)} className="flex flex-col items-center gap-0.5" style={style}>{body}</div>
    );
  };
  const group = (rows: UnifiPort[][], key: string) => rows.length > 0 && (
    <div key={key} className="flex flex-col gap-1.5">
      {rows.map((row, i) => <div key={i} className="flex gap-1">{row.map(tile)}</div>)}
    </div>
  );
  return (
    <div className="overflow-x-auto">
      <div className="inline-flex items-start gap-6 rounded-lg p-3" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
        {group(copper, 'copper')}
        {group(cages, 'cages')}
      </div>
    </div>
  );
}
