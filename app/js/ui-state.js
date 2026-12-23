/*
 * Frame Art - the screens as a state machine (global FrameUiState).
 *
 * Pure functions only: no page, no timers, no network. reduce(state, event) returns a NEW state and
 * a list of effects for main.js to carry out; it never changes the state it was given.
 *
 * Screens: home, artists (Frame Crop: all artists, a list read live, with a letter bar when it is
 * long), collection, look (one picture of the collection on the whole screen), confirm,
 * progress, check. Keys: the four arrows, Enter and Back, the
 * only keys a TV web app gets without registering anything. Every other key code is ignored before
 * it gets here.
 *
 * The one rule that matters most: the effect 'confirm-batch' (the only way anything is ever added
 * to the TV) is made in exactly one place, by a fresh Enter press on the Confirm screen, and it
 * carries exactly the pictures that screen lists.
 *
 * Classic script: global FrameUiState on the TV, a CommonJS module under Node. Needs FrameConfig.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameUiState = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  // The remote's keys this app reads. They arrive without any registration.
  var REMOTE_CODES = Object.freeze({ 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'enter', 10009: 'back' });

  var COLS = 6;
  var ROWS_ON_SCREEN = 3;
  var LIST_ROWS = 10;
  var HOME_ROWS = 7;
  // Frame Crop: all artists: a grid of names, 3 across and 8 rows on screen
  var ARTIST_COLS = 3;
  var ARTIST_ROWS = 8;
  var ARTIST_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
  var ARTIST_SUBTITLE = 'Frame Crop, read live';
  // The letter bar above the names: '#' (digits and anything else) first, then A to Z, the order
  // of the website's page names.
  var LETTERS = Object.freeze('#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
  var SETTLE_MS = 400;
  // Enter on Confirm is ignored for this long after Confirm appears: the press that asked for
  // Confirm (on Add) must never also count as the press that adds.
  var CONFIRM_SETTLE_MS = 1000;
  var MAX_BATCH = FrameConfig.LIMITS.maxBatch;
  // Holding Enter on a picture opens the look (main.js finds the hold). One edit to false turns
  // holding off; the strip's Look button stays.
  var HOLD_TO_LOOK = true;
  // Enter presses on the same picture closer than this are one run: a hold undoes the whole run.
  var CHAIN_MS = 1000;

  var WORDS = Object.freeze({
    alreadyOnTv: 'Already on the TV.',
    mayBeOnTv: 'This one may already be on the TV.',
    tooMany: 'At most ' + MAX_BATCH + ' pictures in one go.',
    tickFirst: 'Tick some pictures first.',
    linkConnecting: 'Still connecting to the TV. Try again in a moment.',
    allowOnTv: 'If the TV asks to allow Frame Art, choose Allow.',
    gettingReady: 'Getting the list ready…',
    stopping: 'Stopping after this picture.',
    waiting: 'Waiting',
    nothingLoaded: 'This collection could not be loaded.',
    // the words for an art service that is not answering (shared with main.js, from FrameConfig)
    noArtService: FrameConfig.TEXTS.noArtService,
    noArtServiceShort: FrameConfig.TEXTS.noArtServiceShort,
    noArtServiceStatus: FrameConfig.TEXTS.noArtServiceStatus
  });

  function keyName(code) {
    return Object.prototype.hasOwnProperty.call(REMOTE_CODES, code) ? REMOTE_CODES[code] : null;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function copy(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function text(v, max) {
    return typeof v === 'string' ? v.slice(0, max || 300) : '';
  }

  /*
   * moveInGrid(index, count, cols, dir, memoCol) -> { index, memoCol, leave: null | 'down' }
   * Clear edges, never a wrap-around:
   *  - left and right stay in the row and stop at its ends;
   *  - down goes to the same column in the next row, or to the last picture when that row is
   *    shorter; from the last row it leaves the grid ('down': the collection's strip of buttons);
   *  - up goes to the remembered column in the row above, and stops at the top row.
   * memoCol is the column the person last chose with left or right, so down then up comes back.
   */
  function moveInGrid(index, count, cols, dir, memoCol) {
    var n = Math.max(0, count | 0);
    if (n === 0) {
      return { index: 0, memoCol: 0, leave: dir === 'down' ? 'down' : null };
    }
    var i = clamp(index | 0, 0, n - 1);
    var row = Math.floor(i / cols);
    var col = i % cols;
    var memo = (typeof memoCol === 'number' && memoCol >= 0 && memoCol < cols) ? memoCol : col;
    var lastRow = Math.floor((n - 1) / cols);
    if (dir === 'left') {
      return col > 0 ? { index: i - 1, memoCol: col - 1, leave: null } : { index: i, memoCol: memo, leave: null };
    }
    if (dir === 'right') {
      return (col < cols - 1 && i + 1 < n) ? { index: i + 1, memoCol: col + 1, leave: null } : { index: i, memoCol: memo, leave: null };
    }
    if (dir === 'up') {
      return row > 0 ? { index: (row - 1) * cols + memo, memoCol: memo, leave: null } : { index: i, memoCol: memo, leave: null };
    }
    if (dir === 'down') {
      if (row < lastRow) {
        return { index: Math.min((row + 1) * cols + memo, n - 1), memoCol: memo, leave: null };
      }
      return { index: i, memoCol: memo, leave: 'down' };
    }
    return { index: i, memoCol: memo, leave: null };
  }

  // The first row on screen, moved only as far as needed to keep focusRow in view.
  function topRowFor(focusRow, topRow, rowsOnScreen, totalRows) {
    var t = topRow | 0;
    if (focusRow < t) { t = focusRow; }
    if (focusRow >= t + rowsOnScreen) { t = focusRow - rowsOnScreen + 1; }
    return clamp(t, 0, Math.max(0, totalRows - rowsOnScreen));
  }

  function rowsOf(count) {
    return Math.max(1, Math.ceil(count / COLS));
  }

  // The ids of the pictures in the rows on screen, in screen order.
  function visibleIds(c) {
    if (!c || !c.items) { return []; }
    return c.items.slice(c.topRow * COLS, (c.topRow + ROWS_ON_SCREEN) * COLS).map(function (it) { return it.id; });
  }

  function tickedIds(c) {
    return c.items.filter(function (it) { return c.ticked[it.id] === true; }).map(function (it) { return it.id; });
  }

  /*
   * stripButtons(c) -> the buttons of the strip above the grid, in order: add, look, top, end, and
   * retry ('Previews again') only while a picture in the rows on screen has a failed preview.
   */
  function stripButtons(c) {
    var out = ['add', 'look', 'top', 'end'];
    var failed = (c && c.failed) || {};
    var anyFailed = visibleIds(c).some(function (id) { return failed[id] === true; });
    if (anyFailed) { out.push('retry'); }
    return out;
  }

  /*
   * letterOf(key) -> '#' or 'A' to 'Z': the first character of the key with its accents taken off
   * ('Cézanne' -> 'C'), upper case; a digit, any other character or an empty key is '#'.
   */
  function letterOf(key) {
    var t = typeof key === 'string' ? key : '';
    if (typeof t.normalize === 'function') { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
    var first = t.charAt(0).toUpperCase();
    return /^[A-Z]$/.test(first) ? first : '#';
  }

  /*
   * letterTable(rows) -> { shown, first: { letter: index of its first row }, count: { letter: n } }
   * Worked out from the rows in memory each time (one pass, no request). The bar is shown only when
   * the names do not fit one screen and they are in the bar's order; the names are never re-sorted.
   */
  function letterTable(rows) {
    var list = Array.isArray(rows) ? rows : [];
    var first = {};
    var count = {};
    var inOrder = true;
    var last = 0;
    for (var i = 0; i < list.length; i += 1) {
      var l = letterOf(list[i] && list[i].letterKey);
      var p = LETTERS.indexOf(l);
      if (p < last) { inOrder = false; }
      last = p;
      if (!Object.prototype.hasOwnProperty.call(first, l)) { first[l] = i; }
      count[l] = (count[l] || 0) + 1;
    }
    return { shown: list.length > ARTIST_COLS * ARTIST_ROWS && inOrder, first: first, count: count };
  }

  function initial(opts) {
    var o = opts || {};
    return {
      screen: 'home',
      settleMs: typeof o.settleMs === 'number' && o.settleMs >= 0 ? o.settleMs : SETTLE_MS,
      confirmSettleMs: typeof o.confirmSettleMs === 'number' && o.confirmSettleMs >= 0 ? o.confirmSettleMs : CONFIRM_SETTLE_MS,
      screenSince: null,
      status: { link: 'connecting', cause: null, myPhotos: null, freeBytes: null, problem: null, record: null, slowConnect: false },
      home: { entries: [], focus: 0, listsFrom: null, listsProblem: null, loading: true, loadedCounts: {} },
      artists: null,
      collection: null,
      // the full-screen look at one picture of the open collection: { index, stripHidden, notice }
      look: null,
      ticksByCollection: {},
      // where you were, in memory only while the app runs: per collection { index, topRow }, and
      // per names list the id of the name last opened
      placeByCollection: {},
      placeByNames: {},
      // what main.js has seen the remote do (for the Remote line on Check connection)
      keyFacts: null,
      confirm: null,
      progress: null,
      check: null
    };
  }

  function go(s, screen, at) {
    s.screen = screen;
    if (typeof at === 'number') { s.screenSince = at; }
  }

  // ------------------------------------------------------------------ keys, screen by screen

  // Home's rows: the collections, then 'Read the lists again' when the lists came from the copy in
  // the app, then Check connection (the last row).
  function canReadAgain(h) {
    return h.listsFrom === 'bundled';
  }

  function homeLast(h) {
    return h.entries.length + (canReadAgain(h) ? 1 : 0);
  }

  function homeKey(s, key, at, fx) {
    var h = s.home;
    var last = homeLast(h);
    if (key === 'up') {
      h.focus = clamp(h.focus - 1, 0, last);
    } else if (key === 'down') {
      h.focus = clamp(h.focus + 1, 0, last);
    } else if (key === 'enter') {
      if (h.focus < h.entries.length) {
        var e = h.entries[h.focus];
        if (e.kind === 'framecrop-artists') {
          // the list of artists is read live from the website's site map, each time
          s.artists = { id: e.id, title: e.title, loading: true, problem: null, note: null, rows: [], focus: 0, memoCol: 0, topRow: 0, area: 'names', letter: null, from: 0 };
          go(s, 'artists', at);
          fx.push({ type: 'load-artists', id: e.id });
          return;
        }
        openCollectionScreen(s, { id: e.id, title: e.title, subtitle: e.subtitle, kind: e.kind, parent: null }, at, fx);
      } else if (h.focus < last) {
        // Read the lists again: GitHub is asked once more, only on this press
        if (!h.loading) {
          h.loading = true;
          fx.push({ type: 'load-index' });
        }
      } else {
        s.check = { rows: [], running: true, topRow: 0 };
        go(s, 'check', at);
        fx.push({ type: 'run-checks' });
      }
    } else if (key === 'back') {
      fx.push({ type: 'exit-app' });
    }
  }

  // A collection screen, opened from Home (parent null) or from the artists list (parent 'artists').
  function openCollectionScreen(s, e, at, fx) {
    var saved = s.ticksByCollection[e.id] || {};
    s.collection = {
      id: e.id, title: e.title, subtitle: e.subtitle, kind: e.kind, parent: e.parent,
      loading: true, preparing: false, problem: null, problemSeen: false, from: null,
      items: [], ticked: copy(saved),
      focus: { area: 'grid', index: 0, memoCol: 0 }, topRow: 0, notice: null,
      lastPress: null,
      failed: {}
    };
    go(s, 'collection', at);
    fx.push({ type: 'open-collection', id: e.id });
  }

  function leaveCollection(s, at, fx) {
    var c = s.collection;
    s.ticksByCollection[c.id] = copy(c.ticked);
    // the place is kept only once the pictures are there (a Back while loading, or after a failed
    // load, keeps the place saved before)
    if (!c.loading && c.items.length > 0) {
      s.placeByCollection[c.id] = { index: c.focus.area === 'strip' ? c.focus.from : c.focus.index, topRow: c.topRow };
    }
    s.collection = null;
    // back to the artists list (same name, same scroll) when it was opened from there
    go(s, c.parent === 'artists' && s.artists ? 'artists' : 'home', at);
    fx.push({ type: 'release-previews', id: c.id });
  }

  // The name with the focus is kept as the place in this list, once the list has loaded with names.
  function keepName(s, a) {
    if (!a.loading && a.rows.length > 0) {
      s.placeByNames[a.id] = a.rows[clamp(a.focus, 0, a.rows.length - 1)].id;
    }
  }

  /*
   * The names screen's keys. The focus is on a name (area 'names') or on the letter bar above them
   * (area 'letters', letter: the letter with the ring, from: the name it was entered from). The bar
   * is entered by a fresh Left on the first column or a fresh Up on the first row, only while it is
   * shown (letterTable). In the bar Left and Right skip letters with no names, Enter jumps to the
   * first name with that letter, and a fresh Down goes back to the name it came from.
   */
  function lettersKey(a, key, repeat) {
    var table = letterTable(a.rows);
    var p = LETTERS.indexOf(a.letter);
    if (key === 'left' || key === 'right') {
      var step = key === 'left' ? -1 : 1;
      for (var q = p + step; q >= 0 && q < LETTERS.length; q += step) {
        if (Object.prototype.hasOwnProperty.call(table.first, LETTERS[q])) {
          a.letter = LETTERS[q];
          break;
        }
      }
      return;
    }
    if (key === 'down') {
      if (repeat) { return; }
      a.area = 'names';
      a.letter = null;
      a.focus = clamp(a.from, 0, a.rows.length - 1);
      return;
    }
    if (key === 'enter') {
      if (!Object.prototype.hasOwnProperty.call(table.first, a.letter)) { return; }
      var f = table.first[a.letter];
      var row = Math.floor(f / ARTIST_COLS);
      a.focus = f;
      a.memoCol = f % ARTIST_COLS;
      a.topRow = Math.min(row, Math.max(0, Math.ceil(a.rows.length / ARTIST_COLS) - ARTIST_ROWS));
      a.area = 'names';
      a.letter = null;
    }
    // Up does nothing in the bar
  }

  function artistsKey(s, key, at, fx, repeat) {
    var a = s.artists;
    if (key === 'back') {
      // the list is dropped; it is read again when the entry is opened again
      keepName(s, a);
      s.artists = null;
      go(s, 'home', at);
      fx.push({ type: 'release-artists' });
      return;
    }
    var n = a.rows.length;
    if (a.loading) { return; }
    if (n === 0) {
      // a list that could not be read: Enter tries again (only on this press), nothing else works
      if (key === 'enter' && a.problem) {
        a.loading = true;
        a.problem = null;
        a.note = null;
        fx.push({ type: 'load-artists', id: a.id });
      }
      return;
    }
    if (a.area === 'letters') {
      lettersKey(a, key, repeat);
      return;
    }
    if (!repeat && ((key === 'left' && a.focus % ARTIST_COLS === 0) || (key === 'up' && a.focus < ARTIST_COLS)) &&
        letterTable(a.rows).shown) {
      // into the letter bar, on the letter of this name
      a.area = 'letters';
      a.from = a.focus;
      a.letter = letterOf(a.rows[clamp(a.focus, 0, n - 1)].letterKey);
      return;
    }
    if (key === 'left' || key === 'right' || key === 'up' || key === 'down') {
      // clear edges, never a wrap; Down on the last row stays (nothing is below the grid)
      var r = moveInGrid(a.focus, n, ARTIST_COLS, key, a.memoCol);
      a.focus = r.index;
      a.memoCol = r.memoCol;
      a.topRow = topRowFor(Math.floor(a.focus / ARTIST_COLS), a.topRow, ARTIST_ROWS, Math.ceil(n / ARTIST_COLS));
      return;
    }
    if (key === 'enter') {
      var row = a.rows[clamp(a.focus, 0, n - 1)];
      keepName(s, a);
      openCollectionScreen(s, { id: row.id, title: row.title, subtitle: ARTIST_SUBTITLE, kind: 'framecrop', parent: 'artists' }, at, fx);
    }
  }

  /*
   * The collection's keys. The focus is on a picture ({ area 'grid', index, memoCol }) or on the
   * strip of buttons above the grid ({ area 'strip', button, from, memoCol }, from: the picture it
   * was entered from). The strip is entered by a fresh Left on the first column, a fresh Up on the
   * very first row, or a fresh Down on the last row; a held (repeated) arrow stops at those edges,
   * so it never jumps into or out of the strip by itself.
   */
  function collectionKey(s, key, at, fx, repeat) {
    var c = s.collection;
    if (key === 'back') {
      leaveCollection(s, at, fx);
      return;
    }
    if (c.loading || c.preparing) {
      // only Back works while the screen is changing, and the notice (for example 'Getting the
      // list ready…') stays, so the screen never looks idle while it ignores the keys
      return;
    }
    c.notice = null;    // a key that is acted on clears the last notice
    c.problemSeen = true;    // and the load's problem line gives way to the picture's title
    var last = c.lastPress;
    c.lastPress = null;      // only an Enter on a picture is a press a hold can belong to
    var n = c.items.length;
    if (n === 0) {
      // a collection that could not be loaded: Enter tries again (only on this press)
      if (key === 'enter' && c.problem) {
        c.loading = true;
        c.problem = null;
        fx.push({ type: 'open-collection', id: c.id });
      }
      return;
    }
    if (c.focus.area === 'strip') {
      stripKey(s, c, key, at, fx, repeat);
      return;
    }
    if (key === 'left' || key === 'right' || key === 'up' || key === 'down') {
      var i = c.focus.index;
      var atEdge = (key === 'left' && i % COLS === 0) || (key === 'up' && i < COLS);
      var r = atEdge ? null : moveInGrid(i, n, COLS, key, c.focus.memoCol);
      if (atEdge || r.leave === 'down') {
        if (!repeat) { c.focus = { area: 'strip', button: 'add', from: i, memoCol: c.focus.memoCol }; }
        return;
      }
      c.focus = { area: 'grid', index: r.index, memoCol: r.memoCol };
      moveView(c, fx);
      return;
    }
    if (key === 'enter') {
      // the press is kept with the state from before the first of a quick run of presses on this
      // picture, so a hold undoes the whole run (enter-held)
      var it = c.items[c.focus.index];
      var before = c.ticked[it.id] === true;
      if (last && last.index === c.focus.index && typeof at === 'number' && at - last.at < CHAIN_MS) {
        before = last.before;
      }
      c.notice = tickItem(c, it);
      c.lastPress = { at: at, index: c.focus.index, before: before };
    }
  }

  /*
   * Enter held on a picture (main.js found the hold): the run of presses is undone and the look
   * opens on that picture. Only for the same press on the same picture of a loaded grid; in every
   * other case nothing changes.
   */
  function enterHeld(s, ev, fx) {
    var c = s.collection;
    if (s.screen !== 'collection' || !c || c.loading || c.preparing || c.focus.area !== 'grid') { return; }
    var lp = c.lastPress;
    if (!lp || typeof ev.pressAt !== 'number' || lp.at !== ev.pressAt || lp.index !== c.focus.index) { return; }
    var it = c.items[lp.index];
    if (!it) { return; }
    if (lp.before) {
      c.ticked[it.id] = true;
    } else {
      delete c.ticked[it.id];
    }
    dropBlockedTicks(c);
    c.notice = null;
    c.lastPress = null;
    openLook(s, c, lp.index, ev.at, fx);
  }

  // What main.js has seen the remote do, kept cleaned.
  function factsFrom(f) {
    var o = f && typeof f === 'object' ? f : {};
    function count(v) { return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 999999) : 0; }
    return {
      enterUpSeen: o.enterUpSeen === true,
      anyUpSeen: o.anyUpSeen === true,
      markedRepeats: o.markedRepeats === true,
      holdsByRepeat: count(o.holdsByRepeat),
      holdsByTimer: count(o.holdsByTimer)
    };
  }

  // The strip: Left and Right choose a button (no wrap), Down goes back to the picture it was
  // entered from (a fresh press only), Enter presses the button.
  function stripKey(s, c, key, at, fx, repeat) {
    var n = c.items.length;
    var buttons = stripButtons(c);
    var pos = Math.max(0, buttons.indexOf(c.focus.button));
    if (key === 'left' || key === 'right') {
      c.focus.button = buttons[clamp(pos + (key === 'left' ? -1 : 1), 0, buttons.length - 1)];
      return;
    }
    if (key === 'down') {
      if (!repeat) {
        c.focus = { area: 'grid', index: clamp(c.focus.from | 0, 0, n - 1), memoCol: c.focus.memoCol };
        moveView(c, fx);
      }
      return;
    }
    if (key !== 'enter') { return; }
    var button = buttons[pos];
    if (button === 'add') {
      pressAdd(s, fx);
    } else if (button === 'look') {
      openLook(s, c, c.focus.from, at, fx);
    } else if (button === 'top') {
      c.focus = { area: 'grid', index: 0, memoCol: 0 };
      moveView(c, fx);
    } else if (button === 'end') {
      c.focus = { area: 'grid', index: n - 1, memoCol: (n - 1) % COLS };
      moveView(c, fx);
    } else if (button === 'retry') {
      // Previews again: the failed previews on screen are asked once more, on this press only
      var visible = visibleIds(c);
      var ids = visible.filter(function (id) { return c.failed[id] === true; });
      ids.forEach(function (id) { delete c.failed[id]; });
      fx.push({ type: 'retry-previews', id: c.id, itemIds: ids, visible: visible });
      if (stripButtons(c).indexOf('retry') === -1) { c.focus.button = 'end'; }
    }
  }

  /*
   * The look: one picture of the open collection on the whole screen, as it will sit on the TV.
   * The collection stays open underneath (its ticks and previews are kept). main.js is asked for
   * that picture's preview, once more when it had failed (this is a press of his).
   */
  function openLook(s, c, index, at, fx) {
    var i = clamp(index | 0, 0, c.items.length - 1);
    var id = c.items[i].id;
    s.look = { index: i, stripHidden: false, notice: null };
    delete c.failed[id];
    go(s, 'look', at);
    fx.push({ type: 'look-at', id: c.id, itemId: id, retry: true });
  }

  // Back from the look: the grid on the same picture, scrolled to it, its rows' previews asked for.
  function closeLook(s, c, at, fx) {
    var i = s.look.index;
    c.focus = { area: 'grid', index: i, memoCol: i % COLS };
    c.topRow = topRowFor(Math.floor(i / COLS), c.topRow, ROWS_ON_SCREEN, rowsOf(c.items.length));
    s.look = null;
    go(s, 'collection', at);
    fx.push({ type: 'release-look' }, { type: 'load-previews', id: c.id, itemIds: visibleIds(c) });
  }

  /*
   * The look's keys: Left and Right go to the previous and next picture (no wrap; a fresh press
   * asks once more for a preview that had failed, a held one does not), Down hides the lines at the
   * bottom and Up shows them, Enter ticks under the grid's rules (a notice shows the lines again),
   * Back returns to the grid. Enter here waits as long as on Confirm (onKey).
   */
  function lookKey(s, key, at, fx, repeat) {
    var c = s.collection;
    var lk = s.look;
    if (!c || !lk || c.items.length === 0) {
      // nothing to look at (never expected): back to where a key works
      s.look = null;
      go(s, c ? 'collection' : 'home', at);
      return;
    }
    if (key === 'back') {
      closeLook(s, c, at, fx);
      return;
    }
    if (key === 'left' || key === 'right') {
      var next = clamp(lk.index + (key === 'left' ? -1 : 1), 0, c.items.length - 1);
      lk.notice = null;
      if (next !== lk.index) {
        var id = c.items[next].id;
        lk.index = next;
        if (!repeat) { delete c.failed[id]; }
        fx.push({ type: 'look-at', id: c.id, itemId: id, retry: !repeat });
      }
      return;
    }
    if (key === 'down') {
      lk.stripHidden = true;
    } else if (key === 'up') {
      lk.stripHidden = false;
    } else if (key === 'enter') {
      lk.notice = tickItem(c, c.items[lk.index]);
      if (lk.notice) { lk.stripHidden = false; }
    }
  }

  // Enter on a picture: tick or untick it, under the one set of rules; returns the notice or null.
  // A picture on the TV is never ticked; one that may be on the TV is ticked with a warning.
  function tickItem(c, it) {
    if (it.mark === 'on-tv') { return WORDS.alreadyOnTv; }
    if (c.ticked[it.id]) {
      delete c.ticked[it.id];
      return null;
    }
    if (tickedIds(c).length >= MAX_BATCH) { return WORDS.tooMany; }
    c.ticked[it.id] = true;
    return it.mark === 'maybe-on-tv' ? WORDS.mayBeOnTv : null;
  }

  function moveView(c, fx) {
    var before = c.topRow;
    c.topRow = topRowFor(Math.floor(c.focus.index / COLS), c.topRow, ROWS_ON_SCREEN, rowsOf(c.items.length));
    if (c.topRow !== before) {
      fx.push({ type: 'load-previews', id: c.id, itemIds: visibleIds(c) });
    }
  }

  // Add asks main.js for a fresh read of the TV (on its own short link), also when the last link
  // failed: that is how Add tries again. Only while the start-up read is still going is it refused.
  function pressAdd(s, fx) {
    var c = s.collection;
    var ids = tickedIds(c);
    if (ids.length === 0) {
      c.notice = WORDS.tickFirst;
    } else if (s.status.link === 'connecting') {
      c.notice = WORDS.linkConnecting;
    } else {
      c.preparing = true;
      c.notice = WORDS.gettingReady;
      fx.push({ type: 'prepare-confirm', id: c.id, itemIds: ids });
    }
  }

  function scroll(box, key, total) {
    var maxTop = Math.max(0, total - LIST_ROWS);
    if (key === 'up') { box.topRow = clamp(box.topRow - 1, 0, maxTop); }
    if (key === 'down') { box.topRow = clamp(box.topRow + 1, 0, maxTop); }
  }

  function confirmKey(s, key, at, fx, repeat) {
    var cf = s.confirm;
    if (key === 'up' || key === 'down') {
      scroll(cf, key, cf.rows.length);
    } else if (key === 'enter') {
      if (repeat) { return; }
      // THE ONLY PLACE 'confirm-batch' IS MADE: a fresh Enter on Confirm, with exactly the rows shown.
      s.progress = {
        collectionId: cf.id,
        rows: cf.rows.map(function (r) { return { itemId: r.itemId, title: r.title, state: 'waiting', words: WORDS.waiting }; }),
        running: true, stopping: false, done: false, line: null, topRow: 0
      };
      s.confirm = null;
      go(s, 'progress', at);
      fx.push({ type: 'confirm-batch', id: cf.id, itemIds: cf.itemIds.slice() });
    } else if (key === 'back') {
      s.confirm = null;
      go(s, 'collection', at);
      fx.push({ type: 'cancel-batch' });
    }
  }

  function progressKey(s, key, at, fx) {
    var p = s.progress;
    if (key === 'up' || key === 'down') {
      scroll(p, key, p.rows.length);
      return;
    }
    if (p.running) {
      if (key === 'back' && !p.stopping) {
        p.stopping = true;
        p.line = WORDS.stopping;
        fx.push({ type: 'stop-after-current' });
      }
      return;
    }
    if (key === 'enter' || key === 'back') {
      var id = p.collectionId;
      s.progress = null;
      s.ticksByCollection[id] = {};
      if (s.collection && s.collection.id === id) {
        s.collection.ticked = {};
        s.collection.preparing = false;
        // the batch's summary stays readable on the collection until the next key
        s.collection.notice = p.line || null;
      }
      go(s, s.collection ? 'collection' : 'home', at);
      // Home's figures came from the batch's own final read, so only the marks are refreshed
      fx.push({ type: 'refresh-marks', id: id });
    }
  }

  function checkKey(s, key, at, fx) {
    var ck = s.check;
    if (key === 'up' || key === 'down') {
      scroll(ck, key, ck.rows.length);
    } else if (key === 'enter') {
      if (!ck.running) {
        s.check = { rows: [], running: true, topRow: 0 };
        fx.push({ type: 'run-checks' });
      }
    } else if (key === 'back') {
      s.check = null;
      go(s, 'home', at);
      fx.push({ type: 'stop-checks' });
    }
  }

  function onKey(s, ev, fx) {
    var key = ev.key;
    if (['left', 'up', 'right', 'down', 'enter', 'back'].indexOf(key) === -1) {
      return false;
    }
    // Keys are ignored while a screen is changing (a held Enter must never fall through to the
    // next screen), and a held Enter or Back does not repeat.
    if (typeof ev.at === 'number' && typeof s.screenSince === 'number' && ev.at - s.screenSince < s.settleMs) {
      return false;
    }
    var repeat = ev.repeat === true;
    if (repeat && (key === 'enter' || key === 'back')) {
      return false;
    }
    // On Confirm, Enter waits longer still (at least CONFIRM_SETTLE_MS unless set otherwise), and so
    // it does in the look (a held Enter whose first auto-repeat looks like a new press never ticks).
    if ((s.screen === 'confirm' || s.screen === 'look') && key === 'enter' && typeof ev.at === 'number' && typeof s.screenSince === 'number' &&
        ev.at - s.screenSince < Math.max(s.settleMs, typeof s.confirmSettleMs === 'number' ? s.confirmSettleMs : CONFIRM_SETTLE_MS)) {
      return false;
    }
    var at = ev.at;
    switch (s.screen) {
      case 'home': homeKey(s, key, at, fx); break;
      case 'artists': artistsKey(s, key, at, fx, repeat); break;
      case 'collection': collectionKey(s, key, at, fx, repeat); break;
      case 'look': lookKey(s, key, at, fx, repeat); break;
      case 'confirm': confirmKey(s, key, at, fx, repeat); break;
      case 'progress': progressKey(s, key, at, fx); break;
      case 'check': checkKey(s, key, at, fx); break;
      default: break;
    }
    return true;
  }

  // ------------------------------------------------------------------ events from main.js

  // A text kept only when it is a string with something in it, else null.
  function textOrNull(v, max) {
    return typeof v === 'string' && v ? v.slice(0, max) : null;
  }

  function isWhole(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 && Math.floor(v) === v;
  }

  function isShare(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 && v <= 1;
  }

  // What a screen item keeps of a list item: what the tile, the line under the grid and the fit
  // drawing need, cleaned.
  function itemsFrom(list) {
    return (Array.isArray(list) ? list : []).filter(function (it) {
      return it && typeof it.id === 'string' && it.id;
    }).map(function (it) {
      var mark = (it.mark === 'on-tv' || it.mark === 'maybe-on-tv') ? it.mark : 'tickable';
      return {
        id: it.id,
        title: text(it.title, 200) || 'Untitled',
        artist: it.artist ? text(it.artist, 200) : null,
        date: textOrNull(it.date, 200),
        credit: textOrNull(it.credit, 200),
        fit: (it.fit === 'border' || it.fit === 'crop') ? it.fit : 'auto',
        crop: (it.crop && isShare(it.crop.x) && isShare(it.crop.y)) ? { x: it.crop.x, y: it.crop.y } : null,
        fullWidth: isWhole(it.fullWidth) ? it.fullWidth : null,
        fullHeight: isWhole(it.fullHeight) ? it.fullHeight : null,
        expectedWidth: isWhole(it.expectedWidth) ? it.expectedWidth : null,
        mark: mark
      };
    });
  }

  function dropBlockedTicks(c) {
    var known = {};
    c.items.forEach(function (it) { known[it.id] = it; });
    Object.keys(c.ticked).forEach(function (id) {
      if (!known[id] || known[id].mark === 'on-tv') { delete c.ticked[id]; }
    });
  }

  function reduce(state, event) {
    var s = copy(state);
    var fx = [];
    var ev = event || {};
    var at = ev.at;

    switch (ev.type) {
      case 'start':
        go(s, 'home', at);
        s.home.loading = true;
        s.status.link = 'connecting';
        fx.push({ type: 'load-index' }, { type: 'connect' });
        break;

      case 'key':
        onKey(s, ev, fx);
        break;

      case 'enter-held':
        enterHeld(s, ev, fx);
        break;

      case 'key-facts':
        s.keyFacts = factsFrom(ev.facts);
        break;

      case 'index-loaded': {
        // the numbers from opened collections hold only while the lists come from the same place
        // with the same count; otherwise Home shows the new index's count until it is opened again
        var oldCounts = {};
        s.home.entries.forEach(function (e) { oldCounts[e.id] = e.count; });
        var sameFrom = (ev.from === 'github' ? 'github' : 'bundled') === s.home.listsFrom;
        s.home.entries = (Array.isArray(ev.entries) ? ev.entries : []).filter(function (e) {
          return e && typeof e.id === 'string';
        }).map(function (e) {
          return { id: e.id, title: text(e.title, 120) || e.id, subtitle: text(e.subtitle, 120), kind: (e.kind === 'framecrop' || e.kind === 'framecrop-artists') ? e.kind : 'list', count: typeof e.count === 'number' ? e.count : null };
        });
        var loaded = s.home.loadedCounts || {};
        var kept = {};
        if (sameFrom) {
          s.home.entries.forEach(function (e) {
            if (Object.prototype.hasOwnProperty.call(loaded, e.id) && oldCounts[e.id] === e.count) {
              kept[e.id] = loaded[e.id];
            }
          });
        }
        s.home.loadedCounts = kept;
        s.home.listsFrom = ev.from === 'github' ? 'github' : 'bundled';
        s.home.listsProblem = ev.problem ? text(ev.problem) : null;
        s.home.loading = false;
        s.home.focus = clamp(s.home.focus, 0, homeLast(s.home));
        break;
      }

      case 'status':
        ['link', 'cause', 'myPhotos', 'freeBytes', 'problem', 'record'].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(ev, k)) { s.status[k] = ev[k]; }
        });
        if (ev.link === 'ok' && !Object.prototype.hasOwnProperty.call(ev, 'problem')) { s.status.problem = null; }
        if (ev.link === 'ok' && !Object.prototype.hasOwnProperty.call(ev, 'cause')) { s.status.cause = null; }
        if (typeof s.status.cause !== 'string') { s.status.cause = null; }
        if (s.status.link !== 'connecting') { s.status.slowConnect = false; }
        break;

      case 'leaving': {
        // the app is being hidden while a batch runs: it stops after the picture being sent
        var pl = s.progress;
        if (s.screen === 'progress' && pl && pl.running && !pl.stopping) {
          pl.stopping = true;
          pl.line = WORDS.stopping;
        }
        break;
      }

      case 'connect-slow':
        // connecting has taken a few seconds: the TV may be asking the owner to allow the app
        if (s.status.link === 'connecting') { s.status.slowConnect = true; }
        break;

      case 'artists-loaded': {
        var al = s.artists;
        if (s.screen !== 'artists' || !al || al.id !== ev.id || !al.loading) { break; }
        al.rows = (Array.isArray(ev.rows) ? ev.rows : []).filter(function (r) {
          return r && typeof r.id === 'string' && ARTIST_ID.test(r.id);
        }).map(function (r) {
          var title = text(r.title, 120) || r.id;
          return { id: r.id, title: title, letterKey: title };
        });
        al.loading = false;
        al.area = 'names';
        al.letter = null;
        al.from = 0;
        al.problem = ev.problem ? text(ev.problem) : (al.rows.length ? null : 'The Frame Crop site map lists no artist pages.');
        al.note = ev.note ? text(ev.note) : null;
        al.focus = 0;
        al.memoCol = 0;
        al.topRow = 0;
        // back on the name last opened, when it is still on the list
        var savedName = s.placeByNames[al.id];
        for (var k = 0; k < al.rows.length; k += 1) {
          if (al.rows[k].id === savedName) {
            var totalNameRows = Math.ceil(al.rows.length / ARTIST_COLS);
            al.focus = k;
            al.memoCol = k % ARTIST_COLS;
            al.topRow = clamp(Math.floor(k / ARTIST_COLS) - 3, 0, Math.max(0, totalNameRows - ARTIST_ROWS));
            break;
          }
        }
        break;
      }

      case 'collection-loaded': {
        var c = s.collection;
        if (s.screen !== 'collection' || !c || c.id !== ev.id || !c.loading) { break; }
        c.items = itemsFrom(ev.items);
        c.loading = false;
        c.problem = ev.problem ? text(ev.problem) : (c.items.length ? null : WORDS.nothingLoaded);
        c.problemSeen = false;
        c.from = ev.from || null;
        dropBlockedTicks(c);
        c.focus = { area: 'grid', index: 0, memoCol: 0 };
        c.topRow = 0;
        var n = c.items.length;
        var place = s.placeByCollection[c.id];
        if (place && n > 0) {
          // back on the picture and scroll of the last visit (clamped when the list got shorter)
          var index = clamp(place.index | 0, 0, n - 1);
          c.focus = { area: 'grid', index: index, memoCol: index % COLS };
          c.topRow = topRowFor(Math.floor(index / COLS), place.topRow | 0, ROWS_ON_SCREEN, rowsOf(n));
        }
        if (n > 0) {
          // Home shows the real number from now on
          s.home.loadedCounts[c.id] = n;
          fx.push({ type: 'load-previews', id: c.id, itemIds: visibleIds(c) });
        }
        break;
      }

      case 'preview-failed': {
        // a preview that could not be loaded; 'Previews again' asks for it once more, on a press
        var pf = s.collection;
        if (!pf || pf.id !== ev.id || !pf.items.some(function (it) { return it.id === ev.itemId; })) { break; }
        pf.failed[ev.itemId] = true;
        break;
      }

      case 'preview-ok': {
        var po = s.collection;
        if (!po || po.id !== ev.id) { break; }
        delete po.failed[ev.itemId];
        break;
      }

      case 'marks-updated': {
        var m = s.collection;
        if (!m || m.id !== ev.id || !ev.marks) { break; }
        m.items.forEach(function (it) {
          var k = ev.marks[it.id];
          if (k === 'on-tv' || k === 'maybe-on-tv' || k === 'tickable') { it.mark = k; }
        });
        dropBlockedTicks(m);
        break;
      }

      case 'confirm-ready': {
        var cc = s.collection;
        if (s.screen !== 'collection' || !cc || cc.id !== ev.id || !cc.preparing) {
          fx.push({ type: 'cancel-batch' });
          break;
        }
        cc.preparing = false;
        cc.notice = null;
        var rows = (Array.isArray(ev.rows) ? ev.rows : []).map(function (r) {
          return { itemId: r.itemId, title: text(r.title, 200) || 'Untitled', mark: r.mark === 'maybe-on-tv' ? 'maybe-on-tv' : 'tickable' };
        });
        s.confirm = {
          id: cc.id,
          itemIds: rows.map(function (r) { return r.itemId; }),
          rows: rows,
          count: rows.length,
          approxMB: typeof ev.approxMB === 'number' ? ev.approxMB : null,
          maybeOnTv: rows.filter(function (r) { return r.mark === 'maybe-on-tv'; }).length,
          topRow: 0
        };
        go(s, 'confirm', at);
        break;
      }

      case 'confirm-refused': {
        var cr = s.collection;
        if (!cr || cr.id !== ev.id || !cr.preparing) { break; }
        cr.preparing = false;
        cr.notice = text(ev.reason) || 'These pictures cannot be added now.';
        break;
      }

      case 'progress': {
        var p = s.progress;
        if (s.screen !== 'progress' || !p) { break; }
        for (var i = 0; i < p.rows.length; i += 1) {
          if (p.rows[i].itemId === ev.itemId) {
            p.rows[i].state = typeof ev.state === 'string' ? ev.state : p.rows[i].state;
            p.rows[i].words = text(ev.words) || p.rows[i].words;
            if (ev.state === 'working') {
              p.topRow = clamp(topRowFor(i, p.topRow, LIST_ROWS, p.rows.length), 0, Math.max(0, p.rows.length - LIST_ROWS));
            }
            break;
          }
        }
        break;
      }

      case 'batch-done': {
        var pd = s.progress;
        if (!pd) { break; }
        pd.running = false;
        pd.stopping = false;
        pd.done = true;
        pd.line = text(ev.line) || 'Finished.';
        // restart the settle time, so a Back pressed to stop the batch (or pressed again while
        // stopping) cannot also leave the results before they can be read
        if (s.screen === 'progress') { go(s, 'progress', at); }
        break;
      }

      case 'check-row': {
        var ck = s.check;
        if (s.screen !== 'check' || !ck) { break; }
        var row = { id: String(ev.id), label: text(ev.label, 80), status: ['waiting', 'pass', 'fail', 'info'].indexOf(ev.status) !== -1 ? ev.status : 'info', detail: text(ev.detail, 200), advice: text(ev.advice, 200) || null };
        var found = false;
        for (var j = 0; j < ck.rows.length; j += 1) {
          if (ck.rows[j].id === row.id) { ck.rows[j] = row; found = true; break; }
        }
        if (!found) { ck.rows.push(row); }
        break;
      }

      case 'check-done':
        if (s.screen === 'check' && s.check) { s.check.running = false; }
        break;

      default:
        break;
    }
    return { state: s, effects: fx };
  }

  return Object.freeze({
    REMOTE_CODES: REMOTE_CODES,
    COLS: COLS,
    ROWS_ON_SCREEN: ROWS_ON_SCREEN,
    LIST_ROWS: LIST_ROWS,
    HOME_ROWS: HOME_ROWS,
    ARTIST_COLS: ARTIST_COLS,
    ARTIST_ROWS: ARTIST_ROWS,
    SETTLE_MS: SETTLE_MS,
    CONFIRM_SETTLE_MS: CONFIRM_SETTLE_MS,
    MAX_BATCH: MAX_BATCH,
    HOLD_TO_LOOK: HOLD_TO_LOOK,
    LETTERS: LETTERS,
    WORDS: WORDS,
    keyName: keyName,
    letterOf: letterOf,
    letterTable: letterTable,
    initial: initial,
    reduce: reduce,
    moveInGrid: moveInGrid,
    topRowFor: topRowFor,
    visibleIds: visibleIds,
    stripButtons: stripButtons
  });
}));
