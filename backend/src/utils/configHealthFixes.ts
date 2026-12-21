/**
 * One-click fixes for Config Health findings (#239).
 *
 * Only findings with one clearly right fix get a button: turning spanning tree
 * on, moving classic STP to RSTP, tagging the bridge in the VLAN its VLAN
 * interface needs, and taking an access port out of the VLANs it was left in
 * (the same as saving it as access again in the port editor). The rest are judgment calls (which of two changes did you
 * mean?) or can't be changed remotely at all, so they keep their advice and
 * say why there's no button. Pure, so the decision can be tested without a
 * device.
 */

export interface FixPlan {
  /** What the fix does, for the confirmation. */
  summary: string;
  /** The RouterOS command it amounts to, shown before anything runs. */
  command: string;
}

const RSTP = (bridge: string): FixPlan => ({
  summary: `Turn on RSTP on bridge ${bridge}`,
  command: `/interface/bridge set ${bridge} protocol-mode=rstp`,
});

/** A plain RouterOS object name, so nothing odd ends up in a command. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Authentication types the WPA fix may leave an SSID with. */
const WIFI_AUTH = new Set(['wpa2-psk', 'wpa3-psk', 'owe', 'wpa2-eap', 'wpa3-eap', 'wpa3-eap-192']);
/** The 5.9 GHz fix's frequency list (utils/wifiHealth FREQ_NO_UNII4). */
export const WIFI_FREQ_NO_UNII4 = '5180-5825';

/** The Wi-Fi settings a fix writes with /interface/wifi/set, or null: what the route sends, and what the confirmation shows. */
export function wifiFixSettings(rule: string, objects: string[]): { iface: string; set: Record<string, string> } | null {
  const iface = objects[0];
  if (!iface || !SAFE_NAME.test(iface)) return null;
  switch (rule) {
    case 'wifi-ft-no-controller':
      return { iface, set: { 'security.ft': 'no', 'security.ft-over-ds': 'no' } };
    case 'wifi-wpa1-no-tkip': {
      const types = (objects[2] ?? '').split(',').filter(Boolean);
      return types.length && types.every((t) => WIFI_AUTH.has(t))
        ? { iface, set: { 'security.authentication-types': types.join(',') } }
        : null;
    }
    case 'wifi-unii4-channel':
      return { iface, set: { 'channel.frequency': WIFI_FREQ_NO_UNII4 } };
    default:
      return null;
  }
}

/**
 * The MLAG peer-port fix's bridge, peer port and VLANs (objects as the
 * finding records them), or null if anything looks off. Adding the peer port
 * as tagged only adds forwarding between the two peers, which MLAG needs.
 */
export function mlagPeerFix(objects: string[]): { bridge: string; peer: string; vids: number[] } | null {
  const [bridge, peer, ...rest] = objects;
  const vids = rest.map(Number);
  if (!bridge || !SAFE_NAME.test(bridge) || !peer || !SAFE_NAME.test(peer) || !vids.length || vids.length > 64
      || !vids.every((v) => Number.isInteger(v) && v >= 1 && v <= 4094)) return null;
  return { bridge, peer, vids };
}

const ssidOf = (objects: string[]): string => (objects[1] ? ` (${objects[1]})` : '');

/** The fix for a finding, or null when it has none. */
export function fixFor(rule: string, objects: string[]): FixPlan | null {
  switch (rule) {
    case 'stp-disabled':
    case 'stp-legacy-mode': {
      const bridge = objects[0];
      return bridge && SAFE_NAME.test(bridge) ? RSTP(bridge) : null;
    }
    case 'vlan-iface-not-tagged-on-bridge': {
      const [vlanIface, bridge, vidRaw] = objects;
      const vid = Number(vidRaw);
      if (!vlanIface || !bridge || !SAFE_NAME.test(bridge) || !Number.isInteger(vid) || vid < 1 || vid > 4094) return null;
      return {
        summary: `Tag bridge ${bridge} in VLAN ${vid}, so ${vlanIface} receives its traffic`,
        command: `/interface/bridge/vlan: add ${bridge} to the tagged ports of VLAN ${vid} on ${bridge} (creating the entry if there is none)`,
      };
    }
    case 'access-port-in-other-vlans': {
      const [port, bridge, pvidRaw, ...rest] = objects;
      const pvid = Number(pvidRaw);
      const vids = rest.map(Number);
      if (!port || !SAFE_NAME.test(port) || !bridge || !SAFE_NAME.test(bridge)
          || !Number.isInteger(pvid) || pvid < 1 || pvid > 4094
          || !vids.length || !vids.every((v) => Number.isInteger(v) && v >= 1 && v <= 4094)) return null;
      return {
        summary: `Make ${port} an access port on VLAN ${pvid} only, taking it out of VLAN${vids.length > 1 ? 's' : ''} ${vids.join(', ')}`,
        command: `/interface/bridge/vlan: remove ${port} from VLAN${vids.length > 1 ? 's' : ''} ${vids.join(', ')} on ${bridge}, keep it untagged in VLAN ${pvid}; `
          + `/interface/bridge/port: ${port} pvid=${pvid} frame-types=admit-only-untagged-and-priority-tagged`,
      };
    }
    case 'mlag-peer-port-missing-vlans': {
      const v = mlagPeerFix(objects);
      if (!v) return null;
      return {
        summary: `Tag MLAG peer port ${v.peer} in VLAN${v.vids.length > 1 ? 's' : ''} ${v.vids.join(', ')} on ${v.bridge}`,
        command: `/interface/bridge/vlan: add ${v.peer} to the tagged ports of VLAN${v.vids.length > 1 ? 's' : ''} ${v.vids.join(', ')} on ${v.bridge} `
          + '(creating an entry where there is none). Do the same on the other peer.',
      };
    }
    case 'wifi-ft-no-controller':
    case 'wifi-wpa1-no-tkip':
    case 'wifi-unii4-channel': {
      const w = wifiFixSettings(rule, objects);
      if (!w) return null;
      const what = rule === 'wifi-ft-no-controller' ? 'Turn off fast roaming (802.11r) on'
        : rule === 'wifi-wpa1-no-tkip' ? `Offer ${w.set['security.authentication-types']} only on`
        : 'Keep 5 GHz below the 5.9 GHz channels on';
      return {
        summary: `${what} ${w.iface}${ssidOf(objects)}`,
        command: `/interface/wifi set ${w.iface} ${Object.entries(w.set).map(([k, v]) => `${k}=${v}`).join(' ')}`,
      };
    }
    default:
      return null;
  }
}

