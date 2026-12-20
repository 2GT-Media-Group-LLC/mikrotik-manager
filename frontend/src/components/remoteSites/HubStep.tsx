import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2, RefreshCw, Router, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { remoteSitesApi, type RemoteSiteForwardingResponse, type RemoteSiteHub } from '../../services/api';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../ChangeGuardDialog';
import { apiErrorMessage } from '../../utils/apiError';
import { forwardingOutcome, forwardingState, hubOptions, type HubOption } from '../../utils/remoteSiteWizard';
import { Notice, Warnings, hint } from './parts';

export const HUBS_KEY = ['remote-site-hubs'];

/**
 * Step 1: the hub, a managed router with a public address and a WireGuard
 * interface for sites. Sites are reached through it as a jump host, so it
 * must forward the manager's connections: turning that on is a write to the
 * hub, offered here with Review changes.
 */
export default function HubStep({ initialKey, onNext, onCancel }: {
  initialKey: string | null;
  onNext: (option: HubOption, hub: RemoteSiteHub) => void;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const [selected, setSelected] = useState<string | null>(initialKey);
  const [refreshing, setRefreshing] = useState(false);
  const [readError, setReadError] = useState('');
  const [forwardResult, setForwardResult] = useState<RemoteSiteForwardingResponse | null>(null);
  const [forwardError, setForwardError] = useState('');

  const { data: hubs, isLoading, error } = useQuery({
    queryKey: HUBS_KEY,
    queryFn: () => remoteSitesApi.hubs().then((r) => r.data),
    // A hub still being read shows up as it is; ask again until none is.
    refetchInterval: (q) => (q.state.data?.some((h) => h.refreshing) ? 3000 : false),
  });

  const refresh = async () => {
    setRefreshing(true);
    setReadError('');
    try {
      qc.setQueryData(HUBS_KEY, (await remoteSitesApi.hubs(true)).data);
    } catch (e) {
      setReadError(apiErrorMessage(e, 'Couldn’t read the hubs'));
    } finally {
      setRefreshing(false);
    }
  };

  const rows = (hubs ?? []).map((h) => ({ hub: h, options: hubOptions(h) }));
  const chosen = rows.flatMap((r) => r.options.map((o) => ({ o, hub: r.hub }))).find((x) => x.o.key === selected) ?? null;
  const forwarding = chosen ? forwardingState(chosen.hub) : null;
  const forwardOutcome = forwardResult ? forwardingOutcome(forwardResult) : null;

  const turnOn = useMutation({
    mutationFn: (hubId: number) => remoteSitesApi.forwarding(hubId),
    onSuccess: (res) => {
      guard.onSuccess(res);
      setForwardError('');
      setForwardResult(res.data);
      // The jump host's state is the server's: read the hubs again, whatever the outcome.
      void refresh();
    },
    // No lockout to confirm here: the route predicts none for an SSH setting.
    onError: (e) => { setForwardError(apiErrorMessage(e, 'Couldn’t turn on SSH forwarding')); void refresh(); },
  });

  const ready = !!chosen && !chosen.o.problem && !!forwarding?.ready;

  return (
    <div className="p-5 space-y-4">
      <div className="flex items-start gap-3">
        <p className="text-xs text-gray-500 dark:text-slate-400 flex-1">
          Pick the hub: a managed router with a public address and a WireGuard interface for sites. The site
          router dials it, so nothing new listens on the internet, and MikroTik Manager reaches the site through
          the hub as its jump host. Sites get the next free address in the interface&apos;s subnet.
        </p>
        <button type="button" className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1 shrink-0"
          onClick={() => { void refresh(); }} disabled={refreshing} title="Read the routers again">
          <RefreshCw className={clsx('w-3.5 h-3.5', refreshing && 'animate-spin')} /> Refresh
        </button>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400"><Loader2 className="w-4 h-4 animate-spin" /> Reading the routers…</div>
      )}
      {(error || readError) && <Notice tone="bad">{readError || apiErrorMessage(error, 'Couldn’t read the hubs')}</Notice>}
      {hubs && hubs.length === 0 && (
        <Notice tone="info">
          No online router has a WireGuard interface. Give the hub one for sites first (Network Services → WireGuard),
          with a listen port and an address such as 10.255.0.1/24, then refresh.
        </Notice>
      )}

      <div className="space-y-3" role="radiogroup" aria-label="Hub">
        {rows.map(({ hub, options }) => {
          const fw = forwardingState(hub);
          return (
            <div key={hub.device_id} className="rounded-lg border border-gray-200 dark:border-slate-700">
              <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-gray-100 dark:border-slate-700/60">
                <Router className="w-4 h-4 text-gray-400" />
                <span className="text-sm font-medium text-gray-900 dark:text-white">{hub.name}</span>
                <span className="mono text-[11px] text-gray-500 dark:text-slate-400">{hub.ip_address}</span>
                <span className={clsx('ml-auto px-2 py-0.5 rounded-full text-[11px] font-medium',
                  fw.ready ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300')}
                  title={fw.text}>
                  {fw.ready ? `Jump host: ${hub.jump_host?.name}` : hub.forwarding_on ? 'Not a jump host yet' : 'SSH forwarding off'}
                </span>
              </div>
              <div className="divide-y divide-gray-100 dark:divide-slate-700/60">
                {options.map((o) => (
                  <label key={o.key} className={clsx('flex items-start gap-2.5 px-3 py-2 text-sm',
                    o.problem ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800/50',
                    selected === o.key && 'bg-blue-50/60 dark:bg-blue-900/10')}>
                    <input type="radio" name="remote-site-hub" className="mt-1" disabled={!!o.problem}
                      checked={selected === o.key} onChange={() => { setSelected(o.key); setForwardResult(null); setForwardError(''); }} />
                    <span className="flex-1 min-w-0">
                      {o.iface ? (
                        <span className={clsx('block', o.problem ? 'text-gray-400 dark:text-slate-500' : 'text-gray-800 dark:text-slate-200')}>
                          <span className="font-medium">{o.iface}</span>
                          <span className="mono text-xs ml-2">{o.subnet ?? 'no IPv4 subnet'}</span>
                          <span className="text-xs ml-2 text-gray-500 dark:text-slate-400">
                            {o.listenPort ? `port ${o.listenPort}` : 'no listen port'}
                          </span>
                        </span>
                      ) : null}
                      {o.problem && <span className="block text-xs text-red-600 dark:text-red-400">{o.problem}</span>}
                      {o.warnings.map((w) => <span key={w} className="block text-xs text-amber-700 dark:text-amber-400">{w}</span>)}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {chosen && !chosen.o.problem && forwarding && !forwarding.ready && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 space-y-2">
          <p className="text-sm text-amber-800 dark:text-amber-300">{forwarding.text}</p>
          <p className={hint}>
            Turning it on sets <span className="mono">/ip ssh forwarding-enabled</span> on {chosen.hub.name} (under Change Guard), and
            makes sure there is a jump host for it: an existing one at its address, or one made from its own login.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ReviewChangesButton request={() => remoteSitesApi.forwarding(chosen.hub.device_id)} deviceName={chosen.hub.name}
              onApply={() => turnOn.mutate(chosen.hub.device_id)} applyLabel="Turn on SSH forwarding" disabled={turnOn.isPending} />
            <button type="button" className="btn-primary text-sm inline-flex items-center gap-2" disabled={turnOn.isPending}
              onClick={() => turnOn.mutate(chosen.hub.device_id)}>
              {turnOn.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              {turnOn.isPending ? 'Turning on…' : 'Turn on SSH forwarding'}
            </button>
          </div>
        </div>
      )}
      {forwardError && <Notice tone="bad">{forwardError}</Notice>}
      {forwardOutcome && forwardResult && (
        <Notice tone={forwardOutcome.tone}>
          <p>{forwardOutcome.message}</p>
          {forwardResult.jump_host && (
            <p className="text-xs">Jump host: {forwardResult.jump_host.name}{forwardResult.jump_host.created ? ' (made now)' : ''}</p>
          )}
        </Notice>
      )}
      <Warnings items={forwardOutcome?.warnings} />
      {chosen && <GuardedWriteUi state={guard} deviceId={chosen.hub.device_id} deviceName={chosen.hub.name} />}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={!ready}
          onClick={() => chosen && onNext(chosen.o, chosen.hub)}
          title={!chosen ? 'Pick a hub interface' : chosen.o.problem ?? (!forwarding?.ready ? forwarding?.text : undefined)}>
          Next <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
