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
    [HUGE]: { headers: { 'content-length': String(33554433) }, body: big }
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

// ------------------------------------------------------------------ 1.1.1: big files and big pictures

const MiB = 1048576;
const FrameConfig = require('../app/js/config.js');
const BIG = 'https://openaccess-cdn.clevelandart.org/x/big.jpg';

// A made-up JPEG of exactly totalBytes: the usual made-up header, then a quick repeating filler
// (no 0xFF, so it never looks like a marker), then the end marker.
function sizedJpeg(width, height, totalBytes, tag = 1) {
  const head = Buffer.from(jpegBytes({ width, height, fill: 0 }));
  const start = head.subarray(0, head.length - 2);
  const n = totalBytes - start.length - 2;
  assert.ok(n > 0);
  const pattern = Buffer.from(Array.from({ length: 251 }, (_, i) => (i * 7 + tag) % 255));
  const out = Buffer.concat([start, Buffer.alloc(n, pattern), Buffer.from([0xff, 0xd9])]);
  assert.equal(out.length, totalBytes);
  return new Uint8Array(out.buffer, out.byteOffset, out.length);
}

// The fake canvas, also keeping each JPEG it made, so a test can see exactly what was sent.
function keepingCanvas(options = {}) {
  const canvas = createFakeCanvas(options);
  const made = [];
  const render = canvas.render;
  canvas.render = (image, plan, opts) => render(image, plan, opts).then((buf) => { made.push(Buffer.from(new Uint8Array(buf).slice())); return buf; });
  canvas.made = made;
  return canvas;
}

async function refusal(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail('expected a refusal');
  return null;
}

test('the limits: files up to 32 MiB are taken, at most 16 MiB is ever sent, at most 7680 x 4320 pixels', () => {
  assert.equal(FrameConfig.LIMITS.maxDownloadBytes, 32 * MiB);
  assert.equal(FrameConfig.LIMITS.maxPictureBytes, 16 * MiB);
  assert.equal(FrameConfig.LIMITS.maxSourcePixels, 7680 * 4320);
});

test('estimateBytes for a big 3840 x 2160 original is never below what can be sent for it (the room check stays on the safe side)', () => {
  // its re-fitted picture is at most maxPictureBytes, and the estimate is its file size, bigger than that
  for (const fullBytes of [16 * MiB + 1, 17 * MiB, 32 * MiB]) {
    assert.ok(FramePicture.estimateBytes(item({ fullWidth: 3840, fullHeight: 2160, fullBytes })) >= FrameConfig.LIMITS.maxPictureBytes);
  }
  // without a known size (as for Frame Crop) the usual guess, as before
  assert.equal(FramePicture.estimateBytes(item({ fullUrl: CROP_FULL, fullWidth: 3840, fullHeight: 2160, fullBytes: null })), FrameConfig.LIMITS.estimateBytes);
});

test('prepare: a 3840 x 2160 JPEG of 17 MiB is re-fitted on the canvas (same size and quality, no border) and the new bytes are sent, never the original', async () => {
  const bytes = sizedJpeg(3840, 2160, 17 * MiB, 3);
  const { net } = netFor({ [BIG]: { body: bytes } });
  const canvas = keepingCanvas();
  const stages = [];
  const p = await FramePicture.prepare(item({ fullUrl: BIG, fit: 'crop', crop: { x: 0.1, y: 0.9 } }), { net, canvas, onStage: (s) => stages.push(s), subtle: crypto.webcrypto.subtle });
  assert.equal(p.kind, 'refit');
  assert.deepEqual(stages, ['downloading', 'fitting'], 'the screen shows the fitting stage');
  assert.equal(canvas.log.decoded, 1);
  assert.equal(canvas.log.rendered.length, 1);
  const r = canvas.log.rendered[0];
  assert.deepEqual(r.opts, { width: 3840, height: 2160, background: '#000000', quality: FrameConfig.LIMITS.jpegQuality });
  assert.equal(r.plan.kind, 'refit');
  assert.deepEqual(r.plan.draw, { sx: 0, sy: 0, sw: 3840, sh: 2160, dx: 0, dy: 0, dw: 3840, dh: 2160 }, 'the whole picture, no border, no crop');
  assert.ok(Buffer.from(p.bytes).equals(canvas.made[0]), 'what is sent is the re-fitted picture');
  assert.ok(!Buffer.from(p.bytes).equals(Buffer.from(bytes)), 'never the original');
  assert.ok(p.byteLength <= FrameConfig.LIMITS.maxPictureBytes);
  assert.equal(p.sha256, crypto.createHash('sha256').update(canvas.made[0]).digest('hex'));
  assert.notEqual(p.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual([p.sourceWidth, p.sourceHeight], [3840, 2160]);
  assert.equal(canvas.log.released, 1);
  assert.equal(canvas.log.live, 0);
});

test('prepare: a 3840 x 2160 JPEG of exactly maxPictureBytes still passes byte for byte, without the canvas', async () => {
  const bytes = sizedJpeg(3840, 2160, FrameConfig.LIMITS.maxPictureBytes, 5);
  const { net } = netFor({ [BIG]: { body: bytes } });
  const canvas = createFakeCanvas();
  const stages = [];
  const p = await FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas, onStage: (s) => stages.push(s) });
  assert.equal(p.kind, 'pass');
  assert.equal(p.byteLength, FrameConfig.LIMITS.maxPictureBytes);
  assert.ok(Buffer.from(p.bytes).equals(Buffer.from(bytes)));
  assert.equal(p.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(canvas.log.decoded, 0);
  assert.equal(canvas.log.rendered.length, 0);
  assert.deepEqual(stages, ['downloading']);
  // one byte more and it is re-fitted instead
  const over = sizedJpeg(3840, 2160, FrameConfig.LIMITS.maxPictureBytes + 1, 6);
  const n2 = netFor({ [BIG]: { body: over } });
  const c2 = createFakeCanvas();
  const p2 = await FramePicture.prepare(item({ fullUrl: BIG }), { net: n2.net, canvas: c2 });
  assert.equal(p2.kind, 'refit');
  assert.equal(c2.log.rendered.length, 1);
});

