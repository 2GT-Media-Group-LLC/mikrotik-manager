// Mock external deps before importing DeviceCollector
jest.mock('../../../utils/crypto', () => ({ decrypt: (s: string) => s }));
// The client is mocked; how its errors are told apart is real.
jest.mock('../RouterOSClient', () => {
  const actual = jest.requireActual('../RouterOSClient');
  return {
    ...jest.createMockFromModule<Record<string, unknown>>('../RouterOSClient'),
    RouterOSError: actual.RouterOSError,
    RouterOSTrapError: actual.RouterOSTrapError,
    isNoSuchCommand: actual.isNoSuchCommand,
  };
});
import { RouterOSTrapError, isNoSuchCommand } from '../RouterOSClient';
jest.mock('../../../config/database');
jest.mock('../../../config/influxdb');
jest.mock('../../../utils/oui');
jest.mock('../../../utils/serverArp');

import { DeviceCollector, parseLegacyMonitorChannel, DeviceRow, upsertClients } from '../DeviceCollector';
import { buildServerArpMap } from '../../../utils/serverArp';
import { query } from '../../../config/database';
import { isPartialApply } from '../../changeGuard/partialApply';

const testDevice: DeviceRow = {
  id: 1,
  name: 'test-router',
  ip_address: '192.168.1.1',
  api_port: 8728,
  api_username: 'admin',
  api_password_encrypted: 'plaintext-password',
  jump_host_id: null,
  device_type: 'router',
  status: 'online',
};

// ── parseUptime ───────────────────────────────────────────────────────────────


/**
 * The client rows written, one per client, as [device_id, mac, hostname, ip,
 * interface, vlan, tx, rx, signal, type, tx rate, rx rate], from the batched
 * statements (#442).
 */
function clientRows(): [unknown, unknown[]][] {
  return (query as jest.Mock).mock.calls
    .filter(([sql]) => String(sql).includes('INSERT INTO clients'))
    .flatMap(([sql, params]: [string, unknown[]]) => {
      if (!String(sql).includes('unnest(')) return [[sql, params] as [unknown, unknown[]]];
      const cols = params.slice(1) as unknown[][];
      return cols[0].map((_, r) => [sql, [params[0], ...cols.map((c) => c[r])]] as [unknown, unknown[]]);
    });
}

describe('parseUptime', () => {
  let collector: DeviceCollector;

  beforeEach(() => {
    collector = new DeviceCollector(testDevice);
  });

  function parse(uptime: string): number {
    // Access private method for unit testing
    return (collector as unknown as Record<string, (s: string) => number>).parseUptime(uptime);
  }

  it('parses a full uptime string (1w2d3h4m5s)', () => {
    // 1w=604800, 2d=172800, 3h=10800, 4m=240, 5s=5 → 788645
    expect(parse('1w2d3h4m5s')).toBe(788645);
  });

  it('parses weeks only', () => {
    expect(parse('2w')).toBe(2 * 604800);
  });

  it('parses days only', () => {
    expect(parse('3d')).toBe(3 * 86400);
  });

  it('parses hours and minutes', () => {
    expect(parse('5h30m')).toBe(5 * 3600 + 30 * 60);
  });

  it('parses seconds only', () => {
    expect(parse('45s')).toBe(45);
  });

  it('returns 0 for an empty string', () => {
    expect(parse('')).toBe(0);
  });

  it('returns 0 for zero-second uptime (0s)', () => {
    expect(parse('0s')).toBe(0);
  });
});

// ── installRouterboardUpgrade (#141) ────────────────────────────────────────

describe('installRouterboardUpgrade', () => {
  const withExecute = (impl: (path: string) => Promise<unknown>) => {
    const collector = new DeviceCollector(testDevice);
    const execute = jest.fn(impl);
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    return { collector, execute };
  };

  it('treats the reboot dropping the connection as expected, not a failed upgrade', async () => {
    // The reported case: the socket closed before RouterOS acknowledged the reboot.
    const { collector, execute } = withExecute((path) =>
      path === '/system/reboot' ? Promise.reject(new Error('Connection closed')) : Promise.resolve([]));
    await expect(collector.installRouterboardUpgrade()).resolves.toBeUndefined();
    expect(execute.mock.calls.map((c) => c[0])).toEqual(['/system/routerboard/upgrade', '/system/reboot']);
  });

  it('still fails when the upgrade itself is refused', async () => {
    const { collector } = withExecute((path) =>
      path === '/system/routerboard/upgrade' ? Promise.reject(new Error('failure: not allowed')) : Promise.resolve([]));
    await expect(collector.installRouterboardUpgrade()).rejects.toThrow('not allowed');
  });
});

// ── collectSystemInfo: name vs. router identity ─────────────────────────────
//
// Regression test for a device's "+ Add Device" name getting silently
// clobbered by RouterOS's own /system/identity on the very first poll.
// The decision now lives entirely in device.name_locked (set at creation by
// deviceCreation.ts, and on every rename by PUT /devices/:id) rather than a
// heuristic here — collectSystemInfo just obeys the flag.

describe('collectSystemInfo', () => {
  const resourceRow = [{ version: '7.15 (stable)' }];
  const routerboardRow = [{ model: 'CCR2004', 'serial-number': 'ABC123', 'current-firmware': '7.15' }];
  const clockRow = [{ 'time-zone-name': 'UTC', 'gmt-offset': '0' }];

  function mockExecute(identityName: string): jest.Mock {
    const responses: Record<string, Record<string, string>[]> = {
      '/system/identity/print': [{ name: identityName }],
      '/system/resource/print': resourceRow,
      '/system/routerboard/print': routerboardRow,
      '/system/clock/print': clockRow,
    };
    return jest.fn((path: string) => Promise.resolve(responses[path] ?? []));
  }

  async function collectedName(device: DeviceRow, identityName: string): Promise<string> {
    const collector = new DeviceCollector(device);
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = mockExecute(identityName);
    await collector.collectSystemInfo();
    const [, params] = (query as jest.Mock).mock.calls[0];
    return params[0];
  }

  beforeEach(() => {
    (query as jest.Mock).mockClear();
  });

  it("adopts the router's identity when unlocked, even for the address placeholder", async () => {
    // CSV import / Try All default an un-named device's name to its address,
    // and those rows start unlocked — that placeholder should be replaced by
    // something more useful once known.
    const device: DeviceRow = { ...testDevice, name: testDevice.ip_address, name_locked: false };
    expect(await collectedName(device, 'Core-Switch')).toBe('Core-Switch');
  });

  it('adopts the router\'s identity when unlocked, even for a name that looks deliberate', async () => {
    // The deciding factor is the flag, not what the name happens to look
    // like — an unlocked row always follows, address-shaped or not.
    const device: DeviceRow = { ...testDevice, name: 'aaa', name_locked: false };
    expect(await collectedName(device, 'Core-Switch')).toBe('Core-Switch');
  });

  it("never overwrites a name the operator actually typed, even with RouterOS's un-customized factory identity", async () => {
    const device: DeviceRow = { ...testDevice, name: 'aaa', name_locked: true };
    // RouterOS ships with this as the un-customized default identity.
    expect(await collectedName(device, 'MikroTik')).toBe('aaa');
  });

  it('never overwrites a locked name even if it happens to equal the address', async () => {
    // Legacy data (locked before a later address change) shouldn't fall back
    // to the placeholder heuristic — the flag wins outright.
    const device: DeviceRow = { ...testDevice, name: testDevice.ip_address, name_locked: true };
    expect(await collectedName(device, 'Core-Switch')).toBe(testDevice.ip_address);
  });

  it("stores the router's identity even while the name is locked, so a mismatch can be shown (#253)", async () => {
    const collector = new DeviceCollector({ ...testDevice, name: 'Office router', name_locked: true });
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = mockExecute('MikroTik');
    await collector.collectSystemInfo();
    const [sql, params] = (query as jest.Mock).mock.calls[0];
    expect(sql).toContain('ros_identity = COALESCE($11, ros_identity)');
    expect(params[0]).toBe('Office router');
    expect(params[10]).toBe('MikroTik');
  });

  // #372: RouterBOOT stayed "pending" after it was upgraded, until the next
  // firmware check. The poll now clears it; it never sets it.
  it.each([
    ['7.25', '7.25', true], ['7.25', '7.24.5', true], ['7.24.5', '7.25', false],
  ])('RouterBOOT %s with %s offered: clears the pending flag = %s', async (current, offered, clears) => {
    const collector = new DeviceCollector(testDevice);
    const responses: Record<string, Record<string, string>[]> = {
      '/system/resource/print': resourceRow, '/system/clock/print': clockRow,
      '/system/routerboard/print': [{ model: 'RB750Gr3', 'current-firmware': current, 'upgrade-firmware': offered }],
    };
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = jest.fn((p: string) => Promise.resolve(responses[p] ?? []));
    await collector.collectSystemInfo();
    const [sql, params] = (query as jest.Mock).mock.calls[0];
    expect(sql).toContain('routerboard_upgrade_available = CASE WHEN $12::boolean THEN FALSE');
    expect(params[11]).toBe(clears);
  });
});

// ── setSnmpConfig: fleet changes touch only what was chosen (P1-11, P2-13) ──

describe('setSnmpConfig', () => {
  function collectorWith(communities: Record<string, string>[]) {
    const collector = new DeviceCollector(testDevice);
    const calls: { cmd: string; params: Record<string, string> }[] = [];
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string, params: Record<string, string> = {}) => {
        calls.push({ cmd, params });
        return cmd === '/snmp/community/print' ? communities : [];
      }),
    };
    return { collector, calls };
  }

  it('writes only the fields given', async () => {
    const { collector, calls } = collectorWith([{ '.id': '*1', name: 'public' }]);
    await collector.setSnmpConfig({ trap_target: '10.0.0.5' });
    expect(calls).toEqual([{ cmd: '/snmp/set', params: { 'trap-target': '10.0.0.5' } }]);
  });

  it('adds a community that does not exist instead of renaming the first one', async () => {
    const { collector, calls } = collectorWith([{ '.id': '*1', name: 'public' }]);
    await collector.setSnmpConfig({ community_name: 'monitoring', version: 'v2c' });
    expect(calls.some((c) => c.cmd === '/snmp/community/set')).toBe(false);
    expect(calls).toContainEqual({ cmd: '/snmp/community/add', params: { name: 'monitoring', security: 'none' } });
  });

  it('keeps an encrypted SNMPv3 user encrypted when the privacy password is left blank', async () => {
    const { collector, calls } = collectorWith([{ '.id': '*2', name: 'nms' }]);
    await collector.setSnmpConfig({ community_name: 'nms', version: 'v3', auth_protocol: 'SHA1', priv_protocol: 'AES' });
    const set = calls.find((c) => c.cmd === '/snmp/community/set');
    expect(set?.params.security).toBe('private');
    expect(set?.params['encryption-password']).toBeUndefined();
  });

  it('never switches SNMP on or off unless asked', async () => {
    const { collector, calls } = collectorWith([]);
    await collector.setSnmpConfig({ contact: 'noc@example.com' });
    expect(calls[0].params.enabled).toBeUndefined();
  });
});

