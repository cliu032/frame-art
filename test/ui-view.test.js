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
  assert.deepEqual(byClass(none.root, 'entry').map((e) => e.textContent), ['Read the lists again', 'Check connection'], 'Check connection stays');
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
  assert.equal(addBtn.textContent, 'Add · 2 of 20');
  assert.ok(addBtn.classList.contains('ready'));
  assert.ok(!addBtn.classList.contains('focus'));
  assert.equal(one(one(v.root, 'focusline'), 'where').textContent, 'Row 1 of 7 · 40 pictures', 'under the grid, in the line about the focused picture');
  // on the Add button
  const onAdd = draw(run(s, ...['down', 'down', 'down', 'down', 'down', 'down', 'down'].map(key)));
  assert.ok(one(one(onAdd.root, 'strip'), 'add').classList.contains('focus'), 'the focus on Add, in the strip');
  assert.equal(byClass(onAdd.root, 'tile').filter((t) => t.classList.contains('focus')).length, 0);
  assert.equal(byClass(onAdd.root, 'tile').length, 4 + 12, 'the last three rows on screen');
  // nothing ticked; link down
  assert.equal(one(draw(collection(5)).root, 'add').textContent, 'Add · 0 of 20');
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
  // the grid, Home, the strip with its line under the grid, and the look (its lines shown, and with
  // a notice), also with every text of the pictures leaky
  const leakyList = items(6).map((it, i) => Object.assign({}, it, { title: i === 0 ? leaky : it.title, artist: leaky, date: leaky, credit: leaky }));
  const leakyGrid = run(detailed(leakyList, { problem: leaky }), { type: 'status', link: 'down', problem: leaky, record: leaky });
  const looks = [run(s, key('left'), key('right'), key('enter')), run(leakyGrid, key('left'), key('right'), key('enter')), run(leakyGrid, key('left'), key('right'), key('enter'), key('enter'))];
  assert.ok(looks.every((l) => l.screen === 'look'));
  for (const state of [s, run(s, key('back')), run(s, key('left')), run(leakyGrid, key('right')), run(leakyGrid, key('left'))].concat(looks)) {
    const v = draw(state, { previewUrlFor: () => null });
    for (const bad of ['https://', 'example.invalid', '192.0.2.40', key64, 'MY_F0001', 'c/0', 'c/1']) {
      assert.ok(!v.text.includes(bad), 'the screen shows ' + bad);
    }
  }
  const v = draw(collection(6, { title: (i) => (i === 0 ? longTitle : 'Made-up ' + i) }));
  const name = byClass(byClass(v.root, 'tile')[0], 'name')[0].textContent;
  assert.ok(name.length <= 34, name);
  assert.ok(name.endsWith('…'));
  const lookTitle = one(draw(run(collection(6, { title: (i) => (i === 0 ? longTitle : 'Made-up ' + i) }), key('left'), key('right'), key('enter'))).root, 'ltitle').textContent;
  assert.ok(lookTitle.length <= 90 && lookTitle.endsWith('…'), lookTitle);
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
  assert.equal(one(failed.root, 'keys').textContent, 'Enter: try again · Back: home');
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
  assert.equal(one(v.root, 'keys').textContent, 'Arrows: move · Enter: open · Left or Up at the edge: letters · Back: home');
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
  assert.equal(one(few.root, 'keys').textContent, 'Arrows: move · Enter: open · Back: home');
  const noted = draw(artistsScreen({ rows: artistRows(3), note: 'The site map lists more than 500 artists; only the first 500 are shown.' }));
  assert.match(noted.text, /only the first 500 are shown/);
  // the note is one line (class note, nowrap in the CSS), so the screen still fits with the letter bar
  const note = byClass(noted.root, 'note');
  assert.equal(note.length, 1);
  assert.equal(note[0].className, 'small note');
  const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /(^|\n)\.artists \.small\.note \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'there is a .artists .small.note rule');
  assert.match(rule[2], /white-space: nowrap;/);
  assert.match(rule[2], /overflow: hidden;/);
  assert.match(rule[2], /text-overflow: ellipsis;/);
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
  assert.equal(one(bottom.root, 'more').textContent, 'More above: press Up.');
  // the rows of today fit: no line
  assert.equal(byClass(draw(home()).root, 'more').length, 0);
});

// ------------------------------------------------------------------ 1.2.0: the fit, as on the TV (S2)

const FramePicture = require('../app/js/picture.js');