test('prepare: a re-fitted picture still over maxPictureBytes is refused as too big, in plain words; so is any fitted picture over it', async () => {
  for (const [w, h, kind] of [[3840, 2160, 'refit'], [3400, 2550, 'border']]) {
    const { net } = netFor({ [BIG]: { body: sizedJpeg(w, h, 17 * MiB) } });
    const canvas = createFakeCanvas({ renderFill: FrameConfig.LIMITS.maxPictureBytes });
    const err = await refusal(FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas }));
    assert.equal(canvas.log.rendered.length, 1);
    assert.equal(canvas.log.rendered[0].plan.kind, kind);
    assert.equal(err.code, 'too-big', err.message);
    assert.equal(err.message, 'The picture is still too big to send after fitting it to the screen (more than 16 MB).');
    assert.equal(canvas.log.live, 0);
  }
});

test('prepare: a picture file over 32 MiB is refused in the owner\'s words (Content-Length or streamed); 31 MiB is taken and fitted', async () => {
  const LONG = 'https://openaccess-cdn.clevelandart.org/x/long.jpg';
  const OK = 'https://openaccess-cdn.clevelandart.org/x/ok.jpg';
  const { net } = netFor({
    [BIG]: { headers: { 'content-length': String(33 * MiB) }, body: jpegBytes({ width: 3400, height: 2550 }) },
    [LONG]: { chunks: [sizedJpeg(3400, 2550, 16 * MiB), new Uint8Array(17 * MiB).fill(1)] },
    [OK]: { body: sizedJpeg(3400, 2550, 31 * MiB) }
  });
  for (const url of [BIG, LONG]) {
    const canvas = createFakeCanvas();
    const err = await refusal(FramePicture.prepare(item({ fullUrl: url }), { net, canvas }));
    assert.equal(err.code, 'too-big');
    assert.equal(err.message, 'The picture\'s file is bigger than the app takes (32 MB).');
    assert.equal(canvas.log.decoded, 0);
  }
  const canvas = createFakeCanvas();
  const p = await FramePicture.prepare(item({ fullUrl: OK }), { net, canvas });
  assert.equal(p.kind, 'border');
  assert.equal(canvas.log.rendered.length, 1);
  // other refusals keep their own words
  const n404 = netFor({ [BIG]: { status: 404, body: 'gone' } });
  const e404 = await refusal(FramePicture.prepare(item({ fullUrl: BIG }), { net: n404.net, canvas: createFakeCanvas() }));
  assert.equal(e404.message, 'The website answered with error 404.');
});

test('prepare: a header of 7681 x 4320 is refused before the canvas is ever called; 7680 x 4320 is opened', async () => {
  const calls = [];
  const watched = (inner) => ({
    log: inner.log,
    decode: (b) => { calls.push('decode'); return inner.decode(b); },
    render: (...a) => { calls.push('render'); return inner.render(...a); },
    release: (i) => { calls.push('release'); return inner.release(i); }
  });
  for (const [w, h] of [[7681, 4320], [4320, 7681], [65535, 65535]]) {
    const { net } = netFor({ [BIG]: { body: jpegBytes({ width: w, height: h, fill: 1000 }) } });
    const stages = [];
    const err = await refusal(FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas: watched(createFakeCanvas()), onStage: (s) => stages.push(s) }));
    assert.equal(err.code, 'too-big');
    assert.equal(err.message, 'The picture has too many pixels for the TV (' + w + ' x ' + h + ').');
    assert.deepEqual(stages, ['downloading']);
  }
  assert.deepEqual(calls, [], 'the canvas was never called');
  const { net } = netFor({ [BIG]: { body: jpegBytes({ width: 7680, height: 4320, fill: 1000 }) } });
  const canvas = createFakeCanvas();
  const p = await FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas });
  assert.equal(canvas.log.decoded, 1);
  assert.equal(p.kind, 'border');
  assert.equal(canvas.log.rendered[0].plan.scale, 0.5);
  assert.equal(canvas.log.live, 0);
});

