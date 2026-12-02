/**
 * The CAPsMAN state of a device, both flavors (#438): read here for the quick set,
 * and for Guest WiFi through CAPsMAN (#517).
 */
import type { DeviceCollector } from './DeviceCollector';
import { CAPSMAN_PATHS, type CapsmanFlavor, type CapsmanLive } from '../../utils/capsmanSetup';

/** Which CAPsMANs the device has, and what each looks like now. */
export async function readCapsman(c: DeviceCollector): Promise<{ bridges: string[]; live: Partial<Record<CapsmanFlavor, CapsmanLive>> }> {
  const bridges = (await c.getBridges()).map((b) => b.name).filter(Boolean);
  const live: Partial<Record<CapsmanFlavor, CapsmanLive>> = {};
  for (const flavor of ['wifi', 'legacy'] as const) {
    const p = CAPSMAN_PATHS[flavor];
    const manager = await c.readCapsmanMenu(p.manager);
    if (!manager) continue;
    const [configurations, provisioning, cap, radioRows, joined] = await Promise.all([
      c.readCapsmanMenu(p.configuration), c.readCapsmanMenu(p.provisioning), c.readCapsmanMenu(p.cap),
      c.readCapsmanMenu(flavor === 'wifi' ? '/interface/wifi/radio' : '/interface/wireless'),
      // Legacy: the radios that have joined, to provision again after a rule change (#438).
      flavor === 'legacy' ? c.readCapsmanMenu('/caps-man/radio') : Promise.resolve(null),
    ]);
    // Its own radios: wifi lists a controller's remote radios too, marked not
    // local; legacy lists virtual APs, which have a master interface.
    const radios = (radioRows ?? [])
      .filter((r) => (flavor === 'wifi' ? r.local === 'true' : !r['master-interface']))
      .map((r) => (flavor === 'wifi' ? r.interface || r['radio-mac'] : r.name))
      .filter(Boolean);
    // Legacy radios by their band setting, so one band's setup hands over only those.
    const radioBands: Record<string, '2ghz' | '5ghz'> = {};
    if (flavor === 'legacy') {
      for (const r of radioRows ?? []) {
        const b = String(r.band ?? '');
        if (r.name && (b.startsWith('2ghz') || b.startsWith('5ghz'))) radioBands[r.name] = b.startsWith('2ghz') ? '2ghz' : '5ghz';
      }
    }
    live[flavor] = {
      flavor, bridges, configurations: configurations ?? [], provisioning: provisioning ?? [],
      manager: manager[0] ?? null, cap: cap?.[0] ?? null, radios, radioBands,
      joinedRadios: (joined ?? []).map((r) => r['.id']).filter(Boolean),
    };
  }
  return { bridges, live };
}
