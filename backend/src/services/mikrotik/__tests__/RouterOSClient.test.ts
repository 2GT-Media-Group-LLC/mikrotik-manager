import * as net from 'net';
import { RouterOSClient, RouterOSSentence, REPEATED_ATTRIBUTES_KEY } from '../RouterOSClient';
import { REPEATED_KEY, parseBandSpecs } from '../../../utils/lte';

/** Encode one word using RouterOS's variable-length prefix (short form only). */
const word = (s: string): Buffer => {
  const body = Buffer.from(s, 'utf8');
  if (body.length >= 0x80) throw new Error('test helper handles short words only');
  return Buffer.concat([Buffer.from([body.length]), body]);
};

/** Build a complete `!re` sentence from raw `key=value` words. */
const sentence = (...kv: string[]): Buffer =>
  Buffer.concat([word('!re'), ...kv.map(p => word('=' + p)), Buffer.from([0x00])]);

/** Build a complete sentence of any type (`!trap`, `!done`, ...) from raw `key=value` words. */
const rawSentence = (type: string, ...kv: string[]): Buffer =>
  Buffer.concat([word(type), ...kv.map(p => word('=' + p)), Buffer.from([0x00])]);
const trap = (message: string): Buffer => rawSentence('!trap', `message=${message}`);
const done = (): Buffer => rawSentence('!done');

/** Feed bytes straight to the parser, bypassing the socket. */
function parse(bytes: Buffer): RouterOSSentence | null {
  const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
  const internals = client as unknown as {
    buffer: Buffer;
    tryParseSentence(): RouterOSSentence | null;
  };
  internals.buffer = bytes;
  return internals.tryParseSentence();
}

describe('sentence parsing', () => {
  it('reads ordinary attributes into a flat object', () => {
    const s = parse(sentence('name=lte1', 'status=running'))!;
    expect(s.type).toBe('!re');
    expect(s.words).toEqual({ name: 'lte1', status: 'running' });
  });

  it('adds no repeat side-channel when nothing repeats', () => {
    // Every existing caller sees byte-for-byte what it saw before.
    const s = parse(sentence('name=lte1'))!;
    expect(Object.keys(s.words)).toEqual(['name']);
  });

  it('preserves every value when an attribute repeats', () => {
    // A Cat-18 modem reports one `ca-band` per aggregated carrier. A flat object
    // keeps only the last, which under-reports aggregation exactly when the link
    // is performing best.
    const s = parse(sentence(
      'primary-band=B1@20Mhz earfcn: 500',
      'ca-band=B3@20Mhz earfcn: 1800',
      'ca-band=B7@20Mhz earfcn: 3350',
      'ca-band=B20@10Mhz earfcn: 6300',
    ))!;

    expect(s.words['ca-band']).toBe('B20@10Mhz earfcn: 6300');   // unchanged
    expect(JSON.parse(s.words[REPEATED_ATTRIBUTES_KEY])).toEqual({
      'ca-band': [
        'B3@20Mhz earfcn: 1800',
        'B7@20Mhz earfcn: 3350',
        'B20@10Mhz earfcn: 6300',
      ],
    });
  });

  it('hands the LTE parser all three carriers', () => {
    const s = parse(sentence(
      'ca-band=B3@20Mhz earfcn: 1800',
      'ca-band=B7@20Mhz earfcn: 3350',
      'ca-band=B20@10Mhz earfcn: 6300',
    ))!;
    expect(parseBandSpecs(s.words, 'ca-band').map(b => b.band)).toEqual([3, 7, 20]);
  });

  it('tracks repeats of several different attributes independently', () => {
    const s = parse(sentence('a=1', 'b=x', 'a=2', 'b=y', 'c=only'))!;
    expect(JSON.parse(s.words[REPEATED_ATTRIBUTES_KEY])).toEqual({ a: ['1', '2'], b: ['x', 'y'] });
    expect(s.words.c).toBe('only');
  });

  it('agrees with the key the LTE parser reads', () => {
    // These constants live apart to keep the pure parser free of socket code.
    expect(REPEATED_KEY).toBe(REPEATED_ATTRIBUTES_KEY);
  });
});

