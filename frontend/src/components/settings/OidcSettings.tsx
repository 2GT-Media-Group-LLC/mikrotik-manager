import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Trash2, Copy, Check, RefreshCw, AlertTriangle, CheckCircle2, Users } from 'lucide-react';
import { oidcApi, type OidcConfigView } from '../../services/api';
import type { UserRole } from '../../types';

const ROLES: UserRole[] = ['viewer', 'operator', 'admin'];
type GroupRow = { group: string; role: UserRole };

/**
 * The variable that sets each field from the server's environment (#508),
 * for a server that reports `env_managed` without `env_variables`.
 */
const FALLBACK_ENV_VARIABLES = new Map<string, string>(Object.entries({
  enabled: 'OIDC_ENABLED',
  issuer_url: 'OIDC_ISSUER_URL',
  client_id: 'OIDC_CLIENT_ID',
  client_secret: 'OIDC_CLIENT_SECRET or OIDC_CLIENT_SECRET_FILE',
  scopes: 'OIDC_SCOPES',
  username_claim: 'OIDC_USERNAME_CLAIM',
  email_claim: 'OIDC_EMAIL_CLAIM',
  groups_claim: 'OIDC_GROUPS_CLAIM',
  group_role_map: 'OIDC_GROUP_ROLE_MAP',
  default_role: 'OIDC_DEFAULT_ROLE',
  auto_provision: 'OIDC_AUTO_PROVISION',
  link_by_verified_email: 'OIDC_LINK_BY_VERIFIED_EMAIL',
  allowed_email_domains: 'OIDC_ALLOWED_EMAIL_DOMAINS',
  button_label: 'OIDC_BUTTON_LABEL',
  public_base_url: 'OIDC_PUBLIC_BASE_URL',
}));

type EnvFields = { locked: (field: string) => boolean; variable: (field: string) => string };

/** Says which variable sets a field the page can't change. */
function EnvNote({ field, env }: { field: string; env: EnvFields }) {
  if (!env.locked(field)) return null;
  return <p className="mt-1 text-xs text-ink-3">{`Set by the server's environment (${env.variable(field)}).`}</p>;
}

/** Fleet operators see the setup read-only; only an admin changes it. */
export default function OidcSettings({ isAdmin, canRead }: { isAdmin: boolean; canRead: boolean }) {
  const { data } = useQuery({
    queryKey: ['oidc-config'],
    queryFn: () => oidcApi.getConfig().then((r) => r.data),
    enabled: canRead,
  });

  if (!canRead) {
    return <div className="settings-section text-sm text-ink-3">Single sign-on can only be configured by administrators.</div>;
  }
  if (!data) return <div className="settings-section text-sm text-ink-3">Loading…</div>;

  // Remount when the loaded config identity changes so form state re-initializes.
  return (
    <div className="settings-group">
      <fieldset disabled={!isAdmin} className="settings-group min-w-0">
        <OidcForm key={data.redirect_uri} initial={data} />
      </fieldset>
      {isAdmin && data.issuer_url && <LinkedAccounts />}
    </div>
  );
}

