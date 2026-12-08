import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Tv, RefreshCw } from 'lucide-react';
import { authApi } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { useThemeStore } from '../store/themeStore';
import CircuitBackground from '../components/CircuitBackground';

/** How often the screen asks whether it was approved. */
const POLL_MS = 3000;

/**
 * Sign in a TV or wall screen (#581) with nothing typed on it: it shows a
 * code, an admin enters the code in Settings → Users & Roles, and the screen signs in
 * read-only. A code lasts ten minutes; the page fetches a new one when it runs out.
 */
export default function DisplayPairPage() {
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);
  const setAuth = useAuthStore((s) => s.setAuth);
  const { theme } = useThemeStore();
  const isDark = theme === 'dark';
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  const secret = useRef<string | null>(null);

  useEffect(() => {
    if (token) return;
    let cancelled = false;
    let timer: number | undefined;
    // A new code from the start: the old one is gone.
    const restart = () => { setCode(null); setGeneration((g) => g + 1); };
    const poll = () => {
      if (cancelled || !secret.current) return;
      authApi.displayPoll(secret.current)
        .then((r) => {
          if (cancelled) return;
          if (r.data.status === 'approved' && r.data.token && r.data.user) {
            setAuth(r.data.token, r.data.user);
            navigate('/', { replace: true });
            return;
          }
          timer = window.setTimeout(poll, POLL_MS);
        })
        .catch((e: { response?: { status?: number } }) => {
          if (cancelled) return;
          // 410: the code ran out (or was used). Start over with a new one.
          if (e.response?.status === 410) { restart(); return; }
          timer = window.setTimeout(poll, POLL_MS * 3);
        });
    };
    authApi.displayStart()
      .then((r) => {
        if (cancelled) return;
        secret.current = r.data.secret;
        setError('');
        setCode(r.data.code);
        timer = window.setTimeout(poll, POLL_MS);
      })
      .catch((e: { response?: { data?: { error?: string } } }) => {
        if (cancelled) return;
        setError(e.response?.data?.error ?? 'Could not get a pairing code from the server.');
        // A screen left on its own keeps trying.
        timer = window.setTimeout(restart, 30_000);
      });
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [token, generation, navigate, setAuth]);

  if (token) return <Navigate to="/" replace />;

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center p-6 relative overflow-hidden"
      style={{ backgroundColor: isDark ? '#040c07' : '#e8f2f7' }}
    >
      <CircuitBackground theme={theme} />
      <div className={`relative z-10 w-full max-w-xl rounded-xl shadow-2xl p-8 text-center backdrop-blur-sm ${
        isDark ? 'bg-slate-900/80 border border-slate-700/60' : 'bg-white/80 border border-slate-300/60'
      }`}>
        <Tv className={`w-10 h-10 mx-auto mb-3 ${isDark ? 'text-blue-400' : 'text-blue-600'}`} />
        <h1 className={`text-xl font-semibold ${isDark ? 'text-white' : 'text-slate-800'}`}>Sign in this screen</h1>
        <p className={`text-sm mt-2 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
          On your own computer, open <b>Settings → Users &amp; Roles</b>, choose <b>Pair a display</b> and enter this code.
        </p>
        <div
          className={`my-8 font-mono font-bold tracking-[0.2em] text-5xl sm:text-6xl ${isDark ? 'text-white' : 'text-slate-900'}`}
          aria-live="polite"
        >
          {code ?? (error ? '—' : <RefreshCw className="w-10 h-10 mx-auto animate-spin text-gray-400" />)}
        </div>
        {error ? (
          <p className="text-sm text-red-500">{error}</p>
        ) : (
          <p className={`text-xs ${isDark ? 'text-slate-500' : 'text-slate-500'}`}>
            The screen signs in read-only, by itself, once the code is approved. A new code appears every 10 minutes.
          </p>
        )}
        <Link to="/login" className={`inline-block mt-6 text-xs hover:underline ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
          Sign in with a password instead
        </Link>
      </div>
    </div>
  );
}
