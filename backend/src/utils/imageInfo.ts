/**
 * The type and size of an uploaded PNG or JPEG, read from its own bytes rather
 * than trusted from the request: only these two are accepted for floor plans
 * (no SVG, which can carry script).
 */
export interface ImageInfo { type: 'image/png' | 'image/jpeg'; width: number; height: number }

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Largest side accepted: bigger plans are slow to draw and add nothing on screen. */
export const MAX_IMAGE_SIDE = 16384;

export function imageInfo(buf: Buffer): ImageInfo | null {
  const info = png(buf) ?? jpeg(buf);
  if (!info) return null;
  if (info.width < 1 || info.height < 1 || info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE) return null;
  return info;
}

function png(buf: Buffer): ImageInfo | null {
  // Signature, then the IHDR chunk: length (4), "IHDR", width (4), height (4).
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { type: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpeg(buf: Buffer): ImageInfo | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    // Fill bytes between markers.
    if (marker === 0xff) { i++; continue; }
    // Markers without a length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    // Start of scan or end of image before a frame header: no size.
    if (marker === 0xda || marker === 0xd9) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    // SOF0-SOF15 carry the size, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > buf.length) return null;
      return { type: 'image/jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}
