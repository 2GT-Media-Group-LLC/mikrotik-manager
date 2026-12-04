import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { UserX, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { settingsApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { docsUrl } from '../../version';

interface LoginBan {
  enabled: boolean; failures: number; windowMin: number; ban: '1h' | '1d' | '1w';
  scope: 'device' | 'site' | 'fleet'; includePrivate: boolean;
}
const DEFAULTS: LoginBan = { enabled: false, failures: 5, windowMin: 10, ban: '1d', scope: 'device', includePrivate: false };

/**
 * Ban after failed logins (#405): fail2ban for RouterOS, from the failed
 * logins in the devices' logs. Bans go on the brute-force preset's list, so
 * they take effect where that preset (or another rule dropping the list) is.
 * Fleet admins change it; fleet operators see it.
 */
export default function LoginBanCard() {
  const user = useAuthStore((s) => s.user);
  const fleet = !(user as { siteRoles?: unknown } | null)?.siteRoles;
  const canRead = fleet && (user?.role === 'admin' || user?.role === 'operator');
  const canEdit = fleet && user?.role === 'admin';
  const qc = useQueryClient();
  const { data: settings } = useQuery({
    queryKey: ['settings'],
    queryFn: () => settingsApi.get().then((r) => r.data),
    enabled: canRead,
  });
  const stored = { ...DEFAULTS, ...((settings?.['login_ban'] as Partial<LoginBan>) ?? {}) };
  const [form, setForm] = useState<LoginBan>(stored);
  const storedKey = JSON.stringify(stored);
  useEffect(() => { setForm(JSON.parse(storedKey)); }, [storedKey]);
  const save = useMutation({
    mutationFn: (v: LoginBan) => settingsApi.update({ login_ban: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
  if (!canRead) return null;
  const dirty = JSON.stringify(form) !== storedKey;
  const set = <K extends keyof LoginBan>(k: K, v: LoginBan[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <UserX className="w-4 h-4 text-red-500" />
            <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">Ban after failed logins</h2>
          </div>
          <p className="text-xs text-gray-500 dark:text-slate-400 max-w-3xl">
            Like fail2ban: the devices log every failed login (SSH, WinBox, WebFig, API, FTP, Telnet) with where it came from.
            Enough from one address puts it on <span className="font-mono">mtm-banned</span>, the list the{' '}
            <a href={docsUrl('devices/#brute-force-protection')} target="_blank" rel="noreferrer" className="text-blue-500 hover:underline">Brute-force protection</a>{' '}
            preset drops, so a ban only takes effect on devices with that preset. The manager&apos;s own address and the
            preset&apos;s never-ban addresses are never banned. VPN logins aren&apos;t covered: RouterOS doesn&apos;t log their address.
          </p>
        </div>
        <button
          onClick={() => canEdit && save.mutate({ ...form, enabled: !form.enabled })}
          disabled={!canEdit || save.isPending}
          aria-label={form.enabled ? 'Turn off banning after failed logins' : 'Turn on banning after failed logins'}
          className={clsx('relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors',
            canEdit ? 'cursor-pointer' : 'cursor-not-allowed opacity-50', form.enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600')}>
          <span className={clsx('inline-block h-5 w-5 transform rounded-full bg-white shadow transition', form.enabled ? 'translate-x-5' : 'translate-x-0')} />
        </button>
      </div>
      <fieldset disabled={!canEdit} className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 dark:text-slate-400">Failed logins</span>
          <input type="number" min={2} max={100} className="input w-20" value={form.failures}
            onChange={(e) => set('failures', Number(e.target.value))} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 dark:text-slate-400">within (minutes)</span>
          <input type="number" min={1} max={1440} className="input w-24" value={form.windowMin}
            onChange={(e) => set('windowMin', Number(e.target.value))} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 dark:text-slate-400">ban for</span>
          <select className="input" value={form.ban} onChange={(e) => set('ban', e.target.value as LoginBan['ban'])}>
            <option value="1h">an hour</option><option value="1d">a day</option><option value="1w">a week</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 dark:text-slate-400">on</span>
          <select className="input" value={form.scope} onChange={(e) => set('scope', e.target.value as LoginBan['scope'])}>
            <option value="device">the device it failed on</option>
            <option value="site">every device in its site</option>
            <option value="fleet">every device</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2">
          <input type="checkbox" checked={form.includePrivate} onChange={(e) => set('includePrivate', e.target.checked)} />
          <span className="text-xs text-gray-600 dark:text-slate-300">Private addresses too</span>
        </label>
        {canEdit && dirty && (
          <button className="btn-primary" onClick={() => save.mutate(form)} disabled={save.isPending}>
            {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
          </button>
        )}
      </fieldset>
      {save.isError && <p className="text-xs text-red-500 mt-2">
        {(save.error as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Couldn’t save.'}
      </p>}
    </div>
  );
}
