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
const FrameCrop = require('../app/js/framecrop.js');
const fx = require('./helpers/sources-fixtures.js');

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
    { id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter', subtitle: 'Frame Crop, read live', artist: 'example-painter' },
    { id: 'framecrop-all-artists', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' }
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
  // a made-up site map (invented names only; example-painter is the made-up page above)
  web.set(FrameCrop.SITEMAP_URL, { body: fx.sitemapText(), type: 'application/xml' });
  CROP_NAMES.forEach((name, i) => {
    web.set(CROP_PICS + 'thumb/example-painter/' + name + '.jpg', { body: Buffer.from(PREVIEW(200 + i)), type: 'image/jpeg' });
    web.set(CROP_PICS + 'full/example-painter/' + name + '.jpg', { body: Buffer.from(CROP_FULL), type: 'image/jpeg' });
  });

  const ref = {};
  const arrivedAt = [];
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => { arrivedAt.push(Date.now()); ref.tv.pictureArrived(rec.complete); } });
  const scene = Object.assign({}, opts.scene || {});
  scene.upload = Object.assign({ connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } }, scene.upload || {});
  const tv = createFakeTv(scene);
  ref.tv = tv;
  await tv.start();
  const store = opts.store || FrameRecord.memoryStore();
  const world = { web, tls, tv, store, apps: [], fetchLog: [], exits: 0, exitAt: null, arrivedAt };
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
  if (typeof opts.holdMs === 'number') { more.holdMs = opts.holdMs; }
  if (opts.timeouts) { more.timeouts = Object.assign({}, FAST, opts.timeouts); }
  if (opts.limits) { more.limits = opts.limits; }
  if (opts.WebSocket) { more.WebSocket = opts.WebSocket; }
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
    exit: () => { world.exits += 1; world.exitAt = Date.now(); }
  }, more));
  const ui = makeUi(app, doc, world, clock);
  ui.writes = writes;
  ui.worker = worker;
  ui.timeouts = more.timeouts || null;   // the app reads it at each use: a test may change it later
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
      return f.area === 'strip' && f.button === 'add' ? 'add' : f.index;
    },
    moveTo(index) {
      if (ui.focus() === 'add') { ui.press('down'); }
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
  for (const bad of ['http', '127.0.0.1', OWN_IP, KEY, 'MY_F', 'SAM-S', 'made-up-museum/', 'made-up-big/', 'framecrop-example-painter/', 'framecrop-artist-', 'sitemap', 'token']) {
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
    const linksBefore = w.tv.artConnections().length;
    ui.press('enter');
    assert.equal(ui.st().screen, 'collection');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(w.tv.artConnections().length, linksBefore, 'no new link when the results are left');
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

test('(g) TV link down at start: browsing works, Add tries a fresh link, Check connection says which step failed', SLOW, async () => {
  await withWorld({ scene: { art: { mode: 'refuseOpen' } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady('down');
    assert.match(ui.text(), /TV link: not working\. Open Check connection\./);
    assert.match(ui.text(), /The TV link could not be opened\./);
    await ui.open('made-up-museum');
    await ui.previewsIn();
    assert.equal(ui.tiles().filter((t) => byClass(t, 'preview').length).length, 5, 'previews still come');
    assert.match(ui.text(), /^The TV link was not working\. Add tries again\.$/m);
    ui.tick(0);
    ui.toAdd();
    const refusedBefore = w.tv.record.refusedOpens;
    ui.press('enter');
    assert.ok(ui.app.effectsLog.some((e) => e.type === 'prepare-confirm'), 'Add tries a fresh link');
    await until('the Add answer', () => !ui.st().collection.preparing);
    assert.equal(ui.st().screen, 'collection');
    assert.equal(w.tv.record.refusedOpens, refusedBefore + 1, 'one more try, no more');
    assert.equal(ui.st().collection.notice, 'The TV link could not be opened. Go back and open Check connection.');
    assert.equal(confirms(ui), 0);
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
    await until('the app left', () => w.exits === 1, 3000);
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

test('link: each job uses a fresh link, so the receiver can change between Add and the batch; the upload goes to the one that answers now', SLOW, async () => {
  // the batch's link (the third: start-up, Add, batch) finds another art service client
  const perConnection = [{}, {}, { clients: [{ id: 'fake-host-3', isHost: true }, { id: 'fake-host-2', isHost: true }], answerTo: ['fake-host-3'] }];
  await withWorld({ scene: { art: { perConnection } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm', ui.st().collection && ui.st().collection.notice);
    assert.equal(w.tv.artConnections().length, 2);
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    assert.equal(w.tv.artConnections().length, 3);
    const sent = w.tv.record.requests.filter((r) => r.request === UPLOAD);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'fake-host-3', 'sent to the client that answers now');
  });
});

test('link: the art service gone: Add is refused with the short line and Home says what to do; once it is back, Add works', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    w.tv.setArtService(false);
    ui.tick(1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.notice, FrameConfig.TEXTS.noArtServiceShort);
    assert.match(ui.text(), /The TV's art service is not answering\. Press power briefly for Art Mode, come back and try again\./);
    assert.equal(ui.st().status.link, 'down');
    assert.equal(ui.st().status.cause, 'no-art-service');
    assert.equal(confirms(ui), 0);
    assert.equal(uploads(w), 0);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    assert.ok(ui.text().includes('TV\'s art service: not answering'), ui.text());
    assert.ok(ui.text().includes(FrameConfig.TEXTS.noArtService), 'the full advice on Home');
    screenIsClean(ui);
    // the owner switched to Art Mode for a moment: the art service is back, and Add works again
    w.tv.setArtService(true);
    await ui.open('made-up-museum');
    assert.deepEqual(ui.st().collection.ticked, { 'made-up-museum/small-001': true }, 'the tick was kept');
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm', ui.st().collection && ui.st().collection.notice);
    assert.equal(ui.st().status.link, 'ok');
    assert.equal(uploads(w), 0);
    await until('every link closed', () => w.tv.record.openNow() === 0);
  });
});

test('link: the art service goes away while Confirm is on screen: Enter sends nothing and downloads nothing', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    w.tv.setArtService(false);
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['not-started', 'not-started']);
    assert.equal(ui.st().progress.line, 'Nothing was sent. ' + FrameConfig.TEXTS.noArtService);
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0, 'no picture was downloaded');
    assert.equal(ui.st().status.cause, 'no-art-service');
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
    // the screen never looks idle: the first line under the grid says so, never a picture's title
    const line = byClass(ui.doc.getElementById('app'), 'focusline')[0];
    assert.equal(line.childNodes[0].textContent, 'Getting the list ready…');
    assert.ok(!/A Made-Up Picture/.test(line.textContent), 'no picture title in it');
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

// ------------------------------------------------------------------ 1.1.0: short links, leaving and coming back

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const links = (w) => w.tv.artConnections();
const allEndedCleanly = (w) => links(w).every((c) => c.ending === 'client' && c.clientCloseCode === 1000);

test('one short link per job, never two at once, each closed with 1000; no link while idle; Home is refreshed from the batch\'s own final read', SLOW, async () => {
  const ref = {};
  const freeSpace = { availableBytes: 2100000000 };
  const scene = {
    freeSpace,
    onFrame: (conn, text) => {
      if (text.includes(UPLOAD) && ref.duringUpload === undefined) { ref.duringUpload = ref.tv.record.openNow(); }
    }
  };
  await withWorld({ scene }, async (w) => {
    ref.tv = w.tv;
    const ui = w.start();
    await ui.homeReady();
    await until('the start-up link closed', () => w.tv.record.openNow() === 0);
    assert.equal(links(w).length, 1);
    await ui.open('made-up-museum');
    await wait(300);
    assert.equal(links(w).length, 1, 'no link while browsing');
    assert.equal(w.tv.record.openNow(), 0);
    ui.tick(0);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    await until('the Add link closed', () => w.tv.record.openNow() === 0);
    assert.equal(links(w).length, 2);
    await wait(200);
    assert.equal(w.tv.record.openNow(), 0, 'no link while Confirm is on screen');
    freeSpace.availableBytes = 1800000000;
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    assert.equal(ref.duringUpload, 1, 'one link while the picture was sent');
    await until('the batch link closed', () => w.tv.record.openNow() === 0);
    assert.equal(links(w).length, 3);
    ui.press('enter');
    await wait(300);
    assert.equal(links(w).length, 3, 'leaving the results opens no link');
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    assert.match(ui.text(), /TV link: working · My Photos: 4 pictures · Free space: about 1\.8 GB/, 'from the batch\'s final reads');
    // Check connection: its own link, closed before the museum preview is read
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    ui.press('enter');
    await until('the checks', () => ui.st().check && !ui.st().check.running, 30000);
    assert.equal(links(w).length, 4);
    const preview = w.fetchLog.filter((f) => f.url === SMALL.items[0].previewUrl).pop();
    assert.ok(links(w)[3].closedAt !== null && links(w)[3].closedAt <= preview.start, 'the check link was closed before the other rows ran');
    await until('every link ended', () => w.tv.record.openNow() === 0);
    assert.equal(w.tv.record.maxOpen, 1, 'never two links at once');
    assert.ok(allEndedCleanly(w), JSON.stringify(links(w).map((c) => [c.ending, c.clientCloseCode])));
  });
});

test('leaving during Check connection: My Photos and free space say the app was hidden, and Home keeps its figures', SLOW, async () => {
  const HIDDEN = 'Not checked: the app was hidden. Press Enter to check again.';
  await withWorld({ scene: { contentListDelayMs: 600 } }, async (w) => {
    const ui = w.start({ timeouts: { artListMs: 3000 } });
    await ui.homeReady();
    const before = Object.assign({}, ui.st().status);
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    ui.press('enter');
    assert.equal(ui.st().screen, 'check');
    await until('the check\'s list read', () => w.tv.record.requests.filter((r) => r.request === 'get_content_list').length === 2, 5000);
    ui.app.pageHidden();
    await until('the checks', () => ui.st().check && !ui.st().check.running, 10000);
    const rows = ui.st().check.rows;
    assert.deepEqual(rows.map((r) => r.id), ['tv-link', 'art-api', 'my-photos', 'free-space', 'own-address', 'upload-helper', 'record', 'lists', 'museum-pictures', 'frame-crop'], 'each row once');
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by['my-photos'].detail, HIDDEN);
    assert.equal(by['free-space'].detail, HIDDEN);
    assert.ok(!/could not be read: The TV link closed|Not known on this TV/.test(ui.text()), ui.text());
    assert.equal(ui.st().status.link, 'ok', 'Home is not told the link failed');
    assert.equal(ui.st().status.myPhotos, before.myPhotos);
    assert.equal(ui.st().status.freeBytes, before.freeBytes);
    await until('every link ended', () => w.tv.record.openNow() === 0);
    assert.ok(allEndedCleanly(w), JSON.stringify(links(w).map((c) => [c.ending, c.clientCloseCode])));
    ui.app.pageShown();
    ui.press('enter');
    await until('the checks again', () => ui.st().check && !ui.st().check.running, 10000);
    assert.match(Object.fromEntries(ui.st().check.rows.map((r) => [r.id, r]))['my-photos'].detail, /pictures in My Photos/, 'Enter checks again');
  });
});

test('leaving (a): hidden and shown while idle on Home opens no link and breaks nothing', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await until('closed', () => w.tv.record.openNow() === 0);
    ui.app.pageHidden();
    ui.app.pageShown();
    await wait(300);
    assert.equal(links(w).length, 1);
    assert.equal(ui.st().status.link, 'ok');
    await ui.open('made-up-museum');
    assert.equal(ui.st().collection.items.length, 5);
  });
});

