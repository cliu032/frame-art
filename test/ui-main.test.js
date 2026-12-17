/*
 * The whole app wired by app/js/main.js, under Node, with fakes only:
 *   - a fake TV (art channel on 127.0.0.1, test/helpers/fake-tv.js) with its receiving side for
 *     the upload (a local TLS server) and the upload Worker run in process;
 *   - a local http server on 127.0.0.1 playing GitHub, the museum picture host, the art website and
 *     its picture host, all with made-up content (test/helpers/sources-fake-net.js);
 *   - a fake canvas, a documents folder in memory, the fake page (test/helpers/fake-dom.js).
 * The keys are pressed as the remote would, and the tests read the screen and the fake TV's log.
 * Nothing here reaches beyond 127.0.0.1.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const FrameMain = require('../app/js/main.js');
const FrameRecord = require('../app/js/record.js');
const FrameConfig = require('../app/js/config.js');
const { createFakeTv, UPLOAD } = require('./helpers/fake-tv.js');
const { startUploadTls, startWorkerStub } = require('./helpers/upload-helpers.js');
const { startFakeWeb } = require('./helpers/sources-fake-net.js');
const { createFakeCanvas } = require('./helpers/fake-canvas.js');
const { jpegBytes } = require('./helpers/jpeg-bytes.js');
const { createFakeDocument, byClass, textOf } = require('./helpers/fake-dom.js');

const SLOW = { timeout: 60000 };
const OWN_IP = '192.0.2.40';
const KEY = 'made-up-key-for-the-screens-test';
const FAST = { artOpenMs: 2000, artConnectMs: 2000, readyGraceMs: 30, artReadMs: 400, artListMs: 400, uploadReplyMs: 500, imageAddedMs: 1500,
  workerBaseMs: 8000, workerPerMbMs: 1000, workerMaxMs: 15000 };
const CODES = { left: 37, up: 38, right: 39, down: 40, enter: 13, back: 10009 };
const MAIN = FrameConfig.RECORD_PATHS.main;

const hostOf = (group, purpose) => FrameConfig.HOST_RULES.filter((r) => r.group === group && r.purposes.includes(purpose))[0].host;
const LISTS = FrameConfig.LIST_BASE;
const MUSEUM = 'https://' + hostOf('cleveland', 'picture') + '/';
const PAGE = 'https://' + hostOf('framecrop', 'page') + '/artists/example-painter';
const CROP_PICS = 'https://' + hostOf('framecrop', 'picture') + '/';
const sha = (b) => crypto.createHash('sha256').update(Buffer.from(b)).digest('hex');

// ------------------------------------------------------------------ made-up content

// Five pictures in the small list (picture 4 needs fitting on the canvas), 24 in the big one.
const PICS = Array.from({ length: 24 }, (_, i) => (i === 4
  ? jpegBytes({ width: 3400, height: 2550, fill: 30000, seed: 'screens picture ' + i })
  : jpegBytes({ width: 3840, height: 2160, fill: 20000 + i * 500, seed: 'screens picture ' + i })));
const PREVIEW = (i) => jpegBytes({ width: 900, height: 506, fill: 1500, seed: 'screens preview ' + i });

function listItem(prefix, i) {
  const n = String(i).padStart(3, '0');
  return {
    id: prefix + '-' + n,
    title: 'A Made-Up Picture ' + (i + 1),
    artist: 'Example Painter',
    licence: 'CC0',
    previewUrl: MUSEUM + prefix + '/' + n + '_web.jpg',
    fullUrl: MUSEUM + prefix + '/' + n + '_print.jpg',
    fullWidth: i === 4 ? 3400 : 3840,
    fullHeight: i === 4 ? 2550 : 2160,
    fit: 'border'
  };
}

function list(id, title, prefix, n) {
  return { format: 'frame-art-list', version: 1, id, title, source: 'Made-up museum', licence: 'CC0', items: Array.from({ length: n }, (_, i) => listItem(prefix, i)) };
}

const SMALL = list('made-up-museum', 'Example Painter', 'small', 5);
const BIG = list('made-up-big', 'Many Made-Up Pictures', 'big', 24);
const INDEX = {
  format: 'frame-art-index',
  version: 1,
  collections: [
    { id: 'made-up-museum', kind: 'list', title: 'Example Painter', subtitle: 'Made-up museum', file: 'made-up-museum.json', count: 5 },
    { id: 'made-up-big', kind: 'list', title: 'Many Made-Up Pictures', subtitle: 'Made-up museum', file: 'made-up-big.json', count: 24 },
    { id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter', subtitle: 'Frame Crop, read live', artist: 'example-painter' }
  ]
};
// The copy "in the app" for these tests: only the small list, with its own title.
const BUNDLED = {
  index: { format: 'frame-art-index', version: 1, collections: [Object.assign({}, INDEX.collections[0], { title: 'Example Painter (copy in the app)' })] },
  lists: { 'made-up-museum.json': Object.assign({}, SMALL, { title: 'Example Painter (copy in the app)' }) }
};

// A made-up Frame Crop artist page: three pictures in its ld+json list.
const CROP_NAMES = ['Made_Up_Morning', 'Made_Up_Noon', 'Made_Up_Evening'];
const CROP_FULL = jpegBytes({ width: 3840, height: 2160, fill: 25000, seed: 'screens crop full' });
function cropPage() {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: CROP_NAMES.map((name, i) => ({
        '@type': 'ListItem', position: i + 1,
        item: { '@type': 'ImageObject', name: name.replace(/_/g, ' '), contentUrl: CROP_PICS + 'full/example-painter/' + name + '.jpg', thumbnailUrl: CROP_PICS + 'thumb/example-painter/' + name + '.jpg' }
      }))
    }
  };
  return '<!doctype html><html><head><title>Made-up page</title><script type="application/ld+json">' + JSON.stringify(ld) + '</script></head><body><p>Made up.</p></body></html>';
}

// ------------------------------------------------------------------ the world

// A fetch for FrameNet that sends each allowed https address to the local server instead, and
// notes when each request started and ended.
function bridgeFetch(web, log) {
  return async function (url, init) {
    const entry = { url, start: Date.now(), end: null, status: null };
    log.push(entry);
    try {
      const res = await fetch(web.toLocal(url), { method: 'GET', redirect: 'error', signal: init && init.signal });
      const buf = await res.arrayBuffer();
      entry.end = Date.now();
      entry.status = res.status;
      return { status: res.status, url, redirected: false, type: 'basic', headers: res.headers, body: null, arrayBuffer: async () => buf };
    } catch (e) {
      entry.end = Date.now();
      throw e;
    }
  };
}

async function makeWorld(opts = {}) {
  const web = await startFakeWeb();
  if (opts.github !== false) {
    web.set(LISTS + 'index.json', { body: INDEX });
    web.set(LISTS + 'made-up-museum.json', { body: SMALL });
    web.set(LISTS + 'made-up-big.json', { body: BIG });
  }
  SMALL.items.forEach((it, i) => {
    web.set(it.previewUrl, { body: Buffer.from(PREVIEW(i)), type: 'image/jpeg' });
    web.set(it.fullUrl, { body: Buffer.from(PICS[i]), type: 'image/jpeg' });
  });
  BIG.items.forEach((it, i) => {
    web.set(it.previewUrl, { body: Buffer.from(PREVIEW(100 + i)), type: 'image/jpeg' });
    web.set(it.fullUrl, { body: Buffer.from(PICS[i]), type: 'image/jpeg' });
  });
  web.set(PAGE, { body: cropPage(), type: 'text/html' });
  CROP_NAMES.forEach((name, i) => {
    web.set(CROP_PICS + 'thumb/example-painter/' + name + '.jpg', { body: Buffer.from(PREVIEW(200 + i)), type: 'image/jpeg' });
    web.set(CROP_PICS + 'full/example-painter/' + name + '.jpg', { body: Buffer.from(CROP_FULL), type: 'image/jpeg' });
  });

  const ref = {};
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => ref.tv.pictureArrived(rec.complete) });
  const scene = Object.assign({}, opts.scene || {});
  scene.upload = Object.assign({ connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } }, scene.upload || {});
  const tv = createFakeTv(scene);
  ref.tv = tv;
  await tv.start();
  const store = opts.store || FrameRecord.memoryStore();
  const world = { web, tls, tv, store, apps: [], fetchLog: [], exits: 0 };
  world.start = (more = {}) => startApp(world, Object.assign({ seed: opts.seed, bundled: opts.bundled }, more));
  world.close = async () => {
    world.apps.forEach((a) => a.app.stop());
    await tv.stop();
    await tls.close();
    await web.close();
  };
  return world;
}

// The app's clock for keys and screen changes. It moves only when a test moves it: press() moves it
// on as a person's separate presses would be (well apart, with the key coming up in between).
function startApp(world, opts) {
  const doc = createFakeDocument();
  const worker = startWorkerStub(() => world.tls.port, { extra: { sleep: () => Promise.resolve() } });
  const writes = [];
  const store = world.store;
  const clock = { t: 1000000 };
  const more = {};
  if (typeof opts.confirmSettleMs === 'number') { more.confirmSettleMs = opts.confirmSettleMs; }
  if (opts.timeouts) { more.timeouts = Object.assign({}, FAST, opts.timeouts); }
  const app = FrameMain.createApp(Object.assign({
    document: doc,
    WebSocket,
    fetch: bridgeFetch(world.web, world.fetchLog),
    AbortController,
    setTimeout,
    clearTimeout,
    store: { exists: (p) => store.exists(p), read: (p) => store.read(p), write: (p, t) => { writes.push(p); return store.write(p, t); } },
    seed: opts.seed || null,
    bundled: opts.bundled || BUNDLED,
    canvas: createFakeCanvas(),
    startWorker: worker,
    probe: async () => ({ ownIp: OWN_IP, ownIpSource: 'made up', facts: {}, rawSocket: { main: null, worker: { tizentvwasm: true, socketsManager: true }, workerError: null }, lines: [] }),
    subtle: crypto.webcrypto.subtle,
    URL,
    Blob,
    artUrl: world.tv.artUrl(),
    timeouts: FAST,
    limits: { pauseBetweenUploadsMs: 10 },
    settleMs: 0,
    now: () => clock.t,
    exit: () => { world.exits += 1; }
  }, more));
  const ui = makeUi(app, doc, world, clock);
  ui.writes = writes;
  ui.worker = worker;
  world.apps.push(ui);
  app.start();
  return ui;
}

// ------------------------------------------------------------------ pressing keys and reading the screen

async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) { return v; }
    if (Date.now() > end) { throw new Error('waited too long for: ' + what); }
    await new Promise((r) => setTimeout(r, 5));
  }
}

function makeUi(app, doc, world, clock) {
  const st = () => app.getState();
  const ui = {
    app, doc,
    st,
    clock,
    press(...names) {
      for (const n of names) {
        clock.t += 2000;
        assert.equal(app.keyDown(CODES[n], false), true);
        clock.t += 100;
        app.keyUp(CODES[n]);
      }
    },
    text: () => textOf(doc.getElementById('app')),
    tiles: () => byClass(doc.getElementById('app'), 'tile'),
    async homeReady(link = 'ok') {
      await until('home loaded and the link ' + link, () => !st().home.loading && st().status.link === link);
    },
    async open(id) {
      const at = st().home.entries.findIndex((e) => e.id === id);
      assert.ok(at >= 0, 'no collection ' + id);
      while (st().home.focus < at) { ui.press('down'); }
      while (st().home.focus > at) { ui.press('up'); }
      ui.press('enter');
      await until('collection ' + id + ' loaded', () => st().collection && st().collection.id === id && !st().collection.loading);
    },
    focus() {
      const f = st().collection.focus;
      return f.area === 'add' ? 'add' : f.index;
    },
    moveTo(index) {
      if (ui.focus() === 'add') { ui.press('up'); }
      const row = Math.floor(index / 6);
      const col = index % 6;
      while (Math.floor(ui.focus() / 6) > row) { ui.press('up'); }
      while (Math.floor(ui.focus() / 6) < row) { ui.press('down'); }
      while (ui.focus() % 6 < col) { ui.press('right'); }
      while (ui.focus() % 6 > col) { ui.press('left'); }
      assert.equal(ui.focus(), index);
    },
    tick(...indexes) {
      for (const i of indexes) {
        ui.moveTo(i);
        ui.press('enter');
      }
    },
    toAdd() {
      while (ui.focus() !== 'add') { ui.press('down'); }
    },
    async toConfirm() {
      ui.toAdd();
      ui.press('enter');
      await until('the Confirm screen', () => st().screen === 'confirm' || (st().collection && !st().collection.preparing && st().collection.notice));
    },
    async toDone() {
      await until('the batch to finish', () => st().screen === 'progress' && st().progress.done, 30000);
    },
    async previewsIn() {
      await until('previews on screen', () => {
        const tiles = ui.tiles();
        return tiles.length > 0 && tiles.every((t) => byClass(t, 'pic')[0].textContent !== 'Loading…');
      }, 20000);
    }
  };
  return ui;
}

const uploads = (w) => w.tv.record.uploadRequests.length;
const pictureFetches = (w) => w.fetchLog.filter((f) => /_print\.jpg$|\/full\//.test(f.url));
const states = (ui) => ui.st().progress.rows.map((r) => r.state);

// Nothing on the screen ever shows an address, an id, a key or a token.
function screenIsClean(ui) {
  const t = ui.text();
  for (const bad of ['http', '127.0.0.1', OWN_IP, KEY, 'MY_F', 'SAM-S', 'made-up-museum/', 'made-up-big/', 'framecrop-example-painter/', 'token']) {
    assert.ok(!t.includes(bad), 'the screen shows ' + bad + ':\n' + t);
  }
}

async function withWorld(opts, fn) {
  const w = await makeWorld(opts);
  try {
    return await fn(w);
  } finally {
    await w.close();
  }
}

// ------------------------------------------------------------------ the tests

test('(a) happy path: three pictures from a list added after one confirm press, recorded, greyed afterwards', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    assert.match(ui.text(), /Connecting to the TV/, 'Home at once, connecting');
    await ui.homeReady();
    assert.match(ui.text(), /TV link: working · My Photos: 3 pictures · Free space: about 2\.1 GB/);
    assert.match(ui.text(), /Lists from GitHub\./);
    await ui.open('made-up-museum');
    await ui.previewsIn();
    const imgs = ui.tiles().map((t) => byClass(t, 'preview')[0]).filter(Boolean);
    assert.equal(imgs.length, 5);
    assert.ok(imgs.every((img) => img.src.startsWith('blob:')), 'previews only from blob: addresses');
    ui.tick(0, 2, 4);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    assert.match(ui.text(), /^Add these 3 pictures to My Photos\?$/m);
    assert.match(ui.text(), /^About 14 MB in all \(an estimate\)\.$/m);
    assert.deepEqual(ui.st().confirm.rows.map((r) => r.title), ['A Made-Up Picture 1', 'A Made-Up Picture 3', 'A Made-Up Picture 5']);
    assert.equal(uploads(w), 0, 'nothing sent before the confirm press');
    assert.equal(pictureFetches(w).length, 0, 'nothing even downloaded before the confirm press');
    ui.press('enter');
    assert.equal(ui.st().screen, 'progress');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'added', 'added']);
    assert.match(ui.text(), /^✓ Added$/m);
    assert.equal(ui.st().progress.line, '3 added.');
    assert.equal(uploads(w), 3);
    assert.equal(ui.app.effectsLog.filter((e) => e.type === 'confirm-batch').length, 1);
    // what arrived on the TV is what the record says was sent
    const got = w.tls.got.received.map((r) => r.sha256);
    assert.equal(got[0], sha(PICS[0]), 'a 3840 x 2160 JPEG goes through untouched');
    const rec = JSON.parse(w.store.read(MAIN));
    assert.deepEqual(rec.entries.map((e) => e.sha256), got);
    assert.ok(rec.entries.every((e) => e.state === 'on-tv' && /^MY_F1\d\d$/.test(e.contentId)));
    assert.deepEqual(rec.entries.map((e) => e.sourceUrl), [SMALL.items[0].fullUrl, SMALL.items[2].fullUrl, SMALL.items[4].fullUrl]);
    assert.ok(ui.writes.filter((p) => p === MAIN).length >= 3, 'saved after every added picture');
    screenIsClean(ui);
    ui.press('enter');
    assert.equal(ui.st().screen, 'collection');
    await until('the grid greys what was added', () => ui.tiles().filter((t) => t.classList.contains('on-tv')).length === 3);
    assert.deepEqual(ui.tiles().map((t) => t.classList.contains('on-tv')), [true, false, true, false, true]);
    await until('the status line', () => ui.st().status.myPhotos === 6);
    ui.moveTo(2);
    ui.press('enter');
    assert.equal(ui.st().collection.notice, 'Already on the TV.');
    assert.deepEqual(ui.st().collection.ticked, {});
    screenIsClean(ui);
  });
});

test('(b) nothing is sent before the confirm press, and nothing when Back is pressed on Confirm', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(1, 3);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    assert.equal(uploads(w), 0);
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    assert.deepEqual(ui.st().collection.ticked, { 'made-up-museum/small-001': true, 'made-up-museum/small-003': true }, 'the ticks are kept');
    assert.ok(ui.app.effectsLog.some((e) => e.type === 'cancel-batch'));
    // Back on Confirm again, then leave the collection: still nothing
    await ui.toConfirm();
    ui.press('back', 'back');
    assert.equal(ui.st().screen, 'home');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0);
    assert.equal(ui.app.effectsLog.filter((e) => e.type === 'confirm-batch').length, 0);
    const uploadFrames = w.tv.record.requests.filter((r) => r.request === UPLOAD);
    assert.deepEqual(uploadFrames, []);
    assert.ok(w.tv.record.requests.every((r) => ['api_version', 'get_api_version', 'get_content_list', 'get_myphoto_available_memory'].includes(r.request)), 'only reads went to the TV');
  });
});

test('(c) a twenty-first tick is refused with a short message; only the rows on screen get previews', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-big');
    await ui.previewsIn();
    const asked = w.fetchLog.filter((f) => f.url.endsWith('_web.jpg') && f.url.includes('/big/'));
    assert.equal(asked.length, 18, 'three rows of six');
    ui.tick(...Array.from({ length: 20 }, (_, i) => i));
    assert.equal(Object.keys(ui.st().collection.ticked).length, 20);
    assert.equal(ui.st().collection.notice, null);
    ui.tick(20);
    assert.equal(Object.keys(ui.st().collection.ticked).length, 20);
    assert.equal(ui.st().collection.ticked['made-up-big/big-020'], undefined);
    assert.match(ui.text(), /At most 20 pictures in one go\./);
    await ui.previewsIn();
    assert.equal(w.fetchLog.filter((f) => f.url.endsWith('_web.jpg') && f.url.includes('/big/')).length, 24, 'the scrolled-in rows got theirs');
    assert.equal(uploads(w), 0);
  });
});

test('(d) a picture already in the record cannot be ticked; a duplicate found by SHA-256 after preparing is skipped', SLOW, async () => {
  const store = FrameRecord.memoryStore({
    [MAIN]: JSON.stringify({
      format: 'frame-art-record', version: 1, updatedAt: '2026-12-17T10:00:00.000Z', seedsMerged: [],
      entries: [{ sha256: sha('made-up earlier picture'), contentId: 'MY_F0001', sourceUrl: SMALL.items[0].fullUrl, title: 'A Made-Up Picture 1',
        collectionId: 'made-up-museum', itemId: 'made-up-museum/small-000', bytes: 1000, state: 'on-tv', addedAt: '2026-12-17T09:00:00.000Z', from: 'app' }]
    })
  });
  // the seed from the Mac knows picture 2 by its fingerprint only (no address)
  const seed = { format: 'frame-art-seed', version: 1, seedId: 'seed-made-up', entries: [{ sha256: sha(PICS[1]), contentId: 'MY_F0002', title: 'Sent from the Mac', sourceUrl: null, bytes: PICS[1].length, state: 'on-tv' }] };
  await withWorld({ store, seed }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    assert.ok(ui.tiles()[0].classList.contains('on-tv'));
    assert.equal(byClass(ui.tiles()[0], 'mark')[0].textContent, 'On the TV');
    ui.tick(0);
    assert.deepEqual(ui.st().collection.ticked, {});
    assert.equal(ui.st().collection.notice, 'Already on the TV.');
    assert.ok(!ui.tiles()[1].classList.contains('on-tv'), 'known only by fingerprint, so tickable');
    ui.tick(1, 3);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['skipped-already-on-tv', 'added']);
    assert.equal(ui.st().progress.rows[0].words, 'Not sent: already on the TV');
    assert.equal(uploads(w), 1);
    const rec = JSON.parse(w.store.read(MAIN));
    assert.deepEqual(rec.seedsMerged, ['seed-made-up'], 'the seed is merged once');
    assert.equal(rec.entries.length, 3);
  });
});

test('(e) an unclear TV answer stops the batch; later pictures are not started', SLOW, async () => {
  // the second picture is sent in full, but the TV never says it was added
  await withWorld({ scene: { upload: { perRequest: [{}, { imageAdded: false, completion: false }] } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1, 2);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'sent-not-confirmed', 'not-started']);
    assert.equal(ui.st().progress.rows[1].words, 'Maybe added: the TV did not confirm the picture. Check My Photos by hand.');
    assert.match(ui.text(), /^Maybe added: the TV did not confirm the picture\. Check My Photos by hand\.$/m, 'the whole reason is on the row');
    assert.match(ui.st().progress.rows[2].words, /^Not started: /);
    assert.match(ui.st().progress.line, /Check My Photos by hand/);
    assert.equal(uploads(w), 2, 'nothing further was sent');
    screenIsClean(ui);
    ui.press('enter');
    assert.match(ui.st().collection.notice, /Check My Photos by hand/, 'the summary stays readable on the collection');
    assert.match(ui.text(), /Check My Photos by hand/);
    await until('marks', () => ui.tiles().filter((t) => t.classList.contains('on-tv')).length === 1);
    assert.ok(ui.tiles()[1].classList.contains('maybe'));
    assert.equal(byClass(ui.tiles()[1], 'mark')[0].textContent, 'May be on the TV');
  });
});

test('(e2) a picture that cannot have reached the TV: the row says Not added with the reason, the batch stops, nothing is recorded for it', SLOW, async () => {
  await withWorld({ scene: { upload: { perRequest: [{}, { mode: 'silent' }] } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1, 2);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'not-added', 'not-started']);
    assert.equal(ui.st().progress.rows[1].words, 'Not added: the TV did not answer the request.');
    assert.match(ui.st().progress.line, /^Stopped: a picture could not be sent to the TV\./);
    assert.equal(uploads(w), 2, 'nothing was sent again');
    const rec = JSON.parse(w.store.read(MAIN));
    assert.deepEqual(rec.entries.map((e) => e.itemId), ['made-up-museum/small-000'], 'only the added picture is recorded');
    screenIsClean(ui);
    ui.press('enter');
    await until('marks', () => ui.tiles().filter((t) => t.classList.contains('on-tv')).length === 1);
    assert.ok(!ui.tiles()[1].classList.contains('maybe'), 'not marked as maybe on the TV');
  });
});

test('(f) Back during a batch stops before the next picture; the one in flight finishes', SLOW, async () => {
  const ref = {};
  const scene = {
    onFrame: (conn, text) => {
      // the moment the first picture's request reaches the TV, the owner presses Back
      if (text.includes(UPLOAD) && !ref.pressed) {
        ref.pressed = true;
        ref.ui.press('back');
      }
    }
  };
  await withWorld({ scene }, async (w) => {
    const ui = w.start();
    ref.ui = ui;
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1, 2);
    await ui.toConfirm();
    ui.press('enter');
    await until('stopping', () => ui.st().progress.stopping || ui.st().progress.done);
    assert.match(ui.text(), /Stopping after this picture\./);
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'not-started', 'not-started']);
    assert.equal(ui.st().progress.rows[1].words, 'Not started: you stopped the batch');
    assert.match(ui.st().progress.line, /^Stopped after you pressed Back\./);
    assert.equal(uploads(w), 1);
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
  });
});

test('(g) TV link down at start: browsing works, adding is off, Check connection says which step failed', SLOW, async () => {
  await withWorld({ scene: { art: { mode: 'refuseOpen' } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady('down');
    assert.match(ui.text(), /TV link: not working\. Open Check connection\./);
    assert.match(ui.text(), /The TV link could not be opened\./);
    await ui.open('made-up-museum');
    await ui.previewsIn();
    assert.equal(ui.tiles().filter((t) => byClass(t, 'preview').length).length, 5, 'previews still come');
    assert.match(ui.text(), /Adding is off: the TV link is not working\./);
    ui.tick(0);
    ui.toAdd();
    ui.press('enter');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.notice, 'The TV link is not working. Go back and open Check connection.');
    assert.ok(!ui.app.effectsLog.some((e) => e.type === 'prepare-confirm'));
    ui.press('back');
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    ui.press('enter');
    assert.equal(ui.st().screen, 'check');
    await until('the checks', () => ui.st().check && !ui.st().check.running, 30000);
    const rows = ui.st().check.rows;
    assert.deepEqual(rows.map((r) => r.id), ['tv-link', 'art-api', 'my-photos', 'free-space', 'own-address', 'upload-helper', 'record', 'lists', 'museum-pictures', 'frame-crop']);
    const link = rows[0];
    assert.equal(link.status, 'fail');
    assert.match(link.detail, /could not be opened/);
    assert.equal(rows.find((r) => r.id === 'lists').detail, 'Read from GitHub.');
    assert.equal(rows.find((r) => r.id === 'museum-pictures').status, 'pass');
    assert.equal(rows.find((r) => r.id === 'frame-crop').detail, 'Read only when you open that collection.');
    assert.ok(!w.fetchLog.some((f) => f.url.startsWith('https://' + hostOf('framecrop', 'page')) || f.url.startsWith(CROP_PICS)),
      'Check connection sent nothing to the Frame Crop website');
    assert.match(ui.text(), /^Problem$/m);
    screenIsClean(ui);
    assert.equal(uploads(w), 0);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    ui.press('back');
    assert.equal(w.exits, 1, 'Back on Home leaves the app');
  });
});

test('(h) GitHub unreachable: the lists in the app are used, and Home says so', SLOW, async () => {
  await withWorld({ github: false }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    assert.match(ui.text(), /Lists from the copy in the app \(GitHub could not be read\)\./);
    assert.ok(w.fetchLog.some((f) => f.url === LISTS + 'index.json' && f.status === 404), 'GitHub was asked first');
    assert.deepEqual(ui.st().home.entries.map((e) => e.title), ['Example Painter (copy in the app)']);
    await ui.open('made-up-museum');
    assert.equal(ui.st().collection.items.length, 5);
    assert.match(ui.text(), /GitHub could not be read/);
    ui.tick(3);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
  });
});

test('(i) a Frame Crop collection is read live, previews arrive spaced, the grid stays usable, one picture is added', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    const at = ui.st().home.entries.findIndex((e) => e.id === 'framecrop-example-painter');
    while (ui.st().home.focus < at) { ui.press('down'); }
    ui.press('enter');
    assert.match(ui.text(), /Reading the Frame Crop page/);
    await until('the page read', () => ui.st().collection && !ui.st().collection.loading);
    assert.deepEqual(ui.st().collection.items.map((i) => i.title), ['Made Up Morning', 'Made Up Noon', 'Made Up Evening']);
    assert.match(ui.text(), /Loading…/, 'placeholders first');
    ui.press('right');
    assert.equal(ui.focus(), 1, 'the grid is usable while the previews come');
    ui.press('left');
    await ui.previewsIn();
    const crop = w.fetchLog.filter((f) => f.url.startsWith('https://' + hostOf('framecrop', 'page')) || f.url.startsWith(CROP_PICS));
    assert.equal(crop.length, 4, 'the page and three previews');
    for (let i = 1; i < crop.length; i += 1) {
      assert.ok(crop[i].start >= crop[i - 1].end + 995, 'one at a time, a second apart: ' + (crop[i].start - crop[i - 1].end) + ' ms');
    }
    ui.tick(0);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    assert.equal(uploads(w), 1);
    const full = w.fetchLog.filter((f) => f.url.includes('/full/'));
    assert.equal(full.length, 1);
    const rec = JSON.parse(w.store.read(MAIN));
    assert.equal(rec.entries[0].sourceUrl, CROP_PICS + 'full/example-painter/Made_Up_Morning.jpg');
    screenIsClean(ui);
  });
});

test('(j) free space too small: the batch is refused with a plain message before Confirm', SLOW, async () => {
  await withWorld({ scene: { freeSpace: { availableBytes: 50000000 } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    assert.match(ui.text(), /Free space: about 50 MB/);
    await ui.open('made-up-museum');
    ui.tick(0);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'collection');
    assert.match(ui.st().collection.notice, /^Not enough room in My Photos: these need about \d+ MB, and about \d+ MB is free\. Tick fewer\.$/);
    assert.ok(ui.st().collection.notice.length <= 100, 'the refusal fits on one line: ' + ui.st().collection.notice);
    assert.match(ui.text(), /Not enough room in My Photos/);
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0);
    assert.ok(!ui.app.effectsLog.some((e) => e.type === 'confirm-batch'));
  });
});

test('(k) the record survives a restart, and a picture removed from the TV becomes tickable again', SLOW, async () => {
  await withWorld({}, async (w) => {
    const first = w.start();
    await first.homeReady();
    await first.open('made-up-museum');
    first.tick(0, 1);
    await first.toConfirm();
    first.press('enter');
    await first.toDone();
    assert.deepEqual(states(first), ['added', 'added']);
    first.app.stop();
    const ids = JSON.parse(w.store.read(MAIN)).entries.map((e) => e.contentId);
    assert.equal(ids.length, 2);

    const second = w.start();
    await second.homeReady();
    await second.open('made-up-museum');
    assert.deepEqual(second.tiles().map((t) => t.classList.contains('on-tv')), [true, true, false, false, false]);
    second.app.stop();

    w.tv.removeFromList(ids[0]);
    const third = w.start();
    await third.homeReady();
    await third.open('made-up-museum');
    assert.deepEqual(third.tiles().map((t) => t.classList.contains('on-tv')), [false, true, false, false, false]);
    third.tick(0);
    assert.deepEqual(third.st().collection.ticked, { 'made-up-museum/small-000': true });
    const rec = JSON.parse(w.store.read(MAIN));
    assert.deepEqual(rec.entries.map((e) => e.state), ['gone', 'on-tv']);
  });
});

test('keys: a held Enter does not fall through to Confirm; other keys are left alone', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    ui.toAdd();
    // Enter held down on Add: the first press asks for Confirm, the repeats must not confirm it
    ui.app.keyDown(CODES.enter, false);
    await until('the Confirm screen', () => ui.st().screen === 'confirm');
    for (let i = 0; i < 5; i += 1) { ui.app.keyDown(CODES.enter, true); }
    ui.app.keyDown(CODES.enter, false);    // still held (no key up yet): counted as a repeat
    assert.equal(ui.st().screen, 'confirm');
    assert.equal(ui.app.effectsLog.filter((e) => e.type === 'confirm-batch').length, 0);
    for (const code of [403, 404, 412, 415, 10182, 48, 27]) {
      assert.equal(ui.app.keyDown(code, false), false, 'key ' + code + ' is not taken');
    }
    assert.equal(ui.st().screen, 'confirm');
    ui.app.keyUp(CODES.enter);
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(uploads(w), 0);
  });
});

// ------------------------------------------------------------------ review fixes: held keys and the TV link before a batch

const confirms = (ui) => ui.app.effectsLog.filter((e) => e.type === 'confirm-batch').length;

// Enter goes down on Add at the clock's time t; Confirm is ready 50 ms later (the free-space and
// list reads answered at once). Returns t.
async function enterOnAddToConfirm(ui) {
  ui.tick(0);
  ui.toAdd();
  const t = ui.clock.t + 2000;
  ui.clock.t = t;
  assert.equal(ui.app.keyDown(CODES.enter, false), true);
  ui.clock.t = t + 50;
  await until('the Confirm screen', () => ui.st().screen === 'confirm');
  return t;
}

test('keys: a held Enter on Add, with its first auto-repeat unmarked about 500 ms later, never confirms (settle as on the TV)', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();    // the Confirm settle as on the TV (1 s)
    await ui.homeReady();
    await ui.open('made-up-museum');
    const t = await enterOnAddToConfirm(ui);
    assert.equal(ui.st().screenSince, t + 50);
    for (const dt of [500, 550, 650, 900]) {
      ui.clock.t = t + dt;
      ui.app.keyDown(CODES.enter, false);    // not marked as a repeat, and no key-up came
    }
    assert.equal(ui.st().screen, 'confirm');
    assert.equal(confirms(ui), 0, 'no confirm without a separate press');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0);
    // the key comes up, then a separate press adds, once
    ui.clock.t = t + 1000;
    ui.app.keyUp(CODES.enter);
    ui.clock.t = t + 1700;
    ui.app.keyDown(CODES.enter, false);
    assert.equal(confirms(ui), 1);
    assert.equal(ui.st().screen, 'progress');
    await ui.toDone();
    assert.equal(uploads(w), 1);
  });
});

test('keys: a key still down counts as held even with no Confirm settle (the held rule alone)', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ confirmSettleMs: 0 });
    await ui.homeReady();
    await ui.open('made-up-museum');
    const t = await enterOnAddToConfirm(ui);
    for (const dt of [500, 900, 1400]) {
      ui.clock.t = t + dt;
      ui.app.keyDown(CODES.enter, false);
    }
    assert.equal(confirms(ui), 0);
    ui.clock.t = t + 1450;
    ui.app.keyUp(CODES.enter);
    ui.clock.t = t + 1700;
    ui.app.keyDown(CODES.enter, false);
    assert.equal(confirms(ui), 1);
    await ui.toDone();
    assert.equal(uploads(w), 1);
  });
});

test('keys: auto-repeat sent as an up and a down every 100 ms never confirms (the burst rule alone)', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ confirmSettleMs: 0 });
    await ui.homeReady();
    await ui.open('made-up-museum');
    const t = await enterOnAddToConfirm(ui);
    for (let dt = 60; dt <= 1500; dt += 100) {
      ui.clock.t = t + dt;
      ui.app.keyUp(CODES.enter);
      ui.clock.t = t + dt + 40;
      ui.app.keyDown(CODES.enter, false);
    }
    assert.equal(ui.st().screen, 'confirm');
    assert.equal(confirms(ui), 0);
    ui.clock.t = t + 1600;
    ui.app.keyUp(CODES.enter);
    ui.clock.t = t + 2100;
    ui.app.keyDown(CODES.enter, false);
    assert.equal(confirms(ui), 1);
    await ui.toDone();
    assert.equal(uploads(w), 1);
  });
});

test('link: the art service stops answering the open link; Add reads the list first, makes the link again and sends there', SLOW, async () => {
  // references the fake TV keeps, so the test can change who answers
  const answerTo = ['fake-host-1'];
  const clients = [{ id: 'fake-host-1', isHost: true }, { id: 'fake-host-2', isHost: true }];
  await withWorld({ scene: { art: { answerTo, clients } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    // the art service's client changes while this app's link stays open
    clients[0] = { id: 'fake-host-3', isHost: true };
    answerTo.splice(0, 1, 'fake-host-3');
    ui.tick(1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm', ui.st().collection && ui.st().collection.notice);
    assert.equal(w.tv.artConnections().length, 2, 'the link was made again');
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    const sent = w.tv.record.requests.filter((r) => r.request === UPLOAD);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'fake-host-3', 'sent to the client that answers now');
  });
});

test('link: when the link cannot be made again, Add is refused before Confirm', SLOW, async () => {
  const answerTo = ['fake-host-1'];
  await withWorld({ scene: { art: { answerTo } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    answerTo.splice(0, 1);    // nobody answers any more
    ui.tick(1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.notice, 'The TV link is not working. Go back and open Check connection.');
    assert.equal(ui.st().status.link, 'down');
    assert.equal(confirms(ui), 0);
    assert.equal(uploads(w), 0);
  });
});

test('link: the link closes while Confirm is on screen; Enter sends nothing and downloads nothing', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    w.tv.closeAll(1001);
    await new Promise((r) => setTimeout(r, 200));
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['not-started', 'not-started']);
    assert.equal(ui.st().progress.line, 'Nothing was sent: the TV link closed. Go back and try again.');
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0, 'no picture was downloaded');
    screenIsClean(ui);
  });
});

// ------------------------------------------------------------------ review fixes: an old Add answer, the notice while preparing, the Allow hint

test('an old Add answer never reaches Confirm: Add, Back, reopen, a different pick, Add again; only the second pick is listed and sent', SLOW, async () => {
  const delays = [];
  await withWorld({ scene: { freeSpace: { delayMs: () => (delays.length ? delays.shift() : 5) } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    // the first Add: its free-space read is slow, and Back comes while the TV is still answering it
    const freeReads = () => w.tv.record.requests.filter((r) => r.request === 'get_myphoto_available_memory').length;
    const before = freeReads();
    ui.tick(0, 1);
    delays.push(400);
    ui.toAdd();
    ui.press('enter');
    assert.equal(ui.st().collection.preparing, true);
    await until('the first Add waiting for the TV', () => freeReads() === before + 1);
    // Back, open the same collection again, change the pick to pictures 3 and 4, Add again (slower still)
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    await ui.open('made-up-museum');
    ui.tick(0, 1, 2, 3);
    assert.deepEqual(Object.keys(ui.st().collection.ticked).sort(), ['made-up-museum/small-002', 'made-up-museum/small-003']);
    delays.push(450);
    ui.toAdd();
    ui.press('enter');
    assert.equal(ui.st().collection.preparing, true);
    // watch every state until both answers are in
    const seen = [];
    const watch = setInterval(() => {
      const st = ui.st();
      if (st.screen === 'confirm') { seen.push(st.confirm.itemIds.join(',')); }
      if (st.screen === 'collection' && st.collection && st.collection.notice && !st.collection.preparing) { seen.push('refused: ' + st.collection.notice); }
    }, 2);
    try {
      await until('the Confirm screen', () => ui.st().screen === 'confirm');
      await new Promise((r) => setTimeout(r, 600));
    } finally {
      clearInterval(watch);
    }
    assert.equal(ui.st().screen, 'confirm');
    assert.deepEqual(ui.st().confirm.itemIds, ['made-up-museum/small-002', 'made-up-museum/small-003']);
    assert.deepEqual([...new Set(seen)], ['made-up-museum/small-002,made-up-museum/small-003'], 'the first pick was never shown, and no refusal');
    assert.deepEqual(ui.st().confirm.rows.map((r) => r.title), ['A Made-Up Picture 3', 'A Made-Up Picture 4']);
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'added']);
    assert.equal(uploads(w), 2);
    const rec = JSON.parse(w.store.read(MAIN));
    assert.deepEqual(rec.entries.map((e) => e.itemId), ['made-up-museum/small-002', 'made-up-museum/small-003'], 'nothing of the first pick was sent');
    assert.deepEqual(pictureFetches(w).map((f) => f.url), [SMALL.items[2].fullUrl, SMALL.items[3].fullUrl]);
  });
});

test('while the Confirm list is being made, keys other than Back are ignored and "Getting the list ready" stays', SLOW, async () => {
  const delays = [];
  await withWorld({ scene: { freeSpace: { delayMs: () => (delays.length ? delays.shift() : 5) } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    delays.push(300);
    ui.toAdd();
    ui.press('enter');
    assert.equal(ui.st().collection.preparing, true);
    ui.press('up', 'left', 'enter', 'down');
    assert.equal(ui.st().collection.preparing, true);
    assert.equal(ui.st().collection.notice, 'Getting the list ready…');
    assert.match(ui.text(), /Getting the list ready…/);
    assert.ok(!/Enter ticks or unticks a picture\./.test(ui.text()), 'the screen never looks idle');
    await until('the Confirm screen', () => ui.st().screen === 'confirm');
    assert.deepEqual(ui.st().confirm.itemIds, ['made-up-museum/small-000']);
  });
});

test('Home: while connecting takes more than a few seconds, it says how to allow the app on the TV', SLOW, async () => {
  await withWorld({ scene: { art: { mode: 'noConnect' } } }, async (w) => {
    const ui = w.start({ timeouts: { connectHintMs: 100, artConnectMs: 1500 } });
    assert.match(ui.text(), /Connecting to the TV/);
    assert.ok(!/choose Allow/.test(ui.text()), 'not at once');
    await until('the hint', () => /If the TV asks to allow Frame Art, choose Allow\./.test(ui.text()));
    assert.equal(ui.st().status.link, 'connecting');
    await until('the link given up', () => ui.st().status.link === 'down', 10000);
    assert.ok(!/choose Allow/.test(ui.text()), 'the hint goes when connecting ends');
    assert.match(ui.text(), /The TV did not answer in time\./);
  });
  // a quick connection never shows it
  await withWorld({}, async (w) => {
    const ui = w.start({ timeouts: { connectHintMs: 300 } });
    await ui.homeReady();
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(!/choose Allow/.test(ui.text()));
    assert.equal(ui.st().status.slowConnect, false);
  });
});