/** Why a finding has no button: shown in place of one. */
export const NO_FIX_REASON: Record<string, string> = {
  'ip-on-bridge-port': 'It depends on what you meant: move the address to the bridge, or take the port out of the bridge.',
  'vlan-iface-on-bridge-port': 'It depends on what you meant: put the VLAN interface on the bridge, or take the port out of the bridge.',
  'bridged-vlan-interface': 'It depends on how the VLAN should reach the bridge, and the wrong choice cuts it off.',
  'bond-slave-is-bridge-port': 'It depends on whether the port belongs in the bond or in the bridge.',
  'mtu-exceeds-l2mtu': 'Either the MTU comes down or the L2 MTU goes up; which is right depends on the network.',
  'multi-vid-untagged': 'Which VLAN the port should carry untagged is a choice only you can make.',
  'pvid-with-tagged-only-frame-type': 'Either the PVID or the frame types are wrong; which one depends on what the port is for.',
  'multiple-hw-bridges': 'Merging bridges, or moving ports between them, changes how traffic is switched.',
  'mgmt-vlan-dynamic-only': 'Making the management VLAN membership static touches the path the manager depends on; set it deliberately.',
  'port-in-no-vlan': 'Which VLAN the port belongs in is a choice only you can make.',
  'duplicate-address': 'Which device keeps the address is a choice only you can make.',
  'duplicate-address-vrf-unconfirmed': 'VRF membership must be checked before deciding whether any change is needed.',
  'l3-hw-offload-off': 'Offloaded routing bypasses the firewall, so turning it on is a choice to make on the device\u2019s L3 offload card, with the firewall in mind.',
  'device-mode-flagged': 'Device-mode can only be changed at the device itself (a button press or power cycle).',
  'device-mode-no-scheduler': 'Device-mode can only be changed at the device itself (a button press or power cycle).',
  'device-mode-blocks-features': 'Device-mode can only be changed at the device itself (a button press or power cycle).',
  'wifi-wpa1-tkip': 'Something on the network may still need WPA with TKIP; only you know whether it does.',
  'wifi-unii4-pinned': 'Its channel list was set by hand, so which channels it keeps is your choice.',
  'mlag-l3-hw-offload': 'Turning offload off moves all routing onto the CPU; plan it, and do it on the device\u2019s L3 offload card.',
  'mlag-vlan-filtering-off': 'The bridge VLAN table has to be right before filtering goes on, or traffic stops.',
  'mlag-peer-port-not-in-bridge': 'Adding the peer port joins the two peers\u2019 bridges; check the cabling and its VLANs first.',
  'mlag-peer-port-untagged-shared': 'Changing the peer port\u2019s frame types or PVID needs the same change on the other peer at the same time.',
  'mlag-bond-not-lacp': 'The bond mode has to change on both peers and on the client together, or the link drops.',
  'mlag-bond-not-in-bridge': 'Which bridge, PVID and VLANs the bond gets should match the other peer; set it there.',
  'mlag-lacp-rate-slow': 'The rate should change on both peers, and on the client if it can; LACP renegotiates when it does.',
};

export function noFixReason(rule: string): string {
  return NO_FIX_REASON[rule] ?? 'There is more than one reasonable fix, so it is left to you.';
}
