import { useState } from 'react';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Home, RefreshCw, AlertTriangle, Power, Plus, Pencil, Trash2, Eye, X, Check, ChevronDown, ChevronRight,
} from 'lucide-react';
import clsx from 'clsx';
import { networkServicesApi, devicesApi } from '../services/api';
import { liveRefetch, type LiveRow } from '../utils/liveFreshness';
import { useCanWrite } from '../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../components/ChangeGuardDialog';
import { apiErrorMessage } from '../utils/apiError';
import { Link } from 'react-router-dom';
import DeviceTypePill from '../components/devices/DeviceTypePill';
import TagChips, { type TagLike } from '../components/devices/TagChips';
import ClientConfigPanel from '../components/wireguard/ClientConfigPanel';
import ListInput from '../components/common/ListInput';
import { isIpOrPrefix, splitList } from '../utils/ipPrefix';
import { isValidIPv4, isValidIPv6 } from '../utils/deviceAddress';
import { formatBytes } from '../utils/formatBytes';
import { FilterBar, FilterSegment } from '../components/common/FilterBar';

/** A WireGuard peer's own tx/rx counter — the same field WireGuard's own page shows. */
function peerBytes(raw: string | undefined): string {
  const n = parseInt(raw || '', 10);
  return Number.isFinite(n) && n >= 0 ? formatBytes(n) : '—';
}

/**
 * A quick, display-only hint — not the gate. RouterOS 7.12+ on ARM/ARM64/TILE
 * is what /ip/cloud's own docs require; the server checks the same thing
 * (utils/rosVersion.ts's real parser) before ever touching the device, this
 * is just so an unsupported one reads as unsupported before a click, not after.
 *
 * Two different reasons read very differently to whoever's looking: a wrong
 * architecture is a hardware limit nothing on this device can fix; an old
 * RouterOS version is one firmware update away from working.
 */
function backToHomeIncompatibility(model?: string, architecture?: string, rosVersion?: string): { short: string; detail: string } | null {
  const arch = (architecture || '').trim().toLowerCase();
  if (arch && !['arm', 'arm64', 'tile'].includes(arch)) {
    const board = model ? `This ${model}` : 'This router';
    return {
      short: `${architecture} isn’t ARM, ARM64 or TILE`,
      detail: `${board} has a ${architecture} processor. Back To Home only runs on ARM, ARM64 or TILE boards — no firmware update adds it here; it would need different hardware.`,
    };
  }
  const m = /^(\d+)\.(\d+)/.exec(rosVersion || '');
  if (m) {
    const major = Number(m[1]), minor = Number(m[2]);
    if (major < 7 || (major === 7 && minor < 12)) {
      return {
        short: `RouterOS ${rosVersion} is older than 7.12`,
        detail: `This device is on RouterOS ${rosVersion}. Back To Home needs 7.12 or later — upgrading RouterOS on this device would fix it.`,
      };
    }
  }
  return null;
}

type NS = Record<string, string>;

/**
 * RouterOS's own `vpn-relay-ipv4-status` reads like
 * "reachable directly (region: EUR1 ip: 1.2.3.4 rtt: 92ms)" — accurate, but not
 * something most technicians need to parse. Keep the plain-language lead and
 * drop the parenthesized detail; fall back to the raw text for a phrasing we
 * don't recognize yet, so nothing is ever hidden, just simplified when we can.
 */
function friendlyReachability(raw: string | undefined): { label: string; tone: 'good' | 'warn' | 'bad' } {
  const text = (raw || '').toLowerCase();
  if (text.startsWith('reachable directly')) return { label: 'Reachable directly', tone: 'good' };
  if (text.startsWith('reachable via relay')) return { label: 'Reachable via relay', tone: 'good' };
  if (text.startsWith('connecting')) return { label: 'Connecting…', tone: 'warn' };
  if (!raw) return { label: 'Unknown', tone: 'warn' };
  return { label: raw, tone: 'warn' };
}

