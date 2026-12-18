import {
  unifiDevice, unifiStats, unifiClient, unifiNetwork, unifiWifi, unifiZone, unifiPolicy, unifiNamed, unifiRole,
  pageOf, parseAll, consoleUrl, apiKeyOk, unifiError, unifiId,
} from '../unifi';

// Shapes as UniFi Network 11.1 answers them; names, addresses and ids made up.
const gatewayDetail = {
  id: '6a24464e-0105-34e3-8d31-000000000001', macAddress: 'AA:BB:CC:00:00:01', ipAddress: '203.0.113.7',
  name: 'Edge', model: 'Enterprise Fortress Gateway', supported: true, state: 'ONLINE', firmwareVersion: '6.1.11',
  firmwareUpdatable: false, features: {}, interfaces: {
    ports: [
      { idx: 2, state: 'DOWN', connector: 'RJ45', maxSpeedMbps: 2500, speedMbps: 10 },
      { idx: 1, state: 'UP', connector: 'SFPPLUS', maxSpeedMbps: 10000, speedMbps: 10000 },
    ],
  },
};
const apDetail = {
  id: 'dd0a2a81-1fc3-3d7c-b1dc-000000000002', macAddress: 'aa:bb:cc:00:00:02', ipAddress: '192.0.2.27',
  name: 'Hall AP', model: 'U7 Pro XG', state: 'ONLINE', firmwareVersion: '8.8.16', firmwareUpdatable: true,
  uplink: { deviceId: '1b2e3d79-272b-37d5-896e-000000000003' }, features: { accessPoint: {} },
  interfaces: { radios: [
    { wlanStandard: '802.11be', frequencyGHz: 2.4, txPowerMode: 'AUTO', channelWidthMHz: 20, channel: 6 },
    { wlanStandard: '802.11be', frequencyGHz: 6, txPowerMode: 'AUTO', channelWidthMHz: 320, channel: 37 },
    { frequencyGHz: 'x' },
  ] },
};
const switchDetail = {
  id: '188d8778-c152-3d97-be92-000000000004', macAddress: 'aa:bb:cc:00:00:04', ipAddress: '192.0.2.42',
  name: 'Core', model: 'USW Enterprise 24 PoE', state: 'OFFLINE',
  features: { switching: { lags: [{ id: 'l1', portIdxs: [25, 26] }, { id: 'l2', portIdxs: [] }] } },
  interfaces: { ports: [{ idx: 3, state: 'UP', connector: 'RJ45', maxSpeedMbps: 2500, speedMbps: 1000,
    poe: { enabled: true, standard: '802.3at', type: 2, state: 'UP' } }] },
};

describe('unifiRole', () => {
  it('puts gateways first, then power gear, access points and switches', () => {
    expect(unifiRole('Enterprise Fortress Gateway', [])).toBe('gateway');
    expect(unifiRole('UDM Pro', ['switching', 'accessPoint'])).toBe('gateway');
    expect(unifiRole('Dream Router', ['switching', 'accessPoint'])).toBe('gateway');
    expect(unifiRole('UCG Ultra', [])).toBe('gateway');
    expect(unifiRole('UPS Tower', ['switching'])).toBe('other');
    expect(unifiRole('IW HD', ['switching', 'accessPoint'])).toBe('ap');
    expect(unifiRole('USW Flex Mini', ['switching'])).toBe('switch');
    expect(unifiRole('Something', [])).toBe('other');
    expect(unifiRole(null, [])).toBe('other');
  });
});

