/*
 * Frame Art - the screens as a state machine (global FrameUiState).
 *
 * Pure functions only: no page, no timers, no network. reduce(state, event) returns a NEW state and
 * a list of effects for main.js to carry out; it never changes the state it was given.
 *
 * Screens: home, artists (Frame Crop: all artists, a list read live), collection, confirm,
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
  var SETTLE_MS = 400;
  // Enter on Confirm is ignored for this long after Confirm appears: the press that asked for
  // Confirm (on Add) must never also count as the press that adds.
  var CONFIRM_SETTLE_MS = 1000;
  var MAX_BATCH = FrameConfig.LIMITS.maxBatch;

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
   *    shorter; from the last row it leaves the grid ('down': the Add button below it);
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

  function initial(opts) {
    var o = opts || {};
    return {
      screen: 'home',
      settleMs: typeof o.settleMs === 'number' && o.settleMs >= 0 ? o.settleMs : SETTLE_MS,
      confirmSettleMs: typeof o.confirmSettleMs === 'number' && o.confirmSettleMs >= 0 ? o.confirmSettleMs : CONFIRM_SETTLE_MS,
      screenSince: null,
      status: { link: 'connecting', cause: null, myPhotos: null, freeBytes: null, problem: null, record: null, slowConnect: false },
      home: { entries: [], focus: 0, listsFrom: null, listsProblem: null, loading: true },
      artists: null,
      collection: null,
      ticksByCollection: {},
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

  function homeKey(s, key, at, fx) {
    var h = s.home;
    var last = h.entries.length;    // the row after the collections is Check connection
    if (key === 'up') {
      h.focus = clamp(h.focus - 1, 0, last);
    } else if (key === 'down') {
      h.focus = clamp(h.focus + 1, 0, last);
    } else if (key === 'enter') {
      if (h.focus < last) {
        var e = h.entries[h.focus];
        if (e.kind === 'framecrop-artists') {
          // the list of artists is read live from the website's site map, each time
          s.artists = { id: e.id, title: e.title, loading: true, problem: null, note: null, rows: [], focus: 0, memoCol: 0, topRow: 0 };
          go(s, 'artists', at);
          fx.push({ type: 'load-artists', id: e.id });
          return;
        }
        openCollectionScreen(s, { id: e.id, title: e.title, subtitle: e.subtitle, kind: e.kind, parent: null }, at, fx);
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
      loading: true, preparing: false, problem: null, from: null,
      items: [], ticked: copy(saved),
      focus: { area: 'grid', index: 0, memoCol: 0 }, topRow: 0, notice: null
    };
    go(s, 'collection', at);
    fx.push({ type: 'open-collection', id: e.id });
  }

  function leaveCollection(s, at, fx) {
    var c = s.collection;
    s.ticksByCollection[c.id] = copy(c.ticked);
    s.collection = null;
    // back to the artists list (same name, same scroll) when it was opened from there
    go(s, c.parent === 'artists' && s.artists ? 'artists' : 'home', at);
    fx.push({ type: 'release-previews', id: c.id });
  }

  function artistsKey(s, key, at, fx) {
    var a = s.artists;
    if (key === 'back') {
      // the list is dropped; it is read again when the entry is opened again
      s.artists = null;
      go(s, 'home', at);
      fx.push({ type: 'release-artists' });
      return;
    }
    var n = a.rows.length;
    if (a.loading || n === 0) { return; }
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
      openCollectionScreen(s, { id: row.id, title: row.title, subtitle: ARTIST_SUBTITLE, kind: 'framecrop', parent: 'artists' }, at, fx);
    }
  }

  function collectionKey(s, key, at, fx) {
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
    var n = c.items.length;
    if (c.focus.area === 'add') {
      if (key === 'up' && n > 0) {
        var lastRow = Math.floor((n - 1) / COLS);
        var memo = c.focus.memoCol;
        c.focus = { area: 'grid', index: Math.min(lastRow * COLS + memo, n - 1), memoCol: memo };
        moveView(c, fx);
      } else if (key === 'enter') {
        pressAdd(s, fx);
      }
      return;
    }
    if (key === 'left' || key === 'right' || key === 'up' || key === 'down') {
      if (n === 0) { return; }
      var r = moveInGrid(c.focus.index, n, COLS, key, c.focus.memoCol);
      if (r.leave === 'down') {
        c.focus = { area: 'add', index: c.focus.index, memoCol: r.memoCol };
      } else {
        c.focus = { area: 'grid', index: r.index, memoCol: r.memoCol };
        moveView(c, fx);
      }
      return;
    }
    if (key === 'enter' && n > 0) {
      var it = c.items[c.focus.index];
      if (it.mark === 'on-tv') {
        c.notice = WORDS.alreadyOnTv;
      } else if (c.ticked[it.id]) {
        delete c.ticked[it.id];
      } else if (tickedIds(c).length >= MAX_BATCH) {
        c.notice = WORDS.tooMany;
      } else {
        c.ticked[it.id] = true;
        if (it.mark === 'maybe-on-tv') { c.notice = WORDS.mayBeOnTv; }
      }
    }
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
    // On Confirm, Enter waits longer still (at least CONFIRM_SETTLE_MS unless set otherwise).
    if (s.screen === 'confirm' && key === 'enter' && typeof ev.at === 'number' && typeof s.screenSince === 'number' &&
        ev.at - s.screenSince < Math.max(s.settleMs, typeof s.confirmSettleMs === 'number' ? s.confirmSettleMs : CONFIRM_SETTLE_MS)) {
      return false;
    }
    var at = ev.at;
    switch (s.screen) {
      case 'home': homeKey(s, key, at, fx); break;
      case 'artists': artistsKey(s, key, at, fx); break;
      case 'collection': collectionKey(s, key, at, fx); break;
      case 'confirm': confirmKey(s, key, at, fx, repeat); break;
      case 'progress': progressKey(s, key, at, fx); break;
      case 'check': checkKey(s, key, at, fx); break;
      default: break;
    }
    return true;
  }

  // ------------------------------------------------------------------ events from main.js

  function itemsFrom(list) {
    return (Array.isArray(list) ? list : []).filter(function (it) {
      return it && typeof it.id === 'string' && it.id;
    }).map(function (it) {
      var mark = (it.mark === 'on-tv' || it.mark === 'maybe-on-tv') ? it.mark : 'tickable';
      return { id: it.id, title: text(it.title, 200) || 'Untitled', artist: it.artist ? text(it.artist, 200) : null, mark: mark };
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

      case 'index-loaded':
        s.home.entries = (Array.isArray(ev.entries) ? ev.entries : []).filter(function (e) {
          return e && typeof e.id === 'string';
        }).map(function (e) {
          return { id: e.id, title: text(e.title, 120) || e.id, subtitle: text(e.subtitle, 120), kind: (e.kind === 'framecrop' || e.kind === 'framecrop-artists') ? e.kind : 'list', count: typeof e.count === 'number' ? e.count : null };
        });
        s.home.listsFrom = ev.from === 'github' ? 'github' : 'bundled';
        s.home.listsProblem = ev.problem ? text(ev.problem) : null;
        s.home.loading = false;
        s.home.focus = clamp(s.home.focus, 0, s.home.entries.length);
        break;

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
          return { id: r.id, title: text(r.title, 120) || r.id };
        });
        al.loading = false;
        al.problem = ev.problem ? text(ev.problem) : (al.rows.length ? null : 'The Frame Crop site map lists no artist pages.');
        al.note = ev.note ? text(ev.note) : null;
        al.focus = 0;
        al.memoCol = 0;
        al.topRow = 0;
        break;
      }

      case 'collection-loaded': {
        var c = s.collection;
        if (s.screen !== 'collection' || !c || c.id !== ev.id || !c.loading) { break; }
        c.items = itemsFrom(ev.items);
        c.loading = false;
        c.problem = ev.problem ? text(ev.problem) : (c.items.length ? null : WORDS.nothingLoaded);
        c.from = ev.from || null;
        dropBlockedTicks(c);
        c.focus = { area: 'grid', index: 0, memoCol: 0 };
        c.topRow = 0;
        if (c.items.length) { fx.push({ type: 'load-previews', id: c.id, itemIds: visibleIds(c) }); }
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
    WORDS: WORDS,
    keyName: keyName,
    initial: initial,
    reduce: reduce,
    moveInGrid: moveInGrid,
    topRowFor: topRowFor,
    visibleIds: visibleIds
  });
}));
