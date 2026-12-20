import {
  parseRate, formatRate, parseDuration, splitMarks, readQueueTree, descendantsOf, attachmentOf,
  buildQueueTree, flattenTree, planQueueTreeEntry, entryAsInput, type QueueTreeContext,
} from '../queueTree';
import { isPreviewableRoute } from '../changePreview';

// Rows shaped like RouterOS 7.25's /queue/tree/print on a lab CHR.
const rows: Record<string, string>[] = [
  { '.id': '*1000000', name: 'wan-down', parent: 'global', 'packet-mark': '', 'limit-at': '0', 'max-limit': '100000000', priority: '8', queue: 'default-small', 'burst-limit': '0', 'burst-threshold': '0', 'burst-time': '0s', rate: '1200', bytes: '5000', packets: '9', dropped: '0', invalid: 'false', disabled: 'false', comment: 'lab' },
  { '.id': '*1000001', name: 'guests', parent: 'wan-down', 'packet-mark': 'mark-a,mark-b', 'limit-at': '10000000', 'max-limit': '50000000', priority: '3', queue: 'pcq-download-default', 'burst-limit': '60000000', 'burst-threshold': '40000000', 'burst-time': '10s', invalid: 'false', disabled: 'false' },
  { '.id': '*1000002', name: 'guests-voip', parent: 'guests', 'packet-mark': 'voip', 'max-limit': '1000000', priority: '1', queue: 'default', invalid: 'false', disabled: 'false' },
  { '.id': '*1000003', name: 'lan-up', parent: 'ether2', 'packet-mark': 'no-mark', 'max-limit': '1000000000', disabled: 'true', invalid: 'true' },
  { '.id': '*1000004', name: 'orphan', parent: '*1000099', invalid: 'true', disabled: 'false' },
];
const entries = readQueueTree(rows);
const ctx = (over: Partial<QueueTreeContext> = {}): QueueTreeContext => ({
  entries, interfaces: ['ether1', 'ether2', 'bridge1'], queueTypes: ['default', 'default-small', 'pcq-download-default'], rosMajor: 7, ...over,
});
const base = { name: 'new-q', parent: 'global', packet_marks: ['mark-a'], max_limit: '10M', priority: '8' };

describe('rates and times (#675)', () => {
  it('reads rates the way RouterOS takes them', () => {
    expect(parseRate('10M')).toBe(10_000_000);
    expect(parseRate('1.5M')).toBe(1_500_000);
    expect(parseRate('512k')).toBe(512_000);
    expect(parseRate('10K')).toBe(10_000);
    expect(parseRate('1.25G')).toBe(1_250_000_000);
    expect(parseRate('2T')).toBe(2e12);
    expect(parseRate('2500000')).toBe(2_500_000);
    expect(parseRate(' ')).toBe(0);
  });

  it('refuses what RouterOS refuses', () => {
    for (const bad of ['10m', '10X', '10 M', '-1M', '1.0005k', 'M', '1,5M']) expect(parseRate(bad)).toBeNull();
  });

  it('formats a rate in its shortest exact form', () => {
    expect(formatRate(100_000_000)).toBe('100M');
    expect(formatRate(1_500_000)).toBe('1.5M');
    expect(formatRate(512_000)).toBe('512k');
    expect(formatRate(1_000_000_000)).toBe('1G');
    expect(formatRate(999)).toBe('999');
    expect(formatRate(1_234_567)).toBe('1234.567k');
    expect(formatRate(0)).toBe('0');
    for (const n of [1, 1000, 1_500_000, 12_345_678, 7e12]) expect(parseRate(formatRate(n))).toBe(n);
  });

  it('reads burst times', () => {
    expect(parseDuration('10s')).toBe(10);
    expect(parseDuration('5')).toBe(5);
    expect(parseDuration('1m30s')).toBe(90);
    expect(parseDuration('1h')).toBe(3600);
    expect(parseDuration('')).toBe(0);
    expect(parseDuration('10x')).toBeNull();
    expect(parseDuration('s')).toBeNull();
  });

  it('splits packet marks', () => {
    expect(splitMarks('a,b, c')).toEqual(['a', 'b', 'c']);
    expect(splitMarks('')).toEqual([]);
    expect(splitMarks(undefined)).toEqual([]);
  });
});

