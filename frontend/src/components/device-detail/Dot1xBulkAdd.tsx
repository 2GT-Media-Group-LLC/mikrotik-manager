import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { portsWithoutPvid, usablePvid, type Fallback, type FallbackKey, type FallbackMode, type PortPvid } from '../../utils/dot1xFallback';

/**
 * 802.1X on many ports at once (#670): the same settings on every picked
 * port, with "the port's PVID" taken from each port, so a hundred access
 * ports in different VLANs each fall back to their own. Sent as one guarded
 * change.
 */

export interface BulkServerForm {
  dot1x: boolean; mac: boolean; guest: Fallback; reject: Fallback; fail: Fallback;
  retrans: string; reauth: string; macMode: string; accounting: boolean; comment: string;
}

interface Props {
  /** Ports without an authenticator yet. */
  freePorts: string[];
  portPvid: (port: string) => PortPvid;
  /** One port's body, as for a single add. */
  bodyFor: (port: string, f: BulkServerForm) => Record<string, unknown>;
  deviceName: string;
  busy: boolean;
  request: (servers: Record<string, unknown>[]) => Promise<unknown>;
  onSave: (servers: Record<string, unknown>[]) => void;
  onCancel: () => void;
}

const PVID: Fallback = { mode: 'pvid', vlan: '' };

