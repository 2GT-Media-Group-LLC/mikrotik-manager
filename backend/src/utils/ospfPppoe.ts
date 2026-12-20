/**
 * "Passive on all PPPoE sessions" (#659): every PPPoE session a router
 * serves runs OSPF passive, so its address is advertised but no neighbor
 * forms with a subscriber.
 *
 * Sessions are dynamic interfaces that come and go, so a template can't name
 * them. The PPP profile the PPPoE server uses puts each session into an
 * interface list as it connects, and one passive template names that list.
 * Sessions already up join the list when they next connect. Checked against
 * RouterOS 7.25. Pure, so it is tested without a device.
 */

type Row = Record<string, string>;

export const PPPOE_LIST = 'pppoe-sessions';
export const PPPOE_COMMENT = 'mtm: PPPoE sessions, passive in OSPF';

export interface PppoeLive {
  /** /interface/pppoe-server/server/print */
  servers: Row[];
  /** /ppp/secret/print, names, services and profiles only (never the passwords). */
  secrets: Row[];
  /** /ppp/profile/print */
  profiles: Row[];
  /** /interface/list/print */
  lists: Row[];
  /** /routing/ospf/interface-template/print */
  templates: Row[];
  /** /routing/ospf/area/print */
  areas: Row[];
}

export interface PppoeStep { command: string; params: Row; description: string }

/** The commands a PPPoE plan may send; anything else is refused. */
export const PPPOE_WRITE_COMMANDS = new Set(['/interface/list/add', '/ppp/profile/set', '/routing/ospf/interface-template/add']);

const on = (v: string | undefined) => v === 'true' || v === 'yes';
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The PPP profiles PPPoE sessions get: each server's default profile, and those of secrets PPPoE can use. */
export function pppoeProfiles(live: Pick<PppoeLive, 'servers' | 'secrets'>): string[] {
  const names = new Set<string>();
  for (const s of live.servers) if (!on(s['disabled'])) names.add(s['default-profile'] || 'default');
  for (const s of live.secrets) {
    if (on(s['disabled'])) continue;
    const service = s['service'] || 'any';
    if (service === 'any' || service === 'pppoe') names.add(s['profile'] || 'default');
  }
  return [...names].sort();
}

export function planPppoePassive(live: PppoeLive, area: string): { steps: PppoeStep[]; profiles: string[] } | { error: string } {
  if (!live.servers.some((s) => !on(s['disabled']))) return { error: 'This router runs no PPPoE server.' };
  if (!live.areas.some((a) => a['name'] === area)) return { error: `OSPF area ${area} is not on this router.` };
  if (live.templates.some((t) => list(t['interfaces']).includes(PPPOE_LIST))) {
    return { error: `An OSPF template already runs on ${PPPOE_LIST}: PPPoE sessions are set up already.` };
  }
  const names = pppoeProfiles(live);
  const steps: PppoeStep[] = [];
  if (!live.lists.some((l) => l['name'] === PPPOE_LIST)) {
    steps.push({ command: '/interface/list/add', params: { name: PPPOE_LIST, comment: PPPOE_COMMENT }, description: `Add interface list ${PPPOE_LIST}` });
  }
  for (const name of names) {
    const p = live.profiles.find((x) => x['name'] === name);
    if (!p) return { error: `PPP profile ${name} is not on this router.` };
    const have = p['interface-list'] ?? '';
    if (have === PPPOE_LIST) continue;
    // One list per profile: moving sessions out of one firewall rules may use isn't ours to do.
    if (have && have !== 'none') {
      return { error: `PPP profile ${name} already puts its sessions in interface list ${have}. Add ${have} to an OSPF template as passive instead, or clear it on the profile first.` };
    }
    steps.push({
      command: '/ppp/profile/set', params: { '.id': p['.id'] || name, 'interface-list': PPPOE_LIST },
      description: `Put sessions on PPP profile ${name} into ${PPPOE_LIST} as they connect`,
    });
  }
  steps.push({
    command: '/routing/ospf/interface-template/add',
    params: { area, interfaces: PPPOE_LIST, type: 'ptp', passive: 'yes', comment: PPPOE_COMMENT },
    description: `Run OSPF passive on ${PPPOE_LIST} (area ${area})`,
  });
  return { steps, profiles: names };
}