// ── Edits change only what was asked, and clearing clears (P2-10, P2-11, P2-14) ──

function collectorOn(responses: Record<string, Record<string, string>[]>) {
  const collector = new DeviceCollector(testDevice);
  const calls: { cmd: string; params: Record<string, string> }[] = [];
  (collector as unknown as { client: { execute: jest.Mock } }).client = {
    execute: jest.fn(async (cmd: string, params: Record<string, string> = {}) => {
      calls.push({ cmd, params });
      return responses[cmd] ?? [];
    }),
  };
  return { collector, calls };
}

describe('updating an item (setItem)', () => {
  it('unsets a cleared matcher instead of dropping it', async () => {
    const { collector, calls } = collectorOn({
      '/ip/firewall/filter/print': [{ '.id': '*5', 'src-address': '10.0.0.0/8', 'dst-port': '22' }],
    });
    await collector.updateFirewallRule('*5', { action: 'accept', 'src-address': '', 'dst-port': '' });
    expect(calls).toContainEqual({ cmd: '/ip/firewall/filter/set', params: { action: 'accept', '.id': '*5' } });
    expect(calls).toContainEqual({ cmd: '/ip/firewall/filter/unset', params: { numbers: '*5', 'value-name': 'src-address' } });
    expect(calls).toContainEqual({ cmd: '/ip/firewall/filter/unset', params: { numbers: '*5', 'value-name': 'dst-port' } });
  });

  it('does not unset what is already clear', async () => {
    const { collector, calls } = collectorOn({ '/ip/firewall/nat/print': [{ '.id': '*2' }] });
    await collector.updateNatRule('*2', { 'to-ports': '' });
    expect(calls.some((c) => c.cmd.endsWith('/unset'))).toBe(false);
  });

  it('ignores names that are not RouterOS properties', async () => {
    const { collector, calls } = collectorOn({});
    await collector.updateNatRule('*2', { __proto__: 'x', 'Bad Name': 'y', comment: 'ok' } as unknown as Record<string, string>);
    expect(calls).toEqual([{ cmd: '/ip/firewall/nat/set', params: { comment: 'ok', '.id': '*2' } }]);
  });

  it('always writes to the item in the URL, never an id from the body', async () => {
    const { collector, calls } = collectorOn({});
    await collector.updateNatRule('*2', { '.id': '*99', numbers: '*98', comment: 'x' });
    expect(calls[0]).toEqual({ cmd: '/ip/firewall/nat/set', params: { comment: 'x', '.id': '*2' } });
  });
});

describe('setNtpConfig on RouterOS 7', () => {
  it('changes the first two servers and keeps the rest', async () => {
    const { collector, calls } = collectorOn({
      '/system/ntp/client/print': [{ enabled: 'true', mode: 'unicast' }],
      '/system/ntp/client/servers/print': [
        { '.id': '*1', address: 'a.pool' }, { '.id': '*2', address: 'b.pool' }, { '.id': '*3', address: 'c.pool' },
      ],
    });
    await collector.setNtpConfig({ primary: 'x.pool' });
    const added = calls.filter((c) => c.cmd === '/system/ntp/client/servers/add').map((c) => c.params.address);
    expect(added).toEqual(['x.pool', 'b.pool', 'c.pool']);
    expect(calls.some((c) => c.cmd === '/system/ntp/client/set')).toBe(false);   // enabled not touched
  });

  it('does nothing to the servers when only enabled changes', async () => {
    const { collector, calls } = collectorOn({ '/system/ntp/client/print': [{ enabled: 'true' }] });
    await collector.setNtpConfig({ enabled: false });
    expect(calls).toContainEqual({ cmd: '/system/ntp/client/set', params: { enabled: 'no' } });
    expect(calls.some((c) => c.cmd.includes('/servers/'))).toBe(false);
  });
});

describe('setFlowControl', () => {
  it('changes only the direction given', async () => {
    const { collector, calls } = collectorOn({});
    await collector.setFlowControl('ether1', undefined, 'on');
    expect(calls).toEqual([{ cmd: '/interface/ethernet/set', params: { numbers: 'ether1', 'rx-flow-control': 'on' } }]);
  });
});

// ── Legacy wireless security (outside review P2-12) ─────────────────────────

