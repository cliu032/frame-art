/*
 * Made-up JPEG byte arrays for the tests. No real pictures: the bytes are a JPEG start (SOI), an
 * optional APP1 block with an EXIF orientation, a frame header (SOF0 baseline or SOF2 progressive)
 * with the given size, a scan header, filler bytes and the end marker (EOI). Enough for the app's
 * header reading and for the transfer, never meant to be drawn.
 */
'use strict';
const crypto = require('crypto');

function u16(n) {
  return [(n >> 8) & 255, n & 255];
}

function exifOrientation(orientation, bigEndian = true) {
  // "Exif\0\0" + TIFF header + IFD0 with one entry (0x0112 orientation, SHORT, count 1)
  const be = bigEndian;
  const w16 = (n) => (be ? u16(n) : u16(n).reverse());
  const w32 = (n) => {
    const b = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    return be ? b : b.reverse();
  };
  const tiff = [].concat(
    be ? [0x4d, 0x4d] : [0x49, 0x49], w16(42), w32(8),
    w16(1),
    w16(0x0112), w16(3), w32(1), w16(orientation), [0, 0],
    w32(0)
  );
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0].concat(tiff);
  return [0xff, 0xe1].concat(u16(body.length + 2), body);
}

/*
 * jpegBytes({ width, height, progressive, orientation, littleEndianExif, fill, seed }) -> Uint8Array
 * fill: the number of filler bytes after the scan header (default 2000).
 */
function jpegBytes(opts = {}) {
  const width = opts.width || 64;
  const height = opts.height || 48;
  const parts = [0xff, 0xd8];
  if (opts.orientation) {
    parts.push(...exifOrientation(opts.orientation, !opts.littleEndianExif));
  }
  // a made-up APP0 block, so the reader has to skip something before the frame header
  parts.push(0xff, 0xe0, ...u16(16), 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0);
  const sof = opts.progressive ? 0xc2 : 0xc0;
  parts.push(0xff, sof, ...u16(17), 8, ...u16(height), ...u16(width), 3,
    1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  parts.push(0xff, 0xda, ...u16(12), 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0);
  const fill = typeof opts.fill === 'number' ? opts.fill : 2000;
  const seed = opts.seed || 'made-up';
  const filler = Buffer.alloc(fill);
  let block = crypto.createHash('sha256').update(seed).digest();
  for (let i = 0; i < fill; i += 1) {
    if (i % 32 === 0 && i > 0) {
      block = crypto.createHash('sha256').update(block).digest();
    }
    // no 0xFF in the filler, so it never looks like a marker
    filler[i] = block[i % 32] === 0xff ? 0xfe : block[i % 32];
  }
  const out = Buffer.concat([Buffer.from(parts), filler, Buffer.from([0xff, 0xd9])]);
  return new Uint8Array(out);
}

function toArrayBuffer(u8) {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

module.exports = { jpegBytes, toArrayBuffer };
