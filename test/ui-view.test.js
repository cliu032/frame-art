/*
 * Drawing the screens (app/js/ui-view.js) into the fake page (test/helpers/fake-dom.js): what each
 * screen shows, the focus ring, greyed tiles, previews only from blob: addresses, long titles cut,
 * and never an address, an id, a key or a token in the text on screen.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../app/js/ui-state.js');
const V = require('../app/js/ui-view.js');
const { createFakeDocument, byClass, textOf, findAll } = require('./helpers/fake-dom.js');

const key = (k) => ({ type: 'key', key: k });

function run(state, ...events) {
  let s = state;
  for (const ev of events) { s = S.reduce(s, ev).state; }
  return s;
}

function items(n, marks, title) {
  return Array.from({ length: n }, (_, i) => ({ id: 'c/' + i, title: title ? title(i) : 'Made-up picture ' + i, artist: null, mark: (marks && marks[i]) || 'tickable' }));
}

const ENTRIES = [
  { id: 'c', kind: 'list', title: 'Made-up list', subtitle: 'Made-up museum', count: 40 },
  { id: 'fc', kind: 'framecrop', title: 'Made-up painter', subtitle: 'Frame Crop, read live' }
];

function home(status) {
  return run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'github', problem: null },
    Object.assign({ type: 'status', link: 'ok', myPhotos: 63, freeBytes: 2100000000 }, status || {}));
}

function draw(state, helpers) {
  const doc = createFakeDocument();
  V.render(doc, state, helpers || {});
  return { doc, root: doc.getElementById('app'), text: textOf(doc.getElementById('app')) };
}

const one = (root, cls) => {
  const all = byClass(root, cls);
  assert.equal(all.length, 1, 'one .' + cls);
  return all[0];
};

test('Home: the status line, where the lists came from, the collections and Check connection', () => {
  const v = draw(home());
  assert.equal(one(v.root, 'status').textContent, 'TV link: working · My Photos: 63 pictures · Free space: about 2.1 GB');
  assert.match(v.text, /Lists from GitHub\./);
  const entries = byClass(v.root, 'entry');
  assert.equal(entries.length, 3);
  assert.equal(entries[0].textContent, 'Made-up listMade-up museum · 40 pictures');
  assert.equal(entries[2].textContent, 'Check connection');
  assert.ok(entries[0].classList.contains('focus'), 'the focus ring on the first row');
  assert.equal(byClass(v.root, 'focus').length, 1);
  assert.match(one(v.root, 'keys').textContent, /Back: leave the app/);
  // focus moves the ring
  const moved = draw(run(home(), key('down'), key('down')));
  assert.ok(byClass(moved.root, 'entry')[2].classList.contains('focus'));
});

test('Home: free space is left out when the TV does not say; connecting; link down; the copy in the app; nothing loaded', () => {
  assert.equal(one(draw(home({ freeBytes: null })).root, 'status').textContent, 'TV link: working · My Photos: 63 pictures');
  assert.equal(one(draw(home({ myPhotos: 1, freeBytes: 250000000 })).root, 'status').textContent, 'TV link: working · My Photos: 1 picture · Free space: about 250 MB');
  const start = draw(run(S.initial(), { type: 'start' }));
  assert.equal(one(start.root, 'status').textContent, 'Connecting to the TV…');
  assert.match(start.text, /Loading the collections/);
  const down = draw(home({ link: 'down', problem: 'The TV link could not be opened.' }));
  assert.equal(one(down.root, 'status').textContent, 'TV link: not working. Open Check connection.');
  assert.match(down.text, /The TV link could not be opened\./);
  const bundled = draw(run(S.initial(), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'bundled', problem: 'GitHub could not be read (no answer), so the copy in the app is used.' }));
  assert.match(bundled.text, /Lists from the copy in the app \(GitHub could not be read\)\./);
  const none = draw(run(S.initial(), { type: 'start' }, { type: 'index-loaded', entries: [], from: 'bundled', problem: 'x' }));
  assert.match(none.text, /No collections could be loaded\./);
  assert.equal(byClass(none.root, 'entry').length, 1, 'Check connection stays');
  const rec = draw(home({ record: 'The record of sent pictures could not be read, so it starts empty.' }));
  assert.match(rec.text, /could not be read, so it starts empty/);
});

function collection(n, opts = {}) {
  let s = run(home(opts.status), key('enter'));
  if (opts.loading) { return s; }
  s = run(s, { type: 'collection-loaded', id: 'c', items: items(n, opts.marks, opts.title), problem: opts.problem || null });
  return run(s, ...(opts.keys || []).map(key));
}

test('Collection: loading words for a list and for Frame Crop', () => {
  assert.match(draw(collection(0, { loading: true })).text, /Loading the pictures/);
  const fc = run(home(), key('down'), key('enter'));
  assert.match(draw(fc).text, /Reading the Frame Crop page/);
  const failed = draw(run(fc, { type: 'collection-loaded', id: 'fc', items: [], problem: 'The Frame Crop page could not be read: The website did not answer in time.' }));
  assert.match(failed.text, /The Frame Crop page could not be read/);
});

test('Collection: tiles for the rows on screen, the focus ring, ticks, greyed and maybe tiles, the Add button', () => {
  const s = collection(40, { marks: { 1: 'on-tv', 2: 'maybe-on-tv' }, keys: ['enter', 'right', 'right', 'right', 'enter'] });
  const v = draw(s);
  const tiles = byClass(v.root, 'tile');
  assert.equal(tiles.length, 18, 'three rows of six');
  assert.ok(tiles[3].classList.contains('focus'));
  assert.equal(byClass(v.root, 'focus').length, 1);
  assert.ok(tiles[0].classList.contains('ticked'));
  assert.equal(byClass(tiles[0], 'mark')[0].textContent, '✓ Ticked');
  assert.ok(tiles[1].classList.contains('on-tv'));
  assert.equal(byClass(tiles[1], 'mark')[0].textContent, 'On the TV');
  assert.ok(tiles[2].classList.contains('maybe'));
  assert.equal(byClass(tiles[2], 'mark')[0].textContent, 'May be on the TV');
  const addBtn = one(v.root, 'add');
  assert.equal(addBtn.textContent, 'Add 2 pictures');
  assert.ok(addBtn.classList.contains('ready'));
  assert.ok(!addBtn.classList.contains('focus'));
  assert.match(v.text, /Row 1 of 7/);
  // on the Add button
  const onAdd = draw(run(s, ...['down', 'down', 'down', 'down', 'down', 'down', 'down'].map(key)));
  assert.ok(one(onAdd.root, 'add').classList.contains('focus'));
  assert.equal(byClass(onAdd.root, 'tile').filter((t) => t.classList.contains('focus')).length, 0);
  assert.equal(byClass(onAdd.root, 'tile').length, 4 + 12, 'the last three rows on screen');
  // nothing ticked; link down
  assert.equal(one(draw(collection(5)).root, 'add').textContent, 'Add pictures');
  const down = draw(collection(5, { status: { link: 'down' }, keys: ['enter'] }));
  assert.ok(one(down.root, 'add').classList.contains('off'));
  assert.match(down.text, /Adding is off: the TV link is not working\./);
  // a notice replaces the hint
  const notice = draw(collection(5, { marks: { 0: 'on-tv' }, keys: ['enter'] }));
  assert.equal(one(notice.root, 'notice').textContent, 'Already on the TV.');
});

test('Collection: previews only from blob: addresses; placeholders while loading; a failed preview shows the title on a plain tile', () => {
  const s = collection(4);
  const url = 'blob:made-up-preview-0';
  const v = draw(s, {
    previewUrlFor: (id) => ({ 'c/0': url, 'c/1': 'https://example.invalid/not-a-blob.jpg' })[id] || null,
    previewStateFor: (id) => ({ 'c/0': 'ok', 'c/1': 'ok', 'c/2': 'loading', 'c/3': 'failed' })[id]
  });
  const imgs = findAll(v.root, (n) => n.tagName === 'IMG');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].src, url);
  const tiles = byClass(v.root, 'tile');
  assert.equal(byClass(tiles[1], 'pic')[0].textContent, 'Loading…', 'a non-blob address is never used');
  assert.equal(byClass(tiles[2], 'pic')[0].textContent, 'Loading…');
  assert.equal(byClass(tiles[3], 'pic')[0].textContent, 'No preview');
  assert.equal(byClass(tiles[3], 'name')[0].textContent, 'Made-up picture 3');
  // the picture element is kept between renders of the same page (not decoded again)
  const doc = createFakeDocument();
  const helpers = { previewUrlFor: (id) => (id === 'c/0' ? url : null) };
  V.render(doc, s, helpers);
  const first = findAll(doc.body, (n) => n.tagName === 'IMG')[0];
  V.render(doc, run(s, key('right')), helpers);
  assert.equal(findAll(doc.body, (n) => n.tagName === 'IMG')[0], first);
});

test('Confirm: which pictures, how many, about how many MB, the maybe line, the keys', () => {
  let s = collection(7, { keys: ['enter', 'right', 'enter', 'right', 'enter', 'down', 'down', 'enter'] });
  s = run(s, { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/0', title: 'Made-up picture 0' }, { itemId: 'c/1', title: 'Made-up picture 1', mark: 'maybe-on-tv' }, { itemId: 'c/2', title: 'Made-up picture 2' }], approxMB: 14 });
  const v = draw(s);
  assert.match(v.text, /^Add these 3 pictures to My Photos\?$/m);
  assert.deepEqual(byClass(v.root, 'row').map((r) => byClass(r, 'title')[0].textContent), ['Made-up picture 0', 'Made-up picture 1', 'Made-up picture 2']);
  assert.match(v.text, /^may already be on the TV$/m);
  assert.match(v.text, /^About 14 MB in all \(an estimate\)\.$/m);
  assert.match(v.text, /^1 of these may already be on the TV\.$/m);
  assert.equal(one(v.root, 'keys').textContent, 'Enter: add them · Back: cancel');
  const single = draw(run(collection(3, { keys: ['enter', 'down', 'enter'] }), { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/0', title: 'Made-up picture 0' }], approxMB: 5 }));
  assert.match(single.text, /^Add this picture to My Photos\?$/m);
});

test('Progress and Check connection: rows in plain words', () => {
  let s = collection(7, { keys: ['enter', 'right', 'enter', 'down', 'down', 'enter'] });
  s = run(s, { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/0', title: 'Made-up picture 0' }, { itemId: 'c/1', title: 'Made-up picture 1' }], approxMB: 9 }, key('enter'),
    { type: 'progress', itemId: 'c/0', state: 'added', words: 'Added' },
    { type: 'progress', itemId: 'c/1', state: 'sent-not-confirmed', words: 'Maybe added: the upload helper did not finish in time. Check My Photos by hand.' });
  let v = draw(s);
  assert.match(v.text, /^Adding 2 pictures…$/m);
  const rows = byClass(v.root, 'row');
  assert.equal(byClass(rows[0], 'words')[0].textContent, '✓ Added');
  assert.ok(rows[0].classList.contains('state-added'));
  assert.equal(byClass(rows[1], 'words')[0].textContent, 'Maybe added: the upload helper did not finish in time. Check My Photos by hand.', 'the whole reason, not cut');
  assert.equal(one(v.root, 'keys').textContent, 'Back: stop after this picture');
  s = run(s, { type: 'batch-done', line: 'Stopped: the TV did not confirm one picture. Check My Photos by hand. 1 added. 1 maybe added.' });
  v = draw(s);
  assert.match(v.text, /^Finished$/m);
  assert.match(one(v.root, 'line').textContent, /^Stopped: the TV did not confirm one picture/);
  assert.equal(one(v.root, 'keys').textContent, 'Enter or Back: back to the pictures');

  let c = run(home(), key('down'), key('down'), key('enter'),
    { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'fail', detail: 'The TV link did not work: The TV link could not be opened.' },
    { type: 'check-row', id: 'art-api', label: 'Art service version', status: 'waiting', detail: '' });
  v = draw(c);
  assert.match(v.text, /^Check connection$/m);
  const crow = byClass(v.root, 'row');
  assert.deepEqual(crow.map((r) => byClass(r, 'verdict')[0].textContent), ['Problem', 'Checking…']);
  assert.match(v.text, /These checks only read/);
  c = run(c, { type: 'check-done' });
  assert.equal(one(draw(c).root, 'keys').textContent, 'Enter: check again · Back: home');
});

test('no address, id, key or token ever reaches the screen; long titles are cut', () => {
  const key64 = 'ab'.repeat(32);
  const leaky = 'Failed at https://example.invalid/lists/x.json from 192.0.2.40 with ' + key64 + ' for MY_F0001';
  const longTitle = 'A very long made-up title '.repeat(12);
  let s = collection(6, { title: (i) => (i === 0 ? longTitle : 'Made-up ' + i), problem: leaky });
  s = run(s, { type: 'status', link: 'down', problem: leaky, record: leaky });
  for (const state of [s, run(s, key('back'))]) {
    const v = draw(state, { previewUrlFor: () => null });
    for (const bad of ['https://', 'example.invalid', '192.0.2.40', key64, 'MY_F0001', 'c/0', 'c/1']) {
      assert.ok(!v.text.includes(bad), 'the screen shows ' + bad);
    }
  }
  const v = draw(collection(6, { title: (i) => (i === 0 ? longTitle : 'Made-up ' + i) }));
  const name = byClass(byClass(v.root, 'tile')[0], 'name')[0].textContent;
  assert.ok(name.length <= 34, name);
  assert.ok(name.endsWith('…'));
  assert.equal(V.cut('Short title', 34), 'Short title');
  assert.equal(V.clean('at http://127.0.0.1:8001/api/v2/ now'), 'at an address now');
});

test('formatBytes says about, in MB or GB', () => {
  assert.equal(V.formatBytes(2100000000), 'about 2.1 GB');
  assert.equal(V.formatBytes(999000000), 'about 999 MB');
  assert.equal(V.formatBytes(4500000), 'about 5 MB');
  assert.equal(V.formatBytes(10), 'about 1 MB');
  assert.equal(V.formatBytes(null), 'not known');
});

test('the view writes text only, never markup', () => {
  // the fake page throws on innerHTML; every screen renders without touching it
  const states = [home(), collection(7, { keys: ['enter'] }), run(home(), key('down'), key('down'), key('enter'))];
  for (const s of states) {
    assert.doesNotThrow(() => draw(s));
  }
});

test('Home: the Allow hint shows only while connecting takes long', () => {
  const start = run(S.initial(), { type: 'start' });
  assert.ok(!/choose Allow/.test(draw(start).text));
  const slow = run(start, { type: 'connect-slow' });
  const v = draw(slow);
  assert.match(v.text, /^If the TV asks to allow Frame Art, choose Allow\.$/m);
  assert.equal(byClass(v.root, 'hint').length, 1);
  assert.ok(!/choose Allow/.test(draw(run(slow, { type: 'status', link: 'down', problem: 'The TV refused the link.' })).text));
  assert.ok(!/choose Allow/.test(draw(home()).text));
});

test('Progress: a Not added row shows its reason', () => {
  let s = collection(3, { keys: ['enter', 'down', 'enter'] });
  s = run(s, { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/0', title: 'Made-up picture 0' }], approxMB: 5 }, key('enter'),
    { type: 'progress', itemId: 'c/0', state: 'not-added', words: 'Not added: the TV did not answer the request.' });
  const row = byClass(draw(s).root, 'row')[0];
  assert.ok(row.classList.contains('state-not-added'));
  assert.equal(byClass(row, 'words')[0].textContent, 'Not added: the TV did not answer the request.');
});
