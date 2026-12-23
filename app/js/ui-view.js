/*
 * Frame Art - draws the screen state into the page (global FrameUiView).
 *
 * render(doc, state, helpers) rebuilds the content of the element with id "app" from the state.
 * Every text goes in through textContent, never as markup. Pictures are shown only from blob:
 * addresses that main.js made from bytes fetched through the app's one net module, so the page
 * itself never reaches out to any website. Text that could hold an address, an id or a key is
 * cleaned before it is shown.
 *
 * Classic script: global FrameUiView on the TV, a CommonJS module under Node. Needs FrameConfig,
 * FramePicture (the fit is drawn with the very numbers the batch uses) and FrameUiState.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var picture = isNode ? require('./picture.js') : root.FramePicture;
  var uiState = isNode ? require('./ui-state.js') : root.FrameUiState;
  var api = factory(config, picture, uiState);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameUiView = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, FramePicture, FrameUiState) {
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

  var MAX = Object.freeze({ tile: 34, meta: 40, entry: 60, row: 64, lookTitle: 90, title: 100, detail: 110, words: 120, lookDetail: 140, line: 220 });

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

  // ------------------------------------------------------------------ the fit, as on the TV

  var TV_WIDTH = FrameConfig.LIMITS.tvWidth;
  var TV_HEIGHT = FrameConfig.LIMITS.tvHeight;
  // a border whose bars together are at most 1% of the screen's width (38 pixels) is said to fill it
  var THIN_BARS = Math.floor(TV_WIDTH / 100);

  function isSize(w, h) {
    return typeof w === 'number' && typeof h === 'number' && isFinite(w) && isFinite(h) && w >= 1 && h >= 1;
  }

  function round3(v) {
    var r = Math.round(v * 1000) / 1000;
    return r === 0 ? 0 : r;    // never -0
  }

  /*
   * fitView(item, size) -> { kind 'border'|'crop', words, crop null|{ width, height, left, top },
   * tooSmall }. Pure.
   * item: a screen item (fit, crop, fullWidth, fullHeight, expectedWidth); size: { width, height } of
   * the preview as main.js read it from its header, or null. The full picture's own size from the
   * list comes first. Else, when the item names an expected width (a Frame Crop picture-service
   * address names it) and the preview is in, the likely size is that width and the preview's shape,
   * and the words start with a note: probably too small, or enlarged and may look soft.
   * The window is FramePicture.planFit's own (the function the batch uses), so the part drawn is the
   * part sent. crop holds percentages of the 16:9 box for the picture placed inside it: the width and
   * height of the whole picture, and the left and top of its corner (planFit centres the window on
   * the crop point and then keeps it inside the picture, which a plain object-position would not).
   */
  function fitView(item, size) {
    var it = item || {};
    var w = null;
    var h = null;
    var fromList = false;
    var estimated = false;
    if (isSize(it.fullWidth, it.fullHeight)) {
      w = it.fullWidth;
      h = it.fullHeight;
      fromList = true;
    } else if (size && isSize(size.width, size.height)) {
      if (isSize(it.expectedWidth, 1)) {
        // the width the picture's address names, and the preview's shape: the likely full size
        w = it.expectedWidth;
        h = Math.round(it.expectedWidth * size.height / size.width);
        estimated = true;
      } else {
        w = size.width;
        h = size.height;
      }
    }
    if (w === null) {
      return it.fit === 'crop'
        ? { kind: 'crop', words: 'Cropped to fill the screen', crop: null, tooSmall: false }
        : { kind: 'border', words: 'Whole picture, black bars where needed', crop: null, tooSmall: false };
    }
    w = Math.floor(w);
    h = Math.floor(h);
    // isJpeg false: never 'pass', which looks the same as a border that fills the screen
    var p = FramePicture.planFit({ width: w, height: h }, { fit: it.fit, crop: it.crop, isJpeg: false });
    var dr = p.draw;
    var words;
    var crop = null;
    if (p.kind === 'crop') {
      crop = {
        width: round3(100 * w / dr.sw),
        height: round3(100 * h / dr.sh),
        left: round3(-100 * dr.sx / dr.sw),
        top: round3(-100 * dr.sy / dr.sh)
      };
      words = (dr.sw === w && dr.sh === h) ? 'Fills the screen' : 'Cropped to fill the screen';
    } else if ((TV_WIDTH - dr.dw) + (TV_HEIGHT - dr.dh) <= THIN_BARS) {
      words = 'Fills the screen';
    } else if (dr.dw < TV_WIDTH) {
      words = 'Whole picture, black bars at the sides';
    } else {
      words = 'Whole picture, black bars above and below';
    }
    // only the full picture's own size says whether it is too small (a preview's says nothing)
    var tooSmall = fromList && p.problem === 'too-small';
    if (tooSmall) { words += DOT + 'Too small for the TV: it would not be sent'; }
    if (estimated) {
      var note = null;
      if (p.problem === 'too-small') {
        note = 'Probably too small: it would not be sent';
      } else if (p.scale >= 1.05) {
        note = 'Enlarged ' + (Math.round(p.scale * 10) / 10).toFixed(1) + ' times: may look soft';
      }
      if (note) { words = note + DOT + words; }
    }
    return { kind: p.kind === 'crop' ? 'crop' : 'border', words: words, crop: crop, tooSmall: tooSmall };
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
    // the collections, then Read the lists again (when they came from the copy in the app), then
    // Check connection
    var readAgain = h.listsFrom === 'bundled' ? h.entries.length : -1;
    var total = h.entries.length + (readAgain === -1 ? 0 : 1) + 1;
    var start = windowStart(h.focus, total, HOME_ROWS);
    for (var i = start; i < Math.min(total, start + HOME_ROWS); i += 1) {
      var li;
      if (i < h.entries.length) {
        var e = h.entries[i];
        li = add(menu, el(doc, 'li', 'entry'));
        add(li, el(doc, 'span', 'title', cut(e.title, MAX.entry)));
        var sub = e.subtitle || '';
        // the real number once the collection has loaded, else the index's
        var loaded = h.loadedCounts ? h.loadedCounts[e.id] : undefined;
        var count = typeof loaded === 'number' ? loaded : e.count;
        if (e.kind === 'list' && typeof count === 'number') { sub = (sub ? sub + DOT : '') + plural(count, 'picture', 'pictures'); }
        if (sub) { add(li, el(doc, 'span', 'sub', cut(sub, MAX.entry))); }
      } else if (i === readAgain) {
        li = add(menu, el(doc, 'li', 'entry again-entry'));
        add(li, el(doc, 'span', 'title', 'Read the lists again'));
      } else {
        li = add(menu, el(doc, 'li', 'entry check-entry'));
        add(li, el(doc, 'span', 'title', 'Check connection'));
      }
      if (i === h.focus) { li.classList.add('focus'); }
    }
    // more rows than fit: say where they are, so Check connection is never out of sight without a word
    var above = start > 0;
    var below = start + HOME_ROWS < total;
    if (above && below) {
      add(box, el(doc, 'p', 'small more', 'More above and below: press Up or Down.'));
    } else if (below) {
      add(box, el(doc, 'p', 'small more', 'More below: press Down.'));
    } else if (above) {
      add(box, el(doc, 'p', 'small more', 'More above: press Up.'));
    }
    keysLine(doc, root, 'Arrows: move' + DOT + 'Enter: open' + DOT + 'Back: leave the app');
  }

  // The badge over a tile's picture, first match wins.
  function tileMark(it, ticked) {
    if (it.mark === 'on-tv') { return 'On the TV'; }
    if (ticked) { return TICK + ' Ticked'; }
    if (it.mark === 'maybe-on-tv') { return 'May be on the TV'; }
    return '';
  }

  function sizeFor(helpers, id) {
    return helpers && typeof helpers.previewSizeFor === 'function' ? helpers.previewSizeFor(id) : null;
  }

  // The picture inside its 16:9 box on black: whole (contain), or the crop window placed with
  // planFit's own numbers. The element is kept between renders, so every style is set each time.
  function placePicture(img, fv) {
    var crop = fv.kind === 'crop' ? fv.crop : null;
    img.className = 'preview ' + (fv.kind === 'crop' ? (crop ? 'fit-crop' : 'fit-cover') : 'fit-border');
    img.style.width = crop ? crop.width + '%' : '';
    img.style.height = crop ? crop.height + '%' : '';
    img.style.left = crop ? crop.left + '%' : '';
    img.style.top = crop ? crop.top + '%' : '';
  }

  function tickCount(c) {
    return c.items.filter(function (x) { return c.ticked[x.id] === true; }).length;
  }

  // The strip's buttons: their words, and the two lines about each under the grid.
  var BUTTON_WORDS = Object.freeze({ look: 'Look', top: 'Top', end: 'End', retry: 'Previews again' });
  var BUTTON_HELP = Object.freeze({
    add: 'Add the ticked pictures to My Photos. You confirm on the next screen.',
    look: 'See the picture you came from on the whole screen, as it will sit on the TV.',
    top: 'Go to the first picture.',
    end: 'Go to the last picture.',
    retry: 'Ask again for the previews on screen that could not be loaded.'
  });

  function buttonDetail(button, c) {
    if (button === 'add') { return tickCount(c) + ' ticked' + DOT + 'at most ' + FrameUiState.MAX_BATCH + ' in one go'; }
    // Frame Crop's go through the one-a-second gate; the lists' come at most two at a time
    if (button === 'retry') { return c.kind === 'framecrop' ? 'They come one at a time, a second apart.' : 'They come at most two at a time.'; }
    if (button === 'look' && FrameUiState.HOLD_TO_LOOK) { return 'Holding Enter on a picture does the same.'; }
    return '';
  }

  // The strip above the grid: Add (with how many are ticked, of the most in one go), Look, Top,
  // End, and Previews again while a preview on screen could not be loaded.
  function strip(doc, head, state) {
    var c = state.collection;
    var bar = add(head, el(doc, 'div', 'strip'));
    var onStrip = c.focus.area === 'strip';
    FrameUiState.stripButtons(c).forEach(function (b) {
      var cls = 'btn ' + b;
      var words = BUTTON_WORDS[b];
      if (b === 'add') {
        var n = tickCount(c);
        cls += n > 0 && state.status.link !== 'connecting' ? ' ready' : ' off';
        if (n >= FrameUiState.MAX_BATCH) { cls += ' full'; }
        words = 'Add' + DOT + n + ' of ' + FrameUiState.MAX_BATCH;
      }
      if (onStrip && c.focus.button === b) { cls += ' focus'; }
      add(bar, el(doc, 'div', cls, words));
    });
  }

  // The two lines under the grid: what to know first (a notice, the load's problem until the first
  // key), else the focused picture's full title, or what the focused button does; then the
  // picture's details (or the button's second line), and where it is.
  function focusLine(doc, box, state, helpers) {
    var c = state.collection;
    var button = c.focus.area === 'strip' ? c.focus.button : null;
    var index = button ? c.focus.from : c.focus.index;
    index = Math.max(0, Math.min(c.items.length - 1, index | 0));
    var it = c.items[index];
    var line = add(box, el(doc, 'div', 'focusline'));
    if (c.notice) {
      add(line, el(doc, 'p', 'notice', cut(c.notice, MAX.line)));
    } else if (c.problem && c.problemSeen !== true) {
      add(line, el(doc, 'p', 'notice problem', cut(c.problem, MAX.line)));
    } else if (button) {
      add(line, el(doc, 'p', 'ftitle', BUTTON_HELP[button] || ''));
    } else {
      add(line, el(doc, 'p', 'ftitle', cut(it.title, MAX.title)));
    }
    var detail = add(line, el(doc, 'div', 'fdetail'));
    if (button) {
      add(detail, el(doc, 'span', 'what', buttonDetail(button, c)));
    } else {
      var fit = fitView(it, sizeFor(helpers, it.id)).words;
      add(detail, el(doc, 'span', 'what', cut([it.artist, it.date, it.credit, fit].filter(Boolean).join(DOT), MAX.detail)));
    }
    if (state.status.link === 'down') {
      add(detail, el(doc, 'span', 'where problem', state.status.cause === 'no-art-service'
        ? 'The art service was not answering. Add tries again.'
        : 'The TV link was not working. Add tries again.'));
    } else {
      var rows = Math.max(1, Math.ceil(c.items.length / COLS));
      add(detail, el(doc, 'span', 'where', 'Row ' + (Math.floor(index / COLS) + 1) + ' of ' + rows + DOT + plural(c.items.length, 'picture', 'pictures')));
    }
  }

  function collection(doc, root, state, helpers, used) {
    var c = state.collection;
    var box = add(root, el(doc, 'div', 'screen collection'));
    var head = add(box, el(doc, 'div', 'head'));
    // the strip comes first, on the left, once there are pictures
    if (!c.loading && c.items.length > 0) { strip(doc, head, state); }
    add(head, el(doc, 'h2', null, cut(c.title, MAX.entry)));
    if (c.subtitle) { add(head, el(doc, 'span', 'sub', cut(c.subtitle, MAX.entry))); }
    var backTo = c.parent === 'artists' ? 'Back: artists' : 'Back: home';
    if (c.loading) {
      add(box, el(doc, 'p', 'notice', c.kind === 'framecrop' ? 'Reading the Frame Crop page' + ELLIPSIS : 'Loading the pictures' + ELLIPSIS));
      keysLine(doc, root, backTo);
      return;
    }
    if (c.items.length === 0) {
      // no pictures: no grid and no line under it, only the reason
      if (c.notice) {
        add(box, el(doc, 'p', 'notice', cut(c.notice, MAX.line)));
      } else {
        add(box, el(doc, 'p', 'notice problem', cut(c.problem || FrameUiState.WORDS.nothingLoaded, MAX.line)));
      }
      keysLine(doc, root, (c.problem ? 'Enter: try again' + DOT : '') + backTo);
      return;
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
        placePicture(img, fitView(it, sizeFor(helpers, it.id)));
        add(pic, img);
      } else {
        var pState = helpers && typeof helpers.previewStateFor === 'function' ? helpers.previewStateFor(it.id) : null;
        pic.classList.add('placeholder');
        add(pic, el(doc, 'span', null, pState === 'failed' ? 'No preview' : 'Loading' + ELLIPSIS));
      }
      add(tile, el(doc, 'div', 'mark', tileMark(it, ticked)));
      add(tile, el(doc, 'div', 'name', cut(it.title, MAX.tile)));
      add(tile, el(doc, 'div', 'meta', cut([it.date, it.artist].filter(Boolean).join(DOT), MAX.meta)));
    }
    focusLine(doc, box, state, helpers);
    // Add, Look, Top and End are in the strip above the grid (Add makes a fresh link each time, so it
    // works whenever the start-up read has ended)
    if (c.focus.area === 'strip') {
      keysLine(doc, root, 'Left and Right: choose' + DOT + 'Enter: press' + DOT + 'Down: back to the pictures' + DOT + backTo);
    } else {
      keysLine(doc, root, 'Enter: tick' + DOT + (FrameUiState.HOLD_TO_LOOK ? 'Hold Enter or ' : '') + 'Look: full screen' + DOT + 'Left or Up at the edge: Add' + DOT + backTo);
    }
  }

  /*
   * The look: one picture on the whole 1920 x 1080 page (16:9, the shape of the TV), fitted with the
   * same numbers as its tile, so the bars and the crop window are those the TV will show. The lines
   * at the bottom (title, details, where it is, the keys) are drawn unless they are hidden; then
   * nothing but the picture is on the page.
   */
  function look(doc, root, state, helpers, used) {
    var c = state.collection;
    var lk = state.look;
    var n = c.items.length;
    var index = Math.max(0, Math.min(n - 1, lk.index | 0));
    var it = c.items[index];
    var box = add(root, el(doc, 'div', 'look'));
    var pic = add(box, el(doc, 'div', 'pic'));
    var fv = fitView(it, sizeFor(helpers, it.id));
    var url = helpers && typeof helpers.previewUrlFor === 'function' ? helpers.previewUrlFor(it.id) : null;
    var img = pictureFor(doc, url, used);
    if (img) {
      placePicture(img, fv);
      add(pic, img);
    } else {
      var pState = helpers && typeof helpers.previewStateFor === 'function' ? helpers.previewStateFor(it.id) : null;
      // with one picture Left and Right cannot move, so only Back then Look asks again
      var failedWords = n === 1 ? 'No preview. Press Back, then Look, to ask again.' : 'No preview. Move away and back to ask again.';
      add(pic, el(doc, 'span', null, pState === 'failed' ? failedWords : 'Loading the preview' + ELLIPSIS));
    }
    if (lk.stripHidden) { return; }
    var info = add(box, el(doc, 'div', 'lookinfo'));
    add(info, el(doc, 'div', 'ltitle', cut(it.title, MAX.lookTitle)));
    add(info, el(doc, 'div', 'ldetail', cut([it.artist, it.date, it.credit, fv.words].filter(Boolean).join(DOT), MAX.lookDetail)));
    var line = add(info, el(doc, 'div', 'lstate'));
    var now = add(line, el(doc, 'span', 'now'));
    var where = [(index + 1) + ' of ' + n];
    var badge = tileMark(it, c.ticked[it.id] === true);
    if (badge) { where.push(badge); }
    add(now, el(doc, 'span', null, where.join(DOT) + (lk.notice ? DOT : '')));
    if (lk.notice) { add(now, el(doc, 'span', 'lnotice', cut(lk.notice, MAX.line))); }
    add(info, el(doc, 'div', 'keys', 'Left and Right: previous and next' + DOT + 'Enter: tick' + DOT + 'Down: hide these lines' + DOT + 'Back: the grid'));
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
      keysLine(doc, root, 'Enter: try again' + DOT + 'Back: home');
      return;
    }
    add(box, el(doc, 'p', 'small', 'Names are made from the website\'s page names. An artist\'s page is read when you open it.'));
    // one line only, so the screen still fits with the letter bar
    if (a.note) { add(box, el(doc, 'p', 'small note', cut(a.note, MAX.line))); }
    var n = a.rows.length;
    var onLetters = a.area === 'letters';
    // the letter bar: # then A to Z, letters with no names greyed (only for a long list in letter order)
    var table = FrameUiState.letterTable(a.rows);
    if (table.shown) {
      var bar = add(box, el(doc, 'div', 'letters'));
      FrameUiState.LETTERS.forEach(function (l) {
        var cell = add(bar, el(doc, 'div', 'letter', l));
        if (!Object.prototype.hasOwnProperty.call(table.first, l)) { cell.classList.add('empty'); }
        if (onLetters && a.letter === l) { cell.classList.add('focus'); }
      });
    }
    var first = a.topRow * ARTIST_COLS;
    var last = Math.min(n, (a.topRow + ARTIST_ROWS) * ARTIST_COLS);
    var grid = add(box, el(doc, 'ul', 'artist-grid'));
    for (var i = first; i < last; i += 1) {
      var li = add(grid, el(doc, 'li', 'artist', cut(a.rows[i].title, ARTIST_NAME_MAX)));
      if (i === a.focus && !onLetters) { li.classList.add('focus'); }
    }
    if (onLetters) {
      add(box, el(doc, 'p', 'small', cut('Letter ' + a.letter + ': ' + plural(table.count[a.letter] || 0, 'name', 'names') + '. Enter: jump to the first.', MAX.line)));
      keysLine(doc, root, 'Left and Right: choose a letter' + DOT + 'Enter: jump to it' + DOT + 'Down: back to the names' + DOT + 'Back: home');
      return;
    }
    if (n > ARTIST_COLS * ARTIST_ROWS) {
      add(box, el(doc, 'p', 'small', 'Showing ' + (first + 1) + ' to ' + last + ' of ' + n + '. Up and Down scroll.'));
    }
    keysLine(doc, root, 'Arrows: move' + DOT + 'Enter: open' + DOT + (table.shown ? 'Left or Up at the edge: letters' + DOT : '') + 'Back: home');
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

  // The Remote line on Check connection, from the key facts main.js keeps.
  function seenWords(v) {
    return v ? 'yes' : 'not seen yet';
  }

  function remoteLine(f) {
    var seen = seenWords;
    return 'Remote: Enter releases seen: ' + seen(f.enterUpSeen) + DOT + 'other key releases: ' + seen(f.anyUpSeen) +
      DOT + 'held keys marked by the TV: ' + seen(f.markedRepeats) + DOT + 'holds found: ' + (f.holdsByRepeat | 0) +
      ' by repeats, ' + (f.holdsByTimer | 0) + ' by the timer.';
  }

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
    // what the remote has been seen to do (read at the TV for the hold trial; there is no console)
    if (state.keyFacts) {
      add(box, el(doc, 'p', 'small remote', cut(remoteLine(state.keyFacts), MAX.line)));
    }
    keysLine(doc, root, ck.running ? 'Checking' + ELLIPSIS + DOT + 'Back: home' : 'Enter: check again' + DOT + 'Back: home');
  }

  /*
   * render(doc, state, helpers { previewUrlFor(itemId) -> 'blob:...'|null, previewStateFor(itemId)
   * -> 'loading'|'ok'|'failed'|null, previewSizeFor(itemId) -> { width, height }|null }) -> void
   */
  function render(doc, state, helpers) {
    var root = doc.getElementById('app');
    if (!root) { return; }
    clear(root);
    var used = {};
    // the look has the whole page: no top bar, no padding, its own keys line
    var looking = state.screen === 'look' && state.look && state.collection && state.collection.items.length > 0;
    root.className = looking ? 'look-mode' : '';
    if (looking) {
      look(doc, root, state, helpers, used);
      pruneImages(doc, used);
      return;
    }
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
    fitView: fitView,
    formatBytes: formatBytes,
    statusLine: statusLine,
    clean: clean,
    cut: cut
  });
}));
