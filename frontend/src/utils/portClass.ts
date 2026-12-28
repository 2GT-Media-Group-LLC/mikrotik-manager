/**
 * Working out what a switch port actually is.
 *
 * Every classification in the faceplate used to be a test on the *display*
 * name: copper if it began with `ether`, a QSFP cage if it began with `qsfp`,
 * and SFP for everything else. Which meant a port renamed to something useful
 * stopped being what it is. Reported by a user who renamed a port to
 * `starlink1` and watched it move into the SFP group (#146).
 *
 * The display name is the one field guaranteed *not* to describe the hardware,
 * because it is the one field users are invited to change.
 *
 * Two things were checked on real devices before writing this rather than
 * assumed:
 *
 * **`type` cannot help.** RouterOS reports `type=ether` for every physical
 * port, whether it is the copper `ether1`, an `sfp28-*` cage or a `qsfp28`
 * breakout lane. Confirmed across a CRS510, a CCR2216, a CRS309 and a wAP ax.
 *
 * **`default-name` can.** RouterOS keeps the factory name alongside the current
 * one. Renaming `sfp-sfpplus8` on the test switch gave:
 *
 *     name=starlink1   default-name=sfp-sfpplus8
 *
 * so the hardware identity survives. It is present on `/interface/print detail`
 * for physical ports, which the collector already calls.
 *
 * Classification therefore keys on `default_name` and falls back to `name`.
 * The fallback is not a nicety: rows collected before this shipped have no
 * default name until the next slow poll, and falling back reproduces exactly
 * the old behaviour rather than mis-sorting everything for one poll cycle.
 */

export type PortKind =
  /** Copper ethernet — `ether1`. */
  | 'copper'
  /** A discrete SFP/SFP+/SFP28 cage — `sfp1`, `sfp-sfpplus3`, `sfp28-5`. */
  | 'sfp'
  /** One lane of a QSFP cage broken out — `qsfp28-1-3`. */
  | 'qsfp-lane'
  /** A whole QSFP cage presented as one port — `qsfp28-2`. */
  | 'qsfp'
  /** Not a physical port: bridge, bond, VLAN, loopback. */
  | 'virtual';

export interface PortIdentity {
  kind: PortKind;
  /** Which QSFP cage a lane belongs to, e.g. `qsfp28-1`. Null otherwise. */
  cageKey: string | null;
  /** Lane number within the cage, 1-based. Null otherwise. */
  lane: number | null;
  /** Short label for the tile: `5`, `S3`, `1/3`. */
  label: string;
  /** The name classification was based on — factory name where known. */
  basis: string;
}

export interface PortLike {
  name: string;
  default_name?: string | null;
  type?: string;
  /**
   * From /interface/ethernet/monitor. Null means not an SFP cage at all, which
   * is physical fact rather than a naming convention and therefore outranks the
   * factory name when deciding copper from fibre.
   */
  sfp_present?: boolean | null;
}

/** Interface types RouterOS uses for things that are not physical ports. */
const VIRTUAL_TYPES = new Set(['bridge', 'bond', 'vlan', 'loopback', 'vrrp', 'vpls', 'wg', 'veth']);

/**
 * The factory name if we have one, otherwise whatever it is called now.
 *
 * Exported because callers that sort or group need to agree with this exactly;
 * a second copy of the fallback rule is how the two drift apart.
 */
export function portBasis(port: PortLike): string {
  const def = (port.default_name || '').trim();
  return def || (port.name || '').trim();
}

/**
 * Short label for a port tile.
 *
 * Moved here from the faceplate unchanged, so the labels users already
 * recognise are preserved exactly. The only difference is what it is given:
 * the factory name rather than the display name, so a renamed port keeps the
 * label matching the silkscreen on the box.
 */
export function portLabel(basis: string): string {
  if (basis.startsWith('sfp-sfpplus')) return `P${basis.replace('sfp-sfpplus', '')}`;
  if (basis.startsWith('sfp')) return `S${basis.replace('sfp', '')}`;
  if (basis.startsWith('combo')) return `C${basis.replace('combo', '')}`;
  if (basis.startsWith('ether')) return basis.replace('ether', '');
  if (basis.startsWith('bridge')) return basis.replace('bridge', '') || 'BR';
  const bondMatch = basis.match(/^bond(\d*)$/i);
  if (bondMatch) return `B${bondMatch[1]}`;
  const lagMatch = basis.match(/^lag(\d*)$/i);
  if (lagMatch) return `L${lagMatch[1]}`;
  const plus = basis.match(/^qsfpplus(\d+)-(\d+)$/i);
  if (plus) return `${plus[1]}/${plus[2]}`;
  if (/^qsfp/i.test(basis) && !basis.match(/-\d+-\d+$/)) {
    return `Q${basis.match(/-(\d+)$/)?.[1] ?? ''}`;
  }
  return basis.slice(0, 4);
}

