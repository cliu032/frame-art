/*
 * Where the collections come from (app/js/sources.js), against a local http server on 127.0.0.1
 * playing GitHub and the art website with made-up content:
 *   - loadIndex: GitHub good; GitHub failing, unreadable, invalid, too big or too slow falls back
 *     to the bundled copy with a plain problem; a host outside the list is refused before any
 *     request;
 *   - loadCollection for the list and framecrop kinds; it never rejects.
 * When core's app/js/net.js is present, the same is run once more through the real FrameNet.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const FrameConfig = require('../app/js/config.js');
const FrameSources = require('../app/js/sources.js');
const FrameCrop = require('../app/js/framecrop.js');
const fx = require('./helpers/sources-fixtures.js');
const { startFakeWeb, createFakeNet, createSilentNet } = require('./helpers/sources-fake-net.js');

const INDEX_URL = FrameConfig.LIST_BASE + 'index.json';
const LIST_URL = FrameConfig.LIST_BASE + 'cleveland-example.json';
const LIST_ENTRY = fx.index().collections[0];
const FC_ENTRY = fx.index().collections[1];

function withTimeouts(overrides) {
  return Object.assign({}, FrameConfig, { TIMEOUTS: Object.assign({}, FrameConfig.TIMEOUTS, overrides) });
}

let web;
test.before(async () => {
  web = await startFakeWeb();
});
test.after(async () => {
  await web.close();
});
test.beforeEach(() => {
  web.clear();
});

// ---------------------------------------------------------------- loadIndex

test('loadIndex: GitHub good', async () => {
  web.set(INDEX_URL, { body: fx.index() });
  const net = createFakeNet({ web });
  const r = await FrameSources.loadIndex({ net, bundled: fx.bundled() });
  assert.equal(r.from, 'github');
  assert.equal(r.problem, null);
  assert.deepEqual(r.index.collections.map((c) => c.id), ['cleveland-example', 'framecrop-example-painter']);
  assert.equal(r.index.collections[0].subtitle, 'Made-up museum', 'not the bundled copy');
  assert.equal(net.calls.length, 1);
  assert.deepEqual(net.calls[0], {
    url: 'https://' + fx.LISTS_HOST + '/cliu032/frame-art/main/lists/index.json',
    purpose: 'lists',
    maxBytes: FrameConfig.LIMITS.maxIndexBytes,
    timeoutMs: FrameConfig.TIMEOUTS.indexMs
  });
});

test('loadIndex: a GitHub index with a bad entry keeps the good ones and says so', async () => {
  const ix = fx.index();
  ix.collections.push({ id: 'odd', kind: 'video', title: 'T', subtitle: '' });
  web.set(INDEX_URL, { body: ix });
  const r = await FrameSources.loadIndex({ net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'github');
  assert.equal(r.index.collections.length, 2);
  assert.match(r.problem, /^Some collections were left out: /);
});

async function expectBundled(deps, re) {
  const r = await FrameSources.loadIndex(deps);
  assert.equal(r.from, 'bundled');
  assert.equal(r.index.collections[0].subtitle, 'Copy in the app');
  assert.match(r.problem, /^GitHub could not be read \(.+\), so the copy in the app is used\.$/);
  if (re) {
    assert.match(r.problem, re);
  }
  return r;
}

test('loadIndex: GitHub failing falls back to the bundled copy', async () => {
  web.set(INDEX_URL, { status: 500, body: 'oops', type: 'text/plain' });
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled() }, /500/);
});

test('loadIndex: GitHub missing (404) falls back', async () => {
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled() }, /404/);
});

test('loadIndex: unreadable JSON falls back', async () => {
  web.set(INDEX_URL, { body: '{ not json', type: 'application/json' });
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled() }, /not readable/);
});

test('loadIndex: a valid JSON that is not a valid index falls back', async () => {
  web.set(INDEX_URL, { body: { format: 'frame-art-index', version: 2, collections: [] } });
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled() }, /not valid/);
});

test('loadIndex: an index over the size limit falls back', async () => {
  const ix = fx.index();
  ix.padding = 'x'.repeat(FrameConfig.LIMITS.maxIndexBytes + 10);
  web.set(INDEX_URL, { body: ix });
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled() }, /too big/);
});

test('loadIndex: GitHub too slow falls back', async () => {
  web.set(INDEX_URL, { body: fx.index(), delayMs: 400 });
  await expectBundled({ net: createFakeNet({ web }), bundled: fx.bundled(), config: withTimeouts({ indexMs: 50 }) }, /in time/);
});

test('loadIndex: network down falls back', async () => {
  const down = await startFakeWeb();
  await down.close();
  await expectBundled({ net: createFakeNet({ web: down }), bundled: fx.bundled() }, /could not be reached/);
});

test('loadIndex: a host outside the allow-list is refused before any request', async () => {
  const net = createFakeNet({ web });
  for (const base of ['https://example.com/lists/', 'https://' + fx.LISTS_HOST + '/someone-else/frame-art/main/lists/',
    'http://' + fx.LISTS_HOST + '/cliu032/frame-art/main/lists/']) {
    web.set(base + 'index.json', { body: fx.index() });
    const cfg = Object.assign({}, FrameConfig, { LIST_BASE: base });
    const r = await FrameSources.loadIndex({ net, bundled: fx.bundled(), config: cfg });
    assert.equal(r.from, 'bundled');
    assert.match(r.problem, /GitHub could not be read/);
  }
  assert.equal(web.hits.length, 0, 'the server saw no request');
  assert.equal(net.stats().refused, 3);
  assert.equal(net.stats().requests, 0);
  await assert.rejects(net.getBytes(fx.museum('a/a_web.jpg'), { purpose: 'lists' }), (e) => e.code === 'host-not-allowed');
  assert.equal(web.hits.length, 0);
});

test('loadIndex: no usable bundled copy either gives an empty index and a problem', async () => {
  for (const bundled of [null, {}, { index: { format: 'x' } }]) {
    const r = await FrameSources.loadIndex({ net: createFakeNet({ web }), bundled });
    assert.equal(r.from, 'bundled');
    assert.deepEqual(r.index.collections, []);
    assert.match(r.problem, /the copy in the app could not be used/);
  }
});

test('loadIndex never rejects, even with a broken net', async () => {
  const nets = [null, {}, { getJson() { throw new Error('boom'); } }, { getJson() { return Promise.reject(null); } },
    { getJson() { return Promise.resolve(null); } }];
  for (const net of nets) {
    const r = await FrameSources.loadIndex({ net, bundled: fx.bundled() });
    assert.equal(r.from, 'bundled');
    assert.equal(typeof r.problem, 'string');
  }
  const r2 = await FrameSources.loadIndex();
  assert.equal(r2.from, 'bundled');
});

// ---------------------------------------------------------------- loadCollection, lists

test('loadCollection list: from GitHub', async () => {
  web.set(LIST_URL, { body: fx.list() });
  const net = createFakeNet({ web });
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net, bundled: fx.bundled() });
  assert.equal(r.from, 'github');
  assert.equal(r.problem, null);
  assert.deepEqual(r.collection, { id: 'cleveland-example', title: 'Example Painter', subtitle: 'Made-up museum', kind: 'list' });
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].id, 'cleveland-example/cma-100001');
  assert.deepEqual(net.calls[0], {
    url: LIST_URL, purpose: 'lists', maxBytes: FrameConfig.LIMITS.maxListBytes, timeoutMs: FrameConfig.TIMEOUTS.listMs
  });
});

test('loadCollection list: GitHub failing uses the bundled copy', async () => {
  web.set(LIST_URL, { status: 503, body: 'x', type: 'text/plain' });
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'bundled');
  assert.equal(r.items.length, 3);
  assert.match(r.problem, /^GitHub could not be read \(.*503.*\), so the copy in the app is used\.$/);
});

test('loadCollection list: a GitHub list with Frame Crop addresses is not used', async () => {
  const l = fx.list();
  l.items[0].fullUrl = fx.pic('full', 'Made_Up_One.jpg');
  web.set(LIST_URL, { body: l });
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'bundled');
  assert.match(r.problem, /Frame Crop/);
  assert.ok(r.items.every((i) => new URL(i.fullUrl).host === fx.MUSEUM_HOST));
});

test('loadCollection list: a list named differently from its entry is not used', async () => {
  web.set(LIST_URL, { body: fx.list('another-list') });
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'bundled');
});

test('loadCollection list: nothing on GitHub and no copy gives no items and a problem', async () => {
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net: createFakeNet({ web }), bundled: { index: fx.index(), lists: {} } });
  assert.deepEqual(r.items, []);
  assert.equal(r.from, 'bundled');
  assert.match(r.problem, /^This collection could not be loaded/);
});

test('loadCollection list: a list over the size limit falls back', async () => {
  const l = fx.list();
  l.padding = 'x'.repeat(FrameConfig.LIMITS.maxListBytes + 1);
  web.set(LIST_URL, { body: l });
  const r = await FrameSources.loadCollection(LIST_ENTRY, { net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'bundled');
  assert.match(r.problem, /too big/);
});

// ---------------------------------------------------------------- loadCollection, Frame Crop

test('loadCollection framecrop: read live from the artist page', async () => {
  web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
  const net = createFakeNet({ web });
  const r = await FrameSources.loadCollection(FC_ENTRY, { net, bundled: fx.bundled() });
  assert.equal(r.from, 'live');
  assert.equal(r.problem, null);
  assert.equal(r.collection.kind, 'framecrop');
  assert.deepEqual(r.items.map((i) => i.localId), fx.EXPECTED_STEMS);
  assert.deepEqual(net.calls.map((c) => c.purpose), ['page']);
});

test('loadCollection framecrop: page down gives a problem, never the bundled lists', async () => {
  const r = await FrameSources.loadCollection(FC_ENTRY, { net: createFakeNet({ web }), bundled: fx.bundled() });
  assert.equal(r.from, 'live');
  assert.deepEqual(r.items, []);
  assert.match(r.problem, /Frame Crop page could not be read/);
});

test('loadCollection framecrop: items capped at the collection limit', async () => {
  web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.bigPage(620), type: 'text/html' });
  const r = await FrameSources.loadCollection(FC_ENTRY, { net: createFakeNet({ web }) });
  assert.equal(r.items.length, FrameConfig.LIMITS.maxItemsPerCollection);
});

test('loadCollection never rejects', async () => {
  const silent = createSilentNet();
  const cases = [
    [null, /not known/],
    ['text', /not known/],
    [{ id: 'x', kind: 'video', title: 'T' }, /not known to this app/],
    [{ id: 'x', kind: 'list', title: 'T', file: 'other.json' }, /could not be loaded/],
    [{ id: 'x', kind: 'framecrop', title: 'T', artist: 'Bad Name' }, /not allowed/]
  ];
  for (const [entry, re] of cases) {
    const r = await FrameSources.loadCollection(entry, { net: silent, bundled: fx.bundled() });
    assert.deepEqual(r.items, []);
    assert.match(r.problem, re);
    assert.equal(typeof r.collection, 'object');
  }
  assert.equal(silent.calls.length, 0);
  const broken = await FrameSources.loadCollection(LIST_ENTRY, { net: { getJson() { throw new Error('boom'); } }, bundled: null });
  assert.deepEqual(broken.items, []);
  const nothing = await FrameSources.loadCollection(LIST_ENTRY);
  assert.deepEqual(nothing.items, []);
});

test('previewPurpose is preview', () => {
  assert.equal(FrameSources.previewPurpose({}), 'preview');
});

// ---------------------------------------------------------------- through core's FrameNet

const NET_FILE = path.join(__dirname, '..', 'app', 'js', 'net.js');

test('through the real FrameNet: GitHub, fallback, Frame Crop', { skip: !fs.existsSync(NET_FILE) && 'app/js/net.js (core) is not there yet' }, async () => {
  const FrameNet = require(NET_FILE);
  const seen = [];
  async function localFetch(url, init) {
    seen.push(url);
    const r = await fetch(web.toLocal(url), init);
    // hand back a response without the local address, as the real site would answer
    return new Response(await r.arrayBuffer(), { status: r.status, headers: r.headers });
  }
  const net = FrameNet.create({ fetch: localFetch, setTimeout, clearTimeout });
  web.set(INDEX_URL, { body: fx.index() });
  web.set(LIST_URL, { status: 500, body: 'x', type: 'text/plain' });
  web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
  const ix = await FrameSources.loadIndex({ net, bundled: fx.bundled() });
  assert.equal(ix.from, 'github');
  const list = await FrameSources.loadCollection(ix.index.collections[0], { net, bundled: fx.bundled() });
  assert.equal(list.from, 'bundled');
  assert.equal(list.items.length, 3);
  const fc = await FrameSources.loadCollection(ix.index.collections[1], { net, bundled: fx.bundled() });
  assert.equal(fc.from, 'live');
  assert.equal(fc.items.length, fx.EXPECTED_STEMS.length);
  const before = seen.length;
  const cfg = Object.assign({}, FrameConfig, { LIST_BASE: 'https://example.com/lists/' });
  const refused = await FrameSources.loadIndex({ net, bundled: fx.bundled(), config: cfg });
  assert.equal(refused.from, 'bundled');
  assert.equal(seen.length, before, 'FrameNet refused before calling fetch');
});