test('prepare: a canvas that reports more pixels than the header said is refused and the picture released', async () => {
  const { net } = netFor({ [BIG]: { body: jpegBytes({ width: 3400, height: 2550, fill: 1000 }) } });
  const canvas = createFakeCanvas({ decodeSize: { width: 7681, height: 4320 } });
  const err = await refusal(FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas }));
  assert.equal(err.code, 'too-big');
  assert.equal(err.message, 'The picture has too many pixels for the TV (7681 x 4320).');
  assert.equal(canvas.log.decoded, 1);
  assert.equal(canvas.log.rendered.length, 0, 'it was never drawn');
  assert.equal(canvas.log.released, 1);
  assert.equal(canvas.log.live, 0);
  // exactly at the limit is opened and drawn
  const ok = createFakeCanvas({ decodeSize: { width: 7680, height: 4320 } });
  const p = await FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas: ok });
  assert.equal(p.kind, 'border');
  assert.equal(ok.log.live, 0);
});

test('prepare: a picture download that runs out of time says so in the owner\'s words, and nothing is opened', async () => {
  const fetch = createFakeFetch({ [BIG]: { hang: true } });
  const waits = [];
  // the time limit runs out at once, so the test does not wait 60 seconds
  const net = FrameNet.create({ fetch, setTimeout: (fn, ms) => { waits.push(ms); return setTimeout(fn, 0); }, clearTimeout });
  const canvas = createFakeCanvas();
  const err = await refusal(FramePicture.prepare(item({ fullUrl: BIG }), { net, canvas }));
  assert.ok(waits.includes(FrameConfig.TIMEOUTS.pictureMs), 'the picture time limit is the one used');
  assert.equal(err.code, 'timeout');
  assert.equal(err.message, 'The picture took too long to download (more than 60 seconds).');
  assert.equal(canvas.log.decoded, 0);
});

test('a service picture through FrameNet: 1280 x 1770 is bordered (enlarged 1.22 times) and sent; 1280 x 853 is refused as too small', async () => {
  const COMMONS = ['https:', '', 'upload.wikimedia.org', 'wikipedia', 'commons'].join('/');
  const THUMB_IN = (w, file) => COMMONS + '/thumb/a/ab/' + file + '/' + w + 'px-' + file;
  const SVC = (inner) => 'https://api.framecrop.app/api/image-proxy?url=' + encodeURIComponent(inner);
  const STORE = 'https://framecrop.nyc3.digitaloceanspaces.com/proxy/' + '0'.repeat(32) + '.jpg';
  const TALL = SVC(THUMB_IN(1280, 'Made_Up_Tall.jpg'));
  const WIDE = SVC(THUMB_IN(1280, 'Made_Up_Wide.jpg'));
  const { net, fetch } = netFor({
    [TALL]: { body: jpegBytes({ width: 1280, height: 1770, fill: 5000, seed: 'tall' }), redirected: true, url: STORE },
    [WIDE]: { body: jpegBytes({ width: 1280, height: 853, fill: 5000, seed: 'wide' }), redirected: true, url: STORE.replace('0'.repeat(32), 'a'.repeat(32)) }
  });
  const svcItem = (url, localId) => item({ id: 'framecrop-artist-example-painter/' + localId, localId, collectionId: 'framecrop-artist-example-painter',
    previewUrl: url.replace('1280px-', '500px-'), fullUrl: url, sourceKind: 'framecrop' });
  const canvas = createFakeCanvas();
  const p = await FramePicture.prepare(svcItem(TALL, 'Made_Up_Tall'), { net, canvas, subtle: crypto.webcrypto.subtle });
  assert.equal(p.kind, 'border');
  assert.equal(p.sourceWidth, 1280);
  assert.equal(p.sourceHeight, 1770);
  assert.ok(Math.abs(canvas.log.rendered[0].plan.scale - 2160 / 1770) < 1e-9, 'enlarged about 1.22 times');
  assert.equal(fetch.calls[0].init.redirect, 'follow');
  let err = null;
  try { await FramePicture.prepare(svcItem(WIDE, 'Made_Up_Wide'), { net, canvas }); } catch (e) { err = e; }
  assert.ok(err);
  assert.equal(err.code, 'too-small');
  assert.equal(err.message, 'The picture is too small for the TV (it would need to be enlarged more than 1.5 times).');
  assert.equal(canvas.log.live, 0);
  assert.equal(fetch.calls.length, 2);
});