describe('legacy wireless security', () => {
  const legacy = (responses: Record<string, Record<string, string>[]>, failures: Record<string, Error> = {}) => {
    const fail = new Map(Object.entries(failures));
    const { collector, calls } = collectorOn(responses);
    (collector as unknown as { wifiPackageCache: string }).wifiPackageCache = 'wireless';
    const exec = (collector as unknown as { client: { execute: jest.Mock } }).client.execute;
    const base = exec.getMockImplementation()!;
    exec.mockImplementation(async (cmd: string, params?: Record<string, string>) => {
      const err = fail.get(cmd);
      if (err) { calls.push({ cmd, params: params ?? {} }); throw err; }
      return base(cmd, params);
    });
    return { collector, calls };
  };
  const cmds = (calls: { cmd: string }[]) => calls.map((c) => c.cmd);

  it('creates the security profile first, then the SSID already pointing at it', async () => {
    const { collector, calls } = legacy({});
    await collector.addWirelessInterface({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', passphrase: 'correct-horse', 'authentication-types': 'wpa2-psk' });
    const add = calls.find((c) => c.cmd === '/interface/wireless/security-profiles/add')!;
    expect(add.params).toMatchObject({ name: 'mtm-wlan2', mode: 'dynamic-keys', 'authentication-types': 'wpa2-psk', 'wpa2-pre-shared-key': 'correct-horse' });
    const iface = calls.find((c) => c.cmd === '/interface/wireless/add')!;
    expect(iface.params).toEqual({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', 'security-profile': 'mtm-wlan2' });
    expect(cmds(calls).indexOf('/interface/wireless/security-profiles/add')).toBeLessThan(cmds(calls).indexOf('/interface/wireless/add'));
  });

  it('creates nothing when the network cannot be secured', async () => {
    const { collector, calls } = legacy({}, { '/interface/wireless/security-profiles/add': new Error('failure: not allowed') });
    await expect(collector.addWirelessInterface({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', passphrase: 'correct-horse' })).rejects.toThrow('not allowed');
    expect(cmds(calls)).not.toContain('/interface/wireless/add');
  });

  it('refuses WPA3 rather than quietly downgrading it', async () => {
    const { collector, calls } = legacy({});
    await expect(collector.addWirelessInterface({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', passphrase: 'correct-horse', 'authentication-types': 'wpa3-psk' }))
      .rejects.toThrow(/only wpa-psk and wpa2-psk/);
    expect(cmds(calls)).not.toContain('/interface/wireless/add');
  });

  it('removes the profile again if the SSID itself is refused', async () => {
    const { collector, calls } = legacy(
      { '/interface/wireless/security-profiles/print': [{ '.id': '*9', name: 'mtm-wlan2' }] },
      { '/interface/wireless/add': new Error('failure: bad master') });
    await expect(collector.addWirelessInterface({ name: 'wlan2', 'master-interface': 'wlan1', ssid: 'Office', passphrase: 'correct-horse' })).rejects.toThrow('bad master');
    expect(calls).toContainEqual({ cmd: '/interface/wireless/security-profiles/remove', params: { '.id': '*9' } });
  });

  it('refuses an SSID with no radio to go on', async () => {
    const { collector, calls } = legacy({});
    await expect(collector.addWirelessInterface({ name: 'wlan2', ssid: 'Office', passphrase: 'correct-horse' })).rejects.toThrow(/radio/);
    expect(calls).toEqual([]);
  });

  it('applies a new passphrase through the interface\'s own profile, never a shared one', async () => {
    const { collector, calls } = legacy({});
    await collector.setWirelessInterface('wlan1', { passphrase: 'new-passphrase' });
    expect(calls.find((c) => c.cmd === '/interface/wireless/security-profiles/add')?.params.name).toBe('mtm-wlan1');
    expect(calls).toContainEqual({ cmd: '/interface/wireless/set', params: { '.id': 'wlan1', 'security-profile': 'mtm-wlan1' } });
    expect(cmds(calls)).not.toContain('/interface/wireless/security-profiles/set');
  });

  it("won't take over another SSID that only shares the guest network's name", async () => {
    const { collector, calls } = legacy({
      '/interface/wireless/print': [
        { name: 'wlan1' },
        { name: 'wlan3', 'master-interface': 'wlan1', ssid: 'Guest' }, // someone else's
      ],
    });
    await expect(collector.setupGuestNetwork({
      name: 'guest', gatewayCidr: '10.5.50.1/24', poolRange: '10.5.50.10-10.5.50.254', ssid: { ssid: 'Guest', passphrase: 'correct-horse' },
    })).rejects.toThrow(/already exists on wlan3/);
    expect(cmds(calls).some((c) => c.endsWith('/add') || c.endsWith('/set'))).toBe(false);
  });

  it('tags the SSIDs it creates so a rerun knows them', async () => {
    const { collector, calls } = legacy({ '/interface/wireless/print': [{ name: 'wlan1' }] });
    await collector.setupGuestNetwork({
      name: 'guest', gatewayCidr: '10.5.50.1/24', poolRange: '10.5.50.10-10.5.50.254', ssid: { ssid: 'Guest', passphrase: 'correct-horse' },
    }).catch(() => { /* the hotspot steps after it don't matter here */ });
    const iface = calls.find((c) => c.cmd === '/interface/wireless/add')!;
    expect(iface.params).toMatchObject({ ssid: 'Guest', comment: 'mtm-guest:guest', 'security-profile': iface.params.name ? `mtm-${iface.params.name}` : '' });
  });
});

// ── asOneChange ─────────────────────────────────────────────────────────────

describe('asOneChange', () => {
  const on = (fail: Record<string, Error>) => {
    const collector = new DeviceCollector(testDevice);
    (collector as unknown as { client: { execute: unknown } }).client = {
      execute: jest.fn(async (cmd: string) => { if (fail[cmd]) throw fail[cmd]; return []; }),
    };
    return collector;
  };
  const trap = Object.create(RouterOSTrapError.prototype, { message: { value: 'bad value' } }) as Error;
  const run = (c: DeviceCollector, ...cmds: string[]) => c.asOneChange(async () => {
    for (const cmd of cmds) await (c as unknown as { client: { execute: (x: string) => Promise<unknown> } }).client.execute(cmd);
    return 'ok';
  });

  it('marks a refusal after an earlier write as partial, and only then', async () => {
    await expect(run(on({ '/ip/pool/add': trap }), '/interface/print', '/interface/wifi/add', '/ip/pool/add')).rejects.toMatchObject({ partialApply: true, message: 'bad value' });
    await expect(run(on({ '/ip/pool/add': trap }), '/interface/print', '/ip/pool/add')).rejects.toBe(trap);
    await expect(run(on({ '/interface/print': new Error('timed out') }), '/interface/print')).rejects.not.toHaveProperty('partialApply');
  });

  it('counts a write that timed out, which may have landed', async () => {
    await expect(run(on({ '/ip/pool/add': new Error('timed out') }), '/ip/pool/add')).rejects.toMatchObject({ partialApply: true });
  });

  it('gives the result, and leaves the connection as it was', async () => {
    const c = on({});
    const before = (c as unknown as { client: { execute: unknown } }).client.execute;
    expect(await run(c, '/ip/pool/add')).toBe('ok');
    expect((c as unknown as { client: { execute: unknown } }).client.execute).toBe(before);
  });
});

// ── Legacy CAPsMAN (#250) ────────────────────────────────────────────────────

import { legacyFixture } from '../__fixtures__/legacyCapsman';

describe('legacy CAPsMAN (#250)', () => {
  const noMenu = () => { throw Object.create(RouterOSTrapError.prototype, { message: { value: 'no such command' } }); };
  const on = (responses: Record<string, Record<string, string>[] | (() => never)>, device: Partial<DeviceRow> = {}) => {
    const collector = new DeviceCollector({ ...testDevice, ...device } as DeviceRow);
    const calls: { cmd: string; params: Record<string, string> }[] = [];
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string, params: Record<string, string> = {}) => {
        calls.push({ cmd, params });
        const r = responses[cmd];
        if (typeof r === 'function') return r();
        return r ?? [];
      }),
    };
    return { collector, calls };
  };

  beforeEach(() => { (query as jest.Mock).mockReset(); (query as jest.Mock).mockResolvedValue([]); });

  it('classifies a CHR running legacy CAPsMAN as a controller, even with the wifi menu present', async () => {
    const { collector } = on({ '/interface/wifi/print': [], '/caps-man/manager/print': legacyFixture.manager });
    expect(await collector.detectWifiRole()).toBe('controller');
    expect((collector as unknown as { capsmanFlavor: string }).capsmanFlavor).toBe('legacy');
  });

  it('classifies an RB951 handing wlan1 to a legacy controller as a CAP', async () => {
    const { collector } = on({
      '/interface/wifi/print': noMenu, '/interface/wireless/print': [{ name: 'wlan1' }],
      '/caps-man/manager/print': [{ enabled: 'false' }], '/interface/wireless/cap/print': legacyFixture.cap,
    });
    expect(await collector.detectWifiRole()).toBe('cap');
    expect((collector as unknown as { legacyCapIfaces: string[] }).legacyCapIfaces).toEqual(['wlan1']);
  });

  it('counts the radios a legacy CAP hands to its controller as the controller\'s (#517)', async () => {
    const { collector } = on({
      '/interface/wifi/print': noMenu,
      '/interface/wireless/print': [{ name: 'wlan1' }, { name: 'wlan2' }, { name: 'wlan3', 'master-interface': 'wlan1' }],
      '/caps-man/manager/print': [{ enabled: 'false' }], '/interface/wireless/cap/print': [{ enabled: 'true', interfaces: 'wlan1' }],
    });
    const { local, capsmanOwned } = await collector.partitionRadios();
    expect(capsmanOwned).toEqual(['wlan1']);
    expect(local.map((r) => r.name)).toEqual(['wlan2']);
  });

  it('makes no guest SSID on a legacy CAP whose radios all belong to the controller (#517)', async () => {
    const { collector, calls } = on({
      '/interface/wifi/print': noMenu, '/interface/wireless/print': [{ name: 'wlan1' }, { name: 'wlan2' }],
      '/caps-man/manager/print': [{ enabled: 'false' }], '/interface/wireless/cap/print': [{ enabled: 'true', interfaces: 'wlan1,wlan2' }],
    });
    await expect(collector.setupGuestNetwork({
      name: 'guest', gatewayCidr: '10.5.50.1/24', poolRange: '10.5.50.10-10.5.50.254', ssid: { ssid: 'Guest' },
    })).rejects.toThrow(/provisioned by CAPsMAN/);
    expect(calls.some((c) => c.cmd.endsWith('/add') || c.cmd.endsWith('/set'))).toBe(false);
  });

  it('still calls a plain legacy-wireless AP standalone', async () => {
    const { collector } = on({
      '/interface/wifi/print': noMenu, '/interface/wireless/print': [{ name: 'wlan1' }],
      '/caps-man/manager/print': [{ enabled: 'false' }], '/interface/wireless/cap/print': [{ enabled: 'false' }],
    });
    expect(await collector.detectWifiRole()).toBe('standalone');
  });

  it('leaves the newer CAPsMAN alone', async () => {
    const { collector } = on({
      '/interface/wifi/print': [{ name: 'wifi1' }], '/interface/wifi/capsman/print': [{ enabled: 'true' }],
      '/caps-man/manager/print': noMenu,
    });
    expect(await collector.detectWifiRole()).toBe('controller');
    expect((collector as unknown as { capsmanFlavor: string }).capsmanFlavor).toBe('wifi');
  });

  it('stores the radio against the RB951 by MAC, with its SSID, channel and clients', async () => {
    const { collector } = on({
      '/interface/wifi/print': [], '/caps-man/manager/print': legacyFixture.manager,
      '/caps-man/interface/print': legacyFixture.interface, '/caps-man/remote-cap/print': legacyFixture.remoteCap,
      '/caps-man/registration-table/print': legacyFixture.registrations,
    });
    (query as jest.Mock).mockImplementation(async (sql: string) =>
      sql.includes('FROM interfaces WHERE mac_address') ? [{ device_id: 42, mac_address: 'D4:CA:6D:BB:0E:57' }, { device_id: 1, mac_address: '00:0C:29:00:00:01' }] : []);
    await collector.collectCapsman();
    const insert = (query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('INSERT INTO capsman_radios'));
    expect(insert).toBeDefined();
    const p = insert![1];
    expect(p.slice(0, 6)).toEqual([1, 'D4:CA:6D:BB:0E:57', 'BonusRoom 2.4Ghz', '2412/20/gn', 'BonusRoom', 42]);
    expect(p.slice(7)).toEqual(['running-ap', 3, 3, 30, 'Laney Legacy', false]);
  });

  it('stores the controller\'s own radio as its own, local (#447)', async () => {
    const { collector } = on({
      '/interface/wifi/print': [], '/caps-man/manager/print': legacyFixture.manager,
      '/caps-man/interface/print': legacyFixture.interface, '/caps-man/remote-cap/print': legacyFixture.remoteCap,
      '/caps-man/registration-table/print': legacyFixture.registrations,
    });
    (query as jest.Mock).mockImplementation(async (sql: string) =>
      sql.includes('FROM interfaces WHERE mac_address') ? [{ device_id: 1, mac_address: 'D4:CA:6D:BB:0E:57' }] : []);
    await collector.collectCapsman();
    const p = (query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('INSERT INTO capsman_radios'))![1];
    expect(p[5]).toBe(1);
    expect(p[12]).toBe(true);
  });

  it('reads both when a CHR runs the newer and the legacy CAPsMAN together', async () => {
    const both = {
      '/interface/wifi/print': [], '/interface/wifi/capsman/print': [{ enabled: 'true' }],
      '/interface/wifi/radio/print': [{ 'radio-mac': '48:A9:8A:00:00:01', interface: 'cap-wifi1', local: 'false' }],
      '/interface/wifi/provisioning/print': [{ '.id': '*1', action: 'create-enabled' }],
      '/caps-man/manager/print': legacyFixture.manager,
      '/caps-man/interface/print': legacyFixture.interface, '/caps-man/remote-cap/print': legacyFixture.remoteCap,
      '/caps-man/registration-table/print': legacyFixture.registrations,
      '/caps-man/provisioning/print': [{ '.id': '*1', action: 'create-dynamic-enabled' }],
    };
    const { collector } = on(both);
    expect(await collector.detectWifiRole()).toBe('controller');
    expect((collector as unknown as { capsmanFlavor: string }).capsmanFlavor).toBe('both');
    await collector.collectCapsman();
    const calls = (query as jest.Mock).mock.calls;
    const radioMacs = calls.filter(([sql]) => String(sql).includes('INSERT INTO capsman_radios')).map(([, p]) => p[1]);
    expect(radioMacs.sort()).toEqual(['48:A9:8A:00:00:01', 'D4:CA:6D:BB:0E:57']);
    // One removal, against both lists — not one per CAPsMAN deleting the other's.
    const prunes = calls.filter(([sql]) => String(sql).includes('DELETE FROM capsman_radios'));
    expect(prunes).toHaveLength(1);
    expect([...prunes[0][1][1]].sort()).toEqual(['48:A9:8A:00:00:01', 'D4:CA:6D:BB:0E:57']);
    // Rule ids restart at *1 in each tree.
    const provIds = calls.filter(([sql]) => String(sql).includes('INSERT INTO capsman_provisioning')).map(([, p]) => p[1]);
    expect(provIds.sort()).toEqual(['*1', 'legacy:*1']);
  });

  it('removes nothing when one of the two could not be read', async () => {
    const { collector } = on({
      '/interface/wifi/print': [], '/interface/wifi/capsman/print': [{ enabled: 'true' }],
      '/interface/wifi/radio/print': [{ 'radio-mac': '48:A9:8A:00:00:01', interface: 'cap-wifi1', local: 'false' }],
      '/caps-man/manager/print': legacyFixture.manager,
      '/caps-man/interface/print': () => { throw new Error('timeout'); },
    });
    await collector.collectCapsman();
    expect((query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('DELETE FROM capsman_radios'))).toBe(false);
  });

  it("lists the controller's clients, named by their registration comment", async () => {
    const { collector, calls } = on({
      '/interface/wifi/print': [], '/caps-man/registration-table/print': legacyFixture.registrations,
    }, { capsman_flavor: 'legacy' } as Partial<DeviceRow>);
    await collector.updateClients();
    expect(calls.find((c) => c.cmd === '/caps-man/registration-table/print')?.params).toEqual({ stats: '' });
    const inserts = clientRows();
    const iphone = inserts.find(([, params]) => params[1] === '38:9c:b2:3d:9b:19');
    expect(iphone).toBeDefined();
    expect(iphone![1][2]).toBe("Matt's iPhone 15");      // hostname
    expect(iphone![1][4]).toBe('BonusRoom 2.4Ghz');       // interface
    expect(iphone![1][8]).toBeNull();                     // no signal without stats
  });

  it('takes signal, address and traffic from the stats the reporter sent', async () => {
    const { collector } = on({
      '/interface/wifi/print': [], '/caps-man/registration-table/print': legacyFixture.registrationsStats,
    }, { capsman_flavor: 'legacy' } as Partial<DeviceRow>);
    await collector.updateClients();
    const inserts = clientRows();
    const fireTv = inserts.find(([, params]) => params[1] === '9c:c8:e9:53:ba:f0')![1];
    expect(fireTv[2]).toBe('BonusRoom FireTV Stick 4k Max');
    expect(fireTv[3]).toBe('110.87.22.10');               // last-ip: the CHR isn't the DHCP server
    expect(fireTv[6]).toBe(150684303);                    // tx: what the AP sent the streaming stick
    expect(fireTv[7]).toBe(19365193);                     // rx
    expect(fireTv[8]).toBe(-70);
    expect(fireTv[10]).toBe(130_000_000);                 // tx rate "130Mbps-20MHz/2S" (#252)
    expect(fireTv[11]).toBe(1_000_000);                   // rx rate "1Mbps"
  });

  it("a station's upstream access point isn't one of its clients (#514)", async () => {
    const router = '48:a9:8a:00:00:aa';
    const { collector } = on({
      '/interface/wifi/print': noMenu, '/interface/wireless/print': [{ name: 'wlan1' }, { name: 'wlan2' }],
      '/interface/wireless/registration-table/print': [
        { 'mac-address': router.toUpperCase(), interface: 'wlan1', ap: 'true', 'signal-strength': '-60dBm', 'last-ip': '10.99.0.1' },
        { 'mac-address': 'AA:BB:CC:00:00:01', interface: 'wlan2', ap: 'false', 'signal-strength': '-50dBm' },
      ],
      '/interface/bridge/host/print': [{ 'mac-address': router.toUpperCase(), 'on-interface': 'wlan1', dynamic: 'true' }],
      '/ip/arp/print': [{ 'mac-address': router.toUpperCase(), address: '192.168.88.1', interface: 'bridge', status: 'reachable', dynamic: 'true' }],
    });
    await collector.updateClients();
    const macs = clientRows().map(([, params]) => params[1]);
    expect(macs).toEqual(['aa:bb:cc:00:00:01']);
  });

  it("a DHCP server's own ARP entry doesn't bring a client online once the bridge no longer hears it (#703)", async () => {
    const entry = (mac: string, address: string) => ({ 'mac-address': mac, address, interface: 'vlan10', status: 'permanent', dhcp: 'true' });
    const { collector } = on({
      '/interface/wifi/print': noMenu,
      '/ip/arp/print': [entry('02:00:00:00:00:01', '192.0.2.11'), entry('02:00:00:00:00:02', '192.0.2.12')],
      '/interface/bridge/host/print': [{ 'mac-address': '02:00:00:00:00:02', bridge: 'bridge1', 'on-interface': 'ether2', dynamic: 'true' }],
      '/interface/vlan/print': [{ name: 'vlan10', interface: 'bridge1' }],
    });
    await collector.updateClients();
    expect(clientRows().map(([, params]) => params[1])).toEqual(['02:00:00:00:00:02']);
  });
});

// ── Bonds: only a failure after a write is a partial apply ─────────────────────

describe('bond create/remove failures', () => {
  // A !trap: the device answered and refused, so nothing was written.
  const trap = (message: string) => Object.create(RouterOSTrapError.prototype, { message: { value: message } }) as Error;
  /** A collector whose `failOn` command rejects with `error`; the rest answer from `responses`. */
  function bondCollector(
    responses: Record<string, Record<string, string>[]>, failOn: string, error: string | Error = trap('failure: already have interface with such name'),
  ) {
    const collector = new DeviceCollector(testDevice);
    const calls: string[] = [];
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string) => {
        calls.push(cmd);
        if (cmd === failOn) throw typeof error === 'string' ? new Error(error) : error;
        return responses[cmd] ?? [];
      }),
    };
    return { collector, calls };
  }
  const bridged = { '/interface/bridge/port/print': [{ '.id': '*1', interface: 'ether2', bridge: 'bridge' }] };
  const bond = { '/interface/bonding/print': [{ '.id': '*b', name: 'bond1', slaves: 'ether2,ether3' }] };

  it('create: a rejection before anything was written is a plain failure', async () => {
    const { collector } = bondCollector({}, '/interface/bonding/add');
    const err = await collector.createBond('bond1', ['ether2', 'ether3'], '802.3ad', {}).catch((e) => e);
    expect(isPartialApply(err)).toBe(false);
    expect((err as Error).message).toMatch(/already have/);
  });

  it('create: a rejected first port removal is a plain failure', async () => {
    const { collector } = bondCollector(bridged, '/interface/bridge/port/remove');
    const err = await collector.createBond('bond1', ['ether2'], '802.3ad', {}).catch((e) => e);
    expect(isPartialApply(err)).toBe(false);
  });

  it('create: a failure after the slaves left the bridge is partial', async () => {
    const { collector } = bondCollector(bridged, '/interface/bonding/add');
    const err = await collector.createBond('bond1', ['ether2'], '802.3ad', {}).catch((e) => e);
    expect(isPartialApply(err)).toBe(true);
  });

  it('create: a lost reply on the first write is partial (it may have landed)', async () => {
    const { collector } = bondCollector({}, '/interface/bonding/add', 'Read timeout waiting for API response');
    const err = await collector.createBond('bond1', ['ether2'], '802.3ad', {}).catch((e) => e);
    expect(isPartialApply(err)).toBe(true);
  });

  it('remove: a rejected bridge-port removal is a plain failure', async () => {
    const { collector } = bondCollector({ ...bond, ...bridged }, '/interface/bridge/port/remove');
    const err = await collector.deleteBond('bond1').catch((e) => e);
    expect(isPartialApply(err)).toBe(false);
  });

  it('remove: an unbridged bond whose removal is rejected is a plain failure', async () => {
    const { collector } = bondCollector(bond, '/interface/bonding/remove');
    const err = await collector.deleteBond('bond1').catch((e) => e);
    expect(isPartialApply(err)).toBe(false);
  });

  it('remove: a rejection after the bond left the bridge is partial', async () => {
    const { collector } = bondCollector({ ...bond, ...bridged }, '/interface/bonding/remove');
    const err = await collector.deleteBond('bond1').catch((e) => e);
    expect(isPartialApply(err)).toBe(true);
  });
});

// ── disconnectWirelessClient (#338) ───────────────────────────────────────────

describe('disconnectWirelessClient', () => {
  function withTables(tables: Record<string, Record<string, string>[] | null>) {
    const collector = new DeviceCollector(testDevice);
    const removed: Array<[string, string]> = [];
    const execute = jest.fn(async (cmd: string, params?: Record<string, string>) => {
      const menu = cmd.replace(/\/(print|remove)$/, '');
      if (cmd.endsWith('/print')) {
        const rows = tables[menu];
        if (rows === null || rows === undefined) throw new Error('no such command prefix');
        return rows;
      }
      removed.push([menu, params?.['.id'] ?? '']);
      return [];
    });
    (collector as unknown as { client: { execute: typeof execute } }).client = { execute };
    return { collector, removed };
  }

  it('removes the matching entry from the wifi package table, case-insensitively', async () => {
    const { collector, removed } = withTables({
      '/interface/wifi/registration-table': [
        { '.id': '*A', 'mac-address': 'AA:BB:CC:00:11:22' },
        { '.id': '*B', 'mac-address': 'AA:BB:CC:00:11:33' },
      ],
      '/interface/wireless/registration-table': null,
      '/caps-man/registration-table': null,
    });
    expect(await collector.disconnectWirelessClient('aa:bb:cc:00:11:22')).toBe(1);
    expect(removed).toEqual([['/interface/wifi/registration-table', '*A']]);
  });

  it('covers legacy wireless and a legacy CAPsMAN controller, every matching entry', async () => {
    const { collector, removed } = withTables({
      '/interface/wifi/registration-table': null,
      '/interface/wireless/registration-table': [{ '.id': '*1', 'mac-address': 'AA:BB:CC:00:11:22' }],
      '/caps-man/registration-table': [
        { '.id': '*7', 'mac-address': 'aa:bb:cc:00:11:22' },
        { '.id': '*8', 'mac-address': 'AA:BB:CC:00:11:99' },
      ],
    });
    expect(await collector.disconnectWirelessClient('aa:bb:cc:00:11:22')).toBe(2);
    expect(removed).toEqual([['/interface/wireless/registration-table', '*1'], ['/caps-man/registration-table', '*7']]);
  });

  it('returns 0 and removes nothing when the client is not registered', async () => {
    const { collector, removed } = withTables({
      '/interface/wifi/registration-table': [{ '.id': '*A', 'mac-address': 'AA:BB:CC:00:11:33' }],
      '/interface/wireless/registration-table': null,
      '/caps-man/registration-table': null,
    });
    expect(await collector.disconnectWirelessClient('aa:bb:cc:00:11:22')).toBe(0);
    expect(removed).toEqual([]);
  });
});

// ── legacy wireless scan: privacy flag via a script (#295) ────────────────────

describe('scanWireless on the legacy package (#295)', () => {
  const apiRows = [{ '.section': '0', address: 'A4:16:E7:92:06:78', channel: '2412/20-Ce/gn', ssid: 'Home', sig: '-83', nf: '-101', snr: '18' }];
  const scriptOut = 'A4:16:E7:92:06:78|true|-83|-101|18|2412/20-Ce/gn|Home\r\n';

  function make(id: number, opts: { api?: Record<string, string>[]; script?: () => Promise<string> }) {
    const c = new DeviceCollector({ ...testDevice, id });
    (c as unknown as { detectWifiPackage: () => Promise<string> }).detectWifiPackage = async () => 'wireless';
    const client = {
      executeStreaming: jest.fn(async () => opts.api ?? apiRows),
      runScript: jest.fn(opts.script ?? (async () => scriptOut)),
    };
    (c as unknown as { client: typeof client }).client = client;
    return { c, client };
  }

  it('runs the scan as a script when the API reply has no privacy flag, then goes straight to the script', async () => {
    const first = make(9101, {});
    const rows = await first.c.scanWireless('wlan1', 5_000);
    expect(rows[0]).toMatchObject({ address: 'A4:16:E7:92:06:78', privacy: 'true' });
    expect(first.client.executeStreaming).toHaveBeenCalledTimes(1);
    expect(first.client.runScript).toHaveBeenCalledTimes(1);

    const second = make(9101, {});
    await second.c.scanWireless('wlan1', 5_000);
    expect(second.client.executeStreaming).not.toHaveBeenCalled();
    expect(second.client.runScript).toHaveBeenCalledTimes(1);
  });

  it('keeps the API rows, and stops trying the script, when the script fails', async () => {
    const first = make(9102, { script: async () => { throw new Error('no such command'); } });
    expect(await first.c.scanWireless('wlan1', 5_000)).toEqual(apiRows);
    const second = make(9102, {});
    expect(await second.c.scanWireless('wlan1', 5_000)).toEqual(apiRows);
    expect(second.client.runScript).not.toHaveBeenCalled();
  });

  it('never runs the script when the API reply already has the privacy flag', async () => {
    const withPrivacy = [{ ...apiRows[0], privacy: 'true' }];
    const { c, client } = make(9103, { api: withPrivacy });
    expect(await c.scanWireless('wlan1', 5_000)).toEqual(withPrivacy);
    expect(client.runScript).not.toHaveBeenCalled();
  });
});

// ── collectStp: a bond's role reaches its members' links (#363) ───────────────

describe('collectStp with a bonded root port (#363)', () => {
  it('marks the links stored under the bond members', async () => {
    const c = new DeviceCollector({ ...testDevice, id: 9201 });
    const execute = jest.fn(async (cmd: string) => {
      if (cmd === '/interface/bridge/print') return [{ name: 'bridge' }];
      if (cmd === '/interface/bridge/port/print') return [{ '.id': '*1', interface: 'Po1', bridge: 'bridge', role: 'root-port' }];
      return [];
    });
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockImplementation(async (sql: string) =>
      /type = 'bond'/.test(sql) ? [{ name: 'Po1', slaves: 'sfp-sfpplus1,sfp-sfpplus2' }] : []);
    await c.collectStp();
    const update = q.mock.calls.find(([sql]) => /UPDATE topology_links/.test(sql) && /stp_role/.test(sql));
    expect(update).toBeDefined();
    expect(update![0]).toContain('from_interface = ANY($6::text[])');
    expect(update![1]).toEqual([9201, 'Po1', 'root', 'forwarding', 'bridge', ['sfp-sfpplus1', 'sfp-sfpplus2']]);
    q.mockReset();
  });
});

describe('collectNeighbors keeps the spanning-tree roles', () => {
  it('stores the physical port of a computer RouterOS lists on "ether4,bridge" (#750)', async () => {
    const c = new DeviceCollector({ ...testDevice, id: 9203 });
    const execute = jest.fn(async (cmd: string) => cmd === '/ip/neighbor/print'
      ? [{ interface: 'ether4,bridge', identity: '', platform: '', 'system-caps': '', 'system-caps-enabled': '', 'mac-address': 'AA:00:00:00:00:04', 'discovered-by': 'lldp' }]
      : []);
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockResolvedValue([]);
    (buildServerArpMap as jest.Mock).mockResolvedValueOnce({});
    await c.collectNeighbors();
    const insert = q.mock.calls.find(([sql]) => /INSERT INTO topology_links/.test(sql))![1] as unknown[];
    expect(insert[1]).toBe('ether4');
    expect(insert[14]).toBeNull();
    q.mockReset();
  });

  it('writes each port\'s role back onto the rebuilt links', async () => {
    const c = new DeviceCollector({ ...testDevice, id: 9202 });
    const execute = jest.fn(async (cmd: string) => cmd === '/ip/neighbor/print'
      ? [{ interface: 'sfp28-2,bridge', identity: 'core', address: '192.0.2.40', 'mac-address': 'F4:1E:57:00:00:01', 'discovered-by': 'lldp' },
         { interface: 'ether5,bridge', identity: 'ap', address: '192.0.2.41', 'mac-address': 'F4:1E:57:00:00:02', 'discovered-by': 'mndp' }]
      : []);
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockImplementation(async (sql: string) => /DELETE FROM topology_links/.test(sql)
      ? [{ from_interface: 'sfp28-2', stp_role: 'root', stp_state: 'forwarding', bridge_name: 'bridge' },
         { from_interface: 'ether9', stp_role: null, stp_state: null, bridge_name: null }]
      : []);
    await c.collectNeighbors();
    const inserts = q.mock.calls.filter(([sql]) => /INSERT INTO topology_links/.test(sql)).map(([, p]) => p as unknown[]);
    expect(inserts).toHaveLength(2);
    expect(inserts[0][1]).toBe('sfp28-2');
    expect(inserts[0].slice(11, 14)).toEqual(['root', 'forwarding', 'bridge']);
    expect(inserts[0][14]).toBeNull(); // heard on the port itself, not through a VLAN
    // A port the spanning-tree read hasn't seen yet gets its role on the next read.
    expect(inserts[1][1]).toBe('ether5');
    expect(inserts[1].slice(11, 14)).toEqual([null, null, null]);
    q.mockReset();
  });
});

// ── Wireless role checked again (#365) ───────────────────────────────────────

describe('a device without a wireless role is checked again (#365)', () => {
  const trap = () => { throw Object.create(RouterOSTrapError.prototype, { message: { value: 'no such command' } }); };
  const timeout = () => { throw new Error('Timed out'); };
  const make = (device: Partial<DeviceRow> & Record<string, unknown>, responses: Record<string, Record<string, string>[] | (() => never)> = {}) => {
    const collector = new DeviceCollector({ ...testDevice, ...device } as DeviceRow);
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string) => {
        const r = responses[cmd];
        if (typeof r === 'function') return r();
        return r ?? [];
      }),
    };
    return collector;
  };
  const should = (c: DeviceCollector, recheck?: boolean) =>
    (c as unknown as { shouldCollectWireless: (r?: boolean) => boolean }).shouldCollectWireless(recheck);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

  beforeEach(() => { (query as jest.Mock).mockReset(); (query as jest.Mock).mockResolvedValue([]); });

  it('looks again after a day, and on a manual Sync, not on every poll', () => {
    const none = { wifi_role: 'none', wifi_role_probe: 4 };
    expect(should(make({ ...none, wifi_role_checked_at: hoursAgo(2) }))).toBe(false);
    expect(should(make({ ...none, wifi_role_checked_at: hoursAgo(2) }), true)).toBe(true);
    expect(should(make({ ...none, wifi_role_checked_at: hoursAgo(25) }))).toBe(true);
    // Recorded before the check was dated: looked at once more.
    expect(should(make({ ...none, wifi_role_checked_at: null }))).toBe(true);
    // A device with a role is read on every slow poll, as before.
    expect(should(make({ wifi_role: 'controller', wifi_role_probe: 4, wifi_role_checked_at: hoursAgo(1) }))).toBe(true);
  });

  it('finds CAPsMAN switched on since, and dates the check', async () => {
    const c = make({ wifi_role: 'none', wifi_role_probe: 4, wifi_role_checked_at: hoursAgo(30) }, {
      '/interface/wifi/print': [], '/interface/wireless/print': trap,
      '/interface/wifi/capsman/print': [{ enabled: 'yes' }], '/interface/wifi/cap/print': [{ enabled: 'no' }],
      '/caps-man/manager/print': trap,
    });
    await c.collectWirelessInterfaces();
    const update = (query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('UPDATE devices SET wifi_role'));
    expect(update![0]).toContain('wifi_role_checked_at = NOW()');
    expect(update![1].slice(0, 3)).toEqual([1, 'controller', 'wifi']);
  });

  it('reads the channel in use of a legacy radio set to auto (#706)', async () => {
    const c = make({ wifi_role: 'standalone', wifi_role_probe: 4 }, {
      '/interface/wifi/print': trap, '/caps-man/manager/print': [{ enabled: 'no' }], '/interface/wireless/cap/print': [{ enabled: 'no' }],
      '/interface/wireless/print': [
        { name: 'wlan1', frequency: '2437', band: '2ghz-b/g/n', 'channel-width': '20/40mhz-XX', disabled: 'false' },
        { name: 'wlan2', frequency: 'auto', band: '5ghz-a/n/ac', 'channel-width': '20/40/80mhz-XXXX', disabled: 'false' },
        { name: 'wlan4', 'master-interface': 'wlan2', disabled: 'false' },
        { name: 'wlan5', frequency: 'auto', disabled: 'true' },
      ],
      '/interface/wireless/monitor': [{ status: 'running-ap', channel: '5180/20-Ceee/ac(28dBm)' }],
    });
    await c.collectWirelessInterfaces();
    const rows = (query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO wireless_interfaces'));
    expect(Object.fromEntries(rows.map(([, v]) => [v[1], v[5]]))).toEqual({ wlan1: 2437, wlan2: 5180, wlan4: 5180, wlan5: null });
    const execute = (c as unknown as { client: { execute: jest.Mock } }).client.execute;
    expect(execute.mock.calls.filter(([cmd]) => cmd === '/interface/wireless/monitor')).toEqual([
      ['/interface/wireless/monitor', { numbers: 'wlan2', once: '' }],
    ]);
  });

  it('parses the legacy monitor channel', () => {
    expect(parseLegacyMonitorChannel('5180/20-Ceee/ac(28dBm)')).toEqual({ frequency: 5180, width: '80mhz' });
    expect(parseLegacyMonitorChannel('5500/20-eeeeCeee/ac/DP(27dBm)')).toEqual({ frequency: 5500, width: '160mhz' });
    expect(parseLegacyMonitorChannel('2412/20-Ce/gn(17dBm)')).toEqual({ frequency: 2412, width: '40mhz' });
    expect(parseLegacyMonitorChannel('2412/20/gn(17dBm)')).toEqual({ frequency: 2412, width: '20mhz' });
    expect(parseLegacyMonitorChannel('')).toBeNull();
  });

  it('records nothing when the wireless menus time out', async () => {
    // Both time out: not "no wireless".
    const both = make({ wifi_role: null }, { '/interface/wifi/print': timeout, '/interface/wireless/print': timeout });
    await both.collectWirelessInterfaces();
    // The wifi menu times out and the legacy one answers empty: not a router
    // with the legacy package and no radios.
    const wifiOnly = make({ wifi_role: null }, {
      '/interface/wifi/print': timeout, '/interface/wireless/print': [], '/caps-man/manager/print': trap,
    });
    await wifiOnly.collectWirelessInterfaces();
    expect((query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('UPDATE devices SET wifi_role'))).toHaveLength(0);
    // A device that refuses both menus has no wireless, and that is recorded.
    const neither = make({ wifi_role: null }, { '/interface/wifi/print': trap, '/interface/wireless/print': trap });
    await neither.collectWirelessInterfaces();
    const update = (query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('UPDATE devices SET wifi_role'));
    expect(update![1].slice(0, 3)).toEqual([1, 'none', 'none']);
  });
});

describe('a recorded wireless role isn\'t dropped on one bad read (#365)', () => {
  const missing = () => { throw new RouterOSTrapError('no such command or directory (caps-man)', '0'); };
  const interrupted = () => { throw new RouterOSTrapError('interrupted', '2'); };
  const make = (device: Partial<DeviceRow> & Record<string, unknown>, responses: Record<string, Record<string, string>[] | (() => never)>) => {
    const collector = new DeviceCollector({ ...testDevice, ...device } as DeviceRow);
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string) => {
        const r = responses[cmd];
        if (typeof r === 'function') return r();
        return r ?? [];
      }),
    };
    return collector;
  };
  const sql = (text: string) => (query as jest.Mock).mock.calls.filter(([s]) => String(s).includes(text));
  // An RB5009 on RouterOS 7.25: the wifi menu with no radios, no legacy package.
  const rb5009 = (capsman: Record<string, string>[] | (() => never)) => ({
    '/interface/wifi/print': [], '/interface/wireless/print': missing,
    '/interface/wifi/capsman/print': capsman, '/interface/wifi/cap/print': [{ enabled: 'no' }],
    '/caps-man/manager/print': missing,
  });
  const controller = (id: number) => ({ id, wifi_role: 'controller', wifi_role_probe: 4, capsman_flavor: 'wifi' });

  beforeEach(() => { (query as jest.Mock).mockReset(); (query as jest.Mock).mockResolvedValue([]); });

  it('tells "no such menu" from other traps', () => {
    expect(isNoSuchCommand(new RouterOSTrapError('no such command or directory (wireless)', '0'))).toBe(true);
    expect(isNoSuchCommand(new RouterOSTrapError('no such command prefix'))).toBe(true);
    expect(isNoSuchCommand(new RouterOSTrapError('interrupted', '2'))).toBe(false);
    expect(isNoSuchCommand(new RouterOSTrapError('not enough permissions (9)', '4'))).toBe(false);
    expect(isNoSuchCommand(new Error('Timed out'))).toBe(false);
  });

  it('an interrupted read records nothing and keeps the CAP inventory', async () => {
    const c = make(controller(101), rb5009(interrupted));
    await c.collectWirelessInterfaces();
    await c.collectCapsman();
    expect(sql('UPDATE devices SET wifi_role')).toHaveLength(0);
    expect(sql('DELETE FROM capsman_radios')).toHaveLength(0);
    // An interrupted package read doesn't make a 'none' either.
    const pkg = make(controller(102), { '/interface/wifi/print': interrupted, '/interface/wireless/print': missing });
    await pkg.collectWirelessInterfaces();
    expect(sql('UPDATE devices SET wifi_role')).toHaveLength(0);
  });

  it('a controller read as none once keeps its role until the next check agrees', async () => {
    const first = make(controller(103), rb5009([{ enabled: 'no' }]));
    expect(await first.detectWifiRole()).toBe('controller');
    await first.collectWirelessInterfaces();
    await first.collectCapsman();
    expect(sql('UPDATE devices SET wifi_role')).toHaveLength(0);
    expect(sql('DELETE FROM capsman_radios')).toHaveLength(0);

    const second = make(controller(103), rb5009([{ enabled: 'no' }]));
    await second.collectWirelessInterfaces();
    await second.collectCapsman();
    expect(sql('UPDATE devices SET wifi_role')[0][1].slice(0, 3)).toEqual([103, 'none', 'wifi']);
    expect(sql('DELETE FROM capsman_radios')).toHaveLength(1);
  });

  it('an answer matching the recorded role clears a pending change', async () => {
    await make(controller(104), rb5009([{ enabled: 'no' }])).detectWifiRole();     // held
    expect(await make(controller(104), rb5009([{ enabled: 'yes' }])).detectWifiRole()).toBe('controller');
    // The next 'none' is a first sighting again, not a second one.
    expect(await make(controller(104), rb5009([{ enabled: 'no' }])).detectWifiRole()).toBe('controller');
  });

  it('a role found where none was recorded is taken at once', async () => {
    const c = make({ id: 105, wifi_role: 'none', wifi_role_probe: 4 }, rb5009([{ enabled: 'yes' }]));
    await c.collectWirelessInterfaces();
    expect(sql('UPDATE devices SET wifi_role')[0][1].slice(0, 3)).toEqual([105, 'controller', 'wifi']);
  });
});

