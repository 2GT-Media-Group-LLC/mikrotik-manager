import { useEffect, useState, type RefObject } from 'react';
import L from 'leaflet';
import { OSM_TILE_URL, OSM_ATTRIBUTION } from '../utils/geocode';

/**
 * A street map made once for the container, while `enabled`, and removed when
 * it goes. Pins go on it from an effect of their own, so new data redraws the
 * pins, not the map: making the map again on each refresh reloaded its tiles
 * and threw away the reader's pan and zoom every 30 seconds.
 *
 * `options` are read when the map is made.
 */
export function useOsmMap(ref: RefObject<HTMLDivElement | null>, enabled: boolean, options?: L.MapOptions): L.Map | null {
  const [map, setMap] = useState<L.Map | null>(null);
  useEffect(() => {
    if (!enabled || !ref.current) return;
    const made = L.map(ref.current, { scrollWheelZoom: false, ...options });
    L.tileLayer(OSM_TILE_URL, { attribution: OSM_ATTRIBUTION }).addTo(made);
    setMap(made);
    return () => { setMap(null); made.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return map;
}
