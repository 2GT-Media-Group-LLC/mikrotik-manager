import { useState, useMemo, useEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { X, ShieldQuestion, Check, AlertTriangle, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import AddDeviceModal from './AddDeviceModal';
import {
  adoptionApi,
  type AdoptionCandidate, type AdoptionResult, type AddressPlan,
} from '../../services/api';
import { portProblem, suggestVlanName, vlanNameProblem } from '../../utils/adoptVlanName';

/**
 * The single way a discovered device gets adopted.
 *
 * There used to be two buttons — "Adopt" and "Add to Manager" — which made the
 * operator diagnose the device before they could act on it. That is the
 * system's job: it has already seen the address and the identity, and it is
 * better placed to tell a boxed-fresh switch from one that has been running
 * for three years.
 *
 * So there is one button, and this dialog opens saying what it found and what
 * it intends to do about it. The choice is still reversible — detection is a
 * heuristic and the operator can see the hardware — but it is presented as a
 * decision already made rather than a question.
 *
 * Two modes:
 *
 *   new       borrow a managed neighbour to give a factory device an address,
 *             then register it
 *   existing  register a configured device with its credentials, changing
 *             nothing on it
 *
 * The password field has no default on purpose. Modern units ship with a
 * unique password printed on the device, so there is nothing to pre-fill.
 * Older units, and ones reset without a printed password, have none (#648):
 * ticking that asks for a new password, which adoption sets first.
 */

/** As the server's MIN_NEW_PASSWORD (utils/adoption.ts). */
const MIN_NEW_PASSWORD = 8;

interface Props {
  candidate: AdoptionCandidate;
  /** Discovery's view, used to prefill the existing-device form. */
  discovered?: { identity?: string | null; address?: string | null; jump_host_id?: number | null };
  onClose: () => void;
  onSuccess: () => void;
}

export default function AdoptDeviceModal({ candidate, discovered, onClose, onSuccess }: Props) {
  const [jumpHostId, setJumpHostId] = useState(candidate.seenBy[0]?.id ?? 0);
  const [password, setPassword] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [addrMode, setAddrMode] = useState<'dhcp' | 'static'>('static');
  const [targetAddress, setTargetAddress] = useState('');
  const [prefix, setPrefix] = useState('24');
  const [gatewayInput, setGatewayInput] = useState('');
  const [vlanId, setVlanId] = useState('');
  /** Typed over the suggestion; null while the suggestion stands. */
  const [vlanNameInput, setVlanNameInput] = useState<string | null>(null);
  /** The device and port the operator allowed to be opened, so another choice asks again. */
  const [allowedPort, setAllowedPort] = useState<string | null>(null);
  const [addrCheck, setAddrCheck] = useState<{ free: boolean; reason?: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [removeFactoryAddress, setRemoveFactoryAddress] = useState(true);
  const [force, setForce] = useState(false);
  const [result, setResult] = useState<AdoptionResult | null>(null);

  const rec = candidate.recommendation;
  // Detection picks the starting mode; the operator can override it below. The
  // server checks again properly once authenticated, so an override cannot
  // quietly reconfigure a device that is already in service.
  const [mode, setMode] = useState<'new' | 'existing'>(rec?.mode === 'adopt' ? 'new' : 'existing');
  const detectedNew = rec?.mode === 'adopt';
  const overridden = (mode === 'new') !== detectedNew;

  const jumpHost = candidate.seenBy.find((h) => h.id === jumpHostId);

  // The jump host's subnet is offered as a *starting point* only. It is not
  // assumed: plenty of networks are not /24 and plenty of gateways are not .1,
  // and a management interface often belongs on its own VLAN. Everything here
  // is editable.
  const subnet = useMemo(
    () => (jumpHost?.ip_address || '').split('.').slice(0, 3).join('.'),
    [jumpHost]
  );

  // Whether a new device can get through the borrowed one's port, and how that
  // device names its VLAN interfaces (#702). Read from the device itself.
  const helper = useQuery({
    queryKey: ['adoption-helper', jumpHostId, candidate.mac],
    queryFn: () => adoptionApi.helper(jumpHostId, candidate.mac).then((r) => r.data),
    enabled: mode === 'new' && !!jumpHostId,
    staleTime: 60_000,
    retry: false,
  });
  const port = helper.data?.port ?? null;
  const portKey = port ? `${jumpHostId}:${port.port}` : null;
  const portAllowed = portKey !== null && allowedPort === portKey;
  const portError = portProblem(port, vlanId, portAllowed);
  const vlanName = vlanNameInput ?? suggestVlanName(helper.data?.naming, vlanId);
  const vlanNameError = vlanId ? vlanNameProblem(vlanName) : null;

  const vlan = vlanId ? { vlanId: Number(vlanId), vlanName } : {};
  const plan: AddressPlan = addrMode === 'dhcp'
    ? { mode: 'dhcp', ...vlan }
    : {
        mode: 'static',
        address: targetAddress,
        prefix: Number(prefix) || 24,
        gateway: gatewayInput,
        ...vlan,
      };

  // Checked against the network before anything is written, so a clash surfaces
  // in the form rather than as a refusal part-way through adoption.
  useEffect(() => {
    let cancelled = false;
    const applicable =
      addrMode === 'static' && /^\d{1,3}(\.\d{1,3}){3}$/.test(targetAddress) && !!jumpHostId;

    // Every state update happens inside the timer. Doing any of it in the
    // effect body synchronously triggers a cascading render, and the debounce
    // is wanted regardless so the check does not fire on each keystroke.
    const t = setTimeout(() => {
      if (cancelled) return;
      if (!applicable) { setAddrCheck(null); return; }
      setChecking(true);
      adoptionApi.checkAddress(jumpHostId, targetAddress)
        .then((r) => { if (!cancelled) setAddrCheck(r.data); })
        .catch(() => { if (!cancelled) setAddrCheck(null); })
        .finally(() => { if (!cancelled) setChecking(false); });
    }, applicable ? 600 : 0);

    return () => { cancelled = true; clearTimeout(t); };
  }, [targetAddress, jumpHostId, addrMode]);

  const adopt = useMutation({
    mutationFn: () =>
      adoptionApi
        .adopt({
          mac: candidate.mac,
          jumpHostId,
          plan,
          password: noPassword ? '' : password,
          newPassword: noPassword ? newPassword : undefined,
          identity: name.trim() || undefined,
          name: name.trim() || undefined,
          removeFactoryAddress,
          force: force || undefined,
          preparePort: (port?.state === 'prepare' && portAllowed) || undefined,
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      setResult(data);
      if (data.ok) setTimeout(onSuccess, 1800);
    },
    onError: (e: unknown) => {
      const msg =
        (e as { response?: { data?: AdoptionResult } })?.response?.data ??
        { ok: false, steps: [], error: e instanceof Error ? e.message : 'Adoption failed' };
      setResult(msg as AdoptionResult);
    },
  });

  const staticReady = /^\d{1,3}(\.\d{1,3}){3}$/.test(targetAddress)
    && /^\d{1,3}(\.\d{1,3}){3}$/.test(gatewayInput)
    && addrCheck?.free !== false
    && !checking;
  const newPasswordError = !noPassword ? null
    : newPassword.length < MIN_NEW_PASSWORD ? `At least ${MIN_NEW_PASSWORD} characters.`
    : confirmPassword !== newPassword ? "The two passwords don't match."
    : null;
  const passwordReady = noPassword ? !newPasswordError : password.length > 0;
  const ready = !!jumpHostId && passwordReady && !adopt.isPending
    && (addrMode === 'dhcp' || staticReady)
    && !helper.isFetching && !portError && !vlanNameError
    && (!overridden || force);

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="card w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <ShieldQuestion className="w-5 h-5 text-blue-500" />
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">Adopt Device</h2>
              <p className="text-xs text-gray-500 dark:text-slate-400 mono">
                {candidate.mac} · currently {candidate.address}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5 space-y-4">
          {/* What was detected, and what will happen because of it. Stated as a
              decision already taken, with the means to overrule it. */}
          <div className="rounded border border-gray-200 dark:border-slate-700 p-3 space-y-2">
            <div className="flex items-start gap-2">
              {detectedNew
                ? <ShieldQuestion className="w-4 h-4 mt-px shrink-0 text-blue-500" />
                : <Check className="w-4 h-4 mt-px shrink-0 text-green-500" />}
              <div className="space-y-1">
                <p className="text-[13px] font-medium text-gray-900 dark:text-white">
                  {detectedNew
                    ? 'Detected: a brand-new device'
                    : 'Detected: a device that is already configured'}
                  {rec?.confidence === 'low' && (
                    <span className="ml-1.5 text-[11px] font-normal text-amber-600">(uncertain)</span>
                  )}
                </p>
                <ul className="text-[11.5px] text-gray-500 dark:text-slate-400 list-disc pl-4 space-y-0.5">
                  {rec?.reasons.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            </div>

            <p className="text-[12px] text-gray-600 dark:text-slate-300 pl-6">
              {mode === 'new'
                ? 'It will be given an address on your network using a managed neighbour, then registered.'
                : 'It will be registered using its existing credentials. Nothing on the device is changed.'}
            </p>

            <div className="pl-6">
              <button
                type="button"
                onClick={() => setMode(mode === 'new' ? 'existing' : 'new')}
                className="text-[11.5px] underline"
                style={{ color: 'var(--ink-4)' }}
              >
                {mode === 'new'
                  ? 'Wrong — this device is already configured'
                  : 'Wrong — this is a brand-new device'}
              </button>
            </div>

            {overridden && (
              <div className={clsx(
                'ml-6 flex items-start gap-2 text-[11.5px] rounded p-2',
                mode === 'new'
                  ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'
                  : 'bg-gray-50 dark:bg-slate-800/50 text-gray-600 dark:text-slate-300'
              )}>
                <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
                <span>
                  {mode === 'new'
                    ? 'Overriding detection. Adoption writes an address and identity, so it would modify a '
                      + 'device that appears to be in service. It is checked again after connecting and will '
                      + 'stop if the device disagrees.'
                    : 'Overriding detection. This device looks factory-default, so registering it without '
                      + 'configuring it first will probably fail to connect.'}
                </span>
              </div>
            )}
          </div>

          {mode === 'existing' ? (
            // Reuses the standard add form wholesale — credential presets and
            // duplicate-serial handling included — rather than a second copy.
            <AddDeviceModal
              embedded
              submitLabel="Adopt Device"
              prefill={{
                name: discovered?.identity || candidate.identity || '',
                ip_address: discovered?.address || candidate.address || '',
                // Behind a remote site's router (#711): reached the way the router is.
                jump_host_id: discovered?.jump_host_id ?? undefined,
              }}
              onClose={onClose}
              onSuccess={onSuccess}
            />
          ) : (
          <>
          <div>
            <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">
              Borrow which managed device?
            </label>
            <select className="input w-full" value={jumpHostId} onChange={(e) => setJumpHostId(Number(e.target.value))}>
              {candidate.seenBy.map((h) => (
                <option key={h.id} value={h.id}>{h.name} ({h.ip_address}){h.port ? `, on ${h.port}` : ''}</option>
              ))}
            </select>
            <p className="text-[11px] text-gray-400 mt-1">
              Any device that can see the new one. It gets a temporary second address for about a minute.
            </p>
            {helper.isFetching ? (
              <p className="text-[11.5px] text-gray-400 mt-2 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" /> Checking the port the new device is on…
              </p>
            ) : helper.data?.error || helper.isError ? (
              <p className="text-[11.5px] text-amber-600 mt-2">
                Couldn&apos;t check the port: {helper.data?.error ?? 'the request failed'}. Adoption checks it again.
              </p>
            ) : port?.state === 'ready' ? (
              <p className="text-[11.5px] text-green-600 mt-2 flex items-center gap-1.5">
                <Check className="w-3 h-3" /> The new device is on <span className="mono">{port.port}</span>, and can be reached through it.
              </p>
            ) : port ? (
              <div className="mt-2 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3 space-y-2 text-[12px] text-amber-900 dark:text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <div className="space-y-1.5">
                    <p>
                      The new device is on <span className="mono">{port.port}</span>, but can&apos;t be reached through it. {port.reason}
                    </p>
                    {port.state === 'prepare' && (
                      <>
                        <p>MikroMan can open the port while it adopts the device, and then put it back exactly as it was:</p>
                        <ul className="list-disc pl-4 space-y-0.5">
                          {helper.data?.changes.map((c) => <li key={c}>{c}</li>)}
                        </ul>
                        <p>
                          If MikroMan loses contact part-way, {jumpHost?.name ?? 'the device'} puts the port back by itself within 10 minutes.
                        </p>
                      </>
                    )}
                  </div>
                </div>
                {port.state === 'prepare' && (
                  <label className="flex items-start gap-2 cursor-pointer font-medium">
                    <input
                      type="checkbox" className="mt-0.5" checked={portAllowed}
                      onChange={(e) => setAllowedPort(e.target.checked ? portKey : null)}
                    />
                    <span>Open {port.port} on {jumpHost?.name ?? 'this device'} for this adoption</span>
                  </label>
                )}
                {portError && <p className="text-red-600 dark:text-red-400">{portError}</p>}
              </div>
            ) : null}
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">
              Device password
            </label>
            <input
              type="password" className="input w-full disabled:opacity-50" value={noPassword ? '' : password} autoComplete="off"
              onChange={(e) => setPassword(e.target.value)} disabled={noPassword}
              placeholder={noPassword ? 'none' : 'printed on a sticker on the unit'}
            />
            <p className="text-[11px] text-gray-400 mt-1">
              MikroTik ships every unit with its own password, printed on the device itself. There is no default.
            </p>
            <label className="flex items-start gap-2 mt-2 text-[12px] text-gray-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox" className="mt-0.5" checked={noPassword}
                onChange={(e) => setNoPassword(e.target.checked)}
              />
              <span>
                This device has no password
                <span className="block text-[11px] text-gray-400">
                  Older units, and ones reset without a printed password, log in as admin with none. Adoption sets
                  the new password below before it changes anything else.
                </span>
              </span>
            </label>
            {noPassword && (
              <div className="grid grid-cols-2 gap-3 mt-2">
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">New password</label>
                  <input
                    type="password" className="input w-full" value={newPassword} autoComplete="new-password"
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">Confirm new password</label>
                  <input
                    type="password" className="input w-full" value={confirmPassword} autoComplete="new-password"
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
                {newPasswordError && (newPassword || confirmPassword) && (
                  <p className="col-span-2 text-[11px] text-red-600 dark:text-red-400">{newPasswordError}</p>
                )}
              </div>
            )}
          </div>

          <div className="border border-gray-200 dark:border-slate-700 rounded p-3 space-y-3">
            <div className="flex items-center gap-4">
              <span className="text-xs font-medium text-gray-700 dark:text-slate-300">Management address</span>
              {(['static', 'dhcp'] as const).map((m) => (
                <label key={m} className="flex items-center gap-1.5 text-[12px] cursor-pointer">
                  <input
                    type="radio" name="addrMode" checked={addrMode === m}
                    onChange={() => setAddrMode(m)}
                  />
                  {m === 'static' ? 'Static' : 'DHCP'}
                </label>
              ))}
            </div>

            {addrMode === 'static' ? (
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-[11px] text-gray-500 mb-1">Address</label>
                  <input
                    className="input w-full mono" value={targetAddress}
                    onChange={(e) => setTargetAddress(e.target.value)}
                    placeholder={subnet ? `${subnet}.60` : '10.0.0.10'}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">Prefix</label>
                  <input
                    className="input w-full mono" value={prefix}
                    onChange={(e) => setPrefix(e.target.value.replace(/\D/g, ''))}
                    placeholder="24"
                  />
                </div>
                <div className="col-span-3">
                  <label className="block text-[11px] text-gray-500 mb-1">Gateway</label>
                  <input
                    className="input w-full mono" value={gatewayInput}
                    onChange={(e) => setGatewayInput(e.target.value)}
                    placeholder={subnet ? `${subnet}.1` : '10.0.0.1'}
                  />
                  <p className="text-[10.5px] text-gray-400 mt-1">
                    Not assumed — it is often not .1, and the device cannot reply off-subnet without it.
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-[11.5px] text-gray-500 dark:text-slate-400">
                A DHCP client is added and the lease read back to learn where the device landed.
                Consider a reservation, so infrastructure keeps a stable address.
              </p>
            )}

            <div>
              <label className="block text-[11px] text-gray-500 mb-1">Management VLAN (optional)</label>
              <input
                className="input w-full mono" value={vlanId}
                onChange={(e) => setVlanId(e.target.value.replace(/\D/g, ''))}
                placeholder="leave blank for the untagged bridge"
              />
              {vlanId && (
                <div className="mt-2">
                  <label className="block text-[11px] text-gray-500 mb-1">VLAN interface name</label>
                  <input
                    className="input w-full mono" value={vlanName}
                    onChange={(e) => setVlanNameInput(e.target.value)}
                  />
                  {vlanNameError
                    ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{vlanNameError}</p>
                    : vlanNameInput === null && vlanName !== `bridge-vlan${vlanId}` && (
                      <p className="text-[10.5px] text-gray-400 mt-1">Suggested from how {jumpHost?.name} names its VLAN interfaces.</p>
                    )}
                </div>
              )}
              {vlanId && (
                <p className="text-[10.5px] text-amber-600 mt-1">
                  A <span className="mono">{vlanName}</span> interface will be created and addressed.
                  The uplink must already carry VLAN {vlanId} tagged — if it does not, adoption stops at
                  verification and the factory address is left in place.
                </p>
              )}
            </div>

            {addrMode === 'static' && (checking || addrCheck) && (
              <div className={clsx(
                'text-[11.5px] flex items-center gap-1.5',
                checking ? 'text-gray-400' : addrCheck?.free ? 'text-green-600' : 'text-red-600'
              )}>
                {checking
                  ? <><Loader2 className="w-3 h-3 animate-spin" /> checking {targetAddress}…</>
                  : addrCheck?.free
                    ? <><Check className="w-3 h-3" /> {targetAddress} is free (no ARP entry, no ping reply)</>
                    : <><AlertTriangle className="w-3 h-3" /> {addrCheck?.reason}</>}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 dark:text-slate-300 mb-1">Name</label>
            <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" />
          </div>

          <label className="flex items-start gap-2 text-[12px] text-gray-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox" className="mt-0.5" checked={removeFactoryAddress}
              onChange={(e) => setRemoveFactoryAddress(e.target.checked)}
            />
            <span>
              Remove the factory {candidate.address} address afterwards
              <span className="block text-[11px] text-gray-400">
                Recommended. Two un-adopted devices both answering on {candidate.address} would collide.
              </span>
            </span>
          </label>

          {overridden && mode === 'new' && (
            <label className="flex items-start gap-2 text-[12px] text-red-700 dark:text-red-300 cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={force} onChange={(e) => setForce(e.target.checked)} />
              <span>
                I am sure this device is factory-default — configure it anyway
                <span className="block text-[11px] opacity-80">
                  The device is checked again after connecting, and adoption still stops if it disagrees.
                </span>
              </span>
            </label>
          )}

          <div className="flex items-start gap-2 text-[11px] rounded p-2.5 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
            <span>
              The password is sent over plain HTTP to reach the device, because factory units have HTTPS
              disabled. It travels only between the borrowed neighbour and the new device on your local
              segment. {noPassword ? 'The new password travels the same way.' : 'Consider changing it after adoption.'}
            </span>
          </div>

          {result && (
            <div className="rounded border border-gray-200 dark:border-slate-700 divide-y divide-gray-100 dark:divide-slate-800">
              {result.steps.map((s, i) => (
                <div key={i} className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
                  {s.ok
                    ? <Check className="w-3.5 h-3.5 text-green-500 shrink-0" />
                    : <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />}
                  <span className={clsx(s.ok ? 'text-gray-600 dark:text-slate-300' : 'text-red-600')}>
                    {s.step}{s.detail ? ` — ${s.detail}` : ''}
                  </span>
                </div>
              ))}
              {result.error && (
                <div className="px-3 py-2 text-[12px] text-red-600 dark:text-red-400">{result.error}</div>
              )}
              {result.ok && (
                <div className="px-3 py-2 text-[12px] text-green-600 dark:text-green-400">
                  Adopted. Opening the device list…
                </div>
              )}
            </div>
          )}
          </>
          )}
        </div>

        {/* The embedded add form carries its own buttons. */}
        {mode === 'new' && (
          <div className="flex justify-end gap-2 p-5 border-t border-gray-200 dark:border-slate-700">
            <button onClick={onClose} className="btn-secondary text-[12px]">
              {result?.ok ? 'Close' : 'Cancel'}
            </button>
            {!result?.ok && (
              <button
                onClick={() => { setResult(null); adopt.mutate(); }}
                disabled={!ready}
                className="btn-primary text-[12px] flex items-center gap-2 disabled:opacity-50"
              >
                {adopt.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {adopt.isPending ? 'Adopting…' : 'Adopt Device'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