test('fitView uses planFit\'s own window', () => {
  // the worked example: a portrait crop whose window is pushed back inside the picture; an
  // object-position of 30% would put it 224 pixels lower
  const portrait = { fit: 'crop', crop: { x: 0.5, y: 0.3 }, fullWidth: 2000, fullHeight: 3000 };
  assert.deepEqual(V.fitView(portrait, null), {
    kind: 'crop', words: 'Cropped to fill the screen · Too small for the TV: it would not be sent',
    crop: { width: 100, height: 266.667, left: 0, top: -30.044 }, tooSmall: true
  });
  // the same picture known only by its 200 x 300 preview: planFit rounds the window to whole pixels
  // of the picture it is given, so the window is the same to within a pixel of the preview, and too
  // small says nothing
  const fromPreview = V.fitView(Object.assign({}, portrait, { fullWidth: null, fullHeight: null }), { width: 200, height: 300 });
  assert.deepEqual(fromPreview, { kind: 'crop', words: 'Cropped to fill the screen', crop: { width: 100, height: 265.487, left: 0, top: -30.088 }, tooSmall: false });
  assert.ok(Math.abs(fromPreview.crop.top / fromPreview.crop.height - (-30.044 / 266.667)) < 0.001, 'the window starts at the same place');
  assert.ok(Math.abs(100 / fromPreview.crop.height - 100 / 266.667) < 0.004, 'and is as tall');
  // a wide picture cropped near its right edge: the window stops at the edge
  assert.deepEqual(V.fitView({ fit: 'crop', crop: { x: 0.9, y: 0.5 } }, { width: 4000, height: 1000 }),
    { kind: 'crop', words: 'Cropped to fill the screen', crop: { width: 224.972, height: 100, left: -124.972, top: 0 }, tooSmall: false });
  // the full size wins over the preview's
  assert.equal(V.fitView({ fit: 'crop', crop: { x: 0.9, y: 0.5 }, fullWidth: 4000, fullHeight: 1000 }, { width: 200, height: 300 }).crop.width, 224.972);
  assert.deepEqual(V.fitView({ fit: 'crop', crop: null, fullWidth: 3840, fullHeight: 2160 }, null),
    { kind: 'crop', words: 'Fills the screen', crop: { width: 100, height: 100, left: 0, top: 0 }, tooSmall: false });
  assert.deepEqual(V.fitView({ fit: 'border', fullWidth: 2000, fullHeight: 3000 }, null),
    { kind: 'border', words: 'Whole picture, black bars at the sides', crop: null, tooSmall: false });
  assert.equal(V.fitView({ fit: 'auto', fullWidth: 4000, fullHeight: 1000 }, null).words, 'Whole picture, black bars above and below');
  assert.equal(V.fitView({ fit: 'auto', fullWidth: 3400, fullHeight: 1912 }, null).words, 'Fills the screen', 'bars of 1 pixel');
  assert.equal(V.fitView({ fit: 'auto', fullWidth: 3840, fullHeight: 2160 }, null).words, 'Fills the screen', 'never pass');
  assert.equal(V.fitView({ fit: 'auto', fullWidth: 1000, fullHeight: 1000 }, null).words, 'Whole picture, black bars at the sides · Too small for the TV: it would not be sent');
  assert.equal(V.fitView({ fit: 'auto' }, { width: 1000, height: 1000 }).tooSmall, false, 'a preview says nothing of the full picture');
  // no size at all
  assert.deepEqual(V.fitView({ fit: 'auto' }, null), { kind: 'border', words: 'Whole picture, black bars where needed', crop: null, tooSmall: false });
  assert.deepEqual(V.fitView({ fit: 'border', fullWidth: null, fullHeight: 3000 }, { width: 0, height: 300 }), { kind: 'border', words: 'Whole picture, black bars where needed', crop: null, tooSmall: false });
  assert.deepEqual(V.fitView({ fit: 'crop', crop: { x: 0.2, y: 0.2 } }, null), { kind: 'crop', words: 'Cropped to fill the screen', crop: null, tooSmall: false });
});

test('fitView: the width an address names and the preview\'s shape give the likely size', () => {
  const portrait = V.fitView({ fit: 'auto', expectedWidth: 1280 }, { width: 500, height: 691 });
  assert.equal(portrait.words, 'Enlarged 1.2 times: may look soft · Whole picture, black bars at the sides');
  assert.equal(portrait.tooSmall, false);
  assert.deepEqual(Object.keys(portrait).sort(), ['crop', 'kind', 'tooSmall', 'words']);
  const landscape = V.fitView({ fit: 'auto', expectedWidth: 1280 }, { width: 500, height: 333 });
  assert.equal(landscape.words, 'Probably too small: it would not be sent · Whole picture, black bars at the sides');
  assert.equal(landscape.tooSmall, false, 'only a list\'s own size sets tooSmall');
  assert.deepEqual(Object.keys(landscape).sort(), ['crop', 'kind', 'tooSmall', 'words']);
  // enlarged about 1.04 times: no note
  assert.equal(V.fitView({ fit: 'auto', expectedWidth: 1280 }, { width: 400, height: 650 }).words, 'Whole picture, black bars at the sides');
  // a 3840 px picture is never enlarged: no note
  assert.ok(!/Enlarged|Probably/.test(V.fitView({ fit: 'auto', expectedWidth: 3840 }, { width: 500, height: 691 }).words));
  assert.ok(!/Enlarged|Probably/.test(V.fitView({ fit: 'auto', expectedWidth: 3840 }, { width: 500, height: 333 }).words));
  // no preview yet: nothing is known
  assert.deepEqual(V.fitView({ fit: 'auto', expectedWidth: 1280 }, null), { kind: 'border', words: 'Whole picture, black bars where needed', crop: null, tooSmall: false });
  // no named width (a Commons original): the preview's own size, as before
  assert.equal(V.fitView({ fit: 'auto', expectedWidth: null }, { width: 500, height: 333 }).words, 'Whole picture, black bars at the sides');
  // a list's own full size wins over expectedWidth
  assert.deepEqual(V.fitView({ fit: 'auto', expectedWidth: 1280, fullWidth: 3840, fullHeight: 2160 }, { width: 500, height: 333 }),
    V.fitView({ fit: 'auto', fullWidth: 3840, fullHeight: 2160 }, null));
  assert.equal(V.fitView({ fit: 'auto', expectedWidth: 1280, fullWidth: 1000, fullHeight: 1000 }, { width: 500, height: 691 }).words,
    'Whole picture, black bars at the sides · Too small for the TV: it would not be sent');
});

