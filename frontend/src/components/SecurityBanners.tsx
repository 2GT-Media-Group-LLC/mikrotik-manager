import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { authApi } from '../services/api';
import { useAuthStore } from '../store/authStore';
import HelpDetails from './common/HelpDetails';

interface SecurityStatus {
  warnings: string[];
}

export default function SecurityBanners() {
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const username = useAuthStore((state) => state.user?.username);

  useEffect(() => {
    authApi.securityStatus()
      .then((r) => setStatus(r.data))
      .catch(() => {});
  }, []);

  const noWarnings = !status || status.warnings.length === 0;
  if (noWarnings) return null;

  const hasSecretsNotPersisted = !!status && status.warnings.includes('secrets_not_persisted');
  const hasAdminWarning = !!status && status.warnings.includes('admin_password_default');
  const hasKeyMissing = !!status && status.warnings.includes('encryption_key_missing');

  const noticeClass = 'card flex min-w-0 items-start gap-3 p-3 text-sm sm:px-4';

  return (
    <section aria-label="Security warnings" className="mb-4 space-y-2">
      {hasKeyMissing && (
        <div className={noticeClass}>
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" />
          <div className="min-w-0">
            <h2 className="font-semibold text-ink">Encryption key missing</h2>
            <p className="text-ink-2">Device connections and credential changes are blocked.</p>
            <HelpDetails label="Recover encryption key">
              <p>Restore <code>secrets.json</code> to the <code>app_data</code> volume or set the original key in{' '}
                <code className="wrap-anywhere">ENCRYPTION_KEY</code> or{' '}
                <code className="wrap-anywhere">ENCRYPTION_KEY_PREVIOUS</code>. Restart before re-entering credentials.</p>
            </HelpDetails>
          </div>
        </div>
      )}
      {hasSecretsNotPersisted && (
        <div className={noticeClass}>
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <div className="min-w-0">
            <h2 className="font-semibold text-ink">Generated secrets could not be saved</h2>
            <p className="text-ink-2">A restart signs users out and may make device credentials unreadable.</p>
            <HelpDetails label="Save secrets before restarting">
              <p>Mount a writable volume at <code>SECRETS_DIR</code> (default <code>/app/data</code>) or set{' '}
                <code>JWT_SECRET</code> and <code>ENCRYPTION_KEY</code> in <code>.env</code>.</p>
            </HelpDetails>
          </div>
        </div>
      )}
      {hasAdminWarning && (
        <div className={noticeClass}>
          <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-ink">The admin account uses the default password</h2>
            <Link to={username === 'admin' ? '/settings?tab=security' : '/settings?tab=users'} className="btn-secondary text-xs">
              Change password
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