function friendlyVpnStatus(raw: string | undefined): { label: string; tone: 'good' | 'warn' | 'bad' } {
  if (raw === 'running') return { label: 'Running', tone: 'good' };
  if (!raw) return { label: 'Unknown', tone: 'warn' };
  return { label: raw, tone: 'bad' };
}

// ─── User form modal ──────────────────────────────────────────────────────────

interface UserFormProps {
  deviceId: number;
  existing?: NS;
  onClose: () => void;
}

function UserForm({ deviceId, existing, onClose }: UserFormProps) {
  const qc = useQueryClient();
  const [name, setName] = useState(existing?.['name'] || '');
  const [allowLan, setAllowLan] = useState(existing ? existing['allow-lan'] === 'true' : false);
  const [allowedAddress, setAllowedAddress] = useState<string[]>(splitList(existing?.['client-allowed-address'] || ''));
  const [expires, setExpires] = useState(existing?.['expires'] || 'never');
  const [clientDns, setClientDns] = useState(existing?.['client-dns'] || '');
  // RouterOS takes exactly one address here — a comma or space-separated list
  // (tried against a real device) is refused outright with "invalid or
  // unexpected argument", unlike client-allowed-address which does take a list.
  const dnsValid = !clientDns || isValidIPv4(clientDns) || isValidIPv6(clientDns);

  const saveRequest = () => {
    const body: NS = { name, 'allow-lan': allowLan ? 'yes' : 'no', 'client-allowed-address': allowedAddress.join(','), 'client-dns': clientDns };
    if (!existing) body['expires'] = expires;
    return existing?.['.id']
      ? networkServicesApi.updateBackToHomeUser(deviceId, existing['.id'], body)
      : networkServicesApi.addBackToHomeUser(deviceId, body);
  };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: saveRequest,
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ns-back-to-home', deviceId] }); onClose(); },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-sm">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{existing ? 'Edit' : 'Add'} Back To Home User</h3>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Name *</label>
            <input className="input w-full" value={name} onChange={e => setName(e.target.value)} placeholder="Técnico móvil" />
            {!existing && <p className="mt-0.5 text-xs text-gray-400">RouterOS will auto-generate this user&apos;s WireGuard key pair.</p>}
          </div>
          <div className="flex items-center gap-2">
            <button role="switch" aria-checked={allowLan} onClick={() => setAllowLan(v => !v)}
              className={clsx('relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors', allowLan ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600')}>
              <span className={clsx('pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform', allowLan ? 'translate-x-4' : 'translate-x-0')} />
            </button>
            <span className="text-sm text-gray-700 dark:text-slate-200">Allow LAN access</span>
          </div>
          <p className="-mt-2 ml-11 text-xs text-gray-400">
            {allowLan ? 'This person can also reach other devices on the router\'s local network, not just the router itself.'
              : 'This person can only reach the router itself — not the rest of the local network behind it.'}
          </p>
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Restrict Tunnel To (optional)</label>
            <ListInput value={allowedAddress} onChange={setAllowedAddress} ariaLabel="Restrict tunnel to"
              validate={(e) => (isIpOrPrefix(e) ? null : `${e} isn't an IP address or prefix`)}
              placeholder="192.168.88.0/24" />
            <p className="mt-0.5 text-xs text-gray-400">Leave blank to route all of the client&apos;s traffic through this tunnel. Press Enter after each.</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Client DNS (optional)</label>
            <input className={clsx('input w-full font-mono text-xs', !dnsValid && 'border-red-400 dark:border-red-500')}
              value={clientDns} onChange={e => setClientDns(e.target.value)} placeholder="192.168.216.1" />
            {!dnsValid && <p className="mt-0.5 text-xs text-red-500">Not a valid IP address.</p>}
            <p className="mt-0.5 text-xs text-gray-400">
              Only one address — RouterOS refuses a list here, unlike the field above. Leave blank to use the client&apos;s own DNS.
            </p>
          </div>
          {!existing && (
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Expires</label>
              <input className="input w-full" value={expires} onChange={e => setExpires(e.target.value)} placeholder="never, a date, or 7d" />
              <p className="mt-0.5 text-xs text-gray-400">Cannot be changed later — delete and re-add the user to change it.</p>
            </div>
          )}
        </div>
        <div className="px-5 pb-4 flex items-center gap-3">
          <button onClick={() => save.mutate()} disabled={!name || !dnsValid || save.isPending}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg disabled:opacity-50 transition-colors">
            <Check className="w-3.5 h-3.5" />{save.isPending ? 'Saving…' : 'Save'}
          </button>
          <ReviewChangesButton request={saveRequest} onApply={() => save.mutate()} applyLabel="Save" disabled={!name || !dnsValid || save.isPending} />
          <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700">Cancel</button>
          {save.isError && <span className="text-xs text-red-500">{apiErrorMessage(save.error)}</span>}
        </div>
      </div>
    </div>
  );
}

// ─── Client config viewer ──────────────────────────────────────────────────────

function UserConfigModal({ deviceId, user, onClose }: { deviceId: number; user: NS; onClose: () => void }) {
  const label = user['name'] || 'user';
  const { data, isLoading, error } = useQuery({
    queryKey: ['ns-back-to-home-config', deviceId, user['.id']],
    queryFn: () => networkServicesApi.getBackToHomeUserConfig(deviceId, user['.id']).then(r => r.data),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Client Config — {label}</h3>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5">
          {isLoading && <p className="text-sm text-gray-400 dark:text-slate-500">Loading…</p>}
          {error && <p className="text-sm text-red-500">{apiErrorMessage(error)}</p>}
          {data?.conf && (
            <ClientConfigPanel conf={data.conf} fileName={`${label.replace(/[^a-z0-9_-]+/gi, '-')}-back-to-home.conf`} />
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

/** One device's Back To Home status and users, expanded in place within its row. */
function DeviceBackToHomeCard({ device, onCollapse }: {
  device: { id: number; name: string; device_type?: string; status?: string; tags?: TagLike[]; model?: string; architecture?: string; ros_version?: string };
  onCollapse: () => void;
}) {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const deviceId = device.id;
  const incompatible = backToHomeIncompatibility(device.model, device.architecture, device.ros_version);
  const [userForm, setUserForm] = useState<NS | 'new' | null>(null);
  const [viewUser, setViewUser] = useState<NS | null>(null);

  const { data: bth, isLoading, refetch, isFetching, error } = useQuery({
    queryKey: ['ns-back-to-home', deviceId],
    queryFn: () => networkServicesApi.getBackToHome(deviceId).then(r => r.data),
  });

  const guard = useGuardedWrite();
  const [writeError, setWriteError] = useState('');
  const failed = (e: unknown) => setWriteError(apiErrorMessage(e, 'Operation failed'));
  const done = (res: unknown) => { qc.invalidateQueries({ queryKey: ['ns-back-to-home', deviceId] }); setWriteError(''); guard.onSuccess(res); };

  const toggle = useMutation({
    mutationFn: ({ enabled, confirm }: { enabled: boolean; confirm?: boolean }) =>
      networkServicesApi.toggleBackToHome(deviceId, enabled, confirm),
    onSuccess: done,
  });
  const setEnabled = (enabled: boolean) => toggle.mutate({ enabled }, {
    onError: guard.onError(() => toggle.mutate({ enabled, confirm: true }, { onError: failed }), failed),
  });

  const deleteUser = useMutation({
    mutationFn: (id: string) => networkServicesApi.deleteBackToHomeUser(deviceId, id),
    onSuccess: done,
    onError: failed,
  });

  // A per-user on/off switch, distinct from the device-level toggle above:
  // this one is reversible and doesn't touch anyone else's key.
  const toggleUser = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      networkServicesApi.updateBackToHomeUser(deviceId, id, { disabled: disabled ? 'yes' : 'no' }),
    onSuccess: done,
    onError: failed,
  });

  const status = bth?.status ?? null;
  const enabled = status?.['back-to-home-vpn'] === 'enabled';
  const users = bth?.users ?? [];
  // Active first, then never-connected, then disabled — so the users you'd
  // actually act on aren't buried under ones already turned off.
  const sortedUsers = [...users].sort((a, b) => {
    const rank = (u: NS) => (u['disabled'] === 'true' ? 2 : u['active'] === 'true' ? 0 : 1);
    return rank(a) - rank(b);
  });
  const disabledCount = users.filter((u) => u['disabled'] === 'true').length;

  // Disabling wipes every user's key (MikroTik docs: "revoked-and-disabled"),
  // not just this device's toggle — worth a confirm, unlike turning it on.
  const askToggle = () => {
    if (enabled && !confirm(`Disable Back To Home on "${device.name}"? This immediately revokes every user below and deletes their keys — they'll all need to be re-added from scratch.`)) return;
    setEnabled(!enabled);
  };

  return (
    <div>
      {userForm && (
        <UserForm deviceId={deviceId} existing={userForm === 'new' ? undefined : userForm as NS} onClose={() => setUserForm(null)} />
      )}
      {viewUser && <UserConfigModal deviceId={deviceId} user={viewUser} onClose={() => setViewUser(null)} />}

      {writeError && <div className="m-3 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-600 dark:text-red-400">{writeError}</div>}
      <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={device.name} pending={toggle.isPending} />

      <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-200 dark:border-slate-700">
        <button onClick={onCollapse} title="Collapse" aria-label="Collapse"
          className="p-0.5 -ml-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300">
          <ChevronDown className="w-4 h-4" />
        </button>
        <DeviceTypePill type={device.device_type} />
        <Link to={`/devices/${device.id}`} className="cell-primary hover:underline">{device.name}</Link>
        <TagChips tags={device.tags} />
        {device.status !== 'online' && (
          <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="w-3.5 h-3.5" />offline</span>
        )}
        <button onClick={() => refetch()} disabled={isFetching} title="Refresh" aria-label="Refresh"
          className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 disabled:opacity-50">
          <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} />
        </button>
      </div>

      {isLoading && <div className="p-5 text-center text-sm text-gray-400 dark:text-slate-500">Loading…</div>}
      {error && (
        <div className="p-4 flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />Failed: {apiErrorMessage(error)}
        </div>
      )}

      {!isLoading && !error && (
        <>
          {/* Status bar: the on/off switch lives here on its own, away from
              the other row actions, since flipping it off is destructive. */}
          <div className="flex flex-wrap items-center gap-4 px-5 py-3 border-b border-gray-100 dark:border-slate-700/60 bg-gray-50/70 dark:bg-slate-800/30">
            <label className="flex items-center gap-2 select-none" title={!enabled && incompatible ? incompatible.detail : undefined}>
              <button role="switch" aria-checked={enabled} disabled={!canWrite || toggle.isPending || (!enabled && !!incompatible)} onClick={askToggle}
                className={clsx('relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors disabled:opacity-50',
                  enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600')}>
                <span className={clsx('pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform', enabled ? 'translate-x-4' : 'translate-x-0')} />
              </button>
              <span className="text-sm font-medium text-gray-700 dark:text-slate-200">
                Back To Home {enabled ? 'enabled' : 'disabled'}
              </span>
            </label>
            {!enabled && incompatible && (
              <span className="flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
                <AlertTriangle className="w-3.5 h-3.5" />Unsupported: {incompatible.short}
              </span>
            )}
            {enabled && (() => {
              const run = friendlyVpnStatus(status?.['vpn-status']);
              const reach = friendlyReachability(status?.['vpn-relay-ipv4-status']);
              const dot = (tone: 'good' | 'warn' | 'bad') => clsx('inline-block w-1.5 h-1.5 rounded-full',
                tone === 'good' ? 'bg-green-500' : tone === 'bad' ? 'bg-red-500' : 'bg-amber-400');
              return (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-500 dark:text-slate-400">
                  <span className="flex items-center gap-1.5"><span className={dot(run.tone)} />{run.label}</span>
                  <span className="flex items-center gap-1.5"><span className={dot(reach.tone)} />{reach.label}</span>
                  <span className="font-mono">{status?.['vpn-dns-name'] || '—'}</span>
                </div>
              );
            })()}
          </div>

          <div className="p-5 space-y-5">
          {!enabled && (
            <p className="text-sm text-gray-400 dark:text-slate-500">
              {incompatible
                ? incompatible.detail
                : 'Enable it above to add users — note this only works on ARM, ARM64 or TILE hardware with RouterOS 7.12+.'}
            </p>
          )}

          {enabled && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">
                  Users ({users.length - disabledCount} enabled{disabledCount > 0 ? `, ${disabledCount} disabled` : ''})
                </h3>
                {canWrite && (
                  <button onClick={() => setUserForm('new')}
                    className="flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg transition-colors">
                    <Plus className="w-3 h-3" />Add User
                  </button>
                )}
              </div>
              {users.length === 0 ? (
                <p className="text-sm text-gray-400 dark:text-slate-500">No users yet.</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-slate-700">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/40">
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Name</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">LAN Access</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Client Address</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">TX / RX</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Last Handshake</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Expires</th>
                        <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">State</th>
                        {canWrite && <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {sortedUsers.map((u, i) => {
                        const isDisabled = u['disabled'] === 'true';
                        return (
                        <tr key={u['.id'] || i} className={clsx('border-b border-gray-100 dark:border-slate-800 transition-colors hover:bg-blue-50 dark:hover:bg-slate-700/40',
                          isDisabled ? 'opacity-50' : i % 2 === 0 ? 'bg-white dark:bg-transparent' : 'bg-gray-50 dark:bg-slate-800/40')}>
                          <td className="px-3 py-2 text-gray-900 dark:text-white">{u['name'] || '—'}</td>
                          <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300">{u['allow-lan'] === 'true' ? 'Yes' : 'No'}</td>
                          <td className="px-3 py-2 text-xs font-mono text-gray-600 dark:text-slate-300">{u['client-address'] || '—'}</td>
                          <td className="px-3 py-2 text-xs text-gray-500 dark:text-slate-400">
                            {(u['tx'] || u['rx']) ? `${peerBytes(u['tx'])} / ${peerBytes(u['rx'])}` : '—'}
                          </td>
                          <td className="px-3 py-2 text-xs text-gray-500 dark:text-slate-400">{u['last-handshake'] || '—'}</td>
                          <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300">{u['expires'] || '—'}</td>
                          <td className="px-3 py-2">
                            <span className={clsx('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium',
                              isDisabled ? 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400'
                              : u['active'] === 'true' ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                              : 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400')}>
                              {isDisabled ? 'Disabled' : u['active'] === 'true' ? 'Active' : 'Never connected'}
                            </span>
                          </td>
                          {canWrite && (() => {
                            const togglingThis = toggleUser.isPending && toggleUser.variables?.id === u['.id'];
                            const deletingThis = deleteUser.isPending && deleteUser.variables === u['.id'];
                            return (
                            <td className="px-3 py-2">
                              <div className="flex items-center justify-end gap-1">
                                <button onClick={() => toggleUser.mutate({ id: u['.id'], disabled: !isDisabled })}
                                  title={togglingThis ? 'Working…' : isDisabled ? 'Enable' : 'Disable'}
                                  disabled={togglingThis}
                                  className={clsx('p-1.5 rounded-lg transition-colors disabled:opacity-50',
                                    isDisabled ? 'text-gray-400 hover:text-green-600 hover:bg-green-50 dark:hover:bg-green-900/20'
                                    : 'text-green-600 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20')}>
                                  <Power className={clsx('w-3.5 h-3.5', togglingThis && 'animate-spin')} />
                                </button>
                                <button onClick={() => setViewUser(u)} title="View client config"
                                  className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors">
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <button onClick={() => setUserForm(u)} title="Edit"
                                  className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors">
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button onClick={() => { if (confirm(`Delete Back To Home user "${u['name']}"? This revokes their access immediately.`)) deleteUser.mutate(u['.id']); }}
                                  title={deletingThis ? 'Working…' : 'Delete'} disabled={deletingThis}
                                  className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-50">
                                  <Trash2 className={clsx('w-3.5 h-3.5', deletingThis && 'animate-pulse')} />
                                </button>
                              </div>
                            </td>
                            );
                          })()}
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * One row in the fleet-wide list. Collapsed by default unless the device
 * already has Back To Home on — a device without it is a one-line status
 * badge plus an Enable button, not a buried, separately-scrolled-to section:
 * that used to put a "Without Back To Home" box at the bottom, which made
 * enabling something feel like it vanished instead of opening in place.
 */
function DeviceBackToHomeRow({ device, status }: {
  device: { id: number; name: string; device_type?: string; status?: string; tags?: TagLike[]; model?: string; architecture?: string; ros_version?: string };
  status: 'enabled' | 'disabled' | 'unknown';
}) {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(status === 'enabled');
  const [quickError, setQuickError] = useState('');
  const incompatible = backToHomeIncompatibility(device.model, device.architecture, device.ros_version);
  const guard = useGuardedWrite();

  const quickEnable = useMutation({
    mutationFn: (confirm?: boolean) => networkServicesApi.toggleBackToHome(device.id, true, confirm),
    onSuccess: (res) => {
      setQuickError('');
      setExpanded(true);
      qc.invalidateQueries({ queryKey: ['network-services-overview'] });
      qc.invalidateQueries({ queryKey: ['ns-back-to-home', device.id] });
      guard.onSuccess(res);
    },
  });
  const failed = (e: unknown) => setQuickError(apiErrorMessage(e, 'Could not enable'));
  const enable = () => quickEnable.mutate(undefined, {
    onError: guard.onError(() => quickEnable.mutate(true, { onError: failed }), failed),
  });

  if (expanded) {
    return (
      <div className="card overflow-hidden">
        <DeviceBackToHomeCard device={device} onCollapse={() => setExpanded(false)} />
      </div>
    );
  }

  const badge = status === 'enabled'
    ? { label: 'Enabled', dot: 'bg-green-500', text: 'text-green-700 dark:text-green-400' }
    : incompatible && status !== 'unknown'
      ? { label: `Unsupported: ${incompatible.short}`, dot: 'bg-red-500', text: 'text-red-700 dark:text-red-400' }
      : status === 'unknown'
        ? { label: 'Couldn’t be read', dot: 'bg-amber-400', text: 'text-amber-700 dark:text-amber-400' }
        : { label: 'Not enabled', dot: 'bg-gray-400', text: 'text-gray-500 dark:text-slate-400' };

  return (
    <>
      <div className="card overflow-hidden flex items-center gap-2 px-5 py-3 hover:bg-gray-50 dark:hover:bg-slate-800/40 transition-colors">
        <button onClick={() => setExpanded(true)} title="Show details" aria-label="Show details"
          className="p-0.5 -ml-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300">
          <ChevronRight className="w-4 h-4" />
        </button>
        <DeviceTypePill type={device.device_type} />
        <Link to={`/devices/${device.id}`} className="cell-primary hover:underline">{device.name}</Link>
        <TagChips tags={device.tags} />
        {device.status !== 'online' && (
          <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="w-3.5 h-3.5" />offline</span>
        )}
        <span className={clsx('flex items-center gap-1.5 text-xs font-medium', badge.text)} title={incompatible?.detail}>
          <span className={clsx('w-1.5 h-1.5 rounded-full', badge.dot)} />{badge.label}
        </span>
        {quickError && <span className="text-xs text-red-500">{quickError}</span>}
        {canWrite && status !== 'enabled' && !incompatible && (
          <button onClick={enable} disabled={quickEnable.isPending}
            className="ml-auto flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg disabled:opacity-50 transition-colors">
            <Power className="w-3 h-3" />{quickEnable.isPending ? 'Enabling…' : 'Enable'}
          </button>
        )}
      </div>
      <GuardedWriteUi state={guard} deviceId={device.id} deviceName={device.name} pending={quickEnable.isPending} />
    </>
  );
}

type BthCategory = 'enabled' | 'disabled' | 'incompatible' | 'unknown';

const FILTERS: { key: 'all' | BthCategory; label: string; tone?: 'accent' | 'good' | 'warn' | 'bad' }[] = [
  { key: 'all', label: 'All', tone: 'accent' },
  { key: 'enabled', label: 'Enabled', tone: 'good' },
  { key: 'disabled', label: 'Not enabled', tone: 'warn' },
  { key: 'incompatible', label: 'Unsupported', tone: 'bad' },
];

/**
 * Every device at once, filtered by its own status — not by site: a site
 * can have anywhere from one device to thousands, so a per-site summary
 * either hides a site with only a few devices below the fold or, on a big
 * fleet, turns into a wall of site chips that's no overview at all. Status
 * has exactly four buckets no matter the fleet size, so it's what sits up top.
 */
export default function NetworkServicesBackToHomePage() {
  const [filter, setFilter] = useState<'all' | BthCategory>('all');

  const { data: devices = [], isLoading: devicesLoading } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
    staleTime: 60_000,
  });
  const { data: overview = [], isLoading: overviewLoading } = useQuery({
    queryKey: ['network-services-overview'],
    queryFn: () => networkServicesApi.overview().then(r => r.data as Record<string, unknown>[]),
    staleTime: 60_000,
    refetchInterval: (q) => liveRefetch(q.state.data as LiveRow[] | undefined),
  });

  const enabledMap = new Map(overview.map((o) => [o.id as number, (o.back_to_home as { enabled?: boolean } | null)?.enabled ?? null]));
  const statusOf = (id: number): 'enabled' | 'disabled' | 'unknown' => {
    const v = enabledMap.get(id);
    return v === true ? 'enabled' : v === false ? 'disabled' : 'unknown';
  };
  const categoryOf = (d: typeof devices[number]): BthCategory => {
    const s = statusOf(d.id);
    if (s !== 'disabled') return s;
    return backToHomeIncompatibility(d.model, d.architecture, d.ros_version) ? 'incompatible' : 'disabled';
  };
  // Devices this site can even report a status for; one not read yet (offline,
  // say) has nothing to show here.
  const listed = devices.filter((d) => enabledMap.has(d.id));
  const counts: Record<BthCategory, number> = { enabled: 0, disabled: 0, incompatible: 0, unknown: 0 };
  for (const d of listed) counts[categoryOf(d)]++;

  const rank: Record<BthCategory, number> = { enabled: 0, disabled: 1, incompatible: 2, unknown: 3 };
  const visible = listed
    .filter((d) => filter === 'all' || categoryOf(d) === filter)
    .sort((a, b) => rank[categoryOf(a)] - rank[categoryOf(b)]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Home className="w-5 h-5" />Back To Home</h1>
        <p className="text-sm text-gray-500 dark:text-slate-400">
          MikroTik&apos;s own WireGuard VPN for remote access, on every device in view. Only works on ARM, ARM64 or TILE
          hardware with RouterOS 7.12+.
        </p>
      </div>

      {(devicesLoading || overviewLoading) && <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">Loading…</div>}

      {!devicesLoading && !overviewLoading && listed.length === 0 && (
        <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">No device in view could be read.</div>
      )}

      {listed.length > 0 && (
        <FilterBar>
          <FilterSegment
            options={FILTERS.map((f) => ({ value: f.key, label: `${f.label} (${f.key === 'all' ? listed.length : counts[f.key]})`, tone: f.tone }))}
            value={filter}
            onChange={setFilter}
          />
        </FilterBar>
      )}

      {visible.length > 0 && (
        <div className="space-y-3">
          {visible.map((d) => <DeviceBackToHomeRow key={d.id} device={d} status={statusOf(d.id)} />)}
        </div>
      )}
      {listed.length > 0 && visible.length === 0 && (
        <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">No device matches this filter.</div>
      )}
    </div>
  );
}