test('the line under the grid keeps the note', () => {
  const artist = 'A Made-Up Painter Of Long Name';
  assert.equal(artist.length, 30);
  const list = [{ id: 'c/0', title: 'A made-up bay', artist: artist, credit: 'Wikimedia Commons, via Frame Crop', fit: 'auto', expectedWidth: 1280, mark: 'tickable' },
    { id: 'c/1', title: 'A made-up hill', mark: 'tickable' }];
  const helpers = { previewUrlFor: () => 'blob:made-up', previewStateFor: () => 'ok', previewSizeFor: () => ({ width: 500, height: 333 }) };
  const grid = draw(detailed(list), helpers);
  const what = one(one(grid.root, 'focusline'), 'what').textContent;
  assert.ok(what.indexOf(artist + ' · Wikimedia Commons, via Frame Crop · Probably too small: it would not be sent') === 0, what);
  assert.ok(what.length <= 110, what);
  // the look: the note whole, and the fit words after it (cut at the look's own 140 characters)
  const look = draw(detailed(list, { keys: ['left', 'right', 'enter'] }), helpers);
  const ldetail = one(look.root, 'ldetail').textContent;
  assert.ok(ldetail.indexOf(artist + ' · Wikimedia Commons, via Frame Crop · Probably too small: it would not be sent · Whole picture') === 0, ldetail);
  assert.ok(ldetail.length <= 140, ldetail);
});

test('fitView agrees with planFit for many sizes and crop points', () => {
  const sizes = [[200, 300], [330, 220], [330, 495], [900, 506], [1280, 800], [2000, 3000], [3000, 2000], [3840, 2160], [4000, 1000],
    [1000, 4000], [5773, 4478], [6001, 7455], [7000, 7850], [1318, 4001], [8000, 3000], [3456, 2304], [1920, 1080], [2160, 3840]];
  for (const [w, h] of sizes) {
    for (const x of [0, 0.1, 0.25, 0.5, 0.73, 0.9, 1]) {
      for (const y of [0, 0.3, 0.5, 0.8, 1]) {
        const item = { fit: 'crop', crop: { x, y }, fullWidth: w, fullHeight: h };
        const f = V.fitView(item, null);
        const p = FramePicture.planFit({ width: w, height: h }, { fit: 'crop', crop: { x, y }, isJpeg: false });
        assert.equal(f.kind, 'crop');
        assert.equal(f.tooSmall, p.problem === 'too-small');
        // the four percentages rebuilt into the window in the picture's own pixels
        const sw = 100 * w / f.crop.width;
        const sh = 100 * h / f.crop.height;
        const sx = -f.crop.left * sw / 100;
        const sy = -f.crop.top * sh / 100;
        const at = [w, h, x, y].join(' ');
        for (const [got, want, side] of [[sw, p.draw.sw, sw], [sx, p.draw.sx, sw], [sh, p.draw.sh, sh], [sy, p.draw.sy, sh]]) {
          // within 0.01 px of the 254 px wide tile box (the numbers are kept to 3 decimals), and
          // within 0.05 px of the picture itself
          assert.ok(Math.abs(got - want) * 254 / side < 0.01, at + ': ' + got + ' for ' + want);
          assert.ok(Math.abs(got - want) < 0.05, at + ': ' + got + ' for ' + want);
        }
      }
    }
    // a border never has a window to place
    assert.equal(V.fitView({ fit: 'border', fullWidth: w, fullHeight: h }, null).crop, null);
  }
});

// ------------------------------------------------------------------ 1.2.0: tiles and the line under the grid (S3a)

const fs = require('fs');
const path = require('path');

// A collection with made-up pictures that carry the details of a list.
function detailed(list, opts = {}) {
  let s = run(home(opts.status), key('enter'));
  s = run(s, { type: 'collection-loaded', id: 'c', items: list, problem: opts.problem || null });
  return run(s, ...(opts.keys || []).map(key));
}

