import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Pencil, Trash2, Loader2, KeyRound, CheckCircle2, AlertTriangle,
  Copy, Check, Users, Terminal, X,
} from 'lucide-react';
import {
  adIdentitiesApi, sitesApi,
  type AdIdentitySource, type AdIdentitySourceInput,
} from '../../services/api';
import { apiErrorMessage } from '../../utils/apiError';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';

type Form = {
  id: number | null;
  name: string;
  site_id: string;
  domain: string;
  session_ttl_minutes: string;
  enabled: boolean;
};

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="btn-secondary text-xs px-2 py-1 inline-flex items-center gap-1"
    >
      {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
      {copied ? 'Copied' : label}
    </button>
  );
}

function SourceForm({
  initial,
  onDone,
  onCreatedToken,
}: {
  initial: Form;
  onDone: () => void;
  onCreatedToken: (name: string, token: string) => void;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(initial);
  const { data: sites = [] } = useQuery({
    queryKey: ['sites'],
    queryFn: () => sitesApi.list().then((r) => r.data),
  });
  const set = (patch: Partial<Form>) => setF({ ...f, ...patch });

  const ttlNum = Number(f.session_ttl_minutes);
  const errors = {
    name: !f.name.trim() ? 'Give it a name' : null,
    site_id: !f.site_id ? 'Choose a site' : null,
    domain: f.domain.trim() && !/^[a-zA-Z0-9._-]+$/.test(f.domain.trim())
      ? 'Use letters, digits, dots, underscores, or hyphens'
      : null,
    session_ttl_minutes: !Number.isFinite(ttlNum) || ttlNum < 5 || ttlNum > 10080
      ? 'Enter between 5 and 10080 minutes'
      : null,
  };
  const invalid = Object.values(errors).some(Boolean);

  const body = (): AdIdentitySourceInput => ({
    name: f.name.trim(),
    site_id: Number(f.site_id),
    domain: f.domain.trim(),
    session_ttl_minutes: Math.round(ttlNum),
    enabled: f.enabled,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (f.id) {
        await adIdentitiesApi.updateSource(f.id, body());
        return null;
      }
      const res = await adIdentitiesApi.createSource(body());
      return res.data;
    },
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['ad-identity-sources'] });
      if (created?.token) {
        onCreatedToken(f.name.trim(), created.token);
      }
      onDone();
    },
  });

  const field = (label: string, err: string | null, input: React.ReactNode, help?: string) => (
    <label className="block">
      <span className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">{label}</span>
      {input}
      {err ? (
        <span className="block text-[11.5px] text-red-600 dark:text-red-400 mt-0.5">{err}</span>
      ) : (
        help && <span className="block text-[11px] text-gray-400 dark:text-slate-500 mt-0.5">{help}</span>
      )}
    </label>
  );

  return (
    <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-4 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {field(
          'Name',
          errors.name,
          <input
            className="input w-full"
            value={f.name}
            maxLength={100}
            onChange={(e) => set({ name: e.target.value })}
            placeholder="HQ Domain Controller"
          />,
        )}
        {field(
          'Site',
          errors.site_id,
          <select
            className="input w-full"
            value={f.site_id}
            onChange={(e) => set({ site_id: e.target.value })}
          >
            <option value="">Choose…</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>,
          'Logon events are matched to this site’s clients by IP address',
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {field(
          'AD Domain (optional)',
          errors.domain,
          <input
            className="input w-full font-mono text-sm"
            value={f.domain}
            maxLength={255}
            onChange={(e) => set({ domain: e.target.value })}
            placeholder="CORP or corp.example.local"
          />,
          'Default domain attached when an event omits one',
        )}
        {field(
          'Session timeout (minutes)',
          errors.session_ttl_minutes,
          <input
            className="input w-full font-mono text-sm"
            type="number"
            min={5}
            max={10080}
            value={f.session_ttl_minutes}
            onChange={(e) => set({ session_ttl_minutes: e.target.value })}
          />,
          'How long a logon stays active without a logoff or renewal (default 480 = 8h)',
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300">
        <input
          type="checkbox"
          checked={f.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
        />
        Accept pushed logon events from this collector
      </label>

      {save.isError && (
        <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(save.error)}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary flex items-center gap-1.5"
          disabled={invalid || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
          {f.id ? 'Save' : 'Create & generate token'}
        </button>
        <button
          type="button"
          className="text-sm text-gray-500 hover:underline"
          onClick={onDone}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function AdIdentityCard() {
  const qc = useQueryClient();
  const { formatDateTime } = useDateTimeFormat();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [revealedToken, setRevealedToken] = useState<{ name: string; token: string } | null>(null);
  const [showSessions, setShowSessions] = useState(false);
  const [showSetup, setShowSetup] = useState(false);

  const { data: sources = [], isLoading } = useQuery({
    queryKey: ['ad-identity-sources'],
    queryFn: () => adIdentitiesApi.listSources().then((r) => r.data),
    refetchInterval: 30_000,
  });

  const { data: sessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ['ad-identity-sessions'],
    queryFn: () => adIdentitiesApi.listSessions().then((r) => r.data),
    enabled: showSessions,
    refetchInterval: 30_000,
  });

  const remove = useMutation({
    mutationFn: (id: number) => adIdentitiesApi.removeSource(id),
    onSuccess: () => {
      setConfirmDelete(null);
      qc.invalidateQueries({ queryKey: ['ad-identity-sources'] });
      qc.invalidateQueries({ queryKey: ['ad-identity-sessions'] });
    },
  });

  const rotate = useMutation({
    mutationFn: async (src: AdIdentitySource) => {
      const r = await adIdentitiesApi.rotateToken(src.id);
      return { name: src.name, token: r.data.token };
    },
    onSuccess: (res) => {
      setRevealedToken(res);
      qc.invalidateQueries({ queryKey: ['ad-identity-sources'] });
    },
  });

  const clearSession = useMutation({
    mutationFn: ({ siteId, ip }: { siteId: number; ip: string }) =>
      adIdentitiesApi.removeSession(siteId, ip),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ad-identity-sessions'] });
      qc.invalidateQueries({ queryKey: ['ad-identity-sources'] });
    },
  });

  const blank: Form = {
    id: null,
    name: '',
    site_id: '',
    domain: '',
    session_ttl_minutes: '480',
    enabled: true,
  };

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://manager.example.com';
  const tokenPlaceholder = revealedToken?.token || 'mtm_ad_YOUR_COLLECTOR_TOKEN';

  const dcCommand = `.\\ad-identity-collector.ps1 \`
  -ManagerUrl "${serverOrigin}" \`
  -Token "${tokenPlaceholder}"`;

  const gpoSnippet = `$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1 -ExpandProperty IPAddress)
$body = @{ ip = $ip; username = $env:USERNAME; domain = $env:USERDOMAIN; hostname = $env:COMPUTERNAME; action = 'logon' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "${serverOrigin}/api/ad-identities/ingest" -Headers @{ Authorization = "Bearer ${tokenPlaceholder}" } -ContentType "application/json" -Body $body`;

  return (
    <div className="card p-5 space-y-4">
      <div>
        <h3 className="font-semibold text-gray-900 dark:text-white">Active Directory Client Identity</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
          Enrich the Clients table, client details, and global search with the Active Directory workstation name and
          currently signed-in user account. A lightweight collector script on your Domain Controller (reading Security
          Event IDs 4624/4768/4634) or a GPO logon script pushes IP-to-user mappings over HTTPS using a per-source
          bearer token — MikroTik Manager never stores Domain Admin credentials.
        </p>
      </div>

      {revealedToken && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3.5 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="text-xs font-medium text-amber-800 dark:text-amber-200">
              Collector token for <span className="font-semibold">{revealedToken.name}</span> — copy it now; it will not be shown again.
            </div>
            <button
              type="button"
              onClick={() => setRevealedToken(null)}
              className="text-amber-600 dark:text-amber-300 hover:opacity-80"
              aria-label="Dismiss token"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-0 font-mono text-xs bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 rounded px-2.5 py-1.5 text-gray-800 dark:text-slate-100 break-all">
              {revealedToken.token}
            </code>
            <CopyButton text={revealedToken.token} label="Copy token" />
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : (
        <div className="space-y-3">
          {sources.map((s) => editing === s.id ? (
            <SourceForm
              key={s.id}
              onDone={() => setEditing(null)}
              onCreatedToken={(name, token) => setRevealedToken({ name, token })}
              initial={{
                id: s.id,
                name: s.name,
                site_id: String(s.site_id),
                domain: s.domain,
                session_ttl_minutes: String(s.session_ttl_minutes),
                enabled: s.enabled,
              }}
            />
          ) : (
            <div
              key={s.id}
              className="flex flex-wrap items-start gap-3 border border-gray-200 dark:border-slate-700 rounded-lg px-4 py-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {s.last_error ? (
                    <AlertTriangle className="w-4 h-4 text-amber-500" />
                  ) : (
                    <CheckCircle2 className={s.enabled ? 'w-4 h-4 text-green-500' : 'w-4 h-4 text-gray-300'} />
                  )}
                  <span className="font-medium text-gray-900 dark:text-white">{s.name}</span>
                  {s.domain && (
                    <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400">{s.domain}</span>
                  )}
                  {s.site_name && (
                    <span className="text-xs text-gray-400">{s.site_name}</span>
                  )}
                  {!s.enabled && <span className="text-xs text-gray-400">disabled</span>}
                </div>
                <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                  <span className="font-medium text-gray-700 dark:text-slate-200">{s.active_sessions}</span> active session{s.active_sessions === 1 ? '' : 's'}
                  {' · '}
                  {Number(s.events_counted).toLocaleString()} events received
                  {' · '}
                  TTL {s.session_ttl_minutes}m
                  {s.last_ingest_at && ` · last push ${formatDateTime(s.last_ingest_at)}`}
                </div>
                <div className="font-mono text-[11px] text-gray-400 dark:text-slate-500 mt-0.5">
                  Token: {s.token_prefix}…
                </div>
                {s.last_error && (
                  <div className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">{s.last_error}</div>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="btn-secondary px-2"
                  title="Rotate collector token"
                  disabled={rotate.isPending}
                  onClick={() => rotate.mutate(s)}
                >
                  <KeyRound className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  className="btn-secondary px-2"
                  title="Edit"
                  onClick={() => setEditing(s.id)}
                >
                  <Pencil className="w-4 h-4" />
                </button>
                {confirmDelete === s.id ? (
                  <>
                    <button
                      type="button"
                      className="btn-danger text-xs px-2 py-1"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(s.id)}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      className="text-xs text-gray-500 px-1"
                      onClick={() => setConfirmDelete(null)}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn-secondary px-2 text-red-600"
                    title="Remove"
                    onClick={() => setConfirmDelete(s.id)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))}

          {editing === 'new' ? (
            <SourceForm
              initial={blank}
              onDone={() => setEditing(null)}
              onCreatedToken={(name, token) => setRevealedToken({ name, token })}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary flex items-center gap-1.5"
                onClick={() => setEditing('new')}
              >
                <Plus className="w-4 h-4" />Add an AD identity source
              </button>
              <button
                type="button"
                className="btn-secondary flex items-center gap-1.5"
                onClick={() => setShowSessions((v) => !v)}
              >
                <Users className="w-4 h-4" />
                {showSessions ? 'Hide active sessions' : 'Active sessions'}
              </button>
              <button
                type="button"
                className="btn-secondary flex items-center gap-1.5"
                onClick={() => setShowSetup((v) => !v)}
              >
                <Terminal className="w-4 h-4" />
                {showSetup ? 'Hide collector setup' : 'Collector setup'}
              </button>
            </div>
          )}

          {rotate.isError && (
            <p className="text-sm text-red-600 dark:text-red-400">{apiErrorMessage(rotate.error)}</p>
          )}
        </div>
      )}

      {showSetup && (
        <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-4 space-y-3 bg-gray-50/50 dark:bg-slate-900/30">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-gray-800 dark:text-slate-200">
                Option 1 — Domain Controller Security Event Log Collector (Recommended)
              </h4>
              <CopyButton text={dcCommand} />
            </div>
            <p className="text-[11px] text-gray-500 dark:text-slate-400">
              Schedule <code className="font-mono">scripts/ad-identity-collector.ps1</code> on each Domain Controller
              every 1–2 minutes (reads Event IDs 4624, 4768, 4634/4647 with watermark tracking):
            </p>
            <pre className="text-[11px] font-mono bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded p-2.5 overflow-x-auto text-gray-800 dark:text-slate-200">
              {dcCommand}
            </pre>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-gray-800 dark:text-slate-200">
                Option 2 — GPO User Logon Script (PowerShell one-liner)
              </h4>
              <CopyButton text={gpoSnippet} />
            </div>
            <pre className="text-[11px] font-mono bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded p-2.5 overflow-x-auto text-gray-800 dark:text-slate-200">
              {gpoSnippet}
            </pre>
          </div>
        </div>
      )}

      {showSessions && (
        <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-hidden">
          <div className="px-3.5 py-2 bg-gray-50 dark:bg-slate-800/60 border-b border-gray-200 dark:border-slate-700 text-xs font-medium text-gray-700 dark:text-slate-300">
            Active IP-to-User Bindings ({sessions.length})
          </div>
          {sessionsLoading ? (
            <p className="p-3 text-xs text-gray-400">Loading sessions…</p>
          ) : sessions.length === 0 ? (
            <p className="p-3 text-xs text-gray-400 dark:text-slate-500">
              No active Active Directory sessions yet. Run the collector on your Domain Controller or send a test event to{' '}
              <code className="font-mono">POST /api/ad-identities/ingest</code>.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200 dark:border-slate-700 text-left text-gray-500 dark:text-slate-400">
                    <th className="px-3 py-2 font-medium">IP</th>
                    <th className="px-3 py-2 font-medium">AD User</th>
                    <th className="px-3 py-2 font-medium">Hostname</th>
                    <th className="px-3 py-2 font-medium">Site</th>
                    <th className="px-3 py-2 font-medium">Last Seen</th>
                    <th className="px-3 py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-700/60">
                  {sessions.map((s) => (
                    <tr key={`${s.site_id}-${s.ip_address}`}>
                      <td className="px-3 py-2 font-mono text-gray-700 dark:text-slate-300">{s.ip_address}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-gray-900 dark:text-white">
                          {s.display_name || (s.domain ? `${s.domain}\\${s.username}` : s.username)}
                        </div>
                        {s.display_name && (
                          <div className="font-mono text-[11px] text-gray-400 dark:text-slate-500">
                            {s.domain ? `${s.domain}\\${s.username}` : s.username}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-gray-600 dark:text-slate-400">{s.hostname || '—'}</td>
                      <td className="px-3 py-2 text-gray-500 dark:text-slate-400">{s.site_name || `#${s.site_id}`}</td>
                      <td className="px-3 py-2 text-gray-500 dark:text-slate-400">{formatDateTime(s.last_seen_at)}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          className="text-red-600 hover:underline disabled:opacity-50"
                          disabled={clearSession.isPending}
                          onClick={() => clearSession.mutate({ siteId: s.site_id, ip: s.ip_address })}
                        >
                          Clear
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
