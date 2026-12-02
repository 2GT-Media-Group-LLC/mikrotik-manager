/**
 * VRFs (#484, from Ron): a router's interfaces split into separate routing
 * instances, each with its own routing table, and routes leaked between them.
 * Pure, so it is tested without a device.
 *
 * RouterOS matches an interface to the first VRF in /ip/vrf that lists it,
 * and the built-in `main` lists them all, so a VRF below `main` gets nothing:
 * new ones go above it. A route's gateway resolves in `main` unless it says
 * otherwise (`10.0.0.1@vrf1`), which is how routes leak from one VRF to
 * another. Services listen in `main` by default, the API included, so the
 * interface MikroTik Manager reaches the router on must stay out of VRFs.
 */

type Row = Record<string, string>;
const yes = (v: string | undefined) => v === 'true' || v === 'yes';

export const VRF_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,62}$/;

export interface VrfView {
  id: string;
  name: string;
  interfaces: string[];
  disabled: boolean;
  builtin: boolean;
  /** Below `main`: it matches no interface. */
  shadowed: boolean;
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function vrfViews(rows: Row[]): VrfView[] {
  const mainAt = rows.findIndex((r) => r.name === 'main' && (yes(r.builtin) || list(r.interfaces).includes('all')));
  return rows.map((r, i) => ({
    id: r['.id'], name: r.name, interfaces: list(r.interfaces), disabled: yes(r.disabled),
    builtin: yes(r.builtin) || r.name === 'main',
    shadowed: mainAt >= 0 && i > mainAt && r.name !== 'main',
  }));
}

/** A route's gateway table: what follows `@`, or `main` (RouterOS's default). */
export function gatewayTable(gateway: string | undefined): string | null {
  const g = (gateway ?? '').trim();
  if (!g) return null;
  const at = g.lastIndexOf('@');
  return at > 0 ? g.slice(at + 1) : 'main';
}

/**
 * Routes that cross from one table to another: a static route whose gateway
 * resolves in a different table than its own, or goes through an interface
 * another VRF holds.
 */
export function leaks(routes: Row[], vrfs: VrfView[]): { id: string; dst: string; table: string; via: string; gateway: string }[] {
  const ifaceVrf = new Map<string, string>();
  for (const v of vrfs) if (!v.builtin && !v.disabled && !v.shadowed) for (const i of v.interfaces) ifaceVrf.set(i, v.name);
  const out: { id: string; dst: string; table: string; via: string; gateway: string }[] = [];
  for (const r of routes) {
    if (yes(r.dynamic) || !r.gateway) continue;
    const table = r['routing-table'] || 'main';
    const g = r.gateway.trim();
    let via: string;
    if (g.includes('@')) via = gatewayTable(g) ?? 'main';
    else if (g.includes('%')) via = ifaceVrf.get(g.split('%')[1]) ?? 'main';
    // A plain address resolves in main (RouterOS prints "x@main" as just "x").
    else if (/^[\d.:]+$/.test(g)) via = 'main';
    else via = ifaceVrf.get(g) ?? 'main';
    if (via && via !== table) out.push({ id: r['.id'], dst: r['dst-address'], table, via, gateway: g });
  }
  return out;
}

export interface VrfInput { name: string; interfaces: string[]; disabled: boolean }

/**
 * Checks a VRF add or edit. `id` is the VRF being edited. `management` is the
 * interface MikroTik Manager reaches the router on (where its address is).
 */
export function vrfProblem(input: VrfInput, rows: Row[], knownInterfaces: string[], management: string | null, id?: string): string | null {
  if (!VRF_NAME.test(input.name)) return 'Name the VRF with letters, digits, dots, dashes and underscores, starting with a letter.';
  if (input.name === 'main') return '"main" is the built-in VRF.';
  if (rows.some((r) => r.name === input.name && r['.id'] !== id)) return `There is a VRF named ${input.name} already.`;
  if (rows.length >= 1024) return 'RouterOS takes at most 1024 VRFs.';
  if (!input.interfaces.length) return 'Choose the interfaces that belong to this VRF.';
  for (const i of input.interfaces) {
    if (!knownInterfaces.includes(i)) return `${i} isn't an interface of this router.`;
    if (i === management) {
      return `MikroTik Manager reaches this router through ${i}. In a VRF it would be cut off, since the API answers in the main VRF. Leave ${i} out.`;
    }
    const other = rows.find((r) => r['.id'] !== id && r.name !== 'main' && !yes(r.builtin) && list(r.interfaces).includes(i));
    if (other) return `${i} is in the VRF ${other.name} already: an interface belongs to one VRF.`;
  }
  return null;
}

/** Where a new VRF goes: just above `main`, so it matches its interfaces. */
export function placeBefore(rows: Row[]): string | undefined {
  return rows.find((r) => r.name === 'main' && (yes(r.builtin) || list(r.interfaces).includes('all')))?.['.id'];
}

/** The interface the router's management address is on. */
export function managementInterface(addresses: Row[], ip: string | null | undefined): string | null {
  if (!ip) return null;
  return addresses.find((a) => !yes(a.disabled) && (a.address ?? '').split('/')[0] === ip)?.interface ?? null;
}