/**
 * Read-timeout handling (#136).
 *
 * A timed-out read leaves a reply in flight. The connection used to stay open,
 * so when that reply eventually arrived it was queued and handed to the *next*
 * command as its own answer — every subsequent call on that connection returned
 * the previous one's data.
 *
 * That is what turned a slow `/system/package/update/download` into "did not
 * finish downloading within 10 minutes": the status polls afterwards were
 * reading shifted replies and could never see "Downloaded". The same
 * desynchronisation could make any unrelated command appear to succeed, so
 * these tests matter well beyond firmware.
 */
describe('read timeout', () => {
  type Internals = {
    buffer: Buffer;
    connected: boolean;
    socket: unknown;
    sentenceQueue: RouterOSSentence[];
    pendingRead: unknown;
    readNextSentence(timeoutMs?: number): Promise<RouterOSSentence>;
    processBuffer(): void;
  };

  const makeClient = () => {
    const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const internals = client as unknown as Internals;
    internals.connected = true;
    internals.socket = { destroy() {} };
    return { client, internals };
  };

  // The regression these were written without: the discard guard first tested
  // `connected`, which is only set *after* login succeeds. Every login reply was
  // therefore thrown away and every connection timed out — the whole fleet went
  // offline. The tests above all pre-set connected = true, so none of them saw
  // it. "Not yet connected" and "abandoned" are different states.
  it('delivers replies that arrive before login has completed', () => {
    const { internals } = makeClient();
    internals.connected = false;          // mid-login, as connect() leaves it
    internals.buffer = sentence('ret=abc123');
    internals.processBuffer();
    expect(internals.sentenceQueue).toHaveLength(1);
  });

  it('rejects when no reply arrives in time', async () => {
    const { internals } = makeClient();
    await expect(internals.readNextSentence(20)).rejects.toThrow(/Read timeout/);
  });

  it('does not hand a late reply to the next command', async () => {
    const { internals } = makeClient();

    await expect(internals.readNextSentence(20)).rejects.toThrow(/Read timeout/);

    // The reply the timed-out command was waiting for now turns up.
    internals.buffer = sentence('status=Downloaded, please reboot');
    internals.processBuffer();

    // It must not be sitting in the queue waiting to be mistaken for the next
    // command's answer.
    expect(internals.sentenceQueue).toHaveLength(0);
  });

  it('marks the connection unusable so it cannot be reused blind', async () => {
    const { client, internals } = makeClient();
    await expect(internals.readNextSentence(20)).rejects.toThrow(/Read timeout/);

    expect(internals.connected).toBe(false);
    // A caller that carries on regardless gets a clean error rather than
    // another command's data.
    await expect(client.execute('/system/resource/print')).rejects.toThrow(/Not connected/);
  });

  // The guard above must not break ordinary pipelining: a healthy connection
  // legitimately queues replies that arrive faster than they are read.
  it('still serves queued replies while the connection is healthy', async () => {
    const { internals } = makeClient();
    internals.buffer = sentence('status=ok');
    internals.processBuffer();
    expect(internals.sentenceQueue).toHaveLength(1);
    await expect(internals.readNextSentence(20)).resolves.toMatchObject({
      words: { status: 'ok' },
    });
  });
});

/**
 * Double-!trap desync — reproduced live against an x86/CHR device (no
 * routerboard submenu): /system/routerboard/print replies with *two* !trap
 * sentences ("no such command or directory (routerboard)", then "no such
 * command prefix") before the trailing !done, not the single !trap the old
 * drain-one-sentence code assumed.
 *
 * Draining exactly one sentence after the first !trap consumed the second
 * !trap instead of !done, leaving that !done in the queue for the very next
 * command. That command's first read then saw type '!done' immediately and
 * returned an empty result before its real reply ever arrived — in practice,
 * /system/identity/print silently returning [] right after that failed
 * routerboard probe, which is how a typed "+ Add Device" name kept getting
 * treated as un-lockable: the identity read to compare it against came back
 * empty every time on this class of hardware.
 */
