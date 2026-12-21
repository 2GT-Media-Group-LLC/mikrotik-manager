import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Tag, Trash2, X } from 'lucide-react';
import { devicesApi, portTagsApi, type PortTag } from '../../services/api';
import { useIsSiteScoped } from '../../hooks/useCanWrite';

type Want = 'on' | 'off' | 'mixed';

function errText(e: unknown): string {
  return (e as { response?: { data?: { error?: string } } })?.response?.data?.error || 'That didn’t work';
}

/**
 * Tags on the chosen ports (#590). Each tag is ticked when every chosen port
 * has it, half-ticked when some do; only tags you change are saved. Tags are
 * shared by the whole fleet and kept in the manager, never on the router.
 */
export default function PortTagsModal({ deviceId, ports, onClose }: { deviceId: number; ports: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  // Recoloring or deleting a tag changes it on every site: fleet accounts only.
  const shared = !useIsSiteScoped();
  const { data: catalogue } = useQuery({ queryKey: ['port-tags'], queryFn: () => portTagsApi.list().then((r) => r.data) });
  const { data: device } = useQuery({ queryKey: ['port-tags', deviceId], queryFn: () => devicesApi.getPortTags(deviceId).then((r) => r.data) });
  const tags = catalogue?.tags ?? [];
  const palette = catalogue?.palette ?? [];

  // What the chosen ports have now, per tag.
  const now = useMemo(() => {
    const m = new Map<number, Want>();
    for (const t of tags) {
      const n = ports.filter((p) => device?.ports[p]?.includes(t.id)).length;
      m.set(t.id, n === 0 ? 'off' : n === ports.length ? 'on' : 'mixed');
    }
    return m;
  }, [tags, device, ports]);
  const [want, setWant] = useState<Record<number, Want>>({});
  const stateOf = (id: number): Want => want[id] ?? now.get(id) ?? 'off';
  const add = tags.filter((t) => stateOf(t.id) === 'on' && now.get(t.id) !== 'on').map((t) => t.id);
  const remove = tags.filter((t) => stateOf(t.id) === 'off' && now.get(t.id) !== 'off').map((t) => t.id);

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('');
  const [err, setErr] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['port-tags'] });
  };

  const save = useMutation({
    mutationFn: () => devicesApi.setPortTags(deviceId, { ports, add, remove }),
    onSuccess: () => { refresh(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const create = useMutation({
    mutationFn: () => portTagsApi.create({ name: newName.trim(), ...(newColor ? { color: newColor } : {}) }),
    onSuccess: (r) => {
      setNewName(''); setNewColor(''); setErr('');
      // A new tag is meant for these ports: it starts ticked.
      setWant((w) => ({ ...w, [r.data.id]: 'on' }));
      refresh();
    },
    onError: (e) => setErr(errText(e)),
  });
  const recolor = useMutation({
    mutationFn: ({ id, color }: { id: number; color: string }) => portTagsApi.update(id, { color }),
    onSuccess: refresh, onError: (e) => setErr(errText(e)),
  });
  const drop = useMutation({
    mutationFn: (id: number) => portTagsApi.remove(id),
    onSuccess: refresh, onError: (e) => setErr(errText(e)),
  });

  const toggle = (t: PortTag) => setWant((w) => ({ ...w, [t.id]: stateOf(t.id) === 'on' ? 'off' : 'on' }));
  const what = ports.length === 1 ? ports[0] : `${ports.length} ports`;
  const busy = save.isPending || create.isPending || drop.isPending;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Port tags">
      <div className="card w-full max-w-md mx-4 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2"><Tag className="w-4 h-4" /> Tags on {what}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-3 overflow-y-auto">
          {tags.length === 0 && <p className="text-sm text-gray-500 dark:text-slate-400">No tags yet. Add one below.</p>}
          <ul className="space-y-1">
            {tags.map((t) => {
              const s = stateOf(t.id);
              return (
                <li key={t.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" id={`tag-${t.id}`} checked={s === 'on'}
                    ref={(el) => { if (el) el.indeterminate = s === 'mixed'; }} onChange={() => toggle(t)} />
                  {shared
                    ? <input type="color" aria-label={`Color of ${t.name}`} value={t.color} className="w-6 h-6 p-0 border-0 bg-transparent cursor-pointer"
                        onChange={(e) => recolor.mutate({ id: t.id, color: e.target.value })} />
                    : <span aria-hidden className="w-4 h-4 mx-1 rounded-full" style={{ background: t.color }} />}
                  <label htmlFor={`tag-${t.id}`} className="flex-1 text-gray-800 dark:text-slate-200">{t.name}</label>
                  <span className="text-xs text-gray-400 dark:text-slate-500" title={`On ${t.ports} port${t.ports === 1 ? '' : 's'} ${shared ? 'across all devices' : 'on the devices you can see'}`}>{t.ports} in use</span>
                  {shared && <button type="button" aria-label={`Delete tag ${t.name}`} title="Delete this tag everywhere" disabled={busy}
                    onClick={() => { if (confirm(`Delete the tag ${t.name}? It comes off all ${t.ports} port${t.ports === 1 ? '' : 's'} that have it, on every device.`)) drop.mutate(t.id); }}
                    className="p-1 text-gray-400 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>}
                </li>
              );
            })}
          </ul>
          <form className="flex items-center gap-2 pt-2 border-t border-gray-100 dark:border-slate-800"
            onSubmit={(e) => { e.preventDefault(); if (newName.trim()) create.mutate(); }}>
            <div className="flex gap-1" role="group" aria-label="New tag color">
              {palette.slice(0, 6).map((c) => (
                <button key={c} type="button" aria-label={`Color ${c}`} aria-pressed={newColor === c} onClick={() => setNewColor(c)}
                  className="w-5 h-5 rounded-full" style={{ background: c, outline: newColor === c ? '2px solid currentColor' : undefined, outlineOffset: 1 }} />
              ))}
            </div>
            <input className="input text-sm py-1 flex-1" placeholder="New tag" aria-label="New tag name" maxLength={40}
              value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" disabled={busy || !newName.trim()} className="btn-secondary text-xs py-1.5 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add</button>
          </form>
          <p className="text-xs text-gray-500 dark:text-slate-400">
            Tags are kept in MikroMan and shared by every device; nothing is sent to the router. Set
            <strong> Port colors</strong> above the faceplate to <strong>Tags</strong> to see them.
          </p>
          {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-gray-200 dark:border-slate-700">
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button type="button" disabled={busy || (add.length === 0 && remove.length === 0)} onClick={() => save.mutate()} className="btn-primary">Save</button>
        </div>
      </div>
    </div>
  );
}
