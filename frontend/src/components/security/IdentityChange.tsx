import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, RefreshCw, Check } from 'lucide-react';
import { identityApi, type IdentityPin } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import HelpDetails from '../common/HelpDetails';

/**
 * A device's certificate or SSH host key changed since the manager pinned it
 * (outside review P1-4), so the manager stopped connecting before sending its
 * login. Shows both fingerprints, how to check the new one on the device, and,
 * for an admin, the button that accepts it.
 */
function ChangeDetails({ pin, deviceId, deviceName }: { pin: IdentityPin; deviceId: number; deviceName: string }) {
  const { formatDateTime } = useDateTimeFormat();
  const qc = useQueryClient();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [confirming, setConfirming] = useState(false);
  const isCert = pin.kind === 'api-tls';
  const isSerial = pin.kind === 'serial';
  const noun = isCert ? 'certificate' : 'host key';

  const trust = useMutation({
    meta: { inlineError: true },
    mutationFn: () => identityApi.trust(deviceId, pin.kind),
    onSuccess: () => {
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: ['identity', deviceId] });
      void qc.invalidateQueries({ queryKey: ['identity-pending'] });
    },
  });

  return (
    <div className="card flex items-start gap-3 p-3 text-sm sm:px-4">
      <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h3 className="wrap-anywhere font-semibold text-ink">
              {isSerial ? `Serial number mismatch for ${deviceName}` : `${deviceName}'s ${pin.label} has changed`}
            </h3>
            <p className="text-ink-2">
              {isSerial ? 'Polling, backups, commands, and firmware updates are blocked.' : `${isCert ? 'API-SSL' : 'SSH'} was blocked before credentials were sent.`}
            </p>
            <HelpDetails label={isSerial ? 'Verify serial number' : 'Verify fingerprint'}>
              <div className="space-y-2">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                  <dt>{isSerial ? 'On record' : 'Trusted'}</dt><dd className="wrap-anywhere font-mono">{pin.display}</dd>
                  <dt>Detected</dt><dd className="wrap-anywhere font-mono">{pin.seen_display}</dd>
                  {pin.mismatch_at && <><dt>Detected at</dt><dd>{formatDateTime(new Date(pin.mismatch_at), { month: 'numeric', second: '2-digit' })}</dd></>}
                </dl>
                {isSerial ? (
                  <p>Compare the serial number on the device label or in System → RouterBOARD. If devices swapped IP addresses, correct the address in Edit Device.</p>
                ) : (
                  <>
                    <p>A reset, replacement, or impersonation can change the fingerprint. Verify it before trusting the new {noun}.</p>
                    {isCert
                      ? <p>Compare the fingerprint of the API-SSL certificate in System → Certificates.</p>
                      : <p>From a trusted network, compare the result of <code className="wrap-anywhere">ssh-keyscan -p PORT ADDRESS | ssh-keygen -lf -</code>.</p>}
                  </>
                )}
              </div>
            </HelpDetails>
          </div>
          {isAdmin && !confirming && (
            <button type="button" onClick={() => setConfirming(true)} className="btn-secondary text-xs py-1">
              {isSerial ? 'Accept replacement' : `Trust new ${noun}`}
            </button>
          )}
        </div>
        {isAdmin && confirming && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-ink-2">{isSerial ? `Accept a replacement for ${deviceName}?` : `Trust this new ${noun} for ${deviceName}?`}</span>
            <button type="button" onClick={() => trust.mutate()} disabled={trust.isPending}
              className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-50">
              {trust.isPending ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} {isSerial ? 'Accept replacement' : `Trust new ${noun}`}
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="btn-secondary text-xs py-1">Cancel</button>
          </div>
        )}
        {!isAdmin && <p className="text-xs text-ink-2">{isSerial ? 'An admin must accept the replacement.' : `An admin must trust the new ${noun}.`}</p>}
        {trust.isError && (
          <p className="text-xs text-red-700 dark:text-red-400">{(trust.error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Could not accept the new device identity'}</p>
        )}
      </div>
    </div>
  );
}

/** Banner for the device page: shown only while a change waits. */
export function DeviceIdentityBanner({ deviceId, deviceName }: { deviceId: number; deviceName: string }) {
  const { data: pins = [] } = useQuery({
    queryKey: ['identity', deviceId],
    queryFn: () => identityApi.forDevice(deviceId).then((r) => r.data),
    refetchInterval: 60_000,
  });
  const changed = pins.filter((p) => p.seen_fingerprint);
  if (changed.length === 0) return null;
  return (
    <div className="space-y-2">
      {changed.map((p) => <ChangeDetails key={p.kind} pin={p} deviceId={deviceId} deviceName={deviceName} />)}
    </div>
  );
}

/** Card for the Security page: every device with a change waiting. */
export function PendingIdentityCard() {
  const { data: pending = [] } = useQuery({
    queryKey: ['identity-pending'],
    queryFn: () => identityApi.pending().then((r) => r.data),
    refetchInterval: 60_000,
  });
  if (pending.length === 0) return null;
  return (
    <div className="space-y-2">
      <h2 className="text-sm font-semibold text-red-700 dark:text-red-400 flex items-center gap-2">
        <ShieldAlert className="w-4 h-4" /> {pending.length} device{pending.length === 1 ? '' : 's'} with a changed certificate, host key or serial number
      </h2>
      {pending.map((p) => (
        <ChangeDetails key={`${p.device_id}-${p.kind}`} pin={p} deviceId={p.device_id} deviceName={p.device_name} />
      ))}
    </div>
  );
}