describe('!trap draining', () => {
  type Internals = {
    buffer: Buffer;
    connected: boolean;
    socket: unknown;
    sentenceQueue: RouterOSSentence[];
    processBuffer(): void;
    drainUntilDone(timeoutMs?: number): Promise<void>;
  };

  const makeExecClient = () => {
    const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const internals = client as unknown as Internals;
    internals.connected = true;
    internals.socket = { write: (_d: Buffer, cb: () => void) => cb(), destroy() {} };
    return { client, internals };
  };

  it('hands each row to onRow as it arrives, and still returns them all (#503)', async () => {
    const { client, internals } = makeExecClient();
    internals.buffer = Buffer.concat([
      sentence('status=Downloaded 12% (1.6MiB)'),
      sentence('status=Downloaded 86% (11.6MiB)'),
      sentence('status=Downloaded, please reboot router to upgrade it'),
      done(),
    ]);
    internals.processBuffer();
    const seen: string[] = [];
    const rows = await client.execute('/system/package/update/download', {}, [], {
      onRow: (r) => { seen.push(r.status); if (seen.length === 2) throw new Error('a broken hook'); },
    });
    expect(seen).toEqual(['Downloaded 12% (1.6MiB)', 'Downloaded 86% (11.6MiB)', 'Downloaded, please reboot router to upgrade it']);
    expect(rows).toHaveLength(3);
  });

  it('rejects with the first trap\'s message on a single !trap', async () => {
    const { client, internals } = makeExecClient();
    internals.buffer = Buffer.concat([trap('no such command'), done()]);
    internals.processBuffer();

    await expect(client.execute('/nonexistent/print')).rejects.toThrow('no such command');
  });

  it('does not let a double !trap steal the next command\'s reply', async () => {
    const { client, internals } = makeExecClient();

    internals.buffer = Buffer.concat([
      trap('no such command or directory (routerboard)'),
      trap('no such command prefix'),
      done(),
    ]);
    internals.processBuffer();

    await expect(client.execute('/system/routerboard/print'))
      .rejects.toThrow('no such command or directory (routerboard)');

    // The next command's real reply must not have been eaten by the drain.
    internals.buffer = Buffer.concat([sentence('name=MikroTik'), done()]);
    internals.processBuffer();
    await expect(client.execute('/system/identity/print'))
      .resolves.toEqual([{ name: 'MikroTik' }]);
  });

  // Never observed in practice — RouterOS has only ever sent at most two
  // !trap sentences for one failed command — but the cap must still hold if
  // it somehow did, rather than reading forever until the per-read timeout.
  it('gives up after a bounded number of sentences if !done never arrives', async () => {
    const { internals } = makeExecClient();
    internals.buffer = Buffer.concat(Array.from({ length: 20 }, () => trap('spam')));
    internals.processBuffer();
    expect(internals.sentenceQueue).toHaveLength(20);

    await internals.drainUntilDone(50);

    // Drained exactly the cap (16) and stopped, leaving the rest queued
    // rather than consuming everything while waiting for a !done that never
    // comes.
    expect(internals.sentenceQueue).toHaveLength(4);
  });
});

// ── Hostile replies ──────────────────────────────────────────────────────────
//
// A device controls its own replies. None of these may hang or crash the
// manager; the worst allowed outcome is losing that one connection.

