import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, AlertCircle, RefreshCw, Pencil, Check, X, Network, Copy } from 'lucide-react';
import { devicesApi } from '../../services/api';
import type { Vlan, SwitchPort } from '../../types';
import clsx from 'clsx';
import { useCanWrite } from '../../hooks/useCanWrite';
import CopyVlanModal from './CopyVlanModal';
import { LockoutVerdictDialog, lockoutVerdictOf, type LockoutVerdict } from '../ChangeGuardDialog';
import ReviewChangesButton from '../common/ReviewChangesButton';
import L3HwCard from './L3HwCard';
import SwitchVlanCard from './SwitchVlanCard';
import { invalidateDevice } from '../../utils/invalidateDevice';
import VlanInterfacesCard from './VlanInterfacesCard';
import { bondMembers } from '../../utils/bondColors';
import { dynamicVlanSource } from '../../utils/bridgeVlanSource';

interface PortForm {
  tagged_ports: string;
  untagged_ports: string;
  mvrp_forbidden: string;
}

const splitPorts = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

/** A bridge VLAN's MVRP forbidden ports (#449), from the RouterOS row(s) as read. */
function forbiddenOf(vlan: Vlan): string[] {
  const c = vlan.config_json;
  const rows = Array.isArray(c) ? c : c ? [c] : [];
  return [...new Set(rows.flatMap((r) => splitPorts(r['mvrp-forbidden'] || '')))];
}