test('leaving (b): hidden during a slow Add read: the link closes with 1000 at once and Add says to press it again', SLOW, async () => {
  const delays = [];
  await withWorld({ scene: { freeSpace: { delayMs: () => (delays.length ? delays.shift() : 5) } } }, async (w) => {
    const ui = w.start({ timeouts: { artReadMs: 3000 } });
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    delays.push(600);
    ui.toAdd();
    ui.press('enter');
    await until('the Add free-space read asked', () => links(w).length === 2 && links(w)[1].requests.some((r) => r.request === 'get_myphoto_available_memory'));
    const t0 = Date.now();
    ui.app.pageHidden();
    await until('the Add answer', () => !ui.st().collection.preparing);
    const c = links(w)[1];
    assert.equal(c.clientCloseCode, 1000);
    assert.equal(c.ending, 'client');
    assert.ok(c.clientCloseAt - t0 < 300, 'at once: ' + (c.clientCloseAt - t0) + ' ms');
    assert.equal(ui.st().collection.notice, 'The TV link was closed because the app was hidden. Press Add again.');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(confirms(ui), 0);
  });
});

test('leaving (c): hidden while a picture is with the TV: that picture is never cut, the rest are not started, then the link closes', SLOW, async () => {
  const ref = {};
  const scene = {
    onFrame: (conn, text) => {
      if (text.includes(UPLOAD) && !ref.hidden) {
        ref.hidden = true;
        ref.ui.app.pageHidden();
        ref.stopping = ref.ui.st().progress.stopping;
        ref.line = ref.ui.st().progress.line;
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
    await ui.toDone();
    assert.equal(ref.stopping, true);
    assert.equal(ref.line, 'Stopping after this picture.');
    assert.deepEqual(states(ui), ['added', 'not-started', 'not-started']);
    assert.equal(ui.st().progress.rows[1].words, 'Not started: the app was hidden');
    assert.match(ui.st().progress.line, /^Stopped because the app was hidden\./);
    assert.equal(uploads(w), 1);
    await until('the batch link ended', () => w.tv.record.openNow() === 0);
    const batchLink = links(w)[2];
    assert.equal(batchLink.clientCloseCode, 1000);
    assert.ok(batchLink.clientCloseAt >= w.arrivedAt[0] + 10, 'closed only after the TV confirmed the picture');
    // no read after the picture: the link closes right after the TV's confirmation
    const names = batchLink.requests.map((r) => r.request);
    const after = names.slice(names.indexOf(UPLOAD) + 1);
    assert.deepEqual(after.filter((n) => n === 'get_content_list' || n === 'get_myphoto_available_memory'), [], names.join(' '));
    assert.ok(batchLink.clientCloseAt - w.arrivedAt[0] < 300, 'soon after the confirmation: ' + (batchLink.clientCloseAt - w.arrivedAt[0]) + ' ms');
    assert.ok(allEndedCleanly(w));
  });
});

test('leaving (d): hidden between two pictures: the link closes with 1000 at once and the next picture is not started', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ limits: { pauseBetweenUploadsMs: 600 } });
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1);
    await ui.toConfirm();
    ui.press('enter');
    await until('the first picture added', () => ui.st().progress && ui.st().progress.rows[0].state === 'added');
    const t0 = Date.now();
    ui.app.pageHidden();
    await until('the batch link closed', () => links(w)[2] && links(w)[2].clientCloseAt !== null, 3000);
    assert.ok(links(w)[2].clientCloseAt - t0 < 300, (links(w)[2].clientCloseAt - t0) + ' ms');
    assert.equal(links(w)[2].clientCloseCode, 1000);
    await ui.toDone();
    assert.deepEqual(states(ui), ['added', 'not-started']);
    assert.equal(uploads(w), 1);
    // no final read was made (the link was closed at once), so Home must not keep the old figures
    ui.press('back', 'back');
    assert.equal(ui.st().screen, 'home');
    assert.equal(ui.st().status.myPhotos, null);
    assert.equal(ui.st().status.freeBytes, null);
    assert.doesNotMatch(ui.text(), /My Photos: 3 pictures/);
    assert.doesNotMatch(ui.text(), /Free space:/);
    assert.match(ui.text(), /TV link: working/);
  });
});

test('leaving (e): the start-up read stopped by hiding runs again when the app is shown', SLOW, async () => {
  await withWorld({ scene: { contentListDelayMs: 600 } }, async (w) => {
    const ui = w.start({ timeouts: { artListMs: 3000 } });
    await until('the list asked', () => links(w).length === 1 && links(w)[0].requests.some((r) => r.request === 'get_content_list'));
    ui.app.pageHidden();
    await until('the start-up link closed', () => links(w)[0].clientCloseCode === 1000);
    assert.equal(ui.st().status.link, 'connecting', 'not a failure');
    await wait(100);
    ui.app.pageShown();
    await ui.homeReady();
    assert.equal(links(w).length, 2);
    assert.match(ui.text(), /TV link: working · My Photos: 3 pictures/);
  });
});