test('a tile: 16:9 picture box, crop drawn with inline percentages, border with contain, the badge, the meta line date first, nothing when the list gives neither', () => {
  const list = [
    { id: 'c/0', title: 'Made-up crop', artist: 'Example Painter', date: '1872', fit: 'crop', crop: { x: 0.5, y: 0.3 }, fullWidth: 2000, fullHeight: 3000, mark: 'tickable' },
    { id: 'c/1', title: 'Made-up border', artist: 'Example Painter', fit: 'border', fullWidth: 2000, fullHeight: 3000, mark: 'on-tv' },
    { id: 'c/2', title: 'Made-up crop, size from the preview', date: 'c. 1890', fit: 'crop', crop: { x: 0.5, y: 0.3 }, mark: 'maybe-on-tv' },
    { id: 'c/3', title: 'Made-up crop, no size at all', fit: 'crop', mark: 'tickable' },
    { id: 'c/4', title: 'Made-up auto, no size at all', mark: 'tickable' }
  ];
  const urls = { 'c/0': 'blob:made-up-0', 'c/1': 'blob:made-up-1', 'c/2': 'blob:made-up-2', 'c/3': 'blob:made-up-3', 'c/4': 'blob:made-up-4' };
  const doc = createFakeDocument();
  const helpers = {
    previewUrlFor: (id) => urls[id] || null,
    previewStateFor: () => 'ok',
    previewSizeFor: (id) => (id === 'c/2' ? { width: 200, height: 300 } : null)
  };
  const s = detailed(list, { keys: ['enter'] });
  V.render(doc, s, helpers);
  const tiles = byClass(doc.getElementById('app'), 'tile');
  // the parts of a tile, in order: the picture box, the badge over it, the title, the date and artist
  assert.deepEqual(tiles[0].childNodes.map((n) => n.className), ['pic', 'mark', 'name', 'meta']);
  const img = (i) => byClass(tiles[i], 'preview')[0];
  assert.equal(img(0).className, 'preview fit-crop');
  assert.deepEqual([img(0).style.width, img(0).style.height, img(0).style.left, img(0).style.top], ['100%', '266.667%', '0%', '-30.044%']);
  assert.equal(img(1).className, 'preview fit-border');
  assert.deepEqual([img(1).style.width, img(1).style.height, img(1).style.left, img(1).style.top], ['', '', '', '']);
  assert.equal(img(2).className, 'preview fit-crop', 'the size of the preview, when the list gives none');
  assert.deepEqual([img(2).style.height, img(2).style.top], ['265.487%', '-30.088%']);
  assert.equal(img(3).className, 'preview fit-cover', 'a crop of no known size is centred');
  assert.equal(img(4).className, 'preview fit-border');
  // the badge, first match wins: On the TV, then Ticked, then May be on the TV
  assert.deepEqual(tiles.map((t) => byClass(t, 'mark')[0].textContent), ['✓ Ticked', 'On the TV', 'May be on the TV', '', '']);
  const onTvTicked = detailed([Object.assign({}, list[1], { mark: 'tickable' })], { keys: ['enter'] });
  const marked = run(onTvTicked, { type: 'marks-updated', id: 'c', marks: { 'c/1': 'on-tv' } });
  assert.equal(byClass(draw(marked).root, 'mark')[0].textContent, 'On the TV', 'never ticked once on the TV');
  const maybeTicked = draw(detailed([list[2]], { keys: ['enter'] }));
  assert.equal(byClass(maybeTicked.root, 'mark')[0].textContent, '✓ Ticked', 'Ticked wins over May be on the TV');
  assert.ok(byClass(maybeTicked.root, 'tile')[0].classList.contains('maybe'));
  assert.ok(tiles[1].classList.contains('on-tv'));
  assert.ok(tiles[2].classList.contains('maybe'));
  // the meta line: the date first, then the artist; empty when the list gives neither
  assert.deepEqual(tiles.map((t) => byClass(t, 'meta')[0].textContent), ['1872 · Example Painter', 'Example Painter', 'c. 1890', '', '']);
  const long = draw(detailed([{ id: 'c/0', title: 'x', date: 'made-up date '.repeat(3), artist: 'A Made-Up Painter With A Long Name' }]));
  const meta = byClass(long.root, 'meta')[0].textContent;
  assert.ok(meta.length <= 40 && meta.endsWith('…'), meta);
  // the picture element is kept between renders, and a crop it had is taken off when it is drawn whole
  const before = img(0);
  const swapped = run(s, { type: 'marks-updated', id: 'c', marks: {} });
  swapped.collection.items[0].fit = 'border';
  V.render(doc, swapped, helpers);
  const again = byClass(byClass(doc.getElementById('app'), 'tile')[0], 'preview')[0];
  assert.equal(again, before);
  assert.equal(again.className, 'preview fit-border');
  assert.deepEqual([again.style.width, again.style.height, again.style.left, again.style.top], ['', '', '', '']);
});

test('the badge never runs past the picture: the CSS rule for .tile .mark has max-width 242px, nowrap, overflow hidden and text-overflow ellipsis', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /(^|\n)\.tile \.mark \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'there is a .tile .mark rule');
  for (const want of [/max-width: 242px;/, /white-space: nowrap;/, /overflow: hidden;/, /text-overflow: ellipsis;/, /position: absolute;/, /box-sizing: border-box;/]) {
    assert.match(rule[2], want);
  }
  assert.match(css, /\.tile \.mark:empty \{\s*display: none;\s*\}/);
  // the 16:9 box on black
  const pic = /(^|\n)\.tile \.pic \{([^}]*)\}/.exec(css);
  assert.match(pic[2], /width: 254px;/);
  assert.match(pic[2], /height: 143px;/);
  assert.match(pic[2], /background: #000000;/);
  // the longest badge word is drawn whole, as it is
  const v = draw(collection(3, { marks: { 0: 'maybe-on-tv' } }));
  assert.equal(byClass(v.root, 'mark')[0].textContent, 'May be on the TV');
});

test('the focus line: notice, problem until the first key, the full title, artist · date · credit · fit, Row r of R', () => {
  const longTitle = 'A made-up title that is much longer than a tile can show, about a morning by a made-up river';
  const list = [
    { id: 'c/0', title: longTitle, artist: 'Example Painter', date: '1872', credit: 'Made-up museum, made-up gift', fit: 'border', fullWidth: 2000, fullHeight: 3000 },
    { id: 'c/1', title: 'Made-up picture 1', mark: 'on-tv' }
  ].concat(items(10).slice(2));
  const lineOf = (v) => one(v.root, 'focusline');
  const first = (v) => lineOf(v).childNodes[0];
  // the full title, not the tile's 34 characters; the details and where
  let v = draw(detailed(list));
  assert.equal(first(v).className, 'ftitle');
  assert.equal(first(v).textContent, longTitle);
  assert.equal(one(lineOf(v), 'what').textContent, 'Example Painter · 1872 · Made-up museum, made-up gift · Whole picture, black bars at the sides');
  assert.equal(one(lineOf(v), 'where').textContent, 'Row 1 of 2 · 10 pictures');
  // the line is under the grid; the old hint above it is gone
  const kids = one(v.root, 'collection').childNodes;
  assert.ok(kids.indexOf(lineOf(v)) > kids.indexOf(one(v.root, 'grid')));
  assert.ok(!/Enter ticks or unticks a picture/.test(v.text));
  // a picture with nothing but its fit
  v = draw(detailed(list, { keys: ['right', 'right', 'down'] }));
  assert.equal(first(v).textContent, 'Made-up picture 8');
  assert.equal(one(lineOf(v), 'what').textContent, 'Whole picture, black bars where needed');
  assert.equal(one(lineOf(v), 'where').textContent, 'Row 2 of 2 · 10 pictures');
  // a notice wins the first line
  v = draw(detailed(list, { keys: ['right', 'enter'] }));
  assert.equal(first(v).className, 'notice');
  assert.equal(first(v).textContent, 'Already on the TV.');
  // the load's problem shows until the first key, then the title takes its place
  const withProblem = detailed(list, { problem: 'GitHub could not be read (made-up reason), so the copy in the app is used.' });
  v = draw(withProblem);
  assert.ok(first(v).classList.contains('problem'));
  assert.equal(first(v).textContent, 'GitHub could not be read (made-up reason), so the copy in the app is used.');
  v = draw(run(withProblem, key('right')));
  assert.equal(first(v).textContent, 'Made-up picture 1');
  v = draw(run(withProblem, { type: 'key', key: 'left', repeat: true }));
  assert.equal(first(v).textContent, longTitle, 'also a key that moves nothing');
  // the link down: where says so
  v = draw(detailed(list, { status: { link: 'down' } }));
  assert.equal(one(lineOf(v), 'where').textContent, 'The TV link was not working. Add tries again.');
  // on Add: what Add does, and how many are ticked
  v = draw(detailed(list, { keys: ['enter', 'down', 'down'] }));
  assert.equal(first(v).textContent, 'Add the ticked pictures to My Photos. You confirm on the next screen.');
  assert.equal(one(lineOf(v), 'what').textContent, '1 ticked · at most 20 in one go');
  // no pictures: no grid and no line under it, only the reason
  v = draw(detailed([], { problem: 'This collection could not be loaded.' }));
  assert.equal(byClass(v.root, 'focusline').length, 0);
  assert.equal(byClass(v.root, 'grid').length, 0);
  assert.equal(one(v.root, 'notice').textContent, 'This collection could not be loaded.');
});

