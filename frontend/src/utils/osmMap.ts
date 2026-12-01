import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './osmMap.css';

const OSM_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export function createOsmMap(container: HTMLElement, options?: L.MapOptions): L.Map {
  container.classList.add('osm-map');
  const map = L.map(container, { scrollWheelZoom: false, ...options });
  L.tileLayer(OSM_TILE_URL, { attribution: OSM_ATTRIBUTION }).addTo(map);
  return map;
}