describe('a virtual AP without a band of its own shows its radio\'s (Site Wi-Fi)', () => {
  const missing = () => { throw new RouterOSTrapError('no such command or directory (wireless)', '0'); };
  const wifiPrint = [
    { name: 'wifi1', 'channel.band': '2ghz-ax', 'configuration.ssid': 'home' },
    { name: 'wifi3', 'master-interface': 'wifi1', 'configuration.ssid': 'Office', comment: 'mtm-site-wifi:a1b2c3d4:6' },
    { name: 'wifi5', 'master-interface': 'wifi1', 'configuration.ssid': 'IoT', 'channel.band': '2ghz-n' },
  ];
  const make = () => {
    const collector = new DeviceCollector({ ...testDevice, wifi_role: 'standalone' } as DeviceRow);
    (collector as unknown as { client: { execute: jest.Mock } }).client = {
      execute: jest.fn(async (cmd: string) => {
        if (cmd === '/interface/wireless/print' || cmd === '/caps-man/manager/print') return missing();
        if (cmd === '/interface/wifi/print') return wifiPrint;
        return [];
      }),
    };
    return collector;
  };

  beforeEach(() => { (query as jest.Mock).mockReset(); (query as jest.Mock).mockResolvedValue([]); });

  it('on the live read', async () => {
    const bands = Object.fromEntries((await make().getWirelessInterfaces()).map((i) => [i['name'], i['band']]));
    expect(bands).toEqual({ wifi1: '2ghz-ax', wifi3: '2ghz-ax', wifi5: '2ghz-n' });
  });

  it('in the cache', async () => {
    await make().collectWirelessInterfaces();
    const rows = (query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO wireless_interfaces'));
    expect(Object.fromEntries(rows.map(([, p]) => [p[1], p[4]]))).toEqual({ wifi1: '2ghz-ax', wifi3: '2ghz-ax', wifi5: '2ghz-n' });
  });
});

// ── RouterBOOT upgrade pending (#372) ─────────────────────────────────────────

describe('checkRouterboardUpgrade', () => {
  const withRouterboard = (current: string, upgrade: string) => {
    const c = new DeviceCollector(testDevice);
    (c as unknown as { client: { execute: jest.Mock } }).client.execute =
      jest.fn(async () => [{ 'current-firmware': current, 'upgrade-firmware': upgrade }]);
    return c;
  };

  it('is pending only when RouterOS offers a newer RouterBOOT', async () => {
    expect((await withRouterboard('7.24.5', '7.25').checkRouterboardUpgrade()).upgradeAvailable).toBe(true);
    expect((await withRouterboard('7.25', '7.25').checkRouterboardUpgrade()).upgradeAvailable).toBe(false);
    // After a RouterOS downgrade the offered firmware is older: not an upgrade.
    expect((await withRouterboard('7.25', '7.24.5').checkRouterboardUpgrade()).upgradeAvailable).toBe(false);
    expect((await withRouterboard('7.24', '7.24.0').checkRouterboardUpgrade()).upgradeAvailable).toBe(false);
  });
});

// ── User Manager checked on Sync ─────────────────────────────────────────────

describe('checking for User Manager', () => {
  const run = async (now: boolean, checkedAt: Date | null) => {
    const c = new DeviceCollector({ ...testDevice, id: 9301, user_manager_checked_at: checkedAt } as DeviceRow);
    const execute = jest.fn(async (cmd: string) => (cmd === '/user-manager/print' ? [{ enabled: 'yes' }] : []));
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockResolvedValue([]);
    await (c as unknown as { checkUserManager: (now?: boolean) => Promise<void> }).checkUserManager(now);
    const update = q.mock.calls.find(([sql]) => /SET user_manager = \$2/.test(sql));
    q.mockReset();
    return { asked: execute.mock.calls.length > 0, update };
  };

  it('a Sync asks even when it was checked an hour ago', async () => {
    const { asked, update } = await run(true, new Date(Date.now() - 3_600_000));
    expect(asked).toBe(true);
    expect(update![1]).toEqual([9301, true]);
  });

  it('the slow poll waits a day between checks', async () => {
    expect((await run(false, new Date(Date.now() - 3_600_000))).asked).toBe(false);
    expect((await run(false, new Date(Date.now() - 2 * 86_400_000))).asked).toBe(true);
  });
});

// ── Tunnels and PPP (#310) ────────────────────────────────────────────────────

describe('collecting tunnels', () => {
  const run = async (replies: Array<{ rows?: Record<string, string>[]; error?: Error }>) => {
    const c = new DeviceCollector({ ...testDevice, id: 9310 } as DeviceRow);
    const executeMany = jest.fn(async () => replies);
    (c as unknown as { client: { executeMany: typeof executeMany } }).client = { executeMany };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockResolvedValue([]);
    await c.collectTunnels();
    const calls = q.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
    q.mockReset();
    return { calls, reads: (executeMany.mock.calls[0] as unknown[] | undefined)?.[0] as { command: string }[] | undefined };
  };
  const empty = (): Array<{ rows?: Record<string, string>[]; error?: Error }> => Array.from({ length: 8 }, () => ({ rows: [] }));

  it('reads all eight menus in one round trip and stores the rows in one statement', async () => {
    const replies = empty();
    replies[5] = { rows: [{ name: 'eoip-hq', 'remote-address': '192.0.2.2', running: 'true', 'ipsec-secret': 'SUPERSECRET' }] };
    replies[3] = { rows: [{ '.id': '*1', name: 'cust1', service: 'pppoe', address: '100.64.0.10' }] };
    const { calls, reads } = await run(replies);
    expect(reads?.map((r) => r.command)).toContain('/interface/eoip/print');
    const insert = calls.find((c) => c.sql.includes('INSERT INTO device_tunnels'))!;
    expect(insert.params[0]).toBe(9310);
    expect(JSON.parse(insert.params[1] as string).map((r: { kind: string }) => r.kind).sort()).toEqual(['eoip', 'ppp-session']);
    expect(insert.params[1]).not.toContain('SUPERSECRET');
    expect(calls.some((c) => c.sql.includes('DELETE FROM device_tunnels t'))).toBe(true);
  });

  it('counts a missing menu as empty, and clears a device with nothing', async () => {
    const replies = empty();
    replies[0] = { error: new RouterOSTrapError('no such command or directory (ipsec)', '0') };
    const { calls } = await run(replies);
    expect(calls.map((c) => c.sql.trim()).filter((sql) => sql.includes('device_tunnels')))
      .toEqual(['DELETE FROM device_tunnels WHERE device_id = $1']);
    // No VPN users either: any stored ones go offline (Discussion #486).
    const off = calls.find((c) => c.sql.includes("client_type = 'vpn'") && c.sql.includes('active = FALSE'))!;
    expect(off.params).toEqual([9310, []]);
  });

  it('stores VPN users and PPPoE subscribers from the PPP sessions it read (Discussions #486, #507)', async () => {
    const replies = empty();
    replies[3] = { rows: [
      { '.id': '*1', name: 'cust1', service: 'pppoe', address: '100.64.0.10' },
      { '.id': '*2', name: 'anna', service: 'l2tp', address: '10.9.0.10', 'caller-id': '198.51.100.7', uptime: '5m' },
    ] };
    const { calls } = await run(replies);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO clients'))!;
    const rows = JSON.parse(insert.params[1] as string) as { key: string; name: string; ip: string; vpn: { service: string } }[];
    expect(rows.map((r) => [r.name, r.ip, r.vpn.service])).toEqual([['cust1', '100.64.0.10', 'pppoe'], ['anna', '10.9.0.10', 'l2tp']]);
    expect(rows.every((r) => /^vpn-[0-9a-f]{13}$/.test(r.key))).toBe(true);
  });

  it('keeps what was stored when a read fails for another reason', async () => {
    const replies = empty();
    replies[3] = { error: new RouterOSTrapError('interrupted', '2') };
    expect((await run(replies)).calls).toEqual([]);
  });
});

// ── MLAG (#376) ──────────────────────────────────────────────────────────────

describe('collecting MLAG', () => {
  const run = async (bridges: Record<string, string>[]) => {
    const c = new DeviceCollector({ ...testDevice, id: 9376 } as DeviceRow);
    const execute = jest.fn(async (cmd: string, params?: Record<string, string>) => {
      if (cmd === '/interface/bonding/print') return [
        { name: 'Po15', slaves: 'sfp-sfpplus15,sfp-sfpplus16', running: 'true' },
        { name: 'Po10', slaves: 'sfp-sfpplus10', 'mlag-id': '10', running: 'true' },
        { name: 'bond-x', slaves: 'ether1', running: 'true' },
      ];
      if (cmd === '/interface/bonding/monitor') return params?.numbers === 'Po10'
        ? [{ 'active-ports': 'sfp-sfpplus10', 'lacp-partner-system-id': 'd0:ea:11:ef:6c:02' }]
        : [{ 'active-ports': 'sfp-sfpplus15', 'inactive-ports': 'sfp-sfpplus16' }];
      if (cmd === '/interface/bridge/vlan/print') return [
        { bridge: 'bridge', 'vlan-ids': '1', 'current-tagged': '', 'current-untagged': 'Po10' },
        { bridge: 'bridge', 'vlan-ids': '20,30', 'current-tagged': 'Po10,Po15' },
      ];
      return [];
    });
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockResolvedValue([]);
    await (c as unknown as { collectMlag: (b: Record<string, string>[]) => Promise<void> }).collectMlag(bridges);
    const calls = q.mock.calls.map(([sql, params]) => ({ sql: String(sql), params: params as unknown[] }));
    q.mockReset();
    return { calls, asked: execute.mock.calls.map(([cmd]) => cmd) };
  };

  it('reads nothing on a device without MLAG, and clears what it had', async () => {
    const { calls, asked } = await run([{ name: 'bridge' }]);
    expect(asked).toEqual([]);
    expect(calls.map((c) => c.sql)).toEqual(['DELETE FROM mlag_bonds WHERE device_id = $1']);
  });

  it('stores the MLAG bonds and the peer link, and the VLANs the peer link is missing', async () => {
    const { calls } = await run([{ name: 'bridge', 'mlag-peer-port': 'Po15' }]);
    const inserts = calls.filter((c) => c.sql.includes('INSERT INTO mlag_bonds'));
    expect(inserts.map((c) => [c.params[1], c.params[3], c.params[4]])).toEqual([['Po15', null, true], ['Po10', 10, false]]);
    expect(inserts[1].params[9]).toBe('D0:EA:11:EF:6C:02');
    expect(inserts[0].params[8]).toBe('sfp-sfpplus16');
    // VLAN 1 is on Po10 but not tagged on Po15: the host-sync storm.
    expect(calls.find((c) => c.sql.includes('mlag_missing_vlans'))!.params[2]).toEqual([1]);
    // When a bond was last up, so a never-cabled one reads "unused" (#376).
    expect(inserts.every((c) => c.sql.includes('last_running_at = CASE WHEN EXCLUDED.running THEN NOW()'))).toBe(true);
  });
});

describe('changing a package (#310)', () => {
  const run = (applyError?: Error) => {
    const c = new DeviceCollector({ ...testDevice, id: 9311 } as DeviceRow);
    const execute = jest.fn(async (cmd: string) => {
      if (cmd === '/system/package/apply-changes' && applyError) throw applyError;
      return [];
    });
    (c as unknown as { client: { execute: typeof execute } }).client = { execute };
    return { c, execute };
  };

  it('counts the session ending as the reboot it is', async () => {
    const { c, execute } = run(new Error('session terminated'));
    await expect(c.changePackage('*7', true)).resolves.toBeUndefined();
    expect(execute.mock.calls.map((x) => x[0])).toEqual(['/system/package/enable', '/system/package/apply-changes']);
  });

  it('reports a refusal', async () => {
    const { c } = run(new RouterOSTrapError('failure: nothing to apply', '0'));
    await expect(c.changePackage('*7', false)).rejects.toThrow('nothing to apply');
  });
});

describe('collecting the reverse proxy (#358)', () => {
  const run = async (replies: Array<{ rows?: Record<string, string>[]; error?: Error }>) => {
    const c = new DeviceCollector({ ...testDevice, id: 9358 } as DeviceRow);
    const executeMany = jest.fn(async () => replies);
    (c as unknown as { client: { executeMany: typeof executeMany } }).client = { executeMany };
    const q = query as jest.Mock;
    q.mockReset();
    q.mockResolvedValue([]);
    await c.collectReverseProxy();
    const calls = q.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
    q.mockReset();
    return calls;
  };

  it('stores the rules and the two services sharing 443', async () => {
    const calls = await run([
      { rows: [{ '.id': '*1', sni: 'nas.example.com', 'ip-address': '192.168.88.10', port: '8080', certificate: 'nas', disabled: 'false' }] },
      { rows: [{ name: 'www-ssl', port: '443', disabled: 'false' }, { name: 'reverse-proxy', port: '443', certificate: 'none', disabled: 'false' }] },
    ]);
    const svc = calls.find((x) => x.sql.includes('INSERT INTO reverse_proxy_service'))!;
    expect(svc.params).toEqual([9358, 443, null, false, false, 443, false]);
    const ins = calls.find((x) => x.sql.includes('INSERT INTO reverse_proxy_rules'))!;
    expect(JSON.parse(ins.params[1] as string)).toEqual([{ id: '*1', sni: 'nas.example.com', ip: '192.168.88.10', port: 8080, cert: 'nas', vrf: null, comment: null, disabled: false, dynamic: false }]);
    expect(calls.some((x) => x.sql.includes('DELETE FROM reverse_proxy_rules t'))).toBe(true);
  });

  it('clears a device without the menu', async () => {
    const calls = await run([{ error: new RouterOSTrapError('no such command or directory (reverse-proxy)', '0') }, { rows: [] }]);
    expect(calls.map((x) => x.sql.trim().split('\n')[0])).toEqual([
      'DELETE FROM reverse_proxy_rules WHERE device_id = $1', 'DELETE FROM reverse_proxy_service WHERE device_id = $1']);
  });
});

// ── setInterfaceMtu ──────────────────────────────────────────────────────────
// RouterOS clamps an MTU above the L2 MTU, and an L2 MTU above max-l2mtu,
// instead of refusing (TEST, CRS309 on 7.25), so a fake port does the same.
describe('setInterfaceMtu', () => {
  function port(state: { mtu: number; l2mtu: number; max: number }) {
    const sets: Record<string, string>[] = [];
    const execute = jest.fn(async (cmd: string, params: Record<string, string> = {}) => {
      if (cmd === '/interface/print') return [{ name: 'p1', mtu: String(state.mtu), l2mtu: String(state.l2mtu), 'max-l2mtu': String(state.max) }];
      if (cmd === '/interface/set') {
        sets.push(params);
        if (params.l2mtu) state.l2mtu = Math.min(Number(params.l2mtu), state.max);
        if (params.mtu) state.mtu = Math.min(Number(params.mtu), state.l2mtu);
      }
      return [];
    });
    const collector = new DeviceCollector(testDevice);
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    return { collector, sets, state };
  }

  it('raises the L2 MTU first when it is too small, up to the hardware', async () => {
    const { collector, sets, state } = port({ mtu: 1500, l2mtu: 1584, max: 10218 });
    await collector.setInterfaceMtu('p1', 9000);
    expect(sets).toEqual([{ numbers: 'p1', l2mtu: '9008' }, { numbers: 'p1', mtu: '9000' }]);
    expect(state).toMatchObject({ mtu: 9000, l2mtu: 9008 });
    const top = port({ mtu: 1500, l2mtu: 1584, max: 10218 });
    await top.collector.setInterfaceMtu('p1', 10218);
    expect(top.state).toMatchObject({ mtu: 10218, l2mtu: 10218 });
  });

  it('never lowers a raised L2 MTU', async () => {
    const { collector, sets, state } = port({ mtu: 1500, l2mtu: 1584, max: 10218 });
    await collector.setInterfaceMtu('p1', 1400);
    expect(sets).toEqual([{ numbers: 'p1', mtu: '1400' }]);
    expect(state.l2mtu).toBe(1584);
  });

  it('refuses more than the hardware takes instead of saving a clamped value', async () => {
    const { collector, sets } = port({ mtu: 1500, l2mtu: 2028, max: 2028 });
    await expect(collector.setInterfaceMtu('p1', 9000)).rejects.toThrow(/hardware goes up to 2028/);
    expect(sets).toEqual([]);
  });

  it('says so when RouterOS keeps a different MTU', async () => {
    const { collector } = port({ mtu: 1500, l2mtu: 1584, max: 0 });
    // No max-l2mtu, and an L2 MTU the device won't raise: the read-back catches it.
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute.mockImplementation(async (cmd: string) =>
      cmd === '/interface/print' ? [{ name: 'p1', mtu: '1584', l2mtu: '1584' }] : []);
    await expect(collector.setInterfaceMtu('p1', 1600)).rejects.toThrow(/kept p1 at MTU 1584 rather than 1600/);
  });
});

// ── Clients stored in batches (#442) ─────────────────────────────────────────

describe('upsertClients', () => {
  const row = (n: number) => [`aa:bb:cc:00:${String(Math.floor(n / 256)).padStart(2, '0')}:${(n % 256).toString(16).padStart(2, '0')}`,
    null, null, 'ether1', null, 0, 0, null, 'wired', null, null] as Parameters<typeof upsertClients>[2][number];

  beforeEach(() => (query as jest.Mock).mockReset().mockResolvedValue([]));

  it('writes 500 clients to a statement, not one each', async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => row(i));
    const stored = await upsertClients(7, 'core', rows);
    const calls = (query as jest.Mock).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls.map(([, p]) => (p[1] as unknown[]).length)).toEqual([500, 500, 200]);
    expect(calls.every(([sql, p]) => String(sql).includes('unnest(') && p[0] === 7)).toBe(true);
    expect(stored).toHaveLength(1200);
  });

  it('retries a failed batch one row at a time, so one bad row costs only itself', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => row(i));
    (query as jest.Mock)
      .mockRejectedValueOnce(new Error('value too long'))   // the batch
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('value too long'))   // row 2
      .mockResolvedValueOnce([]);
    const stored = await upsertClients(7, 'core', rows);
    expect(stored).toEqual([rows[0][0], rows[2][0]]);
    expect((query as jest.Mock).mock.calls).toHaveLength(4);
  });
});

