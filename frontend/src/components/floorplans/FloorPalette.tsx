import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { Search, Tag, Trash2, X } from 'lucide-react';
import type { FloorPlanFloor, FloorPlanPin, FloorPlansView } from '../../services/api';
import type { ExternalTopologyNode } from '../../types';
import { FLOOR_DRAG_TYPE, type PlaceItem } from './FloorMap';
import { roleLabel } from '../../utils/snmpDevices';

interface Entry extends PlaceItem { key: string; detail: string | null; status: string | null; floorId: number | null }

const STATUS_DOT: Record<string, string> = {
  online: 'bg-green-600', offline: 'bg-red-600', unknown: 'bg-amber-500',
};

/**
 * What can go on the floor, beside it while placing: the site's devices,
 * gateways, topology nodes and the neighbours discovery saw, and a label. Drag
 * one onto the floor, or pick it and click where it goes. Something already
 * on another floor moves here.
 */
export default function FloorPalette({ available, neighbours, floors, floorId, pins, armed, onArm, selected, onRemove, onRenameLabel }: {
  available: NonNullable<FloorPlansView['available']>;
  neighbours: ExternalTopologyNode[] | undefined;
  floors: FloorPlanFloor[];
  floorId: number;
  pins: FloorPlanPin[];
  armed: PlaceItem | null;
  onArm: (item: PlaceItem | null) => void;
  selected: FloorPlanPin | null;
  onRemove: (pin: FloorPlanPin) => void;
  onRenameLabel: (pin: FloorPlanPin, name: string) => void;
}) {
  const [q, setQ] = useState('');
  const [label, setLabel] = useState('');
  const [rename, setRename] = useState<{ id: number; text: string } | null>(null);
  const floorName = (id: number | null) => floors.find((f) => f.id === id)?.name ?? null;

  const groups = useMemo(() => {
    const devices: Entry[] = available.devices.map((d) => ({
      key: `d${d.id}`, kind: 'device', ref: d.id, name: d.name, detail: d.detail || null, status: d.status, floorId: d.floor_id,
    }));
    const gateways: Entry[] = available.gateways.map((g) => ({
      key: `g${g.address}`, kind: 'gateway', ref: g.address, name: g.name,
      detail: [roleLabel(g.role), g.name !== g.address ? g.address : null].filter(Boolean).join(' · '), status: null, floorId: g.floor_id,
    }));
    const nodes: Entry[] = available.nodes.map((n) => ({
      key: `n${n.id}`, kind: 'node', ref: n.id, name: n.name, detail: n.kind, status: null, floorId: n.floor_id,
    }));
    const externals: Entry[] = (neighbours ?? []).map((n) => ({
      key: `e${n.id}`, kind: 'external', ref: n.id, name: n.name || n.address || n.mac || n.id,
      detail: [n.platform, n.address].filter(Boolean).join(' · ') || null, status: null,
      floorId: available.externals_placed[n.id.toLowerCase()] ?? null,
    }));
    // A placed neighbour that discovery no longer sees is still listed, so it can be removed.
    for (const p of pins) {
      if (p.kind === 'external' && !externals.some((e) => e.ref === p.ref)) {
        externals.push({ key: `e${p.ref}`, kind: 'external', ref: p.ref, name: p.name, detail: 'Not seen by discovery now', status: null, floorId: p.floor_id });
      }
    }
    return [
      { title: 'Devices', items: devices },
      { title: 'SNMP devices', items: gateways },
      { title: 'Topology nodes', items: nodes },
      { title: 'Neighbours', items: externals, loading: neighbours === undefined },
    ];
  }, [available, neighbours, pins]);

  const needle = q.trim().toLowerCase();
  const match = (e: Entry) => !needle || [e.name, e.detail].some((v) => v?.toLowerCase().includes(needle));
  const pinFor = (e: Entry) => pins.find((p) => p.kind === e.kind && String(p.ref).toLowerCase() === String(e.ref).toLowerCase());

  const row = (e: Entry) => {
    const isArmed = armed?.kind === e.kind && armed.ref === e.ref;
    const here = e.floorId === floorId;
    const item: PlaceItem = { kind: e.kind, ref: e.ref, name: e.name };
    return (
      <li key={e.key}>
        <div
          draggable
          onDragStart={(ev) => { ev.dataTransfer.setData(FLOOR_DRAG_TYPE, JSON.stringify(item)); ev.dataTransfer.effectAllowed = 'move'; }}
          onClick={() => onArm(isArmed ? null : item)}
          role="button" tabIndex={0} aria-pressed={isArmed}
          onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onArm(isArmed ? null : item); } }}
          title={here ? 'On this floor: drag it or pick it to move it' : 'Drag onto the floor, or pick it and click where it goes'}
          className={clsx('group flex items-center gap-2 px-3 py-1.5 cursor-grab rounded-md text-sm',
            isArmed ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-slate-700/50')}>
          <span className={clsx('w-2.5 h-2.5 flex-shrink-0', e.kind === 'device' ? 'rounded-full' : 'rounded-sm',
            e.status ? STATUS_DOT[e.status] ?? 'bg-slate-400' : 'bg-slate-400')} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{e.name}</span>
            {(e.detail || e.floorId) && (
              <span className={clsx('block truncate text-[11px]', isArmed ? 'text-blue-100' : 'text-gray-400 dark:text-slate-500')}>
                {here ? 'On this floor' : e.floorId ? `On ${floorName(e.floorId)}` : e.detail}
              </span>
            )}
          </span>
          {here && !isArmed && (() => {
            const pin = pinFor(e);
            return pin ? (
              <button type="button" onClick={(ev) => { ev.stopPropagation(); onRemove(pin); }}
                className="p-1 rounded text-gray-400 hover:text-red-600 opacity-0 group-hover:opacity-100 focus:opacity-100" title="Take it off the floor">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            ) : null;
          })()}
        </div>
      </li>
    );
  };

  return (
    <aside className="card flex flex-col min-h-0 lg:h-[68vh] lg:min-h-[420px]">
      {selected && (
        <div className="p-3 border-b border-gray-200 dark:border-slate-700 space-y-2 bg-blue-50/60 dark:bg-blue-900/10">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-gray-700 dark:text-slate-200 truncate flex-1">Selected: {selected.name}</span>
          </div>
          {selected.kind === 'label' && (
            rename?.id === selected.id ? (
              <form className="flex gap-1" onSubmit={(ev) => { ev.preventDefault(); if (rename.text.trim()) { onRenameLabel(selected, rename.text.trim()); setRename(null); } }}>
                <input className="input text-xs py-1 flex-1" value={rename.text} maxLength={100} autoFocus onChange={(ev) => setRename({ id: selected.id, text: ev.target.value })} />
                <button type="submit" className="btn-primary text-xs py-1 px-2">Save</button>
              </form>
            ) : (
              <button type="button" className="text-xs text-blue-600 dark:text-blue-400 hover:underline" onClick={() => setRename({ id: selected.id, text: selected.name })}>Edit text</button>
            )
          )}
          <button type="button" onClick={() => onRemove(selected)} className="btn-secondary text-xs py-1 w-full inline-flex items-center justify-center gap-1">
            <Trash2 className="w-3.5 h-3.5" />Take off the floor
          </button>
        </div>
      )}
      <div className="p-3 border-b border-gray-200 dark:border-slate-700 space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input className="input text-xs py-1.5 pl-8" placeholder="Find a device or neighbour…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); const t = label.trim(); if (t) onArm({ kind: 'label', ref: null, name: t }); }}>
          <input className="input text-xs py-1 flex-1" placeholder="Label, e.g. IDF closet" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
          <button type="submit" disabled={!label.trim()} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1" title="Pick, then click where it goes">
            <Tag className="w-3.5 h-3.5" />Place
          </button>
        </form>
        {armed && (
          <div className="flex items-center gap-2 text-xs text-blue-700 dark:text-blue-300">
            <span className="flex-1 truncate">Click the floor to place <b>{armed.name}</b>.</span>
            <button type="button" onClick={() => onArm(null)} className="p-0.5" title="Cancel"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
        {groups.map((g) => {
          const items = g.items.filter(match);
          if (!items.length && !g.loading) return needle ? null : (
            <div key={g.title}>
              <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-slate-500">{g.title}</div>
              <div className="px-3 text-xs text-gray-400 dark:text-slate-500">None in this site.</div>
            </div>
          );
          return (
            <div key={g.title}>
              <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-slate-500">{g.title}</div>
              {g.loading && !items.length ? <div className="px-3 text-xs text-gray-400">Loading…</div> : <ul>{items.map(row)}</ul>}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
