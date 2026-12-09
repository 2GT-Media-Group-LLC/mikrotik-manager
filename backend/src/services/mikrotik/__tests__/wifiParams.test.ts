import { translateToWifiParams, wifiInterfaceChange, legacyInterfaceChange, countryFor } from '../wifiParams';

describe('translateToWifiParams (C6)', () => {
  it('maps regulatory and power fields instead of dropping them', () => {
    expect(translateToWifiParams({ country: 'United States', 'tx-power': '17', 'antenna-gain': '3', installation: 'indoor' }))
      .toEqual({
        'configuration.country': 'United States',
        'configuration.tx-power': '17',
        'configuration.antenna-gain': '3',
        'configuration.installation': 'indoor',
      });
  });

  it('maps legacy ciphers and management protection', () => {
    expect(translateToWifiParams({ 'unicast-ciphers': 'aes-ccm,tkip', 'group-ciphers': 'aes-ccm', 'management-protection': 'allowed' }))
      .toEqual({ 'security.encryption': 'ccmp,tkip', 'security.group-encryption': 'ccmp', 'security.management-protection': 'allowed' });
  });

  it('refuses what has no wifi-package equivalent', () => {
    expect(() => translateToWifiParams({ 'tx-power-mode': 'all-rates-fixed' })).toThrow(/tx-power-mode/);
    expect(() => translateToWifiParams({ 'unicast-ciphers': 'wep' })).toThrow(/wep/);
    expect(translateToWifiParams({ 'tx-power-mode': 'default' })).toEqual({});
  });

  it('sends one passphrase when both WPA keys are given', () => {
    expect(translateToWifiParams({ 'wpa-pre-shared-key': 'x', 'wpa2-pre-shared-key': 'y' })).toEqual({ 'security.passphrase': 'y' });
    expect(translateToWifiParams({ 'wpa-pre-shared-key': 'x' })).toEqual({ 'security.passphrase': 'x' });
  });

  it('leaves mode off a virtual AP', () => {
    expect(translateToWifiParams({ mode: 'ap', 'master-interface': 'wifi1', ssid: 'g' }))
      .toEqual({ 'master-interface': 'wifi1', 'configuration.ssid': 'g' });
  });

  it('refuses keys that are not RouterOS properties', () => {
    expect(() => translateToWifiParams({ __proto__x: 'y' } as Record<string, string>)).toThrow(/wireless setting/);
    expect(() => translateToWifiParams(JSON.parse('{"__proto__":"y"}'))).toThrow(/wireless setting/);
  });
});

describe('interface changes, per package (wifi audit 2026-12-08)', () => {
  it('wifi: a cleared or "auto" frequency, or an empty width, is unset, not sent', () => {
    expect(wifiInterfaceChange({ frequency: 'auto', 'channel-width': '', ssid: 'x' }, false))
      .toEqual({ set: { 'configuration.ssid': 'x' }, unset: ['channel.frequency', 'channel.width'] });
  });

  it('wifi: a virtual SSID gets no band, frequency or width (RouterOS ignores them there)', () => {
    expect(wifiInterfaceChange({ band: '5ghz-ax', frequency: '5180', 'channel-width': '20mhz', ssid: 'IoT' }, true))
      .toEqual({ set: { 'configuration.ssid': 'IoT' }, unset: [] });
  });

  it('wifi: the country as the package spells it, and no "any" installation', () => {
    expect(wifiInterfaceChange({ country: 'united states' }, false).set).toEqual({ 'configuration.country': 'United States' });
    expect(() => wifiInterfaceChange({ installation: 'any' }, false)).toThrow(/indoor or outdoor/);
  });

  it('legacy: lower-case country, a cleared frequency is auto, virtual SSIDs keep off radio settings', () => {
    expect(legacyInterfaceChange({ country: 'United States', frequency: '' }, false)).toEqual({ country: 'united states', frequency: 'auto' });
    expect(legacyInterfaceChange({ band: '2ghz-b/g/n', ssid: 'a' }, true)).toEqual({ ssid: 'a' });
    expect(countryFor('wifi', 'new zealand')).toBe('New Zealand');
  });
});
