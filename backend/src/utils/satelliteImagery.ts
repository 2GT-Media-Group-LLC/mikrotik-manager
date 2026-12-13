/**
 * Satellite imagery for floor plans, from a provider the install has its own
 * key for (OpenStreetMap has none, and free sources limit business use). The
 * browser fetches the tiles straight from the provider: Mapbox's and
 * MapTiler's terms don't allow serving them through a proxy or a server-side
 * cache. So the key reaches every browser that shows a satellite floor; both
 * providers expect that, with the key restricted to the site's web address.
 * Their tile hosts are in the page's Content-Security-Policy img-src
 * (frontend/static-app.conf); another provider needs adding there too.
 */
export const SATELLITE_SETTING_KEY = 'satellite_imagery';

export type SatelliteProvider = 'none' | 'mapbox' | 'maptiler';

export interface SatelliteSetting {
  provider: SatelliteProvider;
  key?: string;
}

export interface SatelliteTiles {
  url: string;
  /** HTML for the map's credit line. */
  attribution: string;
  /** Deepest zoom the provider has imagery for; the map can zoom past it, stretched. */
  maxNativeZoom: number;
  maxZoom: number;
  provider: Exclude<SatelliteProvider, 'none'>;
}

const PROVIDERS: SatelliteProvider[] = ['none', 'mapbox', 'maptiler'];
const KEY_RE = /^[A-Za-z0-9._~-]{8,512}$/;

/** Why a setting from the API can't be saved, or null. */
export function satelliteProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Satellite imagery must be an object with a provider.';
  const s = raw as Record<string, unknown>;
  const provider = s.provider;
  if (!PROVIDERS.includes(provider as SatelliteProvider)) return 'The provider must be none, mapbox or maptiler.';
  if (provider === 'none') return null;
  const key = typeof s.key === 'string' ? s.key.trim() : '';
  if (!key) return 'Enter the API key.';
  if (!KEY_RE.test(key)) return 'That doesn’t look like an API key: letters, digits, dots, dashes and underscores only.';
  if (provider === 'mapbox' && key.startsWith('sk.')) {
    return 'That’s a Mapbox secret token. Use a public token (starting pk.), restricted to this site’s web address.';
  }
  return null;
}

/** The setting as stored: only the fields its provider uses, trimmed. */
export function normalizeSatellite(raw: unknown): SatelliteSetting {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const provider = PROVIDERS.includes(s.provider as SatelliteProvider) ? (s.provider as SatelliteProvider) : 'none';
  const key = typeof s.key === 'string' ? s.key.trim() : '';
  if (provider === 'none') return { provider };
  return { provider, key };
}

/** The tiles a satellite floor draws, or null when none are set up. */
export function satelliteTiles(raw: unknown): SatelliteTiles | null {
  if (satelliteProblem(raw)) return null;
  const s = normalizeSatellite(raw);
  const key = encodeURIComponent(s.key ?? '');
  switch (s.provider) {
    case 'mapbox':
      return {
        provider: 'mapbox',
        url: `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${key}`,
        attribution: '&copy; <a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noreferrer">Mapbox</a> &copy; <a href="https://www.maxar.com/" target="_blank" rel="noreferrer">Maxar</a>',
        maxNativeZoom: 21, maxZoom: 22,
      };
    case 'maptiler':
      return {
        provider: 'maptiler',
        url: `https://api.maptiler.com/maps/satellite/256/{z}/{x}/{y}.jpg?key=${key}`,
        attribution: '&copy; <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">MapTiler</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
        maxNativeZoom: 20, maxZoom: 22,
      };
    default:
      return null;
  }
}