describe('unifiDevice', () => {
  it('reads a gateway with its ports in order, no speed on a port that is down', () => {
    const d = unifiDevice(gatewayDetail)!;
    expect(d).toMatchObject({ mac: 'aa:bb:cc:00:00:01', ip: '203.0.113.7', role: 'gateway', online: true, uplinkId: null });
    expect(d.ports.map(p => [p.idx, p.up, p.speedMbps, p.connector])).toEqual([[1, true, 10000, 'SFPPLUS'], [2, false, null, 'RJ45']]);
  });
  it('reads an access point: radios, uplink, firmware update', () => {
    const d = unifiDevice(apDetail)!;
    expect(d.role).toBe('ap');
    expect(d.uplinkId).toBe('1b2e3d79-272b-37d5-896e-000000000003');
    expect(d.firmwareUpdatable).toBe(true);
    expect(d.radios).toEqual([
      { ghz: 2.4, channel: 6, widthMhz: 20, standard: '802.11be', txPower: 'AUTO' },
      { ghz: 6, channel: 37, widthMhz: 320, standard: '802.11be', txPower: 'AUTO' },
    ]);
  });
  it('reads a switch: PoE and LAGs, offline', () => {
    const d = unifiDevice(switchDetail)!;
    expect(d).toMatchObject({ role: 'switch', online: false, state: 'OFFLINE', lags: [[25, 26]] });
    expect(d.ports[0].poe).toEqual({ enabled: true, standard: '802.3at', state: 'UP' });
  });
  it('reads the list form, whose features are names', () => {
    const d = unifiDevice({ id: 'abc-1', name: 'AP', model: 'U6 LR', state: 'ONLINE', features: ['accessPoint'], interfaces: ['radios'] })!;
    expect(d.role).toBe('ap');
    expect(d.radios).toEqual([]);
  });
  it('refuses rows without a usable id and cleans what it keeps', () => {
    expect(unifiDevice({ name: 'x' })).toBeNull();
    expect(unifiDevice({ id: '../../x' })).toBeNull();
    expect(unifiDevice(null)).toBeNull();
    const d = unifiDevice({ id: 'a1', name: 'bad\u0000name', macAddress: 'zz', ipAddress: 'nope', state: 7 })!;
    expect(d).toMatchObject({ name: 'badname', mac: null, ip: null, state: 'UNKNOWN', online: false });
  });
});

describe('unifiStats', () => {
  it('reads utilisation, uptime and uplink rates; drops what is out of range', () => {
    expect(unifiStats({
      uptimeSec: 274363, loadAverage1Min: 2.3, cpuUtilizationPct: 4.8, memoryUtilizationPct: 140,
      uplink: { txRateBps: 21367360, rxRateBps: 20287384 },
      interfaces: { radios: [{ frequencyGHz: 5, txRetriesPct: 1.5 }, { frequencyGHz: 6 }] },
    })).toEqual({
      cpuPct: 4.8, memPct: null, load1: 2.3, uptimeSec: 274363, uplinkRxBps: 20287384, uplinkTxBps: 21367360,
      radioRetries: [{ ghz: 5, pct: 1.5 }],
    });
    expect(unifiStats(null).cpuPct).toBeNull();
  });
});

describe('unifiClient', () => {
  it('reads wired and wireless clients, leaving out VPN ones and bad MACs', () => {
    const rows = [
      { type: 'WIRED', id: '1', name: 'NAS', connectedAt: '2026-12-16T11:06:20Z', ipAddress: '192.0.2.5', macAddress: 'AA:BB:CC:11:22:33', uplinkDeviceId: 'dev-1', access: { type: 'DEFAULT' } },
      { type: 'WIRELESS', id: '2', name: 'Phone', macAddress: 'aa:bb:cc:11:22:34', uplinkDeviceId: 'dev-2' },
      { type: 'VPN', id: '3', name: 'Laptop', ipAddress: '10.0.0.2' },
      { type: 'WIRED', id: '4', macAddress: 'nonsense' },
    ];
    expect(parseAll(rows, unifiClient)).toEqual([
      { mac: 'aa:bb:cc:11:22:33', ip: '192.0.2.5', name: 'NAS', wired: true, uplinkId: 'dev-1', connectedAt: '2026-12-16T11:06:20Z' },
      { mac: 'aa:bb:cc:11:22:34', ip: null, name: 'Phone', wired: false, uplinkId: 'dev-2', connectedAt: null },
    ]);
  });
});

