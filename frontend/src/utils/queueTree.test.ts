import { describe, it, expect } from 'vitest';
import {
  parseRate, formatRate, formatBps, parseDuration, descendantsOf, attachmentOf, treeRows, parentChoices, formFromEntry,
  queueTreePayload, queueTreeFormErrors, EMPTY_QUEUE_TREE_FORM, type QueueTreeForm, type QueueTreeFormContext,
} from './queueTree';
import type { QueueTreeEntry } from '../services/api';

const entry = (over: Partial<QueueTreeEntry>): QueueTreeEntry => ({
  id: '*1', name: 'q', parent: 'global', packetMarks: [], limitAt: 0, maxLimit: 0, burstLimit: 0, burstThreshold: 0, burstTime: 0,
  priority: 8, queue: 'default-small', disabled: false, invalid: false, dynamic: false, comment: null,
  rate: null, packetRate: null, bytes: null, packets: null, dropped: null, queuedBytes: null, ...over,
});
const entries = [
  entry({ id: '*1', name: 'wan-down', maxLimit: 100_000_000 }),
  entry({ id: '*2', name: 'guests', parent: 'wan-down', packetMarks: ['mark-a', 'mark-b'], limitAt: 10_000_000, maxLimit: 50_000_000, burstLimit: 60_000_000, burstThreshold: 40_000_000, burstTime: 10, priority: 3 }),
  entry({ id: '*3', name: 'guests-voip', parent: 'guests', packetMarks: ['voip'] }),
  entry({ id: '*4', name: 'lan-up', parent: 'ether2' }),
  entry({ id: '*5', name: 'orphan', parent: '*99', invalid: true }),
];
const ctx = (over: Partial<QueueTreeFormContext> = {}): QueueTreeFormContext => ({
  entries, interfaces: ['ether1', 'ether2'], queueTypes: ['default', 'default-small'], rosMajor: 7, ...over,
});
const form = (over: Partial<QueueTreeForm>): QueueTreeForm => ({ ...EMPTY_QUEUE_TREE_FORM, name: 'new-q', ...over });

describe('Queue Tree rates (#675)', () => {
  it('reads and writes rates as RouterOS does', () => {
    expect(parseRate('10M')).toBe(10_000_000);
    expect(parseRate('1.5M')).toBe(1_500_000);
    expect(parseRate('512k')).toBe(512_000);
    expect(parseRate('')).toBe(0);
    expect(parseRate('10m')).toBeNull();
    expect(parseRate('10 M')).toBeNull();
    expect(formatRate(1_500_000)).toBe('1.5M');
    expect(formatRate(1_000_000_000)).toBe('1G');
    expect(formatBps(1_234_567)).toBe('1.23 Mbps');
    expect(formatBps(0)).toBe('0 bps');
    expect(formatBps(null)).toBe('—');
    expect(parseDuration('1m30s')).toBe(90);
    expect(parseDuration('abc')).toBeNull();
  });
});

describe('Queue Tree layout (#675)', () => {
  it('lists children under their parents', () => {
    expect(treeRows(entries).map((r) => `${r.depth}:${r.entry.name}:${r.childCount}`))
      .toEqual(['0:wan-down:1', '1:guests:1', '2:guests-voip:0', '0:lan-up:0', '0:orphan:0']);
  });

  it('keeps entries caught in a loop', () => {
    const rows = treeRows([{ name: 'a', parent: 'b' }, { name: 'b', parent: 'a' }]);
    expect(rows.map((r) => r.entry.name).sort()).toEqual(['a', 'b']);
  });

  it('reads parent=global as the global parent even beside an entry called global', () => {
    const odd = [entry({ id: '*8', name: 'global' }), entry({ id: '*9', name: 'x' })];
    expect(treeRows(odd).map((r) => r.depth)).toEqual([0, 0]);
    expect(descendantsOf(odd, 'global')).toEqual([]);
    expect(parentChoices(odd, []).queues).toEqual(['x']);
    expect(queueTreeFormErrors(formFromEntry(odd[0]), ctx({ entries: odd, editing: odd[0] }))).toEqual({});
  });

  it('follows parents up to global or an interface', () => {
    expect(attachmentOf(entries, 'guests')).toBe('global');
    expect(attachmentOf(entries, 'lan-up')).toBe('ether2');
    expect(attachmentOf(entries, 'ether1')).toBe('ether1');
    expect(attachmentOf([{ name: 'a', parent: 'b' }, { name: 'b', parent: 'a' }], 'a')).toBeNull();
  });

  it('never offers an entry, or one below it, as its own parent', () => {
    expect(descendantsOf(entries, 'wan-down')).toEqual(['guests', 'guests-voip']);
    expect(parentChoices(entries, ['ether1'], 'guests').queues).toEqual(['wan-down', 'lan-up', 'orphan']);
    expect(parentChoices(entries, ['ether1']).queues).toHaveLength(5);
  });
});

