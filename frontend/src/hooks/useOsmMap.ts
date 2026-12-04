import { useEffect, useState, type RefObject } from 'react';
import type L from 'leaflet';
import { createOsmMap } from '../utils/osmMap';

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
    const made = createOsmMap(ref.current, options);
    setMap(made);
    return () => { setMap(null); made.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return map;
}
