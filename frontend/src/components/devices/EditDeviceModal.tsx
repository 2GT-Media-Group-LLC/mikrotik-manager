import { useEffect, useMemo, useState, FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X, CheckCircle, AlertCircle, AlertTriangle, Loader2, Network, RotateCcw } from 'lucide-react';
import { devicesApi, credentialPresetsApi } from '../../services/api';
import { presetsForSite } from '../../hooks/useSitePresets';
import PollOverridesCard from '../common/PollOverridesCard';
import { useAuthStore } from '../../store/authStore';
import { parsePort } from '../../utils/parsePort';
import { deviceMoves, MOVE_NEEDS_PASSWORD } from '../../utils/deviceMove';
import { API_SSL_PORT, portFieldError } from '../../utils/apiTls';
import { isValidDeviceAddress, classifyAddress, addressFieldValue, sameAddress } from '../../utils/deviceAddress';
import type { Device, DeviceType, IpAddress } from '../../types';
import JumpHostField from './JumpHostField';
import SshKeyField, { EMPTY_SSH_KEY, sshKeyFields, type SshKeyValue } from './SshKeyField';

interface Props {
  device: Device;
  onClose: () => void;
  onSuccess: () => void;
}

// Strip the CIDR mask from "192.168.88.1/24" → "192.168.88.1" so the value
// matches the format stored in `devices.ip_address`.
function addrWithoutMask(addr: string): string {
  if (!addr) return '';
  const slash = addr.indexOf('/');
  return slash === -1 ? addr : addr.slice(0, slash);
}

// Hide link-local / localhost / invalid rows from the IP picker.
function isSelectableIp(row: IpAddress): boolean {
  const raw = addrWithoutMask(row.address || '');
  if (!raw) return false;
  if (row.disabled === 'true') return false;
  if (row.invalid === 'true') return false;
  if (raw === '127.0.0.1' || raw === '::1') return false;
  if (raw.toLowerCase().startsWith('fe80:')) return false;
  if (raw.startsWith('169.254.')) return false;
  return true;
}

