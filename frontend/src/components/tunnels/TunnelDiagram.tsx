import { ArrowLeftRight, Building2, CheckCircle2, Circle, Cloud, Globe, Info, Lock, Network, Route } from 'lucide-react';
import clsx from 'clsx';
import type { DiagramEnd, DiagramLink, TunnelDiagramModel } from '../../utils/tunnelDiagram';

type Tone = 'a' | 'b';
const TONE: Record<Tone, { box: string; head: string; icon: string; lan: string }> = {
  a: {
    box: 'border-blue-200 bg-blue-50/60 dark:border-blue-900/60 dark:bg-blue-950/20',
    head: 'bg-blue-100/80 dark:bg-blue-900/30', icon: 'text-blue-600 dark:text-blue-400',
    lan: 'border-blue-200 bg-white/70 dark:border-blue-900/50 dark:bg-slate-900/40',
  },
  b: {
    box: 'border-green-200 bg-green-50/60 dark:border-green-900/60 dark:bg-green-950/20',
    head: 'bg-green-100/80 dark:bg-green-900/30', icon: 'text-green-600 dark:text-green-400',
    lan: 'border-green-200 bg-white/70 dark:border-green-900/50 dark:bg-slate-900/40',
  },
};

const chip = 'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-mono';

function Site({ end, tone, kind }: { end: DiagramEnd; tone: Tone; kind: string }) {
  const t = TONE[tone];
  return (
    <div className={clsx('rounded-xl border overflow-hidden flex flex-col', t.box)}>
      <div className={clsx('flex items-center gap-2 px-4 py-2.5', t.head)}>
        <Building2 className={clsx('w-5 h-5 flex-shrink-0', t.icon)} />
        <div className="min-w-0">
          <div className="font-semibold text-gray-900 dark:text-white truncate">{end.title}</div>
          {end.title !== end.router && <div className="text-xs text-gray-500 dark:text-slate-400 truncate">{end.router}</div>}
        </div>
      </div>
      <div className="p-4 space-y-3 flex-1 flex flex-col">
        <div className={clsx('rounded-lg border p-3', t.lan)}>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400 mb-1">LAN</div>
          {end.lans.length === 0 ? <div className="text-sm text-gray-400">No networks</div> : (
            <ul className="space-y-0.5">
              {end.lans.map((n) => (
                <li key={n} className="flex items-center gap-1.5 font-mono text-sm text-gray-900 dark:text-white">
                  <Network className={clsx('w-3.5 h-3.5', t.icon)} /> {n}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 mt-auto">
          <span className={clsx(chip, 'border-gray-200 bg-white text-gray-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200')}
            title="Where the other end reaches it on the internet">
            <Globe className="w-3 h-3" /> {end.wan ?? 'behind NAT'}
          </span>
          {end.tunnelIp && (
            <span className={clsx(chip, 'border-purple-200 bg-purple-50 text-purple-800 dark:border-purple-800 dark:bg-purple-950/40 dark:text-purple-300')}
              title={`Its address inside the ${kind} tunnel`}>
              {kind === 'WireGuard' ? 'WG' : 'Tunnel'} {end.tunnelIp}
            </span>
          )}
        </div>
        {end.note && <div className="text-xs text-amber-700 dark:text-amber-400">{end.note}</div>}
      </div>
    </div>
  );
}

function TunnelLink({ link }: { link: DiagramLink }) {
  const bar = link.state === 'up'
    ? 'bg-gradient-to-r from-purple-600 via-purple-500 to-purple-600 text-white border-purple-600 shadow-sm shadow-purple-500/30'
    : link.state === 'down'
      ? 'bg-red-50 text-red-700 border-red-300 border-dashed dark:bg-red-950/30 dark:text-red-300 dark:border-red-800'
      : 'bg-gray-50 text-gray-500 border-gray-300 border-dashed dark:bg-slate-800 dark:text-slate-400 dark:border-slate-600';
  const dot = link.state === 'up' ? 'bg-green-400' : link.state === 'down' ? 'bg-red-500' : 'bg-gray-400';
  return (
    <div className="space-y-1">
      <div className={clsx('flex items-center justify-center gap-2 rounded-full border-2 px-3 py-1.5 text-sm font-medium', bar)}>
        <Lock className="w-3.5 h-3.5 flex-shrink-0" />
        <span className="truncate">{link.label}</span>
      </div>
      <div className="flex items-center justify-center gap-1.5 text-xs text-gray-600 dark:text-slate-300">
        <span className={clsx('w-2 h-2 rounded-full flex-shrink-0', dot)} aria-hidden />
        <span>{link.stateText}</span>
      </div>
      <div className="flex items-center justify-center gap-1 text-xs text-gray-500 dark:text-slate-400">
        <ArrowLeftRight className="w-3 h-3" /> {link.detail}
      </div>
    </div>
  );
}

/**
 * A site-to-site tunnel as a picture (#660): the two sites with their
 * networks, the internet between them, each link with its state, and what
 * each site reaches through it.
 */
export default function TunnelDiagram({ model }: { model: TunnelDiagramModel }) {
  const { a, b, links, kind } = model;
  return (
    <div className="space-y-4" aria-label={`Diagram of ${kind} tunnel ${model.name}`}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(13rem,1fr)_minmax(0,1fr)] items-stretch">
        <Site end={a} tone="a" kind={kind} />
        <div className="flex flex-col justify-center gap-4 py-2">
          <div className="flex flex-col items-center text-gray-400 dark:text-slate-500">
            <Cloud className="w-10 h-10" strokeWidth={1.5} />
            <span className="text-xs font-medium">Internet</span>
          </div>
          {links.map((l) => <TunnelLink key={l.label} link={l} />)}
        </div>
        <Site end={b} tone="b" kind={kind} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-gray-200 dark:border-slate-700 overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2 bg-gray-50 dark:bg-slate-800/60 text-sm font-semibold text-gray-900 dark:text-white">
            <Info className="w-4 h-4" /> Key Details
          </div>
          <dl className="divide-y divide-gray-100 dark:divide-slate-700 text-sm">
            {model.details.map((d) => (
              <div key={d.label} className="grid grid-cols-[minmax(0,12rem)_1fr] gap-3 px-4 py-1.5">
                <dt className="text-gray-500 dark:text-slate-400">{d.label}</dt>
                <dd className="text-gray-900 dark:text-white font-mono text-xs self-center break-words">{d.value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="rounded-xl border border-gray-200 dark:border-slate-700 overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2 bg-gray-50 dark:bg-slate-800/60 text-sm font-semibold text-gray-900 dark:text-white">
            <Route className="w-4 h-4" /> Route Overview
          </div>
          <ul className="p-4 space-y-2 text-sm">
            {model.routes.map((r) => (
              <li key={r} className="flex items-start gap-2 text-gray-700 dark:text-slate-200">
                {model.up
                  ? <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-green-600 dark:text-green-400" />
                  : <Circle className="w-4 h-4 mt-0.5 flex-shrink-0 text-gray-400 dark:text-slate-500" />} {r}
              </li>
            ))}
          </ul>
          <p className="px-4 pb-4 text-xs text-gray-500 dark:text-slate-400">
            {model.up
              ? <>Hosts in {a.lans.join(', ') || a.title} and {b.lans.join(', ') || b.title} reach each other through the encrypted tunnel.</>
              : <>The routes are set up, but the tunnel isn&rsquo;t up, so nothing gets through it yet.</>}
          </p>
        </div>
      </div>
    </div>
  );
}