describe('writeCapsman provision (#438)', () => {
  it('provisions only legacy CAPsMAN radios', async () => {
    const c = new DeviceCollector(testDevice);
    const execute = jest.fn(() => Promise.resolve([]));
    (c as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    await c.writeCapsman('/caps-man/radio/provision', { numbers: '*1,*2' });
    expect(execute).toHaveBeenCalledWith('/caps-man/radio/provision', { numbers: '*1,*2' });
    await expect(c.writeCapsman('/interface/wifi/radio/provision', { numbers: '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    await expect(c.writeCapsman('/caps-man/radio/set', { '.id': '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    await expect(c.writeCapsman('/caps-man/provisioning/provision', { numbers: '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('writeCapsman remove (#438)', () => {
  it('removes only CAPsMAN configurations and provisioning rules', async () => {
    const c = new DeviceCollector(testDevice);
    const execute = jest.fn(() => Promise.resolve([]));
    (c as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    await c.writeCapsman('/interface/wifi/provisioning/remove', { '.id': '*3' });
    await c.writeCapsman('/caps-man/configuration/remove', { '.id': '*b' });
    expect(execute).toHaveBeenCalledTimes(2);
    await expect(c.writeCapsman('/interface/wifi/cap/remove', { '.id': '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    await expect(c.writeCapsman('/interface/wireless/remove', { '.id': '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    await expect(c.writeCapsman('/ip/firewall/filter/remove', { '.id': '*1' })).rejects.toThrow(/Not a CAPsMAN write/);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});


describe('bridge VLAN edits keep what they don\'t change (#449)', () => {
  function withVlanTable(rows: Record<string, string>[]) {
    const collector = new DeviceCollector(testDevice);
    const calls: Array<[string, Record<string, string> | undefined]> = [];
    const execute = jest.fn(async (cmd: string, params?: Record<string, string>) => {
      calls.push([cmd, params]);
      return cmd.endsWith('/print') ? rows : [];
    });
    (collector as unknown as { client: { execute: typeof execute } }).client = { execute };
    const added = () => calls.find(([c]) => c === '/interface/bridge/vlan/add')?.[1];
    return { collector, added };
  }

  it('carries the comment, disabled state and MVRP forbidden ports through an edit', async () => {
    const { collector, added } = withVlanTable([
      { '.id': '*1', bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether1', comment: 'cameras', disabled: 'true', 'mvrp-forbidden': 'ether5' },
    ]);
    await collector.updateBridgeVlan('bridge1', 20, ['ether1', 'ether2'], []);
    expect(added()).toEqual({ bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether1,ether2', comment: 'cameras', disabled: 'yes', 'mvrp-forbidden': 'ether5' });
  });

  it('sets or clears the forbidden ports when asked', async () => {
    const t1 = withVlanTable([{ '.id': '*1', bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether1', 'mvrp-forbidden': 'ether5', disabled: 'false' }]);
    await t1.collector.updateBridgeVlan('bridge1', 20, ['ether1'], [], { mvrpForbidden: [] });
    expect(t1.added()).toEqual({ bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether1' });
    const t2 = withVlanTable([{ '.id': '*1', bridge: 'bridge1', 'vlan-ids': '20', tagged: 'ether1' }]);
    await t2.collector.updateBridgeVlan('bridge1', 20, ['ether1'], [], { mvrpForbidden: ['ether6', 'ether7'] });
    expect(t2.added()).toMatchObject({ 'mvrp-forbidden': 'ether6,ether7' });
  });

  it('adds without the property when there are none, for RouterOS without it', async () => {
    const { collector, added } = withVlanTable([]);
    await collector.addBridgeVlan('bridge1', 30, ['ether1'], ['ether3'], { mvrpForbidden: [] });
    expect(added()).toEqual({ bridge: 'bridge1', 'vlan-ids': '30', tagged: 'ether1', untagged: 'ether3' });
  });
});

// ── setInterfaceUntaggedVlan ─────────────────────────────────────────────────
describe('setInterfaceUntaggedVlan', () => {
  // A small bridge: wifi1 is the SSID on VLAN 10, and also carries VLAN 99
  // tagged (a wireless link). ether1 is the uplink.
  function bridgeModel() {
    const ports = [
      { '.id': '*P1', interface: 'ether1', bridge: 'bridge', pvid: '1' },
      { '.id': '*P2', interface: 'wifi1', bridge: 'bridge', pvid: '10' },
    ];
    const vlans: Record<string, string>[] = [
      { '.id': '*V10', bridge: 'bridge', 'vlan-ids': '10', tagged: 'bridge,ether1', untagged: 'wifi1' },
      { '.id': '*V13', bridge: 'bridge', 'vlan-ids': '13', tagged: 'bridge,ether1', untagged: '' },
      { '.id': '*V99', bridge: 'bridge', 'vlan-ids': '99', tagged: 'ether1,wifi1', untagged: '' },
    ];
    const match = (row: Record<string, string>, queries: string[] = []) =>
      queries.every((q) => { const [k, v] = q.slice(1).split('='); return row[k] === v; });
    const writes: [string, Record<string, string>][] = [];
    const execute = jest.fn(async (path: string, params: Record<string, string> = {}, queries: string[] = []) => {
      if (path === '/interface/bridge/port/print') return ports.filter((r) => match(r, queries));
      if (path === '/interface/bridge/vlan/print') return vlans.filter((r) => match(r, queries));
      writes.push([path, params]);
      const table = path.startsWith('/interface/bridge/port') ? ports : vlans;
      if (path.endsWith('/set')) Object.assign(table.find((r) => r['.id'] === params['.id'])!, params);
      if (path.endsWith('/add')) (table as Record<string, string>[]).push({ '.id': `*N${table.length}`, ...params });
      return [];
    });
    const collector = new DeviceCollector(testDevice);
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    return { collector, ports, vlans, writes };
  }

  it('moves the radio to the new VLAN and out of the old one, keeping its tagged VLANs', async () => {
    const { collector, ports, vlans, writes } = bridgeModel();
    const r = await collector.setInterfaceUntaggedVlan('wifi1', 13);
    expect(r).toEqual({ inBridge: true, notRemoved: [] });
    expect(ports[1].pvid).toBe('13');
    expect(ports[1]).not.toHaveProperty('frame-types');
    const row = (vid: string) => vlans.find((v) => v['vlan-ids'] === vid)!;
    expect(row('13').untagged.split(',')).toContain('wifi1');
    expect(row('10').untagged).toBe('');
    expect(row('99').tagged.split(',')).toEqual(['ether1', 'wifi1']);
    expect(writes.every(([p]) => !p.endsWith('/remove'))).toBe(true);
  });

  it('adds the VLAN row when there is none', async () => {
    const { collector, vlans } = bridgeModel();
    await collector.setInterfaceUntaggedVlan('wifi1', 20);
    expect(vlans.find((v) => v['vlan-ids'] === '20')).toMatchObject({ bridge: 'bridge', untagged: 'wifi1' });
  });

  it("says so when the interface isn't in a bridge", async () => {
    const { collector, writes } = bridgeModel();
    expect(await collector.setInterfaceUntaggedVlan('wifi2', 13)).toEqual({ inBridge: false, notRemoved: [] });
    expect(writes).toEqual([]);
  });
});

describe('wifi interface running (#634)', () => {
  const norm = (raw: Record<string, string>) =>
    (new DeviceCollector(testDevice) as unknown as { normalizeWifiInterface(r: Record<string, string>): Record<string, string> }).normalizeWifiInterface(raw);

  it('counts a radio on the air with no clients as running', () => {
    expect(norm({ name: 'wifi2', running: 'false', inactive: 'false' }).running).toBe('true');
  });

  it('counts an inactive radio as not running', () => {
    expect(norm({ name: 'wifi2', running: 'false', inactive: 'true' }).running).toBe('false');
  });

  it('keeps running as it is when there is no inactive field', () => {
    expect(norm({ name: 'wlan1', running: 'true' }).running).toBe('true');
  });
});

describe('port VLAN on a bridge running MVRP (#637)', () => {
  /** A collector whose device answers from `bridge` and records what's written. */
  function fake(mvrp: string) {
    const calls: [string, Record<string, string>][] = [];
    const c = new DeviceCollector(testDevice);
    (c as unknown as { client: unknown }).client = {
      execute: async (cmd: string, params: Record<string, string> = {}) => {
        calls.push([cmd, params]);
        if (cmd === '/interface/bridge/port/print') return [{ '.id': '*1', interface: 'ether5', bridge: 'bridge' }];
        if (cmd === '/interface/bridge/print') return [{ name: 'bridge', mvrp }];
        if (cmd === '/interface/bridge/vlan/print') return [];
        return [];
      },
    };
    return { c, calls };
  }

  it('sets only the PVID and leaves the VLAN table to MVRP', async () => {
    const { c, calls } = fake('true');
    const r = await c.setPortVlanConfig('ether5', 30, [], [30], 'access');
    expect(r).toMatchObject({ mvrp: true });
    expect(calls.find(([cmd]) => cmd === '/interface/bridge/port/set')?.[1]).toMatchObject({ pvid: '30' });
    expect(calls.some(([cmd]) => cmd === '/interface/bridge/vlan/add')).toBe(false);
  });

  it('adds the VLAN to the table on a bridge without MVRP', async () => {
    const { c, calls } = fake('false');
    const r = await c.setPortVlanConfig('ether5', 30, [], [30], 'access');
    expect(r.mvrp).toBeUndefined();
    expect(calls.find(([cmd]) => cmd === '/interface/bridge/vlan/add')?.[1]).toMatchObject({ 'vlan-ids': '30', untagged: 'ether5' });
  });
});

// ── OSPF interface templates (#659) ─────────────────────────────────────────

describe('OSPF areas and interface templates (#659)', () => {
  const withExecute = (impl: (path: string, params?: Record<string, string>) => unknown) => {
    const collector = new DeviceCollector(testDevice);
    const execute = jest.fn((p: string, params?: Record<string, string>) => Promise.resolve().then(() => impl(p, params)));
    (collector as unknown as { client: { execute: jest.Mock } }).client.execute = execute;
    return { collector, execute };
  };

  it('keeps an area that a template still uses: RouterOS would orphan the template', async () => {
    const { collector, execute } = withExecute((p) =>
      p === '/routing/ospf/area/print' ? [{ '.id': '*1', name: 'backbone' }]
        : p === '/routing/ospf/interface-template/print' ? [{ '.id': '*2', area: 'backbone', interfaces: 'lo' }] : []);
    await expect(collector.removeOspfArea('*1')).rejects.toThrow(/still has 1 interface template/);
    expect(execute.mock.calls.map((c) => c[0])).not.toContain('/routing/ospf/area/remove');
  });

  it('removes an area no template uses', async () => {
    const { collector, execute } = withExecute((p) => (p === '/routing/ospf/area/print' ? [{ '.id': '*1', name: 'backbone' }] : []));
    await collector.removeOspfArea('*1');
    expect(execute).toHaveBeenLastCalledWith('/routing/ospf/area/remove', { '.id': '*1' });
  });

  it('unsets passive before the set on edit, and says RouterOS 6 lacks templates', async () => {
    const { collector, execute } = withExecute(() => []);
    await collector.setOspfTemplate('*2', { area: 'backbone', interfaces: 'lo' }, ['passive']);
    expect(execute.mock.calls).toEqual([
      ['/routing/ospf/interface-template/unset', { numbers: '*2', 'value-name': 'passive' }],
      ['/routing/ospf/interface-template/set', { '.id': '*2', area: 'backbone', interfaces: 'lo' }],
    ]);
    const v6 = withExecute(() => { throw Object.create(RouterOSTrapError.prototype, { message: { value: 'no such command prefix' } }); });
    await expect(v6.collector.addOspfTemplate({ area: 'backbone' })).rejects.toThrow('OSPF interface templates need RouterOS 7.');
  });
});