export default function EditDeviceModal({ device, onClose, onSuccess }: Props) {
  const [form, setForm] = useState({
    name: device.name,
    ip_address: device.ip_address,
    api_port: device.api_port === 0 ? '' : String(device.api_port ?? 8728),
    api_username: device.api_username ?? 'admin',
    api_password: '',
    ssh_port: String(device.ssh_port ?? 22),
    ssh_username: device.ssh_username ?? '',
    ssh_password: '',
    device_type: device.device_type,
    notes: device.notes ?? '',
  });
  const [sshKey, setSshKey] = useState<SshKeyValue>(EMPTY_SSH_KEY);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  // A saved preset instead of typing the login (#259): fleet-wide ones and
  // this device's site's, the same rule the server applies.
  const [presetId, setPresetId] = useState<number | null>(null);
  const { data: allPresets = [] } = useQuery({
    queryKey: ['credential-presets'],
    queryFn: () => credentialPresetsApi.list().then((r) => r.data),
    staleTime: 30_000,
  });
  const presets = useMemo(() => presetsForSite(allPresets, device.site_id ?? null), [allPresets, device.site_id]);
  const selectedPreset = presetId != null ? presets.find((p) => p.id === presetId) ?? null : null;
  // api-ssl on this port (#257). Null follows the port (TLS on 8729) until
  // the user ticks or unticks it, and is then sent with the save.
  const [jumpHostId, setJumpHostId] = useState<number | null>(device.jump_host_id ?? null);
  const [apiSslChoice, setApiSslChoice] = useState<boolean | null>(
    typeof device.api_tls === 'boolean' ? device.api_tls : null);
  const apiSsl = apiSslChoice ?? parsePort(form.api_port, 8728) === API_SSL_PORT;

  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  // "Use the router's identity": clears name_locked so collectSystemInfo goes
  // back to following /system/identity, without touching anything else here —
  // sent alone, deliberately not bundled with whatever else is unsaved in
  // this form.
  const handleUnlockName = async () => {
    setUnlocking(true);
    setError('');
    try {
      await devicesApi.update(device.id, { unlock_name: true });
      onSuccess();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Failed to unlock the name');
    } finally {
      setUnlocking(false);
    }
  };

  // A pasted URL or "host:port" is split so the port lands in the API Port
  // field instead of failing address validation; IPv6 brackets are dropped.
  const setAddress = (v: string) => {
    const { address, port } = addressFieldValue(v);
    setForm((f) => ({ ...f, ip_address: address, ...(port ? { api_port: String(port) } : {}) }));
  };

  const addressTrimmed = form.ip_address.trim();
  // The server only sends the saved password where it was saved for: anyone but
  // a fleet admin changing the address, the route, a port, or turning API-SSL
  // off has to type it again.
  const fleetAdmin = useAuthStore((st) => st.user?.role === 'admin' && !st.user?.siteRoles);
  const passwordNeededForMove = !fleetAdmin && !selectedPreset && !form.api_password && deviceMoves(device, {
    address: addressTrimmed, apiPort: form.api_port, sshPort: form.ssh_port, apiSsl, jumpHostId,
  });
  const addressInvalid = addressTrimmed.length > 0 && !isValidDeviceAddress(addressTrimmed);
  const showPlaintextWarning =
    addressTrimmed.length > 0 && !addressInvalid &&
    classifyAddress(addressTrimmed) !== 'private' && form.api_port.trim() !== '' &&
    !apiSsl;

  // Live IPs from the router itself — useful so you can change the
  // management IP to something the device actually owns instead of guessing.
  const { data: ipRows, isLoading: ipsLoading, error: ipsError } = useQuery({
    queryKey: ['device-ips', device.id],
    // IPv6 too, so an IPv6 management address is recognised (#178).
    queryFn: () => devicesApi.getIpAddresses(device.id, { includeIpv6: true }).then((r) => r.data),
    enabled: device.status === 'online',
    staleTime: 30_000,
  });

  const candidateIps = useMemo(() => {
    const seen = new Set<string>();
    const out: { address: string; cidr: string; iface: string }[] = [];
    for (const row of (ipRows ?? []) as IpAddress[]) {
      if (!isSelectableIp(row)) continue;
      const bare = addrWithoutMask(row.address);
      if (seen.has(bare)) continue;
      seen.add(bare);
      out.push({ address: bare, cidr: row.address, iface: row.interface });
    }
    // Always include the current IP so it can be reselected
    if (device.ip_address && !out.some((c) => sameAddress(c.address, device.ip_address))) {
      out.unshift({ address: device.ip_address, cidr: device.ip_address, iface: '(current)' });
    }
    return out;
  }, [ipRows, device.ip_address]);

  const ipWasDetected = candidateIps.some((c) => sameAddress(c.address, form.ip_address));

  useEffect(() => { setError(''); }, [form.ip_address, form.api_port, form.api_username, form.api_password]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name || !form.ip_address || (!selectedPreset && !form.api_username)) {
      setError('Name, address, and username are required');
      return;
    }
    if (addressInvalid) {
      setError(`"${addressTrimmed}" is not a valid IP address or hostname`);
      return;
    }
    const portError = portFieldError(form.api_port, 'API port') ?? portFieldError(form.ssh_port, 'SSH port');
    if (portError) {
      setError(portError);
      return;
    }
    if (passwordNeededForMove) {
      setError(MOVE_NEEDS_PASSWORD);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        name: form.name,
        ip_address: form.ip_address,
        ...(device.api_port === 0 && !form.api_port.trim() ? {} : { api_port: parsePort(form.api_port, 8728) }),
        api_username: form.api_username,
        ssh_port: parsePort(form.ssh_port, 22),
        ssh_username: form.ssh_username || null,
        device_type: form.device_type as DeviceType,
        notes: form.notes,
      };
      if (apiSslChoice !== null) payload.api_tls = apiSslChoice;
      if (jumpHostId !== (device.jump_host_id ?? null)) payload.jump_host_id = jumpHostId;
      if (selectedPreset) {
        // The server takes the login (and SSH login, and port) from the preset,
        // and logs in with it before saving.
        payload.credential_preset_id = selectedPreset.id;
        delete payload.api_username;
        delete payload.ssh_username;
      }
      if (form.api_password) payload.api_password = form.api_password;
      if (form.ssh_password) payload.ssh_password = form.ssh_password;
      if (!selectedPreset) Object.assign(payload, sshKeyFields(sshKey));
      await devicesApi.update(device.id, payload);
      onSuccess();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Failed to update device');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Edit Device
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Basic info */}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="label flex items-center justify-between">
                <span>Device Name *</span>
                {device.name_locked && (
                  <button
                    type="button"
                    onClick={handleUnlockName}
                    disabled={unlocking}
                    className="flex items-center gap-1 text-[11px] font-normal normal-case tracking-normal text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                    title="Stop keeping this name and follow the router's own identity again"
                  >
                    {unlocking ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                    Use the router&apos;s identity
                  </button>
                )}
              </label>
              <input
                className="input"
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
              />
              {device.name_locked && (
                <p className="text-[11px] text-gray-400 mt-1">
                  Set manually — the router&apos;s own identity won&apos;t override this until unlocked.
                </p>
              )}
            </div>

            <div className="col-span-2">
              <label className="label flex items-center justify-between">
                <span>Management address (IP or hostname) *</span>
                {device.status !== 'online' && (
                  <span className="text-[10px] font-normal text-gray-400 dark:text-slate-500 normal-case tracking-normal">
                    Device offline — IP list unavailable, enter manually
                  </span>
                )}
              </label>
              <input
                className="input"
                value={form.ip_address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="192.168.88.1 or router.example.com"
              />
              {addressInvalid && (
                <p className="text-[11px] text-red-500 mt-1">
                  Not a valid IP address or hostname.
                </p>
              )}
              {showPlaintextWarning && (
                <p className="flex items-start gap-1 text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                  <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" />
                  <span>Credentials travel unencrypted to this address. Prefer api-ssl on port 8729, or a VPN.</span>
                </p>
              )}
              {device.status === 'online' && (
                <div className="mt-2 border border-gray-200 dark:border-slate-700 rounded-lg overflow-hidden">
                  <div className="px-3 py-1.5 bg-gray-50 dark:bg-slate-700/50 text-[11px] uppercase tracking-wide font-semibold text-gray-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Network className="w-3 h-3" />
                    IPs configured on this device
                  </div>
                  {ipsLoading ? (
                    <div className="px-3 py-3 text-xs text-gray-400 flex items-center gap-2">
                      <Loader2 className="w-3 h-3 animate-spin" /> Fetching from router…
                    </div>
                  ) : ipsError ? (
                    <div className="px-3 py-3 text-xs text-red-500">
                      Could not fetch IP list. You can still enter one manually.
                    </div>
                  ) : candidateIps.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-gray-400">
                      No usable IP addresses returned by the router.
                    </div>
                  ) : (
                    <ul className="max-h-40 overflow-y-auto divide-y divide-gray-100 dark:divide-slate-700">
                      {candidateIps.map((c) => {
                        const selected = sameAddress(form.ip_address, c.address);
                        return (
                          <li key={`${c.address}-${c.iface}`}>
                            <button
                              type="button"
                              onClick={() => set('ip_address', c.address)}
                              className={
                                'w-full flex items-center justify-between px-3 py-1.5 text-xs text-left transition-colors ' +
                                (selected
                                  ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                                  : 'hover:bg-gray-50 dark:hover:bg-slate-700/50 text-gray-700 dark:text-slate-300')
                              }
                            >
                              <span className="font-mono">{c.cidr}</span>
                              <span className="text-gray-400 dark:text-slate-500">{c.iface}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {!ipsLoading && !ipsError && !ipWasDetected && form.ip_address && (
                    <div className="px-3 py-2 text-[11px] text-amber-600 dark:text-amber-400 border-t border-gray-100 dark:border-slate-700">
                      Entered IP isn&apos;t in the router&apos;s address list — double-check before saving.
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="col-span-2 empty:hidden">
              <JumpHostField siteId={device.site_id ?? null} value={jumpHostId} onChange={(v) => setJumpHostId(v ?? null)} />
            </div>

            <div className="col-span-2">
              <label className="label">Device Type</label>
              <select
                className="input"
                value={form.device_type}
                onChange={(e) => set('device_type', e.target.value)}
              >
                <option value="router">Router</option>
                <option value="switch">Switch</option>
                <option value="wireless_ap">Wireless AP</option>
                <option value="wisp">Wireless Systems (PTP / PtMP / CPE)</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          {/* API credentials */}
          <div>
            <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
              RouterOS API Credentials
            </h3>
            {device.ssh_only && (
              <p className="text-xs text-amber-700 dark:text-amber-400 -mt-1 mb-3">
                This device was added over SSH only. This is the login tried on the API once it&apos;s enabled; the manager
                connects over SSH until then, and checks a new address or SSH login over SSH when you save.
              </p>
            )}
            {presets.length > 0 && (
              <div className="mb-3">
                <label className="label">Use a saved preset</label>
                <select
                  className="input"
                  value={presetId ?? ''}
                  onChange={(e) => setPresetId(e.target.value ? parseInt(e.target.value, 10) : null)}
                >
                  <option value="">— Keep or type the login below —</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.api_username}{p.ssh_username ? ` · SSH ${p.ssh_username}` : ''})
                    </option>
                  ))}
                </select>
                {selectedPreset && (
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-2">
                    Saving replaces this device&apos;s login with preset <strong>{selectedPreset.name}</strong>
                    {selectedPreset.has_ssh_password && selectedPreset.ssh_username ? ', SSH login included' : ''}.
                    The manager logs in with it first, and nothing is saved if that fails.
                  </p>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              {!selectedPreset && (
              <div>
                <label className="label">Username *</label>
                <input
                  className="input"
                  value={form.api_username}
                  onChange={(e) => set('api_username', e.target.value)}
                />
              </div>
              )}
              <div>
                <label className="label">API Port</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.api_port}
                  onChange={(e) => set('api_port', e.target.value)}
                />
                {device.api_port === 0 && (
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                    Awaiting port detection. Specify a port to change connection settings before the first successful poll.
                  </p>
                )}
                <label className="flex items-center gap-1.5 text-xs text-gray-700 dark:text-slate-200 mt-1.5 cursor-pointer"
                  title="Tick when this port runs api-ssl, for example a forwarded port behind NAT">
                  <input type="checkbox" className="w-3.5 h-3.5 rounded" checked={apiSsl} onChange={(e) => setApiSslChoice(e.target.checked)} />
                  API-SSL (encrypted)
                </label>
              </div>
              {!selectedPreset && (
              <div className="col-span-2">
                <label className="label">
                  {passwordNeededForMove
                    ? 'Password (needed for this change) *'
                    : 'New Password (leave blank to keep existing)'}
                </label>
                <input
                  className="input"
                  type="password"
                  value={form.api_password}
                  onChange={(e) => set('api_password', e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••"
                />
                {passwordNeededForMove && <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">{MOVE_NEEDS_PASSWORD}</p>}
              </div>
              )}
            </div>
          </div>

          {/* SSH credentials (optional; what an SSH-only device is reached with, #174) */}
          {!selectedPreset && (
          <details className="group" open={device.ssh_only || undefined}>
            <summary className="cursor-pointer text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider select-none">
              SSH Credentials (Optional, for Backup/Restore)
            </summary>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <label className="label">SSH Username</label>
                <input
                  className="input"
                  value={form.ssh_username}
                  onChange={(e) => set('ssh_username', e.target.value)}
                  placeholder={device.ssh_only ? undefined : 'Same as the API login'}
                />
                {!device.ssh_only && device.ssh_username && !form.ssh_username.trim() && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                    Saving removes the separate SSH login and its password: SSH uses the API login.
                  </p>
                )}
              </div>
              <div>
                <label className="label">SSH Port</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.ssh_port}
                  onChange={(e) => set('ssh_port', e.target.value)}
                />
              </div>
              <div className="col-span-2">
                <label className="label">New SSH Password (leave blank to keep existing)</label>
                <input
                  className="input"
                  type="password"
                  value={form.ssh_password}
                  onChange={(e) => set('ssh_password', e.target.value)}
                  autoComplete="new-password"
                />
              </div>
              <div className="col-span-2">
                <SshKeyField saved={device.ssh_key_fingerprint} value={sshKey} onChange={setSshKey} />
              </div>
            </div>
          </details>
          )}

          {/* Per-device polling and backup overrides (#261): rarely needed, so
              out of sight; a site's are set on the Sites page. */}
          <details className="group">
            <summary className="cursor-pointer text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider select-none">
              Advanced: Polling and Backups
            </summary>
            <div className="mt-3">
              <PollOverridesCard scope="device" id={device.id} siteId={device.site_id ?? null} compact />
            </div>
          </details>

          <div>
            <label className="label">Notes</label>
            <textarea
              className="input"
              rows={2}
              value={form.notes}
              onChange={(e) => set('notes', e.target.value)}
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            </div>
          )}

          {loading && (
            <div className="flex items-center gap-2 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
              <Loader2 className="w-4 h-4 text-blue-500 animate-spin flex-shrink-0" />
              <p className="text-sm text-blue-600 dark:text-blue-400">
                Verifying connection with new settings…
              </p>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={loading} className="btn-primary flex items-center gap-2">
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle className="w-4 h-4" />
              )}
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
