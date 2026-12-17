/*
 * A fake canvas (decode, render, release) for FramePicture: decode reads the made-up size from the
 * JPEG frame header of test/helpers/jpeg-bytes.js; render returns a made-up 3840 x 2160 JPEG byte
 * array and records the plan it was given. No real pictures are drawn.
 * options: { failDecode, failRender, renderNotJpeg, decodeSize ({ width, height }), renderFill }
 */
'use strict';
const { jpegBytes, toArrayBuffer } = require('./jpeg-bytes.js');

function readSize(bytes) {
  const b = new Uint8Array(bytes);
  let p = 2;
  while (p + 9 < b.length) {
    const m = b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    if (m === 0xc0 || m === 0xc2) {
      return { height: (b[p + 5] << 8) | b[p + 6], width: (b[p + 7] << 8) | b[p + 8] };
    }
    p += 2 + len;
  }
  return null;
}

function createFakeCanvas(options = {}) {
  const log = { decoded: 0, rendered: [], released: 0, live: 0 };
  let n = 0;
  return {
    log,
    decode(bytes) {
      if (options.failDecode) { return Promise.reject(new Error('made-up decode failure')); }
      const size = options.decodeSize || readSize(bytes);
      if (!size) { return Promise.reject(new Error('not a picture')); }
      log.decoded += 1;
      log.live += 1;
      n += 1;
      return Promise.resolve({ width: size.width, height: size.height, image: { made: n } });
    },
    render(image, plan, opts) {
      log.rendered.push({ plan, opts });
      if (options.failRender) { return Promise.reject(new Error('made-up encode failure')); }
      if (options.renderNotJpeg) { return Promise.resolve(new TextEncoder().encode('not a jpeg').buffer); }
      const out = jpegBytes({ width: opts.width, height: opts.height, fill: options.renderFill || 3000, seed: 'rendered ' + JSON.stringify(plan.draw) + ' ' + image.made });
      return Promise.resolve(toArrayBuffer(out));
    },
    release() {
      log.released += 1;
      log.live -= 1;
    }
  };
}

module.exports = { createFakeCanvas };
