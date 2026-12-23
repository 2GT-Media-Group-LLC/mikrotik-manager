import { useState } from 'react';
import { Globe, Loader2 } from 'lucide-react';
import { apiErrorMessage } from '../../utils/apiError';
import { afterEnrollSave, ENROLL_MINUTES_KEY, enrollMinutesError, savedEnrollMinutes } from '../../utils/remoteSiteEnroll';

interface Props {
  settings: Record<string, unknown>;
  /** Saves the setting: settles once the server answered, rejecting with its error. */
  onSave: (data: Record<string, unknown>) => Promise<unknown>;
  saving: boolean;
}

/**
 * How long a remote site may wait for its first handshake (#567). A site
 * whose script isn't run in time has its peer removed from the hub, so an
 * old script can't connect any more. A value the server would refuse is
 * refused here, with the reason, before it is sent. What was typed stays until
 * the server took it; one it refused stays, with its reason.
 */
export default function RemoteSiteExpiryCard({ settings, onSave, saving }: Props) {
  // Only an edit is held in state; otherwise the saved value shows.
  const [draft, setDraft] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const saved = savedEnrollMinutes(settings.remote_site_enroll_minutes);
  const text = draft ?? String(saved);
  const error = draft === null ? null : enrollMinutesError(text);
  const dirty = draft !== null && !error && Number(text) !== saved;

  const save = async () => {
    const sent = text;
    setSaveError(null);
    let outcome: Parameters<typeof afterEnrollSave>[2];
    try {
      await onSave({ [ENROLL_MINUTES_KEY]: Number(sent.trim()) });
      outcome = { ok: true };
    } catch (e) {
      outcome = { ok: false, error: e };
    }
    setDraft((d) => afterEnrollSave(d, sent, outcome).draft);
    setSaveError(afterEnrollSave(sent, sent, outcome).error);
  };

  const share = async (on: boolean) => {
    setShareError(null);
    try {
      await onSave({ remote_site_shared: on });
    } catch (e) {
      setShareError(apiErrorMessage(e, 'Couldn’t save'));
    }
  };

  return (
    <div className="settings-section">
      <div className="flex items-center gap-2 mb-1">
        <Globe className="w-4 h-4 text-blue-500" />
        <h3 className="font-semibold text-ink">Remote Sites</h3>
      </div>
      <p className="text-xs text-ink-3 mb-4">
        A remote site whose script isn&apos;t run in time expires: its peer is removed from the hub, through Change
        Guard, so an old script can&apos;t connect any more. A site that has connected once never expires.
      </p>

      <label className="text-sm block">
        <span className="text-ink-2">Expire a site that hasn&apos;t connected after</span>
        <div className="flex items-center gap-2 mt-1">
          <input
            type="number" min={0} max={1440} step={1} value={text}
            onChange={(e) => { setDraft(e.target.value); setSaveError(null); }}
            aria-invalid={!!error}
            className="input w-24"
          />
          <span className="text-xs text-gray-400">minutes</span>
        </div>
        {error
          ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1" role="alert">{error}</p>
          : <p className="text-[11px] text-ink-3 mt-1">5 to 1440 minutes, or 0 to never expire a site. Default 30.</p>}
        {saveError && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1" role="alert">{saveError}</p>}
      </label>

      <div className="flex justify-end mt-4">
        <button
          onClick={() => { void save(); }}
          disabled={!dirty || saving}
          className="btn-primary text-[12px] flex items-center gap-2 disabled:opacity-50"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          Save
        </button>
      </div>

      <label className="flex items-start gap-2 mt-4 text-sm cursor-pointer">
        <input type="checkbox" className="mt-0.5 w-4 h-4 rounded" checked={settings.remote_site_shared === true} disabled={saving}
          onChange={(e) => { void share(e.target.checked); }} />
        <span>
          <span className="text-ink-2">Show remote sites to other accounts</span>
          <span className="block text-[11px] text-ink-3 mt-0.5">
            Off, only fleet admins see the remote sites, their hub and tunnel addresses. On, everyone who can see a
            site&apos;s hub sees it, and its operators and admins can connect, change and remove sites.
          </span>
          {shareError && <span className="block text-[11px] text-red-600 dark:text-red-400 mt-1" role="alert">{shareError}</span>}
        </span>
      </label>
    </div>
  );
}
