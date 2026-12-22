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

const focusOf = (s) => (s.collection.focus.area === 'add' ? 'add' : s.collection.focus.index);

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
  assert.deepEqual(run(failed, ...keys('down', 'enter', 'right')).effects, []);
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
      s = run(s, key('down')).state;
      assert.equal(focusOf(s), 'add', n + ' pictures, column ' + col);
      // left, right and down do nothing on Add; up goes back to the last row
      for (const k of ['left', 'right', 'down']) {
        assert.equal(focusOf(run(s, key(k)).state), 'add');
      }
      const up = run(s, key('up')).state;
      assert.equal(Math.floor(focusOf(up) / COLS), lastRow);
      assert.equal(focusOf(up), Math.min(lastRow * COLS + col, n - 1));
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
  const starts = [homeReady(), inCollection(7), run(inCollection(7), key('enter'), key('down'), key('enter')).state, toConfirm(),
    run(toConfirm(), key('enter')).state, run(toConfirm(), key('enter'), { type: 'batch-done', line: 'x' }).state,
    run(homeReady(), key('down'), key('down'), key('enter')).state,
    homeWithArtists(), inArtists(0, false), inArtists(30), run(inArtists(30), key('enter')).state];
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
  assert.deepEqual(r.state.artists, { id: 'fc-all', title: 'Frame Crop: all artists', loading: true, problem: null, note: null, rows: [], focus: 0, memoCol: 0, topRow: 0 });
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
  for (const k of ['left', 'right', 'up', 'down', 'enter']) {
    assert.deepEqual(run(failed, key(k)).effects, [], 'with no rows only Back works: ' + k);
  }
});

test('artists: 55 names in 3 columns, clear edges, 8 rows on screen, scrolled only as needed', () => {
  let s = inArtists(55);
  const at = () => [s.artists.focus, s.artists.topRow];
  assert.deepEqual(at(), [0, 0]);
  s = run(s, key('left'), key('up')).state;
  assert.deepEqual(at(), [0, 0], 'clear edges at the top left');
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
  re = run(re, ...keys('down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'right', 'enter')).state;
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
