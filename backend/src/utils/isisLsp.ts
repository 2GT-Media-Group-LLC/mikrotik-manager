/**
 * IS-IS link-state database (#564). RouterOS prints each LSP's contents as
 * text in `body`: a heading per TLV ("is-reach-ext:", "ip-reach-ext:",
 * "ip6-reach:"...), then one indented "<target> <metric>" line per entry:
 *
 *   nlpid: IP IP6
 *   is-reach-ext:
 *       1920.1680.3301.01 20
 *   ip-reach-ext:
 *       192.168.33.0/24 20
 *
 * The narrow TLVs (is-reach, ip-reach) repeat what the wide ones say when both
 * are sent, so each neighbour and prefix is listed once, at the lowest metric
 * either gave. A prefix printed without a length ("192.168.28.0 1", seen on
 * 7.25.2) is kept as printed.
 */

export interface IsisReach { target: string; metric: number | null }

export interface IsisLsp {
  instance: string | null;
  level: string | null;
  lspId: string;
  /** The originating system: the LSP ID less its pseudonode and fragment ("1920.1680.3301"). */
  systemId: string;
  /** A pseudonode LSP (the DIS speaking for a LAN), "….01-00". */
  pseudonode: boolean;
  fragment: number;
  sequence: string | null;
  age: number | null;
  checksum: string | null;
  protocols: string[];
  /** Neighbours: IS IDs with their pseudonode byte ("1920.1680.3301.01"). */
  neighbors: IsisReach[];
  ipv4: IsisReach[];
  ipv6: IsisReach[];
}

const SECTIONS: Record<string, 'neighbors' | 'ipv4' | 'ipv6'> = {
  'is-reach': 'neighbors', 'is-reach-ext': 'neighbors', 'mt-is-reach': 'neighbors',
  'ip-reach': 'ipv4', 'ip-reach-ext': 'ipv4', 'ip-int-reach': 'ipv4', 'ip-ext-reach': 'ipv4',
  'ip6-reach': 'ipv6', 'mt-ip6-reach': 'ipv6',
};

export function parseLspBody(body: string): Pick<IsisLsp, 'protocols' | 'neighbors' | 'ipv4' | 'ipv6'> {
  const lists = { neighbors: new Map<string, number | null>(), ipv4: new Map<string, number | null>(), ipv6: new Map<string, number | null>() };
  let protocols: string[] = [];
  let current: keyof typeof lists | null = null;
  for (const raw of (body ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const heading = /^\s*([a-z0-9-]+):\s*(.*)$/i.exec(line);
    // A heading starts at the left; entries are indented under it.
    if (heading && !/^\s{2,}/.test(raw)) {
      const name = heading[1].toLowerCase();
      if (name === 'nlpid') protocols = heading[2].split(/\s+/).filter(Boolean);
      current = SECTIONS[name] ?? null;
      continue;
    }
    if (!current) continue;
    const entry = /^\s*(\S+)\s+(\d+)\s*$/.exec(line) ?? /^\s*(\S+)\s*$/.exec(line);
    if (!entry) continue;
    const metric = entry[2] !== undefined ? Number(entry[2]) : null;
    const list = lists[current];
    const had = list.get(entry[1]);
    if (!list.has(entry[1]) || (metric != null && (had == null || metric < had))) list.set(entry[1], metric);
  }
  const out = (m: Map<string, number | null>) => [...m].map(([target, metric]) => ({ target, metric }));
  return { protocols, neighbors: out(lists.neighbors), ipv4: out(lists.ipv4), ipv6: out(lists.ipv6) };
}

const num = (v: string | undefined): number | null => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : null;
};

/** One entry per LSP RouterOS lists, in LSP ID order. */
export function isisLspsFrom(rows: Record<string, string>[]): IsisLsp[] {
  const out: IsisLsp[] = [];
  for (const r of rows) {
    const lspId = r['lsp-id'] ?? '';
    const m = /^(.+)\.([0-9a-f]{2})-([0-9a-f]{2})$/i.exec(lspId);
    if (!m) continue;
    out.push({
      instance: r['instance'] || null, level: r['level'] || null, lspId,
      systemId: m[1], pseudonode: m[2] !== '00', fragment: parseInt(m[3], 16),
      sequence: r['sequence'] || null, age: num(r['age']), checksum: r['checksum'] || null,
      ...parseLspBody(r['body'] ?? ''),
    });
  }
  return out.sort((a, b) => (a.instance ?? '').localeCompare(b.instance ?? '') || (a.level ?? '').localeCompare(b.level ?? '') || a.lspId.localeCompare(b.lspId));
}