// ------------------------------------------------------------------ 1.2.0: the strip above the grid (S3b)

test('the strip: Add · N of 20 (also 0), ready / off / full classes, Look, Top, End, and Previews again only with a failed preview on screen; one focus ring; the head rule', () => {
  const words = (v) => byClass(one(v.root, 'strip'), 'btn').map((b) => b.textContent);
  let v = draw(collection(40));
  const head = one(v.root, 'head');
  assert.equal(head.childNodes[0].className, 'strip', 'the strip first, on the left of the title');
  assert.equal(head.childNodes[1].tagName, 'H2');
  assert.deepEqual(words(v), ['Add · 0 of 20', 'Look', 'Top', 'End']);
  assert.deepEqual(byClass(v.root, 'btn').map((b) => b.className), ['btn add off', 'btn look', 'btn top', 'btn end']);
  assert.equal(one(v.root, 'keys').textContent, 'Enter: tick · Hold Enter or Look: full screen · Left or Up at the edge: Add · Back: home');
  // ticked: ready; 20 ticked: full
  v = draw(collection(40, { keys: ['enter', 'right', 'enter'] }));
  assert.equal(one(v.root, 'add').textContent, 'Add · 2 of 20');
  assert.ok(one(v.root, 'add').classList.contains('ready'));
  assert.ok(!one(v.root, 'add').classList.contains('full'));
  const s = collection(40);
  const ticked = {};
  for (let i = 0; i < S.MAX_BATCH; i += 1) { ticked['c/' + i] = true; }
  const full = Object.assign({}, s, { collection: Object.assign({}, s.collection, { ticked }) });
  v = draw(full);
  assert.equal(one(v.root, 'add').textContent, 'Add · 20 of 20');
  assert.ok(one(v.root, 'add').classList.contains('full'));
  assert.ok(one(v.root, 'add').classList.contains('ready'));
  // connecting: off
  assert.ok(one(draw(collection(5, { status: { link: 'connecting' }, keys: ['enter'] })).root, 'add').classList.contains('off'));
  // on the strip: one focus ring, on the button; the help in the focus line; the strip's keys line
  v = draw(collection(40, { keys: ['left', 'right'] }));
  assert.equal(byClass(v.root, 'focus').length, 1);
  assert.ok(one(v.root, 'look').classList.contains('focus'));
  const line = one(v.root, 'focusline');
  assert.equal(line.childNodes[0].textContent, 'See the picture you came from on the whole screen, as it will sit on the TV.');
  assert.equal(one(line, 'what').textContent, 'Holding Enter on a picture does the same.');
  assert.equal(one(line, 'where').textContent, 'Row 1 of 7 · 40 pictures');
  assert.equal(one(v.root, 'keys').textContent, 'Left and Right: choose · Enter: press · Down: back to the pictures · Back: home');
  v = draw(collection(40, { keys: ['down', 'left', 'right', 'right'] }));
  assert.equal(one(v.root, 'focusline').childNodes[0].textContent, 'Go to the first picture.');
  assert.equal(one(one(v.root, 'focusline'), 'where').textContent, 'Row 2 of 7 · 40 pictures', 'the row of the picture it came from');
  v = draw(collection(40, { keys: ['left', 'right', 'right', 'right'] }));
  assert.equal(one(v.root, 'focusline').childNodes[0].textContent, 'Go to the last picture.');
  // Previews again: only while a picture on screen has a failed preview
  const withFailed = (ids, extra) => Object.assign({}, s, { collection: Object.assign({}, s.collection, { failed: ids }, extra || {}) });
  assert.deepEqual(words(draw(withFailed({ 'c/30': true }))), ['Add · 0 of 20', 'Look', 'Top', 'End'], 'a failed preview off screen');
  v = draw(withFailed({ 'c/3': true }, { focus: { area: 'strip', button: 'retry', from: 0, memoCol: 0 } }));
  assert.deepEqual(words(v), ['Add · 0 of 20', 'Look', 'Top', 'End', 'Previews again']);
  assert.ok(one(v.root, 'retry').classList.contains('focus'));
  assert.equal(one(v.root, 'focusline').childNodes[0].textContent, 'Ask again for the previews on screen that could not be loaded.');
  // a list's previews come at most two at a time; only Frame Crop's one at a time, through the gate
  assert.equal(one(one(v.root, 'focusline'), 'what').textContent, 'They come at most two at a time.');
  assert.ok(!/one at a time/.test(one(one(v.root, 'focusline'), 'what').textContent), 'not for a list');
  v = draw(withFailed({ 'c/3': true }, { kind: 'framecrop', focus: { area: 'strip', button: 'retry', from: 0, memoCol: 0 } }));
  assert.equal(one(one(v.root, 'focusline'), 'what').textContent, 'They come one at a time, a second apart.');
  // no pictures, or loading: no strip
  assert.equal(byClass(draw(collection(0, { problem: 'This collection could not be loaded.' })).root, 'strip').length, 0);
  assert.equal(byClass(draw(collection(0, { loading: true })).root, 'strip').length, 0);
  // the head rule: the title takes what is left, the subtitle at most 420 px, both cut with an ellipsis
  const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel) => new RegExp('(^|\\n)' + sel.replace(/\./g, '\\.') + ' \\{([^}]*)\\}').exec(css)[2];
  assert.match(rule('.head h2'), /flex: 1 1 auto;/);
  assert.match(rule('.head h2'), /text-overflow: ellipsis;/);
  assert.match(rule('.head .sub'), /max-width: 420px;/);
  assert.match(rule('.head .sub'), /text-overflow: ellipsis;/);
  assert.match(rule('.head'), /height: 66px;/);
  // 6 px of room above and to the left of the strip inside .screen's clip, for the 6 px focus ring;
  // the head still takes 6 + 66 + 4 = 76 px, as it did with 66 + 10
  assert.match(rule('.head'), /margin: 6px 0 4px 0;/);
  assert.match(rule('.head'), /padding-left: 6px;/);
  assert.match(rule('.letters'), /padding-left: 6px;/);
  assert.match(rule('.strip'), /flex: 0 0 auto;/);
  assert.match(rule('.btn'), /white-space: nowrap;/);
  assert.ok(!/(^|\n)\.foot \{/.test(css), 'the old foot under the grid is gone');
});

