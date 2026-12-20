import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { devicesApi } from '../../services/api';
import type { Interface, IpAddress } from '../../types';
import { templatesFor } from '../../utils/ospfTemplate';

const dApi = devicesApi as typeof devicesApi & {
  addOspfTemplate: (id: number, d: Record<string, unknown>) => Promise<unknown>;
};

type Row = Record<string, string>;
const errMsg = (err: unknown) => (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Operation failed';
const IPV4_HOST = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/32$/;

/**
 * The router's loopback (#659): its addresses, a /32 to add as a stable
 * router ID and an address that stays up while any link does, and a passive
 * OSPF template to advertise it.
 */
export default function OspfLoopback({ deviceId, templates, areas, canWrite, onError }: {
  deviceId: number; templates: Row[]; areas: Row[]; canWrite: boolean; onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const { data: interfaces, isLoading: ifLoading } = useQuery({
    queryKey: ['interfaces', deviceId],
    queryFn: () => devicesApi.getInterfaces(deviceId).then((r) => r.data as Interface[]),
  });
  const { data: addresses = [], isLoading: ipLoading } = useQuery({
    queryKey: ['ip-addresses', deviceId],
    queryFn: () => devicesApi.getIpAddresses(deviceId).then((r) => r.data as IpAddress[]),
  });
  const [address, setAddress] = useState('');
  const [area, setArea] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['ip-addresses', deviceId] });
    qc.invalidateQueries({ queryKey: ['routing-ospf', deviceId] });
  };
  const add = useMutation({
    mutationFn: () => devicesApi.addIpAddress(deviceId, { address: address.trim(), interface: 'lo' }),
    onSuccess: () => { setAddress(''); refresh(); onError(''); },
    onError: (e) => onError(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => devicesApi.removeIpAddress(deviceId, id),
    onSuccess: refresh, onError: (e) => onError(errMsg(e)),
  });
  const areaNames = areas.map((a) => a['name']).filter(Boolean);
  const chosenArea = area || (areaNames.length === 1 ? areaNames[0] : '');
  const advertise = useMutation({
    mutationFn: () => dApi.addOspfTemplate(deviceId, { area: chosenArea, interfaces: ['lo'], passive: true, comment: 'loopback' }),
    onSuccess: () => { refresh(); onError(''); },
    onError: (e) => onError(errMsg(e)),
  });

  if (ifLoading || ipLoading) return null;
  const hasLo = (interfaces ?? []).some((i) => i.name === 'lo' && i.type === 'loopback');
  const mine = addresses.filter((a) => a.interface === 'lo');
  const advertised = templatesFor(templates, 'lo');
  const addressProblem = address.trim() && !IPV4_HOST.test(address.trim()) ? 'A loopback address is one host: an IPv4 address with /32, such as 10.255.0.1/32.' : null;

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Loopback</h3>
      {!hasLo ? (
        <p className="text-xs text-gray-500 dark:text-slate-400">
          This router has no loopback interface (<span className="font-mono">lo</span>). Newer RouterOS 7 versions have one built in;
          on older ones an empty bridge does the same job, with its address added on the <strong>IP Addresses</strong> card.
        </p>
      ) : (
        <div className="card p-4 space-y-3">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            An address on <span className="font-mono">lo</span> stays up while any link does, so it makes a stable router ID and management address.
          </p>
          {mine.length === 0 ? <p className="text-sm text-gray-400 dark:text-slate-500">No address on the loopback yet.</p> : (
            <ul className="space-y-1">
              {mine.map((a) => (
                <li key={a['.id']} className="flex items-center gap-2 text-sm">
                  <span className="font-mono text-gray-900 dark:text-white">{a.address}</span>
                  {a.disabled === 'true' && <span className="text-xs text-gray-400">disabled</span>}
                  {canWrite && (
                    <button onClick={() => { if (confirm(`Remove ${a.address} from the loopback?`)) remove.mutate(a['.id']); }}
                      className="p-1 text-gray-400 hover:text-red-500" title="Remove" aria-label={`Remove ${a.address}`}><Trash2 className="w-3.5 h-3.5" /></button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canWrite && (
            <div className="flex items-center gap-2 flex-wrap">
              <input className="input font-mono w-56" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="10.255.0.1/32" aria-label="Loopback address" />
              <button onClick={() => add.mutate()} disabled={!address.trim() || !!addressProblem || add.isPending} className="btn-secondary text-sm flex items-center gap-1.5">
                {add.isPending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} Add Address
              </button>
            </div>
          )}
          {addressProblem && <p className="text-xs text-red-600 dark:text-red-400">{addressProblem}</p>}
          {mine.length > 0 && (advertised.length > 0 ? (
            <p className="text-xs text-gray-500 dark:text-slate-400">Advertised in OSPF, area {advertised.map((t) => t['area']).join(', ')}.</p>
          ) : canWrite && (
            <div className="flex items-center gap-2 flex-wrap text-sm">
              <span className="text-gray-600 dark:text-slate-300">Not in OSPF yet.</span>
              {areaNames.length > 1 && (
                <select className="input py-1 w-40" value={area} onChange={(e) => setArea(e.target.value)} aria-label="Area to advertise the loopback in">
                  <option value="">Choose the area…</option>
                  {areaNames.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              )}
              <button onClick={() => advertise.mutate()} disabled={!chosenArea || advertise.isPending}
                title={areaNames.length === 0 ? 'Add an area first' : 'Adds a passive interface template for lo'}
                className="btn-secondary text-sm flex items-center gap-1.5">
                {advertise.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />} Advertise It
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
