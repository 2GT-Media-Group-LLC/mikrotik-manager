import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import clsx from 'clsx';
import type { FloorPlanFloor, FloorPlanPin, FloorPinKind, SatelliteTilesView } from '../../services/api';
import { toMapPoint, fromMapPoint } from '../../utils/floorCoords';
import { escapeHtml } from '../../utils/escapeHtml';
import './floorMap.css';

/** Something to put on the floor, from the list beside it. */
export interface PlaceItem { kind: FloorPinKind; ref: number | string | null; name: string }
/** The drag-and-drop type an item from the list carries. */
export const FLOOR_DRAG_TYPE = 'application/x-mtm-floor-item';

const STATUS_TEXT: Record<string, string> = { online: 'Online', offline: 'Offline', unknown: 'Status unknown' };

function pinHtml(pin: FloorPlanPin, selected: boolean): string {
  if (pin.kind === 'label') {
    return `<div class="fp-label${selected ? ' fp-selected' : ''}">${escapeHtml(pin.name)}</div>`;
  }
  return `<div class="fp-pin fp-${pin.kind} fp-${pin.status ?? 'none'}${selected ? ' fp-selected' : ''}">`
    + `<span class="fp-dot"></span><span class="fp-name">${escapeHtml(pin.name)}</span></div>`;
}

function pinTooltip(pin: FloorPlanPin): string {
  const lines = [pin.name, pin.detail, pin.status ? STATUS_TEXT[pin.status] : null].filter(Boolean) as string[];
  return lines.map(escapeHtml).join('<br>');
}

interface Props {
  floor: FloorPlanFloor;
  /** Where a satellite floor with no saved view opens. */
  fallbackCenter: { lat: number; lng: number } | null;
  satellite: SatelliteTilesView | null;
  /** The uploaded plan, as an object URL. */
  imageUrl: string | null;
  pins: FloorPlanPin[];
  editing: boolean;
  /** Picked in the list: the next click on the floor places it. */
  armed: PlaceItem | null;
  selectedPinId: number | null;
  onPlace: (item: PlaceItem, x: number, y: number) => void;
  onMove: (pin: FloorPlanPin, x: number, y: number) => void;
  onPinClick: (pin: FloorPlanPin) => void;
  onMapReady?: (map: L.Map | null) => void;
}

/**
 * One floor drawn with Leaflet: an uploaded plan in its own pixels, or
 * satellite tiles, with the pins on it. While editing, pins drag, items from
 * the list drop onto it, and a picked item lands where the floor is clicked.
 */
