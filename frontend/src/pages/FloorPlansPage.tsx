import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type L from 'leaflet';
import clsx from 'clsx';
import {
  AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, Crosshair, ImageUp, Layers, Map as MapIcon, MapPinned, Pencil, Plus, Trash2, X,
} from 'lucide-react';
import { floorPlansApi, topologyApi, type FloorPlanFloor, type FloorPlanPin, type FloorPlansView } from '../services/api';
import { apiErrorMessage } from '../utils/apiError';
import FloorMap, { type PlaceItem } from '../components/floorplans/FloorMap';
import FloorPalette from '../components/floorplans/FloorPalette';

const MAX_PLAN_BYTES = 20 * 1024 * 1024;
const PLAN_TYPES = ['image/png', 'image/jpeg'];

/** Why a picked file can't be a plan, or null. */
function planProblem(file: File): string | null {
  if (!PLAN_TYPES.includes(file.type)) return 'The plan must be a PNG or JPEG.';
  if (file.size > MAX_PLAN_BYTES) return 'The plan is too big: 20 MB at most.';
  return null;
}

/**
 * The floor's plan as an object URL, fetched with the session (an <img> can't
 * send it). The URL lives in the query cache and is let go when the cache
 * drops it (useReleasePlans), not on unmount, which StrictMode does twice.
 */
function usePlanUrl(floor: FloorPlanFloor | undefined): { url: string | null; error: boolean } {
  const image = floor?.kind === 'image' ? floor.image : null;
  const q = useQuery({
    queryKey: ['floor-image', floor?.id, image?.version],
    queryFn: () => floorPlansApi.image(floor!.id, image!.version).then((r) => URL.createObjectURL(r.data)),
    enabled: !!image,
    staleTime: Infinity,
  });
  return { url: image ? q.data ?? null : null, error: q.isError };
}