// ------------------------------------------------------------------ 1.2.0: try again (S5)

test('try again: an empty collection says Enter: try again; Home shows the real count and Read the lists again before Check connection', () => {
  const empty = draw(collection(0, { problem: 'This collection could not be loaded.' }));
  assert.equal(one(empty.root, 'keys').textContent, 'Enter: try again · Back: home');
  const fromArtists = run(artistsScreen({ rows: artistRows(3) }), key('enter'), { type: 'collection-loaded', id: 'framecrop-artist-made-up-painter-0', items: [], problem: 'Made-up problem.' });
  assert.equal(one(draw(fromArtists).root, 'keys').textContent, 'Enter: try again · Back: artists');
  // the count once loaded
  const back = run(collection(37), key('back'));
  assert.equal(byClass(draw(back).root, 'entry')[0].textContent, 'Made-up listMade-up museum · 37 pictures');
  // the copy in the app: the row, focused like any other
  const bundled = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'bundled', problem: 'x' }, key('down'), key('down'));
  const rows = byClass(draw(bundled).root, 'entry');
  assert.deepEqual(rows.map((e) => e.textContent), ['Made-up listMade-up museum · 40 pictures', 'Made-up painterFrame Crop, read live', 'Read the lists again', 'Check connection']);
  assert.ok(rows[2].classList.contains('focus'));
  assert.equal(byClass(draw(home()).root, 'entry').filter((e) => e.textContent === 'Read the lists again').length, 0, 'not when the lists came from GitHub');
});

// ------------------------------------------------------------------ 1.2.0: the names screen, the letter bar, Home (S6)

// 72 made-up names in letter order: # 0-1, A 2-11, B 12-19, D 20-31, M 32-68, Z 69-71.
function letteredRows() {
  const groups = [['1 Made Up', 2], ['Able Made Up', 10], ['Brook Made Up', 8], ['Dale Made Up', 12], ['Moss Made Up', 37], ['Zed Made Up', 3]];
  const out = [];
  for (const [word, n] of groups) {
    for (let i = 0; i < n; i += 1) { out.push({ id: 'framecrop-artist-made-up-' + out.length, title: word + ' ' + i }); }
  }
  return out;
}

