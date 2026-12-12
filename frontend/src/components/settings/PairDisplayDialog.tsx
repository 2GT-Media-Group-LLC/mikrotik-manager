import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Tv, X } from 'lucide-react';
import { authApi } from '../../services/api';
import type { User } from '../../types';

/** A code as the screen shows it: 8 of these letters and digits, dash optional. */
const CODE_RE = /^[A-HJ-NP-Z2-9]{4}-?[A-HJ-NP-Z2-9]{4}$/;

/**
 * Let a TV or wall screen in (#581). The screen shows a code on /display; this
 * approves it as one of the viewer accounts. The screen is read-only whatever
 * the account, and signs out when the account's sessions are ended.
 */
export default function PairDisplayDialog({ users, onClose }: { users: User[]; onClose: () => void }) {
  // Topology viewers are stored as viewers too, and their display shows the map.
  const viewers = users.filter((u) => u.role === 'viewer');
  const [code, setCode] = useState('');
  const [userId, setUserId] = useState<number | null>(viewers[0]?.id ?? null);
  const [done, setDone] = useState('');
  const typed = code.trim().toUpperCase().replace(/\s/g, '');
  const codeError = typed && !CODE_RE.test(typed) ? 'The code is 8 letters and digits, like ABCD-EFGH.' : '';

  const approve = useMutation({
    meta: { inlineError: true },
    mutationFn: () => authApi.displayApprove(typed, userId!),
    onSuccess: (r) => setDone(`${r.data.message}${r.data.from ? ` (asked from ${r.data.from})` : ''}`),
  });
  const error = (approve.error as { response?: { data?: { error?: string } } } | null)?.response?.data?.error
    ?? (approve.error ? 'Could not approve the display.' : '');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-md mx-4 p-5 space-y-4" role="dialog" aria-label="Pair a Display">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <Tv className="w-4 h-4" /> Pair a Display
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-slate-200" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        {done ? (
          <>
            <p className="text-sm text-green-700 dark:text-green-400">{done}</p>
            <div className="flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-600 dark:text-slate-300">
              On the TV or wall screen, open this manager and choose <b>Sign in a TV or wall screen</b> on the sign-in
              page. Enter the code it shows. The screen signs in read-only and stays signed in; to sign it out, use
              {' '}<b>Sign out everywhere</b> on its account.
            </p>
            <div>
              <label className="label" htmlFor="display-code">Code on the screen</label>
              <input
                id="display-code"
                className={`input font-mono uppercase tracking-widest ${codeError ? 'border-red-400' : ''}`}
                placeholder="ABCD-EFGH"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              {codeError && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{codeError}</p>}
            </div>
            <div>
              <label className="label" htmlFor="display-account">Sign in as</label>
              {viewers.length ? (
                <select
                  id="display-account"
                  className="input"
                  value={userId ?? ''}
                  onChange={(e) => setUserId(Number(e.target.value))}
                >
                  {viewers.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
                </select>
              ) : (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  A display signs in as a viewer account. Add one under Add User first, for example &quot;lobby-tv&quot;.
                </p>
              )}
              <p className="text-xs text-gray-400 mt-1">
                It sees what that account sees: its sites, or only the map for a Topology viewer. A dedicated account
                per screen lets you sign one out without the others.
              </p>
            </div>
            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <div className="flex justify-end gap-3">
              <button className="btn-secondary" onClick={onClose}>Cancel</button>
              <button
                className="btn-primary"
                disabled={!typed || !!codeError || userId == null || approve.isPending}
                onClick={() => approve.mutate()}
              >
                Approve
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