describe('Queue Tree form (#675)', () => {
  it('round-trips an entry through the form', () => {
    const f = formFromEntry(entries[1]);
    expect(f).toMatchObject({ limitAt: '10M', maxLimit: '50M', burstLimit: '60M', burstThreshold: '40M', burstTime: '10s', priority: '3', packetMarks: ['mark-a', 'mark-b'] });
    expect(queueTreeFormErrors(f, ctx({ editing: entries[1] }))).toEqual({});
    expect(queueTreePayload(f)).toMatchObject({ name: 'guests', parent: 'wan-down', packet_marks: ['mark-a', 'mark-b'], max_limit: '50M' });
  });

  it('says what the server would refuse', () => {
    expect(queueTreeFormErrors(form({ maxLimit: '10m' }), ctx()).maxLimit).toMatch(/rate like/);
    expect(queueTreeFormErrors(form({ limitAt: '20M', maxLimit: '10M' }), ctx()).maxLimit).toMatch(/can't be below/);
    expect(queueTreeFormErrors(form({ limitAt: '20M' }), ctx()).maxLimit).toMatch(/Set a max limit/);
    expect(queueTreeFormErrors(form({ maxLimit: '10M', burstLimit: '5M', burstTime: '5s' }), ctx()).burstLimit).toMatch(/below the max limit/);
    expect(queueTreeFormErrors(form({ burstLimit: '20M' }), ctx()).burstTime).toMatch(/needs a burst time/);
    expect(queueTreeFormErrors(form({ burstLimit: '20M', burstTime: '5s', burstThreshold: '30M' }), ctx()).burstThreshold).toMatch(/above/);
    expect(queueTreeFormErrors(form({ priority: '9' }), ctx()).priority).toMatch(/1 \(first\) to 8/);
    expect(queueTreeFormErrors(form({ name: 'guests' }), ctx()).name).toMatch(/already called/);
    expect(queueTreeFormErrors(form({ name: 'ether1' }), ctx()).name).toMatch(/an interface/);
    expect(queueTreeFormErrors(form({ packetMarks: ['a', 'b'] }), ctx({ rosMajor: 6 })).packetMarks).toMatch(/RouterOS 6/);
    expect(queueTreeFormErrors(form({ queue: 'nosuch' }), ctx()).queue).toMatch(/isn't a queue type/);
    expect(queueTreeFormErrors(form({ comment: 'a\nb' }), ctx()).comment).toMatch(/one line/);
  });

  it('refuses a parent loop', () => {
    const editing = entries[0];
    expect(queueTreeFormErrors({ ...formFromEntry(editing), parent: 'guests-voip' }, ctx({ editing })).parent).toMatch(/below this queue/);
    expect(queueTreeFormErrors({ ...formFromEntry(editing), parent: 'wan-down' }, ctx({ editing })).parent).toMatch(/own parent/);
  });

  it('accepts a plain new entry', () => {
    expect(queueTreeFormErrors(form({ maxLimit: '10M', packetMarks: ['mark-a'] }), ctx())).toEqual({});
  });
});
