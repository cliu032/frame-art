/*
 * app/js/record.js over the memory store and a fake tizen.filesystem: load, a damaged main file
 * falls back to the previous copy, both damaged start empty and say so, save keeps the previous
 * copy then writes the main file, the seed is merged once, lookups by SHA-256 or address, itemState,
 * reconcile with the TV's live ids (gone and back), unconfirmed stays tickable with a warning, and
 * the record survives being loaded again. All data is made up.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const FrameRecord = require('../app/js/record.js');
const { createFakeFiles } = require('./helpers/fake-files.js');

const MAIN = 'documents/frame-art-record.json';
const PREV = 'documents/frame-art-record.previous.json';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const URL_A = 'https://reframed.nyc3.cdn.digitaloceanspaces.com/full/example-painter/Made_Up_Garden.jpg';
const URL_B = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_print.jpg';
const fixedNow = () => new Date('2026-12-17T10:00:00.000Z');

function seed(id = 'seed-made-up-1') {
  return {
    format: 'frame-art-seed',
    version: 1,
    seedId: id,
    madeAt: '2026-12-17T09:00:00.000Z',
    entries: [
      { sha256: sha('seed one'), contentId: 'MY_F0001', title: 'Made Up Garden', sourceUrl: URL_A, bytes: 3900000, state: 'on-tv' },
      { sha256: sha('seed two'), contentId: null, title: 'Made Up Field', sourceUrl: null, bytes: 2000000, state: 'unconfirmed' },
      { sha256: 'not-a-sha', contentId: 'MY_F0009', title: 'Broken', sourceUrl: null, bytes: 1, state: 'on-tv' }
    ]
  };
}

function recordText(entries, extra = {}) {
  return JSON.stringify(Object.assign({ format: 'frame-art-record', version: 1, updatedAt: '2026-12-16T10:00:00.000Z', seedsMerged: [], entries }, extra));
}

const ENTRY_B = { sha256: sha('picture b'), contentId: 'MY_F0005', sourceUrl: URL_B, title: 'A Made-Up Harbour', collectionId: 'cleveland-example',
  itemId: 'cleveland-example/cma-1', bytes: 2481234, state: 'on-tv', addedAt: '2026-12-16T09:58:12.000Z', from: 'app' };

test('a new TV: no files, an empty record and no problem; the seed is merged once and saved', async () => {
  const store = FrameRecord.memoryStore();
  const r = await FrameRecord.load(store, seed(), { now: fixedNow });
  assert.equal(r.problem, null);
  assert.deepEqual(r.counts(), { onTv: 1, unconfirmed: 1, gone: 0 }, 'the broken seed entry is left out');
  assert.ok(store.exists(MAIN));
  assert.ok(!store.exists(PREV), 'nothing to keep as a previous copy yet');
  const saved = JSON.parse(store.files[MAIN]);
  assert.equal(saved.format, 'frame-art-record');
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.seedsMerged, ['seed-made-up-1']);
  assert.ok(saved.entries.every((e) => e.from === 'seed' && e.addedAt === '2026-12-17T09:00:00.000Z'));
  // loaded again with the same seed: nothing added twice, nothing saved again
  const before = store.files[MAIN];
  const again = await FrameRecord.load(store, seed(), { now: fixedNow });
  assert.equal(again.entries().length, 2);
  assert.equal(store.files[MAIN], before);
  // a new seed id merges only entries not already there
  const s2 = seed('seed-made-up-2');
  s2.entries.push({ sha256: sha('seed three'), contentId: 'MY_F0003', title: 'Made Up Pond', sourceUrl: null, bytes: 10, state: 'on-tv' });
  const third = await FrameRecord.load(store, s2, { now: fixedNow });
  assert.equal(third.entries().length, 3);
  assert.deepEqual(third.seedsMerged(), ['seed-made-up-1', 'seed-made-up-2']);
  assert.ok(store.exists(PREV), 'the earlier main file is now the previous copy');
});

test('the committed empty seed (seedId null) and no seed change nothing', async () => {
  const store = FrameRecord.memoryStore();
  const r = await FrameRecord.load(store, { format: 'frame-art-seed', version: 1, seedId: null, entries: [] });
  assert.equal(r.entries().length, 0);
  assert.ok(!store.exists(MAIN), 'nothing to save');
  const r2 = await FrameRecord.load(store, undefined);
  assert.equal(r2.problem, null);
});

test('has by SHA-256 or by address (urlKey), itemState, add replaces the same SHA-256', async () => {
  const store = FrameRecord.memoryStore({ [MAIN]: recordText([ENTRY_B]) });
  const r = await FrameRecord.load(store, seed(), { now: fixedNow });
  assert.equal(r.has({ sha256: ENTRY_B.sha256 }).contentId, 'MY_F0005');
  assert.equal(r.has({ sourceUrl: 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_PRINT.JPG' }), null, 'paths keep their case');
  assert.equal(r.has({ sourceUrl: 'https://OPENACCESS-CDN.clevelandart.org/0000.001/0000.001_print.jpg' }).sha256, ENTRY_B.sha256, 'hosts ignore case');
  assert.equal(r.has({ sourceUrl: URL_A.replace('Made_Up_Garden', 'Made%5FUp%5FGarden') }).contentId, 'MY_F0001', 'escapes match');
  assert.equal(r.has({ sha256: sha('nothing') }), null);
  assert.equal(r.has({}), null);
  assert.equal(r.itemState({ fullUrl: URL_B }), 'on-tv');
  assert.equal(r.itemState({ fullUrl: URL_A }), 'on-tv');
  assert.equal(r.itemState({ fullUrl: 'https://openaccess-cdn.clevelandart.org/x/y_print.jpg' }), 'tickable');
  assert.equal(r.itemState(null), 'tickable');
  // an unconfirmed picture with an address: may be on the TV, still tickable with a warning
  const unconfirmedUrl = 'https://openaccess-cdn.clevelandart.org/x/maybe_print.jpg';
  const added = r.add({ sha256: sha('maybe'), contentId: null, sourceUrl: unconfirmedUrl, title: 'Maybe', collectionId: 'c', itemId: 'c/maybe', bytes: 9, state: 'unconfirmed' });
  assert.equal(added.from, 'app');
  assert.equal(added.addedAt, '2026-12-17T10:00:00.000Z');
  assert.equal(r.itemState({ fullUrl: unconfirmedUrl }), 'maybe-on-tv');
  assert.equal(r.has({ sha256: sha('maybe') }).state, 'unconfirmed');
  // the same picture confirmed later replaces the entry
  r.add({ sha256: sha('maybe'), contentId: 'MY_F0102', sourceUrl: unconfirmedUrl, title: 'Maybe', collectionId: 'c', itemId: 'c/maybe', bytes: 9, state: 'on-tv' });
  assert.equal(r.itemState({ fullUrl: unconfirmedUrl }), 'on-tv');
  assert.equal(r.entries().filter((e) => e.sha256 === sha('maybe')).length, 1);
  assert.throws(() => r.add({ sha256: 'short', state: 'on-tv' }), (e) => e.code === 'record');
  // entries() gives copies
  r.entries()[0].state = 'gone';
  assert.notEqual(r.entries()[0].state, 'gone');
});

test('reconcile: on-tv pictures missing from the TV become gone (tickable again), and come back; unconfirmed stays', async () => {
  const store = FrameRecord.memoryStore({ [MAIN]: recordText([ENTRY_B]) });
  const r = await FrameRecord.load(store, seed(), { now: fixedNow });
  assert.deepEqual(r.reconcile(['MY_F0001', 'MY_F0077']), { nowGone: 1, back: 0 });
  assert.equal(r.itemState({ fullUrl: URL_B }), 'tickable');
  assert.equal(r.has({ sha256: ENTRY_B.sha256 }), null, 'a gone picture is not on the TV');
  assert.equal(r.has({ sha256: sha('seed two') }).state, 'unconfirmed', 'unconfirmed is unchanged');
  assert.deepEqual(r.counts(), { onTv: 1, unconfirmed: 1, gone: 1 });
  assert.deepEqual(r.reconcile(['MY_F0001', 'MY_F0005']), { nowGone: 0, back: 1 });
  assert.equal(r.itemState({ fullUrl: URL_B }), 'on-tv');
  assert.deepEqual(r.reconcile([]), { nowGone: 2, back: 0 });
  assert.deepEqual(r.reconcile(null), { nowGone: 0, back: 0 });
});

test('save keeps the old main file as the previous copy, then writes the new main file; it survives a reload', async () => {
  const store = FrameRecord.memoryStore({ [MAIN]: recordText([ENTRY_B]) });
  const r = await FrameRecord.load(store, null, { now: fixedNow });
  const oldMain = store.files[MAIN];
  r.add({ sha256: sha('new'), contentId: 'MY_F0100', sourceUrl: URL_A, title: 'New', collectionId: null, itemId: null, bytes: 5, state: 'on-tv' });
  assert.deepEqual(await r.save(), { ok: true, problem: null });
  assert.equal(store.files[PREV], oldMain);
  const reloaded = await FrameRecord.load(store, null);
  assert.equal(reloaded.entries().length, 2);
  assert.equal(reloaded.has({ sha256: sha('new') }).contentId, 'MY_F0100');
  assert.equal(JSON.parse(store.files[MAIN]).updatedAt, '2026-12-17T10:00:00.000Z');
});

test('a damaged main file falls back to the previous copy and says so; saving then keeps the good previous copy', async () => {
  const store = FrameRecord.memoryStore({ [MAIN]: '{"format":"frame-art-rec', [PREV]: recordText([ENTRY_B]) });
  const r = await FrameRecord.load(store, null, { now: fixedNow });
  assert.equal(r.entries().length, 1);
  assert.match(r.problem, /backup copy was used/);
  const goodPrev = store.files[PREV];
  await r.save();
  assert.equal(store.files[PREV], goodPrev, 'a damaged main file is never copied over the good previous copy');
  assert.equal(JSON.parse(store.files[MAIN]).entries.length, 1);
});

test('both files damaged: the record starts empty and says so in plain words; other formats count as damaged', async () => {
  for (const [main, prev] of [['not json', '{"format":"other","version":1,"entries":[]}'], ['{"format":"frame-art-record","version":2,"entries":[]}', '[]']]) {
    const r = await FrameRecord.load(FrameRecord.memoryStore({ [MAIN]: main, [PREV]: prev }), null);
    assert.equal(r.entries().length, 0);
    assert.match(r.problem, /could not be read, so it starts empty/);
  }
  // only a previous copy (no main file): used quietly
  const onlyPrev = await FrameRecord.load(FrameRecord.memoryStore({ [PREV]: recordText([ENTRY_B]) }), null);
  assert.equal(onlyPrev.entries().length, 1);
  assert.equal(onlyPrev.problem, null);
  // bad entries inside a good file are skipped, duplicates kept once
  const mixed = recordText([ENTRY_B, Object.assign({}, ENTRY_B), { sha256: 'x', state: 'on-tv' }, Object.assign({}, ENTRY_B, { sha256: sha('z'), state: 'odd' })]);
  const m = await FrameRecord.load(FrameRecord.memoryStore({ [MAIN]: mixed }), null);
  assert.equal(m.entries().length, 1);
});

test('over tizen.filesystem: reads and writes with openFile, readString, writeString and close; every handle closed', async () => {
  const f = createFakeFiles({ [MAIN]: recordText([ENTRY_B]) });
  const store = FrameRecord.tizenStore(f.g);
  const r = await FrameRecord.load(store, seed(), { now: fixedNow });
  assert.equal(r.problem, null);
  assert.equal(r.entries().length, 3);
  assert.ok(f.allClosed());
  assert.ok(f.log.some((l) => l[0] === 'openFile' && l[1] === MAIN && l[2] === 'w'));
  assert.ok(f.log.some((l) => l[0] === 'openFile' && l[1] === PREV && l[2] === 'w'));
  assert.equal(JSON.parse(f.files[PREV]).entries.length, 1);
  assert.equal(JSON.parse(f.files[MAIN]).entries.length, 3);
  // survives being loaded again through the same files
  const again = await FrameRecord.load(FrameRecord.tizenStore(f.g), seed(), { now: fixedNow });
  assert.equal(again.entries().length, 3);
});

test('file failures never throw: a failed save says so; a failing read falls back or starts empty', async () => {
  const f = createFakeFiles({ [MAIN]: recordText([ENTRY_B]) }, { failWrite: MAIN });
  const r = await FrameRecord.load(FrameRecord.tizenStore(f.g), null, { now: fixedNow });
  r.add({ sha256: sha('n'), contentId: 'MY_F0100', sourceUrl: null, title: 'N', bytes: 1, state: 'on-tv' });
  const res = await r.save();
  assert.equal(res.ok, false);
  assert.match(res.problem, /could not save/);
  assert.equal(r.problem, res.problem);
  assert.ok(f.allClosed(), 'the handle is closed even when the write fails');
  // a write that leaves a damaged file is caught by reading it back
  const partial = createFakeFiles({}, { writePartial: true });
  const p = await FrameRecord.load(FrameRecord.tizenStore(partial.g), seed(), { now: fixedNow });
  assert.match(p.problem, /could not save/);
  // reading throws
  const unreadable = createFakeFiles({ [MAIN]: recordText([ENTRY_B]), [PREV]: recordText([]) }, { failRead: MAIN });
  const u = await FrameRecord.load(FrameRecord.tizenStore(unreadable.g), null);
  assert.match(u.problem, /backup copy/);
  const nothing = createFakeFiles({}, { failExists: true });
  const n = await FrameRecord.load(FrameRecord.tizenStore(nothing.g), null);
  assert.match(n.problem, /starts empty/);
});

test('the record file holds no token, key or home address', async () => {
  const store = FrameRecord.memoryStore();
  const r = await FrameRecord.load(store, seed(), { now: fixedNow });
  r.add({ sha256: sha('k'), contentId: 'MY_F0100', sourceUrl: URL_B, title: 'K', bytes: 1, state: 'on-tv', key: 'made-up-key', token: 'made-up-token', ip: '192.0.2.40' });
  await r.save();
  const text = store.files[MAIN];
  assert.ok(!/made-up-key|made-up-token|192\.0\.2\.40/.test(text));
  assert.deepEqual(Object.keys(JSON.parse(text).entries[0]).sort(),
    ['addedAt', 'bytes', 'collectionId', 'contentId', 'from', 'itemId', 'sha256', 'sourceUrl', 'state', 'title']);
});

test('a service picture is known again by its address after a reload; two service pictures stay apart', async () => {
  const COMMONS = ['https:', '', 'upload.wikimedia.org', 'wikipedia', 'commons'].join('/');
  const THUMB_IN = (w, file) => COMMONS + '/thumb/a/ab/' + file + '/' + w + 'px-' + file;
  const SVC = (inner) => 'https://api.framecrop.app/api/image-proxy?url=' + encodeURIComponent(inner);
  const one = SVC(THUMB_IN(1280, 'Made_Up_One.jpg'));
  assert.ok(one.length <= 2048);
  const store = FrameRecord.memoryStore();
  const r = await FrameRecord.load(store, null, { now: fixedNow });
  r.add({ sha256: sha('service one'), contentId: 'MY_F0200', sourceUrl: one, title: 'Made Up One', collectionId: 'framecrop-artist-example-painter',
    itemId: 'framecrop-artist-example-painter/Made_Up_One', bytes: 1200000, state: 'on-tv' });
  assert.deepEqual(await r.save(), { ok: true, problem: null });
  const again = await FrameRecord.load(store, null, { now: fixedNow });
  assert.equal(again.has({ sha256: sha('service one') }).sourceUrl, one, 'the address is kept whole');
  assert.equal(again.itemState({ fullUrl: one }), 'on-tv');
  assert.equal(again.itemState({ fullUrl: SVC(THUMB_IN(1280, 'Made_Up_Two.jpg')) }), 'tickable');
  assert.equal(again.itemState({ fullUrl: SVC(THUMB_IN(500, 'Made_Up_One.jpg')) }), 'tickable');
});
