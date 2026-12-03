import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X, KeySquare, Loader2, CheckCircle, AlertCircle, Eye, EyeOff, Dices, Info } from 'lucide-react';
import { devicesApi } from '../../services/api';
import ReviewChangesButton from '../common/ReviewChangesButton';
import type { Device } from '../../types';

const MAX = 128;

/** Why the typed password can't be sent, or null. The server checks the same. */
function problem(pw: string, again: string): string | null {
  if (!pw) return null;
  if (pw.length > MAX) return `Longer than ${MAX} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(pw)) return 'Has a control character in it.';
  if (/^\s|\s$/.test(pw)) return 'Starts or ends with a space.';
  if (again && again !== pw) return 'The two passwords don’t match.';
  return null;
}

/** 20 characters from a set that reads unambiguously and types anywhere. */
function generate(): string {
  const set = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.';
  const bytes = new Uint32Array(20);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => set[b % set.length]).join('');
}

/**
 * Change the password of the RouterOS user the manager logs in as, on the
 * devices themselves, and save it as their login here. Each device is checked
 * with a new login before the password is saved; if that fails, the device
 * gets its old password back.
 */
export default function DevicePasswordModal({ devices, onClose }: { devices: Device[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const users = [...new Set(devices.map((d) => d.api_username).filter(Boolean))];
  const sshOnly = devices.filter((d) => d.ssh_only);

  const body = () => ({ device_ids: devices.map((d) => d.id), new_password: pw });
  const run = useMutation({
    mutationFn: () => devicesApi.changeDevicePassword(body()).then((r) => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['devices'] }); setError(''); },
    onError: (err: unknown) => {
      setError((err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Could not change the password.');
    },
  });

  const issue = problem(pw, again);
  const ready = pw !== '' && again === pw && !issue;
  const out = run.data;
  const one = devices.length === 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <KeySquare className="w-4 h-4" /> Change Device Password{one ? '' : ` on ${devices.length} devices`}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            Changes the password of the user MikroTik Manager logs in as
            ({users.length === 1 ? <strong>{users[0]}</strong> : `${users.length} different users`}) on
            {one ? ' the device' : ' each device'}, and saves it here. Each device is checked with a new login
            before the password is saved; if that login fails, the device gets its old password back.
            Other users on the device aren&apos;t changed.
          </p>
          {sshOnly.length > 0 && (
            <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-400">
              <Info className="w-4 h-4 flex-shrink-0" />
              <span>
                {sshOnly.length === 1 ? `${sshOnly[0].name} was` : `${sshOnly.length} devices were`} added over SSH only and
                will be skipped: change the password in RouterOS, then use Change login.
              </span>
            </div>
          )}

          {!out && (
            <div className="space-y-3">
              <div>
                <label className="label">New password *</label>
                <div className="flex gap-2">
                  <input className="input flex-1 font-mono" type={show ? 'text' : 'password'} value={pw} maxLength={MAX + 1}
                    onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
                  <button type="button" className="btn-secondary px-2" title={show ? 'Hide' : 'Show'} onClick={() => setShow((v) => !v)}>
                    {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button type="button" className="btn-secondary px-2 inline-flex items-center gap-1 text-sm" title="Make up a strong password"
                    onClick={() => { const g = generate(); setPw(g); setAgain(g); setShow(true); }}>
                    <Dices className="w-4 h-4" /> Generate
                  </button>
                </div>
              </div>
              <div>
                <label className="label">New password again *</label>
                <input className="input font-mono" type={show ? 'text' : 'password'} value={again}
                  onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
              </div>
              {issue && <p className="text-xs text-red-600 dark:text-red-400">{issue}</p>}
              <p className="text-xs text-gray-400 dark:text-slate-500">
                Keep a copy somewhere safe: MikroTik Manager stores it encrypted and never shows it again.
              </p>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            </div>
          )}

          {out && (
            <div className="space-y-2">
              <p className="text-sm text-gray-700 dark:text-slate-200">
                Changed on {out.changed} of {out.results.length}.{out.failed ? ` ${out.failed} kept their current password.` : ''}
              </p>
              <div className="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-slate-700 border border-gray-200 dark:border-slate-700 rounded-lg">
                {out.results.map((r) => (
                  <div key={r.id} className="flex items-start gap-2 px-3 py-2 text-sm">
                    {r.ok ? <CheckCircle className="w-4 h-4 text-green-600 flex-shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />}
                    <div>
                      <div className="text-gray-900 dark:text-white">{r.name}</div>
                      {r.error && <div className="text-xs text-red-600 dark:text-red-400">{r.error}</div>}
                      {r.notes?.map((n) => <div key={n} className="text-xs text-gray-500 dark:text-slate-400">{n}</div>)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button onClick={onClose} className="btn-secondary">{out ? 'Close' : 'Cancel'}</button>
            {!out && (
              <>
                <ReviewChangesButton request={() => devicesApi.changeDevicePassword(body())} disabled={!ready || run.isPending}
                  deviceName={one ? devices[0].name : undefined} onApply={() => run.mutate()} applyLabel="Change password" />
                <button className="btn-primary flex items-center gap-2" disabled={!ready || run.isPending} onClick={() => run.mutate()}>
                  {run.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeySquare className="w-4 h-4" />}
                  {run.isPending ? 'Changing and checking…' : 'Change password'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