test('leaving (e2): shown again before the stopped read has ended: it still runs again exactly once', SLOW, async () => {
  await withWorld({ scene: { contentListDelayMs: 600, art: { closeEchoDelayMs: 300 } } }, async (w) => {
    const ui = w.start({ timeouts: { artListMs: 3000 } });
    await until('the list asked', () => links(w).length === 1 && links(w)[0].requests.some((r) => r.request === 'get_content_list'));
    ui.app.pageHidden();
    ui.app.pageShown();
    await until('Home ok', () => ui.st().status.link === 'ok', 3000);
    await wait(300);
    assert.equal(links(w).length, 2);
    assert.equal(w.tv.record.maxOpen, 1);
  });
});

test('leaving (e3): hidden on the Check screen while still connecting; shown there; Back: Home ends up working, not connecting', SLOW, async () => {
  await withWorld({ scene: { contentListDelayMs: 600 } }, async (w) => {
    const ui = w.start({ timeouts: { artListMs: 3000 } });
    await until('the collections', () => !ui.st().home.loading);
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    ui.press('enter');
    assert.equal(ui.st().screen, 'check');
    assert.equal(ui.st().status.link, 'connecting');
    await until('the list asked', () => links(w).length === 1 && links(w)[0].requests.some((r) => r.request === 'get_content_list'));
    ui.app.pageHidden();
    await until('the start-up link closed', () => links(w)[0].closedAt !== null);
    await wait(100);
    ui.app.pageShown();
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    await until('Home ok', () => ui.st().status.link === 'ok', 3000);
    assert.equal(w.tv.record.maxOpen, 1);
  });
});

test('leaving (f): the art service was not answering; shown again after Art Mode, Home reads the TV by itself', SLOW, async () => {
  await withWorld({}, async (w) => {
    w.tv.setArtService(false);
    const ui = w.start();
    await ui.homeReady('down');
    assert.equal(ui.st().status.cause, 'no-art-service');
    assert.ok(ui.text().includes('TV\'s art service: not answering'));
    assert.ok(ui.text().includes(FrameConfig.TEXTS.noArtService));
    w.tv.setArtService(true);
    ui.app.pageShown();
    await ui.homeReady('ok');
    assert.match(ui.text(), /TV link: working · My Photos: 3 pictures/);
    assert.ok(!ui.text().includes(FrameConfig.TEXTS.noArtService), 'the old line is gone');
  });
});

test('Back on Home waits for the clean close before the app leaves, but never long', SLOW, async () => {
  // the close is answered after 200 ms: the exit comes after it
  await withWorld({ scene: { contentListDelayMs: 400, art: { closeEchoDelayMs: 200 } } }, async (w) => {
    const ui = w.start({ timeouts: { artListMs: 3000 } });
    await until('the list asked', () => links(w).length === 1 && links(w)[0].requests.some((r) => r.request === 'get_content_list'));
    ui.press('back');
    assert.equal(w.exits, 0, 'not at once');
    await until('the app left', () => w.exits === 1, 3000);
    const c = links(w)[0];
    assert.equal(c.clientCloseCode, 1000);
    assert.ok(c.closedAt !== null && w.exitAt >= c.closedAt, 'left only after the close was done');
  });
  // the close is never answered: the exit still comes within closeWaitMs and a little
  await withWorld({ scene: { art: { closeEchoDelayMs: 'never' } } }, async (w) => {
    const ui = w.start({ timeouts: { closeWaitMs: 300 } });
    await until('a link', () => links(w).length === 1);
    const t0 = Date.now();
    ui.press('back');
    await until('the app left', () => w.exits === 1, 1500);
    assert.ok(Date.now() - t0 < 1500);
  });
  // Back while the link is still being made (only this app is listed: connect would take a while)
  await withWorld({ scene: { art: { clients: [{ id: 'fake-host-2', isHost: true }] } } }, async (w) => {
    const ui = w.start({ timeouts: { readyGraceMs: 2000, artReadMs: 5000 } });
    await until('a link', () => links(w).length === 1);
    await wait(300);
    const t0 = Date.now();
    ui.press('back');
    await until('the app left', () => w.exits === 1, 3000);
    assert.ok(Date.now() - t0 < 3000);
    const c = links(w)[0];
    assert.equal(c.clientCloseCode, 1000);
    assert.equal(c.ending, 'client');
    assert.ok(c.closedAt !== null && w.exitAt >= c.closedAt);
  });
});

// A WebSocket that notes each close() call: the state it was called in, its arguments and when.
function recordingWebSocket(calls) {
  return class RecordingWebSocket extends WebSocket {
    close(...args) {
      calls.push({ state: this.readyState, args, at: Date.now(), socket: this });
      return super.close(...args);
    }
  };
}

test('the start-up read always ends: the watchdog says the TV link is not working, with a plain line', SLOW, async () => {
  await withWorld({ scene: { holdUpgrade: true } }, async (w) => {
    const calls = [];
    const ui = w.start({ WebSocket: recordingWebSocket(calls), timeouts: { startWatchMs: 500, artOpenMs: 60000 } });
    assert.match(ui.text(), /Connecting to the TV/);
    await until('the watchdog', () => ui.st().status.link === 'down', 1500);
    assert.match(ui.text(), /TV link: not working\. Open Check connection\./);
    assert.match(ui.text(), /^The TV did not answer in time\.$/m);
    assert.ok(!/Connecting to the TV/.test(ui.text()));
    await wait(1500);
    assert.equal(w.tv.record.heldUpgrades, 1, 'no second start-up read by itself');
    assert.equal(w.tv.record.openNow(), 0);
    // the socket that was still opening when the watchdog fired is given up (after the wait for
    // its open), so no link is left still opening
    await until('the still-opening socket given up', () => calls.length > 0, 2 * 1000 + 1500);
    assert.equal(calls.length, 1, JSON.stringify(calls.map((c) => c.state)));
    assert.equal(calls[0].state, 0);
    assert.notEqual(calls[0].socket.readyState, 0);
    assert.equal(ui.st().status.link, 'down');
  });
});

test('the Allow hint still shows for a start-up read run again while the stopped one is still closing', SLOW, async () => {
  await withWorld({ scene: { holdUpgrade: true } }, async (w) => {
    const calls = [];
    const ui = w.start({ WebSocket: recordingWebSocket(calls), timeouts: { startWatchMs: 300, closeWaitMs: 400, connectHintMs: 100000, artOpenMs: 60000 } });
    await until('the held upgrade', () => w.tv.record.heldUpgrades === 1, 1500);
    await until('the watchdog', () => ui.st().status.link === 'down', 1500);
    // the stopped read is still closing its socket (up to 2 x closeWaitMs) when the app is shown
    // again; the read run then has its own hint timer, which the old read's end must not clear
    assert.equal(calls.length, 0, 'the old socket is still closing');
    ui.timeouts.startWatchMs = 60000;
    ui.timeouts.connectHintMs = 1200;
    ui.app.pageHidden();
    ui.app.pageShown();
    assert.equal(ui.st().status.link, 'connecting');
    await until('the old socket given up', () => calls.length === 1, 2 * 400 + 1500);
    await until('the new read on its own link', () => w.tv.record.heldUpgrades === 2, 1500);
    await until('the hint for the new read', () => ui.st().status.slowConnect === true, 3000);
    assert.match(ui.text(), /If the TV asks to allow Frame Art, choose Allow\./);
    assert.equal(ui.st().status.link, 'connecting');
  });
});

// ------------------------------------------------------------------ Frame Crop: all artists

const isSitemap = (f) => f.url === FrameCrop.SITEMAP_URL;
const isCrop = (f) => f.url.startsWith('https://' + hostOf('framecrop', 'page')) || f.url.startsWith(CROP_PICS);

async function toAllArtists(ui) {
  const at = ui.st().home.entries.findIndex((e) => e.id === 'framecrop-all-artists');
  assert.ok(at >= 0, 'Home lists Frame Crop: all artists');
  while (ui.st().home.focus < at) { ui.press('down'); }
  while (ui.st().home.focus > at) { ui.press('up'); }
  ui.press('enter');
}

