import { useState, FormEvent, useRef, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, AlertCircle, LogIn, Moon, Sun, Tv } from 'lucide-react';
import { authApi } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { useThemeStore } from '../store/themeStore';
import CircuitBackground from '../components/CircuitBackground';

const SSO_ERRORS = new Map<string, string>([
  ['expired', 'That sign-in expired or began in another browser. Please try again.'],
  ['disabled', 'Single sign-on is off. Use your username and password.'],
  ['unverified', "Your identity provider hasn't confirmed your email address."],
  ['domain', "Your email domain isn't allowed here."],
  ['no_account', "You don't have an account here. Ask an administrator."],
  ['issuer_moved', "Your account uses your identity provider's old address. An administrator can move it in Settings, SSO / OIDC."],
  ['not_configured', "Single sign-on isn't fully set up. Ask an administrator."],
  ['provider', 'Your identity provider refused the sign-in. Try again or ask an administrator.'],
  ['failed', 'Single sign-on failed. Please try again.'],
]);

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [totpToken, setTotpToken] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const totpInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const [sso, setSso] = useState<{ enabled: boolean; button_label: string }>({ enabled: false, button_label: 'Sign in with SSO' });
  // Shown only while the admin account still has its default password.
  const [showDefaultHint, setShowDefaultHint] = useState(false);
  // False on SSO-only installs (PASSWORD_LOGIN=false): only the SSO button shows (#226).
  const [passwordLogin, setPasswordLogin] = useState(true);

  const setAuth = useAuthStore((s) => s.setAuth);
  const navigate = useNavigate();
  const { theme, toggleTheme } = useThemeStore();

  useEffect(() => {
    authApi.oidcStatus().then((r) => setSso(r.data)).catch(() => {});
    authApi.loginHints().then((r) => {
      setShowDefaultHint(r.data.default_credentials);
      setPasswordLogin(r.data.password_login !== false);
    }).catch(() => {});
    // An SSO failure comes back as a fixed code. Only our own wording is shown:
    // text taken from the URL could be anyone's (outside review U8).
    const params = new URLSearchParams(window.location.search);
    if (params.get('error') === 'sso') {
      setError(SSO_ERRORS.get(params.get('code') ?? '') ?? SSO_ERRORS.get('failed')!);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (totpToken) {
      // Step 2: verify TOTP code
      if (totpCode.replace(/\s/g, '').length !== 6) return;
      setLoading(true);
      setError('');
      try {
        const { data } = await authApi.totpVerify(totpToken, totpCode);
        setAuth(data.token, data.user!);
        navigate(data.user?.must_change_password ? '/change-password' : '/dashboard');
      } catch (err: unknown) {
        const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
        setError(msg || 'Invalid code. Please try again.');
        setTotpCode('');
        setTimeout(() => totpInputRef.current?.focus(), 50);
      } finally {
        setLoading(false);
      }
      return;
    }

    // Step 1: username + password
    if (!username || !password) return;
    setLoading(true);
    setError('');
    try {
      const { data } = await authApi.login(username, password);
      if (data.requires_totp && data.totp_token) {
        setTotpToken(data.totp_token);
        setTimeout(() => totpInputRef.current?.focus(), 50);
      } else {
        setAuth(data.token!, data.user!);
        if (data.user?.must_change_password) {
          // Carried in memory only, so the current password needn't be typed twice.
          navigate('/change-password', { state: { currentPassword: password } });
        } else {
          navigate('/dashboard');
        }
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Sign-in failed. Please try again.');
      passwordInputRef.current?.focus();
    } finally {
      setLoading(false);
    }
  };

  const isDark = theme === 'dark';
  const themeLabel = `Switch to ${isDark ? 'light' : 'dark'} mode`;
  const errorId = error ? 'login-error' : undefined;
  const errorBox = error && (
    <div id="login-error" role="alert" className="flex items-start gap-2 p-3 rounded-lg text-sm" style={{ background: 'var(--bad-bg)', color: 'var(--bad)' }}>
      <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
      <p className="text-ink">{error}</p>
    </div>
  );
  const startSso = () => { window.location.href = '/api/auth/oidc/login'; };
  const labelClass = 'block mb-1.5 text-sm font-medium text-ink-2';
  const fieldClass = 'input min-h-11 text-base sm:text-sm';
  const buttonClass = 'w-full min-h-11 flex items-center justify-center gap-2';
  const boardColor = isDark ? '#040c07' : '#e8f2f7';

  return (
    <main
      className="min-h-screen flex flex-col items-center justify-center p-4 pt-16 sm:pt-4 relative overflow-hidden"
      style={{ backgroundColor: boardColor }}
    >
      <CircuitBackground theme={theme} />
      {/* The board fades out behind the content, so no trace runs through text. */}
      <div
        className="fixed inset-0 pointer-events-none"
        style={{ background: `radial-gradient(ellipse min(520px, 80vw) min(560px, 80vh) at center, ${boardColor} 62%, transparent)` }}
      />

      <button
        type="button"
        onClick={toggleTheme}
        aria-label={themeLabel}
        title={themeLabel}
        className="absolute top-3 right-3 z-10 w-11 h-11 flex items-center justify-center rounded-lg text-ink-2 hover:text-ink transition-colors"
        style={{ backgroundColor: boardColor }}
      >
        {isDark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
      </button>

      <div className="w-full max-w-sm relative z-10">
        <div className="flex flex-col items-center mb-7">
          <div className="flex items-center gap-3.5">
            <img src="/logo.svg" alt="" className="w-12 h-12 shrink-0" />
            <h1 className="text-3xl font-bold leading-none tracking-tight text-ink">MikroMan</h1>
          </div>
          <p className="text-sm mt-3 text-ink-2">Network Management Platform</p>
        </div>

        <div className="rounded-[14px] border border-line bg-surface shadow-xl shadow-black/10 dark:shadow-black/50">
          <div className="px-5 sm:px-7 py-7">
            <h2 className="text-lg font-semibold leading-snug text-ink">
              {totpToken ? 'Enter Your Code' : 'Sign In'}
            </h2>
            {!totpToken && showDefaultHint && passwordLogin && (
              <p className="mt-1 text-sm text-ink-2">
                First time? Use{' '}
                <strong title="You'll choose your own password next." className="mono font-semibold whitespace-nowrap text-ink underline decoration-dotted underline-offset-4 cursor-help">
                  admin / admin
                </strong>
              </p>
            )}

            {!passwordLogin ? (
              <div className="mt-5 space-y-4">
                {errorBox}
                <button type="button" onClick={startSso} className={`btn-primary ${buttonClass}`}>
                  <LogIn className="w-4 h-4" />
                  {sso.button_label || 'Sign in with SSO'}
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-5 space-y-4">
                {totpToken ? (
                  <div>
                    <label className={labelClass} htmlFor="totp-code">6 digits from your authenticator app</label>
                    <input
                      id="totp-code"
                      ref={totpInputRef}
                      type="text"
                      inputMode="numeric"
                      required
                      pattern="[0-9]{6}"
                      title="Enter all 6 digits"
                      className="input mono min-h-14 text-center text-2xl tracking-[0.4em] pl-[calc(0.75rem+0.4em)]"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      autoComplete="one-time-code"
                      aria-describedby={errorId}
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className={labelClass} htmlFor="username">Username</label>
                      <input
                        id="username"
                        type="text"
                        className={fieldClass}
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                        aria-describedby={errorId}
                        autoFocus
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="password">Password</label>
                      <div className="relative">
                        <input
                          id="password"
                          ref={passwordInputRef}
                          type={showPassword ? 'text' : 'password'}
                          className={`${fieldClass} pr-11`}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          autoComplete="current-password"
                          required
                          aria-describedby={errorId}
                        />
                        <button
                          type="button"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute inset-y-0 right-0 w-11 flex items-center justify-center rounded-lg text-ink-3 hover:text-ink transition-colors"
                          onClick={() => setShowPassword((s) => !s)}
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {errorBox}

                <button type="submit" disabled={loading} className={`btn-primary ${buttonClass} !mt-6`}>
                  {loading && <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />}
                  {totpToken ? (loading ? 'Verifying...' : 'Verify') : (loading ? 'Signing in...' : 'Sign in')}
                </button>

                {totpToken && (
                  <button
                    type="button"
                    onClick={() => { setTotpToken(null); setTotpCode(''); setError(''); }}
                    className="w-full py-1 text-sm text-ink-2 hover:text-ink hover:underline"
                  >
                    Back
                  </button>
                )}

                {sso.enabled && !totpToken && (
                  <>
                    <div className="flex items-center gap-3 text-xs text-ink-3">
                      <span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" />
                    </div>
                    <button type="button" onClick={startSso} className={`btn-secondary ${buttonClass}`}>
                      <LogIn className="w-4 h-4" />
                      {sso.button_label || 'Sign in with SSO'}
                    </button>
                  </>
                )}
              </form>
            )}
          </div>
        </div>

        <p className="text-center mt-5">
          <Link
            to="/display"
            title="Shows a code to approve from your own computer."
            className="inline-flex items-center gap-2 py-1 text-[13px] text-ink-2 hover:text-ink hover:underline"
          >
            <Tv className="w-4 h-4" />
            Sign in a TV or wall screen
          </Link>
        </p>
      </div>
    </main>
  );
}
