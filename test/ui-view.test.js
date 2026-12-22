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
  // the last link failed: Add still works (it makes a fresh link), and the footer says so
  const down = draw(collection(5, { status: { link: 'down' }, keys: ['enter'] }));
  assert.ok(one(down.root, 'add').classList.contains('ready'));
  assert.ok(!one(down.root, 'add').classList.contains('off'));
  assert.match(down.text, /^The TV link was not working\. Add tries again\.$/m);
  const gone = draw(collection(5, { status: { link: 'down', cause: 'no-art-service' }, keys: ['enter'] }));
  assert.ok(one(gone.root, 'add').classList.contains('ready'));
  assert.match(gone.text, /^The art service was not answering\. Add tries again\.$/m);
  // still connecting at start: off
  const connecting = draw(collection(5, { status: { link: 'connecting' }, keys: ['enter'] }));
  assert.ok(one(connecting.root, 'add').classList.contains('off'));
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

// ------------------------------------------------------------------ 1.1.0: the art service not answering

const TEXTS = require('../app/js/config.js').TEXTS;

test('the status line says when the TV\'s art service is not answering; other failures as before', () => {
  assert.equal(V.statusLine({ link: 'down', cause: 'no-art-service' }), 'TV\'s art service: not answering');
  assert.equal(V.statusLine({ link: 'down', cause: 'no-connect' }), 'TV link: not working. Open Check connection.');
  assert.equal(V.statusLine({ link: 'down', cause: null }), 'TV link: not working. Open Check connection.');
  assert.equal(V.statusLine({ link: 'connecting', cause: 'no-art-service' }), 'Connecting to the TV…');
  const v = draw(home({ link: 'down', cause: 'no-art-service', problem: TEXTS.noArtService, myPhotos: null, freeBytes: null }));
  const bar = one(v.root, 'status');
  assert.equal(bar.textContent, 'TV\'s art service: not answering');
  assert.ok(bar.classList.contains('status-down'));
});

test('Home: the problem line is drawn whenever the last read had one, in full, on up to two lines', () => {
  const gone = draw(home({ link: 'down', cause: 'no-art-service', problem: TEXTS.noArtService }));
  const lines = byClass(gone.root, 'problem').filter((p) => p.classList.contains('wrap'));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].textContent, TEXTS.noArtService, 'the whole advice, not cut');
  assert.ok(lines[0].classList.contains('small'));
  // the link works, but the TV answered the list with an error: the line is drawn too
  const ok = draw(home({ link: 'ok', problem: 'The TV answered error -7 to the list request.' }));
  assert.match(ok.text, /^The TV answered error -7 to the list request\.$/m);
  // never while connecting
  const start = draw(run(S.initial(), { type: 'start' }, { type: 'status', problem: 'made-up old problem' }));
  assert.ok(!/made-up old problem/.test(start.text));
});

test('Check connection draws the advice once, under the rows', () => {
  let c = run(home(), key('down'), key('down'), key('enter'),
    { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'fail', detail: 'The art service is not answering.', advice: TEXTS.noArtService },
    { type: 'check-row', id: 'art-api', label: 'Art service version', status: 'fail', detail: 'Not checked: no TV link.' },
    { type: 'check-row', id: 'my-photos', label: 'My Photos', status: 'fail', detail: 'The list could not be read: the art service is not answering.', advice: TEXTS.noArtService });
  c = run(c, { type: 'check-done' });
  const v = draw(c);
  const advice = byClass(v.root, 'wrap');
  assert.equal(advice.length, 1, 'once');
  assert.equal(advice[0].textContent, TEXTS.noArtService);
  const kids = byClass(v.root, 'check')[0].childNodes;
  const rowsAt = kids.findIndex((n) => n.className === 'rows');
  assert.ok(kids.indexOf(advice[0]) > rowsAt, 'under the rows');
  assert.equal(v.text.split(TEXTS.noArtService).length - 1, 1);
  // no advice, no line
  const plain = draw(run(home(), key('down'), key('down'), key('enter'), { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'pass', detail: 'The art service answered.' }));
  assert.equal(byClass(plain.root, 'wrap').length, 0);
});

// ------------------------------------------------------------------ Frame Crop: all artists