test('Frame Crop: all artists, read live: the site map once, the names sorted, an artist opens and adds like any Frame Crop collection', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    assert.match(ui.text(), /Frame Crop: all artists/);
    const links = w.tv.artConnections().length;
    await toAllArtists(ui);
    assert.equal(ui.st().screen, 'artists');
    assert.match(ui.text(), /Reading the Frame Crop site map…/);
    await until('the artists list', () => ui.st().artists && !ui.st().artists.loading);
    assert.equal(w.fetchLog.filter(isSitemap).length, 1, 'one site map request');
    assert.deepEqual(ui.st().artists.rows.map((r) => r.title), ['Another Example Painter', 'Example Painter', 'Example Van Painter', 'Made Up Landscapist']);
    assert.match(ui.text(), /Names are made from the website's page names\./);
    assert.equal(byClass(ui.doc.getElementById('app'), 'artist').length, 4);
    assert.equal(ui.app.artistsHeld(), 4, 'the list is in memory while its screen is open');
    assert.equal(w.tv.artConnections().length, links, 'the artists screen opens no TV link');
    assert.equal(w.tv.record.openNow(), 0);
    // to example-painter
    const at = ui.st().artists.rows.findIndex((r) => r.id === 'framecrop-artist-example-painter');
    while (ui.st().artists.focus < at) { ui.press('right'); }
    assert.equal(ui.st().artists.focus, at);
    ui.press('enter');
    assert.equal(ui.st().collection.parent, 'artists');
    assert.match(ui.text(), /Reading the Frame Crop page…/);
    assert.match(ui.text(), /Back: artists/);
    await until('the artist page', () => ui.st().collection && !ui.st().collection.loading);
    assert.equal(ui.st().collection.title, 'Example Painter');
    assert.deepEqual(ui.st().collection.items.map((i) => i.title), ['Made Up Morning', 'Made Up Noon', 'Made Up Evening']);
    await ui.previewsIn();
    const crop = w.fetchLog.filter(isCrop);
    assert.equal(crop.length, 5, 'the site map, the page and three previews');
    assert.ok(isSitemap(crop[0]));
    assert.equal(crop[1].url, PAGE);
    for (let i = 1; i < crop.length; i += 1) {
      assert.ok(crop[i].start >= crop[i - 1].end + 995, 'one at a time, a second apart: ' + (crop[i].start - crop[i - 1].end) + ' ms');
    }
    ui.tick(0);
    await ui.toConfirm();
    assert.equal(ui.st().screen, 'confirm');
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    assert.equal(uploads(w), 1);
    const rec = JSON.parse(w.store.read(MAIN));
    assert.equal(rec.entries[0].collectionId, 'framecrop-artist-example-painter');
    assert.equal(rec.entries[0].sourceUrl, CROP_PICS + 'full/example-painter/Made_Up_Morning.jpg');
    ui.press('enter');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.tiles()[0].textContent.includes('On the TV'), true, 'greyed afterwards');
    screenIsClean(ui);
    ui.press('back');
    assert.equal(ui.st().screen, 'artists');
    assert.equal(ui.st().artists.focus, at, 'back at the same name');
    assert.equal(w.fetchLog.filter(isSitemap).length, 1, 'the list was still in memory');
    screenIsClean(ui);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    assert.equal(ui.st().artists, null);
    assert.equal(ui.app.artistsHeld(), 0, 'the list is dropped on Back to Home');
    // opened again: read again
    await toAllArtists(ui);
    await until('the artists list again', () => ui.st().artists && !ui.st().artists.loading);
    assert.equal(w.fetchLog.filter(isSitemap).length, 2, 'a second site map request');
    // the artist read from the site map again opens again, with its picture greyed (the list
    // opens on the name last opened)
    assert.equal(ui.st().artists.focus, at);
    ui.press('enter');
    await until('the artist page again', () => ui.st().collection && !ui.st().collection.loading);
    assert.equal(ui.st().collection.items[0].mark, 'on-tv');
    assert.ok(w.fetchLog.every((f) => !/\/api\/|\?/.test(f.url)), 'never the site\'s interface, never a query');
    screenIsClean(ui);
  });
});

test('Frame Crop: all artists, the site map cannot be read: a plain line, and Back works', SLOW, async () => {
  await withWorld({}, async (w) => {
    w.web.set(FrameCrop.SITEMAP_URL, { status: 500, body: 'made-up failure', type: 'text/plain' });
    const ui = w.start();
    await ui.homeReady();
    await toAllArtists(ui);
    await until('the artists screen to give up', () => ui.st().artists && !ui.st().artists.loading);
    assert.equal(ui.st().artists.problem, 'The Frame Crop site map could not be read: The website answered with error 500.');
    assert.match(ui.text(), /The Frame Crop site map could not be read: The website answered with error 500\./);
    assert.match(ui.text(), /Enter: try again · Back: home/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(w.fetchLog.filter(isSitemap).length, 1, 'never asked again by itself');
    ui.press('down');
    assert.equal(ui.st().artists.loading, false, 'Down does nothing');
    assert.equal(w.fetchLog.filter(isSitemap).length, 1);
    // Enter asks once more (the same failure comes back)
    ui.press('enter');
    assert.equal(ui.st().artists.loading, true);
    await until('the second answer', () => ui.st().artists && !ui.st().artists.loading);
    assert.equal(w.fetchLog.filter(isSitemap).length, 2, 'one more site map request, after the press');
    assert.equal(ui.st().artists.problem, 'The Frame Crop site map could not be read: The website answered with error 500.');
    const crop = w.fetchLog.filter(isCrop);
    assert.ok(crop[1].start >= crop[0].end + 995, 'through the gate, a second apart');
    ui.press('down');
    assert.equal(ui.st().screen, 'artists');
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(w.fetchLog.filter(isSitemap).length, 2, 'never asked again by itself');
    screenIsClean(ui);
  });
});

test('Frame Crop: all artists, left while still reading: the late list is dropped', SLOW, async () => {
  await withWorld({}, async (w) => {
    w.web.set(FrameCrop.SITEMAP_URL, { body: fx.sitemapText(), type: 'application/xml', delayMs: 400 });
    const ui = w.start();
    await ui.homeReady();
    await toAllArtists(ui);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    await until('the site map answer', () => w.fetchLog.filter(isSitemap).every((f) => f.end !== null));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ui.st().screen, 'home');
    assert.equal(ui.st().artists, null);
    assert.equal(ui.app.artistsHeld(), 0, 'the late list is not kept');
    // opened again, it is read again and works
    ui.press('enter');
    assert.equal(ui.st().screen, 'artists');
    await until('the artists list', () => ui.st().artists && !ui.st().artists.loading);
    assert.equal(ui.st().artists.rows.length, 4);
    assert.equal(w.fetchLog.filter(isSitemap).length, 2);
  });
});

test('a picture on the TV shows "On the TV" by either route to the same artist (a 1.0.0 record entry, and the other way round)', SLOW, async () => {
  // a record as 1.0.0 writes it: the picture added through the index entry Example Painter
  const store = FrameRecord.memoryStore();
  store.write(MAIN, JSON.stringify({
    format: 'frame-art-record', version: 1, updatedAt: '2026-01-02T03:04:05.000Z', seedsMerged: [],
    entries: [{ sha256: sha('made-up record entry'), contentId: 'MY_F0001', sourceUrl: CROP_PICS + 'full/example-painter/Made_Up_Morning.jpg',
      title: 'Made Up Morning', collectionId: 'framecrop-example-painter', itemId: 'framecrop-example-painter/Made_Up_Morning', bytes: 2000000, state: 'on-tv', addedAt: '2026-01-02T03:04:05.000Z', from: 'app' }]
  }));
  await withWorld({ store }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await toAllArtists(ui);
    await until('the artists list', () => ui.st().artists && !ui.st().artists.loading);
    const at = ui.st().artists.rows.findIndex((r) => r.id === 'framecrop-artist-example-painter');
    while (ui.st().artists.focus < at) { ui.press('right'); }
    ui.press('enter');
    await until('the artist page', () => ui.st().collection && !ui.st().collection.loading);
    assert.equal(ui.st().collection.items[0].mark, 'on-tv', 'through all artists');
    ui.tick(0);
    assert.deepEqual(ui.st().collection.ticked, {}, 'it cannot be ticked');
    // the other way round: add the second picture through all artists, then open the index entry
    ui.tick(1);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    ui.press('enter', 'back', 'back');
    assert.equal(ui.st().screen, 'home');
    await ui.open('framecrop-example-painter');
    assert.deepEqual(ui.st().collection.items.map((i) => i.mark).slice(0, 2), ['on-tv', 'on-tv'], 'through the index entry');
  });
});

