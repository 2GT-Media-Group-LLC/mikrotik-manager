import { useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import clsx from 'clsx';
import type { RoamJourney, RoamStay } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useElementWidth } from '../../hooks/useElementWidth';
import { allMoves, markers, offline, ticks, toneOf, type View } from '../../utils/roamChart';
import { bandLabel, details, sentence, span } from '../../utils/roamText';
import { commonPrefix } from '../../utils/capacityCard';

const LANE = 40;
const TOP = 8;
const AXIS = 24;
const BAR = 10;
const MIN_ZOOM_MS = 60_000;

/** One hue, stronger the higher the band. */
const bandClass = (b: string | null) => (b === '2.4' ? 'fill-blue-400 dark:fill-blue-700'
  : b === '6' ? 'fill-blue-900 dark:fill-blue-200' : 'fill-blue-600 dark:fill-blue-400');
const TONE = { good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)' } as const;

const words = (parts: ReturnType<typeof sentence>) => parts.map((p) => (typeof p === 'string' ? p : p.ap)).join('');

/**
 * Where a client was over time: a lane per access point, a bar while it was
 * there, a line at each move. Drag across to look closer. Everything it shows
 * is in the list under it too.
 */
export default function RoamChart({ journey, view, onZoom }: { journey: RoamJourney; view: View; onZoom: (v: View) => void }) {
  const { formatTime, formatDateTime } = useDateTimeFormat();
  const [box, full] = useElementWidth<HTMLDivElement>();
  const svg = useRef<SVGSVGElement>(null);
  const hatch = useId();
  const [at, setAt] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  const labels = full < 560 ? 96 : 168;
  const width = Math.max(0, full - labels);
  const lanes = journey.summary.aps;
  // On a narrow page "SITE-AP1" and "SITE-AP2" would both be cut to "SITE-A…".
  const skip = full < 560 && lanes.length > 1 ? commonPrefix(lanes.map((a) => a.ap)).length : 0;
  const laneOf = useMemo(() => new Map(lanes.map((a, i) => [a.key, i])), [lanes]);
  const x = (t: number) => ((t - view.from) / (view.to - view.from)) * width;
  const y = (lane: number) => TOP + lane * LANE + LANE / 2;
  const plot = TOP + lanes.length * LANE;
  const now = Date.parse(journey.to);
  const inView = (a: number, b: number) => b >= view.from && a <= view.to;
  const clip = (t: number) => Math.min(width, Math.max(0, x(t)));

  const stays = journey.stays.filter((s) => inView(Date.parse(s.from), s.to ? Date.parse(s.to) : now));
  const moves = allMoves(journey.items).filter((m) => inView(Date.parse(m.at), Date.parse(m.at)));
  const gaps = offline(journey.stays, { from: Date.parse(journey.from), to: now }).filter((g) => inView(g.from, g.to));
  const days = view.to - view.from > 36 * 3_600_000;

  const time = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return view.from + (Math.min(width, Math.max(0, e.clientX - r.left)) / Math.max(1, width)) * (view.to - view.from);
  };
  const release = () => {
    if (drag) {
      const [from, to] = [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)];
      if (x(to) - x(from) > 6) onZoom({ from, to: Math.max(to, from + MIN_ZOOM_MS) });
    }
    setDrag(null);
  };

  const stayAt = (t: number): RoamStay | undefined =>
    journey.stays.find((s) => Date.parse(s.from) <= t && (s.to ? Date.parse(s.to) : now) >= t);
  const here = at === null ? undefined : stayAt(at);
  // A move counts as pointed at within 8 pixels; the nearest one is told.
  const near = at === null ? [] : moves.filter((m) => Math.abs(x(Date.parse(m.at)) - x(at)) <= 8)
    .sort((a, b) => Math.abs(Date.parse(a.at) - at) - Math.abs(Date.parse(b.at) - at));

  return (
    <div ref={box} className="relative select-none">
      {width > 0 && (
        <div className="flex">
          <div className="flex-shrink-0 pr-3" style={{ width: labels, paddingTop: TOP }}>
            {lanes.map((a) => (
              <div key={a.key} style={{ height: LANE }} className="flex flex-col justify-center min-w-0 leading-tight">
                <span className="text-xs font-medium text-ink truncate" title={a.ap}>{a.ap.slice(skip)}</span>
                <span className="text-[11px] text-ink-3 num-tab">{span(a.seconds)}</span>
              </div>
            ))}
          </div>
          <svg
            ref={svg} width={width} height={plot + AXIS} role="img"
            aria-label="Timeline of the access points this client was on. The list below has every entry."
            className="cursor-crosshair touch-pan-y"
            onPointerDown={(e) => { if (e.button === 0) { const t = time(e); setDrag({ from: t, to: t }); e.currentTarget.setPointerCapture(e.pointerId); } }}
            onPointerMove={(e) => { const t = time(e); setAt(t); setDrag((d) => (d ? { ...d, to: t } : d)); }}
            onPointerUp={release} onPointerCancel={() => setDrag(null)} onPointerLeave={() => setAt(null)}
          >
            <defs>
              <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="var(--surface-2)" /><line x1="0" y1="0" x2="0" y2="6" stroke="var(--line)" strokeWidth="2" />
              </pattern>
            </defs>
            {/* Too narrow to see as a stretch of time, a gap is told by its move's marker. */}
            {gaps.filter((g) => clip(g.to) - clip(g.from) >= 2).map((g) => (
              <rect key={g.from} x={clip(g.from)} y={TOP} width={clip(g.to) - clip(g.from)} height={plot - TOP} fill={`url(#${hatch})`} />
            ))}
            {lanes.map((a, i) => <line key={a.key} x1={0} x2={width} y1={y(i)} y2={y(i)} stroke="var(--line)" strokeWidth={1} />)}
            {stays.map((s, i) => {
              const from = clip(Date.parse(s.from));
              const to = clip(s.to ? Date.parse(s.to) : now);
              // Two pixels of surface between one stay and the next on a lane.
              const w = Math.max(2, to - from - 1);
              return <rect key={`${s.from}-${i}`} x={from} y={y(laneOf.get(s.key)!) - BAR / 2} width={w} height={BAR} rx={Math.min(3, w / 2)}
                className={clsx(bandClass(s.band), here && here !== s && 'opacity-60')} />;
            })}
            {moves.filter((m) => m.from.key !== m.to.key && laneOf.has(m.from.key)).map((m, i) => (
              <line key={`${m.at}-${i}`} x1={x(Date.parse(m.at))} x2={x(Date.parse(m.at))} y1={y(laneOf.get(m.from.key)!)} y2={y(laneOf.get(m.to.key)!)}
                stroke="var(--ink-3)" strokeWidth={1.5} opacity={moves.length > 80 ? 0.35 : 0.7} />
            ))}
            {lanes.flatMap((a, lane) => markers(
              moves.filter((m) => m.to.key === a.key).map((move) => ({ x: x(Date.parse(move.at)), move })), 20,
            ).map((k) => {
              const tone = toneOf(k.moves);
              const many = k.moves.length > 1;
              const r = many ? 7.5 : tone === 'good' ? 4 : 5.5;
              return (
                <g key={`${a.key}-${k.moves[0]!.at}`} transform={`translate(${k.x},${y(lane)})`}>
                  <circle r={r} fill={tone === 'good' ? 'var(--surface)' : TONE[tone]} stroke={tone === 'good' ? TONE.good : 'var(--surface)'} strokeWidth={2} />
                  {many
                    ? <text y={3} textAnchor="middle" fontSize={9} fontWeight={600} fill={tone === 'good' ? 'var(--ink)' : 'var(--surface)'}>{k.moves.length > 99 ? '99' : k.moves.length}</text>
                    : tone !== 'good' && <text y={3} textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--surface)">{tone === 'bad' ? '×' : '!'}</text>}
                </g>
              );
            }))}
            {ticks(view, width / 90).map((t) => (
              <g key={t} transform={`translate(${x(t)},${plot})`}>
                <line y2={4} stroke="var(--line)" />
                <text y={16} fontSize={11} fill="var(--ink-3)" textAnchor={x(t) < 24 ? 'start' : x(t) > width - 24 ? 'end' : 'middle'}>
                  {days ? new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) : formatTime(new Date(t))}
                </text>
              </g>
            ))}
            {drag && <rect x={Math.min(x(drag.from), x(drag.to))} width={Math.abs(x(drag.to) - x(drag.from))} y={0} height={plot} fill="var(--accent)" opacity={0.18} />}
            {at !== null && !drag && <line x1={x(at)} x2={x(at)} y1={0} y2={plot} stroke="var(--ink-3)" strokeWidth={1} strokeDasharray="2 3" />}
          </svg>
          {at !== null && !drag && (
            <div className="absolute z-10 pointer-events-none rounded-lg border border-line bg-surface shadow-lg px-3 py-2 text-xs max-w-[17rem]"
              style={{ top: plot + 6, ...(x(at) > width / 2 ? { right: width - x(at) + 8 } : { left: labels + x(at) + 8 }) }}>
              <div className="text-ink-3 num-tab">{formatDateTime(new Date(near[0]?.at ?? at), { year: undefined, second: near[0] ? '2-digit' : undefined })}</div>
              {near[0] ? (
                <>
                  <div className="font-semibold text-ink">{words(sentence(near[0]))}</div>
                  <div className="text-ink-2">{details(near[0]).join(' · ')}</div>
                  {near.length > 1 && <div className="text-ink-3">and {near.length - 1} more here. Drag across to look closer.</div>}
                </>
              ) : here ? (
                <>
                  <div className="font-semibold text-ink">{here.ap}</div>
                  <div className="text-ink-2">{[bandLabel(here.band), here.signal !== null && `${here.signal} dBm`, here.ssid].filter(Boolean).join(' · ')}</div>
                </>
              ) : <div className="font-semibold text-ink">Not on a MikroTik access point</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** What the marks mean. `bands`: those seen. */
export function RoamLegend({ bands, offline: away }: { bands: string[]; offline: boolean }) {
  return (
    <div className="flex items-center gap-x-4 gap-y-1 flex-wrap text-[11px] text-ink-2">
      {bands.map((b) => (
        <span key={b} className="inline-flex items-center gap-1.5">
          <svg width="16" height="8" aria-hidden><rect width="16" height="8" rx="2" className={bandClass(b)} /></svg>On {bandLabel(b)}
        </span>
      ))}
      {([['good', 'Smooth move', ''], ['warn', 'Weak or late', '!'], ['bad', 'Dropped', '×']] as const).map(([tone, label, sign]) => (
        <span key={tone} className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden>
            <circle r={tone === 'good' ? 4 : 5.5} fill={tone === 'good' ? 'var(--surface)' : TONE[tone]} stroke={tone === 'good' ? TONE.good : 'none'} strokeWidth={2} />
            {sign && <text y={3} textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--surface)">{sign}</text>}
          </svg>{label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden><circle r={7} fill="var(--surface)" stroke={TONE.good} strokeWidth={1.5} /><text y={3} textAnchor="middle" fontSize={9} fill="var(--ink)">3</text></svg>
        Several moves
      </span>
      {away && <span className="inline-flex items-center gap-1.5"><span className="inline-block w-4 h-2.5 rounded-sm border border-line" style={{ background: 'repeating-linear-gradient(45deg,var(--line) 0 2px,var(--surface-2) 2px 4px)' }} />Not on a MikroTik access point</span>}
    </div>
  );
}
