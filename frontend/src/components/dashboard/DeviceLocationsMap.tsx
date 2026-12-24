import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { sitesApi } from '../../services/api';
import { useOsmMap } from '../../hooks/useOsmMap';
import type { Device } from '../../types';
import { escapeHtml } from '../../utils/escapeHtml';
import { siteMapView } from '../../utils/siteMapView';

/** What a pin on the dashboard map shows. */
interface DevicePin { name: string; status: string; lat: number; lng: number; address: string | null }

export default function DeviceLocationsMap({ devices }: { devices: Device[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Devices without their own location sit at their site's (#167).
  const mapped = useMemo(() =>
    devices.filter(d => d.effective_location?.lat != null && d.effective_location?.lng != null),
    [devices]
  );
  // When the devices on the map that have a site are all in one, and it has a
  // zoom of its own (#362), the map opens at that zoom, on the site's pin when
  // it has one, instead of fitting the devices. Devices without a site don't
  // stop it (Ron: a pin and a zoom should show wherever the site's devices do).
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 300_000 });
  const siteView = useMemo(() => siteMapView(mapped, sites), [mapped, sites]);

  // The device list comes again every 30 s and on every live status change,
  // as new objects with mostly the same content. The map is made once; the
  // pins are redrawn only when what they show changes, and the view is fitted
  // only when where they are changes, so a refresh doesn't reload the map or
  // undo the reader's pan and zoom.
  const pinsKey = JSON.stringify(mapped.map((d): DevicePin => ({
    name: d.name, status: d.status,
    lat: Number(d.effective_location!.lat), lng: Number(d.effective_location!.lng),
    address: d.effective_location?.address ?? null,
  })));
  const placesKey = JSON.stringify({
    at: mapped.map((d) => [Number(d.effective_location!.lat), Number(d.effective_location!.lng)]),
    siteView,
  });
  const map = useOsmMap(containerRef, mapped.length > 0);
  const fitted = useRef<{ map: L.Map; places: string } | null>(null);

  useEffect(() => {
    if (!map) return;
    const pins = JSON.parse(pinsKey) as DevicePin[];
    const layer = L.layerGroup().addTo(map);

    const groups = new Map<string, DevicePin[]>();
    for (const d of pins) {
      const key = `${d.lat.toFixed(6)},${d.lng.toFixed(6)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(d);
    }

    const markers: L.Layer[] = [];
    groups.forEach((groupDevices) => {
      const { lat, lng } = groupDevices[0];
      const count = groupDevices.length;
      const hasOffline = groupDevices.some(d => d.status === 'offline');
      const colorHex = hasOffline ? '#f08a8a' : '#c1f17e';

      const deviceRows = groupDevices.map(d => {
        const c = d.status === 'online' ? '#8de08a' : '#f08a8a';
        return `<b>${escapeHtml(d.name)}</b>&nbsp;<span style="color:${c};font-size:11px">● ${escapeHtml(d.status)}</span>`;
      }).join('<br/>');
      const addr = groupDevices[0].address;
      const address = addr
        ? `<br/><span style="color:#8a877e;font-size:11px">${escapeHtml(addr)}</span>`
        : '';
      const tooltipHtml = groupDevices.map(d =>
        `${d.status === 'online' ? '●' : '○'} ${escapeHtml(d.name)}`
      ).join('<br/>');

      let marker: L.Layer;
      if (count === 1) {
        marker = L.circleMarker([lat, lng], {
          radius: 9, color: '#fff', weight: 2, fillColor: colorHex, fillOpacity: 0.9,
        }).bindPopup(deviceRows + address).bindTooltip(tooltipHtml, { direction: 'top', offset: [0, -10] });
      } else {
        const size = count > 9 ? 32 : 28, half = size / 2;
        const icon = L.divIcon({
          className: '',
          html: `<div style="background:${colorHex};color:#0e0f12;border:2px solid #fff;border-radius:50%;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;box-shadow:0 0 0 4px ${colorHex}33,0 0 12px ${colorHex}88;cursor:pointer">${count}</div>`,
          iconSize: [size, size], iconAnchor: [half, half], popupAnchor: [0, -half],
        });
        marker = L.marker([lat, lng], { icon })
          .bindPopup(deviceRows + address).bindTooltip(tooltipHtml, { direction: 'top' });
      }
      marker.addTo(layer);
      markers.push(marker);
    });

    if (fitted.current?.map !== map || fitted.current.places !== placesKey) {
      fitted.current = { map, places: placesKey };
      const { siteView: view } = JSON.parse(placesKey) as { siteView: ReturnType<typeof siteMapView> };
      if (view) {
        map.setView(view.center ?? L.featureGroup(markers).getBounds().getCenter(), view.zoom);
      } else if (markers.length === 1) {
        map.setView([pins[0].lat, pins[0].lng], 13);
      } else {
        map.fitBounds(L.featureGroup(markers).getBounds(), { padding: [40, 40] });
      }
    }
    return () => { layer.remove(); };
  }, [map, pinsKey, placesKey]);

  if (mapped.length === 0) {
    return (
      <div className="flex items-center justify-center text-sm" style={{ height: 220, color: 'var(--ink-3)' }}>
        No locations yet. Add an address to a site, or to a device under Overview › Physical Details
      </div>
    );
  }
  return <div ref={containerRef} style={{ height: 300, width: '100%', borderRadius: 8 }} />;
}