test('Back at once on Progress while the batch link is still being made: the link closes with 1000 and nothing is read or sent', SLOW, async () => {
  // the batch's link (the third) opens but the TV never says it is connected
  await withWorld({ scene: { art: { perConnection: [{}, {}, { mode: 'noConnect' }] } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1);
    await ui.toConfirm();
    ui.press('enter');
    await until('the batch link', () => links(w).length === 3);
    const t0 = Date.now();
    ui.press('back');
    await ui.toDone();
    assert.ok(Date.now() - t0 < 1000, 'at once: ' + (Date.now() - t0) + ' ms');
    assert.equal(ui.st().progress.line, 'Nothing was sent: you stopped the batch.');
    assert.deepEqual(states(ui), ['not-started', 'not-started']);
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0);
    await until('the batch link ended', () => w.tv.record.openNow() === 0);
    assert.equal(links(w)[2].clientCloseCode, 1000);
    assert.equal(links(w)[2].requests.length, 0, 'nothing was read on it');
    assert.ok(allEndedCleanly(w));
  });
});

test('Check connection: the art service says its version but not the list: Home says it is not answering', SLOW, async () => {
  // the second link (Check connection's) gets no list answer
  await withWorld({ scene: { art: { perConnection: [{}, { contentListMode: 'silent' }] } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    assert.match(ui.text(), /TV link: working · My Photos: 3 pictures/);
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    ui.press('enter');
    await until('the checks', () => ui.st().check && !ui.st().check.running, 10000);
    const by = Object.fromEntries(ui.st().check.rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].status, 'pass');
    assert.equal(by['my-photos'].advice, FrameConfig.TEXTS.noArtService);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    assert.equal(ui.st().status.link, 'down');
    assert.equal(ui.st().status.cause, 'no-art-service');
    assert.ok(ui.text().includes(FrameConfig.TEXTS.noArtService), ui.text());
    assert.doesNotMatch(ui.text(), /TV link: working/);
  });
});

test('the TV closes the batch link when the final list is asked: Home says the link is not working', SLOW, async () => {
  const scene = {
    onFrame: (conn, text) => {
      if (text.includes(UPLOAD)) { conn.sentPicture = true; }
      if (conn.sentPicture && text.includes('get_content_list')) { conn.close(1001); }
    }
  };
  await withWorld({ scene }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.deepEqual(states(ui), ['added']);
    ui.press('enter', 'back');
    assert.equal(ui.st().screen, 'home');
    assert.equal(ui.st().status.link, 'down');
    assert.equal(ui.st().status.cause, 'closed');
    assert.doesNotMatch(ui.text(), /TV link: working/);
  });
});

test('the TV closes the batch link during the first picture: Progress finishes, the rest are not started, and no other link opens', SLOW, async () => {
  await withWorld({ scene: { upload: { perRequest: [{ mode: 'close' }] } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0, 1);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    const st = states(ui);
    assert.notEqual(st[0], 'added');
    assert.equal(st[1], 'not-started');
    assert.equal(uploads(w), 1, 'never tried again');
    await wait(300);
    assert.equal(links(w).length, 3, 'no new link after the batch link');
    assert.equal(w.tv.record.maxOpen, 1);
  });
});

test('hidden during the batch\'s final list read: the app closed the link itself, so Home does not say the link is not working', SLOW, async () => {
  const ref = {};
  const scene = {
    onFrame: (conn, text) => {
      if (text.includes(UPLOAD)) { conn.sentPicture = true; }
      if (conn.sentPicture && text.includes('get_content_list') && !ref.hidden) {
        ref.hidden = true;
        setTimeout(() => ref.ui.app.pageHidden(), 0);
      }
    }
  };
  await withWorld({ scene }, async (w) => {
    const ui = w.start();
    ref.ui = ui;
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    await ui.toConfirm();
    ui.press('enter');
    await ui.toDone();
    assert.ok(ref.hidden, 'hidden during the final read');
    assert.deepEqual(states(ui), ['added']);
    ui.app.pageShown();
    await wait(300);
    ui.press('enter', 'back');
    assert.equal(ui.st().screen, 'home');
    assert.notEqual(ui.st().status.link, 'down');
    assert.doesNotMatch(ui.text(), /not working/);
    assert.doesNotMatch(ui.text(), /My Photos: \d/, 'a picture was added: the old figures are not kept');
    assert.equal(links(w)[2].clientCloseCode, 1000);
  });
});

test('Back on Progress during the final list read of a batch that sent nothing: Home does not say the link is not working', SLOW, async () => {
  const ref = {};
  const scene = {
    onFrame: (conn, text) => {
      if (ref.armed && text.includes('get_content_list') && !ref.pressed) {
        ref.pressed = true;
        setTimeout(() => ref.ui.press('back'), 0);
      }
    }
  };
  await withWorld({ scene }, async (w) => {
    const ui = w.start();
    ref.ui = ui;
    await ui.homeReady();
    await ui.open('made-up-museum');
    ui.tick(0);
    await ui.toConfirm();
    // the picture's download fails, so nothing is sent
    w.web.set(SMALL.items[0].fullUrl, { status: 404, body: 'made-up failure', type: 'text/plain' });
    ref.armed = true;
    ui.press('enter');
    await ui.toDone();
    assert.ok(ref.pressed, 'Back during the final read');
    assert.equal(uploads(w), 0);
    assert.notEqual(states(ui)[0], 'added');
    ui.press('enter', 'back');
    assert.equal(ui.st().screen, 'home');
    assert.notEqual(ui.st().status.link, 'down');
    assert.doesNotMatch(ui.text(), /not working/);
    assert.equal(links(w)[2].clientCloseCode, 1000);
  });
});

// ------------------------------------------------------------------ 1.2.0: item details (S1)

// The small list with more details: picture 1 with a date, a credit and a crop; pictures 2 and 3
// without full sizes (their fit is drawn from the preview's own size; picture 3's preview is turned
// by its EXIF orientation, so its size is read the other way round).
const PORTRAIT_PREVIEW = jpegBytes({ width: 200, height: 300, fill: 1500, seed: 'screens portrait preview' });
const TURNED_PREVIEW = jpegBytes({ width: 300, height: 200, orientation: 6, fill: 1500, seed: 'screens turned preview' });
function detailedList() {
  return Object.assign({}, SMALL, {
    items: SMALL.items.map((it, i) => {
      if (i === 0) { return Object.assign({}, it, { date: 'c. 1868–73', credit: 'Made-up museum, made-up gift', fit: 'crop', crop: { x: 0.5, y: 0.3 } }); }
      if (i === 1 || i === 2) {
        const copy = Object.assign({}, it, { fit: 'crop', crop: { x: 0.5, y: 0.3 } });
        delete copy.fullWidth;
        delete copy.fullHeight;
        return copy;
      }
      return it;
    })
  });
}

test('collection-loaded items carry date, credit, fit and sizes from the list; previewSizeFor gives the JPEG\'s size after a preview loads', SLOW, async () => {
  await withWorld({}, async (w) => {
    w.web.set(LISTS + 'made-up-museum.json', { body: detailedList() });
    w.web.set(SMALL.items[1].previewUrl, { body: Buffer.from(PORTRAIT_PREVIEW), type: 'image/jpeg' });
    w.web.set(SMALL.items[2].previewUrl, { body: Buffer.from(TURNED_PREVIEW), type: 'image/jpeg' });
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    const its = ui.st().collection.items;
    assert.deepEqual(its[0], { id: 'made-up-museum/small-000', title: 'A Made-Up Picture 1', artist: 'Example Painter', date: 'c. 1868–73', credit: 'Made-up museum, made-up gift',
      fit: 'crop', crop: { x: 0.5, y: 0.3 }, fullWidth: 3840, fullHeight: 2160, expectedWidth: null, mark: 'tickable' });
    assert.deepEqual([its[1].fit, its[1].crop, its[1].fullWidth, its[1].fullHeight], ['crop', { x: 0.5, y: 0.3 }, null, null]);
    assert.deepEqual([its[3].date, its[3].credit, its[3].fit, its[3].crop, its[3].fullWidth, its[3].fullHeight], [null, null, 'border', null, 3840, 2160]);
    await ui.previewsIn();
    // with no full size, the crop window comes from the preview's own size (200 x 300, also for the
    // turned 300 x 200 one); with one, from the list's
    const img = (i) => byClass(ui.tiles()[i], 'preview')[0];
    for (const i of [1, 2]) {
      assert.ok(img(i).classList.contains('fit-crop'), 'tile ' + i);
      assert.deepEqual([img(i).style.width, img(i).style.height, img(i).style.left, img(i).style.top], ['100%', '265.487%', '0%', '-30.088%'], 'tile ' + i);
    }
    assert.ok(img(0).classList.contains('fit-crop'));
    assert.deepEqual([img(0).style.width, img(0).style.height], ['100%', '100%'], 'a 3840 x 2160 picture fills the box');
    assert.ok(img(3).classList.contains('fit-border'));
    assert.equal(img(3).style.width, '');
    // the date and the artist under the title, and the details of the focused picture under the grid
    assert.equal(byClass(ui.tiles()[0], 'meta')[0].textContent, 'c. 1868–73 · Example Painter');
    assert.equal(byClass(ui.tiles()[3], 'meta')[0].textContent, 'Example Painter');
    const what = byClass(byClass(ui.doc.getElementById('app'), 'focusline')[0], 'what')[0];
    assert.equal(what.textContent, 'Example Painter · c. 1868–73 · Made-up museum, made-up gift · Fills the screen');
    screenIsClean(ui);
  });
});

