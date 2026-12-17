/*
 * app/js/upload.js and app/js/upload-worker.js on their own (ported from the owner's test app):
 * the SHA-256 (WebCrypto and the plain fallback), checkJpeg, the header exactly as the library's
 * json.dumps writes it, and the transfer (sendPicture) over Node sockets and through the real Worker
 * glue (listen) over the scripted SocketsManager. The key is never in a progress line or a result.
 * Nothing leaves 127.0.0.1; the TV's own address is played by 192.0.2.77 (documentation range).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const crypto = require('crypto');
const ArtUpload = require('../app/js/upload.js');
const UploadWorker = require('../app/js/upload-worker.js');
const { createFakeTizen } = require('./helpers/fake-sockets.js');
const { startUploadTls, nodeEnv } = require('./helpers/upload-helpers.js');
const { jpegBytes } = require('./helpers/jpeg-bytes.js');

const OWN_IP = '192.0.2.77';
const KEY = 'made-up-transfer-key-5d1e88b2';
const PICTURE = Buffer.from(jpegBytes({ width: 3840, height: 2160, fill: 219000, seed: 'upload test' }));
const PICTURE_SHA = crypto.createHash('sha256').update(PICTURE).digest('hex');
const SLOW = { timeout: 30000 };

function pictureBuffer() {
  return new Uint8Array(PICTURE).buffer;
}

function uploadMsg(port, extra = {}) {
  return Object.assign({ mode: 'upload', ownIp: OWN_IP, port, secured: true, key: KEY, picture: pictureBuffer(), fileType: 'jpg',
    budgetMs: 10000 }, extra);
}

function upEnv(map, extra = {}, opts = {}) {
  return nodeEnv(map, Object.assign({ sleep: () => Promise.resolve() }, extra), opts);
}

test('SHA-256: the plain version matches Node\'s for every padding edge', async () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65537]) {
    const b = crypto.randomBytes(n);
    assert.equal(ArtUpload.sha256Plain(new Uint8Array(b)), crypto.createHash('sha256').update(b).digest('hex'), n + ' bytes');
  }
  assert.equal(ArtUpload.sha256Plain(new Uint8Array(PICTURE)), PICTURE_SHA);
  assert.equal(await ArtUpload.sha256Hex(PICTURE, null), PICTURE_SHA, 'no WebCrypto: the plain version');
  assert.equal(await ArtUpload.sha256Hex(PICTURE, crypto.webcrypto.subtle), PICTURE_SHA);
  assert.equal(await ArtUpload.sha256Hex(pictureBuffer(), crypto.webcrypto.subtle), PICTURE_SHA, 'an ArrayBuffer too');
});

test('checkJpeg: a JPEG start and 1 to maxBytes bytes', () => {
  assert.deepEqual(ArtUpload.checkJpeg(pictureBuffer(), 16777216), { ok: true, byteLength: PICTURE.length, problem: null });
  assert.equal(ArtUpload.checkJpeg(new Uint8Array(PICTURE), 16777216).ok, true, 'a typed array too');
  assert.equal(ArtUpload.checkJpeg(pictureBuffer()).ok, true, 'the default limit is the app\'s');
  assert.match(ArtUpload.checkJpeg(pictureBuffer(), 1000).problem, /too big/);
  assert.match(ArtUpload.checkJpeg(new ArrayBuffer(0), 1000).problem, /no picture bytes/);
  assert.match(ArtUpload.checkJpeg(new TextEncoder().encode('<html>not a picture').buffer, 1000).problem, /not a JPEG/);
  assert.equal(ArtUpload.checkJpeg(null, 1000).ok, false);
  assert.equal(ArtUpload.checkJpeg('ffd8ff', 1000).ok, false);
});

test('the header is exactly what the library\'s json.dumps writes, and only for a usable key', () => {
  assert.equal(ArtUpload.headerText(219749, 'jpg', KEY),
    '{"num": 0, "total": 1, "fileLength": 219749, "fileName": "dummy", "fileType": "jpg", "secKey": "made-up-transfer-key-5d1e88b2", "version": "0.0.1"}');
  assert.equal(ArtUpload.headerText(10, 'jpg', 'a"b\\c'), '{"num": 0, "total": 1, "fileLength": 10, "fileName": "dummy", "fileType": "jpg", "secKey": "a\\"b\\\\c", "version": "0.0.1"}');
  for (const k of ['', 'line\nbreak', 'café', null, 5, 'x'.repeat(1025)]) {
    assert.throws(() => ArtUpload.headerText(10, 'jpg', k), /key/);
  }
  assert.throws(() => ArtUpload.headerText(10, 'png', KEY));
  assert.throws(() => ArtUpload.headerText(0, 'jpg', KEY));
  assert.deepEqual([...ArtUpload.lengthBytes(0x01020304)], [1, 2, 3, 4]);
  assert.deepEqual([...ArtUpload.lengthBytes(137)], [0, 0, 0, 137]);
});

test('sendPicture over TLS 1.2: length, header, every byte in 64 KiB chunks, then close_notify; no key in the result or the progress', SLOW, async () => {
  let done;
  const arrived = new Promise((r) => { done = r; });
  const server = await startUploadTls({ key: KEY, onDone: done });
  try {
    const progress = [];
    const { env, rec } = upEnv(() => server.port, { progress: (t) => progress.push(t) });
    const out = await UploadWorker.runMessage(env, uploadMsg(53212));
    const got = await arrived;
    const r = out.upload;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.handshakeDone, true);
    assert.equal(r.bytesSent, PICTURE.length);
    assert.equal(r.chunks, Math.ceil(PICTURE.length / 65536));
    assert.equal(r.closedCleanly, true);
    assert.equal(r.sha256First16, PICTURE_SHA.slice(0, 16));
    assert.equal(got.keyOk, true);
    assert.equal(got.lengthOk, true);
    assert.equal(got.sha256, PICTURE_SHA);
    assert.deepEqual(rec.opened, [OWN_IP + ':53212']);
    assert.equal(rec.closed, 1);
    assert.ok(!JSON.stringify(r).includes(KEY), 'the key is in the result');
    assert.ok(!progress.join('\n').includes(KEY), 'the key is in a progress line');
    assert.ok(!progress.join('\n').includes(OWN_IP));
  } finally {
    await server.close();
  }
});

test('sendPicture over loopback (the reply named 127.0.0.1) works the same way', SLOW, async () => {
  let done;
  const arrived = new Promise((r) => { done = r; });
  const server = await startUploadTls({ key: KEY, onDone: done });
  try {
    const { env, rec } = upEnv(() => server.port);
    const out = await UploadWorker.runMessage(env, uploadMsg(server.port, { ownIp: '127.0.0.1' }));
    const got = await arrived;
    assert.equal(out.upload.ok, true, JSON.stringify(out.upload));
    assert.equal(got.complete, true);
    assert.deepEqual(rec.opened, ['127.0.0.1:' + server.port]);
  } finally {
    await server.close();
  }
});

test('sendPicture plain (secured false): no TLS, no wait, the stream is exactly length + header + picture', SLOW, async () => {
  const chunks = [];
  let closed;
  const ended = new Promise((r) => { closed = r; });
  const plain = net.createServer((s) => {
    s.on('data', (d) => chunks.push(d));
    s.on('close', () => closed());
  });
  const port = await new Promise((resolve) => plain.listen(0, '127.0.0.1', () => resolve(plain.address().port)));
  try {
    const slept = [];
    const { env } = upEnv(() => port, { sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
    const out = await UploadWorker.runMessage(env, uploadMsg(53212, { secured: false }));
    await ended;
    assert.equal(out.upload.ok, true, JSON.stringify(out.upload));
    assert.equal(out.upload.handshakeDone, false);
    assert.deepEqual(slept, []);
    const all = Buffer.concat(chunks);
    const header = Buffer.from(ArtUpload.headerText(PICTURE.length, 'jpg', KEY), 'latin1');
    assert.equal(all.readUInt32BE(0), header.length);
    assert.ok(all.subarray(4, 4 + header.length).equals(header));
    assert.ok(all.subarray(4 + header.length).equals(PICTURE));
  } finally {
    await new Promise((r) => plain.close(r));
  }
});

test('a secured transfer waits 1 s before connecting, as the library does', SLOW, async () => {
  const server = await startUploadTls({ key: KEY });
  try {
    const slept = [];
    const { env } = upEnv(() => server.port, { sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
    const out = await UploadWorker.runMessage(env, uploadMsg(53212));
    assert.equal(out.upload.ok, true);
    assert.deepEqual(slept, [1000]);
  } finally {
    await server.close();
  }
});

test('sendPicture refuses what the page could never send, before anything is opened', async () => {
  const homeIp = [10, 0, 0, 3].join('.');
  for (const extra of [{ ownIp: '203.0.113.9' }, { ownIp: 'tv.local' }, { port: 443 }, { port: 70000 }, { secured: 'yes' },
    { key: '' }, { key: null }, { key: 'bad\nkey' }, { picture: null }, { picture: new ArrayBuffer(0) }, { fileType: 'png' }]) {
    const { env, rec } = upEnv(() => 1);
    const out = await UploadWorker.runMessage(env, uploadMsg(53212, extra));
    assert.equal(out.upload.failedAt, 'start', JSON.stringify(Object.keys(extra)));
    assert.equal(out.upload.opened, false);
    assert.deepEqual(rec.opened, []);
    assert.ok(!JSON.stringify(out.upload).includes('bad\nkey'));
  }
  // a home network address passes the message check (it may be the TV's own address); the guarded
  // open then decides, and refuses it when it is not the address the page passed
  const { env: env0, rec: rec0 } = upEnv(() => 1);
  const wrongOwn = Object.assign({}, env0, { open: (host, port, allowed, ms) => env0.open(host, port, { ownIp: OWN_IP, transferPort: port }, ms) });
  const out0 = await UploadWorker.runMessage(wrongOwn, uploadMsg(53212, { ownIp: homeIp }));
  assert.equal(out0.upload.failedAt, 'start');
  assert.deepEqual(rec0.opened, []);
  // the guarded open's own check still applies: a port the reply did not name is refused there
  const { env, rec } = upEnv(() => 1);
  const wrong = Object.assign({}, env, { open: (host, port, allowed, ms) => env.open(host, port + 1, allowed, ms) });
  const out = await UploadWorker.runMessage(wrong, uploadMsg(53212));
  assert.equal(out.upload.failedAt, 'start');
  assert.match(out.upload.reason, /refused: the port/);
  assert.deepEqual(rec.opened, []);
});

test('only an upload message does anything: any other mode gives a failed result and opens nothing', async () => {
  for (const mode of [undefined, 'read', 'thumbnail', 'UPLOAD']) {
    const { env, rec } = upEnv(() => 1);
    const out = await UploadWorker.runMessage(env, uploadMsg(53212, { mode }));
    assert.equal(out.upload.ok, false);
    assert.equal(out.upload.failedAt, 'start');
    assert.match(out.upload.reason, /nothing was sent/);
    assert.deepEqual(rec.opened, []);
  }
  const out = await UploadWorker.runMessage({}, null);
  assert.equal(out.upload.ok, false);
});

test('every write has its own time-out: a write that never finishes stops the transfer inside the budget', SLOW, async () => {
  const env = {
    open: async () => ({ read: () => new Promise(() => {}), write: () => new Promise(() => {}), sealWrites() {}, close() { env.closed = true; } }),
    sleep: () => Promise.resolve(),
    limits: { writeMs: 300 }
  };
  const started = Date.now();
  const r = await UploadWorker.runMessage(env, uploadMsg(53212, { secured: false }));
  assert.equal(r.upload.failedAt, 'header');
  assert.equal(r.upload.errno, 'timeout');
  assert.equal(r.upload.bytesSent, 0);
  assert.ok(Date.now() - started < 2000);
  assert.equal(env.closed, true);
  let writes = 0;
  const env2 = Object.assign({}, env, {
    open: async () => ({ write: () => { writes += 1; return writes > 4 ? new Promise(() => {}) : Promise.resolve(); }, read() {}, sealWrites() {}, close() {} })
  });
  const r2 = await UploadWorker.runMessage(env2, uploadMsg(53212, { secured: false }));
  assert.equal(r2.upload.failedAt, 'picture');
  assert.equal(r2.upload.bytesSent, 2 * 65536, 'two chunks went out after the length and the header');
});

test('the transfer dropping half way fails at the picture, with the bytes sent so far', SLOW, async () => {
  const server = await startUploadTls({ key: KEY });
  try {
    const { env } = upEnv(() => server.port, {}, { failWritesAfter: 100000 });
    const out = await UploadWorker.runMessage(env, uploadMsg(53212));
    assert.equal(out.upload.ok, false);
    assert.equal(out.upload.failedAt, 'picture');
    assert.ok(out.upload.bytesSent > 0 && out.upload.bytesSent < PICTURE.length);
  } finally {
    await server.close();
  }
});

function runGlue(f, msg) {
  const posted = [];
  let done;
  const finished = new Promise((r) => { done = r; });
  const scope = { tizentvwasm: f.W, crypto: crypto.webcrypto, postMessage: (m) => { posted.push(m); if (m.type === 'result') { done(); } } };
  UploadWorker.listen(scope);
  scope.onmessage({ data: msg });
  // a second message is ignored: one Worker, one run
  scope.onmessage({ data: msg });
  return finished.then(() => posted);
}

test('the real Worker glue (listen) with an upload message over the scripted SocketsManager, with partial sends', SLOW, async () => {
  const f = createFakeTizen({ connect: 'now', sendCaps: [3, 100, 7000, 1] });
  const posted = await runGlue(f, uploadMsg(53212, { secured: false, budgetMs: 8000 }));
  const r = posted.find((m) => m.type === 'result').result.upload;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.bytesSent, PICTURE.length);
  assert.equal(posted.filter((m) => m.type === 'result').length, 1);
  assert.equal(f.created(), 1);
  assert.ok(f.allClosed());
  assert.deepEqual(f.sockets.get(0).address, { family: 'af_inet', bytes: [192, 0, 2, 77], port: 53212 });
  const sent = f.sentBytes(0);
  const header = Buffer.from(ArtUpload.headerText(PICTURE.length, 'jpg', KEY), 'latin1');
  assert.equal(sent.readUInt32BE(0), header.length);
  assert.ok(sent.subarray(4, 4 + header.length).equals(header));
  assert.ok(sent.subarray(4 + header.length).equals(PICTURE));
  assert.ok(posted.filter((m) => m.type === 'progress').every((m) => !m.text.includes(KEY) && !m.text.includes(OWN_IP)));
  assert.ok(!JSON.stringify(posted).includes(KEY));
  // an address that is not loopback or a TV address, or a port below 1024, never creates a socket
  for (const extra of [{ ownIp: '203.0.113.9' }, { port: 8001 - 7001 }]) {
    const g = createFakeTizen({ connect: 'now' });
    const p2 = await runGlue(g, uploadMsg(53212, Object.assign({ secured: false }, extra)));
    assert.equal(g.created(), 0);
    assert.equal(p2.find((m) => m.type === 'result').result.upload.failedAt, 'start');
  }
});