describe('site configuration', () => {
  it('reads networks, keeping only real VLAN IDs', () => {
    expect(unifiNetwork({ id: 'n1', name: 'IoT', vlanId: 30, enabled: true, management: 'GATEWAY', default: false }))
      .toEqual({ id: 'n1', name: 'IoT', vlanId: 30, enabled: true, management: 'GATEWAY', isDefault: false });
    expect(unifiNetwork({ id: 'n2', name: 'Odd', vlanId: 5000 })!.vlanId).toBeNull();
    expect(unifiNetwork({ id: 'n3' })).toBeNull();
  });
  it('reads Wi-Fi broadcasts', () => {
    expect(unifiWifi({
      type: 'STANDARD', id: 'w1', name: 'Home', enabled: true, network: { type: 'SPECIFIC', networkId: 'n1' },
      securityConfiguration: { type: 'WPA2_WPA3_PERSONAL' }, broadcastingFrequenciesGHz: [2.4, 5, 6],
    })).toEqual({ id: 'w1', name: 'Home', enabled: true, security: 'WPA2_WPA3_PERSONAL', networkId: 'n1', bands: [2.4, 5, 6], hidden: false });
  });
  it('reads firewall zones and policies', () => {
    expect(unifiZone({ id: 'z1', name: 'Internal', networkIds: ['n1', 7], metadata: { origin: 'SYSTEM_DEFINED' } }))
      .toEqual({ id: 'z1', name: 'Internal', networkIds: ['n1'], system: true });
    expect(unifiPolicy({
      id: 'p1', enabled: true, name: 'Block All Traffic', index: 2147483647, action: { type: 'BLOCK' },
      source: { zoneId: 'z1' }, destination: { zoneId: 'z2' }, loggingEnabled: true, metadata: { origin: 'USER_DEFINED' },
    })).toEqual({ id: 'p1', index: 2147483647, name: 'Block All Traffic', enabled: true, action: 'BLOCK', fromZoneId: 'z1', toZoneId: 'z2', logging: true, system: false });
    expect(unifiNamed({ type: 'WIREGUARD', id: 'v1', name: 'VPN', enabled: true })).toEqual({ id: 'v1', name: 'VPN', type: 'WIREGUARD', enabled: true });
  });
});

describe('pageOf', () => {
  it('reads a page and its total', () => {
    expect(pageOf({ offset: 0, limit: 200, count: 1, totalCount: 3, data: [{ id: 'a' }, 'x'] })).toEqual({ rows: [{ id: 'a' }], total: 3 });
    expect(pageOf(null)).toEqual({ rows: [], total: null });
  });
});

describe('consoleUrl', () => {
  it('keeps https, the host and a port, nothing else', () => {
    expect(consoleUrl('192.168.1.1')).toBe('https://192.168.1.1');
    expect(consoleUrl('https://unifi.lan:8443/')).toBe('https://unifi.lan:8443');
    expect(consoleUrl(' https://[fd00::1] ')).toBe('https://[fd00::1]');
    expect(consoleUrl('http://192.168.1.1')).toBeNull();
    expect(consoleUrl('https://u:p@host')).toBeNull();
    expect(consoleUrl('https://host/proxy/network')).toBeNull();
    expect(consoleUrl('https://host/?a=1')).toBeNull();
    expect(consoleUrl('')).toBeNull();
    expect(consoleUrl(5)).toBeNull();
  });
});

describe('keys, ids and errors', () => {
  it('checks the API key', () => {
    expect(apiKeyOk('AbCdEfGhIjKlMnOpQrStUvWxYz012345')).toBe(true);
    expect(apiKeyOk('short')).toBe(false);
    expect(apiKeyOk('has space in it 1234567890')).toBe(false);
  });
  it('keeps ids that are safe in a path', () => {
    expect(unifiId('88f7af54-98f8-306a-a1c7-c9349722b1f6')).toBe('88f7af54-98f8-306a-a1c7-c9349722b1f6');
    expect(unifiId('a/b')).toBeNull();
    expect(unifiId('a?b')).toBeNull();
  });
  it('explains the common refusals', () => {
    expect(unifiError(401)).toMatch(/unifi\.ui\.com/);
    expect(unifiError(403)).toMatch(/View Only/);
    expect(unifiError(404)).toMatch(/9\.0/);
    expect(unifiError(500)).toBe('The console answered HTTP 500.');
  });
});