test('a Frame Crop service picture carries the width its full address names to the screen; a 500 x 333 preview then says it is probably too small', SLOW, async () => {
  await withWorld({}, async (w) => {
    const entry = fx.serviceEntry('A Made-Up Field', 'Made_Up_A.jpg');
    w.web.set(PAGE, { body: fx.servicePage([entry]), type: 'text/html' });
    w.web.set(entry.thumbnailUrl, { body: Buffer.from(jpegBytes({ width: 500, height: 333, fill: 1500, seed: 'screens service preview' })), type: 'image/jpeg' });
    const ui = w.start();
    await ui.homeReady();
    await ui.open('framecrop-example-painter');
    const its = ui.st().collection.items;
    assert.equal(its.length, 1);
    assert.equal(its[0].expectedWidth, 1280);
    await ui.previewsIn();
    const what = byClass(byClass(ui.doc.getElementById('app'), 'focusline')[0], 'what')[0];
    assert.ok(what.textContent.includes('Probably too small: it would not be sent'), what.textContent);
    screenIsClean(ui);
  });
});

// ------------------------------------------------------------------ 1.2.0: coming back (S4)

test('coming back to the same picture and scroll in a 40-picture collection', SLOW, async () => {
  await withWorld({}, async (w) => {
    // the big list grows to 40 pictures on GitHub; the index still says 24
    const forty = list('made-up-big', 'Many Made-Up Pictures', 'big', 40);
    w.web.set(LISTS + 'made-up-big.json', { body: forty });
    forty.items.slice(24).forEach((it, i) => { w.web.set(it.previewUrl, { body: Buffer.from(PREVIEW(124 + i)), type: 'image/jpeg' }); });
    const ui = w.start();
    await ui.homeReady();
    const homeRow = () => byClass(ui.doc.getElementById('app'), 'entry')[1].textContent;
    assert.match(homeRow(), /24 pictures$/, 'the index count before the first open');
    await ui.open('made-up-big');
    await ui.previewsIn();
    ui.moveTo(32);
    assert.equal(ui.st().collection.topRow, 3);
    ui.press('back');
    assert.equal(ui.st().screen, 'home');
    assert.match(homeRow(), /40 pictures$/, 'the real number once loaded');
    const before = w.fetchLog.length;
    await ui.open('made-up-big');
    assert.equal(ui.focus(), 32, 'the same picture');
    assert.equal(ui.st().collection.topRow, 3, 'the same scroll');
    assert.ok(ui.tiles()[14].classList.contains('focus'));
    assert.equal(byClass(ui.tiles()[0], 'name')[0].textContent, 'A Made-Up Picture 19');
    await ui.previewsIn();
    const asked = w.fetchLog.slice(before).filter((f) => f.url.endsWith('_web.jpg')).map((f) => f.url);
    assert.deepEqual(asked, forty.items.slice(18, 36).map((it) => it.previewUrl), 'the previews of the rows on screen, those only');
    screenIsClean(ui);
  });
});

// ------------------------------------------------------------------ 1.2.0: try again, failed previews (S5)

const isCropReq = (f) => f.url.startsWith('https://' + hostOf('framecrop', 'page')) || f.url.startsWith(CROP_PICS);

test('a failed preview: No preview; Previews again asks exactly once more, a second after the last Frame Crop request; nothing is asked without the press; when it arrives the button goes', SLOW, async () => {
  await withWorld({}, async (w) => {
    const noon = CROP_PICS + 'thumb/example-painter/' + CROP_NAMES[1] + '.jpg';
    w.web.set(noon, { status: 500, body: 'made-up failure', type: 'text/plain' });
    const ui = w.start();
    await ui.homeReady();
    const at = ui.st().home.entries.findIndex((e) => e.id === 'framecrop-example-painter');
    while (ui.st().home.focus < at) { ui.press('down'); }
    ui.press('enter');
    await until('the page read', () => ui.st().collection && !ui.st().collection.loading);
    await ui.previewsIn();
    const id = ui.st().collection.items[1].id;
    assert.equal(byClass(ui.tiles()[1], 'pic')[0].textContent, 'No preview');
    await until('the failure reported', () => ui.st().collection.failed[id] === true);
    const buttons = () => byClass(ui.doc.getElementById('app'), 'btn').map((b) => b.textContent);
    assert.deepEqual(buttons(), ['Add · 0 of 20', 'Look', 'Top', 'End', 'Previews again']);
    const asks = () => w.fetchLog.filter((f) => f.url === noon);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(asks().length, 1, 'never asked again by itself');
    // moving about asks nothing either
    ui.press('right', 'right', 'left');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(asks().length, 1);
    // the website answers now; the press asks once more
    w.web.set(noon, { body: Buffer.from(PREVIEW(201)), type: 'image/jpeg' });
    ui.press('up', 'right', 'right', 'right', 'right');
    assert.equal(ui.st().collection.focus.button, 'retry');
    const before = w.fetchLog.filter(isCropReq).length;
    ui.press('enter');
    assert.equal(ui.st().collection.focus.button, 'end', 'the button went; the focus is on End');
    await until('the preview arrived', () => ui.st().collection.failed[id] !== true && byClass(ui.tiles()[1], 'preview').length === 1);
    assert.equal(asks().length, 2, 'exactly once more');
    const crop = w.fetchLog.filter(isCropReq);
    assert.equal(crop.length, before + 1, 'only that preview');
    assert.ok(crop[crop.length - 1].start >= crop[crop.length - 2].end + 995, 'a second after the last Frame Crop request');
    assert.deepEqual(buttons(), ['Add · 0 of 20', 'Look', 'Top', 'End']);
    assert.deepEqual(ui.st().collection.failed, {});
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(asks().length, 2);
    screenIsClean(ui);
  });
});

test('Read the lists again when GitHub was not readable at start', SLOW, async () => {
  await withWorld({}, async (w) => {
    w.web.set(LISTS + 'index.json', { status: 500, body: 'made-up failure', type: 'text/plain' });
    const ui = w.start();
    await ui.homeReady();
    const indexAsks = () => w.fetchLog.filter((f) => f.url === LISTS + 'index.json').length;
    assert.match(ui.text(), /Lists from the copy in the app \(GitHub could not be read\)\./);
    const rows = () => byClass(ui.doc.getElementById('app'), 'entry').map((e) => byClass(e, 'title')[0].textContent);
    assert.deepEqual(rows(), ['Example Painter (copy in the app)', 'Read the lists again', 'Check connection']);
    assert.equal(indexAsks(), 1);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(indexAsks(), 1, 'never asked again by itself');
    // GitHub answers now; the press reads the lists again
    w.web.set(LISTS + 'index.json', { body: INDEX });
    ui.press('down');
    assert.equal(ui.st().home.focus, 1);
    ui.press('enter');
    assert.equal(ui.st().screen, 'home');
    await until('the lists from GitHub', () => ui.st().home.listsFrom === 'github' && !ui.st().home.loading);
    assert.equal(indexAsks(), 2, 'one more index request, after the press');
    assert.match(ui.text(), /Lists from GitHub\./);
    assert.deepEqual(rows(), ['Example Painter', 'Many Made-Up Pictures', 'Example Painter', 'Frame Crop: all artists', 'Check connection']);
    await ui.open('made-up-big');
    assert.equal(ui.st().collection.items.length, 24);
    screenIsClean(ui);
  });
});

// ------------------------------------------------------------------ 1.2.0: the look (S7a)