function OidcForm({ initial }: { initial: OidcConfigView }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<OidcConfigView>(initial);
  const [secret, setSecret] = useState('');
  const [groupRows, setGroupRows] = useState<GroupRow[]>(
    Object.entries(initial.group_role_map || {}).map(([group, role]) => ({ group, role }))
  );
  const [domains, setDomains] = useState((initial.allowed_email_domains || []).join(', '));
  const [copied, setCopied] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saved, setSaved] = useState(false);
  // Fields the server's environment sets can't be changed here (#508).
  const envManaged = initial.env_managed ?? [];
  const envVariables = initial.env_variables;
  const serverVariables = new Map(Object.entries(envVariables ?? {}));
  const locked = (field: string) => envManaged.includes(field);
  // The server names the variable in use; the page's own table is for a server that doesn't.
  const env: EnvFields = {
    locked,
    variable: (field) => serverVariables.get(field) ?? FALLBACK_ENV_VARIABLES.get(field) ?? field,
  };
  const secretFromEnv = locked('client_secret');

  // The saved secret belongs to the provider it was entered for.
  const bare = (v: string) => v.trim().replace(/\/+$/, '');
  const retype = initial.has_secret && !secret && !!bare(form.issuer_url) && bare(form.issuer_url) !== bare(initial.issuer_url);

  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () => {
      const group_role_map: Record<string, UserRole> = {};
      for (const r of groupRows) if (r.group.trim()) group_role_map[r.group.trim()] = r.role;
      const allowed_email_domains = domains.split(',').map((d) => d.trim()).filter(Boolean);
      const payload: Partial<OidcConfigView> & { client_secret?: string } = {
        ...form!,
        group_role_map,
        allowed_email_domains,
      };
      delete (payload as Record<string, unknown>).redirect_uri;
      delete (payload as Record<string, unknown>).has_secret;
      delete (payload as Record<string, unknown>).env_managed;
      delete (payload as Record<string, unknown>).env_variables;
      // A secret from the environment is never replaced from here.
      if (secret && !secretFromEnv) payload.client_secret = secret;
      return oidcApi.updateConfig(payload);
    },
    onSuccess: (r) => {
      setSecret('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      qc.setQueryData(['oidc-config'], {
        ...r.data, env_managed: r.data.env_managed ?? envManaged, env_variables: r.data.env_variables ?? envVariables,
      });
    },
  });

  const test = useMutation({
    mutationFn: () => oidcApi.test(form.issuer_url),
    onSuccess: (r) => setTestResult({ ok: r.data.ok, msg: r.data.ok ? `Discovered ${r.data.issuer}` : (r.data.error || 'Failed') }),
    onError: (e: unknown) => setTestResult({ ok: false, msg: (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Discovery failed' }),
  });

  const set = <K extends keyof OidcConfigView>(k: K, v: OidcConfigView[K]) => setForm({ ...form, [k]: v });

  const copyRedirect = () => {
    navigator.clipboard.writeText(form.redirect_uri).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };

  return (
    <div className="settings-section-flush">
      <div className="settings-section border-b border-line flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2">
          <KeyRound aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-blue-500" />
          <div>
            <h3 className="text-sm font-semibold text-ink">Single Sign-On (OIDC)</h3>
            <p className="mt-1 text-xs text-ink-3">Authenticate against your identity provider.</p>
          </div>
        </div>
        <div className="ml-6 sm:ml-0 sm:text-right">
          <label className="flex items-center gap-2 text-sm text-ink-2 sm:justify-end">
            <input type="checkbox" checked={form.enabled} disabled={locked('enabled')} onChange={(e) => set('enabled', e.target.checked)} />
            Enabled
          </label>
          <EnvNote field="enabled" env={env} />
        </div>
      </div>

      <div className="settings-section space-y-5">
        {/* Redirect URI to register with the IdP */}
        <div>
          <label className="label">Redirect URI (register this with your provider)</label>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-2 py-1.5 rounded bg-gray-50 dark:bg-slate-800 font-mono text-xs break-all text-ink-2">{form.redirect_uri}</code>
            <button className="btn-secondary flex items-center gap-1.5" onClick={copyRedirect}>
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}{copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        {/* Provider connection */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label">Issuer URL</label>
            <input className="input w-full" value={form.issuer_url} placeholder="https://login.example.com/realms/main" disabled={locked('issuer_url')} onChange={(e) => set('issuer_url', e.target.value)} />
            <EnvNote field="issuer_url" env={env} />
          </div>
          <div>
            <label className="label">Client ID</label>
            <input className="input w-full" value={form.client_id} placeholder="mikrotik-manager" disabled={locked('client_id')} onChange={(e) => set('client_id', e.target.value)} />
            <EnvNote field="client_id" env={env} />
          </div>
          <div>
            <label className="label">Client Secret {(form.has_secret || secretFromEnv) && <span className="text-green-600 dark:text-green-400">(configured)</span>}</label>
            <input className="input w-full" type="password" value={secret} disabled={secretFromEnv} placeholder={secretFromEnv ? '••••••••' : retype ? 'Enter it again' : form.has_secret ? '•••••••• (leave blank to keep)' : 'none — public client'} onChange={(e) => setSecret(e.target.value)} />
            <EnvNote field="client_secret" env={env} />
            {retype && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
              {secretFromEnv ? 'The client secret comes from the server\u2019s environment, so set the issuer there too (OIDC_ISSUER_URL).' : 'The issuer changed, so enter the client secret again.'}
            </p>}
          </div>
          <div>
            <label className="label">Scopes</label>
            <input className="input w-full" value={form.scopes} placeholder="openid profile email" disabled={locked('scopes')} onChange={(e) => set('scopes', e.target.value)} />
            <EnvNote field="scopes" env={env} />
          </div>
          <div>
            <label className="label">Button label</label>
            <input className="input w-full" value={form.button_label} placeholder="Sign in with SSO" disabled={locked('button_label')} onChange={(e) => set('button_label', e.target.value)} />
            <EnvNote field="button_label" env={env} />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button className="btn-secondary flex items-center gap-1.5" disabled={!form.issuer_url || test.isPending} onClick={() => test.mutate()}>
            <RefreshCw className={test.isPending ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />Test discovery
          </button>
          {testResult && (
            <span className={`flex items-center gap-1.5 text-xs ${testResult.ok ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
              {testResult.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}{testResult.msg}
            </span>
          )}
        </div>

        {/* Claim mapping */}
        <div className="grid gap-3 sm:grid-cols-3 pt-2 border-t border-gray-100 dark:border-slate-700/50">
          <div>
            <label className="label">Username claim</label>
            <input className="input w-full" value={form.username_claim} placeholder="preferred_username" disabled={locked('username_claim')} onChange={(e) => set('username_claim', e.target.value)} />
            <EnvNote field="username_claim" env={env} />
          </div>
          <div>
            <label className="label">Email claim</label>
            <input className="input w-full" value={form.email_claim} placeholder="email" disabled={locked('email_claim')} onChange={(e) => set('email_claim', e.target.value)} />
            <EnvNote field="email_claim" env={env} />
          </div>
          <div>
            <label className="label">Groups claim</label>
            <input className="input w-full" value={form.groups_claim} placeholder="groups" disabled={locked('groups_claim')} onChange={(e) => set('groups_claim', e.target.value)} />
            <EnvNote field="groups_claim" env={env} />
          </div>
        </div>

        {/* Group → role mapping */}
        <div>
          <label className="label">Group → role mapping</label>
          <div className="space-y-2">
            {groupRows.map((row, i) => (
              <div key={i} className="flex items-center gap-2">
                <input className="input flex-1" placeholder="IdP group name" value={row.group} disabled={locked('group_role_map')} onChange={(e) => setGroupRows(groupRows.map((r, j) => j === i ? { ...r, group: e.target.value } : r))} />
                <span className="text-gray-400">→</span>
                <select className="input w-36" value={row.role} disabled={locked('group_role_map')} onChange={(e) => setGroupRows(groupRows.map((r, j) => j === i ? { ...r, role: e.target.value as UserRole } : r))}>
                  {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button className="p-1.5 text-gray-400 hover:text-red-600" disabled={locked('group_role_map')} onClick={() => setGroupRows(groupRows.filter((_, j) => j !== i))}><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
            <button className="btn-secondary flex items-center gap-1.5" disabled={locked('group_role_map')} onClick={() => setGroupRows([...groupRows, { group: '', role: 'viewer' }])}>
              <Plus className="w-4 h-4" />Add mapping
            </button>
            <EnvNote field="group_role_map" env={env} />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <label className="label mb-0">Default role (no group match)</label>
            <select className="input w-36" value={form.default_role} disabled={locked('default_role')} onChange={(e) => set('default_role', e.target.value as UserRole)}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <EnvNote field="default_role" env={env} />
        </div>

        {/* Provisioning */}
        <div className="grid gap-4 pt-2 border-t border-gray-100 dark:border-slate-700/50">
          <div>
            <label className="label">Allowed email domains (comma-separated, blank = any)</label>
            <input className="input w-full" value={domains} placeholder="example.com, corp.example.com" disabled={locked('allowed_email_domains')} onChange={(e) => setDomains(e.target.value)} />
            <EnvNote field="allowed_email_domains" env={env} />
          </div>
          <div>
            <label className="label">Public base URL (optional — overrides the redirect URI host)</label>
            <input className="input w-full" value={form.public_base_url} placeholder="https://manager.example.com" disabled={locked('public_base_url')} onChange={(e) => set('public_base_url', e.target.value)} />
            <EnvNote field="public_base_url" env={env} />
          </div>
          <div className="grid gap-3">
            <div>
              <label className="flex items-center gap-2 text-sm text-ink-2">
                <input type="checkbox" checked={form.auto_provision} disabled={locked('auto_provision')} onChange={(e) => set('auto_provision', e.target.checked)} />
                Auto-provision new users on first sign-in
              </label>
              <EnvNote field="auto_provision" env={env} />
            </div>
            <div>
              <label className="flex items-center gap-2 text-sm text-ink-2">
                <input type="checkbox" checked={form.link_by_verified_email} disabled={locked('link_by_verified_email')} onChange={(e) => set('link_by_verified_email', e.target.checked)} />
                Link to existing accounts by verified email
              </label>
              <EnvNote field="link_by_verified_email" env={env} />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 pt-2 border-t border-gray-100 dark:border-slate-700/50">
          <button className="btn-primary flex items-center gap-1.5" disabled={save.isPending || retype} onClick={() => save.mutate()}>
            {save.isPending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}Save
          </button>
          {saved && <span className="text-xs text-green-600 dark:text-green-400">Saved</span>}
          {save.isError && <span className="text-xs text-red-600 dark:text-red-400">{(save.error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Save failed'}</span>}
        </div>
      </div>
    </div>
  );
}

/**
 * Accounts linked to an issuer the provider no longer states (#559): after
 * the identity provider moves to a new address, its accounts no longer match
 * and an admin moves them across, keeping each account's role and sites.
 */
function LinkedAccounts() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['oidc-linked-issuers'],
    queryFn: () => oidcApi.linkedIssuers().then((r) => r.data),
  });
  const [confirming, setConfirming] = useState<string | null>(null);
  const move = useMutation({
    meta: { inlineError: true },
    mutationFn: (from: string) => oidcApi.moveAccounts(from).then((r) => r.data),
    onSuccess: () => { setConfirming(null); qc.invalidateQueries({ queryKey: ['oidc-linked-issuers'] }); },
  });
  const old = (data?.issuers ?? []).filter((i) => !i.current);
  if (isLoading || !data || (!old.length && !move.data)) return null;
  const err = (move.error as { response?: { data?: { error?: string } } } | null)?.response?.data?.error;

  return (
    <div className="settings-section-flush">
      <div className="settings-section border-b border-line flex items-center gap-2">
        <Users className="w-4 h-4 text-amber-500" />
        <h3 className="text-sm font-semibold text-ink">Accounts on an Old Issuer</h3>
      </div>
      <div className="settings-section space-y-4 text-sm">
        <p className="text-gray-600 dark:text-slate-400">
          SSO accounts are linked to the issuer their provider names in each sign-in. The provider now names
          {' '}<code className="font-mono text-xs break-all">{data.current ?? 'an issuer MikroMan could not read'}</code>,
          so the accounts below can&apos;t sign in. If it&apos;s the same provider at a new address, move them: each account keeps its role and sites.
          Only do this when the provider kept its users&apos; IDs (subjects); a different provider&apos;s IDs could belong to other people.
        </p>
        {data.error && <p className="text-xs text-red-600 dark:text-red-400">{data.error}</p>}
        {old.map((i) => (
          <div key={i.issuer} className="rounded border border-gray-200 dark:border-slate-700 p-3 space-y-2">
            <div className="font-mono text-xs break-all text-ink-2">{i.issuer}</div>
            <div className="text-xs text-ink-3">{i.accounts.map((a) => a.username).join(', ')}</div>
            {confirming === i.issuer ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-ink-2">Move {i.accounts.length} account{i.accounts.length === 1 ? '' : 's'} to the current issuer?</span>
                <button className="btn-primary" disabled={move.isPending} onClick={() => move.mutate(i.issuer)}>Move</button>
                <button className="btn-secondary" disabled={move.isPending} onClick={() => setConfirming(null)}>Cancel</button>
              </div>
            ) : (
              <button className="btn-secondary" disabled={!data.current} onClick={() => { move.reset(); setConfirming(i.issuer); }}>Move to the current issuer</button>
            )}
          </div>
        ))}
        {err && <p className="text-xs text-red-600 dark:text-red-400">{err}</p>}
        {move.data && (
          <div className="text-xs space-y-1">
            {move.data.moved.length > 0 && <p className="text-green-600 dark:text-green-400">Moved {move.data.moved.join(', ')}.</p>}
            {move.data.conflicts.map((c) => (
              <p key={c.username} className="text-amber-600 dark:text-amber-400">
                {c.username} wasn&apos;t moved: the same person signed in as {c.existing} on the new issuer. Delete the account you don&apos;t want to keep in Users, then move again.
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
