/*
 * Makes app/icon.png (512 x 423, the size the TV's app list uses) with Node's built-in parts only.
 *
 * The picture is drawn here, pixel by pixel: a gold picture frame with a pale mat around a small
 * landscape (sky, sun, two hills). The output is the same bytes every time, so a test can check
 * the committed icon against this tool.
 *
 *   node tools/make-icon.js        writes app/icon.png
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const WIDTH = 512;
const HEIGHT = 423;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function hex(c) {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}

function mix(a, b, t) {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
}

const BACK = hex('#131518');
const FRAME_LIGHT = hex('#d9b46a');
const FRAME_DARK = hex('#9c7633');
const MAT = hex('#f1ede3');
const SKY_TOP = hex('#5b8fd6');
const SKY_LOW = hex('#cfe3f5');
const SUN = hex('#f6c85a');
const HILL_FAR = hex('#6f9f6a');
const HILL_NEAR = hex('#3e7048');

// The colour of one pixel.
function pixel(x, y) {
  const frame = { x0: 44, y0: 36, x1: WIDTH - 44, y1: HEIGHT - 36 };
  const inside = (r, px, py) => px >= r.x0 && px < r.x1 && py >= r.y0 && py < r.y1;
  if (!inside(frame, x, y)) { return BACK; }
  const border = 30;
  const mat = { x0: frame.x0 + border, y0: frame.y0 + border, x1: frame.x1 - border, y1: frame.y1 - border };
  if (!inside(mat, x, y)) {
    // a bevelled gold frame with mitred corners: the nearest edge decides the shade, lighter on the
    // top and left, darker on the bottom and right
    const edges = [x - frame.x0, y - frame.y0, frame.x1 - 1 - x, frame.y1 - 1 - y];
    const d = Math.min.apply(null, edges);
    const t = d / border;
    const topLeft = edges[0] === d || edges[1] === d;
    return topLeft ? mix(FRAME_LIGHT, FRAME_DARK, t * 0.5) : mix(FRAME_DARK, FRAME_LIGHT, t * 0.3);
  }
  const pad = 18;
  const art = { x0: mat.x0 + pad, y0: mat.y0 + pad, x1: mat.x1 - pad, y1: mat.y1 - pad };
  if (!inside(art, x, y)) { return MAT; }
  const w = art.x1 - art.x0;
  const h = art.y1 - art.y0;
  const u = (x - art.x0) / w;
  const v = (y - art.y0) / h;
  const near = 0.78 - 0.10 * Math.sin(u * Math.PI * 1.3 + 0.4);
  if (v > near) { return HILL_NEAR; }
  const far = 0.62 - 0.14 * Math.sin(u * Math.PI * 2.1 + 2.2);
  if (v > far) { return HILL_FAR; }
  const sx = art.x0 + w * 0.72;
  const sy = art.y0 + h * 0.30;
  const r = h * 0.13;
  if ((x - sx) * (x - sx) + (y - sy) * (y - sy) <= r * r) { return SUN; }
  return mix(SKY_TOP, SKY_LOW, Math.min(1, v / 0.7));
}

// The PNG file as bytes: 8-bit RGB, no interlace, every row with filter 0.
function makeIcon() {
  const rows = [];
  for (let y = 0; y < HEIGHT; y += 1) {
    const row = Buffer.alloc(1 + WIDTH * 3);
    for (let x = 0; x < WIDTH; x += 1) {
      const c = pixel(x, y);
      row[1 + x * 3] = c[0];
      row[2 + x * 3] = c[1];
      row[3 + x * 3] = c[2];
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const data = zlib.deflateSync(Buffer.concat(rows), { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', data),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function main() {
  const out = path.join(__dirname, '..', 'app', 'icon.png');
  fs.writeFileSync(out, makeIcon());
  process.stdout.write('Wrote app/icon.png (' + WIDTH + ' x ' + HEIGHT + ').\n');
}

if (require.main === module) {
  main();
}

module.exports = { WIDTH, HEIGHT, makeIcon, crc32 };
