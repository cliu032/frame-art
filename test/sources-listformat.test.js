/*
 * The index and list formats (app/js/listformat.js): every rule, Frame Crop addresses refused in
 * list files, and the common item shape. Made-up data only.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../app/js/listformat.js');
const fx = require('./helpers/sources-fixtures.js');

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

const ITEM_KEYS = ['id', 'localId', 'collectionId', 'title', 'artist', 'date', 'credit', 'licence', 'previewUrl',
  'fullUrl', 'fullWidth', 'fullHeight', 'fullBytes', 'expectedWidth', 'fit', 'crop', 'sourceKind'].sort();

test('constants', () => {
  assert.equal(F.FORMAT_INDEX, 'frame-art-index');
  assert.equal(F.FORMAT_LIST, 'frame-art-list');
  assert.equal(F.VERSION, 1);
  assert.ok(Object.isFrozen(F));
});

// ---------------------------------------------------------------- index

test('a good index passes and is copied clean', () => {
  const raw = fx.index();
  raw.collections[0].extraField = 'ignored';
  raw.unknownTop = true;
  const r = F.validateIndex(raw);
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  assert.equal(r.index.collections.length, 2);
  assert.deepEqual(r.index.collections[0], {
    id: 'cleveland-example', kind: 'list', title: 'Example Painter', subtitle: 'Made-up museum',
    file: 'cleveland-example.json', count: 3
  });
  assert.deepEqual(r.index.collections[1], {
    id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter',
    subtitle: 'Frame Crop, read live', artist: 'example-painter'
  });
  assert.ok(Object.isFrozen(r.index.collections[0]));
});

test('index frame rules', () => {
  const bad = [
    null, [], 'text',
    Object.assign(fx.index(), { format: 'other' }),
    Object.assign(fx.index(), { version: 2 }),
    Object.assign(fx.index(), { collections: [] }),
    Object.assign(fx.index(), { collections: 'x' }),
    Object.assign(fx.index(), { collections: new Array(101).fill(0).map((_, i) => ({ id: 'c' + i, kind: 'list', title: 'T', subtitle: '', file: 'c' + i + '.json' })) })
  ];
  for (const b of bad) {
    const r = F.validateIndex(b);
    assert.equal(r.ok, false, JSON.stringify(b).slice(0, 80));
    assert.equal(r.index, null);
    assert.ok(r.problems.length >= 1);
    assert.ok(r.problems.every((p) => typeof p === 'string' && p.length > 5));
  }
  const hundred = Object.assign(fx.index(), { collections: new Array(100).fill(0).map((_, i) => ({ id: 'c' + i, kind: 'list', title: 'T', subtitle: '', file: 'c' + i + '.json' })) });
  assert.equal(F.validateIndex(hundred).ok, true);
});

test('bad index entries are left out with a problem line each', () => {
  const raw = fx.index();
  const good = raw.collections.slice();
  raw.collections = good.concat([
    { id: 'Bad_Id', kind: 'list', title: 'T', subtitle: '', file: 'Bad_Id.json' },
    { id: 'x'.repeat(64), kind: 'list', title: 'T', subtitle: '', file: 'x'.repeat(64) + '.json' },
    { id: 'wrong-file', kind: 'list', title: 'T', subtitle: '', file: 'other.json' },
    { id: 'no-title', kind: 'list', title: '', subtitle: '', file: 'no-title.json' },
    { id: 'long-title', kind: 'list', title: 'x'.repeat(81), subtitle: '', file: 'long-title.json' },
    { id: 'long-subtitle', kind: 'list', title: 'T', subtitle: 'x'.repeat(81), file: 'long-subtitle.json' },
    { id: 'bad-count', kind: 'list', title: 'T', subtitle: '', file: 'bad-count.json', count: 1.5 },
    { id: 'strange', kind: 'video', title: 'T', subtitle: '' },
    { id: 'fc-extra', kind: 'framecrop', title: 'T', subtitle: '', artist: 'example-painter', items: ['x'] },
    { id: 'fc-bad-artist', kind: 'framecrop', title: 'T', subtitle: '', artist: 'Example Painter' },
    { id: 'fc-double-hyphen', kind: 'framecrop', title: 'T', subtitle: '', artist: 'example--painter' },
    { id: 'fc-path', kind: 'framecrop', title: 'T', subtitle: '', artist: '../example' },
    { id: 'cleveland-example', kind: 'list', title: 'Twice', subtitle: '', file: 'cleveland-example.json' },
    'not an object'
  ]);
  const r = F.validateIndex(raw);
  assert.equal(r.ok, true);
  assert.deepEqual(r.index.collections.map((c) => c.id), ['cleveland-example', 'framecrop-example-painter']);
  assert.equal(r.problems.length, 14);
  assert.ok(r.problems.some((p) => /kind this app does not know/.test(p)));
  assert.ok(r.problems.some((p) => /only id, kind, title, subtitle and artist/.test(p)));
  assert.ok(r.problems.some((p) => /listed twice/.test(p)));
});

test('an index where nothing is usable is not ok', () => {
  const raw = fx.index();
  raw.collections = [{ id: 'x', kind: 'video', title: 'T' }];
  const r = F.validateIndex(raw);
  assert.equal(r.ok, false);
  assert.match(r.problems[r.problems.length - 1], /No collection/);
});

test('subtitle may be missing or empty; count is optional', () => {
  const raw = fx.index();
  delete raw.collections[0].subtitle;
  delete raw.collections[0].count;
  raw.collections[1].subtitle = '';
  const r = F.validateIndex(raw);
  assert.equal(r.ok, true);
  assert.equal(r.index.collections[0].subtitle, '');
  assert.equal('count' in r.index.collections[0], false);
});

// ---------------------------------------------------------------- list

test('a good list passes; items come out in the common shape', () => {
  const r = F.validateList(fx.list(), 'cleveland-example');
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  const entry = fx.index().collections[0];
  const items = F.itemsFromList(fx.list(), entry);
  assert.equal(items.length, 3);
  for (const it of items) {
    assert.deepEqual(Object.keys(it).sort(), ITEM_KEYS);
    assert.ok(Object.isFrozen(it));
    assert.equal(it.collectionId, 'cleveland-example');
    assert.equal(it.id, 'cleveland-example/' + it.localId);
    assert.equal(it.sourceKind, 'list');
    assert.equal(it.licence, 'CC0');
  }
  assert.deepEqual(items[0], {
    id: 'cleveland-example/cma-100001',
    localId: 'cma-100001',
    collectionId: 'cleveland-example',
    title: 'A Made-Up Harbour 1',
    artist: 'Example Painter',
    date: '1881',
    credit: 'Made-up museum credit',
    licence: 'CC0',
    previewUrl: fx.museum('0000.001/0000.001_web.jpg'),
    fullUrl: fx.museum('0000.001/0000.001_print.jpg'),
    fullWidth: 3400,
    fullHeight: 2550,
    fullBytes: 2900000,
    expectedWidth: null,
    fit: 'border',
    crop: null,
    sourceKind: 'list'
  });
  assert.deepEqual(items[2].crop, { x: 0.5, y: 0.25 });
  assert.equal(items[2].fit, 'crop');
});

test('list frame rules', () => {
  const cases = [
    [null, /not a JSON object/],
    [Object.assign(fx.list(), { format: 'frame-art-index' }), /version 1/],
    [Object.assign(fx.list(), { version: 2 }), /version 1/],
    [Object.assign(fx.list(), { id: 'Bad Id' }), /not allowed/],
    [Object.assign(fx.list(), { id: 'other-id' }), /not cleveland-example/],
    [Object.assign(fx.list(), { title: '' }), /title/],
    [Object.assign(fx.list(), { title: 'x'.repeat(121) }), /title/],
    [Object.assign(fx.list(), { licence: 'CC-BY' }), /licence/],
    [Object.assign(fx.list(), { items: [] }), /from 1 to 500/],
    [Object.assign(fx.list(), { items: new Array(501).fill(0).map((_, i) => fx.listItem(1, { id: 'i' + i })) }), /from 1 to 500/]
  ];
  for (const [raw, re] of cases) {
    const r = F.validateList(raw, 'cleveland-example');
    assert.equal(r.ok, false);
    assert.equal(r.list, null);
    assert.match(r.problems.join(' '), re);
  }
  assert.equal(F.validateList(Object.assign(fx.list(), { licence: 'Public domain' }), 'cleveland-example').ok, true);
  assert.equal(F.validateList(fx.list()).ok, true, 'expected id is optional');
});

test('bad list items are left out with a problem each', () => {
  const raw = fx.list();
  raw.items = raw.items.concat([
    fx.listItem(4, { id: 'bad id' }),
    fx.listItem(5, { title: '' }),
    fx.listItem(6, { title: 'x'.repeat(201) }),
    fx.listItem(7, { artist: 7 }),
    fx.listItem(8, { credit: 'x'.repeat(201) }),
    fx.listItem(9, { licence: 'All rights reserved' }),
    fx.listItem(10, { previewUrl: 'https://example.com/a.jpg' }),
    fx.listItem(11, { fullUrl: fx.museum('0000/x.png') }),
    fx.listItem(12, { fullUrl: 'http://' + fx.MUSEUM_HOST + '/0000/x.jpg' }),
    fx.listItem(13, { fullUrl: fx.museum('0000/x.jpg') + '?size=big' }),
    fx.listItem(14, { fullWidth: 0 }),
    fx.listItem(15, { fullBytes: 1.5 }),
    fx.listItem(16, { fit: 'stretch' }),
    fx.listItem(17, { fit: 'border', crop: { x: 0.5, y: 0.5 } }),
    fx.listItem(18, { fit: 'crop', crop: { x: 2, y: 0.5 } }),
    fx.listItem(19, { previewUrl: 'https://user:pw@' + fx.MUSEUM_HOST + '/0000/x.jpg' }),
    fx.listItem(1, { title: 'Same id as the first' }),
    'not an object'
  ]);
  const r = F.validateList(raw, 'cleveland-example');
  assert.equal(r.ok, true);
  assert.equal(r.list.items.length, 3);
  assert.equal(r.problems.length, 18);
  assert.ok(r.problems.some((p) => /listed twice/.test(p)));
  assert.equal(F.itemsFromList(raw, { id: 'cleveland-example' }).length, 3);
});

test('optional item fields may be missing or null', () => {
  const raw = fx.list();
  raw.items = [{ id: 'only-needed', title: 'Made-up', previewUrl: fx.museum('a/a_web.jpg'), fullUrl: fx.museum('a/a_print.jpg') }];
  const items = F.itemsFromList(raw, { id: 'cleveland-example' });
  assert.equal(items.length, 1);
  assert.equal(items[0].artist, null);
  assert.equal(items[0].fullWidth, null);
  assert.equal(items[0].fit, 'auto');
  assert.equal(items[0].crop, null);
  assert.equal(items[0].licence, 'CC0', 'the list licence is used when the item has none');
});

test('Frame Crop addresses are refused in list files: the whole file is not used', () => {
  for (const where of ['previewUrl', 'fullUrl']) {
    const raw = fx.list();
    raw.items[1][where] = where === 'previewUrl' ? fx.pic('thumb', 'Made_Up_One.jpg') : fx.pic('full', 'Made_Up_One.jpg');
    const r = F.validateList(raw, 'cleveland-example');
    assert.equal(r.ok, false);
    assert.match(r.problems.join(' '), /Frame Crop/);
    assert.deepEqual(F.itemsFromList(raw, { id: 'cleveland-example' }), []);
  }
  const page = fx.list();
  page.items[0].fullUrl = 'https://' + fx.PAGE_HOST + '/artists/example-painter';
  assert.equal(F.validateList(page, 'cleveland-example').ok, false);
});

test('the Frame Crop site map address is a Frame Crop address too: a list file holding it is not used', () => {
  for (const where of ['previewUrl', 'fullUrl']) {
    const raw = fx.list();
    raw.items[2][where] = 'https://' + fx.PAGE_HOST + '/sitemap.xml';
    const r = F.validateList(raw, 'cleveland-example');
    assert.equal(r.ok, false, where);
    assert.equal(r.problems[r.problems.length - 1], 'List files may not hold Frame Crop addresses, so this list is not used.');
  }
});

test('kind framecrop-artists: only id, kind, title and subtitle; anything more is left out', () => {
  const raw = fx.index();
  raw.collections.push({ id: 'framecrop-all-artists', kind: 'framecrop-artists', title: ' Frame Crop: all artists ', subtitle: 'Read live' });
  const r = F.validateIndex(raw);
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.index.collections[2], { id: 'framecrop-all-artists', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' });
  assert.ok(Object.isFrozen(r.index.collections[2]));
  const noSub = fx.index();
  noSub.collections.push({ id: 'framecrop-all-artists', kind: 'framecrop-artists', title: 'Frame Crop: all artists' });
  assert.equal(F.validateIndex(noSub).index.collections[2].subtitle, '');
  for (const extra of [{ artist: 'example-painter' }, { url: 'https://' + fx.PAGE_HOST + '/sitemap.xml' }, { names: ['example-painter'] }, { file: 'x.json' }, { count: 3 }]) {
    const bad = fx.index();
    bad.collections.push(Object.assign({ id: 'framecrop-all-artists', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' }, extra));
    const rb = F.validateIndex(bad);
    assert.equal(rb.ok, true);
    assert.deepEqual(rb.index.collections.map((c) => c.id), ['cleveland-example', 'framecrop-example-painter'], JSON.stringify(extra));
    assert.deepEqual(rb.problems, ['Collection framecrop-all-artists may hold only id, kind, title and subtitle, so it is left out.']);
  }
  // the usual title and id rules hold for it too
  const noTitle = fx.index();
  noTitle.collections.push({ id: 'framecrop-all-artists', kind: 'framecrop-artists', title: '', subtitle: '' });
  assert.match(F.validateIndex(noTitle).problems[0], /no title/);
});

test('itemsFromList gives nothing for a list that does not match its entry', () => {
  assert.deepEqual(F.itemsFromList(fx.list(), { id: 'another-list' }), []);
  assert.deepEqual(F.itemsFromList(null, { id: 'cleveland-example' }), []);
});

// ---------------------------------------------------------------- makeItem

test('makeItem builds Frame Crop items only from the Frame Crop picture host', () => {
  const it = F.makeItem({
    collectionId: 'framecrop-example-painter', localId: 'Made_Up_One', title: 'A Made-Up Morning',
    previewUrl: fx.pic('thumb', 'Made_Up_One.jpg'), fullUrl: fx.pic('full', 'Made_Up_One.jpg'),
    fit: 'auto', sourceKind: 'framecrop'
  });
  assert.equal(it.id, 'framecrop-example-painter/Made_Up_One');
  assert.equal(it.sourceKind, 'framecrop');
  assert.throws(() => F.makeItem({
    collectionId: 'framecrop-example-painter', localId: 'x', title: 'x',
    previewUrl: fx.museum('a/a_web.jpg'), fullUrl: fx.museum('a/a_print.jpg'), sourceKind: 'framecrop'
  }), (e) => e.code === 'bad-list');
  assert.throws(() => F.makeItem({
    collectionId: 'c', localId: 'x', title: 'x',
    previewUrl: fx.pic('thumb', 'a.jpg'), fullUrl: fx.pic('full', 'a.jpg')
  }), (e) => e.code === 'bad-list' && /Frame Crop/.test(e.message));
});

test('makeItem refusals carry code bad-list and plain words', () => {
  const base = { collectionId: 'c', localId: 'x', title: 'T', previewUrl: fx.museum('a/a_web.jpg'), fullUrl: fx.museum('a/a_print.jpg') };
  const bad = [
    null,
    Object.assign({}, base, { collectionId: 'C!' }),
    Object.assign({}, base, { localId: '' }),
    Object.assign({}, base, { localId: '-x' }),
    Object.assign({}, base, { localId: 'x'.repeat(82) }),
    Object.assign({}, base, { title: '   ' }),
    Object.assign({}, base, { previewUrl: fx.museum('a/a_web.jpg#top') }),
    Object.assign({}, base, { fullUrl: 'https://' + fx.LISTS_HOST + '/cliu032/frame-art/main/lists/a.json' }),
    Object.assign({}, base, { sourceKind: 'other' }),
    Object.assign({}, base, { fit: 'crop', crop: { x: 'a', y: 0 } })
  ];
  for (const b of bad) {
    assert.throws(() => F.makeItem(b), (e) => e.code === 'bad-list' && typeof e.message === 'string' && e.message.length > 5);
  }
  assert.equal(F.makeItem(Object.assign({}, base, { localId: 'x'.repeat(81) })).localId.length, 81);
});

test('a list file holding a service address is not used, even one the app would refuse', () => {
  for (const address of [fx.SVC(fx.THUMB_IN(500, 'Made_Up_One.jpg')), fx.SVC(fx.THUMB_IN(500, 'Made_Up_Plan.png')),
    fx.SVC(fx.THUMB_IN(500, 'Made_Up_One.jpg')) + '&w=1']) {
    for (const where of ['previewUrl', 'fullUrl']) {
      const raw = fx.list();
      raw.items[1][where] = address;
      const r = F.validateList(raw, 'cleveland-example');
      assert.equal(r.ok, false, address);
      assert.equal(r.problems[r.problems.length - 1], 'List files may not hold Frame Crop addresses, so this list is not used.');
    }
  }
});

test('expectedWidth: a whole number above 0 or null; list files never carry it', () => {
  const base = { collectionId: 'c', localId: 'x', title: 'T', previewUrl: fx.museum('a/a_web.jpg'), fullUrl: fx.museum('a/a_print.jpg') };
  assert.equal(F.makeItem(Object.assign({}, base, { expectedWidth: 1280 })).expectedWidth, 1280);
  assert.equal(F.makeItem(base).expectedWidth, null);
  assert.equal(F.makeItem(Object.assign({}, base, { expectedWidth: null })).expectedWidth, null);
  for (const v of [0, -1, 1.5, '1280']) {
    assert.throws(() => F.makeItem(Object.assign({}, base, { expectedWidth: v })),
      (e) => e.code === 'bad-list' && e.message === 'The expectedWidth of a picture is not a whole number above 0.', String(v));
  }
  const raw = fx.list();
  raw.items.forEach((it) => { it.expectedWidth = 1280; });
  const r = F.validateList(raw, 'cleveland-example');
  assert.equal(r.ok, true);
  assert.ok(r.list.items.every((it) => !('expectedWidth' in it)), 'the list keeps only its listed keys');
  const items = F.itemsFromList(raw, { id: 'cleveland-example' });
  assert.ok(items.length > 0);
  assert.ok(items.every((it) => it.expectedWidth === null));
});
