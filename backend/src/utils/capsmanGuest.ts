/**
 * A guest SSID served through CAPsMAN (#517, from Ron): instead of virtual
 * APs on one device's own radios (which a controller overwrites on a CAP),
 * the controller hands every AP that joins it a second SSID, as a slave
 * configuration on its provisioning rules. Pure, so it is tested without a
 * CAPsMAN deployment.
 *
 *   legacy  /caps-man: the guest configuration doesn't forward locally, so
 *           the APs tunnel guest traffic to the controller, into a guest
 *           bridge there, where the hotspot runs. No VLANs needed.
 *   wifi    /interface/wifi: CAPsMAN can't tunnel traffic (local forwarding
 *           only), so guests go on a VLAN of the APs' bridge, which the
 *           network must carry to the router where the hotspot runs.
 *
 * The configuration is `mtm-guest-<name>`; removing the guest network takes
 * it off the rules and removes it.
 */
import { CAPSMAN_PATHS, type CapsmanFlavor, type CapsmanLive, type CapsmanStep } from './capsmanSetup';

type Row = Record<string, string>;
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

export const guestConfigName = (name: string) => `mtm-guest-${name}`;

export interface CapsmanGuestInput {
  name: string;
  ssid: string;
  /** Empty: an open network (the hotspot's login is the gate). */
  passphrase: string;
  /** legacy: the controller's guest bridge the tunnelled traffic lands in. wifi: the APs' bridge. */
  bridge: string;
  /** wifi: the guest VLAN on the APs' bridge. */
  vlanId?: number;
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The rules that hand out configurations: MTM's own quick-set rules if there are any, else every enabled one. */
function rulesToExtend(live: CapsmanLive): Row[] {
  const creating = live.provisioning.filter((r) => !yes(r.disabled) && (r.action ?? '').startsWith('create'));
  const mine = creating.filter((r) => (r.comment ?? '').startsWith('mtm capsman'));
  return mine.length ? mine : creating;
}

export function planCapsmanGuest(input: CapsmanGuestInput, live: CapsmanLive): { steps: CapsmanStep[]; warnings: string[]; problems: string[] } {
  const p = CAPSMAN_PATHS[live.flavor];
  const steps: CapsmanStep[] = [];
  const warnings: string[] = [];
  const problems: string[] = [];
  const cfgName = guestConfigName(input.name);
  if (!yes(live.manager?.enabled)) problems.push('CAPsMAN is off on this router: it isn\'t a controller. Set up CAPsMAN first (Wireless → Set up CAPsMAN).');
  const rules = rulesToExtend(live);
  if (!rules.length) problems.push('This controller has no provisioning rule that gives the APs a configuration. Set up CAPsMAN first, so the guest SSID has something to ride on.');
  if (live.flavor === 'wifi' && !input.vlanId) problems.push('A wifi CAPsMAN can\'t bring guest traffic back to the controller, so the guest SSID needs a VLAN. Enter the guest VLAN ID.');
  if (problems.length) return { steps, warnings, problems };

  const settings: Row = live.flavor === 'wifi'
    ? {
      ssid: input.ssid,
      'datapath.bridge': input.bridge,
      'datapath.vlan-id': String(input.vlanId),
      'datapath.client-isolation': 'yes',
      ...(input.passphrase ? { 'security.authentication-types': 'wpa2-psk,wpa3-psk', 'security.passphrase': input.passphrase } : {}),
    }
    : {
      ssid: input.ssid,
      mode: 'ap',
      'datapath.bridge': input.bridge,
      // Tunnelled to the controller: guests land in its guest bridge, wherever the AP is.
      'datapath.local-forwarding': 'no',
      'datapath.client-to-client-forwarding': 'no',
      ...(input.passphrase ? { 'security.authentication-types': 'wpa2-psk', 'security.encryption': 'aes-ccm', 'security.passphrase': input.passphrase } : {}),
    };
  // The main configuration's country, so the guest radios follow the same rules.
  const main = live.configurations.find((c) => c.name === 'mtm-capsman');
  if (main?.country) settings.country = main.country;
  const existing = live.configurations.find((c) => c.name === cfgName);
  if (!existing) {
    steps.push({ command: `${p.configuration}/add`, params: { name: cfgName, ...settings }, description: `Add the guest configuration ${cfgName} (SSID ${input.ssid})` });
  } else {
    const changed = Object.entries(settings).filter(([k, v]) => k === 'security.passphrase' || (existing[k] ?? '') !== v);
    if (changed.length) steps.push({ command: `${p.configuration}/set`, params: { '.id': existing['.id'], ...Object.fromEntries(changed) }, description: `Update the guest configuration ${cfgName}` });
  }
  for (const r of rules) {
    const slaves = list(r['slave-configurations']);
    if (slaves.includes(cfgName)) continue;
    steps.push({
      command: `${p.provisioning}/set`,
      params: { '.id': r['.id'], 'slave-configurations': [...slaves, cfgName].join(',') },
      description: `Give the guest SSID to the radios rule ${r.comment ? `"${r.comment}"` : r['.id']} provisions`,
    });
  }
  if (live.flavor === 'legacy' && live.joinedRadios?.length && steps.some((s) => s.command.startsWith(`${p.provisioning}/`))) {
    // Legacy applies rules only when a radio joins.
    steps.push({ command: '/caps-man/radio/provision', params: { numbers: live.joinedRadios.join(',') }, description: 'Provision the joined radios again, so they take the guest SSID' });
    warnings.push('Radios that have already joined are provisioned again: their clients reconnect.');
  } else if (live.flavor === 'wifi') {
    warnings.push('Access points that have already joined take the guest SSID when they next connect to the controller.');
    warnings.push(`Every AP's bridge, and every switch between the APs and this router, must carry VLAN ${input.vlanId} tagged.`);
  }
  return { steps, warnings, problems };
}

/** Take the guest SSID off the rules, then remove its configuration. */
export function planCapsmanGuestRemoval(name: string, live: CapsmanLive): CapsmanStep[] {
  const p = CAPSMAN_PATHS[live.flavor];
  const cfgName = guestConfigName(name);
  const steps: CapsmanStep[] = [];
  for (const r of live.provisioning) {
    const slaves = list(r['slave-configurations']);
    if (!slaves.includes(cfgName)) continue;
    const rest = slaves.filter((s) => s !== cfgName);
    steps.push(rest.length || live.flavor === 'legacy'
      ? { command: `${p.provisioning}/set`, params: { '.id': r['.id'], 'slave-configurations': rest.join(',') }, description: `Take the guest SSID off rule ${r.comment ? `"${r.comment}"` : r['.id']}` }
      : { command: `${p.provisioning}/unset`, params: { numbers: r['.id'], 'value-name': 'slave-configurations' }, description: `Take the guest SSID off rule ${r.comment ? `"${r.comment}"` : r['.id']}` });
  }
  const cfg = live.configurations.find((c) => c.name === cfgName);
  if (cfg) steps.push({ command: `${p.configuration}/remove`, params: { '.id': cfg['.id'] }, description: `Remove the guest configuration ${cfgName}` });
  return steps;
}

/** Which CAPsMAN serves the guest SSID: the one that's on, legacy first only when it alone has rules. */
export function guestFlavor(live: Partial<Record<CapsmanFlavor, CapsmanLive>>): CapsmanFlavor | null {
  const on = (Object.keys(live) as CapsmanFlavor[]).filter((f) => yes(live[f]?.manager?.enabled));
  if (on.length === 1) return on[0];
  if (on.length > 1) return rulesToExtend(live.wifi!).length ? 'wifi' : 'legacy';
  return null;
}
