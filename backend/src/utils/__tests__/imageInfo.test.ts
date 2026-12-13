import { imageInfo } from '../imageInfo';

/** A PNG's first bytes: signature and IHDR. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}

/** A JPEG with an APP0 segment, a DHT (no size) and then SOF0 or SOF2. */
function jpeg(w: number, h: number, sof = 0xc0): Buffer {
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0', 'latin1'), Buffer.alloc(9)]);
  const dht = Buffer.from([0xff, 0xc4, 0x00, 0x04, 0x00, 0x00]);
  const sofSeg = Buffer.from([0xff, sof, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, ...Array(9).fill(0)]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dht, sofSeg, Buffer.from([0xff, 0xda, 0x00, 0x02])]);
}

describe('imageInfo', () => {
  it('reads a PNG', () => {
    expect(imageInfo(png(1920, 1080))).toEqual({ type: 'image/png', width: 1920, height: 1080 });
  });
  it('reads a baseline and a progressive JPEG, past segments without a size', () => {
    expect(imageInfo(jpeg(4000, 3000))).toEqual({ type: 'image/jpeg', width: 4000, height: 3000 });
    expect(imageInfo(jpeg(800, 600, 0xc2))).toEqual({ type: 'image/jpeg', width: 800, height: 600 });
  });
  it('refuses anything else, whatever the request said', () => {
    expect(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(imageInfo(Buffer.from('GIF89a......'))).toBeNull();
    expect(imageInfo(Buffer.alloc(0))).toBeNull();
    // A JPEG cut off before its size.
    expect(imageInfo(jpeg(10, 10).subarray(0, 25))).toBeNull();
  });
  it('refuses empty or enormous images', () => {
    expect(imageInfo(png(0, 100))).toBeNull();
    expect(imageInfo(png(20000, 100))).toBeNull();
    expect(imageInfo(png(16384, 16384))).not.toBeNull();
  });
});
