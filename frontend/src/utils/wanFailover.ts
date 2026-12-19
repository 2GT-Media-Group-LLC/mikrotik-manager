/**
 * WAN failover (#654): the form's checks, the same the server makes in
 * backend/src/utils/wanFailover.ts (parseWanFailover), so the form says what's
 * wrong before anything is sent; and how an uplink state reads.
 */
import type { UplinkState, WanFailoverInput } from '../services/api';

export type WanFailoverField = 'mainInterface' | 'mainGateway' | 'backupInterface' | 'backupGateway' | 'probe1' | 'probe2' | 'backupDistance';

export interface WanFailoverForm {
  mainInterface: string;
  mainGateway: string;
  backupInterface: string;
  backupGateway: string;
  probe1: string;
  probe2: string;
  backupDistance: string;
}

export const EMPTY_WAN_FAILOVER_FORM: WanFailoverForm = {
  mainInterface: '', mainGateway: '', backupInterface: '', backupGateway: '', probe1: '1.1.1.1', probe2: '9.9.9.9', backupDistance: '10',
};

/** A host address a route can point at: not 0.0.0.0, loopback, link-local, multicast or broadcast. */
export function isHostIpv4(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return false;
  if (o[0] === 0 || o[0] === 127 || o[0] >= 224) return false;
  if (o[0] === 169 && o[1] === 254) return false;
  return true;
}

/** Problems with the form, by field; empty when it can be sent. */
export function wanFailoverErrors(f: WanFailoverForm): Partial<Record<WanFailoverField, string>> {
  const e: Partial<Record<WanFailoverField, string>> = {};
  const mainGw = f.mainGateway.trim();
  const backupGw = f.backupGateway.trim();
  if (!f.mainInterface) e.mainInterface = 'Choose the main uplink’s interface.';
  if (!f.backupInterface) e.backupInterface = 'Choose the backup uplink’s interface.';
  else if (f.backupInterface === f.mainInterface) e.backupInterface = 'The main and backup uplinks must be different interfaces.';
  if (mainGw && !isHostIpv4(mainGw)) e.mainGateway = `${mainGw} isn’t a gateway address: write it as 192.0.2.1, or leave it empty to use the interface.`;
  if (backupGw && !isHostIpv4(backupGw)) e.backupGateway = `${backupGw} isn’t a gateway address: write it as 192.0.2.1, or leave it empty to use the interface.`;
  else if (backupGw && backupGw === mainGw) e.backupGateway = 'The main and backup gateways must be different.';
  const p1 = f.probe1.trim();
  const p2 = f.probe2.trim();
  const probe = (p: string): string | undefined => {
    if (!isHostIpv4(p)) return `${p} isn’t an address the router can ping: use a public address such as 1.1.1.1.`;
    if (p === mainGw || p === backupGw) return `${p} is a gateway. A probe must be further away, or a dead ISP behind a live gateway goes unnoticed.`;
    return undefined;
  };
  if (!p1) e.probe1 = 'Enter at least one probe address.';
  else if (probe(p1)) e.probe1 = probe(p1);
  if (p2 && probe(p2)) e.probe2 = probe(p2);
  else if (p2 && p2 === p1) e.probe2 = 'The two probe addresses must be different.';
  const probes = [p1, p2].filter(Boolean).length || 1;
  const d = Number(f.backupDistance);
  if (!/^\d+$/.test(f.backupDistance.trim()) || d <= probes || d > 250) {
    e.backupDistance = `A whole number from ${probes + 1} to 250, above the main routes’ ${probes === 1 ? 'distance (1)' : 'distances (1 and 2)'}.`;
  }
  return e;
}

/** The form as the API takes it. */
export function wanFailoverInput(f: WanFailoverForm): WanFailoverInput {
  return {
    mainInterface: f.mainInterface,
    mainGateway: f.mainGateway.trim(),
    backupInterface: f.backupInterface,
    backupGateway: f.backupGateway.trim(),
    probes: [f.probe1.trim(), f.probe2.trim()].filter(Boolean),
    backupDistance: Number(f.backupDistance),
  };
}

/** A saved setup back in the form, for Edit. */
export function wanFailoverForm(c: WanFailoverInput): WanFailoverForm {
  return {
    mainInterface: c.mainInterface, mainGateway: c.mainGateway, backupInterface: c.backupInterface, backupGateway: c.backupGateway,
    probe1: c.probes[0] ?? '', probe2: c.probes[1] ?? '', backupDistance: String(c.backupDistance),
  };
}

/** How the state reads, e.g. "On backup uplink since 14:02". */
export function uplinkLabel(state: UplinkState | null | undefined, since: string | null | undefined, formatTime: (v: string) => string): string {
  const at = since ? ` since ${formatTime(since)}` : '';
  switch (state) {
    case 'main': return 'On main uplink';
    case 'backup': return `On backup uplink${at}`;
    case 'none': return `No uplink in use${at}`;
    case 'other': return `On another route${at}`;
    default: return 'Not checked yet';
  }
}