const ART_ENTRIES = ENTRIES.concat([{ id: 'fc-all', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' }]);
const artistRows = (n) => Array.from({ length: n }, (_, i) => ({ id: 'framecrop-artist-made-up-painter-' + i, title: 'Made Up Painter ' + i }));

function artistsScreen(loaded) {
  const s = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ART_ENTRIES, from: 'github', problem: null },
    { type: 'status', link: 'ok', myPhotos: 3, freeBytes: 2100000000 }, key('down'), key('down'), key('enter'));
  return loaded ? run(s, Object.assign({ type: 'artists-loaded', id: 'fc-all' }, loaded)) : s;
}

test('Artists: reading, a problem, and an empty list each say so, with only Back', () => {
  const home = draw(run(S.initial(), { type: 'start' }, { type: 'index-loaded', entries: ART_ENTRIES, from: 'github', problem: null }));
  assert.equal(byClass(home.root, 'entry')[2].textContent, 'Frame Crop: all artistsRead live');
  const reading = draw(artistsScreen());
  assert.equal(findAll(reading.root, (n) => n.tagName === 'H2')[0].textContent, 'Frame Crop: all artists');
  assert.equal(one(reading.root, 'notice').textContent, 'Reading the Frame Crop site map…');
  assert.equal(one(reading.root, 'keys').textContent, 'Back: home');
  assert.equal(byClass(reading.root, 'artist').length, 0);
  const failed = draw(artistsScreen({ rows: [], problem: 'The Frame Crop site map could not be read: The website answered with error 500.' }));
  const n = one(failed.root, 'notice');
  assert.ok(n.classList.contains('problem'));
  assert.equal(n.textContent, 'The Frame Crop site map could not be read: The website answered with error 500.');
  assert.equal(one(failed.root, 'keys').textContent, 'Back: home');
  const empty = draw(artistsScreen({ rows: [] }));
  assert.equal(one(empty.root, 'notice').textContent, 'The Frame Crop site map lists no artist pages.');
});

test('Artists: 55 names draw 24 at a time with the focus ring and the showing line; 10 names need no line', () => {
  const v = draw(artistsScreen({ rows: artistRows(55) }));
  const names = byClass(v.root, 'artist');
  assert.equal(names.length, 24);
  assert.equal(names[0].textContent, 'Made Up Painter 0');
  assert.ok(names[0].classList.contains('focus'));
  assert.equal(byClass(v.root, 'focus').length, 1);
  assert.equal(one(v.root, 'artist-grid').tagName, 'UL');
  assert.match(v.text, /Names are made from the website's page names\. An artist's page is read when you open it\./);
  assert.match(v.text, /Showing 1 to 24 of 55\. Up and Down scroll\./);
  assert.equal(one(v.root, 'keys').textContent, 'Arrows: move · Enter: open · Back: home');
  // scrolled to the end: rows 11 to 18, names 33 to 54
  let s = artistsScreen({ rows: artistRows(55) });
  for (let i = 0; i < 20; i += 1) { s = run(s, key('down')); }
  const end = draw(s);
  const shown = byClass(end.root, 'artist');
  assert.equal(shown.length, 22);
  assert.equal(shown[0].textContent, 'Made Up Painter 33');
  assert.ok(shown[21].classList.contains('focus'));
  assert.match(end.text, /Showing 34 to 55 of 55\./);
  const few = draw(artistsScreen({ rows: artistRows(10) }));
  assert.equal(byClass(few.root, 'artist').length, 10);
  assert.ok(!/Showing/.test(few.text));
  const noted = draw(artistsScreen({ rows: artistRows(3), note: 'The site map lists more than 500 artists; only the first 500 are shown.' }));
  assert.match(noted.text, /only the first 500 are shown/);
});

test('Artists: a long name is cut with an ellipsis at 30 characters', () => {
  const long = 'Made Up Painter With A Very Long Page Name Indeed';
  const v = draw(artistsScreen({ rows: [{ id: 'framecrop-artist-long', title: long }] }));
  const t = one(v.root, 'artist').textContent;
  assert.equal(t.length, 30);
  assert.ok(t.endsWith('…'));
  assert.equal(t, long.slice(0, 29) + '…');
});

test('an artist\'s collection says Back: artists; a Home collection says Back: home', () => {
  const open = run(artistsScreen({ rows: artistRows(3) }), key('enter'));
  const loading = draw(open);
  assert.equal(one(loading.root, 'notice').textContent, 'Reading the Frame Crop page…');
  assert.equal(one(loading.root, 'keys').textContent, 'Back: artists');
  const loaded = draw(run(open, { type: 'collection-loaded', id: 'framecrop-artist-made-up-painter-0', items: items(3) }));
  assert.match(one(loaded.root, 'keys').textContent, /· Back: artists$/);
  assert.match(loaded.text, /Made Up Painter 0/);
  assert.match(loaded.text, /Frame Crop, read live/);
  const plain = draw(run(home(), key('enter'), { type: 'collection-loaded', id: 'c', items: items(3) }));
  assert.match(one(plain.root, 'keys').textContent, /· Back: home$/);
});

test('Home draws the lists problem under "Lists from GitHub."', () => {
  const p = 'Some collections were left out: Collection made-up has a kind this app does not know, so it is left out.';
  const v = draw(run(S.initial(), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'github', problem: p }));
  const smalls = byClass(v.root, 'small');
  const at = smalls.findIndex((x) => x.textContent === 'Lists from GitHub.');
  assert.ok(at !== -1);
  assert.equal(smalls[at + 1].textContent, p);
  assert.ok(smalls[at + 1].classList.contains('problem'));
  const none = draw(home());
  assert.ok(!byClass(none.root, 'problem').length, 'no problem line when there is none');
});

test('Home: when the rows do not all fit, a line says more follow below; none when they fit', () => {
  const many = Array.from({ length: S.HOME_ROWS + 1 }, (_, i) => ({ id: 'c' + i, kind: 'list', title: 'Made-up list ' + i, subtitle: 'Made-up museum', count: 3 }));
  const full = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: many, from: 'github', problem: null });
  const v = draw(full);
  assert.equal(byClass(v.root, 'entry').length, S.HOME_ROWS);
  assert.ok(!/Check connection/.test(v.text), 'Check connection is below the window');
  assert.equal(one(v.root, 'more').textContent, 'More below: press Down.');
  // at the bottom, everything below is shown: no line
  let s = full;
  for (let i = 0; i < many.length; i += 1) { s = run(s, key('down')); }
  const bottom = draw(s);
  assert.match(bottom.text, /Check connection/);
  assert.equal(byClass(bottom.root, 'more').length, 0);
  // the rows of today fit: no line
  assert.equal(byClass(draw(home()).root, 'more').length, 0);
});
