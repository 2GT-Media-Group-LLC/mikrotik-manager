import { channelTakesAlert, parseChannelSiteIds, channelTakesType, parseChannelEventTypes } from '../alertChannelSites';

describe('alert channels per site (#589)', () => {
  it('sends everything to a channel with no sites, as before', () => {
    expect(channelTakesAlert(null, 3)).toBe(true);
    expect(channelTakesAlert([], 3)).toBe(true);
    expect(channelTakesAlert(undefined, null)).toBe(true);
  });

  it("sends a site-limited channel only its own sites' alerts", () => {
    expect(channelTakesAlert([2, 3], 3)).toBe(true);
    expect(channelTakesAlert([2, 3], 4)).toBe(false);
  });

  it('keeps alerts that belong to no site off site-limited channels', () => {
    expect(channelTakesAlert([2], null)).toBe(false);
  });

  it('reads the site list from a request', () => {
    expect(parseChannelSiteIds(undefined)).toBeUndefined();
    expect(parseChannelSiteIds(null)).toBeNull();
    expect(parseChannelSiteIds([])).toBeNull();
    expect(parseChannelSiteIds([3, 2, 3])).toEqual([3, 2]);
  });

  it('refuses anything but a list of site ids', () => {
    for (const bad of ['3', 3, [0], [-1], [1.5], ['2'], [null], {}]) {
      expect(parseChannelSiteIds(bad)).toEqual({ error: 'site_ids must be a list of site ids' });
    }
  });
});

describe('channels limited to alert types (#589)', () => {
  it('takes every type with none chosen, else only those', () => {
    expect(channelTakesType(null, 'config_drift')).toBe(true);
    expect(channelTakesType([], 'config_drift')).toBe(true);
    expect(channelTakesType(['device_offline', 'tunnel_down'], 'device_offline')).toBe(true);
    expect(channelTakesType(['device_offline', 'tunnel_down'], 'config_drift')).toBe(false);
  });
  it('reads the list from a request', () => {
    expect(parseChannelEventTypes(undefined)).toBeUndefined();
    expect(parseChannelEventTypes(null)).toBeNull();
    expect(parseChannelEventTypes([])).toBeNull();
    expect(parseChannelEventTypes(['device_offline', 'device_offline', 'tunnel_down'])).toEqual(['device_offline', 'tunnel_down']);
    expect(parseChannelEventTypes(['Device Offline'])).toHaveProperty('error');
    expect(parseChannelEventTypes('device_offline')).toHaveProperty('error');
  });
});