export default function Dot1xBulkAdd({ freePorts, portPvid, bodyFor, deviceName, busy, request, onSave, onCancel }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const [f, setF] = useState<BulkServerForm>({
    dot1x: true, mac: false, guest: PVID, reject: PVID, fail: PVID,
    retrans: '30', reauth: '', macMode: 'mac-as-username', accounting: true, comment: '',
  });
  const withPvid = freePorts.filter((p) => usablePvid(portPvid(p)) != null);
  const keys: FallbackKey[] = f.mac ? ['reject', 'fail'] : ['guest', 'reject', 'fail'];
  const noPvid = portsWithoutPvid(picked, keys.map((k) => f[k]), portPvid);
  const vlanErr = (fb: Fallback) => {
    if (fb.mode !== 'vlan') return null;
    const n = Number(fb.vlan);
    return !fb.vlan.trim() ? 'Enter a VLAN ID' : Number.isInteger(n) && n >= 1 && n <= 4094 ? null : '1 to 4094';
  };
  const errors = {
    ports: picked.length === 0 ? 'Pick at least one port' : null,
    types: !f.dot1x && !f.mac ? 'Choose at least one' : null,
    guest: f.mac ? null : vlanErr(f.guest), reject: vlanErr(f.reject), fail: vlanErr(f.fail),
    pvid: noPvid.length ? `No PVID to fall back to on ${noPvid.join(', ')}: not in a bridge that filters VLANs` : null,
    retrans: !/^\d+$/.test(f.retrans) || Number(f.retrans) < 1 || Number(f.retrans) > 3600 ? '1 to 3600 seconds' : null,
    reauth: f.reauth.trim() && (!/^\d+$/.test(f.reauth) || Number(f.reauth) < 60 || Number(f.reauth) > 604800) ? '60 seconds to 7 days, or empty for never' : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  const servers = () => picked.map((p) => bodyFor(p, f));
  const toggle = (p: string) => setPicked(picked.includes(p) ? picked.filter((x) => x !== p) : freePorts.filter((x) => x === p || picked.includes(x)));
  const err = (e: string | null) => e && <span className="block text-[11.5px] text-red-600 dark:text-red-400 mt-0.5">{e}</span>;
  const label = (text: string) => <span className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">{text}</span>;

  const fallback = (k: FallbackKey, text: string, help: string) => (
    <label className="block">
      {label(text)}
      <div className="flex gap-2">
        <select className="input w-full" value={k === 'guest' && f.mac ? 'none' : f[k].mode} disabled={k === 'guest' && f.mac} aria-label={text}
          onChange={(e) => setF({ ...f, [k]: { mode: e.target.value as FallbackMode, vlan: f[k].vlan } })}>
          <option value="none">{k === 'guest' && f.mac ? 'Not with MAC authentication' : 'None: blocked'}</option>
          <option value="pvid">Each port’s PVID</option>
          <option value="vlan">Another VLAN</option>
        </select>
        {f[k].mode === 'vlan' && !(k === 'guest' && f.mac) && (
          <input className="input w-20" inputMode="numeric" aria-label={`${text} ID`} value={f[k].vlan} placeholder="VLAN"
            onChange={(e) => setF({ ...f, [k]: { mode: 'vlan', vlan: e.target.value } })} />
        )}
      </div>
      {err(errors[k]) || <span className="block text-[11px] text-gray-400 dark:text-slate-500 mt-0.5">{help}</span>}
    </label>
  );

  return (
    <div className="p-4 border-t border-gray-100 dark:border-slate-700 space-y-3">
      <p className="text-sm text-gray-600 dark:text-slate-300">
        The same settings on every port you pick. A fallback set to the port&apos;s PVID uses each port&apos;s own PVID, and
        moves with it when you change the PVID in MikroMan.
      </p>
      <div>
        <div className="flex flex-wrap items-center gap-2 mb-1">
          {label(`Ports (${picked.length} of ${freePorts.length} picked)`)}
          <button type="button" className="text-xs underline text-blue-600 dark:text-blue-400" onClick={() => setPicked(freePorts)}>All</button>
          <button type="button" className="text-xs underline text-blue-600 dark:text-blue-400" disabled={withPvid.length === 0}
            onClick={() => setPicked(withPvid)}>Those with a PVID ({withPvid.length})</button>
          <button type="button" className="text-xs underline text-blue-600 dark:text-blue-400" onClick={() => setPicked([])}>None</button>
        </div>
        {freePorts.length === 0 ? <p className="text-sm text-gray-400">Every port already has 802.1X.</p> : (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-1 max-h-64 overflow-y-auto">
            {freePorts.map((p) => {
              const pv = usablePvid(portPvid(p));
              return (
                <label key={p} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={picked.includes(p)} onChange={() => toggle(p)} />
                  <span className="font-mono">{p}</span>
                  <span className="text-[11px] text-gray-400 dark:text-slate-500">{pv != null ? `PVID ${pv}` : 'no PVID'}</span>
                </label>
              );
            })}
          </div>
        )}
        {err(errors.ports)}
        {errors.pvid && (
          <p className="text-[11.5px] text-red-600 dark:text-red-400 mt-1">
            {errors.pvid}.{' '}
            <button type="button" className="underline" onClick={() => setPicked(picked.filter((p) => !noPvid.includes(p)))}>Leave them out</button>
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          {label('Methods')}
          <div className="flex gap-3 text-sm pt-1.5">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.dot1x} onChange={(e) => setF({ ...f, dot1x: e.target.checked })} />802.1X</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.mac} onChange={(e) => setF({ ...f, mac: e.target.checked })} />MAC address</label>
          </div>
          {err(errors.types)}
        </div>
        <label className="block">
          {label('Retry every (seconds)')}
          <input className="input w-full" inputMode="numeric" value={f.retrans} onChange={(e) => setF({ ...f, retrans: e.target.value })} />
          {err(errors.retrans)}
        </label>
        <label className="block">
          {label('Re-authenticate every (seconds)')}
          <input className="input w-full" inputMode="numeric" value={f.reauth} placeholder="Never" onChange={(e) => setF({ ...f, reauth: e.target.value })} />
          {err(errors.reauth)}
        </label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {fallback('guest', 'Guest VLAN', f.mac ? 'MAC authentication covers devices without 802.1X' : 'For devices that don’t do 802.1X')}
        {fallback('reject', 'Reject VLAN', 'When RADIUS says no, as for a MAC it doesn’t know')}
        {fallback('fail', 'Server down VLAN', 'When RADIUS doesn’t answer')}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {f.mac && (
          <label className="block">
            {label('MAC authentication sends')}
            <select className="input w-full" value={f.macMode} onChange={(e) => setF({ ...f, macMode: e.target.value })}>
              <option value="mac-as-username">MAC as the username</option>
              <option value="mac-as-username-and-password">MAC as username and password</option>
            </select>
          </label>
        )}
        <label className="block">
          {label('Comment')}
          <input className="input w-full" maxLength={255} value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300"><input type="checkbox" checked={f.accounting} onChange={(e) => setF({ ...f, accounting: e.target.checked })} />Send RADIUS accounting</label>
      <p className="text-xs text-amber-700 dark:text-amber-400">
        Each port passes nothing until a device authenticates or lands in a fallback VLAN. If the port this device is
        managed through is picked, Change Guard asks first and arms auto-revert.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary flex items-center gap-1.5" disabled={invalid || busy} onClick={() => onSave(servers())}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}{picked.length === 1 ? 'Add 1 port' : `Add ${picked.length} ports`}
        </button>
        <ReviewChangesButton deviceName={deviceName} disabled={invalid || busy} applyLabel="Add"
          request={() => request(servers())} onApply={() => onSave(servers())} />
        <button type="button" className="text-sm text-gray-500 hover:underline" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
