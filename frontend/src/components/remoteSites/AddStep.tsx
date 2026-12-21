import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle, KeyRound, Loader2 } from 'lucide-react';
import { remoteSitesApi, type RemoteSiteAddResponse } from '../../services/api';
import { useSitePresets } from '../../hooks/useSitePresets';
import { ADD_PORTS_NOTE, addBody, addFailure, loginErrors, type LoginForm, type WizardSite } from '../../utils/remoteSiteWizard';
import { Notice, fieldError, hint } from './parts';
import { ADD_MUTATION_KEY } from './queries';

/**
 * Step 5: add the site router as a device, at its tunnel address through the
 * hub's jump host. The login is Add Device's: a credential preset, or a
 * username and password; the router is checked before it is saved.
 */
export default function AddStep({ site, hubName, onAdded, onBack }: {
  site: WizardSite;
  hubName?: string;
  onAdded: (res: RemoteSiteAddResponse) => void;
  onBack: () => void;
}) {
  const { presets } = useSitePresets(site.site_id);
  const [form, setForm] = useState<LoginForm>({ name: site.name, presetId: null, username: 'admin', password: '', apiPort: '' });
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof addFailure> | null>(null);
  const set = <K extends keyof LoginForm>(k: K, v: LoginForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const preset = form.presetId !== null ? presets.find((p) => p.id === form.presetId) ?? null : null;
  const problem = loginErrors(form, preset?.api_port ?? null);

  const add = useMutation({
    // Keyed, so the dialog warns before closing while it runs.
    mutationKey: ADD_MUTATION_KEY,
    mutationFn: () => remoteSitesApi.add(site.id, addBody(form)),
    onSuccess: (res) => { setFailure(null); onAdded(res.data); },
    // 404: the site was removed meanwhile; 409 already_adding: another add runs, try again shortly.
    onError: (e) => setFailure(addFailure(e)),
  });
  const submit = () => {
    setTouched(true);
    if (!problem) add.mutate();
  };

  return (
    <form className="p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <p className="text-xs text-gray-500 dark:text-slate-400">
        MikroMan logs in to the site router at <span className="mono">{site.tunnel_address.split('/')[0]}</span> through
        {' '}{hubName ?? 'the hub'} as its jump host, checks it, and adds it as a device. {ADD_PORTS_NOTE}
      </p>

      <div>
        <label className="label" htmlFor="remote-site-device-name">Device name *</label>
        <input id="remote-site-device-name" className="input" value={form.name} onChange={(e) => set('name', e.target.value)} />
      </div>

      <div>
        <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
          <KeyRound className="w-3.5 h-3.5" /> Credentials
        </h3>
        {presets.length > 0 && (
          <div className="mb-3">
            <label className="label" htmlFor="remote-site-preset">Use a saved preset</label>
            <select id="remote-site-preset" className="input" value={form.presetId ?? ''}
              onChange={(e) => set('presetId', e.target.value ? Number(e.target.value) : null)}>
              <option value="">— Enter credentials manually —</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.api_username}{p.ssh_username ? ` · SSH ${p.ssh_username}` : ''})</option>
              ))}
            </select>
            {preset && <p className={hint}>The server takes the login from <strong>{preset.name}</strong>.</p>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="remote-site-user">RouterOS username {preset ? '' : '*'}</label>
            <input id="remote-site-user" className="input" value={preset ? '' : form.username} disabled={!!preset}
              placeholder={preset ? 'From the preset' : 'admin'} onChange={(e) => set('username', e.target.value)} autoComplete="off" />
          </div>
          <div>
            <label className="label" htmlFor="remote-site-port">API port</label>
            <input id="remote-site-port" className="input" type="number" min={1} max={65535} value={preset ? '' : form.apiPort}
              disabled={!!preset} placeholder="Auto" onChange={(e) => set('apiPort', e.target.value)} />
            {!preset && <p className={hint}>Blank tries API-SSL (8729), then 8728.</p>}
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="remote-site-password">RouterOS password {preset ? '' : '*'}</label>
            <input id="remote-site-password" className="input" type="password" value={preset ? '' : form.password} disabled={!!preset}
              placeholder={preset ? 'From the preset' : 'RouterOS API password'} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" />
          </div>
        </div>
        {touched && problem && <p className={fieldError}>{problem}</p>}
      </div>

      {failure && <Notice tone={failure.retry ? 'warn' : 'bad'}>{failure.message}</Notice>}
      {add.isPending && (
        <Notice tone="info">Logging in through {hubName ?? 'the hub'} and collecting the router&apos;s details…</Notice>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-secondary inline-flex items-center gap-1.5 mr-auto" onClick={onBack} disabled={add.isPending}>
          <ArrowLeft className="w-4 h-4" /> Back
        </button>
        <button type="submit" className="btn-primary inline-flex items-center gap-2" disabled={add.isPending || !!failure?.gone}>
          {add.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
          Add device
        </button>
      </div>
    </form>
  );
}
