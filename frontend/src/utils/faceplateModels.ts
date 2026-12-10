/**
 * Built-in faceplate layouts per device model, so the diagram matches the
 * physical front panel without the operator choosing anything.
 *
 * To add a model: add one entry to MODEL_LAYOUTS keyed by the model string as
 * RouterOS reports it (matched case-insensitively). Only list what has been
 * verified against the real panel; omitted fields keep the generic behaviour.
 * A localStorage choice (`faceplate.evenTop.<model>`) still overrides
 * `etherEvenOnTop`.
 */
import { chunkRows, staggerBlocks, type StaggerBlock } from './faceplateLayout';

export type SfpLayout =
  /** One unwrapped row, left to right. */
  | { rows: 1 }
  /** Two rows in banks of four: 2 4 over 1 3, then 6 8 over 5 7. */
  | { rows: 2; evenOnTop: true }
  /** Two rows in one evenly spaced block: 2 4 6 .. over 1 3 5 .. */
  | { rows: 2; evenOnTop: true; continuous: true };

export interface ModelLayout {
  /** Ethernet ports: 2 4 6.. on the top row. */
  etherEvenOnTop?: boolean;
  /** SFP / SFP+ / SFP28 cages. */
  sfp?: SfpLayout;
  /** QSFP cages stacked in pairs, 2 over 1. */
  qsfpStacked?: boolean;
  /**
   * Management ports, by factory name, shown in a group of their own rather
   * than as the last port of the ethernet rows (ether49 on a CRS354, #582).
   */
  mgmtEther?: string[];
  /** Ethernet ports per block on the panel, two rows high: a CRS354 has four blocks of 12. */
  etherBlock?: number;
}

export const MODEL_LAYOUTS: Record<string, ModelLayout> = {
  'CRS354-48P-4S+2Q+': { etherEvenOnTop: true, sfp: { rows: 2, evenOnTop: true }, qsfpStacked: true, mgmtEther: ['ether49'], etherBlock: 12 },
  // The same front panel without PoE; Ron's screenshot on #582.
  'CRS354-48G-4S+2Q+': { etherEvenOnTop: true, sfp: { rows: 2, evenOnTop: true }, qsfpStacked: true, mgmtEther: ['ether49'], etherBlock: 12 },
  'CRS510-8XS-2XQ': { sfp: { rows: 2, evenOnTop: true }, qsfpStacked: true },
  'CRS317-1G-16S+': { sfp: { rows: 1 } },
  // SFP28 in stacked pairs, evenly spaced; QSFP28 side by side. Checked
  // against front-panel photos.
  'CCR2216-1G-12XS-2XQ': { sfp: { rows: 2, evenOnTop: true, continuous: true } },
  'CRS518-16XS-2XQ': { sfp: { rows: 2, evenOnTop: true, continuous: true } },
  // Ethers verified on the physical unit; SFP+ layout not verified.
  'CRS328-24P-4S+': { etherEvenOnTop: true },
};

const NORMALISED = new Map(
  Object.entries(MODEL_LAYOUTS).map(([k, v]) => [k.trim().toLowerCase(), v]),
);

/** Case-insensitive lookup on the device model string, with or without a `RB`-style suffix like `-RM`. */
export function lookupModelLayout(model: string | null | undefined): ModelLayout | undefined {
  const m = (model || '').trim().toLowerCase();
  if (!m) return undefined;
  const exact = NORMALISED.get(m);
  if (exact) return exact;
  // Rackmount / revision suffixes ("CRS317-1G-16S+RM") still match their base model.
  for (const [k, v] of NORMALISED) {
    if (m.startsWith(k) && /^(rm|-rm|r\d*)$/.test(m.slice(k.length))) return v;
  }
  return undefined;
}

/** Stored choice wins; otherwise the model default; otherwise odd on top. */
export function resolveEvenOnTop(stored: string | null, layout: ModelLayout | undefined): boolean {
  if (stored === '1') return true;
  if (stored === '0') return false;
  return !!layout?.etherEvenOnTop;
}

export type SfpArrangement<T> =
  | { kind: 'rows'; rows: T[][] }
  | { kind: 'banks'; banks: StaggerBlock<T>[] };

/** Arrange individual SFP ports. Unknown models: plain wrapped rows, as before. */
export function arrangeSfp<T>(ports: T[], layout: ModelLayout | undefined, columns: number): SfpArrangement<T> {
  const sfp = layout?.sfp;
  if (!sfp) return { kind: 'rows', rows: chunkRows(ports, columns) };
  if (sfp.rows === 1) return { kind: 'rows', rows: ports.length ? [ports] : [] };
  const perBank = 'continuous' in sfp ? Math.ceil(ports.length / 2) : 2;
  return { kind: 'banks', banks: staggerBlocks(ports, perBank, true) };
}

/** Cages stacked in pairs: even-numbered cage above its odd neighbour. */
export function stackCages<T>(cages: T[]): StaggerBlock<T>[] {
  const out: StaggerBlock<T>[] = [];
  for (let i = 0; i < cages.length; i += 2) {
    const pair = cages.slice(i, i + 2);
    out.push(pair.length === 2 ? { top: [pair[1]], bottom: [pair[0]] } : { top: pair, bottom: [] });
  }
  return out;
}

/** A rate like "100Gbps" or "25G" in Gbit/s; null when it isn't known. */
function gbps(rate: string | null | undefined): number | null {
  const m = /^([\d.]+)\s*([GM])/i.exec(rate ?? '');
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2].toUpperCase() === 'G' ? n : n / 1000;
}

interface LaneState { name?: string; running?: boolean; disabled?: boolean; link_rate?: string | null; speed?: string }

/**
 * The boxes a cage draws: its one real port, or its breakout lanes.
 *
 * A 40G or 100G module in a breakout-capable cage still shows in RouterOS as
 * four lanes, with only the first running and the rest unusable. That's one
 * port in use, so it's drawn as that one port, and so is an empty cage. Otherwise every lane is drawn
 * with its own state: the faceplate used to paint all four green whenever one
 * lane ran, including a breakout cable with three of its ends unplugged
 * (discussion #85).
 */
export function cageTiles<T extends LaneState>(cage: { lanes: T[]; singlePort?: T }): T[] {
  if (cage.singlePort) return [cage.singlePort];
  const running = cage.lanes.filter((l) => l.running && !l.disabled);
  // Nothing linked: an empty cage is one hole in the panel, so one port, the
  // first lane, which a 40G or 100G module uses (#582). Lanes show once a
  // breakout links.
  if (running.length === 0 && cage.lanes.length > 0) return [cage.lanes[0]];
  if (running.length === 1 && (gbps(running[0].link_rate ?? running[0].speed) ?? 0) >= 40) return [running[0]];
  return cage.lanes;
}