// From the picture with the focus: Up (row 0) or Left (column 0) to the strip, Right to Look, Enter.
function toLook(ui) {
  ui.press(ui.focus() % 6 === 0 ? 'left' : 'up', 'right');
  assert.equal(ui.st().collection.focus.button, 'look');
  ui.press('enter');
  assert.equal(ui.st().screen, 'look');
}

test('the look never asks a Frame Crop address beyond the preview, and never a full picture', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    const at = ui.st().home.entries.findIndex((e) => e.id === 'framecrop-example-painter');
    while (ui.st().home.focus < at) { ui.press('down'); }
    ui.press('enter');
    await until('the page read', () => ui.st().collection && !ui.st().collection.loading);
    await ui.previewsIn();
    const before = w.fetchLog.filter(isCropReq).length;
    toLook(ui);
    const root = ui.doc.getElementById('app');
    assert.equal(root.className, 'look-mode');
    assert.equal(byClass(byClass(root, 'look')[0], 'preview').length, 1, 'the preview the grid has, at once');
    assert.match(ui.text(), /^1 of 3$/m);
    screenIsClean(ui);
    ui.press('right', 'right', 'right', 'left', 'down', 'up', 'enter');
    assert.equal(ui.st().look.index, 1);
    assert.equal(ui.st().collection.ticked[ui.st().collection.items[1].id], true, 'Enter in the look ticks');
    await wait(1300);
    assert.equal(w.fetchLog.filter(isCropReq).length, before, 'nothing more is asked of the website');
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.focus(), 1, 'back on the picture shown');
    assert.equal(root.className, '');
    await wait(300);
    assert.equal(w.fetchLog.filter(isCropReq).length, before);
    assert.equal(pictureFetches(w).length, 0, 'never a full picture');
    assert.ok(w.fetchLog.filter(isCropReq).every((f) => f.url === PAGE || f.url.startsWith(CROP_PICS + 'thumb/')), 'only the page and its previews');
    assert.equal(uploads(w), 0);
    screenIsClean(ui);
  });
});

test('the look on a failed picture asks once; a held Right over failed pictures asks nothing more', SLOW, async () => {
  await withWorld({}, async (w) => {
    const failing = [1, 2, 3, 4].map((i) => SMALL.items[i].previewUrl);
    failing.forEach((u) => w.web.set(u, { status: 500, body: 'made-up failure', type: 'text/plain' }));
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    await ui.previewsIn();
    const ids = ui.st().collection.items.map((it) => it.id);
    await until('the failures reported', () => [1, 2, 3, 4].every((i) => ui.st().collection.failed[ids[i]] === true));
    const asks = () => failing.map((u) => w.fetchLog.filter((f) => f.url === u).length);
    assert.deepEqual(asks(), [1, 1, 1, 1]);
    // the look on picture 1 (failed): asked once more, on this press
    ui.moveTo(1);
    toLook(ui);
    assert.equal(ui.st().look.index, 1);
    await until('asked again', () => asks()[0] === 2 && ui.st().collection.failed[ids[1]] === true);
    assert.match(ui.text(), /^No preview\. Move away and back to ask again\.$/m);
    // Right held: the fresh press asks for picture 2 once more; the repeats over 3 and 4 ask nothing
    ui.clock.t += 2000;
    ui.app.keyDown(CODES.right, false);
    for (let i = 0; i < 4; i += 1) {
      ui.clock.t += 100;
      ui.app.keyDown(CODES.right, true);
    }
    ui.clock.t += 100;
    ui.app.keyUp(CODES.right);
    assert.equal(ui.st().look.index, 4, 'it stops at the last picture');
    await until('picture 2 asked again', () => asks()[1] === 2);
    await wait(500);
    assert.deepEqual(asks(), [2, 2, 1, 1]);
    // the website answers now; a fresh Left onto picture 3 asks for it, and it shows
    w.web.set(failing[2], { body: Buffer.from(PREVIEW(3)), type: 'image/jpeg' });
    ui.press('left');
    assert.equal(ui.st().look.index, 3);
    await until('picture 3 arrived', () => ui.st().collection.failed[ids[3]] !== true && byClass(byClass(ui.doc.getElementById('app'), 'look')[0], 'preview').length === 1);
    assert.deepEqual(asks(), [2, 2, 2, 1]);
    await wait(300);
    assert.deepEqual(asks(), [2, 2, 2, 1], 'nothing more by itself');
    screenIsClean(ui);
  });
});

test('hidden while in the look with the link down, then shown: the start-up read runs again', SLOW, async () => {
  await withWorld({ scene: { art: { mode: 'refuseOpen' } } }, async (w) => {
    const ui = w.start();
    await ui.homeReady('down');
    await ui.open('made-up-museum');
    await ui.previewsIn();
    toLook(ui);
    const refusedBefore = w.tv.record.refusedOpens;
    ui.app.pageHidden();
    ui.app.pageShown();
    assert.equal(ui.st().status.link, 'connecting');
    await until('the read run again', () => w.tv.record.refusedOpens > refusedBefore && ui.st().status.link === 'down');
    assert.equal(ui.st().screen, 'look', 'the look stays on screen');
    assert.equal(uploads(w), 0);
    screenIsClean(ui);
  });
});

// ------------------------------------------------------------------ 1.2.0: holding Enter (S7b)

// The key events by hand, on the test clock: down at t (marked as a repeat or not), up at t.
const downAt = (ui, name, t, marked) => { ui.clock.t = t; return ui.app.keyDown(CODES[name], marked === true); };
const upAt = (ui, name, t) => { ui.clock.t = t; ui.app.keyUp(CODES[name]); };
const looks = (ui) => ui.app.effectsLog.filter((e) => e.type === 'look-at').length;
const idOf = (ui, i) => ui.st().collection.items[i].id;

test('hold by repeats: a tile ticks on key-down; unmarked repeats every 100 ms; at 800 ms the tick is undone and the look opens; the key-up and later repeats change nothing; a fresh Enter in the look after a second ticks', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start();
    await ui.homeReady();
    await ui.open('made-up-museum');
    await ui.previewsIn();
    ui.moveTo(2);
    const t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);
    assert.equal(ui.st().collection.ticked[idOf(ui, 2)], true, 'ticked at once, on key-down');
    for (let dt = 100; dt < 800; dt += 100) {
      downAt(ui, 'enter', t + dt);
      assert.equal(ui.st().screen, 'collection', 'not yet at ' + dt + ' ms');
      assert.equal(ui.st().collection.ticked[idOf(ui, 2)], true);
    }
    downAt(ui, 'enter', t + 800);
    assert.equal(ui.st().screen, 'look');
    assert.equal(ui.st().look.index, 2);
    assert.deepEqual(ui.st().collection.ticked, {}, 'the tick is undone');
    assert.equal(looks(ui), 1);
    // more repeats and the key-up change nothing
    for (let dt = 900; dt <= 1400; dt += 100) { downAt(ui, 'enter', t + dt); }
    upAt(ui, 'enter', t + 1450);
    await wait(900);
    assert.equal(ui.st().screen, 'look');
    assert.deepEqual(ui.st().collection.ticked, {});
    assert.equal(looks(ui), 1);
    // a fresh Enter in the look, more than a second after it opened, ticks
    downAt(ui, 'enter', t + 2000);
    upAt(ui, 'enter', t + 2100);
    assert.equal(ui.st().collection.ticked[idOf(ui, 2)], true);
    assert.equal(ui.st().screen, 'look');
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.focus(), 2);
    assert.equal(uploads(w), 0);
    assert.equal(confirms(ui), 0);
    screenIsClean(ui);
  });
});

test('hold by the timer: after one ordinary Enter press with its key-up, Enter held with no repeats opens the look after holdMs (set small)', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 60 });
    await ui.homeReady();
    await ui.open('made-up-museum');
    await ui.previewsIn();
    ui.tick(1);    // an ordinary press, with its key-up
    await wait(150);
    assert.equal(ui.st().screen, 'collection', 'a press with its key-up is no hold');
    ui.moveTo(3);
    downAt(ui, 'enter', ui.clock.t + 2000);
    assert.equal(ui.st().collection.ticked[idOf(ui, 3)], true);
    await until('the look', () => ui.st().screen === 'look');
    assert.equal(ui.st().look.index, 3);
    assert.equal(ui.st().collection.ticked[idOf(ui, 3)], undefined, 'the held press is undone');
    assert.equal(ui.st().collection.ticked[idOf(ui, 1)], true, 'the earlier tick stays');
    await wait(200);
    assert.equal(looks(ui), 1, 'once per press');
    upAt(ui, 'enter', ui.clock.t + 100);
    assert.equal(ui.st().screen, 'look');
    assert.equal(uploads(w), 0);
  });
});

