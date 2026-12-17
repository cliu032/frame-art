/*
 * The Frame Crop live reader (app/js/framecrop.js) on MADE-UP artist pages only: ld+json
 * ItemList shapes, the page's own thumbnail links, &amp; and \/ escapes, duplicates, title
 * fallback, foreign hosts and the site's interface host ignored, queries dropped, bad artist
 * names, the item cap; load through a net with purpose 'page' only; and, when app/js/net.js is
 * present, the one-at-a-time rule with at least one second between Frame Crop requests (fake clock).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const FrameConfig = require('../app/js/config.js');
const FrameCrop = require('../app/js/framecrop.js');
const fx = require('./helpers/sources-fixtures.js');
const { startFakeWeb, createFakeNet, createSilentNet } = require('./helpers/sources-fake-net.js');

const ENTRY = Object.freeze({
  id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter',
  subtitle: 'Frame Crop, read live', artist: fx.ARTIST
});

test('page address and picture host come from the one host list', () => {
  assert.equal(FrameCrop.pageUrl('example-painter'), 'https://' + fx.PAGE_HOST + '/artists/example-painter');
  assert.equal(FrameCrop.PAGE_BASE, 'https://' + fx.PAGE_HOST + '/artists/');
  assert.equal(FrameCrop.PICTURE_HOST, fx.PIC_HOST);
  assert.ok(FrameConfig.checkUrl(FrameCrop.pageUrl('a-b-c1'), 'page').ok);
});

test('bad artist page names are refused', () => {
  for (const bad of ['', 'Example', 'example painter', 'example--painter', '-example', 'example-', '../etc',
    'example/painter', 'example?x=1', 'x'.repeat(101), null, 7]) {
    assert.throws(() => FrameCrop.pageUrl(bad), (e) => e.code === 'bad-list', String(bad));
  }
});

test('the made-up page gives the expected items, ld+json first, in order', () => {
  const r = FrameCrop.parsePage(fx.artistPage(), ENTRY);
  assert.deepEqual(r.items.map((i) => i.localId), fx.EXPECTED_STEMS);
  const byId = Object.fromEntries(r.items.map((i) => [i.localId, i]));

  assert.equal(byId.Made_Up_One.title, 'A Made-Up Morning');
  assert.equal(byId.Made_Up_One.fullUrl, fx.pic('full', 'Made_Up_One.jpg'));
  assert.equal(byId.Made_Up_One.previewUrl, fx.pic('thumb', 'Made_Up_One.jpg'));

  // thumbnail only: full = thumb with /thumb/ replaced by /full/ on the same host
  assert.equal(byId.Made_Up_Two.title, 'A Made-Up Evening');
  assert.equal(byId.Made_Up_Two.fullUrl, fx.pic('full', 'Made_Up_Two.jpg'));

  // no name: title from the file name; queries dropped
  assert.equal(byId.Made_Up_Three.title, 'Made Up Three');
  assert.equal(byId.Made_Up_Three.fullUrl, fx.pic('full', 'Made_Up_Three.jpg'));
  assert.equal(byId.Made_Up_Three.previewUrl, fx.pic('thumb', 'Made_Up_Three.jpg'));

  // hasPart ItemList with an ImageObject directly, thumbnail as a list
  assert.equal(byId.Made_Up_Four.title, 'A Made-Up Harbour');

  // srcset with &amp; in the query: one item, query dropped
  assert.equal(byId.Made_Up_Five.previewUrl, fx.pic('thumb', 'Made_Up_Five.jpg'));
  assert.equal(byId.Made_Up_Five.fullUrl, fx.pic('full', 'Made_Up_Five.jpg'));
  assert.equal(byId.Made_Up_Five.title, 'Made Up Five');

  // \/ escapes and %20 in the file name
  assert.equal(byId.Made_Up_Six.title, 'Made Up Six');
  assert.equal(byId.Made_Up_Six.fullUrl, fx.pic('full', 'Made%20Up%20Six.jpg'));

  // protocol-relative link, .jpeg
  assert.equal(byId.Made_Up_Seven.fullUrl, fx.pic('full', 'Made_Up_Seven.jpeg'));

  for (const it of r.items) {
    assert.equal(it.collectionId, ENTRY.id);
    assert.equal(it.id, ENTRY.id + '/' + it.localId);
    assert.equal(it.sourceKind, 'framecrop');
    assert.equal(it.fit, 'auto');
    assert.equal(it.crop, null);
    assert.equal(it.licence, 'public domain (as the site states)');
    assert.equal(it.credit, 'Frame Crop');
    assert.equal(it.artist, 'Example Painter');
    assert.equal(it.fullWidth, null);
    assert.ok(FrameConfig.checkUrl(it.previewUrl, 'preview').ok);
    assert.ok(FrameConfig.checkUrl(it.fullUrl, 'picture').ok);
    assert.equal(new URL(it.previewUrl).host, fx.PIC_HOST);
    assert.equal(new URL(it.fullUrl).host, fx.PIC_HOST);
    assert.ok(new URL(it.previewUrl).pathname.startsWith('/thumb/'));
    assert.ok(new URL(it.fullUrl).pathname.startsWith('/full/'));
    assert.equal(new URL(it.fullUrl).search, '');
  }
  assert.ok(r.problems.some((p) => /could not be read/.test(p)), 'the broken ld+json block is reported');
  assert.ok(r.problems.some((p) => /no usable picture address/.test(p)));
});

test('foreign hosts, the interface host, other folders, http, png and deeper paths are ignored', () => {
  const r = FrameCrop.parsePage(fx.artistPage(), ENTRY);
  const all = r.items.map((i) => i.previewUrl + ' ' + i.fullUrl).join(' ');
  for (const word of ['example.com', 'example.org', 'example.net', fx.INTERFACE_HOST, 'other-painter', 'Plain',
    'Not_A_Jpeg', 'Too_Deep', 'Api_Only', 'Hidden', 'Foreign', 'Proxy']) {
    assert.equal(all.indexOf(word), -1, word);
  }
});

test('duplicates are removed by the full picture address', () => {
  const one = fx.pic('thumb', 'Made_Up_One.jpg');
  const html = '<img src="' + one + '"><img src="' + one + '?w=2"><img src="' + one.replace('Made_Up_One', 'Made%5FUp%5FOne') + '">' +
    '<script type="application/ld+json">' + JSON.stringify({
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ImageObject', name: 'Named', contentUrl: fx.pic('full', 'Made_Up_One.jpg'), thumbnailUrl: one }]
    }) + '</script>';
  const r = FrameCrop.parsePage(html, ENTRY);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].title, 'Named', 'the ld+json entry wins over the bare link');
});

test('local ids are made safe and unique', () => {
  const html = ['Café_(1890).jpg', 'Caf%C3%A9_(1890).jpg', 'A,B.jpg', 'A;B.jpg'].map((f) => '<img src="' + fx.pic('thumb', f) + '">').join('');
  const r = FrameCrop.parsePage(html, ENTRY);
  const ids = r.items.map((i) => i.localId);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) {
    assert.match(id, /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/);
  }
});

test('a page with nothing usable gives no items and a plain problem', () => {
  for (const html of [fx.emptyPage(), '', '<html></html>', null]) {
    const r = FrameCrop.parsePage(html, ENTRY);
    assert.deepEqual(r.items, []);
    assert.match(r.problems[0], /No pictures could be found on the Frame Crop page/);
  }
});

test('items are capped at the collection limit', () => {
  const max = FrameConfig.LIMITS.maxItemsPerCollection;
  const r = FrameCrop.parsePage(fx.bigPage(max + 37), ENTRY);
  assert.equal(r.items.length, max);
  assert.ok(r.problems.some((p) => /more than 500/.test(p)));
});

test('load asks the artist page once, through net, with purpose page only', async () => {
  const web = await startFakeWeb();
  try {
    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
    const net = createFakeNet({ web });
    const r = await FrameCrop.load(ENTRY, { net });
    assert.equal(r.problem, null);
    assert.deepEqual(r.items.map((i) => i.localId), fx.EXPECTED_STEMS);
    assert.equal(net.calls.length, 1);
    assert.equal(net.calls[0].purpose, 'page');
    assert.equal(net.calls[0].url, 'https://' + fx.PAGE_HOST + '/artists/' + fx.ARTIST);
    assert.equal(net.calls[0].maxBytes, FrameConfig.LIMITS.maxPageBytes);
    assert.equal(net.calls[0].timeoutMs, FrameConfig.TIMEOUTS.pageMs);
    assert.deepEqual(web.hits.map((h) => h.host + h.path), [fx.PAGE_HOST + '/artists/' + fx.ARTIST]);
    // the screens then ask each preview with purpose 'preview' through the same net
    web.set(r.items[0].previewUrl, { body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), type: 'image/jpeg' });
    const p = await net.getBytes(r.items[0].previewUrl, { purpose: 'preview' });
    assert.equal(p.bytes.byteLength, 4);
    assert.deepEqual(net.calls.map((c) => c.purpose), ['page', 'preview']);
  } finally {
    await web.close();
  }
});

test('load never rejects: page missing, network down, bad name, no net', async () => {
  const web = await startFakeWeb();
  try {
    const net = createFakeNet({ web });
    const missing = await FrameCrop.load(ENTRY, { net });
    assert.deepEqual(missing.items, []);
    assert.match(missing.problem, /^The Frame Crop page could not be read: /);

    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.emptyPage(), type: 'text/html' });
    const empty = await FrameCrop.load(ENTRY, { net });
    assert.deepEqual(empty.items, []);
    assert.match(empty.problem, /No pictures could be found/);

    const silent = createSilentNet();
    const bad = await FrameCrop.load(Object.assign({}, ENTRY, { artist: '../x' }), { net: silent });
    assert.deepEqual(bad.items, []);
    assert.match(bad.problem, /artist page name is not allowed/);
    assert.equal(silent.calls.length, 0, 'a bad name is refused before any request');

    const throwing = { getText() { throw new Error('boom'); } };
    const t = await FrameCrop.load(ENTRY, { net: throwing });
    assert.match(t.problem, /could not be read/);

    const none = await FrameCrop.load(ENTRY, {});
    assert.match(none.problem, /cannot reach/);
  } finally {
    await web.close();
  }
});

test('nothing from the page is kept: two loads ask twice', async () => {
  const web = await startFakeWeb();
  try {
    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
    const net = createFakeNet({ web });
    await FrameCrop.load(ENTRY, { net });
    await FrameCrop.load(ENTRY, { net });
    assert.equal(web.hits.length, 2);
  } finally {
    await web.close();
  }
});

test('the parser source names no outside address and no private interface', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'js', 'framecrop.js'), 'utf8');
  assert.equal(/https?:\/\/[a-z]/i.test(src.replace(/^\s*\*.*$/gm, '')), false, 'no address literal in code');
  assert.equal(src.indexOf(fx.INTERFACE_HOST), -1);
  assert.equal(/fetch\s*\(|XMLHttpRequest|localStorage|indexedDB/.test(src), false);
});

// ---------------------------------------------------------------- spacing, through core's FrameNet

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      seq += 1;
      timers.set(seq, { at: now + Math.max(0, Number(ms) || 0), fn, seq });
      return seq;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async settle(promises, maxSteps) {
      let done = false;
      const all = Promise.allSettled(promises).then((r) => { done = true; return r; });
      for (let step = 0; step < (maxSteps || 10000) && !done; step += 1) {
        for (let i = 0; i < 5; i += 1) {
          await new Promise((r) => setImmediate(r));
        }
        if (done) { break; }
        let next = null;
        for (const t of timers.values()) {
          if (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq)) { next = t; }
        }
        if (!next) { continue; }
        timers.delete(next.seq);
        now = Math.max(now, next.at);
        next.fn();
      }
      return all;
    }
  };
}

const NET_FILE = path.join(__dirname, '..', 'app', 'js', 'net.js');

test('Frame Crop requests through FrameNet: one at a time, at least 1 s apart (fake clock)', { skip: !fs.existsSync(NET_FILE) && 'app/js/net.js (core) is not there yet' }, async () => {
  const FrameNet = require(NET_FILE);
  const clock = fakeClock();
  const log = [];
  let open = 0;
  let maxOpen = 0;
  const page = fx.artistPage();
  function fakeFetch(url) {
    const entry = { url, start: clock.now(), end: null };
    log.push(entry);
    open += 1;
    maxOpen = Math.max(maxOpen, open);
    return new Promise((resolve) => {
      clock.setTimeout(() => {
        entry.end = clock.now();
        open -= 1;
        const isPage = url.indexOf('/artists/') !== -1;
        const failing = url.indexOf('Made_Up_Two') !== -1;
        resolve(new Response(isPage ? page : new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          status: failing ? 404 : 200,
          headers: { 'content-type': isPage ? 'text/html' : 'image/jpeg' }
        }));
      }, 250);
    });
  }
  const net = FrameNet.create({ fetch: fakeFetch, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now });
  const first = FrameCrop.load(ENTRY, { net });
  const results = await clock.settle([first]);
  const items = results[0].value.items;
  assert.equal(items.length, fx.EXPECTED_STEMS.length);
  const previews = items.slice(0, 4).map((it) => net.getBytes(it.previewUrl, { purpose: 'preview' }));
  const settled = await clock.settle(previews);
  assert.equal(settled[1].status, 'rejected', 'the made-up 404 fails');
  assert.equal(settled[0].status, 'fulfilled');
  assert.equal(log.length, 5);
  assert.equal(maxOpen, 1, 'never two Frame Crop requests at once');
  for (let i = 1; i < log.length; i += 1) {
    assert.ok(log[i].start - log[i - 1].end >= FrameConfig.LIMITS.frameCropGapMs,
      'request ' + i + ' started ' + (log[i].start - log[i - 1].end) + ' ms after the one before ended');
  }
});
