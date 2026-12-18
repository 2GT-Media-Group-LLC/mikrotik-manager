import { useState } from 'react';
import clsx from 'clsx';
import { X } from 'lucide-react';
import AddDeviceModal from '../devices/AddDeviceModal';
import SnmpDeviceForm, { useSnmpSites } from './SnmpDeviceForm';
import UnifiConsoleForm from '../unifi/UnifiConsoleForm';
import type { ClientIpSourceInput } from '../../services/api';

/**
 * Add Device (#607): a MikroTik, managed over its API, another make's device
 * read over SNMP, or a UniFi console, which brings all its devices (1.2).
 * The MikroTik form is the usual one.
 */
export default function AddAnyDeviceModal({ onClose, onSuccess, initialKind = 'mikrotik', snmpInitial }: {
  onClose: () => void;
  onSuccess: () => void;
  initialKind?: 'mikrotik' | 'snmp' | 'unifi';
  /** The SNMP form's starting name, address and role: a discovered neighbour's (#607). */
  snmpInitial?: Partial<Pick<ClientIpSourceInput, 'name' | 'address' | 'role'>>;
}) {
  const [kind, setKind] = useState<'mikrotik' | 'snmp' | 'unifi'>(initialKind);
  const sites = useSnmpSites();
  const tab = (k: typeof kind, label: string) => (
    <button type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
      className={clsx('px-3 py-1.5 rounded-md text-[13px] font-medium', kind === k ? 'bg-[var(--surface-3)] text-ink' : 'text-ink-3 hover:text-ink')}>
      {label}
    </button>
  );
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="card w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Add Device</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 pt-4">
          <div role="tablist" aria-label="Kind of device" className="inline-flex gap-1 rounded-lg border border-line p-0.5">
            {tab('mikrotik', 'MikroTik')}
            {tab('snmp', 'SNMP device')}
            {tab('unifi', 'UniFi console')}
          </div>
          <p className="mt-2 text-xs text-ink-3">
            {kind === 'mikrotik'
              ? 'Managed over its API: everything MikroTik Manager does.'
              : kind === 'snmp'
                ? 'Another make, read over SNMP (read-only): monitored, on the map and floor plans, and listed with your devices.'
                : 'A UniFi console and every device it has adopted, read over its own API: monitored, on the map, listed with your devices, with their clients.'}
          </p>
        </div>
        {kind === 'mikrotik' ? (
          <AddDeviceModal embedded onClose={onClose} onSuccess={onSuccess} />
        ) : (
          <div className="p-5">
            {sites.length === 0
              ? <p className="text-sm text-ink-3">Adding {kind === 'snmp' ? 'an SNMP device' : 'a UniFi console'} needs the admin role on a site.</p>
              : kind === 'snmp'
                ? <SnmpDeviceForm sites={sites} initial={snmpInitial} onDone={onSuccess} onCancel={onClose} />
                : <UnifiConsoleForm sites={sites} onDone={onSuccess} onCancel={onClose} />}
          </div>
        )}
      </div>
    </div>
  );
}