test('a slow first repeat breaks only the repeats chain: once a key-up has been seen, the timer still opens the look for a key still down, and a key-up before it still stops it', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 200 });
    await ui.homeReady();
    await ui.open('made-up-museum');
    await ui.previewsIn();
    ui.tick(1);    // an ordinary press, with its key-up
    await wait(300);
    ui.moveTo(3);
    // Enter down; the first marked repeat 750 ms later (over REPEAT_GAP_MS), then every 100 ms
    let t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);
    assert.equal(ui.st().collection.ticked[idOf(ui, 3)], true);
    for (let dt = 750; dt <= 1250; dt += 100) { downAt(ui, 'enter', t + dt, true); }
    assert.equal(ui.st().screen, 'collection', 'no hold by repeats');
    await until('the look', () => ui.st().screen === 'look');
    assert.equal(ui.st().look.index, 3);
    assert.equal(ui.st().collection.ticked[idOf(ui, 3)], undefined, 'the held press is undone');
    upAt(ui, 'enter', t + 1300);
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    // the same, with the key-up at 760 ms, before the timer: no look, the tick stays
    ui.moveTo(4);
    t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);
    downAt(ui, 'enter', t + 750, true);
    upAt(ui, 'enter', t + 760);
    await wait(400);
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.ticked[idOf(ui, 4)], true, 'the tick stays');
    assert.equal(looks(ui), 1, 'only the first look');
    assert.equal(uploads(w), 0);
    assert.equal(confirms(ui), 0);
    // Check connection: the one hold was found by the timer, none by repeats
    ui.press('back');
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    downAt(ui, 'enter', ui.clock.t + 2000);
    assert.equal(ui.st().screen, 'check');
    await until('the key facts', () => ui.st().keyFacts !== null);
    assert.equal(ui.st().keyFacts.enterUpSeen, true);
    assert.equal(ui.st().keyFacts.holdsByTimer, 1);
    assert.equal(ui.st().keyFacts.holdsByRepeat, 0);
  });
});

test('no hold without evidence: the first press of a run held with no repeats and no key-up never opens the look; a press with a key-up before holdMs never does', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 60 });
    await ui.homeReady();
    // Home: Enter down, never up (no Enter key-up seen yet)
    downAt(ui, 'enter', ui.clock.t + 2000);
    await until('the collection', () => ui.st().collection && !ui.st().collection.loading);
    await ui.previewsIn();
    // the first press on a tile, held: no repeats, no key-up
    downAt(ui, 'enter', ui.clock.t + 2000);
    assert.equal(ui.st().collection.ticked[idOf(ui, 0)], true);
    await wait(300);
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.ticked[idOf(ui, 0)], true, 'the tick stays');
    assert.equal(looks(ui), 0);
    // now an Enter key-up is seen; a press that comes up before holdMs is no hold
    upAt(ui, 'enter', ui.clock.t + 100);
    const t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);
    upAt(ui, 'enter', t + 30);
    await wait(300);
    assert.equal(ui.st().screen, 'collection');
    assert.equal(ui.st().collection.ticked[idOf(ui, 0)], undefined, 'it unticked, as a press does');
    assert.equal(looks(ui), 0);
  });
});

test('arrows send key-ups and Enter never does: Enter held or not, no look opens and every separate press ticks; the Remote line says Enter releases seen: not seen yet', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 60 });
    await ui.homeReady();
    const enterNoUp = () => downAt(ui, 'enter', ui.clock.t + 2000);
    enterNoUp();
    await until('the collection', () => ui.st().collection && !ui.st().collection.loading);
    await ui.previewsIn();
    for (const i of [0, 1, 2]) {
      ui.moveTo(i);    // arrows, each with its key-up
      enterNoUp();
      await wait(200);    // held: no repeats, no key-up
      assert.equal(ui.st().screen, 'collection');
      assert.equal(ui.st().collection.ticked[idOf(ui, i)], true, 'picture ' + i + ' ticked');
    }
    assert.equal(looks(ui), 0);
    ui.press('back');
    while (ui.st().home.focus < ui.st().home.entries.length) { ui.press('down'); }
    enterNoUp();
    assert.equal(ui.st().screen, 'check');
    const remote = () => byClass(ui.doc.getElementById('app'), 'remote');
    await until('the Remote line', () => remote().length === 1);
    assert.equal(remote()[0].textContent, 'Remote: Enter releases seen: not seen yet · other key releases: yes · held keys marked by the TV: not seen yet · holds found: 0 by repeats, 0 by the timer.');
    assert.deepEqual(ui.st().keyFacts, { enterUpSeen: false, anyUpSeen: true, markedRepeats: false, holdsByRepeat: 0, holdsByTimer: 0 });
  });
});

test('a fresh Enter clears the earlier press\'s timer (press 1 with key-up, press 2 at +300 ms with no key-up: only press 2\'s timer can fire)', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 150 });
    await ui.homeReady();
    await ui.open('made-up-museum');
    await ui.previewsIn();
    ui.moveTo(1);
    const t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);          // press 1: ticks
    upAt(ui, 'enter', t + 100);
    downAt(ui, 'enter', t + 300);    // press 2: unticks, and stays down
    assert.equal(ui.st().collection.ticked[idOf(ui, 1)], undefined);
    await until('the look', () => ui.st().screen === 'look');
    assert.equal(ui.st().look.index, 1);
    assert.deepEqual(ui.st().collection.ticked, {}, 'as before press 1');
    await wait(400);
    assert.equal(looks(ui), 1, 'one timer fired');
    upAt(ui, 'enter', t + 1000);
    // a press left down with no key-up, then a fresh press elsewhere (the key came up for the TV
    // long ago by the clock): the first press's timer is gone, only the second's fires
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    const t2 = ui.clock.t + 2000;
    downAt(ui, 'enter', t2);             // press A on picture 1: ticks
    downAt(ui, 'right', t2 + 1600);      // the focus moves on (press A no longer counts)
    upAt(ui, 'right', t2 + 1650);
    downAt(ui, 'enter', t2 + 3200);      // press B on picture 2: ticks, held
    await until('the look again', () => ui.st().screen === 'look');
    assert.equal(ui.st().look.index, 2);
    assert.equal(ui.st().collection.ticked[idOf(ui, 1)], true, 'press A stays');
    assert.equal(ui.st().collection.ticked[idOf(ui, 2)], undefined, 'press B is undone');
    await wait(400);
    assert.equal(looks(ui), 2);
  });
});

test('a held Enter on Home opens a collection and nothing more; a held Enter on Add reaches Confirm and never confirms', SLOW, async () => {
  await withWorld({}, async (w) => {
    const ui = w.start({ holdMs: 60 });
    await ui.homeReady();
    ui.press('down', 'up');
    // held on Home: unmarked repeats every 100 ms for 1.5 s
    const t = ui.clock.t + 2000;
    downAt(ui, 'enter', t);
    for (let dt = 100; dt <= 1500; dt += 100) { downAt(ui, 'enter', t + dt); }
    await until('the collection', () => ui.st().collection && !ui.st().collection.loading);
    await wait(200);
    upAt(ui, 'enter', t + 1600);
    assert.equal(ui.st().screen, 'collection');
    assert.deepEqual(ui.st().collection.ticked, {}, 'nothing ticked');
    assert.equal(looks(ui), 0, 'no look');
    // held on Add: Confirm comes, nothing is confirmed, by repeats or by the timer
    ui.tick(0);
    ui.toAdd();
    const t2 = ui.clock.t + 2000;
    downAt(ui, 'enter', t2);
    for (let dt = 100; dt <= 1500; dt += 100) { downAt(ui, 'enter', t2 + dt); }
    await until('the Confirm screen', () => ui.st().screen === 'confirm');
    for (let dt = 1600; dt <= 2500; dt += 100) { downAt(ui, 'enter', t2 + dt, dt % 200 === 0); }
    await wait(300);
    assert.equal(ui.st().screen, 'confirm');
    assert.equal(confirms(ui), 0);
    assert.equal(looks(ui), 0);
    upAt(ui, 'enter', t2 + 2600);
    ui.press('back');
    assert.equal(ui.st().screen, 'collection');
    assert.equal(uploads(w), 0);
    assert.equal(pictureFetches(w).length, 0);
  });
});
