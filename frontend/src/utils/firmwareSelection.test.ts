import { describe, expect, it } from 'vitest';
import {
  addFirmwareTagSelection, defaultFirmwareWaves, filterFirmwareDevices, setFirmwareSiteSelection,
  visibleUpdatableDevices,
} from './firmwareSelection';

const devices = [
  { id: 1, name: 'core', model: 'CCR', status: 'online', routeros: true, routerboot: false, tags: [{ name: 'canary' }], ros_version: '7.18', latest_ros_version: null, firmware_version: null, upgrade_firmware_version: null },
  { id: 2, name: 'office', model: 'hAP', status: 'online', routeros: true, routerboot: true, tags: [{ name: 'production' }], ros_version: '7.19', latest_ros_version: null, firmware_version: null, upgrade_firmware_version: null },
  { id: 3, name: 'offline', model: 'hAP', status: 'offline', routeros: true, routerboot: true, tags: [{ name: 'production' }], ros_version: '7.19', latest_ros_version: null, firmware_version: null, upgrade_firmware_version: null },
  { id: 4, name: 'current', model: 'hAP', status: 'online', routeros: false, routerboot: false, tags: [{ name: 'production' }], ros_version: '7.19', latest_ros_version: null, firmware_version: null, upgrade_firmware_version: null },
];

function selectVisible(query: string, kind: 'routeros' | 'routerboot', showCurrent = true) {
  const visible = filterFirmwareDevices(devices, showCurrent, d => !d.routeros && !d.routerboot, query);
  const updatable = devices.filter(d => d.status === 'online' && (kind === 'routeros' ? d.routeros : d.routerboot));
  return visibleUpdatableDevices(visible, updatable);
}

describe('firmware visible selection', () => {
  it('selects only visible online devices eligible for the selected upgrade kind', () => {
    expect(selectVisible('', 'routeros').map(d => d.id)).toEqual([1, 2]);
    expect(selectVisible('', 'routerboot').map(d => d.id)).toEqual([2]);
    expect(selectVisible('production 7.19', 'routeros').map(d => d.id)).toEqual([2]);
    expect(selectVisible('core', 'routerboot')).toEqual([]);
    expect(selectVisible('missing', 'routeros')).toEqual([]);
    expect(selectVisible('', 'routeros', false).map(d => d.id)).toEqual([1, 2]);
    expect(filterFirmwareDevices(devices, false, d => !d.routeros && !d.routerboot, '').map(d => d.id)).toEqual([1, 2, 3]);
    expect(filterFirmwareDevices(devices, true, d => !d.routeros && !d.routerboot, '').map(d => d.id)).toEqual([1, 2, 3, 4]);
  });

  it('assigns the first visible device as canary and the rest to wave two', () => {
    expect([...defaultFirmwareWaves(selectVisible('', 'routeros').map(d => d.id))]).toEqual([[1, 1], [2, 2]]);
    expect([...defaultFirmwareWaves(selectVisible('office', 'routeros').map(d => d.id))]).toEqual([[2, 1]]);
    expect(defaultFirmwareWaves([]).size).toBe(0);
  });

  it('filters devices by their site name', () => {
    const withSite = [{ ...devices[0], site_id: 7 }, { ...devices[1], site_id: 8 }];
    const visible = filterFirmwareDevices(withSite, true, () => false, 'south office', new Map([
      [7, 'North'],
      [8, 'South Office'],
    ]));
    expect(visible.map(d => d.id)).toEqual([2]);
  });

  it('searches bulk-command device fields and firmware-specific fields', () => {
    const searchable = [{
      ...devices[0],
      ip_address: '192.0.2.10',
      ros_identity: 'EdgeRouter',
      device_type: 'router',
      site_id: 7,
    }];
    const sites = new Map([[7, 'North']]);
    for (const search of ['192.0.2.10', 'EdgeRouter', 'router', 'North', '7.18', 'canary']) {
      expect(filterFirmwareDevices(searchable, true, () => false, search, sites)).toHaveLength(1);
    }
  });

  it('selects and deselects a site as a rollout wave without changing other selections', () => {
    const existing = new Map([[1, 1], [3, 2]]);
    expect([...setFirmwareSiteSelection(existing, [2, 3], true)]).toEqual([[1, 1], [3, 2], [2, 3]]);
    expect([...setFirmwareSiteSelection(existing, [2, 3], false)]).toEqual([[1, 1]]);
    expect([...setFirmwareSiteSelection(new Map(), [1, 2], true)]).toEqual([[1, 1], [2, 1]]);
  });

  it('adds newly selected visible devices with a tag to the next wave', () => {
    const tagged = [
      { id: 1, tags: [{ id: 7 }] },
      { id: 2, tags: [{ id: 8 }] },
      { id: 3, tags: [{ id: 7 }] },
    ];
    const existing = new Map([[1, 1], [2, 2]]);
    expect([...addFirmwareTagSelection(existing, tagged, 7)]).toEqual([[1, 1], [2, 2], [3, 3]]);
    expect([...addFirmwareTagSelection(new Map(), tagged, 7)]).toEqual([[1, 1], [3, 1]]);
    expect([...addFirmwareTagSelection(new Map(), tagged.filter(d => d.id !== 3), 7)]).toEqual([[1, 1]]);
  });
});
