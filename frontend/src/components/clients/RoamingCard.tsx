import { useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, ChevronRight, LogIn, LogOut, Radio, Repeat, RotateCw, Route, TriangleAlert, X, ZoomOut } from 'lucide-react';
import clsx from 'clsx';
import { clientsApi, type JourneyItem, type RoamJourney, type RoamMove, type RoamMoveOutcome } from '../../services/api';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useRememberedRange } from '../../hooks/useRememberedRange';
import LoadError from '../common/LoadError';
import RoamChart, { RoamLegend } from './RoamChart';
import { offline, viewOf, type View } from '../../utils/roamChart';
import { OUTCOMES, bandLabel, details, headline, kickText, needsLook, reasonText, sentence, span, unreadableText, type Part } from '../../utils/roamText';

const RANGES = ['1h', '24h', '7d', '30d'] as const;
const PAGE = 12;
const FILTERS = [['all', 'Everything'], ['ap', 'Between access points'], ['look', 'Worth a look']] as const;
type Filter = (typeof FILTERS)[number][0];

function Words({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) => typeof p === 'string' ? <span key={i}>{p}</span>
        : p.deviceId === null ? <strong key={i} className="font-semibold text-ink">{p.ap}</strong>
          : <Link key={i} to={`/devices/${p.deviceId}`} className="font-semibold text-ink hover:underline">{p.ap}</Link>)}
    </>
  );
}

const OUTCOME_LOOK: Record<RoamMoveOutcome, { icon: typeof Check; cls: string }> = {
  smooth: { icon: Check, cls: 'text-good' }, weak: { icon: TriangleAlert, cls: 'text-warn' },
  late: { icon: TriangleAlert, cls: 'text-warn' }, dropped: { icon: X, cls: 'text-bad' },
};
function Outcome({ outcome }: { outcome: RoamMoveOutcome }) {
  const { icon: Icon, cls } = OUTCOME_LOOK[outcome];
  return (
    <span className={clsx('inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap', cls)} title={OUTCOMES[outcome].title}>
      <Icon className="w-3.5 h-3.5" aria-hidden />{OUTCOMES[outcome].label}
    </span>
  );
}

const MOVE_ICON = { ap: ArrowRight, band: Radio, network: Radio, rejoin: RotateCw } as const;

function Entry({ item, inner = false }: { item: JourneyItem; inner?: boolean }) {
  const { formatTime } = useDateTimeFormat();
  const [open, setOpen] = useState(false);
  const Icon = item.type === 'move' ? MOVE_ICON[item.kind] : item.type === 'burst' ? Repeat : item.type === 'arrival' ? LogIn : LogOut;
  const facts = item.type === 'move' ? details(item)
    : item.type === 'arrival' ? [bandLabel(item.to.band), item.signal !== null && `${item.signal} dBm`, item.stayedSec !== null && `stayed ${span(item.stayedSec)}`].filter(Boolean)
      : item.type === 'departure' ? [item.kickedAt !== null ? kickText(item.kickedAt) : reasonText(item.reason), item.signal !== null && `${item.signal} dBm`].filter(Boolean)
        : item.dropped ? [`${item.dropped} left it offline for a few seconds`] : [];
  return (
    <li>
      <div className={clsx('flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-0.5 py-2', inner && 'pl-3 sm:pl-7')}>
        <span className="text-xs text-ink-3 num-tab whitespace-nowrap pt-0.5 w-full sm:w-[5.75rem] flex-shrink-0">{formatTime(new Date(item.at), { second: '2-digit' })}</span>
        <Icon className={clsx('w-4 h-4 mt-0.5 flex-shrink-0', item.type === 'burst' ? 'text-warn' : 'text-ink-3')} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-ink-2"><Words parts={sentence(item)} /></div>
          {facts.length > 0 && <div className="text-xs text-ink-3 num-tab">{facts.join(' · ')}</div>}
        </div>
        {item.type === 'move' && (item.kind !== 'rejoin' || item.outcome === 'dropped') && <Outcome outcome={item.outcome} />}
        {item.type === 'burst' && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-0.5 text-xs text-ink-2 hover:text-ink whitespace-nowrap">
            {open ? 'Hide' : 'Show'} each{open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>
      {open && item.type === 'burst' && <ul className="border-l-2 border-line ml-2 sm:ml-[6.4rem] mb-2">{[...item.moves].reverse().map((m: RoamMove, i) => <Entry key={`${m.at}-${i}`} item={m} inner />)}</ul>}
    </li>
  );
}

function Feed({ journey, view }: { journey: RoamJourney; view: View }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [shown, setShown] = useState(PAGE);
  const inView = journey.items.filter((i) => Date.parse(i.type === 'burst' ? i.until : i.at) >= view.from && Date.parse(i.at) <= view.to);
  const match: Record<Filter, (i: JourneyItem) => boolean> = {
    all: () => true, look: needsLook,
    ap: (i) => (i.type === 'move' && i.kind === 'ap') || (i.type === 'burst' && i.aps.length > 1),
  };
  const items = inView.filter(match[filter]).reverse();
  const day = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  return (
    <div>
      <div className="flex items-center gap-1 flex-wrap border-b border-line pb-2">
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setFilter(key); setShown(PAGE); }}
            className={clsx('px-2.5 py-1 rounded-md text-xs font-medium', filter === key ? 'bg-surface-3 text-ink' : 'text-ink-3 hover:text-ink')}>
            {label} <span className="num-tab text-ink-3">{inView.filter(match[key]).length}</span>
          </button>
        ))}
      </div>
      {items.length === 0 ? <p className="py-6 text-center text-xs text-ink-3">Nothing like that in this time.</p> : (
        <ul className="divide-y divide-line-soft">
          {items.slice(0, shown).map((i, n) => (
            <div key={`${i.at}-${n}`} className="contents">
              {(n === 0 || day(items[n - 1]!.at) !== day(i.at)) && <li className="pt-3 pb-1 text-[11px] font-semibold text-ink-3">{day(i.at)}</li>}
              <Entry item={i} />
            </div>
          ))}
        </ul>
      )}
      {items.length > shown && <button type="button" onClick={() => setShown((s) => s + PAGE * 4)} className="btn-secondary text-xs mt-2">Show more ({items.length - shown} left)</button>}
    </div>
  );
}