test('names screen: the letter bar (27 cells, empty ones greyed, the focused one ringed), its keys line, the Letter M line', () => {
  const names = artistsScreen({ rows: letteredRows() });
  const v = draw(names);
  const cells = byClass(one(v.root, 'letters'), 'letter');
  assert.equal(cells.length, 27);
  assert.equal(cells.map((c) => c.textContent).join(''), '#ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  assert.deepEqual(cells.filter((c) => !c.classList.contains('empty')).map((c) => c.textContent), ['#', 'A', 'B', 'D', 'M', 'Z']);
  assert.equal(byClass(v.root, 'focus').length, 1, 'the ring is on the name');
  assert.ok(byClass(v.root, 'artist')[0].classList.contains('focus'));
  assert.equal(one(v.root, 'keys').textContent, 'Arrows: move · Enter: open · Left or Up at the edge: letters · Back: home');
  // the bar is above the names
  const box = one(v.root, 'artists');
  const order = box.childNodes.map((n) => n.className);
  assert.ok(order.indexOf('letters') !== -1 && order.indexOf('letters') < order.indexOf('artist-grid'));
  // in the bar: the ring on the letter, the Letter line, its keys line
  const bar = draw(run(names, key('left'), key('right'), key('right'), key('right'), key('right')));
  const focused = byClass(bar.root, 'focus');
  assert.equal(focused.length, 1);
  assert.equal(focused[0].textContent, 'M');
  assert.ok(focused[0].classList.contains('letter'));
  assert.match(bar.text, /Letter M: 37 names\. Enter: jump to the first\./);
  assert.ok(!/Showing/.test(bar.text));
  assert.equal(one(bar.root, 'keys').textContent, 'Left and Right: choose a letter · Enter: jump to it · Down: back to the names · Back: home');
  // after the jump the ring is on the first M name, at the top of the names on screen
  const jumped = draw(run(names, key('left'), key('right'), key('right'), key('right'), key('right'), key('enter')));
  const shown = byClass(jumped.root, 'artist');
  assert.equal(shown[0].textContent, 'Dale Made Up 10');
  assert.ok(shown[2].classList.contains('focus'));
  assert.equal(shown[2].textContent, 'Moss Made Up 0');
  // no bar for one screen of names, or names not in letter order
  assert.equal(byClass(draw(artistsScreen({ rows: letteredRows().slice(0, 24) })).root, 'letters').length, 0);
  assert.equal(byClass(draw(artistsScreen({ rows: letteredRows().reverse() })).root, 'letters').length, 0);
  // the CSS: 27 cells of 56 px fit in the 1792 px box; empty ones greyed
  const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.letters \.letter \{[^}]*width: 56px;[^}]*margin-right: 6px;/);
  assert.match(css, /\.letters \.letter\.empty \{ color: #5a5f66; \}/);
  assert.match(css, /\.artist-grid \{[^}]*grid-gap: 8px 24px;/);
});

test('Home: More above / More above and below; Read the lists again', () => {
  const many = Array.from({ length: S.HOME_ROWS + 3 }, (_, i) => ({ id: 'c' + i, kind: 'list', title: 'Made-up list ' + i, subtitle: 'Made-up museum', count: 3 }));
  let s = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: many, from: 'bundled', problem: 'x' });
  assert.equal(one(draw(s).root, 'more').textContent, 'More below: press Down.');
  for (let i = 0; i < 6; i += 1) { s = run(s, key('down')); }
  assert.equal(one(draw(s).root, 'more').textContent, 'More above and below: press Up or Down.');
  for (let i = 0; i < 10; i += 1) { s = run(s, key('down')); }
  const bottom = draw(s);
  assert.equal(one(bottom.root, 'more').textContent, 'More above: press Up.');
  const rows = byClass(bottom.root, 'entry').map((e) => e.textContent);
  assert.deepEqual(rows.slice(-2), ['Read the lists again', 'Check connection']);
});

// ------------------------------------------------------------------ 1.2.0: the look (S7a)

