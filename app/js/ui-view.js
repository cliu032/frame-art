/*
 * Frame Art - draws the screen state into the page (global FrameUiView).
 *
 * render(doc, state, helpers) rebuilds the content of the element with id "app" from the state.
 * Every text goes in through textContent, never as markup. Pictures are shown only from blob:
 * addresses that main.js made from bytes fetched through the app's one net module, so the page
 * itself never reaches out to any website. Text that could hold an address, an id or a key is
 * cleaned before it is shown.
 *
 * Classic script: global FrameUiView on the TV, a CommonJS module under Node. Needs FrameUiState.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var uiState = isNode ? require('./ui-state.js') : root.FrameUiState;
  var api = factory(uiState);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameUiView = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameUiState) {
  'use strict';

  var DOT = ' · ';
  var ELLIPSIS = '…';
  var TICK = '✓';
  var COLS = FrameUiState.COLS;
  var ROWS_ON_SCREEN = FrameUiState.ROWS_ON_SCREEN;
  var LIST_ROWS = FrameUiState.LIST_ROWS;
  var HOME_ROWS = FrameUiState.HOME_ROWS;
  var ARTIST_COLS = FrameUiState.ARTIST_COLS;
  var ARTIST_ROWS = FrameUiState.ARTIST_ROWS;
  var ARTIST_NAME_MAX = 30;

  var MAX = Object.freeze({ tile: 34, entry: 60, row: 64, words: 120, line: 220 });

  // Nothing that looks like an address, a long code or an id reaches the screen.
  function clean(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s()<>"']+/gi, 'an address')
      .replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, 'an address')
      .replace(/\b[0-9a-fA-F]{16,}\b/g, '(hidden)')
      .replace(/\bMY_[A-Za-z0-9_-]+/g, 'a picture')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Long text is cut with an ellipsis so it never runs off the screen.
  function cut(value, max) {
    var t = clean(value);
    if (t.length <= max) { return t; }
    return t.slice(0, max - 1).replace(/\s+$/, '') + ELLIPSIS;
  }

  function formatBytes(n) {
    if (typeof n !== 'number' || !isFinite(n) || n < 0) { return 'not known'; }
    if (n >= 1e9) { return 'about ' + (Math.round(n / 1e8) / 10) + ' GB'; }
    return 'about ' + Math.max(1, Math.round(n / 1e6)) + ' MB';
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  // ------------------------------------------------------------------ building blocks

  function el(doc, tag, cls, words) {
    var e = doc.createElement(tag);
    if (cls) { e.className = cls; }
    if (words !== undefined && words !== null) { e.textContent = words; }
    return e;
  }

  function add(parent, child) {
    parent.appendChild(child);
    return child;
  }

  function clear(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  // Picture elements are kept between renders (per page), so a preview is not decoded again on
  // every key press. Only blob: addresses are ever used.
  var imageCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function pictureFor(doc, url, used) {
    if (typeof url !== 'string' || url.indexOf('blob:') !== 0) { return null; }
    var cache = imageCache ? imageCache.get(doc) : null;
    if (!cache && imageCache) {
      cache = {};
      imageCache.set(doc, cache);
    }
    var img = cache ? cache[url] : null;
    if (!img) {
      img = doc.createElement('img');
      img.className = 'preview';
      img.setAttribute('alt', '');
      img.src = url;
      if (cache) { cache[url] = img; }
    }
    used[url] = true;
    return img;
  }

  function pruneImages(doc, used) {
    var cache = imageCache ? imageCache.get(doc) : null;
    if (!cache) { return; }
    Object.keys(cache).forEach(function (u) {
      if (!used[u]) { delete cache[u]; }
    });
  }

  // ------------------------------------------------------------------ the parts of the screen

  function statusLine(st) {
    if (st.link === 'connecting') { return 'Connecting to the TV' + ELLIPSIS; }
    if (st.link !== 'ok' && st.cause === 'no-art-service') { return FrameUiState.WORDS.noArtServiceStatus; }
    if (st.link !== 'ok') { return 'TV link: not working. Open Check connection.'; }
    var parts = ['TV link: working'];
    if (typeof st.myPhotos === 'number') { parts.push('My Photos: ' + plural(st.myPhotos, 'picture', 'pictures')); }
    if (typeof st.freeBytes === 'number') { parts.push('Free space: ' + formatBytes(st.freeBytes)); }
    return parts.join(DOT);
  }

  function top(doc, root, state) {
    var bar = add(root, el(doc, 'div', 'top'));
    add(bar, el(doc, 'div', 'brand', 'Frame Art'));
    add(bar, el(doc, 'div', 'status status-' + (state.status.link === 'ok' ? 'ok' : (state.status.link === 'connecting' ? 'connecting' : 'down')), statusLine(state.status)));
  }

  function keysLine(doc, root, words) {
    add(root, el(doc, 'div', 'keys', words));
  }

  function windowStart(focus, total, rows) {
    return Math.max(0, Math.min(focus - Math.floor(rows / 2), total - rows));
  }

  function home(doc, root, state) {
    var h = state.home;
    var box = add(root, el(doc, 'div', 'screen home'));
    add(box, el(doc, 'h2', null, 'Collections'));
    if (state.status.link === 'connecting' && state.status.slowConnect === true) {
      add(box, el(doc, 'p', 'small hint', FrameUiState.WORDS.allowOnTv));
    }
    // the last read's problem, in full (it may take two lines), whatever the link's state
    if (state.status.link !== 'connecting' && state.status.problem) {
      add(box, el(doc, 'p', 'small problem wrap', cut(state.status.problem, MAX.line)));
    }
    if (h.loading) {
      add(box, el(doc, 'p', 'small', 'Loading the collections' + ELLIPSIS));
    } else if (h.listsFrom === 'github') {
      add(box, el(doc, 'p', 'small', 'Lists from GitHub.'));
      // for example a collection of a kind this version does not know, left out
      if (h.listsProblem) { add(box, el(doc, 'p', 'small problem', cut(h.listsProblem, MAX.line))); }
    } else if (h.listsFrom === 'bundled') {
      add(box, el(doc, 'p', 'small', 'Lists from the copy in the app (GitHub could not be read).'));
    }
    if (state.status.record) {
      add(box, el(doc, 'p', 'small problem', cut(state.status.record, MAX.line)));
    }
    if (!h.loading && h.entries.length === 0) {
      add(box, el(doc, 'p', 'problem', 'No collections could be loaded.'));
    }
    var menu = add(box, el(doc, 'ul', 'menu'));
    var total = h.entries.length + 1;
    var start = windowStart(h.focus, total, HOME_ROWS);
    for (var i = start; i < Math.min(total, start + HOME_ROWS); i += 1) {
      var li;
      if (i < h.entries.length) {
        var e = h.entries[i];
        li = add(menu, el(doc, 'li', 'entry'));
        add(li, el(doc, 'span', 'title', cut(e.title, MAX.entry)));
        var sub = e.subtitle || '';
        if (e.kind === 'list' && typeof e.count === 'number') { sub = (sub ? sub + DOT : '') + plural(e.count, 'picture', 'pictures'); }
        if (sub) { add(li, el(doc, 'span', 'sub', cut(sub, MAX.entry))); }
      } else {
        li = add(menu, el(doc, 'li', 'entry check-entry'));
        add(li, el(doc, 'span', 'title', 'Check connection'));
      }
      if (i === h.focus) { li.classList.add('focus'); }
    }
    // more rows than fit: say so, so Check connection is never out of sight without a word
    if (start + HOME_ROWS < total) {
      add(box, el(doc, 'p', 'small more', 'More below: press Down.'));
    }
    keysLine(doc, root, 'Arrows: move' + DOT + 'Enter: open' + DOT + 'Back: leave the app');
  }

  function tileMark(it, ticked) {
    if (it.mark === 'on-tv') { return 'On the TV'; }
    if (ticked) { return TICK + ' Ticked'; }
    if (it.mark === 'maybe-on-tv') { return 'May be on the TV'; }
    return '';
  }

  function collection(doc, root, state, helpers, used) {
    var c = state.collection;
    var box = add(root, el(doc, 'div', 'screen collection'));
    var head = add(box, el(doc, 'div', 'head'));
    add(head, el(doc, 'h2', null, cut(c.title, MAX.entry)));
    if (c.subtitle) { add(head, el(doc, 'span', 'sub', cut(c.subtitle, MAX.entry))); }
    var backTo = c.parent === 'artists' ? 'Back: artists' : 'Back: home';
    if (c.loading) {
      add(box, el(doc, 'p', 'notice', c.kind === 'framecrop' ? 'Reading the Frame Crop page' + ELLIPSIS : 'Loading the pictures' + ELLIPSIS));
      keysLine(doc, root, backTo);
      return;
    }
    if (c.notice) {
      add(box, el(doc, 'p', 'notice', cut(c.notice, MAX.line)));
    } else if (c.problem) {
      add(box, el(doc, 'p', 'notice problem', cut(c.problem, MAX.line)));
    } else {
      add(box, el(doc, 'p', 'notice quiet', 'Enter ticks or unticks a picture.'));
    }
    var grid = add(box, el(doc, 'div', 'grid'));
    var first = c.topRow * COLS;
    var last = Math.min(c.items.length, first + ROWS_ON_SCREEN * COLS);
    for (var i = first; i < last; i += 1) {
      var it = c.items[i];
      var ticked = c.ticked[it.id] === true;
      var cls = 'tile';
      if (it.mark === 'on-tv') { cls += ' on-tv'; }
      if (it.mark === 'maybe-on-tv') { cls += ' maybe'; }
      if (ticked) { cls += ' ticked'; }
      if (c.focus.area === 'grid' && c.focus.index === i) { cls += ' focus'; }
      var tile = add(grid, el(doc, 'div', cls));
      var pic = add(tile, el(doc, 'div', 'pic'));
      var url = helpers && typeof helpers.previewUrlFor === 'function' ? helpers.previewUrlFor(it.id) : null;
      var img = pictureFor(doc, url, used);
      if (img) {
        add(pic, img);
      } else {
        var pState = helpers && typeof helpers.previewStateFor === 'function' ? helpers.previewStateFor(it.id) : null;
        pic.classList.add('placeholder');
        add(pic, el(doc, 'span', null, pState === 'failed' ? 'No preview' : 'Loading' + ELLIPSIS));
      }
      add(tile, el(doc, 'div', 'name', cut(it.title, MAX.tile)));
      add(tile, el(doc, 'div', 'mark', tileMark(it, ticked)));
    }
    var rows = Math.max(1, Math.ceil(c.items.length / COLS));
    var foot = add(box, el(doc, 'div', 'foot'));
    var n = c.items.filter(function (x) { return c.ticked[x.id] === true; }).length;
    // Add makes a fresh link each time, so it works whenever the start-up read has ended
    var addCls = 'add' + (n > 0 && state.status.link !== 'connecting' ? ' ready' : ' off') + (c.focus.area === 'add' ? ' focus' : '');
    add(foot, el(doc, 'div', addCls, n > 0 ? 'Add ' + plural(n, 'picture', 'pictures') : 'Add pictures'));
    if (state.status.link === 'down') {
      add(foot, el(doc, 'span', 'small problem', state.status.cause === 'no-art-service'
        ? 'The art service was not answering. Add tries again.'
        : 'The TV link was not working. Add tries again.'));
    } else if (c.items.length) {
      add(foot, el(doc, 'span', 'small', 'Row ' + (Math.floor((c.focus.area === 'add' ? c.items.length - 1 : c.focus.index) / COLS) + 1) + ' of ' + rows + DOT + plural(c.items.length, 'picture', 'pictures')));
    }
    keysLine(doc, root, 'Arrows: move' + DOT + 'Enter: tick' + DOT + 'Down from the last row: Add' + DOT + backTo);
  }

  // Frame Crop: all artists: the names from the website's site map, 3 across, 8 rows on screen.
  function artists(doc, root, state) {
    var a = state.artists;
    var box = add(root, el(doc, 'div', 'screen artists'));
    add(box, el(doc, 'h2', null, cut(a.title, MAX.entry)));
    if (a.loading) {
      add(box, el(doc, 'p', 'notice', 'Reading the Frame Crop site map' + ELLIPSIS));
      keysLine(doc, root, 'Back: home');
      return;
    }
    if (a.problem) {
      add(box, el(doc, 'p', 'notice problem', cut(a.problem, MAX.line)));
      keysLine(doc, root, 'Back: home');
      return;
    }
    add(box, el(doc, 'p', 'small', 'Names are made from the website\'s page names. An artist\'s page is read when you open it.'));
    if (a.note) { add(box, el(doc, 'p', 'small', cut(a.note, MAX.line))); }
    var n = a.rows.length;
    var first = a.topRow * ARTIST_COLS;
    var last = Math.min(n, (a.topRow + ARTIST_ROWS) * ARTIST_COLS);
    var grid = add(box, el(doc, 'ul', 'artist-grid'));
    for (var i = first; i < last; i += 1) {
      var li = add(grid, el(doc, 'li', 'artist', cut(a.rows[i].title, ARTIST_NAME_MAX)));
      if (i === a.focus) { li.classList.add('focus'); }
    }
    if (n > ARTIST_COLS * ARTIST_ROWS) {
      add(box, el(doc, 'p', 'small', 'Showing ' + (first + 1) + ' to ' + last + ' of ' + n + '. Up and Down scroll.'));
    }
    keysLine(doc, root, 'Arrows: move' + DOT + 'Enter: open' + DOT + 'Back: home');
  }

  function listRows(doc, box, rows, topRow, draw) {
    var list = add(box, el(doc, 'ul', 'rows'));
    var start = Math.max(0, Math.min(topRow, Math.max(0, rows.length - LIST_ROWS)));
    for (var i = start; i < Math.min(rows.length, start + LIST_ROWS); i += 1) {
      draw(add(list, el(doc, 'li', 'row')), rows[i], i);
    }
    if (rows.length > LIST_ROWS) {
      add(box, el(doc, 'p', 'small', 'Showing ' + (start + 1) + ' to ' + Math.min(rows.length, start + LIST_ROWS) + ' of ' + rows.length + '. Up and Down scroll.'));
    }
  }

  function confirm(doc, root, state) {
    var cf = state.confirm;
    var box = add(root, el(doc, 'div', 'screen confirm'));
    add(box, el(doc, 'h2', null, 'Add ' + (cf.count === 1 ? 'this picture' : 'these ' + cf.count + ' pictures') + ' to My Photos?'));
    listRows(doc, box, cf.rows, cf.topRow, function (li, r) {
      add(li, el(doc, 'span', 'title', cut(r.title, MAX.row)));
      if (r.mark === 'maybe-on-tv') { add(li, el(doc, 'span', 'words', 'may already be on the TV')); }
    });
    add(box, el(doc, 'p', 'big', typeof cf.approxMB === 'number' ? 'About ' + cf.approxMB + ' MB in all (an estimate).' : 'The size is not known yet.'));
    if (cf.maybeOnTv > 0) {
      add(box, el(doc, 'p', 'notice', cf.maybeOnTv + ' of these may already be on the TV.'));
    }
    keysLine(doc, root, 'Enter: add them' + DOT + 'Back: cancel');
  }

  function progress(doc, root, state) {
    var p = state.progress;
    var box = add(root, el(doc, 'div', 'screen progress'));
    add(box, el(doc, 'h2', null, p.done ? 'Finished' : 'Adding ' + plural(p.rows.length, 'picture', 'pictures') + ELLIPSIS));
    listRows(doc, box, p.rows, p.topRow, function (li, r) {
      li.classList.add('state-' + r.state);
      add(li, el(doc, 'span', 'title', cut(r.title, MAX.row)));
      add(li, el(doc, 'span', 'words', (r.state === 'added' ? TICK + ' ' : '') + cut(r.words, MAX.words)));
    });
    if (p.line) { add(box, el(doc, 'p', 'line', cut(p.line, MAX.line))); }
    keysLine(doc, root, p.done ? 'Enter or Back: back to the pictures' : (p.stopping ? 'Stopping' + ELLIPSIS : 'Back: stop after this picture'));
  }

  var STATUS_WORDS = Object.freeze({ waiting: 'Checking' + ELLIPSIS, pass: 'Works', fail: 'Problem', info: 'Note' });

  function check(doc, root, state) {
    var ck = state.check;
    var box = add(root, el(doc, 'div', 'screen check'));
    add(box, el(doc, 'h2', null, 'Check connection'));
    add(box, el(doc, 'p', 'small', 'These checks only read. Nothing is sent to the TV.'));
    listRows(doc, box, ck.rows, ck.topRow, function (li, r) {
      li.classList.add('check-' + r.status);
      add(li, el(doc, 'span', 'label', cut(r.label, 40)));
      add(li, el(doc, 'span', 'verdict', STATUS_WORDS[r.status] || 'Note'));
      add(li, el(doc, 'span', 'detail', cut(r.detail, 90)));
    });
    // what to do, in full, once (the detail column is too narrow for it)
    var advised = ck.rows.filter(function (r) { return typeof r.advice === 'string' && r.advice; })[0];
    if (advised) {
      add(box, el(doc, 'p', 'small problem wrap', cut(advised.advice, MAX.line)));
    }
    keysLine(doc, root, ck.running ? 'Checking' + ELLIPSIS + DOT + 'Back: home' : 'Enter: check again' + DOT + 'Back: home');
  }

  /*
   * render(doc, state, helpers { previewUrlFor(itemId) -> 'blob:...'|null, previewStateFor(itemId)
   * -> 'loading'|'ok'|'failed'|null }) -> void
   */
  function render(doc, state, helpers) {
    var root = doc.getElementById('app');
    if (!root) { return; }
    clear(root);
    var used = {};
    top(doc, root, state);
    switch (state.screen) {
      case 'artists': if (state.artists) { artists(doc, root, state); } break;
      case 'collection': if (state.collection) { collection(doc, root, state, helpers, used); } break;
      case 'confirm': if (state.confirm) { confirm(doc, root, state); } break;
      case 'progress': if (state.progress) { progress(doc, root, state); } break;
      case 'check': if (state.check) { check(doc, root, state); } break;
      default: home(doc, root, state); break;
    }
    pruneImages(doc, used);
  }

  return Object.freeze({
    render: render,
    formatBytes: formatBytes,
    statusLine: statusLine,
    clean: clean,
    cut: cut
  });
}));
