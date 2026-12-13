import { satelliteProblem, normalizeSatellite, satelliteTiles } from '../satelliteImagery';

describe('satellite imagery setting', () => {
  it('accepts none, and a key for Mapbox or MapTiler', () => {
    expect(satelliteProblem({ provider: 'none' })).toBeNull();
    expect(satelliteProblem({ provider: 'mapbox', key: 'pk.eyJ1Ijoiyy.abc-DEF_123' })).toBeNull();
    expect(satelliteProblem({ provider: 'maptiler', key: 'AbCdEf0123456789' })).toBeNull();
  });
  it('refuses a missing or odd key, and a Mapbox secret token', () => {
    expect(satelliteProblem({ provider: 'maptiler' })).toMatch(/key/);
    expect(satelliteProblem({ provider: 'maptiler', key: 'abc def ghi' })).toMatch(/API key/);
    expect(satelliteProblem({ provider: 'mapbox', key: 'sk.eyJ1Ijoiyy.secret' })).toMatch(/secret token/);
    expect(satelliteProblem({ provider: 'google' })).toMatch(/provider/);
    expect(satelliteProblem('mapbox')).toMatch(/object/);
  });
  it('takes no tile URL of its own: other hosts would need the page security policy changed', () => {
    expect(satelliteProblem({ provider: 'custom', url: 'https://tiles.example.com/{z}/{x}/{y}.jpg' })).toMatch(/provider/);
  });
  it('keeps only what the provider uses', () => {
    expect(normalizeSatellite({ provider: 'none', key: 'leftover-key' })).toEqual({ provider: 'none' });
    expect(normalizeSatellite({ provider: 'maptiler', key: ' AbCdEf0123456789 ', url: 'x' })).toEqual({ provider: 'maptiler', key: 'AbCdEf0123456789' });
  });
  it('builds tile URLs with the key', () => {
    expect(satelliteTiles({ provider: 'maptiler', key: 'AbCdEf0123456789' })?.url)
      .toBe('https://api.maptiler.com/maps/satellite/256/{z}/{x}/{y}.jpg?key=AbCdEf0123456789');
    expect(satelliteTiles({ provider: 'mapbox', key: 'pk.abcdefgh123' })?.url).toContain('mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=pk.abcdefgh123');
    expect(satelliteTiles({ provider: 'none' })).toBeNull();
    expect(satelliteTiles(undefined)).toBeNull();
    expect(satelliteTiles({ provider: 'mapbox', key: 'sk.secret-token' })).toBeNull();
  });
});
