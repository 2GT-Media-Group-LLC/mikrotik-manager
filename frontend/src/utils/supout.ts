/**
 * RouterOS support files (supout.rif, #483), decoded in the browser: a file
 * opened here never leaves the computer.
 *
 * The format (unchanged from RouterOS 6 to 7.25): sections between
 *   --BEGIN ROUTEROS SUPOUT SECTION
 *   --END ROUTEROS SUPOUT SECTION
 * lines. Each section is base64 with every group of four characters in
 * reverse order; decoded, it's the section's name, a zero byte, and the
 * section's text, zlib-compressed. (After the MIT-licensed go-mikrotik-rif
 * and the Perl script it ports.)
 */

const BEGIN = '--BEGIN ROUTEROS SUPOUT SECTION';
const END = '--END ROUTEROS SUPOUT SECTION';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VALUE = new Map([...ALPHABET].map((c, i) => [c, i]));

/** No section of a real support file comes near this; a larger one is refused, not inflated. */
export const MAX_SECTION_BYTES = 64 * 1024 * 1024;
/** Nor the whole file, decoded. */
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

export interface SupoutSection {
  name: string;
  text: string;
  /** Decoded size in bytes. */
  bytes: number;
}

export interface SupoutFile {
  sections: SupoutSection[];
  /** Sections that couldn't be read, and why. */
  errors: string[];
}

/** The base64 the format uses: four characters to three bytes, each group read last to first. */
export function decodeSectionBytes(body: string): Uint8Array {
  const clean = body.replace(/\s+/g, '');
  // Each '=' at the end pads one byte that isn't data: left in, zlib reads it as junk.
  const pad = Math.min(2, clean.length - clean.replace(/=+$/, '').length);
  const out = new Uint8Array(Math.floor(clean.length / 4) * 3);
  let n = 0;
  for (let i = 0; i + 3 < clean.length; i += 4) {
    // '=' (padding) and anything unexpected count as 0, as in the reference.
    const v = (k: number) => VALUE.get(clean[i + k]) ?? 0;
    const o = (v(3) << 18) | (v(2) << 12) | (v(1) << 6) | v(0);
    out[n++] = o & 0xff;
    out[n++] = (o >> 8) & 0xff;
    out[n++] = (o >> 16) & 0xff;
  }
  return out.subarray(0, Math.max(0, n - pad));
}

/** zlib (RFC 1950) inflate, stopping past `limit` bytes. Trailing padding bytes are ignored. */
async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new Error(`larger than ${Math.round(limit / 1048576)} MB decoded`);
      chunks.push(value);
    }
  } catch (err) {
    // Bytes after the end of the stream: the text before them is the whole section.
    if (total === 0 || !/junk|trailing|after the end/i.test((err as Error).message ?? '')) throw err;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** The sections of a support file, in order. */
export async function parseSupout(text: string): Promise<SupoutFile> {
  const sections: SupoutSection[] = [];
  const errors: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let body: string[] | null = null;
  let total = 0;
  let index = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line === BEGIN) { body = []; continue; }
    if (line === END) {
      index++;
      if (body) {
        try {
          const bytes = decodeSectionBytes(body.join(''));
          const zero = bytes.indexOf(0);
          if (zero < 0) throw new Error('no section name');
          const name = decoder.decode(bytes.subarray(0, zero)) || `section ${index}`;
          const plain = await inflate(bytes.subarray(zero + 1), Math.min(MAX_SECTION_BYTES, MAX_TOTAL_BYTES - total));
          total += plain.length;
          sections.push({ name, text: decoder.decode(plain), bytes: plain.length });
        } catch (err) {
          errors.push(`Section ${index}: ${(err as Error).message || 'could not be decoded'}`);
          if (total >= MAX_TOTAL_BYTES) break;
        }
      }
      body = null;
      continue;
    }
    if (body) body.push(line);
  }
  if (sections.length === 0 && errors.length === 0) {
    errors.push('This is not a RouterOS support file: it has no supout sections.');
  }
  return { sections, errors };
}

/**
 * Build a support file from sections, the way RouterOS writes them. For
 * tests: a real file is only ever read.
 */
export async function encodeSupoutForTest(sections: { name: string; text: string }[]): Promise<string> {
  const enc = new TextEncoder();
  const parts: string[] = [];
  for (const s of sections) {
    const z = new Uint8Array(await new Response(new Blob([enc.encode(s.text) as BlobPart]).stream()
      .pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const name = enc.encode(s.name);
    const raw = new Uint8Array(name.length + 1 + z.length);
    raw.set(name, 0); raw[name.length] = 0; raw.set(z, name.length + 1);
    const padded = new Uint8Array(Math.ceil(raw.length / 3) * 3);
    padded.set(raw);
    let out = '';
    for (let i = 0; i < padded.length; i += 3) {
      const o = padded[i] | (padded[i + 1] << 8) | (padded[i + 2] << 16);
      out += ALPHABET[o & 63] + ALPHABET[(o >> 6) & 63] + ALPHABET[(o >> 12) & 63] + ALPHABET[(o >> 18) & 63];
    }
    parts.push(BEGIN, ...(out.match(/.{1,76}/g) ?? []), END);
  }
  return parts.join('\r\n') + '\r\n';
}
