/**
 * Queue Tree (#675): RouterOS's /queue/tree, read as a tree and checked before
 * a write, so the form and the server refuse the same things RouterOS would.
 *
 * Each entry has a parent: `global` (everything the router handles), an
 * interface (traffic leaving it), or another entry by name. Leaves pick their
 * traffic by packet mark, set by mangle rules. Rates are bits per second;
 * RouterOS prints them as plain numbers and takes k, M, G or T suffixes.
 *
 * The rules below are what RouterOS 7.25 refused on a lab router: a parent
 * that is the entry itself or one of its children, a name already used, a
 * priority outside 1-8, a max limit below the limit at (0 counts as 0 there),
 * a burst limit below the max limit, a burst threshold above the burst limit,
 * and a burst limit without a burst time.
 */

type Ros = Record<string, string>;

export interface QueueTreeEntry {
  id: string;
  name: string;
  parent: string;
  packetMarks: string[];
  limitAt: number;
  maxLimit: number;
  burstLimit: number;
  burstThreshold: number;
  /** Seconds. */
  burstTime: number;
  priority: number;
  queue: string;
  disabled: boolean;
  /** RouterOS marks an entry invalid when its parent is missing, disabled or invalid. */
  invalid: boolean;
  dynamic: boolean;
  comment: string | null;
  /** Live counters, when the device returns them. */
  rate: number | null;
  packetRate: number | null;
  bytes: number | null;
  packets: number | null;
  dropped: number | null;
  queuedBytes: number | null;
}

const isTrue = (v: string | undefined) => v === 'true' || v === 'yes';
const num = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const UNITS = new Map([['k', 1e3], ['K', 1e3], ['M', 1e6], ['G', 1e9], ['T', 1e12]]);

/**
 * A rate as RouterOS takes it: digits, optionally with a decimal part and a
 * k/K, M, G or T suffix (10M, 1.5G, 512k). Lower-case m isn't megabits to
 * RouterOS, so it isn't here either. '' is 0 (no limit). Null when invalid.
 */
export function parseRate(v: string): number | null {
  const s = v.trim();
  if (s === '') return 0;
  const unit = UNITS.get(s.slice(-1));
  const digits = unit ? s.slice(0, -1) : s;
  if (!/^\d+$/.test(digits) && !/^\d+\.\d+$/.test(digits)) return null;
  const n = Number(digits) * (unit ?? 1);
  // RouterOS keeps whole bits; 1.0005k isn't a rate it can store.
  return Number.isSafeInteger(Math.round(n)) && Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : null;
}