export function classifyPort(port: PortLike): PortIdentity {
  const basis = portBasis(port);
  const type = (port.type || '').toLowerCase();

  // Type is authoritative for the virtual cases — a bridge is a bridge whatever
  // it is called — and useless for telling physical ports apart.
  if (VIRTUAL_TYPES.has(type)) {
    return { kind: 'virtual', cageKey: null, lane: null, label: portLabel(port.name), basis };
  }

  // Where the device has told us whether the port is a cage, believe it over
  // any naming convention: RouterOS reports sfp-module-present only on ports
  // that physically have a cage. QSFP naming still decides lane grouping, since
  // monitor says nothing about which cage a lane belongs to.
  if (port.sfp_present !== undefined && port.sfp_present !== null && !/^qsfp/i.test(basis)) {
    return { kind: 'sfp', cageKey: null, lane: null, label: portLabel(basis), basis };
  }

  // QSFP+ lanes as the CRS3xx name them: qsfpplus1-1 to qsfpplus2-4, the cage
  // number joined to "qsfpplus". With one hyphen they don't fit the breakout
  // pattern below, so each lane drew as a cage of its own, labelled with its
  // lane number (Q1, Q1, Q2, Q2 … on a CRS354, Discussion #85). A 40G module
  // runs on lane 1 of its cage.
  const plusLane = /^(qsfpplus(\d+))-(\d+)$/i.exec(basis);
  if (plusLane) {
    return {
      kind: 'qsfp-lane',
      cageKey: plusLane[1],
      lane: Number(plusLane[3]),
      label: `${plusLane[2]}/${plusLane[3]}`,
      basis,
    };
  }

  // Breakout lane: qsfp28-1-3, qsfp-4-2. The cage index and the lane index are
  // the last two numeric groups.
  const laneMatch = /^(qsfp[^-]*(?:-[^-\d][^-]*)*-(\d+))-(\d+)$/i.exec(basis);
  if (laneMatch) {
    return {
      kind: 'qsfp-lane',
      cageKey: laneMatch[1],
      lane: Number(laneMatch[3]),
      label: `${laneMatch[2]}/${laneMatch[3]}`,
      basis,
    };
  }

  if (/^qsfp/i.test(basis)) {
    return { kind: 'qsfp', cageKey: basis, lane: null, label: portLabel(basis), basis };
  }

  // Every SFP variant: sfp1, sfp-sfpplus3, sfp28-5, sfpplus2.
  if (/^sfp/i.test(basis)) {
    return { kind: 'sfp', cageKey: null, lane: null, label: portLabel(basis), basis };
  }

  if (/^ether/i.test(basis)) {
    return { kind: 'copper', cageKey: null, lane: null, label: portLabel(basis), basis };
  }

  // An unrecognised physical port. Treated as copper rather than swept into the
  // SFP group, which is what the old "everything that is not ether" rule did.
  // Showing it in the wrong group is worse than showing it plainly.
  return { kind: 'copper', cageKey: null, lane: null, label: portLabel(basis), basis };
}

/**
 * Where a port's family sits among the SFP ports: SFP, combo, SFP+, then SFP28
 * and faster. Each family numbers its ports from 1, so without this they mix:
 * combo1, sfp-sfpplus1, sfp1, combo2, ... on a CRS328-4C-20S-4S+.
 */
function familyOrder(basis: string): number {
  if (/^combo/i.test(basis)) return 0.1;
  if (/^(sfp-)?sfpplus/i.test(basis)) return 0.2;
  if (/^sfp\d+-/i.test(basis)) return 0.3;
  return 0;
}

/**
 * What the port table says about a cage with no module, or null when there's
 * nothing to say. A combo port also has a copper socket, so its empty cage
 * doesn't mean the port is empty.
 */
export function emptyCageNote(port: PortLike & { running?: boolean }): string | null {
  if (port.sfp_present !== false) return null;
  if (!/^combo/i.test(portBasis(port))) return 'empty cage';
  return port.running ? 'copper' : 'no SFP module';
}

/** Display order: copper, then SFP by family, then QSFP, then virtual — numeric within each. */
export function portSortKey(port: PortLike): [number, number, string] {
  const id = classifyPort(port);
  const rank: Record<PortKind, number> = {
    copper: 0, sfp: 1, 'qsfp-lane': 2, qsfp: 2, virtual: 3,
  };
  const digits = /(\d+)(?:-(\d+))?$/.exec(id.basis);
  // "sfp28-10" and "qsfp28-2" end in rate-port: the port is the second number,
  // not the 28 (which sorted every SFP28 port as port 28, so 10 came before 2).
  // A breakout lane ("qsfp28-2-1") ends in cage-lane, where the cage comes first.
  const second = (id.kind === 'sfp' || id.kind === 'qsfp') && digits?.[2] !== undefined;
  const major = digits ? Number(second ? digits[2] : digits[1]) : 0;
  // A combo port goes with the SFP families even before its cage is known.
  const combo = id.kind === 'copper' && /^combo/i.test(id.basis);
  const base = combo ? rank.sfp : rank[id.kind];
  return [base === rank.sfp ? base + familyOrder(id.basis) : base, major, id.basis];
}