describe('reading the tree (#675)', () => {
  it('reads every field, with live counters where printed', () => {
    const [root, child] = entries;
    expect(root).toMatchObject({ id: '*1000000', name: 'wan-down', parent: 'global', packetMarks: [], maxLimit: 100_000_000, priority: 8, rate: 1200, bytes: 5000, comment: 'lab' });
    expect(child).toMatchObject({ packetMarks: ['mark-a', 'mark-b'], limitAt: 10_000_000, burstLimit: 60_000_000, burstTime: 10, priority: 3, rate: null, comment: null });
    expect(entries[3]).toMatchObject({ disabled: true, invalid: true });
  });

  it('builds parents and children, keeping device order', () => {
    const flat = flattenTree(buildQueueTree(entries)).map((n) => `${'-'.repeat(n.depth)}${n.entry.name}`);
    expect(flat).toEqual(['wan-down', '-guests', '--guests-voip', 'lan-up', 'orphan']);
  });

  it('shows entries caught in a loop instead of losing them', () => {
    const loop = [{ name: 'a', parent: 'b' }, { name: 'b', parent: 'a' }, { name: 'c', parent: 'c' }];
    const flat = flattenTree(buildQueueTree(loop)).map((n) => n.entry.name);
    expect(flat.sort()).toEqual(['a', 'b', 'c']);
  });

  it('reads parent=global as the global parent even beside an entry called global', () => {
    // RouterOS 7.25 accepts an entry named global; parent=global still means global.
    const odd = readQueueTree([{ '.id': '*8', name: 'global', parent: 'global' }, { '.id': '*9', name: 'x', parent: 'global' }]);
    expect(flattenTree(buildQueueTree(odd)).map((n) => n.depth)).toEqual([0, 0]);
    expect(descendantsOf(odd, 'global')).toEqual([]);
    expect(attachmentOf(odd, 'x')).toBe('global');
    expect(planQueueTreeEntry(entryAsInput(odd[0]), ctx({ entries: odd, editing: odd[0] })).errors).toBeUndefined();
  });

  it('finds descendants and where an entry is attached', () => {
    expect(descendantsOf(entries, 'wan-down')).toEqual(['guests', 'guests-voip']);
    expect(descendantsOf(entries, 'guests-voip')).toEqual([]);
    expect(attachmentOf(entries, 'guests-voip')).toBe('global');
    expect(attachmentOf(entries, 'lan-up')).toBe('ether2');
    expect(attachmentOf(entries, 'new', 'guests')).toBe('global');
    expect(attachmentOf([{ name: 'a', parent: 'b' }, { name: 'b', parent: 'a' }], 'a')).toBeNull();
  });
});