test('the look: no top bar, root class look-mode, the picture filling the page with the same fit, the strip words (12 of 40, Ticked, the notice), nothing but the picture when hidden; only blob addresses', () => {
  const list = items(40).map((it, i) => (i === 11
    ? Object.assign({}, it, { title: 'Made-up crop', artist: 'Example Painter', date: '1872', credit: 'Made-up museum', fit: 'crop', crop: { x: 0.5, y: 0.3 }, fullWidth: 2000, fullHeight: 3000 })
    : (i === 12 ? Object.assign({}, it, { mark: 'on-tv' }) : it)));
  const urls = (id) => 'blob:made-up-' + id.replace('/', '-');
  const helpers = { previewUrlFor: urls, previewStateFor: () => 'ok', previewSizeFor: () => null };
  // the Look button from picture 0, then Right to picture 11, then Enter ticks it
  const s = detailed(list, { keys: ['left', 'right', 'enter'].concat(Array(11).fill('right'), ['enter']) });
  assert.equal(s.screen, 'look');
  const doc = createFakeDocument();
  V.render(doc, s, helpers);
  const root = doc.getElementById('app');
  assert.equal(root.className, 'look-mode');
  assert.equal(byClass(root, 'top').length, 0, 'no top bar');
  assert.equal(root.childNodes.length, 1, 'only the look');
  const box = one(root, 'look');
  const img = one(box, 'preview');
  assert.equal(img.src, 'blob:made-up-c-11');
  // the same fit as its tile: planFit's window, as inline percentages of the 16:9 page
  assert.equal(img.className, 'preview fit-crop');
  assert.deepEqual([img.style.width, img.style.height, img.style.left, img.style.top], ['100%', '266.667%', '0%', '-30.044%']);
  const info = one(box, 'lookinfo');
  assert.equal(one(info, 'ltitle').textContent, 'Made-up crop');
  assert.equal(one(info, 'ldetail').textContent, 'Example Painter · 1872 · Made-up museum · Cropped to fill the screen · Too small for the TV: it would not be sent');
  assert.equal(one(info, 'now').textContent, '12 of 40 · ✓ Ticked');
  assert.equal(byClass(info, 'lnotice').length, 0);
  assert.equal(one(root, 'keys').textContent, 'Left and Right: previous and next · Enter: tick · Down: hide these lines · Back: the grid');
  // a picture on the TV: its badge words and the notice
  const onTv = run(s, key('right'), key('enter'));
  let v = draw(onTv, helpers);
  assert.equal(one(v.root, 'now').textContent, '13 of 40 · On the TV · Already on the TV.');
  assert.equal(one(v.root, 'lnotice').textContent, 'Already on the TV.');
  assert.equal(one(v.root, 'ldetail').textContent, 'Whole picture, black bars where needed');
  assert.equal(one(v.root, 'preview').className, 'preview fit-border');
  // hidden: nothing but the picture
  v = draw(run(s, key('down')), helpers);
  assert.equal(byClass(v.root, 'lookinfo').length, 0);
  assert.equal(byClass(v.root, 'keys').length, 0);
  assert.equal(v.text, '');
  assert.equal(byClass(v.root, 'preview').length, 1);
  // a notice shows the lines again
  v = draw(run(s, key('down'), key('right'), key('enter')), helpers);
  assert.equal(one(v.root, 'lnotice').textContent, 'Already on the TV.');
  // no preview yet, or a failed one: the words in the middle of the black page
  v = draw(s, { previewUrlFor: () => null, previewStateFor: () => 'loading' });
  assert.equal(one(one(v.root, 'look'), 'pic').textContent, 'Loading the preview…');
  v = draw(s, { previewUrlFor: () => null, previewStateFor: () => null });
  assert.equal(one(one(v.root, 'look'), 'pic').textContent, 'Loading the preview…');
  v = draw(s, { previewUrlFor: () => null, previewStateFor: () => 'failed' });
  assert.equal(one(one(v.root, 'look'), 'pic').textContent, 'No preview. Move away and back to ask again.');
  // one picture: Left and Right cannot move, so the words say Back, then Look
  const single = detailed(items(1), { keys: ['left', 'right', 'enter'] });
  assert.equal(single.screen, 'look');
  v = draw(single, { previewUrlFor: () => null, previewStateFor: () => 'failed' });
  assert.equal(one(one(v.root, 'look'), 'pic').textContent, 'No preview. Press Back, then Look, to ask again.');
  assert.ok(!/Move away/.test(v.text));
  v = draw(detailed(items(2), { keys: ['left', 'right', 'enter'] }), { previewUrlFor: () => null, previewStateFor: () => 'failed' });
  assert.equal(one(one(v.root, 'look'), 'pic').textContent, 'No preview. Move away and back to ask again.', 'two pictures: as before');
  // only blob: addresses
  v = draw(s, { previewUrlFor: () => 'https://example.invalid/made-up.jpg', previewStateFor: () => 'ok' });
  assert.equal(byClass(v.root, 'preview').length, 0);
  assert.ok(!v.text.includes('example.invalid'));
  // Back: the grid again, with its top bar and the page's padding
  V.render(doc, run(s, key('back')), helpers);
  assert.equal(root.className, '');
  assert.equal(root.childNodes[0].className, 'top');
  assert.ok(byClass(root, 'tile')[11].classList.contains('focus'));
  // the CSS: the whole page, on black, with no padding
  const css = fs.readFileSync(path.join(__dirname, '..', 'app', 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /#app\.look-mode \{ padding: 0; \}/);
  assert.match(css, /\.look \{[^}]*width: 1920px; height: 1080px; background: #000000;/);
  assert.match(css, /\.look \.pic \{[^}]*width: 1920px; height: 1080px;/);
});

// ------------------------------------------------------------------ 1.2.0: holding Enter (S7b)

// A copy of the view module drawn against a stubbed copy of the state module (HOLD_TO_LOOK false).
function viewWith(stateModule) {
  const file = path.join(__dirname, '..', 'app', 'js', 'ui-view.js');
  const mod = { exports: {} };
  const fakeRequire = (name) => (name === './ui-state.js' ? stateModule : require(path.join(__dirname, '..', 'app', 'js', name)));
  new Function('module', 'require', fs.readFileSync(file, 'utf8'))(mod, fakeRequire);
  return mod.exports;
}

test('Check connection: the Remote line', () => {
  const checking = run(home(), key('down'), key('down'), key('enter'),
    { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'pass', detail: 'Works.' });
  // no key facts yet: no line
  assert.equal(byClass(draw(checking).root, 'remote').length, 0);
  let v = draw(run(checking, { type: 'key-facts', facts: { enterUpSeen: true, anyUpSeen: true, markedRepeats: false, holdsByRepeat: 2, holdsByTimer: 0 } }));
  assert.equal(one(v.root, 'remote').textContent, 'Remote: Enter releases seen: yes · other key releases: yes · held keys marked by the TV: not seen yet · holds found: 2 by repeats, 0 by the timer.');
  assert.ok(one(v.root, 'remote').classList.contains('small'));
  v = draw(run(checking, { type: 'key-facts', facts: { enterUpSeen: false, anyUpSeen: true, markedRepeats: true, holdsByRepeat: 0, holdsByTimer: 1 } }));
  assert.equal(one(v.root, 'remote').textContent, 'Remote: Enter releases seen: not seen yet · other key releases: yes · held keys marked by the TV: yes · holds found: 0 by repeats, 1 by the timer.');
  // under the advice
  v = draw(run(checking, { type: 'check-row', id: 'art-api', label: 'Art service version', status: 'fail', detail: 'No.', advice: 'Made-up advice.' },
    { type: 'key-facts', facts: {} }));
  const box = one(v.root, 'check');
  const kids = box.childNodes.map((n) => n.className);
  assert.ok(kids.indexOf('small remote') > kids.indexOf('small problem wrap'));
  assert.equal(kids.indexOf('small remote'), kids.length - 1);
});

test('with HOLD_TO_LOOK false (a stubbed copy of the state module), the keys line has no Hold Enter', () => {
  const offState = Object.freeze(Object.assign({}, S, { HOLD_TO_LOOK: false }));
  const V2 = viewWith(offState);
  const drawWith = (view, state) => {
    const doc = createFakeDocument();
    view.render(doc, state, {});
    return doc.getElementById('app');
  };
  const s = collection(40);
  assert.equal(one(drawWith(V, s), 'keys').textContent, 'Enter: tick · Hold Enter or Look: full screen · Left or Up at the edge: Add · Back: home');
  assert.equal(one(drawWith(V2, s), 'keys').textContent, 'Enter: tick · Look: full screen · Left or Up at the edge: Add · Back: home');
  // the Look help: its second line only while holding is on
  const onLook = collection(40, { keys: ['left', 'right'] });
  assert.equal(one(one(drawWith(V, onLook), 'focusline'), 'what').textContent, 'Holding Enter on a picture does the same.');
  assert.equal(one(one(drawWith(V2, onLook), 'focusline'), 'what').textContent, '');
  assert.equal(one(drawWith(V2, onLook), 'focusline').childNodes[0].textContent, 'See the picture you came from on the whole screen, as it will sit on the TV.');
});
