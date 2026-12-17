/*
 * app/js/picture.js and app/js/canvas.js: reading made-up JPEG headers, the fit geometry (pass,
 * border, crop with a focus), the 1.5x enlargement limit, pass-through bytes untouched (same
 * SHA-256), prepare with a fake canvas and a fake fetch, host refusal and size caps; the TV canvas
 * code's shape with stubs. No real pictures.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const FramePicture = require('../app/js/picture.js');
const FrameCanvas = require('../app/js/canvas.js');
const FrameNet = require('../app/js/net.js');
const { jpegBytes } = require('./helpers/jpeg-bytes.js');
const { createFakeCanvas } = require('./helpers/fake-canvas.js');
const { createFakeFetch } = require('./helpers/fake-fetch.js');

const FULL = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_print.jpg';
const CROP_FULL = 'https://reframed.nyc3.cdn.digitaloceanspaces.com/full/example-painter/Made_Up_One.jpg';

function item(extra = {}) {
  return Object.assign({ id: 'cleveland-example/cma-1', localId: 'cma-1', collectionId: 'cleveland-example', title: 'A Made-Up Harbour',
    previewUrl: FULL.replace('_print', '_web'), fullUrl: FULL, fullWidth: null, fullHeight: null, fullBytes: null, fit: 'auto', crop: null,
    sourceKind: 'list' }, extra);
}

test('jpegInfo reads the size, progressive flag and EXIF orientation from the markers', () => {
  assert.deepEqual(FramePicture.jpegInfo(jpegBytes({ width: 3840, height: 2160 })), { isJpeg: true, width: 3840, height: 2160, progressive: false, orientation: 1 });
  assert.deepEqual(FramePicture.jpegInfo(jpegBytes({ width: 3400, height: 2550, progressive: true })), { isJpeg: true, width: 3400, height: 2550, progressive: true, orientation: 1 });
  assert.equal(FramePicture.jpegInfo(jpegBytes({ width: 100, height: 50, orientation: 6 })).orientation, 6);
  assert.equal(FramePicture.jpegInfo(jpegBytes({ width: 100, height: 50, orientation: 8, littleEndianExif: true })).orientation, 8);
  assert.equal(FramePicture.jpegInfo(jpegBytes({ width: 100, height: 50 }).buffer).width, 100, 'an ArrayBuffer too');
  for (const bad of [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array([0xff, 0xd8]), new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]),
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x40, 0]), new TextEncoder().encode('<html>'), null, 'ffd8']) {
    assert.deepEqual(FramePicture.jpegInfo(bad), { isJpeg: false });
  }
});

test('planFit pass: a JPEG exactly 3840 x 2160 and upright, whatever fit says', () => {
  for (const fit of ['auto', 'border', 'crop']) {
    const p = FramePicture.planFit({ width: 3840, height: 2160 }, { fit, isJpeg: true, orientation: 1 });
    assert.equal(p.kind, 'pass');
    assert.equal(p.problem, null);
  }
  assert.equal(FramePicture.planFit({ width: 3840, height: 2160 }, { fit: 'auto', isJpeg: true, orientation: 6 }).kind, 'border', 'turned pictures are drawn');
  assert.equal(FramePicture.planFit({ width: 3840, height: 2160 }, { fit: 'auto', isJpeg: false }).kind, 'border');
});

test('planFit border: the whole picture, centred, as large as fits', () => {
  const p = FramePicture.planFit({ width: 3400, height: 2550 }, { fit: 'auto', isJpeg: true });
  assert.equal(p.kind, 'border');
  assert.ok(Math.abs(p.scale - 2160 / 2550) < 1e-9);
  assert.deepEqual(p.draw, { sx: 0, sy: 0, sw: 3400, sh: 2550, dx: 480, dy: 0, dw: 2880, dh: 2160 });
  const wide = FramePicture.planFit({ width: 4000, height: 1000 }, { fit: 'border', isJpeg: true });
  assert.deepEqual(wide.draw, { sx: 0, sy: 0, sw: 4000, sh: 1000, dx: 0, dy: 600, dw: 3840, dh: 960 });
  for (const v of Object.values(p.draw)) { assert.ok(Number.isInteger(v)); }
});

test('planFit crop: fills the screen, the window centred on the focus and kept inside the picture', () => {
  const c = FramePicture.planFit({ width: 3400, height: 2550 }, { fit: 'crop', isJpeg: true });
  assert.equal(c.kind, 'crop');
  assert.ok(Math.abs(c.scale - 3840 / 3400) < 1e-9);
  assert.deepEqual(c.draw, { sx: 0, sy: 319, sw: 3400, sh: 1913, dx: 0, dy: 0, dw: 3840, dh: 2160 });
  const top = FramePicture.planFit({ width: 3400, height: 2550 }, { fit: 'crop', crop: { x: 0.5, y: 0 }, isJpeg: true });
  assert.equal(top.draw.sy, 0);
  const bottom = FramePicture.planFit({ width: 3400, height: 2550 }, { fit: 'crop', crop: { x: 0.5, y: 1 }, isJpeg: true });
  assert.equal(bottom.draw.sy + bottom.draw.sh, 2550);
  const tall = FramePicture.planFit({ width: 3000, height: 4000 }, { fit: 'crop', crop: { x: 0.2, y: 0.3 }, isJpeg: true });
  assert.equal(tall.draw.sw, 3000);
  assert.ok(tall.draw.sy >= 0 && tall.draw.sy + tall.draw.sh <= 4000);
});

test('planFit refuses more than 1.5x enlargement, and empty sizes', () => {
  assert.equal(FramePicture.planFit({ width: 2560, height: 1440 }, { fit: 'auto', isJpeg: true }).problem, null, 'exactly 1.5x is fine');
  assert.equal(FramePicture.planFit({ width: 2400, height: 1350 }, { fit: 'auto', isJpeg: true }).problem, 'too-small');
  assert.equal(FramePicture.planFit({ width: 900, height: 600 }, { fit: 'crop', isJpeg: true }).problem, 'too-small');
  assert.equal(FramePicture.planFit({ width: 0, height: 600 }, { fit: 'auto' }).problem, 'too-small');
});

test('estimateBytes: the real size only for a 3840 x 2160 JPEG, otherwise the planned guess', () => {
  assert.equal(FramePicture.estimateBytes(item({ fullWidth: 3840, fullHeight: 2160, fullBytes: 3100000 })), 3100000);
  assert.equal(FramePicture.estimateBytes(item({ fullWidth: 3400, fullHeight: 2550, fullBytes: 2900000 })), 4500000);
  assert.equal(FramePicture.estimateBytes(item()), 4500000);
  assert.equal(FramePicture.estimateBytes(null), 4500000);
});

function netFor(routes) {
  const fetch = createFakeFetch(routes);
  return { fetch, net: FrameNet.create({ fetch, setTimeout, clearTimeout }) };
}

test('prepare: a 3840 x 2160 JPEG passes with its bytes untouched (same SHA-256), no canvas used', async () => {
  const bytes = jpegBytes({ width: 3840, height: 2160, fill: 50000, seed: 'pass' });
  const { net, fetch } = netFor({ [CROP_FULL]: { body: bytes } });
  const canvas = createFakeCanvas();
  const stages = [];
  const p = await FramePicture.prepare(item({ id: 'framecrop-x/Made_Up_One', fullUrl: CROP_FULL, sourceKind: 'framecrop' }), { net, canvas, onStage: (s) => stages.push(s) });
  assert.equal(p.kind, 'pass');
  assert.equal(p.itemId, 'framecrop-x/Made_Up_One');
  assert.equal(p.byteLength, bytes.length);
  assert.ok(Buffer.from(p.bytes).equals(Buffer.from(bytes)));
  assert.equal(p.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(canvas.log.decoded, 0);
  assert.deepEqual(stages, ['downloading']);
  assert.equal(fetch.calls[0].init.redirect, 'error');
  assert.deepEqual([p.sourceWidth, p.sourceHeight], [3840, 2160]);
});

test('prepare: other pictures are decoded, fitted on the canvas and saved again; the image is released', async () => {
  const bytes = jpegBytes({ width: 3400, height: 2550, fill: 20000, seed: 'border' });
  const { net } = netFor({ [FULL]: { body: bytes } });
  const canvas = createFakeCanvas();
  const stages = [];
  const p = await FramePicture.prepare(item({ fit: 'auto' }), { net, canvas, onStage: (s) => stages.push(s), subtle: crypto.webcrypto.subtle });
  assert.equal(p.kind, 'border');
  assert.deepEqual(stages, ['downloading', 'fitting']);
  assert.equal(canvas.log.rendered.length, 1);
  const r = canvas.log.rendered[0];
  assert.deepEqual(r.opts, { width: 3840, height: 2160, background: '#000000', quality: 0.92 });
  assert.equal(r.plan.kind, 'border');
  assert.equal(canvas.log.released, 1);
  assert.equal(canvas.log.live, 0);
  assert.equal(p.sha256, crypto.createHash('sha256').update(Buffer.from(p.bytes)).digest('hex'));
  assert.ok(!Buffer.from(p.bytes).equals(Buffer.from(bytes)));
  const crop = await FramePicture.prepare(item({ fit: 'crop', crop: { x: 0.5, y: 0.2 } }), { net, canvas });
  assert.equal(crop.kind, 'crop');
  assert.equal(canvas.log.rendered[1].plan.kind, 'crop');
});

test('prepare refuses: not allowed host, too big, not a JPEG, too small, decode and encode failures, each in plain words', async () => {
  const big = jpegBytes({ width: 3400, height: 2550, fill: 100 });
  const small = jpegBytes({ width: 1200, height: 800, fill: 100 });
  const SMALL = 'https://openaccess-cdn.clevelandart.org/x/small.jpg';
  const TEXT = 'https://openaccess-cdn.clevelandart.org/x/text.jpg';
  const HUGE = 'https://openaccess-cdn.clevelandart.org/x/huge.jpg';
  const { net, fetch } = netFor({
    [FULL]: { body: big },
    [SMALL]: { body: small },
    [TEXT]: { body: '<html>not a picture</html>' },
    [HUGE]: { headers: { 'content-length': String(16777217) }, body: big }
  });
  const cases = [
    [item({ fullUrl: 'https://example.com/x.jpg' }), {}, 'host-not-allowed'],
    [item({ fullUrl: HUGE }), {}, 'too-big'],
    [item({ fullUrl: TEXT }), {}, 'not-a-picture'],
    [item({ fullUrl: SMALL }), {}, 'too-small'],
    [item(), { failDecode: true }, 'decode'],
    [item(), { failRender: true }, 'encode'],
    [item(), { renderNotJpeg: true }, 'encode']
  ];
  for (const [it, opts, code] of cases) {
    const canvas = createFakeCanvas(opts);
    let err = null;
    try { await FramePicture.prepare(it, { net, canvas }); } catch (e) { err = e; }
    assert.ok(err, code);
    assert.equal(err.code, code, err.message);
    assert.ok(/^[A-Z]/.test(err.message) && !/undefined|\[object/.test(err.message), err.message);
    assert.equal(canvas.log.live, 0, 'every decoded picture was released');
  }
  assert.ok(!fetch.calls.some((c) => c.url.includes('example.com')), 'the refused host was never fetched');
});

test('the TV canvas code: decode, render on a 3840 x 2160 canvas with the border colour, release; failures in plain words', async () => {
  const drawn = [];
  const g = {
    Blob: class { constructor(parts) { this.parts = parts; } },
    createImageBitmap: async (blob) => ({ width: 3400, height: 2550, closed: false, close() { this.closed = true; }, from: blob }),
    document: {
      createElement: (name) => {
        assert.equal(name, 'canvas');
        const c = {
          width: 0, height: 0,
          getContext: () => ({
            set fillStyle(v) { drawn.push(['fillStyle', v]); },
            fillRect: (...a) => drawn.push(['fillRect', ...a]),
            drawImage: (...a) => drawn.push(['drawImage', ...a.slice(1)])
          }),
          toBlob: (cb, type, q) => { drawn.push(['toBlob', type, q, c.width, c.height]); cb({ arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer }); }
        };
        return c;
      }
    }
  };
  const canvas = FrameCanvas.create(g);
  const dec = await canvas.decode(new ArrayBuffer(4));
  assert.deepEqual([dec.width, dec.height], [3400, 2550]);
  const plan = FramePicture.planFit({ width: 3400, height: 2550 }, { fit: 'auto', isJpeg: true });
  const out = await canvas.render(dec.image, plan, { width: 3840, height: 2160, background: '#000000', quality: 0.92 });
  assert.equal(out.byteLength, 4);
  assert.deepEqual(drawn, [
    ['fillStyle', '#000000'],
    ['fillRect', 0, 0, 3840, 2160],
    ['drawImage', 0, 0, 3400, 2550, 480, 0, 2880, 2160],
    ['toBlob', 'image/jpeg', 0.92, 3840, 2160]
  ]);
  canvas.release(dec.image);
  assert.equal(dec.image.closed, true);
  const broken = FrameCanvas.create({ Blob: class {}, createImageBitmap: async () => { throw new Error('x'); } });
  await assert.rejects(broken.decode(new ArrayBuffer(1)), (e) => e.code === 'decode');
  const noBlob = FrameCanvas.create(Object.assign({}, g, { document: { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {} }), toBlob: (cb) => cb(null) }) } }));
  await assert.rejects(noBlob.render({}, plan, {}), (e) => e.code === 'encode');
});