export default function VlansTab({ deviceId, deviceName, onGoToPorts }: {
  deviceId: number;
  deviceName?: string;
  onGoToPorts?: (bridgeName: string) => void;
}) {
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  // A predicted lockout comes back as 409 with a verdict; hold it plus the retry
  // that re-sends the same change with confirm_lockout once the user accepts.
  const [lockout, setLockout] = useState<{ verdict: LockoutVerdict; retry: () => void } | null>(null);

  const { data: vlans = [], isLoading, isFetching } = useQuery({
    queryKey: ['vlans', deviceId],
    queryFn: () => devicesApi.getVlans(deviceId).then((r) => r.data),
    refetchInterval: 60_000,
  });

  const { data: portsData } = useQuery({
    queryKey: ['ports', deviceId],
    queryFn: () => devicesApi.getPorts(deviceId).then((r) => r.data),
  });
  const ports: SwitchPort[] = portsData?.ports ?? [];
  // A bond member isn't a bridge port: its VLANs go on the bond, and the server
  // refuses a member here. Said before saving, naming the bond.
  const bondOf = bondMembers(ports);
  const memberNote = (f: { tagged_ports: string; untagged_ports: string }): string | null => {
    const hit = [...splitPorts(f.tagged_ports), ...splitPorts(f.untagged_ports)].find((p) => bondOf.has(p));
    return hit ? `${hit} is a member of bond ${bondOf.get(hit)}. Use ${bondOf.get(hit)} instead.` : null;
  };
  // Older switch chips keep VLANs in their own table (#278). There, bridge VLAN
  // filtering moves switching to the CPU, so the nudge to turn it on is wrong.
  const { data: switchVlans } = useQuery({
    queryKey: ['switch-vlans', deviceId],
    queryFn: () => devicesApi.getSwitchVlans(deviceId).then((r) => r.data),
    staleTime: 60_000,
    retry: false,
  });
  const chipVlans = !!switchVlans?.supported;
  // /interface/vlan entries (#309); same query as the card, so one read.
  const { data: vlanInterfaces = [] } = useQuery({
    queryKey: ['vlan-interfaces', deviceId],
    queryFn: () => devicesApi.getVlanInterfaces(deviceId).then((r) => r.data),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  });

  // Find bridges where vlan-filtering is not enabled (stored as 'yes' from RouterOS or 'true' after toggle)
  const bridgesWithoutFiltering = ports.filter(
    (p) => p.type === 'bridge' && p.config_json?.['vlan-filtering'] !== 'yes' && p.config_json?.['vlan-filtering'] !== 'true'
  );

  // Refresh reads interfaces and VLANs from the device (a scoped sync), then
  // reloads the tab. The bridge VLAN table and ports are stored by the poller,
  // so a plain reload showed the same rows until the next slow poll. Viewers
  // can't start a sync and get the reload.
  const refresh = useMutation({
    meta: { inlineError: true },
    mutationFn: async () => { if (canWrite) await devicesApi.sync(deviceId, 'vlans'); },
    onSettled: () => invalidateDevice(queryClient, deviceId),
  });

  // ── Copy VLAN modal ──
  const [showCopyModal, setShowCopyModal] = useState(false);

  // ── Add form ──
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ vlan_id: '', bridge: '', tagged_ports: '', untagged_ports: '', mvrp_forbidden: '' });
  const [addError, setAddError] = useState('');

  // ── Edit form ──
  const [editingVlan, setEditingVlan] = useState<Vlan | null>(null);
  const [editForm, setEditForm] = useState<PortForm>({ tagged_ports: '', untagged_ports: '', mvrp_forbidden: '' });
  const [editError, setEditError] = useState('');

  // ── Delete error ──
  const [deleteError, setDeleteError] = useState('');

  // Every bridge on the device, not just those that already have VLANs: a bridge
  // with none could never get its first one (outside review U14).
  // Forbidden ports only mean something on a bridge running MVRP (#449).
  const mvrpOn = (bridge?: string) => {
    const v = ports.find((p) => p.type === 'bridge' && p.name === bridge)?.config_json?.['mvrp'];
    return v === 'true' || v === 'yes';
  };
  const anyForbidden = (vlans as Vlan[]).some((v) => forbiddenOf(v).length > 0);

  const bridgeOptions = [...new Set([
    ...ports.filter((p) => p.type === 'bridge').map((p) => p.name),
    ...(vlans as Vlan[]).map((v) => v.bridge),
  ].filter(Boolean))];

  // ── Mutations ──
  const addRequest = (confirm: boolean) => {
    const tagged = splitPorts(addForm.tagged_ports);
    const untagged = splitPorts(addForm.untagged_ports);
    const forbidden = mvrpOn(addForm.bridge) ? splitPorts(addForm.mvrp_forbidden) : [];
    return devicesApi.addVlan(deviceId, {
      bridge: addForm.bridge,
      vlan_id: parseInt(addForm.vlan_id, 10),
      tagged_ports: tagged,
      untagged_ports: untagged,
      ...(forbidden.length ? { mvrp_forbidden: forbidden } : {}),
      ...(confirm ? { confirm_lockout: true } : {}),
    });
  };
  const addMutation = useMutation({
    mutationFn: addRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vlans', deviceId] });
      setAddForm({ vlan_id: '', bridge: bridgeOptions[0] || '', tagged_ports: '', untagged_ports: '', mvrp_forbidden: '' });
      setShowAdd(false);
      setAddError('');
      setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ verdict, retry: () => addMutation.mutate(true) }); return; }
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setAddError(msg || 'Failed to add VLAN');
    },
  });

  const showEditForbidden = !!editingVlan && (mvrpOn(editingVlan.bridge) || forbiddenOf(editingVlan).length > 0);
  const updateRequest = (confirm: boolean) => {
    if (!editingVlan) throw new Error('No VLAN selected');
    const tagged = splitPorts(editForm.tagged_ports);
    const untagged = splitPorts(editForm.untagged_ports);
    return devicesApi.updateVlan(deviceId, editingVlan.id, {
      tagged_ports: tagged,
      untagged_ports: untagged,
      // Sent only when the field is shown; otherwise the entry keeps what it has.
      ...(showEditForbidden ? { mvrp_forbidden: splitPorts(editForm.mvrp_forbidden) } : {}),
      ...(confirm ? { confirm_lockout: true } : {}),
    });
  };
  const updateMutation = useMutation({
    mutationFn: updateRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vlans', deviceId] });
      setEditingVlan(null);
      setEditError('');
      setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) { setLockout({ verdict, retry: () => updateMutation.mutate(true) }); return; }
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setEditError(msg || 'Failed to update VLAN');
    },
  });

  const submitAdd = () => {
    // A whole number from 1 to 4094; parseInt read "10.5" as VLAN 10 (U14).
    const id = addForm.vlan_id.trim();
    if (!/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 4094) {
      setAddError('VLAN ID must be a whole number from 1 to 4094.');
      return;
    }
    if (!addForm.bridge) { setAddError('Choose a bridge.'); return; }
    addMutation.mutate(false);
  };

  const deleteMutation = useMutation({
    mutationFn: ({ vlanDbId, confirm = false }: { vlanDbId: number; confirm?: boolean }) =>
      devicesApi.deleteVlan(deviceId, vlanDbId, confirm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vlans', deviceId] });
      setDeleteError('');
      setLockout(null);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => deleteMutation.mutate({ vlanDbId: vars.vlanDbId, confirm: true }) });
        return;
      }
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setDeleteError(msg || 'Failed to delete VLAN');
    },
  });

  const openEdit = (vlan: Vlan) => {
    setEditingVlan(vlan);
    setEditError('');
    setShowAdd(false);
    setEditForm({
      tagged_ports: (vlan.tagged_ports ?? []).join(', '),
      untagged_ports: (vlan.untagged_ports ?? []).join(', '),
      mvrp_forbidden: forbiddenOf(vlan).join(', '),
    });
  };

  if (isLoading) return <div className="text-center py-8 text-gray-400">Loading...</div>;

  return (
    <div className="space-y-4">
      {/* Routing between VLANs in hardware or on the CPU (#254) */}
      <L3HwCard deviceId={deviceId} />

      {/* VLANs in the switch chip's own table (#278) */}
      {chipVlans && switchVlans && <SwitchVlanCard view={switchVlans} deviceId={deviceId} />}

      {/* VLAN Filtering warning */}
      {bridgesWithoutFiltering.length > 0 && !chipVlans && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/20 px-4 py-3">
          <Network className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <div className="flex-1 text-sm text-amber-800 dark:text-amber-300">
            <span className="font-semibold">VLAN Filtering is not enabled</span> on the Bridge interface
            {bridgesWithoutFiltering.length > 1
              ? ` (${bridgesWithoutFiltering.map((b) => b.name).join(', ')})`
              : ` (${bridgesWithoutFiltering[0].name})`}.
            {' '}VLAN functionality is disabled — tagging and untagging rules will not be enforced.{' '}
            {onGoToPorts && (
              <button
                onClick={() => onGoToPorts(bridgesWithoutFiltering[0].name)}
                className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200 transition-colors"
              >
                Enable VLAN Filtering on the Bridge interface →
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bridge VLANs beside the switch chip's table (#593) */}
      {chipVlans && canWrite && (
        <p className="text-xs text-gray-500 dark:text-slate-400">
          Bridge VLANs below are switched by the CPU on this device, not the switch chip, and only take effect with
          VLAN filtering on the bridge. They suit low traffic; for VLANs at full speed use the switch chip&apos;s table above.
        </p>
      )}

      {/* Toolbar */}
      <div className="flex items-center justify-between">
        <div>
          {deleteError && (
            <span className="text-sm text-red-500 flex items-center gap-1">
              <AlertCircle className="w-4 h-4" />{deleteError}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => refresh.mutate()}
            disabled={isFetching || refresh.isPending}
            className="btn-secondary flex items-center gap-2 text-sm"
            title={canWrite ? 'Read interfaces and VLANs from the device now' : 'Reload'}
          >
            <RefreshCw className={clsx('w-3.5 h-3.5', (isFetching || refresh.isPending) && 'animate-spin')} />
            Refresh
          </button>
          {/* Any device with a bridge (#662): routers and APs use bridge VLANs too. On a switch-chip
              device they're still allowed: they're switched by the CPU (#593). */}
          {canWrite && (
            <button
              onClick={() => setShowCopyModal(true)}
              className="btn-secondary flex items-center gap-2 text-sm"
              title="Copy bridge VLANs, with their names, from another device"
            >
              <Copy className="w-4 h-4" />
              Copy Bridge VLANs
            </button>
          )}
          {canWrite && (
            <button
              onClick={() => {
                setShowAdd(!showAdd);
                setEditingVlan(null);
                setAddError('');
                setAddForm({ vlan_id: '', bridge: bridgeOptions[0] || '', tagged_ports: '', untagged_ports: '', mvrp_forbidden: '' });
              }}
              className="btn-primary flex items-center gap-2 text-sm"
            >
              <Plus className="w-4 h-4" />
              Add VLAN
            </button>
          )}
        </div>
      </div>

      {/* Add VLAN form */}
      {canWrite && showAdd && (
        <div className="card p-4 space-y-3">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">New Bridge VLAN</h4>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="label">VLAN ID (1–4094)</label>
              <input
                type="number"
                className="input"
                value={addForm.vlan_id}
                onChange={(e) => setAddForm((f) => ({ ...f, vlan_id: e.target.value }))}
                min={1} max={4094}
                placeholder="10"
              />
            </div>
            <div>
              <label className="label">Bridge</label>
              {bridgeOptions.length > 0 ? (
                <select
                  className="input"
                  value={addForm.bridge}
                  onChange={(e) => setAddForm((f) => ({ ...f, bridge: e.target.value }))}
                >
                  {bridgeOptions.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              ) : (
                <input
                  className="input font-mono"
                  value={addForm.bridge}
                  onChange={(e) => setAddForm((f) => ({ ...f, bridge: e.target.value }))}
                  placeholder="bridge1"
                />
              )}
            </div>
            <div>
              <label className="label">Tagged Ports</label>
              <input
                className="input font-mono"
                value={addForm.tagged_ports}
                onChange={(e) => setAddForm((f) => ({ ...f, tagged_ports: e.target.value }))}
                placeholder="ether1, ether2"
              />
              <p className="text-xs text-gray-400 mt-1">Comma-separated</p>
            </div>
            <div>
              <label className="label">Untagged Ports</label>
              <input
                className="input font-mono"
                value={addForm.untagged_ports}
                onChange={(e) => setAddForm((f) => ({ ...f, untagged_ports: e.target.value }))}
                placeholder="ether3"
              />
              <p className="text-xs text-gray-400 mt-1">Comma-separated</p>
            </div>
            {mvrpOn(addForm.bridge) && (
            <div>
              <label className="label">MVRP Forbidden Ports</label>
              <input
                className="input font-mono"
                value={addForm.mvrp_forbidden}
                onChange={(e) => setAddForm((f) => ({ ...f, mvrp_forbidden: e.target.value }))}
                placeholder="ether5"
              />
              <p className="text-xs text-gray-400 mt-1">Ports that never register or declare this VLAN through MVRP. RouterOS 7.15 or later.</p>
            </div>
            )}
          </div>
          {(addError || memberNote(addForm)) && (
            <div className="flex items-center gap-2 text-sm text-red-500">
              <AlertCircle className="w-4 h-4" /> {memberNote(addForm) ?? addError}
            </div>
          )}
          <div className="flex gap-2">
            <button
              onClick={submitAdd}
              disabled={!addForm.vlan_id || !addForm.bridge || addMutation.isPending || !!memberNote(addForm)}
              className="btn-primary flex items-center gap-2 text-sm"
            >
              {addMutation.isPending && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              Add VLAN
            </button>
            <ReviewChangesButton request={() => addRequest(false)} onApply={submitAdd} applyLabel="Add VLAN"
              deviceName={deviceName} disabled={!addForm.vlan_id || !addForm.bridge || addMutation.isPending || !!memberNote(addForm)} />
            <button onClick={() => setShowAdd(false)} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      )}

      {/* Edit VLAN panel */}
      {canWrite && editingVlan && (
        <div className="card p-4 space-y-3 border-blue-300 dark:border-blue-600 border-2">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
              Edit VLAN{' '}
              <span className="font-mono text-blue-600 dark:text-blue-400">{editingVlan.vlan_id}</span>
              {editingVlan.bridge && (
                <span className="text-gray-400 dark:text-slate-500 font-normal"> on {editingVlan.bridge}</span>
              )}
            </h4>
            <button onClick={() => setEditingVlan(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-slate-300">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Tagged Ports</label>
              <input
                className="input font-mono"
                value={editForm.tagged_ports}
                onChange={(e) => setEditForm((f) => ({ ...f, tagged_ports: e.target.value }))}
                placeholder="ether1, ether2"
                autoFocus
              />
              <p className="text-xs text-gray-400 mt-1">Comma-separated interface names</p>
            </div>
            <div>
              <label className="label">Untagged Ports</label>
              <input
                className="input font-mono"
                value={editForm.untagged_ports}
                onChange={(e) => setEditForm((f) => ({ ...f, untagged_ports: e.target.value }))}
                placeholder="ether3"
              />
              <p className="text-xs text-gray-400 mt-1">Comma-separated interface names</p>
            </div>
            {showEditForbidden && (
            <div>
              <label className="label">MVRP Forbidden Ports</label>
              <input
                className="input font-mono"
                value={editForm.mvrp_forbidden}
                onChange={(e) => setEditForm((f) => ({ ...f, mvrp_forbidden: e.target.value }))}
                placeholder="ether5"
              />
              <p className="text-xs text-gray-400 mt-1">Ports that never register or declare this VLAN through MVRP. RouterOS 7.15 or later.</p>
            </div>
            )}
          </div>

          {(editError || memberNote(editForm)) && (
            <div className="flex items-center gap-2 text-sm text-red-500">
              <AlertCircle className="w-4 h-4" /> {memberNote(editForm) ?? editError}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={() => updateMutation.mutate(false)}
              disabled={updateMutation.isPending || !!memberNote(editForm)}
              className="btn-primary flex items-center gap-2 text-sm"
            >
              {updateMutation.isPending
                ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                : <Check className="w-3.5 h-3.5" />}
              Save Changes
            </button>
            <ReviewChangesButton request={() => updateRequest(false)} onApply={() => updateMutation.mutate(false)}
              applyLabel="Save changes" deviceName={deviceName} disabled={updateMutation.isPending || !!memberNote(editForm)} />
            <button onClick={() => setEditingVlan(null)} className="btn-secondary text-sm">Cancel</button>
          </div>
        </div>
      )}

      {showCopyModal && (
        <CopyVlanModal
          deviceId={deviceId}
          deviceName={deviceName ?? `Device ${deviceId}`}
          onClose={() => {
            setShowCopyModal(false);
            queryClient.invalidateQueries({ queryKey: ['vlans', deviceId] });
          }}
        />
      )}

      {/* VLANs table */}
      <div className="card overflow-hidden">
        {(vlans as Vlan[]).length === 0 ? (
          <div className="text-center py-8 text-gray-400 dark:text-slate-500">
            {chipVlans
              ? 'No bridge VLANs. On this switch chip, VLANs are set in the switch chip table above.'
              : vlanInterfaces.length > 0
                ? 'No bridge VLANs. This device’s VLANs are VLAN interfaces, listed below.'
                : 'No VLANs configured on this device, or device not synced yet.'}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-700/50">
                <th className="table-header px-4 py-2.5 text-left">VLAN ID</th>
                <th className="table-header px-4 py-2.5 text-left">Name</th>
                <th className="table-header px-4 py-2.5 text-left">Bridge</th>
                <th className="table-header px-4 py-2.5 text-left">Tagged Ports</th>
                <th className="table-header px-4 py-2.5 text-left">Untagged Ports</th>
                {anyForbidden && <th className="table-header px-4 py-2.5 text-left">MVRP Forbidden</th>}
                {canWrite && <th className="table-header px-4 py-2.5 w-16" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-700 table-zebra">
              {(vlans as Vlan[]).map((vlan) => { const dyn = dynamicVlanSource(vlan); return (
                <tr
                  key={vlan.id}
                  className={clsx(
                    'hover:bg-gray-50 dark:hover:bg-slate-700/30',
                    editingVlan?.id === vlan.id && 'bg-blue-50 dark:bg-blue-900/10'
                  )}
                >
                  <td className="px-4 py-2.5 font-mono font-bold text-blue-600 dark:text-blue-400">
                    {vlan.vlan_id}
                  </td>
                  <td className="px-4 py-2.5 font-medium text-gray-900 dark:text-white">
                    {vlan.name || `VLAN ${vlan.vlan_id}`}
                    {dyn && (
                      <span
                        className="ml-2 px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 text-xs font-normal"
                        title={dyn.only
                          ? `RouterOS added this VLAN (${dyn.label}). It goes away when nothing needs it.`
                          : `RouterOS also added ports to this VLAN dynamically (${dyn.label}).`}
                      >
                        {dyn.only ? 'Dynamic' : '+ dynamic'} · {dyn.label}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-gray-500 dark:text-slate-400">
                    {vlan.bridge || '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {(vlan.tagged_ports ?? []).map((p) => (
                        <span key={p} className="px-1.5 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 text-xs rounded font-mono">
                          {p}
                        </span>
                      ))}
                      {!(vlan.tagged_ports?.length) && '—'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {(vlan.untagged_ports ?? []).map((p) => (
                        <span key={p} className="px-1.5 py-0.5 bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300 text-xs rounded font-mono">
                          {p}
                        </span>
                      ))}
                      {!(vlan.untagged_ports?.length) && '—'}
                    </div>
                  </td>
                  {anyForbidden && (
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {forbiddenOf(vlan).map((p) => (
                          <span key={p} className="px-1.5 py-0.5 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 text-xs rounded font-mono">
                            {p}
                          </span>
                        ))}
                        {forbiddenOf(vlan).length === 0 && '—'}
                      </div>
                    </td>
                  )}
                  {canWrite && (
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => openEdit(vlan)}
                          className={clsx(
                            'p-1 rounded transition-colors',
                            editingVlan?.id === vlan.id
                              ? 'text-blue-500 bg-blue-100 dark:bg-blue-900/30'
                              : 'text-gray-400 hover:text-blue-500 hover:bg-gray-100 dark:hover:bg-slate-700'
                          )}
                          title="Edit VLAN"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            if (confirm(`Remove VLAN ${vlan.vlan_id} from ${vlan.bridge}?`)) {
                              deleteMutation.mutate({ vlanDbId: vlan.id });
                            }
                          }}
                          disabled={deleteMutation.isPending}
                          className="p-1 rounded text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors"
                          title="Delete VLAN"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ); })}
            </tbody>
          </table>
        )}
      </div>

      {/* /interface/vlan entries: router-on-a-stick VLANs (#309) */}
      <VlanInterfacesCard deviceId={deviceId} deviceName={deviceName} />

      {lockout && (
        <LockoutVerdictDialog
          deviceId={deviceId}
          verdict={lockout.verdict}
          confirmPhrase={deviceName || 'confirm'}
          pending={addMutation.isPending || updateMutation.isPending || deleteMutation.isPending}
          onConfirm={lockout.retry}
          onCancel={() => setLockout(null)}
        />
      )}
    </div>
  );
}