/** Frees a plan's object URL once the query cache forgets it. */
function useReleasePlans() {
  const qc = useQueryClient();
  useEffect(() => qc.getQueryCache().subscribe((event) => {
    if (event.type === 'removed' && event.query.queryKey[0] === 'floor-image' && typeof event.query.state.data === 'string') {
      URL.revokeObjectURL(event.query.state.data);
    }
  }), [qc]);
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md mx-4 max-h-[92vh] overflow-y-auto" role="dialog" aria-label={title}>
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{title}</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A new floor: an uploaded plan, or a satellite view when imagery is set up. */
function AddFloorDialog({ data, siteId, onClose, onAdded }: { data: FloorPlansView; siteId: number; onClose: () => void; onAdded: (id: number) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'image' | 'satellite'>('image');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const satelliteOff = !data.maps_enabled
    ? 'Maps are off in Local-Only Mode.'
    : !data.satellite ? 'Satellite imagery isn’t set up. An admin can add a provider key under Settings → General.' : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('Give the floor a name.'); return; }
    if (file && planProblem(file)) { setError(planProblem(file)!); return; }
    setBusy(true); setError('');
    try {
      const { data: made } = await floorPlansApi.create(siteId, name.trim(), kind);
      if (kind === 'image' && file) {
        try { await floorPlansApi.uploadImage(made.id, file); } catch (err) {
          setError(`The floor was made, but the plan didn’t upload: ${apiErrorMessage(err)}`);
          onAdded(made.id);
          setBusy(false);
          return;
        }
      }
      onAdded(made.id);
      onClose();
    } catch (err) {
      setError(apiErrorMessage(err, 'The floor couldn’t be made.'));
    } finally {
      setBusy(false);
    }
  };

  const choice = (k: 'image' | 'satellite', title: string, text: string, disabled: string | null, Icon: typeof MapIcon) => (
    <button type="button" disabled={!!disabled} onClick={() => setKind(k)} aria-pressed={kind === k}
      className={clsx('flex-1 text-left rounded-lg border p-3 transition-colors',
        kind === k ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20' : 'border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800',
        disabled && 'opacity-50 cursor-not-allowed')}>
      <Icon className="w-4 h-4 text-blue-500 mb-1" />
      <div className="text-sm font-medium text-gray-900 dark:text-white">{title}</div>
      <div className="text-xs text-gray-500 dark:text-slate-400">{disabled ?? text}</div>
    </button>
  );

  return (
    <Modal title="New Floor" onClose={onClose}>
      <form className="p-5 space-y-4" onSubmit={submit}>
        <div>
          <label className="label" htmlFor="floor-name">Name</label>
          <input id="floor-name" className="input" value={name} maxLength={100} autoFocus placeholder="Ground floor" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex gap-2">
          {choice('image', 'Uploaded plan', 'A PNG or JPEG of the floor plan, up to 20 MB.', null, ImageUp)}
          {choice('satellite', 'Satellite view', 'Place things on the satellite map, for a campus or outdoor gear.', satelliteOff, MapIcon)}
        </div>
        {kind === 'image' && (
          <div>
            <label className="label" htmlFor="floor-plan">Plan</label>
            <input id="floor-plan" type="file" accept="image/png,image/jpeg" className="block w-full text-sm text-gray-600 dark:text-slate-300 file:mr-3 file:rounded-md file:border file:border-gray-300 dark:file:border-slate-600 file:bg-white dark:file:bg-slate-800 file:px-3 file:py-1 file:text-xs file:text-gray-700 dark:file:text-slate-200"
              onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setError(f ? planProblem(f) ?? '' : ''); }} />
            <p className="text-[11px] text-gray-400 dark:text-slate-500 mt-1">You can also upload it later.</p>
          </div>
        )}
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
          <button type="submit" disabled={busy} className="btn-primary">{busy ? 'Adding…' : 'Add floor'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Floor Plans for one site (Sites → a site): its floors, each an uploaded plan
 * or a satellite view, with its devices, gateways, nodes, neighbours and
 * labels placed where they are, and each device's live status.
 */
export default function FloorPlansPage() {
  const siteId = Number(useParams().siteId);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState<PlaceItem | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const mapRef = useRef<L.Map | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const key = ['floor-plans', siteId];

  const { data, isLoading, isError, error: loadError } = useQuery({
    queryKey: key,
    queryFn: () => floorPlansApi.get(siteId).then((r) => r.data),
    enabled: Number.isInteger(siteId) && siteId > 0,
    // Live status; not while placing, so a refresh doesn't fight a drag.
    refetchInterval: editing ? false : 30_000,
  });
  const floors = data?.floors ?? [];
  const floorParam = Number(params.get('floor'));
  const floor = floors.find((f) => f.id === floorParam) ?? floors[0];
  const pins = (data?.pins ?? []).filter((p) => p.floor_id === floor?.id);
  const selected = pins.find((p) => p.id === selectedPinId) ?? null;
  const plan = usePlanUrl(floor);
  useReleasePlans();
  const neighbours = useQuery({
    queryKey: ['floor-neighbours', siteId],
    queryFn: () => topologyApi.get(false, siteId).then((r) => r.data.externalNodes),
    enabled: editing && !!data?.can_write,
    staleTime: 60_000,
  });

  const pickFloor = (id: number) => {
    setParams((p) => { const n = new URLSearchParams(p); n.set('floor', String(id)); return n; }, { replace: true });
    setArmed(null); setSelectedPinId(null); setRenaming(null);
  };
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const fail = (e: unknown, fallback: string) => setError(apiErrorMessage(e, fallback));

  const place = useMutation({
    mutationFn: ({ item, x, y }: { item: PlaceItem; x: number; y: number }) =>
      floorPlansApi.place(floor!.id, { kind: item.kind, ref: item.ref, name: item.name, x, y }),
    onSuccess: (r) => { setArmed(null); setSelectedPinId(r.data.id); refresh(); },
    onError: (e) => fail(e, 'That couldn’t be placed.'),
  });
  const move = useMutation({
    mutationFn: ({ pin, x, y }: { pin: FloorPlanPin; x: number; y: number }) => floorPlansApi.movePin(pin.id, { x, y }),
    onMutate: ({ pin, x, y }) => {
      // Stays where it was dropped while the server agrees.
      qc.setQueryData<FloorPlansView>(key, (old) => old && { ...old, pins: old.pins.map((p) => (p.id === pin.id ? { ...p, x, y } : p)) });
    },
    onError: (e) => { fail(e, 'That couldn’t be moved.'); refresh(); },
  });
  const removePin = useMutation({
    mutationFn: (pin: FloorPlanPin) => floorPlansApi.removePin(pin.id),
    onSuccess: () => { setSelectedPinId(null); refresh(); },
    onError: (e) => fail(e, 'That couldn’t be taken off the floor.'),
  });
  const renameLabel = useMutation({
    mutationFn: ({ pin, name }: { pin: FloorPlanPin; name: string }) => floorPlansApi.movePin(pin.id, { name }),
    onSuccess: refresh,
    onError: (e) => fail(e, 'The label couldn’t be changed.'),
  });

  const renameFloor = async () => {
    if (!floor || renaming === null) return;
    if (!renaming.trim()) { setError('Give the floor a name.'); return; }
    try { await floorPlansApi.update(floor.id, { name: renaming.trim() }); setRenaming(null); refresh(); } catch (e) { fail(e, 'The floor couldn’t be renamed.'); }
  };
  const shift = async (dir: -1 | 1) => {
    if (!floor) return;
    const ids = floors.map((f) => f.id);
    const i = ids.indexOf(floor.id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { await floorPlansApi.reorder(siteId, ids); refresh(); } catch (e) { fail(e, 'The floors couldn’t be reordered.'); }
  };
  const deleteFloor = async () => {
    if (!floor) return;
    try {
      await floorPlansApi.remove(floor.id);
      setDeleting(false); setEditing(false);
      setParams({}, { replace: true });
      refresh();
    } catch (e) { fail(e, 'The floor couldn’t be deleted.'); }
  };
  const upload = async (file: File | undefined) => {
    if (!file || !floor) return;
    const problem = planProblem(file);
    if (problem) { setError(problem); return; }
    setUploading(true);
    try { await floorPlansApi.uploadImage(floor.id, file); refresh(); } catch (e) { fail(e, 'The plan couldn’t be uploaded.'); } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const saveView = async () => {
    const m = mapRef.current;
    if (!floor || !m) return;
    const c = m.getCenter();
    try {
      await floorPlansApi.update(floor.id, { center: { lat: c.lat, lng: c.lng }, zoom: m.getZoom() });
      setNote(`${floor.name} now opens at this view.`);
      refresh();
    } catch (e) { fail(e, 'The view couldn’t be saved.'); }
  };
  const openPin = (pin: FloorPlanPin) => {
    if (editing) { setSelectedPinId((cur) => (cur === pin.id ? null : pin.id)); return; }
    if (pin.kind === 'device' && pin.ref != null) navigate(`/devices/${pin.ref}`);
    else if (pin.kind === 'gateway') navigate(pin.ref ? `/snmp-devices/${encodeURIComponent(String(pin.ref))}` : '/devices');
    else if (pin.kind === 'node' || pin.kind === 'external') navigate('/topology');
  };
  // Escape drops a picked item, then the selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (armed) setArmed(null); else setSelectedPinId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [armed]);

  if (isError) {
    return (
      <div className="space-y-4">
        <Link to="/sites" className="inline-flex items-center gap-1 text-sm text-blue-600 dark:text-blue-400 hover:underline"><ArrowLeft className="w-4 h-4" />Sites</Link>
        <div className="card p-8 text-center text-sm text-gray-500 dark:text-slate-400">{apiErrorMessage(loadError, 'This site’s floor plans couldn’t be read.')}</div>
      </div>
    );
  }

  const counts = {
    online: pins.filter((p) => p.status === 'online').length,
    offline: pins.filter((p) => p.status === 'offline').length,
  };
  const canWrite = !!data?.can_write;
  const satelliteMissing = floor?.kind === 'satellite' && !data?.satellite;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <Link to="/sites" className="inline-flex items-center gap-1 text-xs text-gray-500 dark:text-slate-400 hover:text-blue-600"><ArrowLeft className="w-3.5 h-3.5" />Sites</Link>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Layers className="w-5 h-5 text-blue-500" />Floor Plans
            {data?.site && <span className="text-base font-normal text-gray-500 dark:text-slate-400">· {data.site.name}</span>}
          </h1>
          <p className="text-sm text-gray-500 dark:text-slate-400">Where this site’s gear is, on its floor plans or the satellite map, with live status.</p>
        </div>
        {canWrite && (
          <button onClick={() => setAdding(true)} className="btn-primary inline-flex items-center gap-1.5"><Plus className="w-4 h-4" />Add floor</button>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-50 dark:bg-red-950/40 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /><span className="flex-1">{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}
      {note && (
        <div role="status" className="flex items-start gap-2 px-3 py-2 rounded-lg bg-green-50 dark:bg-green-900/20 text-sm text-green-800 dark:text-green-300">
          <span className="flex-1">{note}</span><button onClick={() => setNote('')} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      {isLoading ? <div className="card h-96 animate-pulse" />
        : floors.length === 0 ? (
          <div className="card p-10 text-center space-y-3">
            <MapPinned className="w-10 h-10 mx-auto text-gray-300 dark:text-slate-600" />
            <h2 className="text-sm font-semibold text-gray-700 dark:text-slate-200">No floors yet</h2>
            <p className="text-sm text-gray-500 dark:text-slate-400 max-w-md mx-auto">
              Add a floor with a picture of its plan, or a satellite view, then place this site’s access points, switches and other gear where they really are.
            </p>
            {canWrite && <button onClick={() => setAdding(true)} className="btn-primary inline-flex items-center gap-1.5"><Plus className="w-4 h-4" />Add floor</button>}
          </div>
        ) : floor && (
          <>
            {/* Floors, then what can be done with the one open */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex gap-1 flex-wrap" role="tablist" aria-label="Floors">
                {floors.map((f) => (
                  <button key={f.id} role="tab" aria-selected={f.id === floor.id} onClick={() => pickFloor(f.id)}
                    className={clsx('px-3 py-1.5 rounded-lg text-sm font-medium inline-flex items-center gap-1.5',
                      f.id === floor.id ? 'bg-blue-600 text-white' : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700')}>
                    {f.kind === 'satellite' ? <MapIcon className="w-3.5 h-3.5" /> : <Layers className="w-3.5 h-3.5" />}{f.name}
                  </button>
                ))}
              </div>
              {canWrite && (
                <div className="ml-auto flex items-center gap-1 flex-wrap">
                  {renaming !== null ? (
                    <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); void renameFloor(); }}>
                      <input className="input text-sm py-1 w-44" value={renaming} maxLength={100} autoFocus onChange={(e) => setRenaming(e.target.value)} />
                      <button type="submit" className="btn-primary text-xs py-1">Save</button>
                      <button type="button" className="btn-secondary text-xs py-1" onClick={() => setRenaming(null)}>Cancel</button>
                    </form>
                  ) : (
                    <>
                      <button className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-30" title="Move left" disabled={floors[0]?.id === floor.id} onClick={() => void shift(-1)}><ChevronLeft className="w-4 h-4" /></button>
                      <button className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-30" title="Move right" disabled={floors[floors.length - 1]?.id === floor.id} onClick={() => void shift(1)}><ChevronRight className="w-4 h-4" /></button>
                      <button className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-slate-700" title="Rename" onClick={() => setRenaming(floor.name)}><Pencil className="w-4 h-4" /></button>
                      {floor.kind === 'image' && (
                        <button className="btn-secondary text-xs py-1 inline-flex items-center gap-1" disabled={uploading} onClick={() => fileRef.current?.click()}>
                          <ImageUp className="w-3.5 h-3.5" />{uploading ? 'Uploading…' : floor.image ? 'Replace plan' : 'Upload plan'}
                        </button>
                      )}
                      {floor.kind === 'satellite' && editing && !satelliteMissing && (
                        <button className="btn-secondary text-xs py-1 inline-flex items-center gap-1" onClick={() => void saveView()} title="Open this floor at the map's current position and zoom">
                          <Crosshair className="w-3.5 h-3.5" />Save this view
                        </button>
                      )}
                      <button className="p-1.5 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40" title="Delete floor" onClick={() => setDeleting(true)}><Trash2 className="w-4 h-4" /></button>
                      <button
                        className={clsx('text-xs py-1 inline-flex items-center gap-1', editing ? 'btn-primary' : 'btn-secondary')}
                        disabled={(floor.kind === 'image' && !floor.image) || satelliteMissing}
                        onClick={() => { setEditing((v) => !v); setArmed(null); setSelectedPinId(null); }}>
                        <MapPinned className="w-3.5 h-3.5" />{editing ? 'Done' : 'Place gear'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {canWrite && floor.kind === 'image' && (
              <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" aria-hidden="true" tabIndex={-1}
                onChange={(e) => void upload(e.target.files?.[0])} />
            )}

            {editing && floor.kind === 'satellite' && !floor.center && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Pan and zoom to the building, then <b>Save this view</b> so the floor always opens there.</p>
            )}

            <div className={clsx('grid gap-4', editing && 'lg:grid-cols-[minmax(0,1fr)_18rem]')}>
              <div className="card p-2 min-w-0">
                {floor.kind === 'image' && !floor.image ? (
                  <div className="h-[68vh] min-h-[420px] flex flex-col items-center justify-center gap-3 text-center text-sm text-gray-500 dark:text-slate-400">
                    <ImageUp className="w-10 h-10 text-gray-300 dark:text-slate-600" />
                    No plan uploaded for {floor.name} yet.
                    {canWrite && <button className="btn-primary text-sm" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? 'Uploading…' : 'Upload plan'}</button>}
                    <span className="text-xs text-gray-400 dark:text-slate-500">PNG or JPEG, up to 20 MB.</span>
                  </div>
                ) : satelliteMissing ? (
                  <div className="h-[68vh] min-h-[420px] flex items-center justify-center text-center text-sm text-gray-500 dark:text-slate-400 px-6">
                    {data?.maps_enabled === false
                      ? 'Maps are off in Local-Only Mode, so satellite floors can’t be shown.'
                      : <span>Satellite imagery isn’t set up. An admin can add a provider key under <Link to="/settings?tab=defaults" className="text-blue-600 dark:text-blue-400 hover:underline">Settings → General</Link>.</span>}
                  </div>
                ) : floor.kind === 'image' && !plan.url ? (
                  <div className="h-[68vh] min-h-[420px] flex items-center justify-center text-sm text-gray-400">{plan.error ? 'The plan couldn’t be loaded.' : 'Loading the plan…'}</div>
                ) : (
                  <FloorMap
                    key={floor.id}
                    floor={floor}
                    fallbackCenter={data?.site?.location ?? null}
                    satellite={data?.satellite ?? null}
                    imageUrl={plan.url}
                    pins={pins}
                    editing={editing}
                    armed={armed}
                    selectedPinId={selectedPinId}
                    onPlace={(item, x, y) => place.mutate({ item, x, y })}
                    onMove={(pin, x, y) => move.mutate({ pin, x, y })}
                    onPinClick={openPin}
                    onMapReady={(m) => { mapRef.current = m; }}
                  />
                )}
                <div className="flex items-center gap-4 flex-wrap px-2 pt-2 text-xs text-gray-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-green-600" />Online{counts.online ? ` (${counts.online})` : ''}</span>
                  <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-red-600" />Offline{counts.offline ? ` (${counts.offline})` : ''}</span>
                  <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" />Unknown</span>
                  <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rotate-45 rounded-sm bg-slate-500" />Not monitored</span>
                  <span className="ml-auto">{editing ? 'Drag pins to move them; click one to select it.' : 'Click a device to open it.'}</span>
                </div>
              </div>
              {editing && data?.available && (
                <FloorPalette
                  available={data.available}
                  neighbours={neighbours.data}
                  floors={floors}
                  floorId={floor.id}
                  pins={pins}
                  armed={armed}
                  onArm={setArmed}
                  selected={selected}
                  onRemove={(p) => removePin.mutate(p)}
                  onRenameLabel={(pin, name) => renameLabel.mutate({ pin, name })}
                />
              )}
            </div>
          </>
        )}

      {adding && data && (
        <AddFloorDialog data={data} siteId={siteId} onClose={() => setAdding(false)} onAdded={(id) => { refresh(); pickFloor(id); }} />
      )}
      {deleting && floor && (
        <Modal title={`Delete ${floor.name}?`} onClose={() => setDeleting(false)}>
          <div className="p-5 space-y-4">
            <p className="text-sm text-gray-600 dark:text-slate-300">
              {pins.length
                ? `The ${pins.length} thing${pins.length === 1 ? '' : 's'} placed on it come${pins.length === 1 ? 's' : ''} off the floor. The devices themselves aren’t changed.`
                : 'Nothing is placed on it.'}
              {floor.kind === 'image' && floor.image ? ' Its plan is deleted too.' : ''}
            </p>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setDeleting(false)}>Cancel</button>
              <button className="btn-danger" onClick={() => void deleteFloor()}>Delete floor</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