function Lines({ mac, range }: { mac: string; range: string }) {
  const { formatDateTime } = useDateTimeFormat();
  const { data, isLoading, error } = useQuery({
    queryKey: ['roaming-lines', mac, range], queryFn: () => clientsApi.getRoaming(mac, range, true).then((r) => r.data.lines ?? []),
  });
  if (error) return <LoadError what="log lines" error={error} />;
  if (isLoading) return <p className="text-xs text-ink-3">Loading…</p>;
  return (
    <div className="max-h-72 overflow-auto rounded-lg border border-line">
      <table className="w-full text-[11px]"><tbody className="divide-y divide-line-soft">
        {(data ?? []).map((l, i) => (
          <tr key={i} className="align-top">
            <td className="px-2 py-1 whitespace-nowrap text-ink-3 num-tab">{formatDateTime(l.at, { year: undefined, second: '2-digit' })}</td>
            <td className="px-2 py-1 whitespace-nowrap text-ink-2">{l.device}</td>
            <td className="px-2 py-1 mono text-ink-2 break-all">{l.message}</td>
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}

function Journey({ journey, mac, range }: { journey: RoamJourney; mac: string; range: string }) {
  const { formatDateTime } = useDateTimeFormat();
  const [zoom, setZoom] = useState<View | null>(null);
  const [lines, setLines] = useState(false);
  const whole = viewOf(journey);
  const view = zoom ?? whole;
  const { summary } = journey;
  const rough = summary.outcomes.weak + summary.outcomes.late + summary.outcomes.dropped;
  const stats: [string, number, string][] = [
    ['Between access points', summary.apMoves, 'Moves from one access point to another'],
    ['Band switches', summary.bandMoves, 'Moves between bands of the same access point'],
    ['Weak, late or dropped', rough, `${summary.outcomes.weak} to a weak signal, ${summary.outcomes.late} late, ${summary.outcomes.dropped} dropped`],
    ['Times it left', summary.departures, 'It was off every MikroTik access point for more than 30 seconds'],
  ];
  const bands = ['2.4', '5', '6'].filter((b) => journey.stays.some((s) => s.band === b));
  const t = summary.trouble;
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">{headline(journey)}</p>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {stats.map(([label, n, title]) => (
          <div key={label} title={title}><dd className="text-xl font-semibold text-ink num-tab leading-tight">{n.toLocaleString()}</dd><dt className="text-xs text-ink-3">{label}</dt></div>
        ))}
      </dl>
      {t && (
        <div className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 p-3 text-xs text-ink-2">
          <TriangleAlert className="w-4 h-4 text-warn flex-shrink-0" aria-hidden />
          <p>
            <strong className="text-ink">
              {t.count === t.of ? `All ${t.of}` : `${t.count} of the ${t.of}`} weak, late or dropped moves involve {t.ap}{t.band ? ` on ${bandLabel(t.band)}` : ''}.
            </strong>{' '}
            This client keeps using that radio where the signal is poor. Turning on <em>Disconnect clients with a weak signal</em> in
            Site Wi-Fi, or lowering that radio&apos;s power, can make it pick a better one sooner.
          </p>
        </div>
      )}
      {summary.unreadable.length > 0 && <div className="space-y-1">{summary.unreadable.map((u) => (
        <p key={u.ap} className="text-xs text-ink-3">
          {unreadableText(u)}
        </p>
      ))}
      </div>}
      {summary.kicks > 0 && (
        <p className="text-xs text-warn">
          The client was disconnected {summary.kicks} time{summary.kicks === 1 ? '' : 's'} because of such a reading. That&apos;s RouterOS&apos;s doing, not the client&apos;s.
        </p>
      )}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 min-h-7">
          <span className="text-xs text-ink-3">
            {zoom ? `${formatDateTime(new Date(view.from), { year: undefined })} to ${formatDateTime(new Date(view.to), { year: undefined })}` : 'Drag across the timeline to look closer.'}
          </span>
          {zoom && <button type="button" onClick={() => setZoom(null)} className="btn-secondary text-xs py-1 inline-flex items-center gap-1"><ZoomOut className="w-3.5 h-3.5" />Show all</button>}
        </div>
        <RoamChart journey={journey} view={view} onZoom={setZoom} />
        <RoamLegend bands={bands} offline={offline(journey.stays, whole).some((g) => g.to - g.from > 30_000)} />
      </div>
      <Feed key={`${view.from}-${view.to}`} journey={journey} view={view} />
      <div className="space-y-2">
        <button type="button" onClick={() => setLines((l) => !l)} aria-expanded={lines} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink">
          {lines ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}Log lines this was read from
        </button>
        {lines && <Lines mac={mac} range={range} />}
      </div>
    </div>
  );
}