describe('planning a write (#675)', () => {
  it('turns a good entry into RouterOS parameters', () => {
    const r = planQueueTreeEntry({ ...base, packet_marks: ['mark-a', 'mark-b', 'mark-a'], limit_at: '512k', burst_limit: '20M', burst_threshold: '8M', burst_time: '8', queue: 'default', comment: 'note', disabled: false }, ctx());
    expect(r.errors).toBeUndefined();
    expect(r.params).toEqual({
      name: 'new-q', parent: 'global', 'packet-mark': 'mark-a,mark-b', 'limit-at': '512000', 'max-limit': '10000000',
      'burst-limit': '20000000', 'burst-threshold': '8000000', 'burst-time': '8s', priority: '8', comment: 'note', queue: 'default', disabled: 'no',
    });
  });

  it('accepts packet marks as a comma list too, and an interface or entry as parent', () => {
    expect(planQueueTreeEntry({ ...base, packet_marks: 'a, b', parent: 'ether1' }, ctx()).params?.['packet-mark']).toBe('a,b');
    expect(planQueueTreeEntry({ ...base, parent: 'guests' }, ctx()).errors).toBeUndefined();
  });

  const err = (input: Record<string, unknown>, c = ctx()) => planQueueTreeEntry({ ...base, ...input }, c).errors ?? {};

  it('refuses bad rates and times', () => {
    expect(err({ max_limit: '10m' }).max_limit).toMatch(/rate like/);
    expect(err({ limit_at: 'fast' }).limit_at).toMatch(/rate like/);
    expect(err({ burst_time: '10x' }).burst_time).toMatch(/seconds/);
  });

  it('refuses what RouterOS refuses between the limits', () => {
    expect(err({ limit_at: '20M', max_limit: '10M' }).max_limit).toMatch(/can't be below/);
    expect(err({ limit_at: '10M', max_limit: '' }).max_limit).toMatch(/Set a max limit/);
    expect(err({ max_limit: '10M', burst_limit: '5M', burst_time: '8s' }).burst_limit).toMatch(/below the max limit/);
    expect(err({ max_limit: '10M', burst_limit: '20M' }).burst_time).toMatch(/needs a burst time/);
    expect(err({ max_limit: '10M', burst_limit: '20M', burst_time: '8s', burst_threshold: '30M' }).burst_threshold).toMatch(/above the burst limit/);
    // Accepted by RouterOS: a burst over no max limit, a threshold with no burst limit.
    expect(err({ max_limit: '', burst_limit: '20M', burst_time: '8s' })).toEqual({});
    expect(err({ burst_threshold: '5M' })).toEqual({});
  });

  it('refuses a priority outside 1 to 8 and an unknown queue type', () => {
    expect(err({ priority: '9' }).priority).toMatch(/1 \(first\) to 8/);
    expect(err({ priority: '0' }).priority).toBeDefined();
    expect(err({ priority: '2.5' }).priority).toBeDefined();
    expect(err({ queue: 'nosuch' }).queue).toMatch(/isn't a queue type/);
    expect(err({ queue: 'nosuch' }, ctx({ queueTypes: null })).queue).toBeUndefined();
  });

  it('refuses duplicate, empty and ambiguous names', () => {
    expect(err({ name: 'guests' }).name).toMatch(/already called/);
    expect(err({ name: ' ' }).name).toMatch(/Give the queue a name/);
    expect(err({ name: 'ether1' }).name).toMatch(/an interface/);
    expect(err({ name: 'global' }).name).toMatch(/global parent/);
  });

  it('refuses a parent that is the entry itself, one of its children, or unknown', () => {
    const editing = entries[0];
    const edit = (parent: string) => planQueueTreeEntry({ ...entryAsInput(editing), parent }, ctx({ editing })).errors?.parent;
    expect(edit('wan-down')).toMatch(/own parent/);
    expect(edit('guests')).toMatch(/below this queue/);
    expect(edit('guests-voip')).toMatch(/below this queue/);
    expect(edit('ether1')).toBeUndefined();
    expect(err({ parent: 'nosuch' }).parent).toMatch(/isn't global, an interface or another queue/);
    expect(err({ parent: '' }).parent).toMatch(/Choose a parent/);
  });

  it('lets an entry keep a name or parent the form couldn\'t offer', () => {
    const orphan = entries[4];
    expect(planQueueTreeEntry({ ...entryAsInput(orphan), disabled: true }, ctx({ editing: orphan })).errors).toBeUndefined();
    const named = { id: '*9', name: 'ether1', parent: 'global' };
    expect(planQueueTreeEntry({ name: 'ether1', parent: 'global' }, ctx({ entries: [...entries, named], editing: named })).errors).toBeUndefined();
  });

  it('round-trips an entry as it is', () => {
    for (const e of entries.slice(0, 4)) {
      const r = planQueueTreeEntry(entryAsInput(e), ctx({ editing: e }));
      expect(r.errors).toBeUndefined();
      expect(r.params?.['max-limit']).toBe(String(e.maxLimit));
    }
  });

  it('allows one packet mark on RouterOS 6', () => {
    expect(err({ packet_marks: ['a', 'b'] }, ctx({ rosMajor: 6 })).packet_marks).toMatch(/RouterOS 6/);
    expect(err({ packet_marks: ['a'] }, ctx({ rosMajor: 6 }))).toEqual({});
    expect(err({ packet_marks: ['has space'] }).packet_marks).toMatch(/isn't a packet mark/);
  });

  it('refuses a comment on several lines', () => {
    expect(err({ comment: 'a\nb' }).comment).toMatch(/one line/);
  });

  it('can be previewed with Review changes', () => {
    expect(isPreviewableRoute('POST', '/api/devices/46/queue-tree')).toBe(true);
    expect(isPreviewableRoute('PUT', '/api/devices/46/queue-tree/*1000000')).toBe(true);
    expect(isPreviewableRoute('DELETE', '/api/devices/46/queue-tree/*1000000')).toBe(true);
  });
});