/** A rate in the shortest exact form: 100000000 → 100M, 1500000 → 1.5M, 512000 → 512k. */
export function formatRate(bits: number): string {
  if (!bits) return '0';
  for (const [u, f] of [['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3]] as const) {
    if (bits < f) continue;
    const x = bits / f;
    if (Math.abs(x * 1000 - Math.round(x * 1000)) < 1e-6) return `${Number(x.toFixed(3))}${u}`;
  }
  return String(bits);
}

/**
 * A burst time as RouterOS takes it: plain seconds (10), or with units
 * (10s, 1m30s, 1h). '' is 0. Returns seconds, or null when invalid.
 */
export function parseDuration(v: string): number | null {
  const s = v.trim();
  if (s === '') return 0;
  if (/^\d+$/.test(s)) return Number(s);
  // 1h2m3s: each unit at most once, in that order, and nothing else.
  const parts = s.match(/\d+[hms]/g) ?? [];
  if (parts.join('') !== s) return null;
  let total = 0;
  let last = -1;
  for (const part of parts) {
    const unit = 'hms'.indexOf(part.slice(-1));
    if (unit <= last) return null;
    last = unit;
    total += Number(part.slice(0, -1)) * (unit === 0 ? 3600 : unit === 1 ? 60 : 1);
  }
  return total;
}

/** Packet marks as RouterOS 7 prints them: comma-separated, '' for none. */
export function splitMarks(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Rows from /queue/tree/print, in the device's order. */
export function readQueueTree(rows: Ros[]): QueueTreeEntry[] {
  return rows.map((r, i) => ({
    id: r['.id'] ?? String(i),
    name: r['name'] ?? '',
    parent: r['parent'] ?? '',
    packetMarks: splitMarks(r['packet-mark']),
    limitAt: num(r['limit-at']) ?? 0,
    maxLimit: num(r['max-limit']) ?? 0,
    burstLimit: num(r['burst-limit']) ?? 0,
    burstThreshold: num(r['burst-threshold']) ?? 0,
    burstTime: parseDuration(r['burst-time'] ?? '') ?? 0,
    priority: num(r['priority']) ?? 8,
    queue: r['queue'] ?? '',
    disabled: isTrue(r['disabled']),
    invalid: isTrue(r['invalid']),
    dynamic: isTrue(r['dynamic']),
    comment: r['comment']?.trim() ? r['comment'] : null,
    rate: num(r['rate']),
    packetRate: num(r['packet-rate']),
    bytes: num(r['bytes']),
    packets: num(r['packets']),
    dropped: num(r['dropped']),
    queuedBytes: num(r['queued-bytes']),
  }));
}

/** Names of every entry below `name`, children first then theirs. Loop-safe. */
export function descendantsOf(entries: Pick<QueueTreeEntry, 'name' | 'parent'>[], name: string): string[] {
  const out: string[] = [];
  const seen = new Set([name]);
  const todo = [name];
  for (let p = todo.shift(); p !== undefined; p = todo.shift()) {
    for (const e of entries) {
      if (e.parent === p && p !== 'global' && !seen.has(e.name)) { seen.add(e.name); out.push(e.name); todo.push(e.name); }
    }
  }
  return out;
}

/**
 * Where an entry's traffic comes from: follow parents up to `global` or an
 * interface (whatever isn't another entry). Null on a loop, which RouterOS
 * refuses but a bad read could still show.
 */
export function attachmentOf(entries: Pick<QueueTreeEntry, 'name' | 'parent'>[], name: string, parent?: string): string | null {
  const byName = new Map(entries.map((e) => [e.name, e.parent]));
  const seen = new Set([name]);
  let cur = parent ?? byName.get(name);
  while (cur !== undefined && cur !== 'global' && byName.has(cur)) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    cur = byName.get(cur);
  }
  return cur ?? null;
}

export interface QueueTreeNode<E = QueueTreeEntry> {
  entry: E;
  depth: number;
  children: QueueTreeNode<E>[];
}

/**
 * The entries as a forest: an entry whose parent is another entry sits under
 * it; the rest (on global, an interface, or a parent that was removed) are
 * roots. Device order is kept among siblings. An entry caught in a loop is
 * shown as a root rather than lost.
 */
export function buildQueueTree<E extends Pick<QueueTreeEntry, 'name' | 'parent'>>(entries: E[]): QueueTreeNode<E>[] {
  const names = new Set(entries.map((e) => e.name));
  const placed = new Set<E>();
  const grow = (e: E, depth: number, path: Set<string>): QueueTreeNode<E> => {
    placed.add(e);
    const next = new Set(path).add(e.name);
    const children = entries
      .filter((c) => c.parent === e.name && c.parent !== 'global' && c !== e && !next.has(c.name) && !placed.has(c))
      .map((c) => grow(c, depth + 1, next));
    return { entry: e, depth, children };
  };
  const roots: QueueTreeNode<E>[] = [];
  for (const e of entries) if (e.parent === 'global' || !names.has(e.parent) || e.parent === e.name) roots.push(grow(e, 0, new Set()));
  for (const e of entries) if (!placed.has(e)) roots.push(grow(e, 0, new Set()));
  return roots;
}

/** The tree as rows in display order, each with its depth. */
export function flattenTree<E>(nodes: QueueTreeNode<E>[]): QueueTreeNode<E>[] {
  return nodes.flatMap((n) => [n, ...flattenTree(n.children)]);
}

/** What a request may set, in the form's own names. */
export interface QueueTreeInput {
  name?: unknown;
  parent?: unknown;
  packet_marks?: unknown;
  limit_at?: unknown;
  max_limit?: unknown;
  burst_limit?: unknown;
  burst_threshold?: unknown;
  burst_time?: unknown;
  priority?: unknown;
  queue?: unknown;
  comment?: unknown;
  disabled?: unknown;
}

export interface QueueTreeContext {
  entries: Pick<QueueTreeEntry, 'id' | 'name' | 'parent'>[];
  interfaces: string[];
  /** Null when the device's queue types couldn't be read: any name is let through. */
  queueTypes: string[] | null;
  /** RouterOS 6 takes one packet mark per entry, 7 several. */
  rosMajor: number;
  /** The entry being edited, absent for a new one. */
  editing?: Pick<QueueTreeEntry, 'id' | 'name' | 'parent'>;
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v)).trim();
const RATE_HINT = 'a rate like 512k, 10M or 1G';

/**
 * Check a whole entry (the form sends every field) and turn it into RouterOS
 * parameters. Errors are keyed by the form's field names. A rate left empty
 * is sent as 0, which RouterOS reads as no limit; an empty comment or packet
 * mark list clears it.
 */
export function planQueueTreeEntry(input: QueueTreeInput, ctx: QueueTreeContext):
  { params: Record<string, string>; errors?: undefined } | { errors: Record<string, string>; params?: undefined } {
  const e: Record<string, string> = {};
  const others = ctx.entries.filter((x) => x.id !== ctx.editing?.id);

  const name = str(input.name);
  if (!name) e.name = 'Give the queue a name.';
  else if (name.length > 100) e.name = 'Keep the name to 100 characters.';
  else if ([...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) e.name = 'The name can\'t contain control characters.';
  else if (name !== ctx.editing?.name && (name === 'global' || ctx.interfaces.includes(name))) e.name = `"${name}" is ${name === 'global' ? 'the global parent' : 'an interface'}; pick another name so parents stay unambiguous.`;
  else if (others.some((x) => x.name === name)) e.name = `Another queue is already called "${name}".`;

  const parent = str(input.parent);
  const entryNames = new Set(others.map((x) => x.name));
  if (!parent) e.parent = 'Choose a parent.';
  else if (parent !== 'global' && (parent === name || (ctx.editing && parent === ctx.editing.name))) e.parent = 'A queue can\'t be its own parent.';
  else if (ctx.editing && descendantsOf(ctx.entries, ctx.editing.name).includes(parent)) e.parent = `${parent} is below this queue; a queue can't hang under its own child.`;
  else if (parent !== 'global' && !ctx.interfaces.includes(parent) && !entryNames.has(parent) && parent !== ctx.editing?.parent) {
    e.parent = `${parent} isn't global, an interface or another queue on this device.`;
  }

  const rawMarks = Array.isArray(input.packet_marks) ? input.packet_marks.map(str) : splitMarks(str(input.packet_marks));
  const marks = [...new Set(rawMarks.filter(Boolean))];
  const badMark = marks.find((m) => m.length > 64 || !/^[^\s,"]+$/.test(m));
  if (badMark !== undefined) e.packet_marks = `"${badMark}" isn't a packet mark: no spaces, commas or quotes, 64 characters at most.`;
  else if (marks.length > 1 && ctx.rosMajor < 7) e.packet_marks = 'RouterOS 6 takes one packet mark per queue.';

  const rateOf = (v: unknown, fail: (msg: string) => void): number => {
    const r = parseRate(str(v));
    if (r === null) fail(`Enter ${RATE_HINT}, or leave it empty.`);
    return r ?? 0;
  };
  const rates = {
    limit_at: rateOf(input.limit_at, (m) => { e.limit_at = m; }),
    max_limit: rateOf(input.max_limit, (m) => { e.max_limit = m; }),
    burst_limit: rateOf(input.burst_limit, (m) => { e.burst_limit = m; }),
    burst_threshold: rateOf(input.burst_threshold, (m) => { e.burst_threshold = m; }),
  };
  const burstTime = parseDuration(str(input.burst_time));
  if (burstTime === null) e.burst_time = 'Enter seconds, like 10s or 1m30s.';

  if (!e.limit_at && !e.max_limit && rates.limit_at > 0 && rates.max_limit < rates.limit_at) {
    e.max_limit = rates.max_limit === 0 ? 'Set a max limit at least as high as the limit at.' : 'The max limit can\'t be below the limit at.';
  }
  if (!e.burst_limit && rates.burst_limit > 0) {
    if (!e.max_limit && rates.max_limit > 0 && rates.burst_limit < rates.max_limit) e.burst_limit = 'The burst limit can\'t be below the max limit.';
    if (!e.burst_time && burstTime === 0) e.burst_time = 'A burst limit needs a burst time.';
    if (!e.burst_threshold && rates.burst_threshold > rates.burst_limit) e.burst_threshold = 'The burst threshold can\'t be above the burst limit.';
  }

  const priorityText = str(input.priority) || '8';
  const priority = Number(priorityText);
  if (!/^\d+$/.test(priorityText) || priority < 1 || priority > 8) e.priority = 'Priority is 1 (first) to 8 (last).';

  const queue = str(input.queue);
  if (queue && ctx.queueTypes && !ctx.queueTypes.includes(queue)) e.queue = `${queue} isn't a queue type on this device.`;

  const comment = input.comment === undefined || input.comment === null ? '' : String(input.comment);
  if (comment.length > 255) e.comment = 'Keep the comment to 255 characters.';
  else if (/[\r\n]/.test(comment)) e.comment = 'The comment has to be one line.';

  if (Object.keys(e).length) return { errors: e };
  const params: Record<string, string> = {
    name,
    parent,
    'packet-mark': marks.join(','),
    'limit-at': String(rates.limit_at),
    'max-limit': String(rates.max_limit),
    'burst-limit': String(rates.burst_limit),
    'burst-threshold': String(rates.burst_threshold),
    'burst-time': `${burstTime}s`,
    priority: String(priority),
    comment,
  };
  if (queue) params.queue = queue;
  if (input.disabled !== undefined) params.disabled = input.disabled === true || input.disabled === 'true' || input.disabled === 'yes' ? 'yes' : 'no';
  return { params };
}

/**
 * The input for an entry as it is now, so a partial request (enable or
 * disable alone) can be checked as a whole entry.
 */
export function entryAsInput(e: QueueTreeEntry): QueueTreeInput {
  return {
    name: e.name,
    parent: e.parent,
    packet_marks: e.packetMarks,
    limit_at: String(e.limitAt),
    max_limit: String(e.maxLimit),
    burst_limit: String(e.burstLimit),
    burst_threshold: String(e.burstThreshold),
    burst_time: `${e.burstTime}s`,
    priority: String(e.priority),
    queue: e.queue,
    comment: e.comment ?? '',
    disabled: e.disabled,
  };
}

/** A one-line description of an entry for Change Guard and the review. */
export function describeEntry(p: Record<string, string>): string {
  const max = Number(p['max-limit'] || 0);
  return `Queue Tree entry "${p.name}" on ${p.parent}${max ? `, max limit ${formatRate(max)}` : ''}`;
}