/**
 * How a wireless client moved between access points, read from their logs:
 * roaming happens between polls, so nothing else records it.
 */
export default function RoamingCard({ mac, lastOn }: {
  mac: string;
  /** When an offline client was last on Wi-Fi: older than the time shown, an empty card says so (#712). */
  lastOn?: string | null;
}) {
  const { formatDateTime } = useDateTimeFormat();
  const [range, setRange] = useRememberedRange<(typeof RANGES)[number]>('roaming', '24h', RANGES);
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    queryKey: ['roaming', mac, range],
    queryFn: () => clientsApi.getRoaming(mac, range).then((r) => r.data),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Route className="w-4 h-4 text-ink-3" />
        <h2 className="text-sm font-semibold text-ink">Roaming</h2>
        <div className="ml-auto flex gap-1">
          {RANGES.map((r) => (
            <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
              className={clsx('px-2 py-1 text-xs rounded font-medium transition-colors', range === r ? 'bg-blue-600 text-white' : 'text-ink-3 hover:bg-surface-2')}>{r}</button>
          ))}
        </div>
      </div>
      {error ? <LoadError what="roaming history" error={error} />
        : isLoading ? <div className="py-6 text-center text-xs text-ink-3">Reading access point logs…</div>
          : !data || data.journey.stays.length === 0 ? (
            <p className="py-6 text-center text-xs text-ink-3">
              {lastOn ? <>Nothing in the access points&apos; logs for this time. It&apos;s offline, and was last on Wi-Fi {formatDateTime(lastOn)}: choose a time that goes back that far.</>
                : <>Nothing about this client in the access points&apos; logs for this time. It may have stayed on one access point throughout,
                  or the access point doesn&apos;t log wireless connections.</>}
            </p>
          ) : (
            <div className={clsx(isPlaceholderData && 'opacity-60')}>
              {data.truncatedBefore && <p className="text-xs text-ink-3 mb-2">This client has too many log lines to read them all, so this starts at {formatDateTime(data.truncatedBefore, { year: undefined })}.</p>}
              <Journey key={data.range} journey={data.journey} mac={mac} range={range} />
            </div>
          )}
    </div>
  );
}