describe('hostile replies', () => {
  it('decodes a 5-byte length as unsigned', () => {
    // 0xF0 then 0x80 00 00 05: 2,147,483,653 bytes. Signed shifts made this
    // negative, it passed the "enough bytes?" check and the parser span.
    const bytes = Buffer.from([0xf0, 0x80, 0x00, 0x00, 0x05, 0x41, 0x42]);
    expect(() => parse(bytes)).toThrow(/exceeds/);
  });

  it('rejects the reserved control bytes', () => {
    expect(() => parse(Buffer.from([0xf8, 0x00]))).toThrow(/reserved control byte/);
    expect(() => parse(Buffer.from([0xff]))).toThrow(/reserved control byte/);
  });

  it('stores attributes named after Object.prototype members as data', () => {
    const s = parse(sentence('constructor=a', 'constructor=b', '__proto__=c', 'toString=d'))!;
    expect(s.words['constructor']).toBe('b');
    expect(s.words['__proto__']).toBe('c');
    expect(s.words['toString']).toBe('d');
    expect(JSON.parse(s.words[REPEATED_ATTRIBUTES_KEY])).toEqual({ constructor: ['a', 'b'] });
  });

  it('drops the connection, not the process, on a malicious reply', async () => {
    // A fake "router" that answers the login with the negative-length header.
    const server = net.createServer((sock) => {
      sock.on('data', () => sock.write(Buffer.from([0xf0, 0x80, 0x00, 0x00, 0x05, 0x00])));
      sock.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;
    const client = new RouterOSClient('127.0.0.1', port, 'admin', 'pw', 3_000, 3_000);
    try {
      await expect(client.connect()).rejects.toThrow(/Protocol error from device/);
    } finally {
      client.disconnect();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

// ── Streaming cancel (outside review P2-4) ───────────────────────────────────

describe('streaming cancel', () => {
  const tagged = (type: string, tag: string, ...kv: string[]): Buffer =>
    Buffer.concat([word(type), ...kv.map(p => word('=' + p)), word(`.tag=${tag}`), Buffer.from([0x00])]);

  type Internals = {
    buffer: Buffer; connected: boolean; poisoned: boolean; socket: unknown; processBuffer(): void;
  };

  /** A client whose fake socket answers /cancel with `onCancel(cmdTag, cancelTag)`. */
  function streamingClient(onCancel: (cmdTag: string, cancelTag: string) => Buffer) {
    const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const internals = client as unknown as Internals;
    internals.connected = true;
    internals.socket = {
      destroy() {},
      write: (data: Buffer, cb: () => void) => {
        cb();
        const text = data.toString('latin1');
        if (text.includes('/cancel')) {
          const cmdTag = /=tag=(\d+)/.exec(text)![1];
          const cancelTag = /\.tag=(\d+)/.exec(text)![1];
          setImmediate(() => { internals.buffer = Buffer.concat([internals.buffer, onCancel(cmdTag, cancelTag)]); internals.processBuffer(); });
        }
      },
    };
    return { client, internals };
  }

  it("leaves nothing of the cancelled command for the next one's reply", async () => {
    const { client, internals } = streamingClient((cmd, cancel) => Buffer.concat([
      tagged('!re', cmd, 'mac-address=AA:BB:CC:00:00:02'), // a late row
      tagged('!trap', cmd, 'category=2', 'message=interrupted'),
      tagged('!done', cmd),
      tagged('!done', cancel),
    ]));
    const rows = await client.executeStreaming('/tool/mac-scan', { interface: 'ether1' }, 20);
    expect(rows).toEqual([]);
    expect(internals.poisoned).toBe(false);

    // The old drain stopped after two sentences, so this read the leftover
    // !done and returned [] before the real reply.
    internals.buffer = Buffer.concat([sentence('name=MikroTik'), done()]);
    internals.processBuffer();
    await expect(client.execute('/system/identity/print')).resolves.toEqual([{ name: 'MikroTik' }]);
  });

  it('drops the connection if the cancel never completes', async () => {
    const { client, internals } = streamingClient((cmd) => tagged('!trap', cmd, 'message=interrupted'));
    await client.executeStreaming('/tool/mac-scan', {}, 20);
    // Waits out the drain window rather than trusting the stream.
    expect(internals.poisoned).toBe(true);
  }, 10_000);
});

// ── Reads sent together (#301) ───────────────────────────────────────────────

describe('executeMany and prefetch', () => {
  const tagged = (type: string, tag: string, ...kv: string[]): Buffer =>
    Buffer.concat([word(type), ...kv.map(p => word('=' + p)), word(`.tag=${tag}`), Buffer.from([0x00])]);
  type Internals = { buffer: Buffer; connected: boolean; poisoned: boolean; socket: unknown; processBuffer(): void };

  /** A client whose fake device answers each sentence written with `reply(command, tag)`. */
  function batchClient(reply: (command: string, tag: string | undefined) => Buffer | null, opts: { hold?: boolean } = {}) {
    const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const internals = client as unknown as Internals;
    const written: string[] = [];
    const held: Buffer[] = [];
    internals.connected = true;
    internals.socket = {
      destroy() {},
      write: (data: Buffer, cb: () => void) => {
        cb();
        const text = data.toString('latin1');
        const command = /\/[\w/-]+/.exec(text)![0];
        const tag = /\.tag=(\d+)/.exec(text)?.[1];
        written.push(command);
        const out = reply(command, tag);
        if (!out) return;
        if (opts.hold) held.push(out);
        else setImmediate(() => { internals.buffer = Buffer.concat([internals.buffer, out]); internals.processBuffer(); });
      },
    };
    /** Deliver held replies in the given order (to interleave them). */
    const release = (order: number[]) => setImmediate(() => {
      internals.buffer = Buffer.concat([internals.buffer, ...order.map((i) => held[i])]);
      internals.processBuffer();
    });
    return { client, internals, written, release };
  }

  it('sorts interleaved replies back to their commands; one failing read fails only itself', async () => {
    const { client, release } = batchClient((cmd, tag) => {
      if (cmd === '/interface/print') return Buffer.concat([tagged('!re', tag!, 'name=ether1'), tagged('!re', tag!, 'name=ether2'), tagged('!done', tag!)]);
      if (cmd === '/system/resource/print') return Buffer.concat([tagged('!re', tag!, 'cpu-load=7'), tagged('!done', tag!)]);
      return Buffer.concat([tagged('!trap', tag!, 'message=no such command prefix'), tagged('!done', tag!)]);
    }, { hold: true });
    const p = client.executeMany([
      { command: '/interface/print', params: { stats: '' } },
      { command: '/system/resource/print' },
      { command: '/interface/wireless/print' },
    ]);
    await new Promise((r) => setImmediate(r));
    release([2, 1, 0]);
    const [ifaces, res, wl] = await p;
    expect(ifaces.rows).toEqual([{ name: 'ether1' }, { name: 'ether2' }]);
    expect(res.rows).toEqual([{ 'cpu-load': '7' }]);
    expect(wl.error?.message).toBe('no such command prefix');
  });

  it('drops the connection on a reply for no command it sent', async () => {
    const { client, internals } = batchClient((_cmd, tag) => Buffer.concat([tagged('!re', '999', 'x=1'), tagged('!done', tag!)]));
    await expect(client.executeMany([{ command: '/system/resource/print' }])).rejects.toThrow('Unexpected reply');
    expect(internals.poisoned).toBe(true);
  });

  it('refuses writes', async () => {
    const { client } = batchClient(() => null);
    await expect(client.executeMany([{ command: '/interface/set', params: { numbers: 'ether1', disabled: 'yes' } }]))
      .rejects.toThrow('reads only');
  });

  it('serves the same read from a prefetch, each caller its own copy, and nothing else', async () => {
    const { client, written } = batchClient((cmd, tag) => tag
      ? Buffer.concat([tagged('!re', tag, 'name=a'), tagged('!done', tag)])
      : Buffer.concat([sentence(`name=fresh-${cmd}`), done()]));
    await client.prefetch([{ command: '/interface/print', params: { stats: '' } }]);
    expect(written).toEqual(['/interface/print']);

    const first = await client.execute('/interface/print', { stats: '' });
    first[0].name = 'changed';
    expect(await client.execute('/interface/print', { stats: '' })).toEqual([{ name: 'a' }]);
    expect(written).toHaveLength(1);

    // Different parameters: asked of the device.
    expect(await client.execute('/interface/print')).toEqual([{ name: 'fresh-/interface/print' }]);
    expect(written).toHaveLength(2);
  });

  it('a write, or the end of the poll, forgets the prefetch', async () => {
    const { client, written } = batchClient((cmd, tag) => tag
      ? Buffer.concat([tagged('!re', tag, 'v=old'), tagged('!done', tag)])
      : Buffer.concat([cmd.endsWith('/print') ? sentence('v=new') : Buffer.alloc(0), done()]));
    await client.prefetch([{ command: '/system/identity/print' }]);
    await client.execute('/system/identity/set', { name: 'x' });
    expect(await client.execute('/system/identity/print')).toEqual([{ v: 'new' }]);

    await client.prefetch([{ command: '/system/identity/print' }]);
    client.endPrefetch();
    expect(await client.execute('/system/identity/print')).toEqual([{ v: 'new' }]);
    expect(written.filter((c) => c === '/system/identity/print')).toHaveLength(4);
  });

  it('counts time waiting on the device, but not answers served from a prefetch (#301)', async () => {
    const { client } = batchClient((_cmd, tag) => tag
      ? Buffer.concat([tagged('!re', tag, 'v=1'), tagged('!done', tag)])
      : Buffer.concat([sentence('v=2'), done()]));
    client.takeDeviceTime();
    await client.prefetch([{ command: '/system/resource/print' }]);
    await client.execute('/system/identity/print');
    const waited = client.takeDeviceTime();
    expect(waited).toBeGreaterThanOrEqual(0);
    await client.execute('/system/resource/print'); // from the prefetch
    expect(client.takeDeviceTime()).toBe(0);
  });

  it('rethrows a prefetched read that failed, as the device would have', async () => {
    const { client } = batchClient((_cmd, tag) => Buffer.concat([tagged('!trap', tag!, 'message=no such command'), tagged('!done', tag!)]));
    await client.prefetch([{ command: '/interface/wifi/print' }]);
    await expect(client.execute('/interface/wifi/print')).rejects.toThrow('no such command');
  });
});

describe('file chunks, byte for byte (#392)', () => {
  it('keeps the bytes of a character split across two chunks while reading a file', () => {
    // "é" is c3 a9; a chunk can end after c3. UTF-8 decoding turns that into U+FFFD.
    const raw = Buffer.concat([Buffer.from('!re', 'utf8'), Buffer.from('=data=ab'), Buffer.from([0xc3])]);
    const bytes = Buffer.concat([word('!re'), Buffer.from([raw.length - 3]), raw.subarray(3), Buffer.from([0x00])]);
    const client = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const internals = client as unknown as { buffer: Buffer; wordEncoding: BufferEncoding; tryParseSentence(): RouterOSSentence | null };
    internals.buffer = bytes;
    expect(internals.tryParseSentence()!.words['data']).toBe('ab�');
    internals.buffer = bytes;
    internals.wordEncoding = 'latin1';
    expect(Buffer.from(internals.tryParseSentence()!.words['data'], 'latin1')).toEqual(Buffer.from([0x61, 0x62, 0xc3]));
  });
});

// ── Whole-sentence ceilings ────────────────────────────────────────────

describe('reply ceilings', () => {
  type Internals = {
    buffer: Buffer; connected: boolean; poisoned: boolean; socket: unknown; sentenceQueue: RouterOSSentence[];
    maxQueuedBytes: number; maxResultBytes: number; processBuffer(): void;
  };
  const many = (n: number, ...kv: string[]) => Buffer.concat(Array.from({ length: n }, () => sentence(...kv)));

  /** A client whose fake device answers every command with `reply`, a chunk at a time. */
  function client(reply: Buffer[], limits: { queue?: number; result?: number } = {}) {
    const c = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const i = c as unknown as Internals;
    i.connected = true;
    if (limits.queue) i.maxQueuedBytes = limits.queue;
    if (limits.result) i.maxResultBytes = limits.result;
    i.socket = {
      destroy() {},
      write: (_d: Buffer, cb: () => void) => {
        cb();
        // Fed in pieces, each parsed as it lands, as a socket would.
        let k = 0;
        const next = () => { if (k >= reply.length || i.poisoned) return; i.buffer = Buffer.concat([i.buffer, reply[k++]]); i.processBuffer(); setImmediate(next); };
        setImmediate(next);
      },
    };
    return { c, i };
  }

  it('drops the connection when many small complete sentences pile up unread', () => {
    const c = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const i = c as unknown as Internals;
    i.connected = true;
    i.socket = { destroy() {} };
    i.maxQueuedBytes = 64 * 1024;
    i.buffer = many(10_000, 'a=b');
    i.processBuffer();
    expect(i.poisoned).toBe(true);
    expect(i.sentenceQueue).toHaveLength(0);
    expect(i.buffer.length).toBe(0);
  });

  it('keeps a queue under the ceiling', () => {
    const c = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const i = c as unknown as Internals;
    i.connected = true;
    i.socket = { destroy() {} };
    i.maxQueuedBytes = 64 * 1024;
    i.buffer = many(100, 'a=b');
    i.processBuffer();
    expect(i.poisoned).toBe(false);
    expect(i.sentenceQueue).toHaveLength(100);
  });

  it('stops one command\'s rows at its ceiling, even while it drains them as they come', async () => {
    // 2,000 rows in 20 pieces: the queue empties as the command reads, so only
    // the per-command total can catch it.
    const { c, i } = client(Array.from({ length: 20 }, () => many(100, 'name=ether1', 'mtu=1500')), { result: 32 * 1024 });
    await expect(c.execute('/interface/print')).rejects.toThrow(/larger than/);
    expect(i.poisoned).toBe(true);
    await expect(c.execute('/system/identity/print')).rejects.toThrow(/Not connected/);
  });

  it('counts empty rows too', async () => {
    const { c } = client([Buffer.concat([...Array.from({ length: 2_000 }, () => rawSentence('!re')), done()])], { result: 32 * 1024 });
    await expect(c.execute('/interface/print')).rejects.toThrow(/larger than/);
  });

  it('returns a reply under the ceiling whole', async () => {
    const { c, i } = client([many(50, 'name=ether1'), done()], { result: 32 * 1024 });
    const rows = await c.execute('/interface/print');
    expect(rows).toHaveLength(50);
    expect(i.poisoned).toBe(false);
  });

  it('applies one ceiling across reads sent together', async () => {
    const tagged = (type: string, tag: string, ...kv: string[]): Buffer =>
      Buffer.concat([word(type), ...kv.map(p => word('=' + p)), word(`.tag=${tag}`), Buffer.from([0x00])]);
    const c = new RouterOSClient('127.0.0.1', 8728, 'x', 'x');
    const i = c as unknown as Internals;
    i.connected = true;
    i.maxResultBytes = 16 * 1024;
    let n = 0;
    i.socket = {
      destroy() {},
      write: (d: Buffer, cb: () => void) => {
        cb();
        const tag = /\.tag=(\d+)/.exec(d.toString('latin1'))![1];
        if (++n < 2) return;
        // Each read alone under the ceiling, together over it.
        const rows = (t: string) => Buffer.concat([...Array.from({ length: 150 }, () => tagged('!re', t, 'name=ether1')), tagged('!done', t)]);
        setImmediate(() => { i.buffer = Buffer.concat([rows(String(Number(tag) - 1)), rows(tag)]); i.processBuffer(); });
      },
    };
    await expect(c.executeMany([{ command: '/interface/print' }, { command: '/ip/address/print' }])).rejects.toThrow(/larger than/);
  });
});
