/*
 * The Frame Crop live reader (app/js/framecrop.js) on MADE-UP artist pages only: ld+json
 * ItemList shapes, the page's own thumbnail links, &amp; and \/ escapes, duplicates, title
 * fallback, foreign hosts and the site's interface host ignored, queries dropped, bad artist
 * names, the item cap; load through a net with purpose 'page' only; and, when app/js/net.js is
 * present, the one-at-a-time rule with at least one second between Frame Crop requests (fake clock).
 * Frame Crop: all artists: the site map reader (parseSitemap, loadArtists) on a MADE-UP site map
 * in the standard format, with invented names only.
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

// ---------------------------------------------------------------- Frame Crop: all artists (made-up site map)

const PAGE = (name) => 'https://' + fx.PAGE_HOST + '/artists/' + name;

test('the site map address comes from the one host list and passes only as a site map', () => {
  assert.equal(FrameCrop.SITEMAP_URL, 'https://' + fx.PAGE_HOST + '/sitemap.xml');
  const r = FrameConfig.checkUrl(FrameCrop.SITEMAP_URL, 'sitemap');
  assert.equal(r.ok, true);
  assert.equal(r.group, 'framecrop');
  assert.equal(FrameConfig.checkUrl(FrameCrop.SITEMAP_URL, 'page').ok, false);
  assert.equal(FrameCrop.ARTIST_ID_PREFIX, 'framecrop-artist-');
  assert.equal(FrameCrop.MAX_ARTISTS, 500);
  assert.equal(FrameCrop.MAX_LOCS, 50000);
});

test('artistTitle: each part of the page name gets a first capital', () => {
  assert.equal(FrameCrop.artistTitle('example-painter'), 'Example Painter');
  assert.equal(FrameCrop.artistTitle('example-van-painter'), 'Example Van Painter');
  assert.equal(FrameCrop.artistTitle('artist-2'), 'Artist 2');
  assert.equal(FrameCrop.artistTitle('made-up'), 'Made Up');
});

test('parseSitemap: only artist pages, sorted, with titles, ids and the Frame Crop shape', () => {
  const r = FrameCrop.parseSitemap(fx.sitemapText());
  assert.equal(r.problem, null);
  assert.equal(r.note, null);
  assert.deepEqual(r.entries.map((e) => e.artist),
    ['another-example-painter', 'example-painter', 'example-van-painter', 'made-up-landscapist']);
  assert.deepEqual(r.entries.map((e) => e.title),
    ['Another Example Painter', 'Example Painter', 'Example Van Painter', 'Made Up Landscapist']);
  for (const e of r.entries) {
    assert.deepEqual(Object.keys(e).sort(), ['artist', 'id', 'kind', 'subtitle', 'title']);
    assert.equal(e.id, 'framecrop-artist-' + e.artist);
    assert.equal(e.kind, 'framecrop');
    assert.equal(e.subtitle, 'Frame Crop, read live');
    assert.match(e.id, /^[a-z0-9][a-z0-9-]{0,62}$/);
    assert.equal(FrameCrop.pageUrl(e.artist), PAGE(e.artist), 'the existing page reader takes it as it is');
  }
});

test('parseSitemap ignores every address that is not an artist page, and reads odd but valid writing', () => {
  const name46 = 'made-up-' + 'a'.repeat(38);   // 46 characters: its id is exactly 63
  const name47 = 'made-up-' + 'a'.repeat(39);
  assert.equal(name46.length, 46);
  const ignored = [
    'http://' + fx.PAGE_HOST + '/artists/made-up-http',
    'https://example.com/artists/made-up-other-host',
    'https://' + fx.INTERFACE_HOST + '/artists/made-up-interface',
    PAGE('made-up-query') + '?x=1',
    PAGE('made-up-hash') + '#top',
    PAGE('made-up-slash') + '/',
    PAGE('Made-Up-Capitals'),
    PAGE('made-up-deep') + '/more',
    PAGE('made--up-double'),
    PAGE('a&b'),
    'https://' + fx.PAGE_HOST + ':8443/artists/made-up-port',
    PAGE(name47)
  ];
  const extra = [
    '<url><LOC>' + PAGE('example-upper-tag') + '</LOC></url>',
    '<url><loc>\n    ' + PAGE('example-spaced') + '\n  </loc></url>',
    '<url><loc >' + PAGE('example-loose-tag') + '</loc ></url>',
    '<url><loc>' + 'https://' + fx.PAGE_HOST + '/./artists/example-painter' + '</loc></url>',
    '<url><loc>' + PAGE('example-painter') + '</loc></url>',
    '<url><loc><![CDATA[' + PAGE('made-up-in-cdata') + ']]></loc></url>',
    '<url><loc>' + PAGE('made-up-entity').replace('made-up', 'made&#45;up') + '</loc></url>',
    '<image:loc>' + PAGE('example-image-tag') + '</image:loc>'
  ].join('\n');
  // dot segments: the page name is taken from the checked (normal) address, never from the raw text
  const dotted = ['https://' + fx.PAGE_HOST + '/artists/./made-up-dotted', 'https://' + fx.PAGE_HOST + '/artists/../artists/made-up-undotted'];
  const r = FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter', name46], locs: ignored.concat(dotted), extra }));
  const names = r.entries.map((e) => e.artist);
  assert.deepEqual(names, ['example-loose-tag', 'example-painter', 'example-spaced', 'example-upper-tag', 'made-up-dotted', 'made-up-undotted', name46].sort());
  const dot = r.entries.filter((e) => e.artist === 'made-up-dotted')[0];
  assert.equal(dot.title, 'Made Up Dotted');
  assert.equal(dot.id, 'framecrop-artist-made-up-dotted');
  assert.equal(names.filter((n) => n === 'example-painter').length, 1, 'duplicates once, /./ in its normal form');
  for (const bad of ['made-up-http', 'made-up-other-host', 'made-up-interface', 'made-up-query', 'made-up-hash', 'made-up-slash',
    'made-up-deep', 'made-up-in-cdata', 'made-up-entity', 'made-up-port', 'example-image-tag']) {
    assert.ok(!names.some((n) => n.indexOf(bad) !== -1), bad);
  }
  assert.ok(!names.includes(name47), 'a name whose collection id would pass 63 characters is ignored');
  assert.ok(!names.some((n) => /[A-Z&]/.test(n)));
  // the pages of the site that are not artists
  assert.ok(!r.entries.some((e) => /^(|artists|popular)$/.test(e.artist)));
});

test('parseSitemap: the five XML escapes are undone before the address check', () => {
  // escaped, the & would make no address at all; undone, the address is refused by the page rule
  const r = FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter'], locs: [PAGE('made-up') + '?a=1&b=2'] }));
  assert.deepEqual(r.entries.map((e) => e.artist), ['example-painter']);
  // an escaped quote or angle bracket never becomes part of a name
  const r2 = FrameCrop.parseSitemap('<urlset><url><loc>' + PAGE('example-painter') + '&quot;&gt;&lt;&apos;</loc></url></urlset>');
  assert.deepEqual(r2.entries, []);
  assert.equal(r2.problem, 'The Frame Crop site map lists no artist pages.');
});

test('parseSitemap: plain problems for no urlset, a site map of site maps, no artist pages; the 500 cap', () => {
  for (const t of ['', null, 7, '<html><body>made-up</body></html>', '<urlsetx></urlsetx>', '{"urlset": 1}']) {
    const r = FrameCrop.parseSitemap(t);
    assert.deepEqual(r.entries, []);
    assert.equal(r.problem, 'The Frame Crop site map could not be read.', String(t));
  }
  const idx = '<?xml version="1.0"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>' +
    'https://' + fx.PAGE_HOST + '/sitemap-made-up.xml</loc></sitemap></sitemapindex>';
  assert.equal(FrameCrop.parseSitemap(idx).problem,
    'The Frame Crop site map points to other site maps, which the app does not read.');
  const none = FrameCrop.parseSitemap(fx.sitemapText({ names: [] }));
  assert.deepEqual(none.entries, []);
  assert.equal(none.problem, 'The Frame Crop site map lists no artist pages.');
  const many = FrameCrop.parseSitemap(fx.sitemapText({ names: fx.madeUpNames(501) }));
  assert.equal(many.entries.length, 500);
  assert.equal(many.problem, null);
  assert.equal(many.note, 'The site map lists 501 artists; only the first 500 are shown (up to the letter M).');
  const sorted = fx.madeUpNames(501).sort().slice(0, 500);
  assert.deepEqual(many.entries.map((e) => e.artist), sorted, 'the first 500 by page name');
  assert.equal(FrameCrop.parseSitemap(fx.sitemapText({ names: fx.madeUpNames(500) })).note, null);
});

test('parseSitemap: a 1 MiB text of unclosed loc tags is read quickly and gives nothing', () => {
  const text = '<urlset>' + '<loc>'.repeat(Math.ceil(1048576 / 5)) + '</urlset>';
  const t0 = Date.now();
  const r = FrameCrop.parseSitemap(text);
  const took = Date.now() - t0;
  assert.ok(took < 500, 'took ' + took + ' ms');
  assert.deepEqual(r.entries, []);
  const long = '<urlset><loc>' + 'a'.repeat(1048576) + '</urlset>';
  const t1 = Date.now();
  assert.deepEqual(FrameCrop.parseSitemap(long).entries, []);
  assert.ok(Date.now() - t1 < 500);
});

test('loadArtists asks the site map once, through net, purpose sitemap, with its limits; never rejects', async () => {
  const web = await startFakeWeb();
  try {
    web.set(FrameCrop.SITEMAP_URL, { body: fx.sitemapText(), type: 'application/xml' });
    const net = createFakeNet({ web });
    const r = await FrameCrop.loadArtists({ net });
    assert.equal(r.problem, null);
    assert.equal(r.entries.length, 4);
    assert.equal(net.calls.length, 1);
    assert.deepEqual(net.calls[0], {
      url: FrameCrop.SITEMAP_URL, purpose: 'sitemap',
      maxBytes: FrameConfig.LIMITS.maxSitemapBytes, timeoutMs: FrameConfig.TIMEOUTS.sitemapMs
    });
    assert.deepEqual(web.hits.map((h) => h.host + h.path), [fx.PAGE_HOST + '/sitemap.xml']);

    web.set(FrameCrop.SITEMAP_URL, { status: 500, body: 'made-up failure', type: 'text/plain' });
    const failed = await FrameCrop.loadArtists({ net });
    assert.deepEqual(failed.entries, []);
    assert.equal(failed.problem, 'The Frame Crop site map could not be read: The website answered 500.');

    const throwing = { getText() { throw new Error('boom'); } };
    assert.equal((await FrameCrop.loadArtists({ net: throwing })).problem, 'The Frame Crop site map could not be read: boom');
    const quiet = { getText() { return Promise.reject({}); } };
    assert.equal((await FrameCrop.loadArtists({ net: quiet })).problem, 'The Frame Crop site map could not be read: no answer');
    assert.equal((await FrameCrop.loadArtists({})).problem, 'The app cannot reach the internet here.');
    assert.equal((await FrameCrop.loadArtists()).problem, 'The app cannot reach the internet here.');
    const odd = { getText() { return Promise.resolve(null); } };
    assert.equal((await FrameCrop.loadArtists({ net: odd })).problem, 'The Frame Crop site map could not be read.');
  } finally {
    await web.close();
  }
});

test('an artist from the site map opens with the existing page reader', async () => {
  const web = await startFakeWeb();
  try {
    web.set(FrameCrop.SITEMAP_URL, { body: fx.sitemapText(), type: 'application/xml' });
    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
    const net = createFakeNet({ web });
    const list = await FrameCrop.loadArtists({ net });
    const entry = list.entries.find((e) => e.artist === fx.ARTIST);
    const r = await FrameCrop.load(entry, { net });
    assert.equal(r.problem, null);
    assert.deepEqual(r.items.map((i) => i.localId), fx.EXPECTED_STEMS);
    assert.ok(r.items.every((i) => i.collectionId === 'framecrop-artist-' + fx.ARTIST));
    assert.deepEqual(net.calls.map((c) => c.purpose), ['sitemap', 'page']);
  } finally {
    await web.close();
  }
});

test('the site map, then an artist page, through FrameNet: one at a time, at least 1 s apart (fake clock)', async () => {
  const FrameNet = require(NET_FILE);
  const clock = fakeClock();
  const log = [];
  let open = 0;
  let maxOpen = 0;
  const map = fx.sitemapText();
  const page = fx.artistPage();
  function fakeFetch(url, init) {
    const entry = { url, init, start: clock.now(), end: null };
    log.push(entry);
    open += 1;
    maxOpen = Math.max(maxOpen, open);
    return new Promise((resolve) => {
      clock.setTimeout(() => {
        entry.end = clock.now();
        open -= 1;
        const isMap = url.endsWith('/sitemap.xml');
        resolve(new Response(isMap ? map : page, { status: 200, headers: { 'content-type': isMap ? 'application/xml' : 'text/html' } }));
      }, 300);
    });
  }
  const net = FrameNet.create({ fetch: fakeFetch, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now });
  const first = await clock.settle([FrameCrop.loadArtists({ net })]);
  const entry = first[0].value.entries.find((e) => e.artist === fx.ARTIST);
  const second = await clock.settle([FrameCrop.load(entry, { net })]);
  assert.equal(second[0].value.items.length, fx.EXPECTED_STEMS.length);
  assert.deepEqual(log.map((l) => l.url), [FrameCrop.SITEMAP_URL, FrameCrop.pageUrl(fx.ARTIST)]);
  assert.equal(maxOpen, 1);
  assert.ok(log[1].start - log[0].end >= FrameConfig.LIMITS.frameCropGapMs,
    'the page started ' + (log[1].start - log[0].end) + ' ms after the site map ended');
  assert.equal(log[0].init.headers, undefined, 'no made-up headers');
});

// ------------------------------------------------------------------ 1.2.0: the notes say what is left out (S5)

test('parseSitemap counts the artist pages it cannot use and says so', () => {
  // made-up names, made at run time: too long for an id (example- and 60 letters), and one with
  // other characters, which the page rule turns away before it is ever a name
  const long = (c) => 'example-' + c.repeat(60);
  const odd = 'https://' + fx.PAGE_HOST + '/artists/' + 'Example_' + 'painter';
  const two = FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter', long('a'), long('b'), long('a')], locs: [odd] }));
  assert.deepEqual(two.entries.map((e) => e.artist), ['example-painter']);
  assert.equal(two.problem, null);
  assert.equal(two.note, '2 artist pages have names too long for this app, so they are left out.', 'each counted once');
  assert.ok(!/other characters/.test(two.note), 'the note names only what it counts');
  const one = FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter', long('c')] }));
  assert.equal(one.note, '1 artist page has a name too long for this app, so it is left out.');
  assert.equal(FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter'], locs: [odd] })).note, null, 'a page the rule turns away is not an artist page');
  // both: the two sentences, the cut first
  const both = FrameCrop.parseSitemap(fx.sitemapText({ names: fx.madeUpNames(501).concat([long('d')]) }));
  assert.equal(both.entries.length, 500);
  assert.equal(both.note, 'The site map lists 501 artists; only the first 500 are shown (up to the letter M). ' +
    '1 artist page has a name too long for this app, so it is left out.');
  // the last name kept starts with a digit: '#'
  const digits = Array.from({ length: 502 }, (_, i) => String(i).padStart(3, '0') + '-made-up');
  assert.equal(FrameCrop.parseSitemap(fx.sitemapText({ names: digits })).note, 'The site map lists 502 artists; only the first 500 are shown (up to the letter #).');
  // nothing left out: no note; MAX_ARTISTS is still 500
  assert.equal(FrameCrop.parseSitemap(fx.sitemapText({ names: ['example-painter'] })).note, null);
  assert.equal(FrameCrop.MAX_ARTISTS, 500);
});

// ---------------------------------------------------------------- Frame Crop's picture service (1.2.1, made-up pages)

const PIC_ONE = { '@type': 'ImageObject', name: 'A Made-Up Morning', contentUrl: fx.pic('full', 'Made_Up_One.jpg'), thumbnailUrl: fx.pic('thumb', 'Made_Up_One.jpg') };
const PIC_TWO = { '@type': 'ImageObject', name: 'A Made-Up Evening', contentUrl: fx.pic('full', 'Made_Up_Two.jpg'), thumbnailUrl: fx.pic('thumb', 'Made_Up_Two.jpg') };
const SVC_A = fx.serviceEntry('A Made-Up Field', 'Made_Up_A.jpg');
const SVC_B = fx.serviceEntry('A Made-Up Bay', 'Made_Up_B.jpg', fx.THUMB_IN(3840, 'Made_Up_B.jpg'));
const SVC_C = fx.serviceEntry('A Made-Up Hill', 'Made_Up_C.jpg', fx.ORIG_IN('Made_Up_C.jpg'));
const NOT_JPEG_ONE = '1 picture on this page is not a JPEG file, so it is left out.';

test('service entries become items with both addresses exactly as given, in page order', () => {
  const r = FrameCrop.parsePage(fx.servicePage([PIC_ONE, SVC_A, PIC_TWO, SVC_B, SVC_C]), ENTRY);
  assert.deepEqual(r.items.map((i) => i.localId), ['Made_Up_One', 'Made_Up_A', 'Made_Up_Two', 'Made_Up_B', 'Made_Up_C']);
  assert.equal(r.note, null);
  const byId = Object.fromEntries(r.items.map((i) => [i.localId, i]));
  for (const [id, given] of [['Made_Up_A', SVC_A], ['Made_Up_B', SVC_B], ['Made_Up_C', SVC_C]]) {
    const it = byId[id];
    assert.equal(it.previewUrl, given.thumbnailUrl);
    assert.equal(it.fullUrl, given.contentUrl);
    assert.equal(it.credit, 'Wikimedia Commons, via Frame Crop');
    assert.equal(it.title, given.name);
    for (const [u, purpose] of [[it.previewUrl, 'preview'], [it.fullUrl, 'picture']]) {
      const c = FrameConfig.checkUrl(u, purpose);
      assert.equal(c.ok, true);
      assert.equal(c.redirect, 'landing');
    }
  }
  assert.equal(FrameCrop.CREDIT_SERVICE, 'Wikimedia Commons, via Frame Crop');
  for (const it of r.items) {
    assert.equal(it.licence, 'public domain (as the site states)');
    assert.equal(it.artist, 'Example Painter');
    assert.equal(it.sourceKind, 'framecrop');
    assert.equal(it.fit, 'auto');
    assert.equal(it.crop, null);
  }
  assert.equal(byId.Made_Up_One.credit, 'Frame Crop');
  assert.equal(byId.Made_Up_Two.credit, 'Frame Crop');
  // the width the full service address names; none for a Commons original or the picture host
  assert.deepEqual(r.items.map((i) => i.expectedWidth), [null, 1280, null, 3840, null]);
  // the picture-host items are exactly what the same entries give on a page without service entries
  const plain = FrameCrop.parsePage(fx.servicePage([PIC_ONE, PIC_TWO]), ENTRY);
  assert.deepEqual([byId.Made_Up_One, byId.Made_Up_Two], plain.items);
});

test('a service picture\'s title: the page\'s name, or the Commons file name when the name is that cut short or missing', () => {
  const file = 'Made_Up_Painter_-_A_Long_Made_Up_Title.jpg';
  const cases = [
    [fx.serviceEntry('Made Up Painter - A Long Made Up Ti', file), 'Made Up Painter - A Long Made Up Title'],
    [fx.serviceEntry('made up PAINTER - a long made up ti', file.replace('Title', 'Title_Two')), 'Made Up Painter - A Long Made Up Title Two'],
    [fx.serviceEntry('Dawn over the made-up bay', 'Made_Up_Bay.jpg'), 'Dawn over the made-up bay'],
    [fx.serviceEntry(null, 'Made_Up_%28Dawn%29.jpg'), 'Made Up (Dawn)'],
    [fx.serviceEntry('   ', 'Made_Up_What%3F.jpg'), 'Made Up What?']
  ];
  const r = FrameCrop.parsePage(fx.servicePage(cases.map((c) => c[0])), ENTRY);
  assert.deepEqual(r.items.map((i) => i.title), cases.map((c) => c[1]));
  const ids = r.items.map((i) => i.localId);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) { assert.match(id, /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/); }
});

test('left out: not JPEG, only one usable address; one plain note', () => {
  const png = fx.serviceEntry('A Made-Up Plan', 'Made_Up_Plan.png');
  const previewOnly = { '@type': 'ImageObject', name: 'Only a preview', thumbnailUrl: fx.SVC(fx.THUMB_IN(500, 'Made_Up_Lone.jpg')) };
  const mixed = { '@type': 'ImageObject', name: 'Mixed', thumbnailUrl: fx.SVC(fx.THUMB_IN(500, 'Made_Up_Mixed.jpg')), contentUrl: fx.pic('full', 'Made_Up_Mixed.jpg') };
  const foreign = fx.serviceEntry('Foreign inner', 'Made_Up_Foreign.jpg');
  foreign.thumbnailUrl = fx.SVC(fx.THUMB_IN(500, 'Made_Up_Foreign.jpg').replace('upload.wikimedia.org', 'example.org'));
  foreign.contentUrl = fx.SVC(fx.THUMB_IN(1280, 'Made_Up_Foreign.jpg').replace('upload.wikimedia.org', 'example.org'));
  const r = FrameCrop.parsePage(fx.servicePage([SVC_A, png, previewOnly, mixed, foreign]), ENTRY);
  assert.deepEqual(r.items.map((i) => i.localId), ['Made_Up_A']);
  const sentences = [NOT_JPEG_ONE, '3 pictures on this page have no usable preview or full picture address, so they are left out.'];
  assert.equal(r.note, sentences.join(' '));
  for (const s of sentences) { assert.ok(r.problems.includes(s), s); }
  // the other forms
  const two = FrameCrop.parsePage(fx.servicePage([SVC_A, png, fx.serviceEntry('x', 'Made_Up_Scan.tif'), previewOnly]), ENTRY);
  assert.equal(two.note, '2 pictures on this page are not JPEG files, so they are left out. ' +
    '1 picture on this page has no usable preview or full picture address, so it is left out.');
  const half = FrameCrop.parsePage(fx.servicePage([SVC_A, mixed]), ENTRY);
  assert.equal(half.note, '1 picture on this page has no usable preview or full picture address, so it is left out.');
  const pngs = FrameCrop.parsePage(fx.servicePage([SVC_A, png, fx.serviceEntry('y', 'Made_Up_Plan_Two.png')]), ENTRY);
  assert.equal(pngs.note, '2 pictures on this page are not JPEG files, so they are left out.');
  // a page with only PNG service entries still says no pictures were found
  const none = FrameCrop.parsePage(fx.servicePage([png]), ENTRY);
  assert.deepEqual(none.items, []);
  assert.equal(none.problems[0], 'No pictures could be found on the Frame Crop page.');
  // the fixture page of 1.2.0 has no note
  assert.equal(FrameCrop.parsePage(fx.artistPage(), ENTRY).note, null);
});

test('a picture-host preview with a service full address is read the picture-host way, as in 1.2.0; the note counts only what is left out', () => {
  const hostThumb = { '@type': 'ImageObject', name: 'Made up A', thumbnailUrl: fx.pic('thumb', 'made-up-a.jpg'), contentUrl: fx.SVC(fx.THUMB_IN(1280, 'Made_Up.jpg')) };
  const mixed = { '@type': 'ImageObject', name: 'Mixed', thumbnailUrl: fx.SVC(fx.THUMB_IN(500, 'Made_Up_Mixed.jpg')), contentUrl: fx.pic('full', 'Made_Up_Mixed.jpg') };
  const r = FrameCrop.parsePage(fx.servicePage([hostThumb, mixed]), ENTRY);
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.title, 'Made up A');
  assert.equal(it.previewUrl, fx.pic('thumb', 'made-up-a.jpg'));
  assert.equal(it.fullUrl, fx.pic('full', 'made-up-a.jpg'));
  assert.equal(it.credit, 'Frame Crop');
  assert.equal(it.expectedWidth, null);
  assert.equal(r.note, '1 picture on this page has no usable preview or full picture address, so it is left out.');
  // nothing on screen is counted as left out
  const alone = FrameCrop.parsePage(fx.servicePage([hostThumb]), ENTRY);
  assert.equal(alone.items.length, 1);
  assert.equal(alone.items[0].title, 'Made up A');
  assert.equal(alone.note, null);
});

test('the app never makes a service address', () => {
  const extra = '<img src="' + fx.SVC(fx.THUMB_IN(500, 'Made_Up_Outside.jpg')) + '" alt="">' +
    '<img src="' + fx.SVC(fx.THUMB_IN(500, 'Made_Up_A.jpg')).replace(/&/g, '&amp;') + '" alt="">';
  const objs = [SVC_A, SVC_B, SVC_C, PIC_ONE];
  const r = FrameCrop.parsePage(fx.servicePage(objs, extra), ENTRY);
  assert.equal(r.items.length, 4);
  const given = objs.flatMap((o) => [o.thumbnailUrl, o.contentUrl]);
  for (const it of r.items) {
    assert.ok(given.includes(it.previewUrl), it.previewUrl);
    assert.ok(given.includes(it.fullUrl), it.fullUrl);
    assert.ok(!it.fullUrl.includes('Made_Up_Outside'));
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'js', 'framecrop.js'), 'utf8');
  for (const word of ['px-', 'upload.', 'image-proxy', fx.SERVICE_HOST, 'digitaloceanspaces.com/proxy']) {
    assert.equal(src.indexOf(word), -1, word);
  }
});

test('the same service address twice is one item; different ones never share a key', () => {
  const again = Object.assign({}, SVC_A, { name: 'The same again' });
  const r = FrameCrop.parsePage(fx.servicePage([SVC_A, again, SVC_B, SVC_C, fx.serviceEntry('Small', 'Made_Up_A.jpg', fx.THUMB_IN(500, 'Made_Up_A.jpg'))]), ENTRY);
  assert.deepEqual(r.items.map((i) => i.title), ['A Made-Up Field', 'A Made-Up Bay', 'A Made-Up Hill', 'Small']);
  const keys = r.items.map((i) => FrameConfig.urlKey(i.fullUrl));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every((k) => typeof k === 'string' && k.length > 0));
});

test('load: with pictures, the problem is the note', async () => {
  const web = await startFakeWeb();
  try {
    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.servicePage(), type: 'text/html' });
    const net = createFakeNet({ web });
    const r = await FrameCrop.load(ENTRY, { net });
    assert.deepEqual(r.items.map((i) => i.localId), ['Made_Up_Dawn']);
    assert.equal(r.problem, NOT_JPEG_ONE);
    assert.equal(net.calls.length, 1);
    web.set(FrameCrop.pageUrl(fx.ARTIST), { body: fx.artistPage(), type: 'text/html' });
    assert.equal((await FrameCrop.load(ENTRY, { net })).problem, null);
  } finally {
    await web.close();
  }
});
