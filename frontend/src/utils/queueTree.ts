/**
 * Queue Tree (#675): the form's checks and the tree layout. The checks are
 * the server's (backend/src/utils/queueTree.ts), so the form says what's
 * wrong before anything is sent; keep the two in step.
 */
import type { QueueTreeEntry } from '../services/api';

const UNITS = new Map([['k', 1e3], ['K', 1e3], ['M', 1e6], ['G', 1e9], ['T', 1e12]]);

/** A rate as RouterOS takes it (10M, 1.5G, 512k, 2500000); '' is 0. Null when invalid. */
export function parseRate(v: string): number | null {
  const s = v.trim();
  if (s === '') return 0;
  const unit = UNITS.get(s.slice(-1));
  const digits = unit ? s.slice(0, -1) : s;
  if (!/^\d+$/.test(digits) && !/^\d+\.\d+$/.test(digits)) return null;
  const n = Number(digits) * (unit ?? 1);
  return Number.isSafeInteger(Math.round(n)) && Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : null;
}

/** Bits per second in the shortest exact form: 100000000 → 100M, 1500000 → 1.5M. */
export function formatRate(bits: number): string {
  if (!bits) return '0';
  for (const [u, f] of [['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3]] as const) {
    if (bits < f) continue;
    const x = bits / f;
    if (Math.abs(x * 1000 - Math.round(x * 1000)) < 1e-6) return `${Number(x.toFixed(3))}${u}`;
  }
  return String(bits);
}

/** A live rate for the table, rounded: 1234567 → 1.23 Mbps. */
export function formatBps(bits: number | null): string {
  if (bits === null) return '—';
  if (bits < 1000) return `${bits} bps`;
  for (const [u, f] of [['Gbps', 1e9], ['Mbps', 1e6], ['kbps', 1e3]] as const) {
    if (bits >= f) return `${Number((bits / f).toPrecision(3))} ${u}`;
  }
  return `${bits} bps`;
}

/** A burst time: seconds (10), or with units (10s, 1m30s, 1h); '' is 0. Null when invalid. */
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

type Named = Pick<QueueTreeEntry, 'name' | 'parent'>;

/** Names of every entry below `name`. Loop-safe. */
export function descendantsOf(entries: Named[], name: string): string[] {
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

/** Where an entry's traffic comes from: its parents followed up to global or an interface. Null on a loop. */
export function attachmentOf(entries: Named[], parent: string): string | null {
  const byName = new Map(entries.map((e) => [e.name, e.parent]));
  const seen = new Set<string>();
  let cur: string | undefined = parent;
  while (cur !== undefined && cur !== 'global' && byName.has(cur)) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    cur = byName.get(cur);
  }
  return cur ?? null;
}

export interface TreeRow<E> { entry: E; depth: number; childCount: number }

/**
 * The entries in tree order: each entry followed by the ones below it, roots
 * (on global, an interface, or a removed parent) in device order. An entry in
 * a loop is listed as a root rather than lost.
 */
export function treeRows<E extends Named>(entries: E[]): TreeRow<E>[] {
  const names = new Set(entries.map((e) => e.name));
  const placed = new Set<E>();
  const out: TreeRow<E>[] = [];
  const walk = (e: E, depth: number) => {
    placed.add(e);
    const kids = entries.filter((c) => c.parent === e.name && c.parent !== 'global' && c !== e && !placed.has(c));
    out.push({ entry: e, depth, childCount: kids.length });
    for (const c of kids) if (!placed.has(c)) walk(c, depth + 1);
  };
  for (const e of entries) if (!placed.has(e) && (e.parent === 'global' || !names.has(e.parent) || e.parent === e.name)) walk(e, 0);
  for (const e of entries) if (!placed.has(e)) walk(e, 0);
  return out;
}

export interface ParentChoices { interfaces: string[]; queues: string[] }

/** What the parent list offers: global, the interfaces, and every entry but this one and those below it. */
export function parentChoices(entries: Named[], interfaces: string[], editingName?: string): ParentChoices {
  const below = editingName ? new Set([editingName, ...descendantsOf(entries, editingName)]) : new Set<string>();
  // An entry called global can't be chosen: parent=global always means the global parent.
  return { interfaces, queues: entries.map((e) => e.name).filter((n) => n !== 'global' && !below.has(n)) };
}

export interface QueueTreeForm {
  name: string;
  parent: string;
  packetMarks: string[];
  limitAt: string;
  maxLimit: string;
  burstLimit: string;
  burstThreshold: string;
  burstTime: string;
  priority: string;
  queue: string;
  comment: string;
  disabled: boolean;
}

export const EMPTY_QUEUE_TREE_FORM: QueueTreeForm = {
  name: '', parent: 'global', packetMarks: [], limitAt: '', maxLimit: '', burstLimit: '', burstThreshold: '',
  burstTime: '', priority: '8', queue: '', comment: '', disabled: false,
};

/** The form for an entry as it is, rates in their short form. */
export function formFromEntry(e: QueueTreeEntry): QueueTreeForm {
  const rate = (n: number) => (n ? formatRate(n) : '');
  return {
    name: e.name, parent: e.parent, packetMarks: [...e.packetMarks], limitAt: rate(e.limitAt), maxLimit: rate(e.maxLimit),
    burstLimit: rate(e.burstLimit), burstThreshold: rate(e.burstThreshold), burstTime: e.burstTime ? `${e.burstTime}s` : '',
    priority: String(e.priority), queue: e.queue, comment: e.comment ?? '', disabled: e.disabled,
  };
}

/** The request body, in the server's names. */
export function queueTreePayload(f: QueueTreeForm) {
  return {
    name: f.name.trim(), parent: f.parent, packet_marks: f.packetMarks, limit_at: f.limitAt.trim(), max_limit: f.maxLimit.trim(),
    burst_limit: f.burstLimit.trim(), burst_threshold: f.burstThreshold.trim(), burst_time: f.burstTime.trim(),
    priority: f.priority, queue: f.queue, comment: f.comment, disabled: f.disabled,
  };
}

/** A packet mark as RouterOS stores it in a list: no spaces, commas or quotes. */
export function packetMarkError(m: string): string | null {
  return m.length > 64 || !/^[^\s,"]+$/.test(m) ? `"${m}" isn't a packet mark: no spaces, commas or quotes, 64 characters at most.` : null;
}

export interface QueueTreeFormContext {
  entries: Pick<QueueTreeEntry, 'id' | 'name' | 'parent'>[];
  interfaces: string[];
  queueTypes: string[] | null;
  rosMajor: number;
  editing?: Pick<QueueTreeEntry, 'id' | 'name' | 'parent'>;
}

const RATE_HINT = 'Enter a rate like 512k, 10M or 1G, or leave it empty.';

/** What the server would refuse, by field. Empty when the form can be sent. */
export function queueTreeFormErrors(f: QueueTreeForm, ctx: QueueTreeFormContext): Partial<Record<keyof QueueTreeForm, string>> {
  const e: Partial<Record<keyof QueueTreeForm, string>> = {};
  const others = ctx.entries.filter((x) => x.id !== ctx.editing?.id);

  const name = f.name.trim();
  if (!name) e.name = 'Give the queue a name.';
  else if (name.length > 100) e.name = 'Keep the name to 100 characters.';
  else if ([...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) e.name = 'The name can\'t contain control characters.';
  else if (name !== ctx.editing?.name && (name === 'global' || ctx.interfaces.includes(name))) e.name = `"${name}" is ${name === 'global' ? 'the global parent' : 'an interface'}; pick another name so parents stay unambiguous.`;
  else if (others.some((x) => x.name === name)) e.name = `Another queue is already called "${name}".`;

  const parent = f.parent;
  if (!parent) e.parent = 'Choose a parent.';
  else if (parent !== 'global' && (parent === name || (ctx.editing && parent === ctx.editing.name))) e.parent = 'A queue can\'t be its own parent.';
  else if (ctx.editing && descendantsOf(ctx.entries, ctx.editing.name).includes(parent)) e.parent = `${parent} is below this queue; a queue can't hang under its own child.`;

  const badMark = f.packetMarks.map(packetMarkError).find(Boolean);
  if (badMark) e.packetMarks = badMark;
  else if (f.packetMarks.length > 1 && ctx.rosMajor < 7) e.packetMarks = 'RouterOS 6 takes one packet mark per queue.';

  const limitAt = parseRate(f.limitAt);
  const maxLimit = parseRate(f.maxLimit);
  const burstLimit = parseRate(f.burstLimit);
  const burstThreshold = parseRate(f.burstThreshold);
  const burstTime = parseDuration(f.burstTime);
  if (limitAt === null) e.limitAt = RATE_HINT;
  if (maxLimit === null) e.maxLimit = RATE_HINT;
  if (burstLimit === null) e.burstLimit = RATE_HINT;
  if (burstThreshold === null) e.burstThreshold = RATE_HINT;
  if (burstTime === null) e.burstTime = 'Enter seconds, like 10s or 1m30s.';

  if (limitAt !== null && maxLimit !== null && limitAt > 0 && maxLimit < limitAt) {
    e.maxLimit = maxLimit === 0 ? 'Set a max limit at least as high as the limit at.' : 'The max limit can\'t be below the limit at.';
  }
  if (burstLimit !== null && burstLimit > 0) {
    if (maxLimit !== null && !e.maxLimit && maxLimit > 0 && burstLimit < maxLimit) e.burstLimit = 'The burst limit can\'t be below the max limit.';
    if (burstTime === 0) e.burstTime = 'A burst limit needs a burst time.';
    if (burstThreshold !== null && burstThreshold > burstLimit) e.burstThreshold = 'The burst threshold can\'t be above the burst limit.';
  }

  const p = Number(f.priority);
  if (!/^\d+$/.test(f.priority) || p < 1 || p > 8) e.priority = 'Priority is 1 (first) to 8 (last).';
  if (f.queue && ctx.queueTypes && !ctx.queueTypes.includes(f.queue)) e.queue = `${f.queue} isn't a queue type on this device.`;
  if (f.comment.length > 255) e.comment = 'Keep the comment to 255 characters.';
  else if (/[\r\n]/.test(f.comment)) e.comment = 'The comment has to be one line.';
  return e;
}
