import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { monitorsApi, topologyApi } from '../../services/api';
import type { TopologyNode } from '../../types';
import { apiErrorMessage } from '../../utils/apiError';
import { monitorChanged, monitorForm, monitorFormError, type MonitorForm } from '../../utils/pingMonitor';
import MonitorFields from '../monitoring/MonitorFields';
import MonitorStatus from '../monitoring/MonitorStatus';
import { monitorKey } from '../../hooks/useMonitor';
import { NODE_KINDS } from './nodes';

// ─── Node editor ─────────────────────────────────────────────────────────────

export default function NodeEditor({ node, onClose, onSaved }: { node: TopologyNode | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(node?.name ?? '');
  const [kind, setKind] = useState(node?.kind ?? 'modem');
  const [address, setAddress] = useState(node?.address ?? '');
  const [notes, setNotes] = useState(node?.notes ?? '');
  const [error, setError] = useState('');
  const qc = useQueryClient();
  // Ping monitoring (#708) has its own settings on the server, saved after the node.
  const current = useQuery({
    queryKey: monitorKey({ node: node?.id ?? 0 }, '24h'), queryFn: () => monitorsApi.get({ node: node!.id }).then((r) => r.data), enabled: !!node,
  });
  const [edited, setEdited] = useState<MonitorForm | null>(null);
  const was = current.data?.monitor ?? null;
  const ping = edited ?? monitorForm(was);
  const pingError = monitorFormError(ping);
  // A new node that was made, though its monitoring wasn't saved: trying again changes that one.
  const [madeId, setMadeId] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const body = { name, kind, address: address.trim() || null, notes: notes || null };
      let id = node?.id ?? madeId;
      if (id == null) { id = (await topologyApi.createNode(body)).data.id; setMadeId(id); }
      else await topologyApi.updateNode(id, body);
      if (edited && monitorChanged(edited, was)) {
        await monitorsApi.save({ node: id }, { enabled: edited.enabled, interval_sec: edited.intervalSec, ...(edited.enabled ? { fail_threshold: Number(edited.failThreshold) } : {}) })
          .catch((e) => { onSaved(); throw new Error(`The node is saved, but not its monitoring: ${apiErrorMessage(e)}`); });
      }
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['monitors'] }); onSaved(); onClose(); },
    onError: (e: unknown) => setError(apiErrorMessage(e)),
  });
  const del = useMutation({
    mutationFn: () => topologyApi.deleteNode(node!.id),
    onSuccess: () => { onSaved(); onClose(); },
  });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md mx-4 p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-gray-900 dark:text-white">{node ? 'Edit Node' : 'Add a Node'}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <p className="text-xs text-gray-500 dark:text-slate-400">
          Something on your network the manager doesn&apos;t manage: the ISP modem, a server, an unmanaged switch.
          Connect it to a device with Connect Mode.
        </p>
        <div>
          <label className="label">Name *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. ISP fibre ONT" autoFocus maxLength={100} />
        </div>
        <div>
          <label className="label">Type</label>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
            {NODE_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Address (optional)</label>
          <input className="input font-mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.254" maxLength={255} />
        </div>
        <div>
          <label className="label">Notes (optional)</label>
          <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </div>
        <div className="border-t border-line-soft pt-3 space-y-2">
          <MonitorFields form={ping} onChange={setEdited} disabled={!!node && current.isLoading} />
          {ping.enabled && !address.trim() && <p className="text-xs text-amber-700 dark:text-amber-400">Give the node an address, or there&apos;s nothing to ping.</p>}
          {was?.enabled && <MonitorStatus subject={{ node: node!.id }} />}
        </div>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {/* Stays in view when the history makes the form taller than the screen. */}
        <div className="sticky -bottom-5 -mx-5 !-mb-5 px-5 py-3 rounded-b-[inherit] bg-[var(--surface)] border-t border-line-soft flex items-center gap-2">
          {node && (
            <button className="text-sm text-red-600 hover:underline mr-auto" disabled={del.isPending}
              onClick={() => { if (window.confirm(`Delete ${node.name} and its links?`)) del.mutate(); }}>
              Delete node
            </button>
          )}
          <button className="btn-secondary text-sm ml-auto" onClick={onClose}>Cancel</button>
          <button className="btn-primary text-sm" disabled={!name.trim() || !!pingError || save.isPending} onClick={() => save.mutate()}>
            {node ? 'Save' : 'Add node'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Main page component ──────────────────────────────────────────────────────

