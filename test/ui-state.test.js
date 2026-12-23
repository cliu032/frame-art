/*
 * The screen state machine (app/js/ui-state.js), with no page and no TV: grid movement for 1, 5,
 * 6, 7 and 40 pictures in the 6-column grid, the 20-tick limit, greyed pictures, the Add button,
 * every Back, key repeat and the settle time, and above all that 'confirm-batch' comes only from a
 * fresh Enter on Confirm, with exactly the pictures that screen lists.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../app/js/ui-state.js');

const COLS = S.COLS;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.keys(o).forEach((k) => deepFreeze(o[k]));
  }
  return o;
}

// Runs events in order; every input state is frozen, so a change in place would throw.
function run(state, ...events) {
  let s = state;
  const effects = [];
  for (const ev of events) {
    const out = S.reduce(deepFreeze(s), ev);
    s = out.state;
    effects.push(...out.effects);
  }
  return { state: s, effects };
}

const key = (k, extra) => Object.assign({ type: 'key', key: k }, extra || {});
const keys = (...ks) => ks.map((k) => key(k));

function items(n, marks) {
  return Array.from({ length: n }, (_, i) => ({ id: 'c/' + i, title: 'Made-up picture ' + i, artist: null, mark: (marks && marks[i]) || 'tickable' }));
}

const ENTRIES = [
  { id: 'c', kind: 'list', title: 'Made-up list', subtitle: 'Made-up museum', count: 40 },
  { id: 'fc', kind: 'framecrop', title: 'Made-up painter', subtitle: 'Frame Crop, read live' }
];

// Home with the index loaded and the TV link working.
function homeReady(link) {
  return run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'github', problem: null },
    { type: 'status', link: link || 'ok', myPhotos: 3, freeBytes: 2100000000 }).state;
}

// The collection 'c' open with n made-up pictures.
function inCollection(n, opts = {}) {
  const r = run(homeReady(opts.link), key('enter'), { type: 'collection-loaded', id: 'c', items: items(n, opts.marks), problem: null, from: 'github' });
  return r.state;
}

const focusOf = (s) => (s.collection.focus.area === 'strip' && s.collection.focus.button === 'add' ? 'add' : s.collection.focus.index);

// Frame Crop: all artists, as the third entry (Home: c, fc, all artists, then Check connection).
const ART_ENTRIES = ENTRIES.concat([{ id: 'fc-all', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' }]);
const artistRows = (n) => Array.from({ length: n }, (_, i) => ({ id: 'framecrop-artist-made-up-painter-' + String(i).padStart(2, '0'), title: 'Made Up Painter ' + i }));

function homeWithArtists() {
  return run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ART_ENTRIES, from: 'github', problem: null },
    { type: 'status', link: 'ok', myPhotos: 3, freeBytes: 2100000000 }).state;
}

// The artists screen, still reading (loaded: false) or with n made-up names.
function inArtists(n, loaded = true) {
  const r = run(homeWithArtists(), key('down'), key('down'), key('enter'));
  return loaded ? run(r.state, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(n), problem: null, note: null }).state : r.state;
}

test('only the arrows, Enter and Back are read', () => {
  assert.deepEqual({ ...S.REMOTE_CODES }, { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'enter', 10009: 'back' });
  assert.ok(Object.isFrozen(S.REMOTE_CODES));
  for (const code of [0, 8, 27, 32, 48, 403, 404, 405, 406, 412, 415, 417, 427, 428, 10182, 10252, 10233]) {
    assert.equal(S.keyName(code), null, String(code));
  }
  // an unknown key name changes nothing
  const s = homeReady();
  const r = S.reduce(s, key('play'));
  assert.deepEqual(r.state, s);
  assert.deepEqual(r.effects, []);
});

test('start: Home at once, connecting, with the index and the link asked for', () => {
  const r = run(S.initial(), { type: 'start', at: 5 });
  assert.equal(r.state.screen, 'home');
  assert.equal(r.state.status.link, 'connecting');
  assert.equal(r.state.home.loading, true);
  assert.deepEqual(r.effects, [{ type: 'load-index' }, { type: 'connect' }]);
  const loaded = run(r.state, { type: 'index-loaded', entries: ENTRIES, from: 'bundled', problem: 'GitHub could not be read.' }).state;
  assert.equal(loaded.home.loading, false);
  assert.equal(loaded.home.listsFrom, 'bundled');
  assert.equal(loaded.home.entries.length, 2);
  assert.equal(loaded.home.entries[1].kind, 'framecrop');
});

test('moveInGrid: 1 picture', () => {
  for (const dir of ['left', 'right', 'up']) {
    assert.deepEqual(S.moveInGrid(0, 1, COLS, dir, 0), { index: 0, memoCol: 0, leave: null }, dir);
  }
  assert.deepEqual(S.moveInGrid(0, 1, COLS, 'down', 0), { index: 0, memoCol: 0, leave: 'down' });
});

test('moveInGrid: 5 pictures (one short row)', () => {
  let r = { index: 0, memoCol: 0 };
  for (let i = 1; i <= 4; i += 1) {
    r = S.moveInGrid(r.index, 5, COLS, 'right', r.memoCol);
    assert.equal(r.index, i);
  }
  assert.equal(S.moveInGrid(4, 5, COLS, 'right', 4).index, 4, 'the row end stops, no wrap');
  assert.equal(S.moveInGrid(0, 5, COLS, 'left', 0).index, 0, 'the row start stops, no wrap');
  for (let i = 0; i < 5; i += 1) {
    assert.equal(S.moveInGrid(i, 5, COLS, 'down', i).leave, 'down', 'down from any column reaches Add');
    assert.equal(S.moveInGrid(i, 5, COLS, 'up', i).index, i, 'the top row stops');
  }
});

test('moveInGrid: 6 pictures (exactly one full row)', () => {
  assert.equal(S.moveInGrid(5, 6, COLS, 'right', 5).index, 5, 'no wrap into a next row');
  assert.equal(S.moveInGrid(5, 6, COLS, 'down', 5).leave, 'down');
  assert.equal(S.moveInGrid(0, 6, COLS, 'down', 0).leave, 'down');
});

test('moveInGrid: 7 pictures (a last row of one)', () => {
  // down into the shorter last row lands on its last picture, and up comes back to the column
  const d = S.moveInGrid(5, 7, COLS, 'down', 5);
  assert.deepEqual(d, { index: 6, memoCol: 5, leave: null });
  assert.deepEqual(S.moveInGrid(6, 7, COLS, 'up', d.memoCol), { index: 5, memoCol: 5, leave: null });
  assert.equal(S.moveInGrid(6, 7, COLS, 'right', 0).index, 6, 'the end of the pictures stops');
  assert.equal(S.moveInGrid(6, 7, COLS, 'down', 5).leave, 'down');
  assert.equal(S.moveInGrid(5, 7, COLS, 'right', 5).index, 5, 'right on the last column never jumps to the next row');
});

test('moveInGrid: 40 pictures (seven rows, a last row of four)', () => {
  assert.equal(S.moveInGrid(9, 40, COLS, 'down', 3).index, 15);
  assert.equal(S.moveInGrid(15, 40, COLS, 'up', 3).index, 9);
  assert.equal(S.moveInGrid(33, 40, COLS, 'down', 3).index, 39);
  const d = S.moveInGrid(35, 40, COLS, 'down', 5);
  assert.deepEqual(d, { index: 39, memoCol: 5, leave: null });
  assert.equal(S.moveInGrid(39, 40, COLS, 'up', 5).index, 35, 'up returns to the remembered column');
  assert.equal(S.moveInGrid(36, 40, COLS, 'down', 0).leave, 'down');
  assert.equal(S.moveInGrid(39, 40, COLS, 'down', 3).leave, 'down');
  assert.equal(S.moveInGrid(30, 40, COLS, 'down', 0).index, 36);
});

test('moveInGrid: every picture, every direction, 1 to 40 pictures: clear edges, never a wrap', () => {
  for (let n = 1; n <= 40; n += 1) {
    const lastRow = Math.floor((n - 1) / COLS);
    for (let i = 0; i < n; i += 1) {
      const row = Math.floor(i / COLS);
      const col = i % COLS;
      for (let memo = 0; memo < COLS; memo += 1) {
        const l = S.moveInGrid(i, n, COLS, 'left', memo);
        assert.equal(l.index, col > 0 ? i - 1 : i);
        assert.equal(l.leave, null);
        const r = S.moveInGrid(i, n, COLS, 'right', memo);
        assert.equal(r.index, (col < COLS - 1 && i + 1 < n) ? i + 1 : i);
        assert.equal(Math.floor(r.index / COLS), row, 'right stays in the row');
        const u = S.moveInGrid(i, n, COLS, 'up', memo);
        assert.equal(u.index, row > 0 ? (row - 1) * COLS + memo : i);
        assert.equal(u.leave, null, 'up never leaves the grid');
        const dn = S.moveInGrid(i, n, COLS, 'down', memo);
        if (row === lastRow) {
          assert.equal(dn.leave, 'down');
          assert.equal(dn.index, i);
        } else {
          assert.equal(dn.leave, null);
          assert.equal(dn.index, Math.min((row + 1) * COLS + memo, n - 1));
        }
        for (const x of [l, r, u, dn]) {
          assert.ok(x.index >= 0 && x.index < n);
        }
      }
    }
  }
});

test('topRowFor keeps the focus row on screen and moves no more than needed', () => {
  assert.equal(S.topRowFor(0, 0, 3, 7), 0);
  assert.equal(S.topRowFor(2, 0, 3, 7), 0);
  assert.equal(S.topRowFor(3, 0, 3, 7), 1);
  assert.equal(S.topRowFor(6, 1, 3, 7), 4);
  assert.equal(S.topRowFor(4, 4, 3, 7), 4);
  assert.equal(S.topRowFor(3, 4, 3, 7), 3);
  assert.equal(S.topRowFor(0, 0, 3, 1), 0);
  assert.equal(S.topRowFor(1, 5, 3, 2), 0, 'clamped when the grid is shorter than the screen');
});

test('Home: up and down are clamped, no wrap; Enter opens a collection or Check connection', () => {
  let s = homeReady();
  s = run(s, key('up')).state;
  assert.equal(s.home.focus, 0);
  s = run(s, ...keys('down', 'down', 'down', 'down')).state;
  assert.equal(s.home.focus, 2, 'the last row is Check connection');
  assert.deepEqual(run(s, key('left')).state, run(s, key('right')).state);
  const ck = run(s, key('enter'));
  assert.equal(ck.state.screen, 'check');
  assert.deepEqual(ck.effects, [{ type: 'run-checks' }]);
  const open = run(homeReady(), key('down'), key('enter'));
  assert.equal(open.state.screen, 'collection');
  assert.equal(open.state.collection.id, 'fc');
  assert.equal(open.state.collection.kind, 'framecrop');
  assert.equal(open.state.collection.loading, true);
  assert.deepEqual(open.effects, [{ type: 'open-collection', id: 'fc' }]);
});

test('Collection: while loading only Back works; a late or foreign load is ignored', () => {
  const s = run(homeReady(), key('enter')).state;
  for (const k of ['left', 'right', 'up', 'down', 'enter']) {
    const r = run(s, key(k));
    assert.deepEqual(r.effects, []);
    assert.equal(r.state.collection.loading, true);
  }
  assert.equal(run(s, { type: 'collection-loaded', id: 'fc', items: items(3) }).state.collection.loading, true, 'another id');
  const back = run(s, key('back'));
  assert.equal(back.state.screen, 'home');
  assert.deepEqual(back.effects, [{ type: 'release-previews', id: 'c' }]);
  assert.equal(run(back.state, { type: 'collection-loaded', id: 'c', items: items(3) }).state.collection, null, 'arriving off the screen');
  const loaded = run(s, { type: 'collection-loaded', id: 'c', items: items(40), problem: null });
  assert.equal(loaded.state.collection.loading, false);
  assert.deepEqual(loaded.effects, [{ type: 'load-previews', id: 'c', itemIds: items(18).map((i) => i.id) }], 'previews for the rows on screen');
  const failed = run(s, { type: 'collection-loaded', id: 'c', items: [], problem: 'The Frame Crop page could not be read.' }).state;
  assert.equal(failed.collection.problem, 'The Frame Crop page could not be read.');
  assert.deepEqual(run(failed, ...keys('down', 'right')).effects, []);
  // Enter tries again, by his press
  const again = run(failed, key('enter'));
  assert.deepEqual(again.effects, [{ type: 'open-collection', id: 'c' }]);
  assert.equal(again.state.collection.loading, true);
});

test('Collection: moving down the 40-picture grid scrolls and asks for the new rows\' previews', () => {
  let s = inCollection(40);
  let r = run(s, ...keys('down', 'down'));
  assert.equal(focusOf(r.state), 12);
  assert.equal(r.state.collection.topRow, 0);
  assert.deepEqual(r.effects, []);
  r = run(r.state, key('down'));
  assert.equal(r.state.collection.topRow, 1);
  assert.deepEqual(r.effects, [{ type: 'load-previews', id: 'c', itemIds: items(24).slice(6).map((i) => i.id) }]);
  s = run(r.state, ...keys('right', 'right', 'right', 'right', 'right', 'right', 'right', 'down', 'down', 'down')).state;
  assert.equal(focusOf(s), 39, 'down into the short last row');
  assert.equal(s.collection.topRow, 4);
  s = run(s, key('up')).state;
  assert.equal(focusOf(s), 35, 'up comes back to the column');
});

test('Collection: the Add button is reached with Down from the last row, from any column', () => {
  for (const n of [1, 5, 6, 7, 40]) {
    const lastRow = Math.floor((n - 1) / COLS);
    for (let col = 0; col < Math.min(COLS, n); col += 1) {
      let s = inCollection(n);
      s = run(s, ...Array(col).fill(key('right')), ...Array(lastRow).fill(key('down'))).state;
      assert.equal(Math.floor(focusOf(s) / COLS), lastRow, n + ' pictures, column ' + col);
      const from = focusOf(s);
      s = run(s, key('down')).state;
      assert.equal(focusOf(s), 'add', n + ' pictures, column ' + col);
      assert.equal(s.collection.focus.from, from);
      // left and up do nothing on Add; right goes to Look; down returns to the same picture
      for (const k of ['left', 'up']) {
        assert.equal(focusOf(run(s, key(k)).state), 'add');
      }
      assert.equal(run(s, key('right')).state.collection.focus.button, 'look');
      const down = run(s, key('down')).state;
      assert.equal(down.collection.focus.area, 'grid');
      assert.equal(focusOf(down), from);
      assert.equal(Math.floor(focusOf(down) / COLS), lastRow);
    }
  }
});

test('Collection: Enter ticks and unticks; the 21st tick is refused with a short message', () => {
  // walk the grid in rows with the arrows, ticking each picture in turn
  let s = inCollection(40);
  let ticked = 0;
  for (let row = 0; row < 4 && ticked < 21; row += 1) {
    for (let c = 0; c < COLS && ticked < 21; c += 1) {
      const target = row * COLS + c;
      // move from the current focus to the target with arrows
      while (Math.floor(focusOf(s) / COLS) < row) { s = run(s, key('down')).state; }
      while (focusOf(s) % COLS < c) { s = run(s, key('right')).state; }
      while (focusOf(s) % COLS > c) { s = run(s, key('left')).state; }
      assert.equal(focusOf(s), target);
      s = run(s, key('enter')).state;
      ticked += 1;
      if (ticked <= 20) {
        assert.equal(s.collection.ticked['c/' + target], true);
        assert.equal(s.collection.notice, null);
      }
    }
  }
  assert.equal(Object.keys(s.collection.ticked).length, 20);
  assert.equal(s.collection.ticked['c/20'], undefined, 'the 21st is not ticked');
  assert.equal(s.collection.notice, 'At most 20 pictures in one go.');
  // the notice clears on the next key; unticking makes room again
  s = run(s, key('left')).state;
  assert.equal(s.collection.notice, null);
  s = run(s, key('enter')).state;
  assert.equal(Object.keys(s.collection.ticked).length, 19);
  s = run(s, key('right'), key('enter')).state;
  assert.equal(s.collection.ticked['c/20'], true);
  assert.equal(Object.keys(s.collection.ticked).length, 20);
});

test('Collection: pictures on the TV are greyed and cannot be ticked; maybe-on-TV ones can, with a warning', () => {
  let s = inCollection(5, { marks: { 1: 'on-tv', 2: 'maybe-on-tv' } });
  s = run(s, key('right'), key('enter')).state;
  assert.deepEqual(s.collection.ticked, {});
  assert.equal(s.collection.notice, 'Already on the TV.');
  s = run(s, key('right'), key('enter')).state;
  assert.deepEqual(s.collection.ticked, { 'c/2': true });
  assert.equal(s.collection.notice, 'This one may already be on the TV.');
  // restored ticks drop a picture that is now on the TV
  let again = run(s, key('back'), key('enter')).state;
  again = run(again, { type: 'collection-loaded', id: 'c', items: items(5, { 2: 'on-tv' }) }).state;
  assert.deepEqual(again.collection.ticked, {});
  // marks-updated greys a picture and drops its tick
  let m = run(s, { type: 'marks-updated', id: 'c', marks: { 'c/2': 'on-tv', 'c/1': 'tickable' } }).state;
  assert.equal(m.collection.items[2].mark, 'on-tv');
  assert.equal(m.collection.items[1].mark, 'tickable');
  assert.deepEqual(m.collection.ticked, {});
  m = run(m, key('left'), key('enter')).state;
  assert.deepEqual(m.collection.ticked, { 'c/1': true }, 'a picture removed from the TV is tickable again');
});

test('Collection: Add with nothing ticked, with the link down or connecting, and with ticks', () => {
  let s = run(inCollection(7), ...keys('down', 'down')).state;
  assert.equal(focusOf(s), 'add');
  let r = run(s, key('enter'));
  assert.equal(r.state.collection.notice, 'Tick some pictures first.');
  assert.deepEqual(r.effects, []);
  // tick 5 then 2 (out of order): the effect lists them in grid order
  s = inCollection(7);
  s = run(s, ...keys('right', 'right', 'right', 'right', 'right', 'enter', 'left', 'left', 'left', 'enter', 'down', 'down')).state;
  assert.equal(focusOf(s), 'add');
  // still connecting at start: refused
  r = run(s, { type: 'status', link: 'connecting' }, key('enter'));
  assert.equal(r.state.collection.notice, 'Still connecting to the TV. Try again in a moment.');
  assert.equal(r.state.collection.notice, S.WORDS.linkConnecting);
  assert.deepEqual(r.effects, []);
  assert.equal(r.state.screen, 'collection');
  // the last link failed: Add tries again on a fresh link (main.js refuses, in plain words, if that fails too)
  for (const cause of [null, 'no-art-service']) {
    r = run(s, { type: 'status', link: 'down', cause }, key('enter'));
    assert.deepEqual(r.effects, [{ type: 'prepare-confirm', id: 'c', itemIds: ['c/2', 'c/5'] }]);
    assert.equal(r.state.collection.preparing, true);
    assert.equal(r.state.collection.notice, 'Getting the list ready…');
    assert.equal(r.state.screen, 'collection');
  }
  assert.equal(S.WORDS.linkDown, undefined, 'the old refusal is gone');
  r = run(s, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'prepare-confirm', id: 'c', itemIds: ['c/2', 'c/5'] }]);
  assert.equal(r.state.screen, 'collection', 'Confirm comes only when the list is ready');
  assert.equal(r.state.collection.preparing, true);
  // while it is getting ready, only Back works
  for (const k of ['enter', 'up', 'left']) {
    assert.deepEqual(run(r.state, key(k)).effects, []);
  }
  const refused = run(r.state, { type: 'confirm-refused', id: 'c', reason: 'There is not enough room in My Photos for these pictures.' }).state;
  assert.equal(refused.screen, 'collection');
  assert.equal(refused.collection.notice, 'There is not enough room in My Photos for these pictures.');
  assert.equal(refused.collection.preparing, false);
});

function toConfirm(n = 7) {
  let s = inCollection(n);
  s = run(s, ...keys('enter', 'right', 'enter', 'right', 'enter')).state;
  while (focusOf(s) !== 'add') { s = run(s, key('down')).state; }
  const r = run(s, key('enter'));
  const ids = r.effects[0].itemIds;
  return run(r.state, { type: 'confirm-ready', id: 'c', rows: ids.map((id, i) => ({ itemId: id, title: 'Made-up picture ' + id.slice(2), mark: i === 1 ? 'maybe-on-tv' : 'tickable' })), approxMB: 14 }).state;
}

test('Confirm: shows exactly the ticked pictures; Back cancels with the ticks kept; nothing else makes a batch', () => {
  const s = toConfirm();
  assert.equal(s.screen, 'confirm');
  assert.deepEqual(s.confirm.itemIds, ['c/0', 'c/1', 'c/2']);
  assert.equal(s.confirm.count, 3);
  assert.equal(s.confirm.approxMB, 14);
  assert.equal(s.confirm.maybeOnTv, 1);
  for (const k of ['left', 'right', 'up', 'down']) {
    assert.deepEqual(run(s, key(k)).effects, [], k);
  }
  const back = run(s, key('back'));
  assert.equal(back.state.screen, 'collection');
  assert.equal(back.state.confirm, null);
  assert.deepEqual(back.effects, [{ type: 'cancel-batch' }]);
  assert.deepEqual(back.state.collection.ticked, { 'c/0': true, 'c/1': true, 'c/2': true });
  // a confirm-ready that arrives after leaving is dropped, and the prepared list with it
  let late = run(inCollection(3), key('enter'), key('down'), key('enter')).state;
  late = run(late, key('back'));
  const dropped = run(late.state, { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/0', title: 'x' }], approxMB: 5 });
  assert.equal(dropped.state.screen, 'home');
  assert.deepEqual(dropped.effects, [{ type: 'cancel-batch' }]);
});

test('Confirm: a fresh Enter is the only thing that adds, frozen to the rows shown', () => {
  const s = toConfirm();
  // a held Enter (repeat) and a key inside the settle time are ignored
  assert.deepEqual(run(s, key('enter', { repeat: true })).effects, []);
  const settling = Object.assign({}, s, { settleMs: 400, screenSince: 1000 });
  assert.deepEqual(run(settling, key('enter', { at: 1200 })).effects, []);
  const r = run(s, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'confirm-batch', id: 'c', itemIds: ['c/0', 'c/1', 'c/2'] }]);
  assert.equal(r.state.screen, 'progress');
  assert.deepEqual(r.state.progress.rows.map((x) => [x.itemId, x.state, x.words]), [['c/0', 'waiting', 'Waiting'], ['c/1', 'waiting', 'Waiting'], ['c/2', 'waiting', 'Waiting']]);
  assert.equal(r.state.confirm, null);
  // Enter again on Progress does nothing
  assert.deepEqual(run(r.state, key('enter')).effects, []);
  // Enter on Confirm waits at least CONFIRM_SETTLE_MS (1 s), longer than the other screens' settle
  assert.equal(S.CONFIRM_SETTLE_MS, 1000);
  assert.equal(S.initial().confirmSettleMs, 1000, 'on by default');
  assert.deepEqual(run(settling, key('enter', { at: 1400 })).effects, [], 'past the 400 ms settle, but not the 1 s on Confirm');
  assert.deepEqual(run(settling, key('enter', { at: 1999 })).effects, []);
  assert.equal(run(settling, key('enter', { at: 2000 })).effects[0].type, 'confirm-batch', 'after the settle time a fresh Enter works');
  // other keys on Confirm are not held back by it: Back cancels at once after the 400 ms settle
  assert.deepEqual(run(settling, key('back', { at: 1400 })).effects, [{ type: 'cancel-batch' }]);
});

test('Confirm: Enter half a second after Confirm appears (the first auto-repeat of a held Enter) never adds', () => {
  // Confirm came up at 50 ms (prepare answered at once); the TV's first auto-repeat of the Enter
  // that was pressed on Add comes at about 500 ms, unmarked
  const s = Object.assign({}, toConfirm(), { settleMs: 400, screenSince: 50 });
  for (const at of [450, 500, 550, 650, 900, 1049]) {
    assert.deepEqual(run(s, key('enter', { at })).effects, [], 'Enter at ' + at + ' ms');
  }
  assert.equal(run(s, key('enter', { at: 1050 })).effects[0].type, 'confirm-batch');
  // when switched off (tests only), the normal settle still holds
  const off = Object.assign({}, s, { confirmSettleMs: 0 });
  assert.deepEqual(run(off, key('enter', { at: 300 })).effects, []);
  assert.equal(run(off, key('enter', { at: 450 })).effects[0].type, 'confirm-batch');
});

test('Progress: the settle time starts again when the batch is done, and the summary is kept on the collection', () => {
  let s = run(toConfirm(), key('enter', { at: 0 })).state;
  s = Object.assign({}, s, { settleMs: 400 });
  // Back to stop, then the batch finishes at 5000
  s = run(s, key('back', { at: 3000 })).state;
  assert.equal(s.progress.stopping, true);
  const line = 'Stopped: the TV did not confirm one picture. Check My Photos by hand.';
  s = run(s, { type: 'batch-done', line, at: 5000 }).state;
  assert.equal(s.screenSince, 5000, 'the settle starts again');
  // a second Back tapped while it was stopping lands 100 ms after the end: ignored
  let r = run(s, key('back', { at: 5100 }));
  assert.equal(r.state.screen, 'progress', 'the results stay on screen');
  assert.deepEqual(r.effects, []);
  r = run(s, key('enter', { at: 5399 }));
  assert.equal(r.state.screen, 'progress');
  // after the settle, Back leaves, and the summary line stays readable on the collection
  r = run(s, key('back', { at: 5400 }));
  assert.equal(r.state.screen, 'collection');
  assert.equal(r.state.collection.notice, line);
  assert.deepEqual(r.effects, [{ type: 'refresh-marks', id: 'c' }]);
  // until the next key
  assert.equal(run(r.state, key('left', { at: 9000 })).state.collection.notice, null);
});

test('confirm-batch comes from nothing but a fresh Enter on Confirm (every event on every screen)', () => {
  const events = [
    ...['left', 'right', 'up', 'down', 'enter', 'back'].map((k) => key(k)),
    ...['enter', 'back'].map((k) => key(k, { repeat: true })),
    { type: 'start' }, { type: 'status', link: 'ok' }, { type: 'status', link: 'down' },
    { type: 'index-loaded', entries: ENTRIES, from: 'github' },
    { type: 'collection-loaded', id: 'c', items: items(7) },
    { type: 'marks-updated', id: 'c', marks: { 'c/0': 'on-tv' } },
    { type: 'confirm-ready', id: 'c', rows: [{ itemId: 'c/3', title: 't' }], approxMB: 5 },
    { type: 'confirm-refused', id: 'c', reason: 'no' },
    { type: 'progress', itemId: 'c/0', state: 'added', words: 'Added' },
    { type: 'batch-done', line: 'done' }, { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'pass', detail: 'ok' },
    { type: 'check-done' },
    { type: 'leaving' }, { type: 'status', link: 'down', cause: 'no-art-service' }
  ];
  events.push({ type: 'artists-loaded', id: 'fc-all', rows: artistRows(5) }, { type: 'index-loaded', entries: ART_ENTRIES, from: 'github' },
    { type: 'collection-loaded', id: 'framecrop-artist-made-up-painter-00', items: items(7) });
  // 1.2.0: holding Enter (several presses it may belong to), failed previews, the key facts, held arrows
  events.push({ type: 'enter-held', pressAt: 5000 }, { type: 'enter-held', pressAt: 9000 }, { type: 'enter-held' },
    { type: 'preview-failed', id: 'c', itemId: 'c/1' }, { type: 'preview-ok', id: 'c', itemId: 'c/1' },
    { type: 'key-facts', facts: { enterUpSeen: true, anyUpSeen: true, markedRepeats: false, holdsByRepeat: 2, holdsByTimer: 1 } },
    ...['left', 'right', 'up', 'down'].map((k) => key(k, { repeat: true })));
  const pressed = run(inCollection(7), key('enter', { at: 5000 })).state;
  const starts = [homeReady(), inCollection(7), run(inCollection(7), key('enter'), key('down'), key('enter')).state, toConfirm(),
    run(toConfirm(), key('enter')).state, run(toConfirm(), key('enter'), { type: 'batch-done', line: 'x' }).state,
    run(homeReady(), key('down'), key('down'), key('enter')).state,
    homeWithArtists(), inArtists(0, false), inArtists(30), run(inArtists(30), key('enter')).state,
    // 1.2.0: just after a press a hold may belong to, in the look, on the strip, on the letter bar
    pressed, run(pressed, { type: 'enter-held', pressAt: 5000 }).state, run(lookFrom(inCollection(40), 13), key('enter')).state,
    lookFrom(inCollection(7), 2), run(inCollection(7), key('left')).state, run(inLettered(30), key('left')).state];
  let seen = 0;
  // two steps deep from every start: a confirm-batch effect only ever follows a fresh Enter on Confirm
  for (const start of starts) {
    for (const a of events) {
      const r1 = S.reduce(deepFreeze(start), a);
      for (const e of r1.effects.filter((x) => x.type === 'confirm-batch')) {
        seen += 1;
        assert.equal(start.screen, 'confirm');
        assert.deepEqual([a.type, a.key, a.repeat === true], ['key', 'enter', false]);
        assert.deepEqual(e.itemIds, start.confirm.itemIds);
      }
      for (const b of events) {
        const r2 = S.reduce(deepFreeze(r1.state), b);
        for (const e of r2.effects.filter((x) => x.type === 'confirm-batch')) {
          seen += 1;
          assert.equal(r1.state.screen, 'confirm');
          assert.deepEqual([b.type, b.key, b.repeat === true], ['key', 'enter', false]);
          assert.deepEqual(e.itemIds, r1.state.confirm.itemIds);
        }
      }
    }
  }
  assert.ok(seen > 0);
});

test('Progress: rows in plain words; Back stops after the current picture once; when done Enter or Back returns', () => {
  let s = run(toConfirm(), key('enter')).state;
  s = run(s, { type: 'progress', itemId: 'c/0', state: 'working', words: 'Getting the picture' },
    { type: 'progress', itemId: 'c/0', state: 'added', words: 'Added' },
    { type: 'progress', itemId: 'c/9', state: 'added', words: 'Added' }).state;
  assert.deepEqual(s.progress.rows.map((x) => x.words), ['Added', 'Waiting', 'Waiting']);
  let r = run(s, key('back'));
  assert.deepEqual(r.effects, [{ type: 'stop-after-current' }]);
  assert.equal(r.state.progress.stopping, true);
  assert.equal(r.state.progress.line, 'Stopping after this picture.');
  assert.equal(r.state.screen, 'progress');
  assert.deepEqual(run(r.state, key('back')).effects, [], 'a second Back does nothing');
  s = run(r.state, { type: 'progress', itemId: 'c/1', state: 'not-started', words: 'Not started: you stopped the batch' },
    { type: 'progress', itemId: 'c/2', state: 'not-started', words: 'Not started: you stopped the batch' },
    { type: 'batch-done', line: 'Stopped after you pressed Back. 1 added. 2 not started.' }).state;
  assert.equal(s.progress.done, true);
  assert.equal(s.progress.running, false);
  for (const k of ['enter', 'back']) {
    r = run(s, key(k));
    assert.equal(r.state.screen, 'collection');
    assert.deepEqual(r.state.collection.ticked, {}, 'the ticks are cleared');
    assert.deepEqual(r.state.ticksByCollection.c, {});
    assert.deepEqual(r.effects, [{ type: 'refresh-marks', id: 'c' }], 'Home\'s figures come from the batch\'s own final read');
  }
});

test('Check connection: rows arrive, Enter runs again when finished, Back goes home and later rows are ignored', () => {
  let s = run(homeReady(), key('down'), key('down'), key('enter')).state;
  s = run(s, { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'waiting', detail: '' },
    { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'fail', detail: 'The TV link could not be opened.' }).state;
  assert.equal(s.check.rows.length, 1);
  assert.equal(s.check.rows[0].status, 'fail');
  assert.deepEqual(run(s, key('enter')).effects, [], 'not again while running');
  s = run(s, { type: 'check-done' }).state;
  const again = run(s, key('enter'));
  assert.deepEqual(again.effects, [{ type: 'run-checks' }]);
  assert.deepEqual(again.state.check.rows, []);
  const back = run(s, key('back'));
  assert.equal(back.state.screen, 'home');
  assert.deepEqual(back.effects, [{ type: 'stop-checks' }]);
  assert.equal(run(back.state, { type: 'check-row', id: 'x', label: 'x', status: 'pass', detail: '' }).state.check, null);
});

test('Back everywhere is one level up; on Home it leaves the app', () => {
  assert.deepEqual(run(homeReady(), key('back')).effects, [{ type: 'exit-app' }]);
  const c = run(inCollection(5), key('enter'), key('back'));
  assert.equal(c.state.screen, 'home');
  assert.deepEqual(c.effects, [{ type: 'release-previews', id: 'c' }]);
  // the ticks are kept for the next visit
  const reopened = run(c.state, key('enter'), { type: 'collection-loaded', id: 'c', items: items(5) }).state;
  assert.deepEqual(reopened.collection.ticked, { 'c/0': true });
  assert.equal(run(toConfirm(), key('back')).state.screen, 'collection');
  assert.equal(run(run(homeReady(), key('down'), key('down'), key('enter')).state, key('back')).state.screen, 'home');
  // a held Back does not repeat (it would leave the app)
  assert.deepEqual(run(homeReady(), key('back', { repeat: true })).effects, []);
  // Frame Crop: all artists: an artist's collection goes back to the list, the list goes back Home
  const inArtist = run(inArtists(10), key('enter'), { type: 'collection-loaded', id: 'framecrop-artist-made-up-painter-00', items: items(3) });
  const up1 = run(inArtist.state, key('back'));
  assert.equal(up1.state.screen, 'artists');
  assert.deepEqual(up1.effects, [{ type: 'release-previews', id: 'framecrop-artist-made-up-painter-00' }]);
  const up2 = run(up1.state, key('back'));
  assert.equal(up2.state.screen, 'home');
  assert.deepEqual(up2.effects, [{ type: 'release-artists' }]);
  assert.deepEqual(run(inArtists(0, false), key('back')).effects, [{ type: 'release-artists' }], 'Back works while reading');
  // a status event reaches every screen
  for (const st of [homeReady(), inCollection(3), toConfirm(), inArtists(3)]) {
    assert.equal(run(st, { type: 'status', link: 'down', problem: 'The TV closed the link.' }).state.status.link, 'down');
  }
});

test('reduce never changes the state it is given', () => {
  const s = deepFreeze(toConfirm());
  const before = JSON.stringify(s);
  S.reduce(s, key('enter'));
  S.reduce(s, key('back'));
  S.reduce(s, { type: 'status', link: 'down' });
  assert.equal(JSON.stringify(s), before);
});

// ------------------------------------------------------------------ review fixes

test('Collection: while the Confirm list is being made, keys that are not acted on leave "Getting the list ready…" on screen', () => {
  let s = inCollection(7);
  s = run(s, ...keys('enter', 'down', 'down')).state;
  const r = run(s, key('enter'));
  assert.equal(r.state.collection.preparing, true);
  assert.equal(r.state.collection.notice, S.WORDS.gettingReady);
  for (const k of ['up', 'down', 'left', 'right', 'enter']) {
    const after = run(r.state, key(k));
    assert.deepEqual(after.effects, [], k);
    assert.equal(after.state.collection.preparing, true, k);
    assert.equal(after.state.collection.notice, S.WORDS.gettingReady, 'the notice stays after ' + k);
  }
  // Back still works
  assert.equal(run(r.state, key('back')).state.screen, 'home');
  // while loading too: the notice is not touched
  const loading = run(homeReady(), key('enter')).state;
  assert.equal(run(loading, key('up')).state.collection.notice, null);
  // a key that is acted on still clears the last notice
  const notice = run(inCollection(7, { marks: { 0: 'on-tv' } }), key('enter')).state;
  assert.equal(notice.collection.notice, 'Already on the TV.');
  assert.equal(run(notice, key('right')).state.collection.notice, null);
});

test('Home: connecting slowly sets the Allow hint; it goes when the link works or fails', () => {
  const start = run(S.initial({ settleMs: 0 }), { type: 'start' }).state;
  assert.equal(start.status.slowConnect, false);
  const slow = run(start, { type: 'connect-slow' }).state;
  assert.equal(slow.status.slowConnect, true);
  assert.equal(run(slow, { type: 'status', link: 'ok' }).state.status.slowConnect, false);
  assert.equal(run(slow, { type: 'status', link: 'down', problem: 'The TV did not answer in time.' }).state.status.slowConnect, false);
  assert.equal(run(slow, { type: 'status', record: null }).state.status.slowConnect, true, 'other news keeps it');
  // too late: the link already works
  assert.equal(run(homeReady(), { type: 'connect-slow' }).state.status.slowConnect, false);
  assert.equal(S.WORDS.allowOnTv, 'If the TV asks to allow Frame Art, choose Allow.');
});

// ------------------------------------------------------------------ 1.1.0: short links

test('leaving: a running batch says it stops after this picture, with no effect; elsewhere nothing changes', () => {
  const running = run(toConfirm(), key('enter')).state;
  const r = run(running, { type: 'leaving' });
  assert.equal(r.state.progress.stopping, true);
  assert.equal(r.state.progress.line, 'Stopping after this picture.');
  assert.deepEqual(r.effects, []);
  assert.equal(r.state.screen, 'progress');
  // a second leaving, or Back afterwards, asks nothing more
  assert.deepEqual(run(r.state, { type: 'leaving' }).effects, []);
  assert.deepEqual(run(r.state, key('back')).effects, []);
  // finished Progress, and every other screen: unchanged, no effects
  const finished = run(running, { type: 'batch-done', line: 'x' }).state;
  for (const st of [homeReady(), inCollection(3), toConfirm(), finished, run(homeReady(), key('down'), key('down'), key('enter')).state]) {
    const out = S.reduce(deepFreeze(st), { type: 'leaving' });
    assert.deepEqual(out.state, st);
    assert.deepEqual(out.effects, []);
  }
});

test('status keeps its cause; a working link without a cause clears it; check rows keep their advice', () => {
  let s = run(homeReady(), { type: 'status', link: 'down', cause: 'no-art-service', problem: 'made-up problem' }).state;
  assert.equal(s.status.cause, 'no-art-service');
  assert.equal(S.initial().status.cause, null);
  s = run(s, { type: 'status', freeBytes: 5 }).state;
  assert.equal(s.status.cause, 'no-art-service', 'other news keeps it');
  s = run(s, { type: 'status', link: 'ok' }).state;
  assert.equal(s.status.cause, null);
  assert.equal(s.status.problem, null);
  assert.equal(run(homeReady(), { type: 'status', link: 'down', cause: 5 }).state.status.cause, null, 'only a code');
  const ck = run(homeReady(), key('down'), key('down'), key('enter'),
    { type: 'check-row', id: 'tv-link', label: 'TV link', status: 'fail', detail: 'The art service is not answering.', advice: S.WORDS.noArtService },
    { type: 'check-row', id: 'art-api', label: 'Art service version', status: 'fail', detail: 'Not checked: no TV link.' }).state;
  assert.equal(ck.check.rows[0].advice, S.WORDS.noArtService);
  assert.equal(ck.check.rows[1].advice, null);
  assert.equal(S.WORDS.noArtService, require('../app/js/config.js').TEXTS.noArtService);
  assert.equal(S.WORDS.noArtServiceStatus, 'TV\'s art service: not answering');
});

// ------------------------------------------------------------------ Frame Crop: all artists

test('Home: Enter on Frame Crop: all artists opens the artists screen, reading, and asks main.js for the list', () => {
  const h = homeWithArtists();
  assert.deepEqual(h.home.entries.map((e) => e.kind), ['list', 'framecrop', 'framecrop-artists'], 'the kind is kept');
  assert.equal(S.ARTIST_COLS, 3);
  assert.equal(S.ARTIST_ROWS, 8);
  assert.equal(S.initial().artists, null);
  const r = run(h, key('down'), key('down'), key('enter'));
  assert.equal(r.state.screen, 'artists');
  assert.deepEqual(r.effects, [{ type: 'load-artists', id: 'fc-all' }]);
  assert.deepEqual(r.state.artists, { id: 'fc-all', title: 'Frame Crop: all artists', loading: true, problem: null, note: null, rows: [], focus: 0, memoCol: 0, topRow: 0, area: 'names', letter: null, from: 0 });
  assert.equal(r.state.collection, null);
  // while reading only Back works
  for (const k of ['left', 'right', 'up', 'down', 'enter']) {
    const x = run(r.state, key(k));
    assert.deepEqual(x.effects, [], k);
    assert.equal(x.state.screen, 'artists');
    assert.deepEqual(x.state.artists, r.state.artists);
  }
  // a list for another entry, a second answer, or an answer after leaving is ignored
  assert.equal(run(r.state, { type: 'artists-loaded', id: 'other', rows: artistRows(3) }).state.artists.loading, true);
  const loaded = run(r.state, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(3) }).state;
  assert.equal(loaded.artists.loading, false);
  assert.equal(loaded.artists.rows.length, 3);
  assert.equal(run(loaded, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(9) }).state.artists.rows.length, 3);
  const left = run(r.state, key('back'));
  assert.equal(left.state.artists, null);
  assert.equal(run(left.state, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(3) }).state.artists, null);
  // the other entries still open a collection, with no parent
  const c = run(h, key('enter'));
  assert.equal(c.state.screen, 'collection');
  assert.equal(c.state.collection.parent, null);
});

test('artists-loaded: rows cleaned, problems and notes kept, an empty list says so', () => {
  const start = inArtists(0, false);
  const r = run(start, { type: 'artists-loaded', id: 'fc-all', rows: [
    { id: 'framecrop-artist-example-painter', title: 'Example Painter' },
    { id: 'Bad Id', title: 'x' }, { id: 7, title: 'x' }, null, { id: 'x'.repeat(64), title: 'x' },
    { id: 'framecrop-artist-made-up', title: '' }, { id: 'framecrop-artist-long', title: 'L'.repeat(200) }
  ], note: 'The site map lists more than 500 artists; only the first 500 are shown.' }).state.artists;
  assert.deepEqual(r.rows.map((x) => x.id), ['framecrop-artist-example-painter', 'framecrop-artist-made-up', 'framecrop-artist-long']);
  assert.equal(r.rows[1].title, 'framecrop-artist-made-up', 'no title: the id');
  assert.equal(r.rows[2].title.length, 120);
  assert.equal(r.problem, null);
  assert.equal(r.note, 'The site map lists more than 500 artists; only the first 500 are shown.');
  const empty = run(start, { type: 'artists-loaded', id: 'fc-all', rows: [] }).state.artists;
  assert.equal(empty.problem, 'The Frame Crop site map lists no artist pages.');
  const failed = run(start, { type: 'artists-loaded', id: 'fc-all', rows: [], problem: 'The Frame Crop site map could not be read: made up.' }).state;
  assert.equal(failed.artists.problem, 'The Frame Crop site map could not be read: made up.');
  for (const k of ['left', 'right', 'up', 'down']) {
    assert.deepEqual(run(failed, key(k)).effects, [], 'with no rows only Enter and Back work: ' + k);
  }
  const again = run(failed, key('enter'));
  assert.deepEqual(again.effects, [{ type: 'load-artists', id: 'fc-all' }]);
  assert.equal(again.state.artists.loading, true);
});

test('artists: 55 names in 3 columns, clear edges, 8 rows on screen, scrolled only as needed', () => {
  let s = inArtists(55);
  const at = () => [s.artists.focus, s.artists.topRow];
  assert.deepEqual(at(), [0, 0]);
  s = run(s, key('left'), key('up')).state;
  assert.deepEqual(at(), [0, 0], 'clear edges at the top left');
  assert.equal(s.artists.area, 'letters', '55 names: a fresh Left at the top left enters the letter bar');
  s = run(s, key('down')).state;
  s = run(s, key('up')).state;
  assert.deepEqual(at(), [0, 0]);
  assert.equal(s.artists.area, 'letters', 'and so does a fresh Up on row 0');
  s = run(s, key('down')).state;
  assert.equal(s.artists.area, 'names');
  s = run(s, key('right'), key('right'), key('right')).state;
  assert.deepEqual(at(), [2, 0], 'right stops at the end of the row, never a wrap');
  s = run(s, ...keys('down', 'down', 'down', 'down', 'down', 'down', 'down')).state;
  assert.deepEqual(at(), [23, 0], 'row 8 is the last row on screen');
  s = run(s, key('down')).state;
  assert.deepEqual(at(), [26, 1], 'one row more scrolls by one row');
  s = run(s, key('up')).state;
  assert.deepEqual(at(), [23, 1], 'up within the rows on screen does not scroll');
  for (let i = 0; i < 20; i += 1) { s = run(s, key('down')).state; }
  // 55 names: rows 0 to 18, the last row holds 54 only; down from row 17 col 2 goes to the last name
  assert.equal(s.artists.focus, 54);
  assert.equal(s.artists.topRow, 11, 'the last 8 rows on screen');
  const before = s.artists;
  s = run(s, key('down')).state;
  assert.deepEqual(s.artists, before, 'Down on the last row stays');
  s = run(s, key('up')).state;
  assert.equal(s.artists.focus, 53, 'up goes back to the remembered column');
  for (let i = 0; i < 30; i += 1) { s = run(s, key('up')).state; }
  assert.deepEqual(at(), [2, 0]);
  // every position, every direction: inside the list, never more than one row or column away
  for (let f = 0; f < 55; f += 1) {
    for (const k of ['left', 'right', 'up', 'down']) {
      const st = JSON.parse(JSON.stringify(inArtists(55)));
      st.artists.focus = f;
      st.artists.memoCol = f % 3;
      st.artists.topRow = S.topRowFor(Math.floor(f / 3), 0, 8, 19);
      const n = run(st, key(k)).state.artists;
      assert.ok(n.focus >= 0 && n.focus < 55);
      assert.ok(Math.abs(Math.floor(n.focus / 3) - Math.floor(f / 3)) <= 1);
      const fr = Math.floor(n.focus / 3);
      assert.ok(fr >= n.topRow && fr < n.topRow + 8, 'the focus stays on screen');
    }
  }
});

test('artists: Enter opens that artist as a Frame Crop collection; Back returns to the same name; Back again goes Home', () => {
  let s = run(inArtists(55), ...keys('down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'right')).state;
  assert.deepEqual([s.artists.focus, s.artists.topRow], [25, 1]);
  const open = run(s, key('enter'));
  assert.equal(open.state.screen, 'collection');
  assert.deepEqual(open.effects, [{ type: 'open-collection', id: 'framecrop-artist-made-up-painter-25' }]);
  const c = open.state.collection;
  assert.equal(c.id, 'framecrop-artist-made-up-painter-25');
  assert.equal(c.title, 'Made Up Painter 25');
  assert.equal(c.subtitle, 'Frame Crop, read live');
  assert.equal(c.kind, 'framecrop');
  assert.equal(c.parent, 'artists');
  assert.equal(c.loading, true);
  // the usual collection flow: load, tick, Add asks for Confirm
  const id = c.id;
  const pics = items(4).map((it, i) => Object.assign(it, { id: id + '/' + i }));
  let t = run(open.state, { type: 'collection-loaded', id, items: pics }, key('enter')).state;
  assert.deepEqual(t.collection.ticked, { [id + '/0']: true });
  const back = run(t, key('back'));
  assert.equal(back.state.screen, 'artists');
  assert.deepEqual([back.state.artists.focus, back.state.artists.topRow], [25, 1], 'the same name and scroll');
  assert.deepEqual(back.effects, [{ type: 'release-previews', id }]);
  assert.equal(back.state.artists.rows.length, 55, 'the list is still in memory');
  const home = run(back.state, key('back'));
  assert.equal(home.state.screen, 'home');
  assert.equal(home.state.artists, null, 'the list is dropped');
  assert.deepEqual(home.effects, [{ type: 'release-artists' }]);
  // ticks are kept for the run of the app, as in every other collection
  assert.deepEqual(home.state.ticksByCollection[id], { [id + '/0']: true });
  const again = run(home.state, key('enter'));
  assert.deepEqual(again.effects, [{ type: 'load-artists', id: 'fc-all' }], 'opening it again reads the list again');
  let re = run(again.state, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(55) }).state;
  assert.equal(re.artists.focus, 25, 'the list opens on the name last opened');
  re = run(re, key('enter')).state;
  assert.deepEqual(re.collection.ticked, { [id + '/0']: true });
  // Progress returns to the artist's collection, and its Back then to the list
  t = run(t, key('down'), key('enter')).state;
  assert.equal(t.collection.preparing, true);
  t = run(t, { type: 'confirm-ready', id, rows: [{ itemId: id + '/0', title: 'x' }], approxMB: 5 }).state;
  assert.equal(t.screen, 'confirm');
  t = run(t, key('enter', { at: 999999 })).state;
  t = run(t, { type: 'batch-done', line: 'Finished.' }, key('enter', { at: 9999999 })).state;
  assert.equal(t.screen, 'collection');
  assert.equal(run(t, key('back')).state.screen, 'artists');
});

// ------------------------------------------------------------------ 1.2.0: item details (S1)

test('itemsFrom keeps date, credit, fit, crop and sizes, and cleans them', () => {
  const given = [
    { id: 'c/0', title: 'Made-up picture 0', artist: 'Example Painter', date: 'c. 1868–73', credit: 'Made-up museum', fit: 'crop', crop: { x: 0.5, y: 0.3 },
      fullWidth: 2000, fullHeight: 3000, mark: 'maybe-on-tv' },
    { id: 'c/1', title: 'Made-up picture 1', fit: 'stretch', crop: { x: 1.2, y: 0.5 }, fullWidth: 0, fullHeight: 3000, mark: 'same-work-on-tv' },
    { id: 'c/2', title: 'Made-up picture 2', date: '', credit: 7, fit: 'border', crop: { x: 0.5 }, fullWidth: 3840.5, fullHeight: -2 },
    { id: 'c/3', title: 'Made-up picture 3', date: 'x'.repeat(300), crop: 'centre', fullWidth: '3840', fullHeight: 2160 }
  ];
  const s = run(homeReady(), key('enter'), { type: 'collection-loaded', id: 'c', items: given, problem: null }).state;
  const [a, b, c, d] = s.collection.items;
  assert.deepEqual(a, { id: 'c/0', title: 'Made-up picture 0', artist: 'Example Painter', date: 'c. 1868–73', credit: 'Made-up museum', fit: 'crop', crop: { x: 0.5, y: 0.3 },
    fullWidth: 2000, fullHeight: 3000, expectedWidth: null, mark: 'maybe-on-tv' });
  assert.deepEqual(b, { id: 'c/1', title: 'Made-up picture 1', artist: null, date: null, credit: null, fit: 'auto', crop: null,
    fullWidth: null, fullHeight: 3000, expectedWidth: null, mark: 'tickable' });
  assert.deepEqual([c.date, c.credit, c.fit, c.crop, c.fullWidth, c.fullHeight], [null, null, 'border', null, null, null]);
  assert.equal(d.date.length, 200);
  assert.deepEqual([d.fit, d.crop, d.fullWidth, d.fullHeight], ['auto', null, null, 2160]);
});

test('itemsFrom keeps a whole expectedWidth and drops any other', () => {
  const given = [1280, 0, 1.5, '1280', -2, null, undefined].map((v, i) => ({ id: 'c/' + i, title: 'Made-up picture ' + i, expectedWidth: v }));
  const s = run(homeReady(), key('enter'), { type: 'collection-loaded', id: 'c', items: given, problem: null }).state;
  assert.deepEqual(s.collection.items.map((it) => it.expectedWidth), [1280, null, null, null, null, null, null]);
});

// ------------------------------------------------------------------ 1.2.0: one set of rules for a tick (S3a)

test('tickItem: maybe-on-tv is ticked with its words; on-tv and the 20 limit as before; untick', () => {
  let s = inCollection(25, { marks: { 1: 'on-tv', 2: 'maybe-on-tv' } });
  s = run(s, key('enter')).state;
  assert.deepEqual([s.collection.ticked, s.collection.notice], [{ 'c/0': true }, null]);
  s = run(s, key('right'), key('enter')).state;
  assert.deepEqual([s.collection.ticked, s.collection.notice], [{ 'c/0': true }, 'Already on the TV.']);
  s = run(s, key('right'), key('enter')).state;
  assert.deepEqual([s.collection.ticked, s.collection.notice], [{ 'c/0': true, 'c/2': true }, 'This one may already be on the TV.']);
  s = run(s, key('enter')).state;
  assert.deepEqual([s.collection.ticked, s.collection.notice], [{ 'c/0': true }, null], 'untick, no notice');
  // the 20 limit: the 21st is refused with the words, and nothing is ticked
  const ticked = {};
  for (let i = 3; i < 23; i += 1) { ticked['c/' + i] = true; }
  const full = Object.assign({}, s, { collection: Object.assign({}, s.collection, { ticked, focus: { area: 'grid', index: 23, memoCol: 5 } }) });
  const r = run(full, key('enter')).state;
  assert.equal(r.collection.notice, 'At most 20 pictures in one go.');
  assert.equal(Object.keys(r.collection.ticked).length, 20);
  assert.ok(!r.collection.ticked['c/23']);
  assert.equal(S.MAX_BATCH, 20);
  // the problem of the load gives way at the first key that is acted on
  const p = run(homeReady(), key('enter'), { type: 'collection-loaded', id: 'c', items: items(3), problem: 'Made-up problem.' }).state;
  assert.equal(p.collection.problemSeen, false);
  assert.equal(run(p, key('left')).state.collection.problemSeen, true);
});

// ------------------------------------------------------------------ 1.2.0: the strip above the grid (S3b)

const onStrip = (s) => (s.collection.focus.area === 'strip' ? s.collection.focus.button : null);
const held = (k) => key(k, { repeat: true });
const at = (s, index) => {
  const c = Object.assign({}, s.collection, { focus: { area: 'grid', index, memoCol: index % COLS }, topRow: S.topRowFor(Math.floor(index / COLS), 0, S.ROWS_ON_SCREEN, Math.ceil(s.collection.items.length / COLS)) });
  return Object.assign({}, s, { collection: c });
};
// The focus on the strip's Look button, entered from picture index (Enter then opens the look).
const lookFrom = (s, index) => {
  const b = at(s, index);
  return Object.assign({}, b, { collection: Object.assign({}, b.collection, { focus: { area: 'strip', button: 'look', from: index, memoCol: index % COLS } }) });
};

test('the strip: Left from column 0 of any row, Up from row 0 only, Down from the last row; Down returns to the same picture', () => {
  const s = inCollection(40);
  let r = run(at(s, 18), key('left')).state;
  assert.equal(onStrip(r), 'add');
  assert.equal(r.collection.focus.from, 18);
  assert.equal(focusOf(run(r, key('down')).state), 18, 'Down returns to the picture it came from');
  r = run(at(s, 13), key('up')).state;
  assert.equal(focusOf(r), 7, 'Up from row 2 moves up, it never enters the strip');
  r = run(r, key('up')).state;
  assert.equal(focusOf(r), 1);
  r = run(r, key('up')).state;
  assert.equal(onStrip(r), 'add', 'Up from row 0 enters the strip');
  assert.equal(r.collection.focus.from, 1);
  r = run(r, key('down')).state;
  assert.equal(r.collection.focus.area, 'grid');
  assert.equal(focusOf(r), 1);
  // Left on any other column moves left; Down from the last row reaches the strip too
  assert.equal(focusOf(run(at(s, 20), key('left')).state), 19);
  r = run(at(s, 38), key('down')).state;
  assert.equal(onStrip(r), 'add');
  assert.equal(focusOf(run(r, key('down')).state), 38);
  // with one picture: Up and Down both reach the strip
  for (const k of ['up', 'down', 'left']) {
    assert.equal(onStrip(run(inCollection(1), key(k)).state), 'add', k);
  }
  assert.deepEqual(S.stripButtons(s.collection), ['add', 'look', 'top', 'end']);
});

test('Up still scrolls one row at a time after scrolling down', () => {
  let s = inCollection(40);
  for (let i = 0; i < 6; i += 1) { s = run(s, key('down')).state; }
  assert.equal(Math.floor(focusOf(s) / COLS), 6);
  assert.equal(s.collection.topRow, 4);
  const rows = [];
  for (let i = 0; i < 3; i += 1) {
    s = run(s, key('up')).state;
    assert.equal(s.collection.focus.area, 'grid');
    rows.push(Math.floor(focusOf(s) / COLS));
  }
  assert.deepEqual(rows, [5, 4, 3]);
  assert.equal(s.collection.topRow, 3);
  for (let i = 0; i < 3; i += 1) {
    s = run(s, key('up')).state;
    assert.equal(s.collection.focus.area, 'grid', 'never the strip before row 0');
  }
  assert.equal(focusOf(s), 0);
  assert.equal(s.collection.topRow, 0);
  assert.equal(onStrip(run(s, key('up')).state), 'add');
});

test('held arrows stop at the edges', () => {
  let s = inCollection(40);
  for (let i = 0; i < 20; i += 1) {
    s = run(s, held('down')).state;
    assert.equal(s.collection.focus.area, 'grid', 'a held Down never enters the strip');
  }
  assert.equal(focusOf(s), 36, 'it runs to the last row and stops');
  s = run(s, key('down')).state;
  assert.equal(onStrip(s), 'add', 'one fresh Down reaches Add');
  const before = s.collection.focus;
  s = run(s, held('down')).state;
  assert.deepEqual(s.collection.focus, before, 'a held Down on the strip does nothing');
  const top = inCollection(40);
  for (const k of ['left', 'up']) {
    const r = run(top, held(k));
    assert.deepEqual(r.state.collection.focus, top.collection.focus, 'a held ' + k + ' at the edge does nothing');
    assert.deepEqual(r.effects, []);
  }
  // inside the strip a held Left or Right moves along the buttons and stops at the ends
  let b = run(top, key('up')).state;
  for (let i = 0; i < 6; i += 1) { b = run(b, held('right')).state; }
  assert.equal(onStrip(b), 'end');
  for (let i = 0; i < 6; i += 1) { b = run(b, held('left')).state; }
  assert.equal(onStrip(b), 'add');
});

test('strip buttons: Left and Right stop at the ends; Top and End move and ask for previews only when the view scrolls', () => {
  let s = run(at(inCollection(40), 12), key('left')).state;
  assert.equal(onStrip(s), 'add');
  assert.equal(onStrip(run(s, key('left')).state), 'add', 'no wrap at the start');
  const seen = [];
  for (let i = 0; i < 5; i += 1) {
    s = run(s, key('right')).state;
    seen.push(onStrip(s));
  }
  assert.deepEqual(seen, ['look', 'top', 'end', 'end', 'end'], 'no wrap at the end');
  assert.equal(run(s, key('up')).state.collection.focus.button, 'end', 'Up does nothing');
  // End: the last picture, the view scrolled to it, its rows asked for
  let r = run(s, key('enter'));
  assert.deepEqual(r.state.collection.focus, { area: 'grid', index: 39, memoCol: 3 });
  assert.equal(r.state.collection.topRow, 4);
  assert.deepEqual(r.effects, [{ type: 'load-previews', id: 'c', itemIds: items(40).slice(24).map((i) => i.id) }]);
  // Top from there (Down from the last row reaches the strip): the first picture, rows 0 to 2 asked for
  r = run(r.state, key('down'));
  assert.equal(onStrip(r.state), 'add');
  assert.deepEqual(r.effects, []);
  r = run(r.state, key('right'), key('right'));
  assert.equal(onStrip(r.state), 'top');
  r = run(r.state, key('enter'));
  assert.deepEqual(r.state.collection.focus, { area: 'grid', index: 0, memoCol: 0 });
  assert.equal(r.state.collection.topRow, 0);
  assert.deepEqual(r.effects, [{ type: 'load-previews', id: 'c', itemIds: items(18).map((i) => i.id) }]);
  // with no scroll, no previews are asked
  let few = run(inCollection(7), key('up'), key('right'), key('right'));
  assert.equal(onStrip(few.state), 'top');
  few = run(few.state, key('enter'));
  assert.deepEqual(few.effects, []);
  assert.equal(focusOf(few.state), 0);
  few = run(few.state, key('up'), key('right'), key('right'), key('right'), key('enter'));
  assert.deepEqual(few.effects, []);
  assert.equal(focusOf(few.state), 6);
  // Look takes the focus; pressing it opens the look on the picture the strip was entered from
  const look = run(inCollection(7), key('up'), key('right')).state;
  assert.equal(onStrip(look), 'look');
  const pressed = run(look, key('enter'));
  assert.deepEqual(pressed.effects, [{ type: 'look-at', id: 'c', itemId: 'c/0', retry: true }]);
  assert.equal(pressed.state.screen, 'look');
  assert.deepEqual(pressed.state.collection.focus, look.collection.focus);
});

test('Add on the strip makes exactly the same prepare-confirm as before', () => {
  // tick 5 then 2 (out of order), then reach Add each of the three ways
  const ticked = run(inCollection(7), ...keys('right', 'right', 'right', 'right', 'right', 'enter', 'left', 'left', 'left', 'enter')).state;
  const ways = [keys('down', 'down'), keys('left', 'left', 'left'), keys('up')];
  for (const way of ways) {
    const s = run(ticked, ...way).state;
    assert.equal(focusOf(s), 'add');
    const r = run(s, key('enter'));
    assert.deepEqual(r.effects, [{ type: 'prepare-confirm', id: 'c', itemIds: ['c/2', 'c/5'] }]);
    assert.equal(r.state.collection.preparing, true);
    assert.equal(r.state.collection.notice, 'Getting the list ready…');
    assert.equal(onStrip(r.state), 'add', 'the focus stays on Add');
  }
  // nothing ticked: the same words as before
  const none = run(inCollection(7), key('up'), key('enter'));
  assert.equal(none.state.collection.notice, 'Tick some pictures first.');
  assert.deepEqual(none.effects, []);
});

// ------------------------------------------------------------------ 1.2.0: coming back (S4)

const loadC = (n, extra) => Object.assign({ type: 'collection-loaded', id: 'c', items: items(n), problem: null }, extra || {});

test('coming back: the same picture and scroll after Back and Enter; clamped when the list is shorter; a Back while loading, or after a failed load, keeps the place saved before', () => {
  let s = inCollection(40);
  for (let i = 0; i < 5; i += 1) { s = run(s, key('down')).state; }
  s = run(s, key('right'), key('right')).state;
  assert.deepEqual([focusOf(s), s.collection.topRow], [32, 3]);
  let r = run(s, key('back'));
  assert.deepEqual(r.state.placeByCollection.c, { index: 32, topRow: 3 });
  r = run(r.state, key('enter'), loadC(40));
  assert.deepEqual(r.state.collection.focus, { area: 'grid', index: 32, memoCol: 2 });
  assert.equal(r.state.collection.topRow, 3);
  assert.deepEqual(r.effects.filter((e) => e.type === 'load-previews'), [{ type: 'load-previews', id: 'c', itemIds: items(36).slice(18).map((i) => i.id) }], 'the rows on screen are asked for');
  // left from the strip: the picture it was entered from
  const fromStrip = run(r.state, key('down'), key('down'), key('down'), key('back')).state;
  assert.deepEqual(fromStrip.placeByCollection.c, { index: 38, topRow: 4 });
  // a shorter list: clamped to the last picture
  r = run(fromStrip, key('enter'), loadC(10)).state;
  assert.deepEqual(r.collection.focus, { area: 'grid', index: 9, memoCol: 3 });
  assert.equal(r.collection.topRow, 0);
  // Back while loading keeps the saved place
  let w = run(fromStrip, key('enter'), key('back')).state;
  assert.deepEqual(w.placeByCollection.c, { index: 38, topRow: 4 });
  // Back after a failed load too
  w = run(fromStrip, key('enter'), loadC(0, { problem: 'Made-up problem.' }), key('back')).state;
  assert.deepEqual(w.placeByCollection.c, { index: 38, topRow: 4 });
  w = run(w, key('enter'), loadC(40)).state;
  assert.equal(focusOf(w), 38);
  // another collection has its own place (none yet: the first picture)
  const other = run(fromStrip, key('down'), key('enter'), { type: 'collection-loaded', id: 'fc', items: items(40) }).state;
  assert.deepEqual([focusOf(other), other.collection.topRow], [0, 0]);
  assert.deepEqual(S.initial().placeByCollection, {});
});

test('coming back to a name: the artists list opens on the last opened name after it is read again; a Back while reading or after a failed read keeps the saved name', () => {
  let s = run(inArtists(55), ...keys('down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'right')).state;
  assert.equal(s.artists.focus, 25);
  s = run(s, key('enter')).state;
  assert.equal(s.placeByNames['fc-all'], 'framecrop-artist-made-up-painter-25');
  s = run(s, key('back'), key('back')).state;
  assert.equal(s.screen, 'home');
  const reread = (st, rows) => run(st, key('enter'), { type: 'artists-loaded', id: 'fc-all', rows }).state;
  let a = reread(s, artistRows(55));
  assert.deepEqual([a.artists.focus, a.artists.memoCol, a.artists.topRow], [25, 1, 5], 'its row 8 three rows from the top');
  // near the end the scroll stops at the last screen
  const end = run(a, ...Array(10).fill(key('down')), key('back')).state;
  assert.equal(end.placeByNames['fc-all'], 'framecrop-artist-made-up-painter-54');
  a = reread(end, artistRows(55));
  assert.deepEqual([a.artists.focus, a.artists.topRow], [54, 11]);
  // a Back while reading keeps the saved name
  let w = run(end, key('enter'), key('back')).state;
  assert.equal(w.placeByNames['fc-all'], 'framecrop-artist-made-up-painter-54');
  // a failed read too
  w = run(end, key('enter'), { type: 'artists-loaded', id: 'fc-all', rows: [], problem: 'Made-up problem.' }, key('back')).state;
  assert.equal(w.placeByNames['fc-all'], 'framecrop-artist-made-up-painter-54');
  // a saved name that is no longer on the list: the first name
  a = reread(w, artistRows(20));
  assert.deepEqual([a.artists.focus, a.artists.memoCol, a.artists.topRow], [0, 0, 0]);
  assert.deepEqual(S.initial().placeByNames, {});
});

test('Home: loadedCounts replace the index count once loaded', () => {
  const h = homeReady();
  assert.deepEqual(h.home.loadedCounts, {});
  let s = run(h, key('enter'), loadC(37)).state;
  assert.deepEqual(s.home.loadedCounts, { c: 37 });
  // a failed load leaves the count as it was
  s = run(s, key('back'), key('down'), key('enter'), { type: 'collection-loaded', id: 'fc', items: [], problem: 'Made-up problem.' }).state;
  assert.deepEqual(s.home.loadedCounts, { c: 37 });
  // the index read again keeps them, by id
  s = run(s, key('back'), { type: 'index-loaded', entries: ENTRIES, from: 'github', problem: null }).state;
  assert.deepEqual(s.home.loadedCounts, { c: 37 });
  // but not when the lists now come from another place, or the index gives another count: then
  // Home shows the new index's count until the collection is opened again
  const counted = s;
  const recount = (from, count) => ({ type: 'index-loaded', entries: [Object.assign({}, ENTRIES[0], { count }), ENTRIES[1]], from, problem: from === 'bundled' ? 'x' : null });
  s = run(counted, recount('bundled', 40)).state;
  assert.deepEqual(s.home.loadedCounts, {}, 'another place');
  s = run(counted, recount('github', 42)).state;
  assert.deepEqual(s.home.loadedCounts, {}, 'another count');
  assert.equal(s.home.entries[0].count, 42);
  // the copy in the app, opened with 30, then GitHub says 42
  let b = run(S.initial({ settleMs: 0 }), { type: 'start' }, recount('bundled', 30), key('enter'), loadC(30)).state;
  assert.deepEqual(b.home.loadedCounts, { c: 30 });
  b = run(b, key('back')).state;
  assert.deepEqual(run(b, recount('bundled', 30)).state.home.loadedCounts, { c: 30 }, 'the same place and count keep it');
  b = run(b, recount('github', 42)).state;
  assert.equal(b.home.loadedCounts.c, undefined);
});

// ------------------------------------------------------------------ 1.2.0: try again, failed previews (S5)

test('the retry button appears only when a failed preview is on screen; Enter asks for exactly those and clears them; the focus moves to End when it goes; preview-ok clears one; opening the look on a failed picture, and a fresh Left or Right onto one, clear it (a repeated one does not)', () => {
  let s = inCollection(40);
  const failed = (id, itemId) => ({ type: 'preview-failed', id, itemId });
  // a failure for another collection, or a picture it does not have, is dropped
  assert.deepEqual(run(s, failed('fc', 'c/3'), failed('c', 'c/99')).state.collection.failed, {});
  s = run(s, failed('c', 'c/3'), failed('c', 'c/7'), failed('c', 'c/30')).state;
  assert.deepEqual(s.collection.failed, { 'c/3': true, 'c/7': true, 'c/30': true });
  assert.deepEqual(S.stripButtons(s.collection), ['add', 'look', 'top', 'end', 'retry']);
  // only those on screen count: scrolled away from 3 and 7, with 30 not yet on screen
  const away = run(at(s, 39), key('up')).state;
  assert.equal(away.collection.topRow, 4);
  assert.deepEqual(S.stripButtons(away.collection), ['add', 'look', 'top', 'end', 'retry'], 'row 5 holds picture 30');
  const farAway = Object.assign({}, s, { collection: Object.assign({}, s.collection, { failed: { 'c/3': true } }) });
  assert.deepEqual(S.stripButtons(run(at(farAway, 39), key('up')).state.collection), ['add', 'look', 'top', 'end']);
  // preview-ok clears one; one for another collection is dropped
  let ok = run(s, { type: 'preview-ok', id: 'c', itemId: 'c/7' }, { type: 'preview-ok', id: 'fc', itemId: 'c/3' }).state;
  assert.deepEqual(ok.collection.failed, { 'c/3': true, 'c/30': true });
  // the strip: Right to the end reaches Previews again; Enter asks for exactly the failed ones on screen
  let r = run(s, key('up'), key('right'), key('right'), key('right'), key('right'));
  assert.equal(onStrip(r.state), 'retry');
  assert.deepEqual(r.effects, []);
  r = run(r.state, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'retry-previews', id: 'c', itemIds: ['c/3', 'c/7'], visible: items(18).map((i) => i.id) }]);
  assert.deepEqual(r.state.collection.failed, { 'c/30': true }, 'the ones asked for are no longer failed; 30 is not on screen');
  assert.equal(onStrip(r.state), 'end', 'the button went, the focus is on End');
  // a press is needed for every ask: nothing else makes retry-previews
  assert.deepEqual(run(s, key('enter'), key('right'), key('down'), key('left'), failed('c', 'c/4')).effects.filter((e) => e.type === 'retry-previews'), []);
  // a failure again while still on the button keeps the focus on it
  let again = run(s, failed('c', 'c/4'), key('up'), key('right'), key('right'), key('right'), key('right')).state;
  assert.equal(onStrip(again), 'retry');
  again = run(again, key('enter'), failed('c', 'c/3')).state;
  assert.deepEqual(S.stripButtons(again.collection), ['add', 'look', 'top', 'end', 'retry']);
  // the look: opening it on a failed picture clears it (main.js asks once more); a held Right onto
  // a failed one leaves it, a fresh one clears it
  let lk = run(s, failed('c', 'c/4'), failed('c', 'c/5')).state;
  lk = run(lookFrom(lk, 3), key('enter'));
  assert.deepEqual(lk.effects, [{ type: 'look-at', id: 'c', itemId: 'c/3', retry: true }]);
  assert.deepEqual(lk.state.collection.failed, { 'c/4': true, 'c/5': true, 'c/7': true, 'c/30': true });
  lk = run(lk.state, held('right'));
  assert.deepEqual(lk.effects, [{ type: 'look-at', id: 'c', itemId: 'c/4', retry: false }]);
  assert.equal(lk.state.collection.failed['c/4'], true, 'a held Right asks nothing more');
  lk = run(lk.state, key('right'));
  assert.deepEqual(lk.effects, [{ type: 'look-at', id: 'c', itemId: 'c/5', retry: true }]);
  assert.deepEqual(lk.state.collection.failed, { 'c/4': true, 'c/7': true, 'c/30': true });
});

test('try again: an empty collection with a problem, the artists list with a problem, and Home\'s Read the lists again (not while loading)', () => {
  // an empty collection: only Enter and Back; Enter asks once more
  const empty = run(homeReady(), key('enter'), { type: 'collection-loaded', id: 'c', items: [], problem: 'Made-up problem.' }).state;
  for (const k of ['left', 'right', 'up', 'down']) {
    assert.deepEqual(run(empty, key(k)).effects, [], k);
  }
  let r = run(empty, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'open-collection', id: 'c' }]);
  assert.deepEqual([r.state.collection.loading, r.state.collection.problem, r.state.collection.notice], [true, null, null]);
  assert.deepEqual(run(r.state, key('enter')).effects, [], 'not again while it loads');
  r = run(r.state, { type: 'collection-loaded', id: 'c', items: items(4), problem: null });
  assert.equal(r.state.collection.items.length, 4);
  assert.deepEqual(r.effects, [{ type: 'load-previews', id: 'c', itemIds: items(4).map((i) => i.id) }]);
  assert.deepEqual(run(empty, key('enter', { repeat: true })).effects, [], 'a held Enter does not ask again');
  // the artists list
  const failed = run(inArtists(0, false), { type: 'artists-loaded', id: 'fc-all', rows: [], problem: 'Made-up problem.' }).state;
  r = run(failed, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'load-artists', id: 'fc-all' }]);
  assert.deepEqual([r.state.artists.loading, r.state.artists.problem, r.state.artists.note], [true, null, null]);
  assert.deepEqual(run(r.state, key('enter')).effects, [], 'not again while it reads');
  assert.equal(run(r.state, { type: 'artists-loaded', id: 'fc-all', rows: artistRows(3) }).state.artists.rows.length, 3);
  // Home: the row only when the lists came from the copy in the app, before Check connection
  const gh = homeReady();
  assert.deepEqual(run(gh, key('down'), key('down'), key('down'), key('enter')).effects, [{ type: 'run-checks' }], 'from GitHub: no such row');
  const bundled = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: ENTRIES, from: 'bundled', problem: 'GitHub could not be read.' }).state;
  let h = run(bundled, key('down'), key('down'));
  assert.equal(h.state.home.focus, 2);
  r = run(h.state, key('enter'));
  assert.deepEqual(r.effects, [{ type: 'load-index' }]);
  assert.equal(r.state.home.loading, true);
  assert.equal(r.state.screen, 'home');
  assert.deepEqual(run(r.state, key('enter')).effects, [], 'ignored while a read runs');
  assert.deepEqual(run(h.state, key('down'), key('enter')).effects, [{ type: 'run-checks' }], 'Check connection is the row after it');
  // the read answers from GitHub: the row goes, the focus is clamped
  const done = run(r.state, { type: 'index-loaded', entries: ENTRIES, from: 'github', problem: null }).state;
  assert.equal(done.home.focus, 2);
  assert.deepEqual(run(done, key('enter')).effects, [{ type: 'run-checks' }]);
  // nothing loaded at all: the row and Check connection
  const none = run(S.initial({ settleMs: 0 }), { type: 'start' }, { type: 'index-loaded', entries: [], from: 'bundled', problem: 'x' }).state;
  assert.deepEqual(run(none, key('enter')).effects, [{ type: 'load-index' }]);
  assert.deepEqual(run(none, key('down'), key('enter')).effects, [{ type: 'run-checks' }]);
});

// ------------------------------------------------------------------ 1.2.0: the names screen, the letter bar (S6)

// 72 made-up names in letter order: # 0-1, A 2-11, B 12-19, D 20-31, M 32-68, Z 69-71.
function letteredRows() {
  const groups = [['1 Made Up', 2], ['Able Made Up', 10], ['Brook Made Up', 8], ['Dale Made Up', 12], ['Moss Made Up', 37], ['Zed Made Up', 3]];
  const out = [];
  for (const [word, n] of groups) {
    for (let i = 0; i < n; i += 1) { out.push({ id: 'framecrop-artist-made-up-' + out.length, title: word + ' ' + i }); }
  }
  return out;
}

function inLettered(focus) {
  const s = JSON.parse(JSON.stringify(run(inArtists(0, false), { type: 'artists-loaded', id: 'fc-all', rows: letteredRows(), problem: null, note: null }).state));
  s.artists.focus = focus;
  s.artists.memoCol = focus % 3;
  s.artists.topRow = S.topRowFor(Math.floor(focus / 3), 0, 8, 24);
  return s;
}

test('letters: shown only for more than 24 names in letter order (by letterKey); Left at column 0 and Up at row 0 enter it on the letter of the name, fresh only; empty letters are skipped; Enter jumps (focus on the first name, its row at the top, clamped at the end); Down returns without jumping', () => {
  const loaded = inLettered(0);
  assert.equal(loaded.artists.rows.length, 72);
  assert.equal(loaded.artists.rows[2].letterKey, 'Able Made Up 0', 'the letter comes from the title');
  assert.deepEqual([loaded.artists.area, loaded.artists.letter, loaded.artists.from], ['names', null, 0]);
  const t = S.letterTable(loaded.artists.rows);
  assert.equal(t.shown, true);
  assert.deepEqual(t.first, { '#': 0, A: 2, B: 12, D: 20, M: 32, Z: 69 });
  assert.equal(t.count.M, 37);
  assert.deepEqual(S.LETTERS.join(''), '#ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  // no bar: 24 names (one screen), or names not in letter order; Left and Up at the edges do nothing
  const onePage = run(inArtists(0, false), { type: 'artists-loaded', id: 'fc-all', rows: letteredRows().slice(0, 24) }).state;
  assert.equal(S.letterTable(onePage.artists.rows).shown, false);
  for (const k of ['left', 'up']) {
    const x = run(onePage, key(k));
    assert.deepEqual(x.state.artists, onePage.artists, '24 names: ' + k);
    assert.deepEqual(x.effects, []);
  }
  const mixed = letteredRows().reverse();
  const unordered = run(inArtists(0, false), { type: 'artists-loaded', id: 'fc-all', rows: mixed }).state;
  assert.equal(S.letterTable(unordered.artists.rows).shown, false);
  assert.deepEqual(run(unordered, key('left')).state.artists, unordered.artists, 'not in letter order: no bar');
  // in: a fresh Left at column 0 of any row, a fresh Up on row 0, on the letter of the name
  let s = run(loaded, key('left')).state;
  assert.deepEqual([s.artists.area, s.artists.letter, s.artists.from, s.artists.focus], ['letters', '#', 0, 0]);
  s = run(inLettered(1), key('up')).state;
  assert.deepEqual([s.artists.area, s.artists.letter, s.artists.from], ['letters', '#', 1]);
  assert.equal(run(inLettered(4), key('up')).state.artists.area, 'names', 'Up from row 1 moves up');
  assert.equal(run(inLettered(4), key('up')).state.artists.focus, 1);
  assert.equal(run(inLettered(31), key('left')).state.artists.focus, 30, 'Left from column 1 moves left');
  const fromD = inLettered(30);
  const held = run(fromD, key('left', { repeat: true }));
  assert.deepEqual(held.state.artists, fromD.artists, 'a held Left stops at column 0');
  assert.deepEqual(run(inLettered(1), key('up', { repeat: true })).state.artists, inLettered(1).artists, 'a held Up stops at row 0');
  s = run(fromD, key('left')).state;
  assert.deepEqual([s.artists.area, s.artists.letter, s.artists.from, s.artists.focus, s.artists.topRow], ['letters', 'D', 30, 30, 3]);
  // Left and Right skip the letters with no names and stop at the ends; held is fine
  const lettersAfter = (st, ...ks) => ks.map((k) => { st = run(st, key(k, { repeat: true })).state; return st.artists.letter; });
  assert.deepEqual(lettersAfter(s, 'right', 'right', 'right'), ['M', 'Z', 'Z']);
  assert.deepEqual(lettersAfter(s, 'left', 'left', 'left', 'left'), ['B', 'A', '#', '#']);
  // Up does nothing; a held Down does nothing; a fresh Down goes back without jumping
  assert.deepEqual(run(s, key('up')).state.artists, s.artists);
  assert.deepEqual(run(s, key('down', { repeat: true })).state.artists, s.artists);
  const toM = run(s, key('right')).state;
  let back = run(toM, key('down')).state.artists;
  assert.deepEqual([back.area, back.letter, back.focus, back.topRow], ['names', null, 30, 3]);
  // Enter jumps: the first name with that letter, its row at the top
  let j = run(toM, key('enter'));
  assert.deepEqual(j.effects, []);
  assert.equal(j.state.screen, 'artists');
  assert.deepEqual([j.state.artists.area, j.state.artists.focus, j.state.artists.memoCol, j.state.artists.topRow], ['names', 32, 2, 10]);
  // clamped at the end: Z's row is 23, the last 8 rows start at 16
  j = run(toM, key('right'), key('enter'));
  assert.deepEqual([j.state.artists.focus, j.state.artists.memoCol, j.state.artists.topRow], [69, 0, 16]);
  // and from there the names move as before
  assert.equal(run(j.state, key('right')).state.artists.focus, 70);
  // the names and their order are never changed
  assert.deepEqual(j.state.artists.rows, loaded.artists.rows);
  // Back from the bar goes Home and keeps the name it came from
  const home = run(s, key('back'));
  assert.equal(home.state.screen, 'home');
  assert.deepEqual(home.effects, [{ type: 'release-artists' }]);
  assert.equal(home.state.placeByNames['fc-all'], 'framecrop-artist-made-up-30');
  // Enter on a name after a jump opens that name
  const open = run(j.state, key('enter'));
  assert.deepEqual(open.effects, [{ type: 'open-collection', id: 'framecrop-artist-made-up-69' }]);
});

test('letterOf folds: \'Cézanne\' -> \'C\', \'Édouard\' -> \'E\', \'1880 Group\' -> \'#\', \'\' -> \'#\'', () => {
  assert.equal(S.letterOf('Cézanne'), 'C');
  assert.equal(S.letterOf('Édouard'), 'E');
  assert.equal(S.letterOf('1880 Group'), '#');
  assert.equal(S.letterOf(''), '#');
  assert.equal(S.letterOf('made up'), 'M');
  assert.equal(S.letterOf(null), '#');
  assert.equal(S.letterOf('-made-up'), '#');
});

// ------------------------------------------------------------------ 1.2.0: the look (S7a)

test('the look: Left and Right stop at the ends and send look-at (retry only when fresh); Up and Down show and hide the lines; Enter ticks under the grid\'s rules and is ignored for the first second; Back returns to the grid on that picture with the view scrolled to it and asks for the rows\' previews', () => {
  const s = inCollection(40, { marks: { 14: 'on-tv', 15: 'maybe-on-tv' } });
  // Look on the strip opens the look on the picture the strip was entered from
  let r = run(lookFrom(s, 13), key('enter'));
  assert.equal(r.state.screen, 'look');
  assert.deepEqual(r.state.look, { index: 13, stripHidden: false, notice: null });
  assert.deepEqual(r.effects, [{ type: 'look-at', id: 'c', itemId: 'c/13', retry: true }]);
  assert.equal(r.state.collection.id, 'c', 'the collection stays open underneath');
  assert.equal(S.initial().look, null);
  const inLook = r.state;
  // Left and Right: the previous and next picture; a held one does not ask again for a failed one
  r = run(inLook, key('left'));
  assert.equal(r.state.look.index, 12);
  assert.deepEqual(r.effects, [{ type: 'look-at', id: 'c', itemId: 'c/12', retry: true }]);
  r = run(r.state, held('left'));
  assert.equal(r.state.look.index, 11);
  assert.deepEqual(r.effects, [{ type: 'look-at', id: 'c', itemId: 'c/11', retry: false }]);
  r = run(inLook, key('right'), held('right'));
  assert.equal(r.state.look.index, 15);
  // they stop at the ends, with no effect
  const first = run(lookFrom(s, 0), key('enter')).state;
  r = run(first, key('left'), held('left'));
  assert.equal(r.state.look.index, 0);
  assert.deepEqual(r.effects, []);
  const last = run(lookFrom(s, 39), key('enter')).state;
  r = run(last, key('right'));
  assert.equal(r.state.look.index, 39);
  assert.deepEqual(r.effects, []);
  // one picture: Left and Right stop at once
  const single = run(inCollection(1), key('up'), key('right'), key('enter')).state;
  assert.equal(single.screen, 'look');
  assert.deepEqual(run(single, key('left'), key('right')).effects, []);
  // Down hides the lines, Up shows them again; neither asks for anything
  r = run(inLook, key('down'));
  assert.equal(r.state.look.stripHidden, true);
  assert.deepEqual(r.effects, []);
  r = run(r.state, key('up'));
  assert.equal(r.state.look.stripHidden, false);
  assert.deepEqual(r.effects, []);
  // Enter ticks and unticks, under the grid's rules
  r = run(inLook, key('enter'));
  assert.equal(r.state.collection.ticked['c/13'], true);
  assert.equal(r.state.look.notice, null);
  assert.deepEqual(r.effects, []);
  r = run(r.state, key('enter'));
  assert.equal(r.state.collection.ticked['c/13'], undefined);
  // a picture on the TV: the notice, nothing ticked, the lines shown again
  r = run(inLook, key('right'), key('down'), key('enter'));
  assert.equal(r.state.look.notice, 'Already on the TV.');
  assert.equal(r.state.look.stripHidden, false);
  assert.deepEqual(r.state.collection.ticked, {});
  assert.equal(r.state.collection.notice, null, 'the notice is the look\'s, not the grid\'s');
  // the notice goes with the next move
  assert.equal(run(r.state, key('right')).state.look.notice, null);
  // a picture that may be on the TV: ticked, with its words
  r = run(inLook, key('right'), key('right'), key('enter'));
  assert.equal(r.state.collection.ticked['c/15'], true);
  assert.equal(r.state.look.notice, 'This one may already be on the TV.');
  // the 20 limit
  const ticked = {};
  for (let i = 20; i < 40; i += 1) { ticked['c/' + i] = true; }
  const full = Object.assign({}, inLook, { collection: Object.assign({}, inLook.collection, { ticked }) });
  r = run(full, key('enter'));
  assert.equal(r.state.look.notice, 'At most 20 pictures in one go.');
  assert.equal(r.state.collection.ticked['c/13'], undefined);
  // the same rules as Enter on the grid
  const grid = run(at(s, 14), key('enter')).state;
  assert.equal(grid.collection.notice, 'Already on the TV.');
  // a repeated Enter is never acted on
  r = run(inLook, key('enter', { repeat: true }));
  assert.deepEqual(r.state.collection.ticked, {});
  assert.deepEqual(r.effects, []);
  // Enter waits the Confirm settle after the look opens; arrows do not
  const timed = run(lookFrom(s, 13), key('enter', { at: 50000 })).state;
  assert.equal(timed.screen, 'look');
  assert.equal(timed.screenSince, 50000);
  assert.deepEqual(run(timed, key('enter', { at: 50500 })).state.collection.ticked, {}, 'ignored half a second after the look opened');
  assert.equal(run(timed, key('right', { at: 50500 })).state.look.index, 14);
  assert.equal(run(timed, key('enter', { at: 51000 })).state.collection.ticked['c/13'], true, 'a press after a second ticks');
  // Back: the grid on the picture shown, the view scrolled to it, its rows asked for again
  r = run(inLook, ...Array(17).fill(key('right')), key('enter'), key('back'));
  assert.equal(r.state.screen, 'collection');
  assert.equal(r.state.look, null);
  assert.deepEqual(r.state.collection.focus, { area: 'grid', index: 30, memoCol: 0 });
  assert.equal(r.state.collection.topRow, 3);
  assert.deepEqual(r.effects.slice(-2), [{ type: 'release-look' }, { type: 'load-previews', id: 'c', itemIds: items(36).slice(18).map((i) => i.id) }]);
  assert.equal(r.state.collection.ticked['c/30'], true, 'a tick made in the look is kept');
  // Back without moving: the same picture, no scroll needed
  r = run(inLook, key('back'));
  assert.deepEqual(r.state.collection.focus, { area: 'grid', index: 13, memoCol: 1 });
  assert.equal(r.state.collection.topRow, 0);
  assert.deepEqual(r.effects, [{ type: 'release-look' }, { type: 'load-previews', id: 'c', itemIds: items(18).map((i) => i.id) }]);
  // the look never makes anything that adds
  const all = run(inLook, ...keys('enter', 'left', 'right', 'down', 'up', 'enter', 'back', 'up', 'right', 'enter')).effects;
  assert.deepEqual(all.filter((e) => ['confirm-batch', 'prepare-confirm'].includes(e.type)), []);
});

// ------------------------------------------------------------------ 1.2.0: holding Enter (S7b)

const enterAt = (t) => key('enter', { at: t });
const heldAt = (pressAt, t) => ({ type: 'enter-held', pressAt, at: t });

test('enter-held: undoes the press and opens the look on that tile (a tick, an untick, Already on the TV., the 21st tick: each undone exactly)', () => {
  assert.equal(S.HOLD_TO_LOOK, true);
  const s = inCollection(40, { marks: { 14: 'on-tv' } });
  // a tick
  let r = run(at(s, 13), enterAt(5000));
  assert.equal(r.state.collection.ticked['c/13'], true, 'a short press ticks at once');
  assert.deepEqual(r.state.collection.lastPress, { at: 5000, index: 13, before: false });
  r = run(r.state, heldAt(5000, 5800));
  assert.equal(r.state.screen, 'look');
  assert.deepEqual(r.state.look, { index: 13, stripHidden: false, notice: null });
  assert.deepEqual(r.state.collection.ticked, {});
  assert.equal(r.state.collection.lastPress, null);
  assert.equal(r.state.screenSince, 5800);
  assert.deepEqual(r.effects, [{ type: 'look-at', id: 'c', itemId: 'c/13', retry: true }]);
  // an untick
  const one = Object.assign({}, at(s, 13));
  one.collection = Object.assign({}, one.collection, { ticked: { 'c/13': true, 'c/2': true } });
  r = run(one, enterAt(5000));
  assert.equal(r.state.collection.ticked['c/13'], undefined);
  r = run(r.state, heldAt(5000, 5800));
  assert.deepEqual(r.state.collection.ticked, { 'c/13': true, 'c/2': true });
  assert.equal(r.state.screen, 'look');
  // Already on the TV.: the notice goes, nothing ticked
  r = run(at(s, 14), enterAt(5000));
  assert.equal(r.state.collection.notice, 'Already on the TV.');
  r = run(r.state, heldAt(5000, 5800));
  assert.equal(r.state.collection.notice, null);
  assert.deepEqual(r.state.collection.ticked, {});
  assert.equal(r.state.look.index, 14);
  // the 21st tick: the notice goes, the 20 stay as they were
  const ticked = {};
  for (let i = 20; i < 40; i += 1) { ticked['c/' + i] = true; }
  const full = Object.assign({}, at(s, 13));
  full.collection = Object.assign({}, full.collection, { ticked });
  r = run(full, enterAt(5000));
  assert.equal(r.state.collection.notice, 'At most 20 pictures in one go.');
  r = run(r.state, heldAt(5000, 5800));
  assert.equal(r.state.collection.notice, null);
  assert.deepEqual(r.state.collection.ticked, ticked);
  assert.equal(r.state.screen, 'look');
  // a second enter-held for the same press does nothing more
  const again = run(r.state, heldAt(5000, 5900));
  assert.deepEqual(again.state, r.state);
  assert.deepEqual(again.effects, []);
});

test('enter-held after a run of two quick presses (tick, then an unmarked "fresh" press that unticks, 500 ms apart) restores the state from before the first: unticked; two presses more than 1 s apart are not joined', () => {
  const s = at(inCollection(40), 7);
  let r = run(s, enterAt(5000), enterAt(5500));
  assert.equal(r.state.collection.ticked['c/7'], undefined, 'press 2 unticked');
  assert.deepEqual(r.state.collection.lastPress, { at: 5500, index: 7, before: false });
  r = run(r.state, heldAt(5500, 6300));
  assert.deepEqual(r.state.collection.ticked, {}, 'as before press 1');
  assert.equal(r.state.screen, 'look');
  // a hold for the first press of the run is no longer the last press: nothing
  r = run(s, enterAt(5000), enterAt(5500), heldAt(5000, 5800));
  assert.equal(r.state.screen, 'collection');
  // more than a second apart: two deliberate presses; the hold undoes only the second
  r = run(s, enterAt(5000), enterAt(6100));
  assert.deepEqual(r.state.collection.lastPress, { at: 6100, index: 7, before: true });
  r = run(r.state, heldAt(6100, 6900));
  assert.equal(r.state.collection.ticked['c/7'], true, 'the first press stays');
  assert.equal(r.state.screen, 'look');
  // a run on another tile is not joined either
  r = run(s, enterAt(5000), key('right', { at: 5200 }), enterAt(5400));
  assert.deepEqual(r.state.collection.lastPress, { at: 5400, index: 8, before: false });
});

test('enter-held after marks-updated made the picture on-tv never ticks it again', () => {
  const s = at(inCollection(40), 7);
  const one = Object.assign({}, s);
  one.collection = Object.assign({}, s.collection, { ticked: { 'c/7': true } });
  // the press unticks it, the record then says it is on the TV, then the hold comes
  const r = run(one, enterAt(5000), { type: 'marks-updated', id: 'c', marks: { 'c/7': 'on-tv' } }, heldAt(5000, 5800));
  assert.equal(r.state.screen, 'look');
  assert.deepEqual(r.state.collection.ticked, {}, 'never ticked again');
});

test('enter-held is ignored when: another press, the focus moved, on the strip, while loading or preparing, on Home, on Confirm, in the look (state unchanged, no effects)', () => {
  const s = at(inCollection(40), 7);
  const pressed = run(s, enterAt(5000)).state;
  const same = (state, ev, why) => {
    const r = S.reduce(deepFreeze(state), ev);
    assert.deepEqual(r.state, state, why);
    assert.deepEqual(r.effects, [], why);
  };
  same(pressed, heldAt(4000, 5800), 'another press');
  same(pressed, { type: 'enter-held', at: 5800 }, 'no press named');
  same(run(pressed, key('right', { at: 5300 })).state, heldAt(5000, 5800), 'the focus moved');
  // the arrow cleared the press, so even back on the tile the hold does nothing
  same(run(pressed, key('right', { at: 5300 }), key('left', { at: 5400 })).state, heldAt(5000, 5800), 'moved and back');
  const moved = JSON.parse(JSON.stringify(pressed));
  moved.collection.focus = { area: 'grid', index: 8, memoCol: 2 };
  same(moved, heldAt(5000, 5800), 'another tile in focus');
  const onTheStrip = JSON.parse(JSON.stringify(pressed));
  onTheStrip.collection.focus = { area: 'strip', button: 'add', from: 7, memoCol: 1 };
  same(onTheStrip, heldAt(5000, 5800), 'on the strip');
  // a press on a strip button is no press a hold belongs to
  same(run(lookFrom(inCollection(40), 7), key('right', { at: 5000 })).state, heldAt(5000, 5800), 'on the strip, after a press there');
  const loading = JSON.parse(JSON.stringify(pressed));
  loading.collection.loading = true;
  same(loading, heldAt(5000, 5800), 'loading');
  const preparing = JSON.parse(JSON.stringify(pressed));
  preparing.collection.preparing = true;
  same(preparing, heldAt(5000, 5800), 'preparing');
  // a hold that began on Home (the press opened the collection) does nothing on the new screen
  const home = run(homeReady(), enterAt(5000)).state;
  same(home, heldAt(5000, 5800), 'opened from Home, still loading');
  same(run(home, { type: 'collection-loaded', id: 'c', items: items(7), problem: null }).state, heldAt(5000, 5800), 'opened from Home, loaded');
  same(homeReady(), heldAt(5000, 5800), 'on Home');
  // Confirm: the press that ticked, then Add, then a hold: nothing, and never a batch
  const confirm = JSON.parse(JSON.stringify(toConfirm()));
  confirm.collection.lastPress = { at: 5000, index: confirm.collection.focus.from | 0, before: false };
  same(confirm, heldAt(5000, 5800), 'on Confirm');
  // in the look (opened by the hold or by Look)
  const look = run(pressed, heldAt(5000, 5800)).state;
  same(look, heldAt(5000, 6000), 'in the look');
  same(run(lookFrom(inCollection(40), 13), key('enter')).state, heldAt(5000, 6000), 'in the look by Look');
});

test('key-facts are stored, cleaned', () => {
  assert.equal(S.initial().keyFacts, null);
  let r = run(homeReady(), { type: 'key-facts', facts: { enterUpSeen: true, anyUpSeen: true, markedRepeats: false, holdsByRepeat: 2, holdsByTimer: 0 } });
  assert.deepEqual(r.state.keyFacts, { enterUpSeen: true, anyUpSeen: true, markedRepeats: false, holdsByRepeat: 2, holdsByTimer: 0 });
  assert.deepEqual(r.effects, []);
  r = run(homeReady(), { type: 'key-facts', facts: { enterUpSeen: 'yes', anyUpSeen: 1, markedRepeats: null, holdsByRepeat: -3, holdsByTimer: 2.7, extra: 'made-up' } });
  assert.deepEqual(r.state.keyFacts, { enterUpSeen: false, anyUpSeen: false, markedRepeats: false, holdsByRepeat: 0, holdsByTimer: 2 });
  r = run(homeReady(), { type: 'key-facts' });
  assert.deepEqual(r.state.keyFacts, { enterUpSeen: false, anyUpSeen: false, markedRepeats: false, holdsByRepeat: 0, holdsByTimer: 0 });
  r = run(homeReady(), { type: 'key-facts', facts: { holdsByRepeat: Infinity, holdsByTimer: NaN } });
  assert.deepEqual([r.state.keyFacts.holdsByRepeat, r.state.keyFacts.holdsByTimer], [0, 0]);
});