export default function FloorMap(props: Props) {
  const { floor, satellite, imageUrl, pins, editing, armed, selectedPinId } = props;
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  // The map that's live now. In the render that replaces the map, the pin
  // effect still holds the old one, already removed: it must leave it alone.
  const live = useRef<L.Map | null>(null);
  const markers = useRef(new Map<number, { marker: L.Marker; html: string; draggable: boolean }>());
  const dragging = useRef(new Set<number>());
  // The latest props for Leaflet's handlers, which are bound once.
  const latest = useRef(props);
  latest.current = props;
  const size = floor.image ? { width: floor.image.width, height: floor.image.height } : null;

  // The map itself: made again only when the floor or its picture changes.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let m: L.Map;
    // A plan shown whole is refitted when the map changes size (the list
    // opening beside it); one the reader has zoomed into is left alone.
    let refit: (() => void) | null = null;
    if (floor.kind === 'image') {
      if (!imageUrl || !size) return;
      m = L.map(el, { crs: L.CRS.Simple, minZoom: -6, maxZoom: 4, zoomSnap: 0.25, zoomDelta: 0.5, attributionControl: false });
      const bounds = L.latLngBounds([0, 0], [size.height, size.width]);
      L.imageOverlay(imageUrl, bounds).addTo(m);
      m.fitBounds(bounds);
      let fitZoom = m.getZoom();
      m.setMinZoom(fitZoom - 1);
      m.setMaxBounds(bounds.pad(0.25));
      refit = () => {
        if (Math.abs(m.getZoom() - fitZoom) > 0.01) return;
        m.fitBounds(bounds, { animate: false });
        fitZoom = m.getZoom();
        m.setMinZoom(fitZoom - 1);
      };
    } else {
      if (!satellite) return;
      m = L.map(el, { maxZoom: satellite.maxZoom, zoomSnap: 0.5 });
      L.tileLayer(satellite.url, { attribution: satellite.attribution, maxNativeZoom: satellite.maxNativeZoom, maxZoom: satellite.maxZoom }).addTo(m);
      const c = floor.center ?? props.fallbackCenter;
      m.setView(c ? [c.lat, c.lng] : [20, 0], floor.center ? floor.zoom ?? 18 : c ? 17 : 2);
    }
    m.on('click', (e: L.LeafletMouseEvent) => {
      const p = latest.current;
      if (!p.editing || !p.armed) return;
      const at = fromMapPoint(p.floor.kind, e.latlng.lat, e.latlng.lng, size);
      p.onPlace(p.armed, at.x, at.y);
    });
    const resize = new ResizeObserver(() => { m.invalidateSize(); refit?.(); });
    resize.observe(el);
    const made = markers.current;
    live.current = m;
    setMap(m);
    latest.current.onMapReady?.(m);
    return () => {
      resize.disconnect();
      made.clear();
      live.current = null;
      setMap(null);
      latest.current.onMapReady?.(null);
      m.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floor.id, floor.kind, imageUrl, size?.width, size?.height, satellite?.url]);

  // The pins: added, moved, redrawn and removed in place, so a refresh keeps
  // the reader's pan and zoom, and a pin being dragged isn't pulled back.
  useEffect(() => {
    if (!map || live.current !== map) return;
    const seen = new Set<number>();
    for (const pin of pins) {
      seen.add(pin.id);
      const at = toMapPoint(floor.kind, pin.x, pin.y, size);
      const html = pinHtml(pin, pin.id === selectedPinId);
      const have = markers.current.get(pin.id);
      if (have) {
        if (!dragging.current.has(pin.id)) have.marker.setLatLng(at);
        if (have.html !== html) { have.marker.setIcon(L.divIcon({ className: 'fp-icon', html, iconSize: [0, 0] })); have.html = html; }
        if (have.draggable !== editing) {
          if (editing) have.marker.dragging?.enable(); else have.marker.dragging?.disable();
          have.draggable = editing;
        }
        have.marker.setTooltipContent(pinTooltip(pin));
        continue;
      }
      const marker = L.marker(at, {
        icon: L.divIcon({ className: 'fp-icon', html, iconSize: [0, 0] }),
        draggable: editing, keyboard: true, title: pin.name, riseOnHover: true,
      }).addTo(map);
      marker.bindTooltip(pinTooltip(pin), { direction: 'top', offset: [0, -8] });
      marker.on('click', () => {
        const cur = latest.current.pins.find((p) => p.id === pin.id);
        if (cur) latest.current.onPinClick(cur);
      });
      marker.on('dragstart', () => { dragging.current.add(pin.id); });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        const p = latest.current;
        const cur = p.pins.find((x) => x.id === pin.id);
        const pos = fromMapPoint(p.floor.kind, ll.lat, ll.lng, size);
        // Kept on the plan: a pin dragged off it goes back to its edge.
        marker.setLatLng(toMapPoint(p.floor.kind, pos.x, pos.y, size));
        dragging.current.delete(pin.id);
        if (cur) p.onMove(cur, pos.x, pos.y);
      });
      markers.current.set(pin.id, { marker, html, draggable: editing });
    }
    for (const [id, m] of markers.current) {
      if (!seen.has(id)) { m.marker.remove(); markers.current.delete(id); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, pins, editing, selectedPinId]);

  // Dropped from the list beside the floor.
  const onDrop = (e: React.DragEvent) => {
    const raw = e.dataTransfer.getData(FLOOR_DRAG_TYPE);
    if (!raw || !map || !editing) return;
    e.preventDefault();
    let item: PlaceItem;
    try { item = JSON.parse(raw) as PlaceItem; } catch { return; }
    const ll = map.mouseEventToLatLng(e.nativeEvent);
    const at = fromMapPoint(floor.kind, ll.lat, ll.lng, size);
    props.onPlace(item, at.x, at.y);
  };

  // Leaflet adds its own classes to the inner element, so React must never set
  // its className again: the classes that change go on the outer one.
  return (
    <div
      className={clsx('h-[68vh] min-h-[420px] w-full', editing && armed && 'fp-armed')}
      onDragOver={(e) => { if (editing && e.dataTransfer.types.includes(FLOOR_DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
      onDrop={onDrop}
    >
      <div ref={box} className="floor-map h-full w-full rounded-lg" aria-label={`${floor.name} floor plan`} />
    </div>
  );
}
