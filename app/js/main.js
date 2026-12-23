/*
 * Frame Art - the wiring (global FrameMain).
 *
 * It joins the parts: what the app learns about the TV (FrameEnv), the one net module (FrameNet),
 * the art service link (FrameArtService), the record of sent pictures (FrameRecord, with the
 * bundled seed merged once), the collections (FrameSources), the picture work (FramePicture through
 * FrameBatch, with FrameCanvas), the read-only checks (FrameChecks), the screen state machine
 * (FrameUiState) and the drawing (FrameUiView). It reads the remote's keys and carries out the
 * effects the state machine asks for. Nothing else.
 *
 * Frame Crop: all artists: its list is read from the website's public site map each time its screen
 * is opened, kept in memory only while that screen (or an artist opened from it) is open, and
 * dropped on Back to Home.
 *
 * Adding pictures happens in one place only: confirmBatch(), run for the 'confirm-batch' effect,
 * which the state machine makes only for a fresh Enter on the Confirm screen. There the batch is
 * made from exactly the pictures that screen listed (this makes the batch latch), confirmed and
 * run. Nothing is ever retried by itself.
 *
 * Links to the TV are short, and the keeper (FrameArtService.keeper) owns them all: the start-up
 * read, Add (making the Confirm list), one confirmed batch, and Check connection each get a fresh
 * link, one at a time, closed cleanly as soon as that job is done. No link is open while the app is
 * idle. When the page is hidden or goes away, a read in progress is stopped and its link closed at
 * once; a picture that is being sent is never cut: the batch stops after it, and then the link
 * closes. Back on Home closes the link before the app leaves. A start-up read always ends, with a
 * plain line on Home, within TIMEOUTS.startWatchMs.
 *
 * Classic script: global FrameMain on the TV (it starts itself once the page is ready), a CommonJS
 * module under Node for the tests.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var parts = isNode ? {
    FrameConfig: require('./config.js'),
    FrameNet: require('./net.js'),
    FrameEnv: require('./env.js'),
    FrameArtService: require('./artservice.js'),
    FrameRecord: require('./record.js'),
    FramePicture: require('./picture.js'),
    FrameCanvas: require('./canvas.js'),
    FrameBatch: require('./batch.js'),
    FrameChecks: require('./checks.js'),
    FrameSources: require('./sources.js'),
    FrameUiState: require('./ui-state.js'),
    FrameUiView: require('./ui-view.js')
  } : {
    FrameConfig: root.FrameConfig,
    FrameNet: root.FrameNet,
    FrameEnv: root.FrameEnv,
    FrameArtService: root.FrameArtService,
    FrameRecord: root.FrameRecord,
    FramePicture: root.FramePicture,
    FrameCanvas: root.FrameCanvas,
    FrameBatch: root.FrameBatch,
    FrameChecks: root.FrameChecks,
    FrameSources: root.FrameSources,
    FrameUiState: root.FrameUiState,
    FrameUiView: root.FrameUiView
  };
  var api = factory(parts);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameMain = api;
    var doc = root.document;
    if (doc && typeof doc.addEventListener === 'function') {
      if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', function () { api.boot(root); });
      } else {
        api.boot(root);
      }
    }
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (P) {
  'use strict';

  var FrameConfig = P.FrameConfig;
  var FrameNet = P.FrameNet;
  var FrameEnv = P.FrameEnv;
  var FrameArtService = P.FrameArtService;
  var FrameRecord = P.FrameRecord;
  var FramePicture = P.FramePicture;
  var FrameCanvas = P.FrameCanvas;
  var FrameBatch = P.FrameBatch;
  var FrameChecks = P.FrameChecks;
  var FrameSources = P.FrameSources;
  var FrameUiState = P.FrameUiState;
  var FrameUiView = P.FrameUiView;

  var PREVIEWS_AT_ONCE = 2;
  // A key that went down and has not come up again counts as held for this long (in case the TV
  // does not mark its auto-repeats), and a key-down this soon after the same key's last event is
  // part of the same burst (in case the TV sends an up and a down for each auto-repeat).
  var HELD_MS = 1500;
  var BURST_MS = 150;
  // Enter held this long is a hold (FrameUiState.HOLD_TO_LOOK), found only by repeats no more than
  // REPEAT_GAP_MS apart, or by a timer once the remote has shown it sends Enter's key-up.
  var HOLD_MS = 800;
  var REPEAT_GAP_MS = 700;

  function words(e, fallback) {
    return (e && typeof e.message === 'string' && e.message) ? e.message : fallback;
  }

  // A reason as the middle of a sentence: a first capital made small unless the word is all
  // capitals (for example "TV").
  function lowerFirst(text) {
    var s = String(text);
    return /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
  }

  /*
   * createApp(deps) -> { start, keyDown, keyUp, dispatch, getState, effectsLog, stop (-> Promise),
   *   pageHidden, pageShown, artistsHeld (tests) }
   * deps: { document?, WebSocket, fetch, AbortController?, setTimeout, clearTimeout, now?, store, seed,
   *   bundled, canvas, startWorker, probe? () => Promise<env result>, g? (for FrameEnv.probe),
   *   subtle?, URL, Blob, exit?, artUrl? (tests: the fake TV), timeouts? (art service),
   *   limits? (batch), settleMs?, holdMs? (tests) }
   */
  function createApp(deps) {
    var d = deps || {};
    var setT = d.setTimeout || setTimeout;
    var clearT = d.clearTimeout || clearTimeout;
    var now = typeof d.now === 'function' ? d.now : function () { return Date.now(); };
    var net = FrameNet.create({ fetch: d.fetch, setTimeout: setT, clearTimeout: clearT, AbortController: d.AbortController });
    var store = d.store;

    var state = FrameUiState.initial({ settleMs: d.settleMs, confirmSettleMs: d.confirmSettleMs });
    var effectsLog = [];
    var env = null;
    var record = null;
    // The bookkeeping of unclear uploads, given to every link this app opens, so a late
    // confirmation on a later link is never credited to the wrong picture (see
    // FrameArtService.newBook).
    var uploadBook = FrameArtService.newBook();
    var connectHintTimer = null;
    var startWatch = null;        // the start-up read's watchdog
    var startPending = false;     // the start-up read was stopped while the page was hidden
    var pageIsHidden = false;
    var hides = 0;                // how often the page was hidden (a read made across a hide is not trusted)
    var readyPromise = null;
    var indexById = {};
    var current = null;           // the open collection: { id, items, byId }
    // Frame Crop: all artists, in memory only while its screen (or an artist opened from it) is
    // open: { byId } of the entries the site map reader made
    var artists = null;
    var artistsGen = 0;
    var openGen = 0;
    var pv = newPreviews();
    var confirmItems = null;      // the pictures on the Confirm screen, in its order
    var runningBatch = null;
    var batchStopBy = null;       // what stopped the running batch first: 'back' or 'hidden'
    var batchLinkClosedByApp = false; // the app itself closed the running batch's link (Back or hidden)
    var checksGen = 0;
    var stopped = false;
    var held = {};                // per key code: { at: last key-down time, released: a key-up came since }
    var lastEvent = {};           // per key code: the time of its last key-down or key-up
    var holdMs = typeof d.holdMs === 'number' && d.holdMs > 0 ? d.holdMs : HOLD_MS;
    // the Enter press a hold may belong to: { code, at, lastAt, done, timer, chainBroken }
    var enterPress = null;
    // what the remote has been seen to do in this run (shown on Check connection)
    var keyFacts = { enterUpSeen: false, anyUpSeen: false, markedRepeats: false, holdsByRepeat: 0, holdsByTimer: 0 };

    // map: per picture { state 'loading'|'ok'|'failed', url, width, height }; reported: the pictures
    // whose failure the screen was told of (so it is told again only when one of them arrives)
    function newPreviews() {
      return { map: {}, wanted: [], inFlight: 0, reported: {} };
    }

    // ---------------------------------------------------------------- state and drawing

    function render() {
      if (!d.document) { return; }
      try {
        FrameUiView.render(d.document, state, {
          previewUrlFor: function (id) { var p = pv.map[id]; return p && p.state === 'ok' ? p.url : null; },
          previewStateFor: function (id) { var p = pv.map[id]; return p ? p.state : null; },
          previewSizeFor: function (id) {
            var p = pv.map[id];
            return p && p.state === 'ok' && typeof p.width === 'number' && typeof p.height === 'number' ? { width: p.width, height: p.height } : null;
          }
        });
      } catch (e) {
        // drawing must never stop the app
      }
    }

    function dispatch(event) {
      if (stopped) { return; }
      var ev = Object.assign({}, event);
      if (typeof ev.at !== 'number') { ev.at = now(); }
      var out = FrameUiState.reduce(state, ev);
      state = out.state;
      render();
      out.effects.forEach(run);
    }

    // ---------------------------------------------------------------- keys

    // Only the arrows, Enter and Back are read (FrameUiState.keyName); every other key is left alone.
    // A press counts as new only when the key came up in between: a key-down while the key is
    // still down (for up to HELD_MS), or within BURST_MS of that key's last down or up, is a repeat,
    // whether or not the TV marks it so. A repeated Enter or Back is never acted on.
    function keyDown(code, repeat) {
      var key = FrameUiState.keyName(code);
      if (!key) { return false; }
      var t = now();
      var h = held[code];
      var last = lastEvent[code];
      var isRepeat = repeat === true ||
        Boolean(h && !h.released && t - h.at < HELD_MS) ||
        (typeof last === 'number' && t - last < BURST_MS);
      if (repeat === true) { keyFacts.markedRepeats = true; }
      held[code] = { at: t, released: false };
      lastEvent[code] = t;
      var fresh = key === 'enter' && !isRepeat;
      if (fresh) { clearEnterPress(); }
      dispatch({ type: 'key', key: key, repeat: isRepeat, at: t });
      if (key === 'enter' && FrameUiState.HOLD_TO_LOOK && !stopped) {
        if (fresh) {
          startEnterPress(code, t);
        } else {
          enterRepeat(t);
        }
      }
      return true;
    }

    function keyUp(code) {
      var key = FrameUiState.keyName(code);
      if (!key) { return; }
      lastEvent[code] = now();
      keyFacts.anyUpSeen = true;
      if (key === 'enter') {
        if (held[code] && !held[code].released) { keyFacts.enterUpSeen = true; }
        // the timer is for a key that stays down; on a TV that sends an up and a down for each
        // auto-repeat, the repeats rule carries on
        if (enterPress && enterPress.timer !== null) { clearT(enterPress.timer); enterPress.timer = null; }
      }
      if (held[code]) { held[code].released = true; }
    }

    // ---------------------------------------------------------------- holding Enter
    //
    // A short press ticks on key-down, as always. A hold is found only on positive evidence: Enter
    // repeats no more than REPEAT_GAP_MS apart reaching holdMs after the press, or (only once an
    // Enter key-up has been seen in this run, so a TV that never sends one never has every press
    // taken for a hold) the key still down when holdMs has passed. Once per press.

    function clearEnterPress() {
      if (enterPress && enterPress.timer !== null) { clearT(enterPress.timer); }
      enterPress = null;
    }

    function startEnterPress(code, t) {
      var p = { code: code, at: t, lastAt: t, done: false, timer: null, chainBroken: false };
      enterPress = p;
      if (keyFacts.enterUpSeen) {
        p.timer = setT(function () {
          p.timer = null;
          var h = held[p.code];
          if (enterPress === p && !p.done && h && !h.released) { enterHeld(p, 'timer'); }
        }, holdMs);
      }
    }

    function enterRepeat(t) {
      var p = enterPress;
      if (!p || p.done || p.chainBroken) { return; }
      if (t - p.lastAt > REPEAT_GAP_MS) {
        // the chain is broken: the repeats rule finds no hold. A timer (set only once an Enter
        // key-up has been seen) still decides by the key itself: held when it is still down.
        if (p.timer !== null) { p.chainBroken = true; return; }
        p.done = true;
        return;
      }
      p.lastAt = t;
      if (t - p.at >= holdMs) { enterHeld(p, 'repeat'); }
    }

    function enterHeld(p, by) {
      if (stopped) { return; }
      p.done = true;
      if (p.timer !== null) { clearT(p.timer); p.timer = null; }
      if (by === 'timer') { keyFacts.holdsByTimer += 1; } else { keyFacts.holdsByRepeat += 1; }
      dispatch({ type: 'enter-held', pressAt: p.at });
    }

    // ---------------------------------------------------------------- the TV link and the record

    function ready() {
      if (!readyPromise) {
        var probing = typeof d.probe === 'function'
          ? Promise.resolve().then(function () { return d.probe(); })
          : FrameEnv.probe(d.g || {}, { setTimeout: setT, clearTimeout: clearT });
        readyPromise = Promise.all([
          probing.then(undefined, function () { return { ownIp: null, rawSocket: {}, facts: {}, lines: [] }; }),
          FrameRecord.load(store, d.seed || null)
        ]).then(function (both) {
          env = both[0] || { ownIp: null };
          record = both[1];
          dispatch({ type: 'status', record: record.problem || null });
        });
      }
      return readyPromise;
    }

    function timeoutOf(name) {
      return (d.timeouts && typeof d.timeouts[name] === 'number') ? d.timeouts[name] : FrameConfig.TIMEOUTS[name];
    }

    // THE ONE OWNER OF LINKS TO THE TV: each job gets a fresh link, one job at a time, and the link
    // is closed cleanly before the job ends. A job stopped before its link is made makes none.
    var keeper = FrameArtService.keeper({
      open: function (control) {
        return ready().then(function () {
          if (control && control.stopped) { throw FrameConfig.frameError('stopped', 'Stopped.'); }
          return FrameArtService.connect({
            WebSocket: d.WebSocket,
            setTimeout: setT,
            clearTimeout: clearT,
            url: d.artUrl,
            timeouts: d.timeouts,
            ownIp: env.ownIp,
            startWorker: d.startWorker,
            book: uploadBook,
            control: control
          });
        });
      }
    });

    function linkDown(e) {
      dispatch({ type: 'status', link: 'down', cause: (e && e.code) || null, myPhotos: null, freeBytes: null, problem: words(e, 'The TV link could not be opened.') });
    }

    // On one link: the TV's list (the record is checked against it and saved), then the free space.
    function homeRead(s) {
      return s.contentList().then(function (list) {
        record.reconcile(list.ids);
        return record.save().then(function () { return list; });
      }).then(function (list) {
        return s.freeSpace().then(function (fs) { return { list: list, fs: fs }; });
      });
    }

    function applyHomeRead(r) {
      dispatch({ type: 'status', link: 'ok', cause: null, myPhotos: r.list.myPhotosCount, freeBytes: r.fs ? r.fs.availableBytes : null, problem: null, record: record.problem || null });
      refreshMarks(current ? current.id : null);
    }

    // The start-up read, on its own short link. While it runs, Home says (after a few seconds) how
    // to allow the app, in case the TV asks; the hint goes when the read ends. A watchdog makes
    // sure it always ends with a plain line.
    function connectAtStart() {
      startPending = false;
      if (connectHintTimer !== null) { clearT(connectHintTimer); }
      // each run has its own hint timer: a late end of an earlier run never clears this one
      var hint = setT(function () {
        if (connectHintTimer === hint) { connectHintTimer = null; }
        dispatch({ type: 'connect-slow' });
      }, Math.max(0, timeoutOf('connectHintMs')));
      connectHintTimer = hint;
      var watchFired = false;
      if (startWatch !== null) { clearT(startWatch); }
      var watch = setT(function () {
        if (startWatch === watch) { startWatch = null; }
        if (state.status.link === 'connecting') {
          watchFired = true;
          keeper.stop('start');
          linkDown(FrameConfig.frameError('timeout', 'The TV did not answer in time.'));
        }
      }, Math.max(0, timeoutOf('startWatchMs')));
      startWatch = watch;
      var done = function () {
        clearT(hint);
        if (connectHintTimer === hint) { connectHintTimer = null; }
        clearT(watch);
        if (startWatch === watch) { startWatch = null; }
      };
      return keeper.use('start', homeRead).then(function (r) {
        done();
        // also after the watchdog: a good read is the truth
        applyHomeRead(r);
      }, function (e) {
        done();
        var code = e && e.code;
        if (code === 'stopped') {
          if (watchFired || stopped) { return; }
          if (!pageIsHidden) {
            // the page is visible again already: read again now
            connectAtStart();
          } else {
            startPending = true;    // read again when the page is shown
          }
          return;
        }
        if (watchFired) { return; }
        if (code === 'tv-error' || code === 'bad-reply') {
          // the art service is there, it only did not give a usable list
          dispatch({ type: 'status', link: 'ok', cause: null, myPhotos: null, problem: words(e, 'The TV\'s list of pictures could not be read.') });
          return;
        }
        linkDown(e);
      });
    }

    // ---------------------------------------------------------------- collections and previews

    function loadIndex() {
      return FrameSources.loadIndex({ net: net, bundled: d.bundled }).then(function (r) {
        indexById = {};
        var list = (r.index && Array.isArray(r.index.collections)) ? r.index.collections : [];
        list.forEach(function (e) { indexById[e.id] = e; });
        dispatch({ type: 'index-loaded', entries: list, from: r.from, problem: r.problem });
      });
    }

    function markOf(item) {
      try {
        return record ? record.itemState(item) : 'tickable';
      } catch (e) {
        return 'tickable';
      }
    }

    // Frame Crop: all artists: the website's site map, read live (one request, through the net
    // module's slow Frame Crop gate). An answer for a screen that was left since is dropped.
    function loadArtists(id) {
      var gen = ++artistsGen;
      return FrameSources.loadArtists({ net: net }).then(function (r) {
        if (gen !== artistsGen) { return; }
        var byId = {};
        r.entries.forEach(function (e) { byId[e.id] = e; });
        artists = { byId: byId };
        dispatch({
          type: 'artists-loaded',
          id: id,
          rows: r.entries.map(function (e) { return { id: e.id, title: e.title }; }),
          problem: r.problem,
          note: r.note
        });
      });
    }

    function releaseArtists() {
      artists = null;
      artistsGen += 1;
    }

    function openCollection(id) {
      var gen = ++openGen;
      // an id from the artists screen opens only an entry the site map reader made
      var entry = indexById[id] || (artists && artists.byId[id]) || null;
      return ready().then(function () {
        if (!entry) {
          return { collection: { id: id }, items: [], from: null, problem: 'This collection is not known.' };
        }
        return FrameSources.loadCollection(entry, { net: net, bundled: d.bundled });
      }).then(function (r) {
        if (gen !== openGen) { return; }
        var byId = {};
        r.items.forEach(function (it) { byId[it.id] = it; });
        current = { id: id, items: r.items, byId: byId };
        dispatch({
          type: 'collection-loaded',
          id: id,
          from: r.from,
          problem: r.problem,
          items: r.items.map(function (it) {
            return { id: it.id, title: it.title, artist: it.artist, date: it.date, credit: it.credit, fit: it.fit, crop: it.crop, fullWidth: it.fullWidth, fullHeight: it.fullHeight, expectedWidth: it.expectedWidth, mark: markOf(it) };
          })
        });
      });
    }

    function refreshMarks(id) {
      if (!current || current.id !== id) { return; }
      var marks = {};
      current.items.forEach(function (it) { marks[it.id] = markOf(it); });
      dispatch({ type: 'marks-updated', id: id, marks: marks });
    }

    function wantPreviews(id, ids) {
      if (!current || current.id !== id) { return; }
      pv.wanted = ids.slice();
      pumpPreviews();
    }

    // At most two previews at a time, the rows on screen first. Every preview goes through the one
    // net module (and so through its Frame Crop gate: one at a time, a second apart).
    function pumpPreviews() {
      var mine = pv;
      while (mine.inFlight < PREVIEWS_AT_ONCE) {
        var next = null;
        for (var i = 0; i < mine.wanted.length; i += 1) {
          if (!mine.map[mine.wanted[i]]) { next = mine.wanted[i]; break; }
        }
        if (next === null) { return; }
        startPreview(mine, next);
      }
    }

    function startPreview(mine, id) {
      var item = current && current.byId[id];
      if (!item) {
        mine.map[id] = { state: 'failed', url: null };
        return;
      }
      mine.map[id] = { state: 'loading', url: null };
      mine.inFlight += 1;
      net.getBytes(item.previewUrl, { purpose: FrameSources.previewPurpose(item) }).then(function (r) {
        // previews are JPEG files only (the host rules allow nothing else)
        var url = d.URL.createObjectURL(new d.Blob([r.bytes], { type: 'image/jpeg' }));
        if (mine !== pv) {
          d.URL.revokeObjectURL(url);
          return;
        }
        // its size from the header, as the page shows it (turned for orientations 5 to 8), so the
        // tile can draw the fit when the list gives no full size
        var info = FramePicture.jpegInfo(r.bytes);
        var turned = info.isJpeg && info.orientation >= 5 && info.orientation <= 8;
        mine.map[id] = {
          state: 'ok',
          url: url,
          width: info.isJpeg ? (turned ? info.height : info.width) : null,
          height: info.isJpeg ? (turned ? info.width : info.height) : null
        };
        if (mine.reported[id] && current) {
          // asked again after it had failed, and here now: Previews again goes
          delete mine.reported[id];
          dispatch({ type: 'preview-ok', id: current.id, itemId: id });
        }
      }).then(undefined, function () {
        if (mine !== pv) { return; }
        mine.map[id] = { state: 'failed', url: null };
        if (current) {
          // the screen offers Previews again; nothing is asked again without that press
          mine.reported[id] = true;
          dispatch({ type: 'preview-failed', id: current.id, itemId: id });
        }
      }).then(function () {
        if (mine !== pv) { return; }
        mine.inFlight -= 1;
        render();
        pumpPreviews();
      });
    }

    // Previews again (the owner's press): the failed previews on screen are asked once more, through
    // the same queue, so at most two at a time and Frame Crop's through its gate, a second apart.
    function retryPreviews(effect) {
      if (!current || current.id !== effect.id) { return; }
      (effect.itemIds || []).forEach(function (id) {
        var p = pv.map[id];
        if (p && p.state === 'failed') { delete pv.map[id]; }
      });
      pv.wanted = (effect.visible || []).slice();
      pumpPreviews();
    }

    // The look (his press): its one preview is asked for first, and one that had failed is asked
    // once more when the press was a fresh one. It is the preview the grid would ask for anyway, so
    // nothing new is asked of any website. The grid's waiting previews wait until Back asks again.
    function lookAt(effect) {
      if (!current || current.id !== effect.id) { return; }
      var p = pv.map[effect.itemId];
      if (effect.retry === true && p && p.state === 'failed') { delete pv.map[effect.itemId]; }
      pv.wanted = [effect.itemId];
      pumpPreviews();
    }

    // Back from the look: its preview is no longer wanted (the previews fetched stay until the
    // collection is left, as the grid's do).
    function releaseLook() {
      pv.wanted = [];
    }

    function releasePreviews() {
      var old = pv;
      pv = newPreviews();
      Object.keys(old.map).forEach(function (id) {
        var p = old.map[id];
        if (p && p.url) {
          try { d.URL.revokeObjectURL(p.url); } catch (e) { /* ignore */ }
        }
      });
      current = null;
      openGen += 1;
    }

    // ---------------------------------------------------------------- the Confirm screen and the batch

    // Add was pressed: make the Confirm screen's list from the ticked pictures. Nothing is made,
    // armed or sent here; this only reads (the record, and on a short link of its own the TV's
    // list and free space). It is also how Add tries again after a link failed.
    //
    // The collection's generation is taken when Add was pressed. If the collection was left or
    // opened again since (Back, then Enter on it), this answer is old: it is dropped at every step,
    // and above all just before the Confirm list is frozen, so an old pick never reaches Confirm.
    function prepareConfirm(effect) {
      var id = effect.id;
      var gen = openGen;
      var stale = function () { return gen !== openGen; };
      var refuse = function (reason) {
        if (stale()) { return; }
        dispatch({ type: 'confirm-refused', id: id, reason: reason });
      };
      return ready().then(function () {
        if (stale()) { return undefined; }
        if (!current || current.id !== id) { refuse('This collection is no longer open.'); return undefined; }
        var items = [];
        for (var i = 0; i < effect.itemIds.length; i += 1) {
          var it = current.byId[effect.itemIds[i]];
          if (!it) { refuse('Some of the ticked pictures are no longer in this collection.'); return undefined; }
          if (markOf(it) === 'on-tv') { refuse('Some of the ticked pictures are already on the TV. Look at the pictures again.'); return undefined; }
          items.push(it);
        }
        var estimate = items.reduce(function (sum, x) { return sum + FramePicture.estimateBytes(x); }, 0);
        var hidesAtAdd = hides;
        return keeper.use('add', function (s) {
          return s.contentList().then(undefined, function (e) {
            // the TV answered, only not with a usable list: the link itself works
            if (e && (e.code === 'tv-error' || e.code === 'bad-reply')) { return null; }
            throw e;
          }).then(function (list) {
            return s.freeSpace().then(function (fs) { return { list: list, fs: fs }; });
          });
        }).then(function (r) {
          if (stale()) { return; }
          // hidden while it read: its link was closed, so what it read may be cut short
          if (hides !== hidesAtAdd) { throw FrameConfig.frameError('stopped', 'Stopped.'); }
          if (r.list && typeof r.list.myPhotosCount === 'number') {
            dispatch({ type: 'status', link: 'ok', cause: null, myPhotos: r.list.myPhotosCount });
          }
          var fs = r.fs;
          if (fs) { dispatch({ type: 'status', freeBytes: fs.availableBytes }); }
          var margin = FrameConfig.LIMITS.freeSpaceMarginBytes;
          if (fs && (fs.availableBytes < estimate + margin || fs.systemLow === true)) {
            refuse('Not enough room in My Photos: these need ' + FrameUiView.formatBytes(estimate) +
              ', and ' + FrameUiView.formatBytes(Math.max(0, fs.availableBytes - margin)) + ' is free. Tick fewer.');
            return;
          }
          if (stale()) { return; }
          confirmItems = Object.freeze(items.slice());
          dispatch({
            type: 'confirm-ready',
            id: id,
            rows: items.map(function (x) { return { itemId: x.id, title: x.title, mark: markOf(x) }; }),
            approxMB: Math.ceil(estimate / 1e6)
          });
          if (state.screen !== 'confirm') { confirmItems = null; }
        }, function (e) {
          if (stale()) { return; }
          var code = e && e.code;
          if (code === 'stopped') {
            refuse('The TV link was closed because the app was hidden. Press Add again.');
            return;
          }
          linkDown(e);
          if (code === 'no-art-service') {
            refuse(FrameConfig.TEXTS.noArtServiceShort);
          } else {
            refuse(words(e, 'The TV link could not be opened.') + ' Go back and open Check connection.');
          }
        });
      }).then(undefined, function (e) {
        if (e && e.code === 'stopped') {
          refuse('The TV link was closed because the app was hidden. Press Add again.');
          return;
        }
        refuse(words(e, 'The pictures could not be made ready.'));
      });
    }

    function failAll(itemIds, line) {
      itemIds.forEach(function (itemId) {
        dispatch({ type: 'progress', itemId: itemId, state: 'not-started', words: 'Not started: nothing was sent' });
      });
      dispatch({ type: 'batch-done', line: line });
    }

    // THE ONLY PLACE A BATCH IS MADE, CONFIRMED AND RUN: the 'confirm-batch' effect, from a fresh
    // Enter on the Confirm screen. The batch holds exactly the pictures that screen listed.
    function confirmBatch(effect) {
      var items = confirmItems;
      confirmItems = null;
      var ids = effect.itemIds || [];
      var same = Boolean(items) && items.length === ids.length && items.every(function (it, i) { return it.id === ids[i]; });
      if (!same) {
        failAll(ids, 'Nothing was sent: the list changed. Pick the pictures again.');
        return;
      }
      var batch;
      try {
        batch = FrameBatch.create(items, {
          net: net, record: record, canvas: d.canvas, subtle: d.subtle,
          setTimeout: setT, clearTimeout: clearT, limits: d.limits
        });
      } catch (e) {
        failAll(ids, 'Nothing was sent: ' + words(e, 'the pictures could not be made ready.'));
        return;
      }
      // made, armed and marked running at once, so a stop while its link opens already stops it
      runningBatch = batch;
      batchStopBy = null;
      batchLinkClosedByApp = false;
      var workRan = false;
      batch.confirm();
      // ONE link for the whole batch; it is closed when the batch has finished or stopped. When
      // the link cannot be made, nothing was sent (and nothing downloaded).
      keeper.use('batch', function (s) {
        workRan = true;
        return batch.run(function (u) {
          dispatch({ type: 'progress', itemId: u.itemId, state: u.state, words: u.words });
        }, s);
      }).then(function (summary) {
        runningBatch = null;
        if (typeof summary.myPhotosCount === 'number') {
          // Home's figures, from the batch's own reads made just before its link was closed
          dispatch({ type: 'status', link: 'ok', cause: null, myPhotos: summary.myPhotosCount, freeBytes: summary.freeBytes });
        } else if (summary.finalReadError && !batchLinkClosedByApp) {
          // the final read found the link gone or the art service not answering: Home says so
          // (not when the app closed the link itself, on Back or when hidden: the TV did nothing wrong)
          linkDown(FrameConfig.frameError(summary.finalReadError.code, summary.finalReadError.message || 'The TV link closed.'));
        } else if (batch.hasSent()) {
          // no final read (the app was hidden, or the read failed): the old figures may be wrong now,
          // so Home shows none until the next read
          dispatch({ type: 'status', myPhotos: null, freeBytes: null });
        }
        dispatch({ type: 'batch-done', line: summary.line });
      }, function (e) {
        runningBatch = null;
        var code = e && e.code;
        if (workRan) {
          // the batch itself ran: its rows already say what happened to each picture
          dispatch({ type: 'batch-done', line: 'Something went wrong in this batch. Check My Photos by hand.' });
          return;
        }
        if (code === 'stopped') {
          failAll(ids, batchStopBy === 'back' ? 'Nothing was sent: you stopped the batch.' : 'Nothing was sent: the app was hidden before the first picture.');
          return;
        }
        linkDown(e);
        if (code === 'no-art-service') {
          failAll(ids, 'Nothing was sent. ' + FrameConfig.TEXTS.noArtService);
        } else {
          failAll(ids, 'Nothing was sent: ' + lowerFirst(words(e, 'the TV link could not be opened.')) + ' Go back and try again.');
        }
      });
    }

    // ---------------------------------------------------------------- Check connection

    function runChecks() {
      var gen = ++checksGen;
      var linkProblem = null;
      var hidesAtCheck = hides;     // a read made across a hide is not trusted
      FrameChecks.ROWS.forEach(function (r) {
        dispatch({ type: 'check-row', id: r.id, label: r.label, status: 'waiting', detail: '' });
      });
      return ready().then(function () {
        return FrameChecks.run({
          // the link rows on a short link of their own, closed before the other rows run; its
          // reads also refresh Home (and the record is checked against the list, as at start)
          withLink: function (work) {
            return keeper.use('check', work).then(function (r) {
              if (gen === checksGen && hides === hidesAtCheck && r && r.list) {
                record.reconcile(r.list.ids);
                return record.save().then(function () { applyHomeRead(r); return r; });
              }
              if (gen === checksGen && hides === hidesAtCheck && r && !r.list && r.listError && r.listError.code === 'no-art-service') {
                // the art service said its version but not the list: Home says so too
                linkProblem = FrameConfig.frameError('no-art-service', FrameConfig.TEXTS.noArtService);
              }
              return r;
            }, function (e) {
              linkProblem = e;
              throw e;
            });
          },
          wasStopped: function () { return hides !== hidesAtCheck; },
          envResult: env,
          net: net,
          record: record,
          sources: FrameSources,
          bundled: d.bundled,
          recordStore: store
        }, function (row) {
          if (gen === checksGen) { dispatch({ type: 'check-row', id: row.id, label: row.label, status: row.status, detail: row.detail, advice: row.advice }); }
        });
      }).then(function () {
        if (gen === checksGen) { dispatch({ type: 'check-done' }); }
        if (linkProblem && linkProblem.code !== 'stopped') { linkDown(linkProblem); }
      });
    }

    // ---------------------------------------------------------------- effects

    function run(effect) {
      effectsLog.push(effect);
      var job;
      try {
        switch (effect.type) {
          case 'load-index': job = loadIndex(); break;
          case 'connect': job = connectAtStart(); break;
          case 'open-collection': job = openCollection(effect.id); break;
          case 'load-artists': job = loadArtists(effect.id); break;
          case 'release-artists': releaseArtists(); break;
          case 'load-previews': wantPreviews(effect.id, effect.itemIds || []); break;
          case 'retry-previews': retryPreviews(effect); break;
          case 'look-at': lookAt(effect); break;
          case 'release-look': releaseLook(); break;
          case 'release-previews': releasePreviews(); keeper.stop('add'); break;
          case 'refresh-marks': refreshMarks(effect.id); break;
          case 'prepare-confirm': job = prepareConfirm(effect); break;
          case 'cancel-batch': confirmItems = null; keeper.stop('add'); break;
          case 'confirm-batch': confirmBatch(effect); break;
          case 'stop-after-current': stopBatchByBack(); break;
          case 'run-checks':
            // what the remote has done so far, for the Remote line (read on the TV, which has no console)
            dispatch({ type: 'key-facts', facts: Object.assign({}, keyFacts) });
            job = runChecks();
            break;
          case 'stop-checks': checksGen += 1; keeper.stop('check'); break;
          case 'exit-app': exitApp(); break;
          default: break;
        }
      } catch (e) {
        job = null;
      }
      if (job && typeof job.then === 'function') {
        job.then(undefined, function () { /* every step reports its own problem in plain words */ });
      }
    }

    // Back on Progress: the picture being sent finishes, the rest are not started. Before the first
    // picture has gone, the batch's link (still being made, or only reading) is closed at once too.
    function stopBatchByBack() {
      if (!runningBatch) { return; }
      if (batchStopBy === null) { batchStopBy = 'back'; }
      runningBatch.stopAfterCurrent();
      if (!runningBatch.isSending() && !runningBatch.hasSent()) {
        batchLinkClosedByApp = true;
        keeper.stop('batch');
      }
    }

    // ---------------------------------------------------------------- leaving and coming back

    // The page is hidden or going away. A read in progress is stopped and its link closed at once.
    // A batch stops after the picture being sent; while a picture is with the TV its link is never
    // cut (the keeper closes it when the batch ends), otherwise it is closed at once too.
    function pageHidden() {
      pageIsHidden = true;
      hides += 1;
      if (stopped) { return; }
      if (runningBatch) {
        if (batchStopBy === null) { batchStopBy = 'hidden'; }
        dispatch({ type: 'leaving' });
        runningBatch.stopAfterCurrent('hidden');
        if (!runningBatch.isSending()) {
          batchLinkClosedByApp = true;
          keeper.stopAll();
        }
        return;
      }
      keeper.stopAll();
    }

    // The page is shown again. The start-up read runs again when it was stopped by the hiding (on
    // any screen), or when the last read failed (on Home, the artists list, a collection or its
    // look, with no batch running): coming back from Art Mode is how the owner "tries again".
    function pageShown() {
      pageIsHidden = false;
      if (stopped) { return; }
      if (startPending) {
        dispatch({ type: 'status', link: 'connecting' });
        connectAtStart();
        return;
      }
      if (state.status.link === 'down' && !runningBatch && ['home', 'collection', 'artists', 'look'].indexOf(state.screen) !== -1) {
        dispatch({ type: 'status', link: 'connecting' });
        connectAtStart();
      }
    }

    // Ends the app's work: no new job, the current link closed cleanly. Resolves when it is.
    function stop() {
      stopped = true;
      if (connectHintTimer !== null) { clearT(connectHintTimer); connectHintTimer = null; }
      if (startWatch !== null) { clearT(startWatch); startWatch = null; }
      clearEnterPress();
      releasePreviews();
      return keeper.closeAll();
    }

    // Back on Home: the link is closed (and the close waited for) before the app leaves, but the
    // exit is never held up for long.
    function exitApp() {
      var closing = stop();
      var done = false;
      var go = function () {
        if (done) { return; }
        done = true;
        if (typeof d.exit === 'function') { d.exit(); }
      };
      closing.then(go, go);
      setT(go, 2 * timeoutOf('closeWaitMs') + 500);
    }

    return {
      start: function () { dispatch({ type: 'start' }); },
      keyDown: keyDown,
      keyUp: keyUp,
      dispatch: dispatch,
      getState: function () { return state; },
      effectsLog: effectsLog,
      stop: stop,
      pageHidden: pageHidden,
      pageShown: pageShown,
      // for the tests: how many Frame Crop artists the app holds in memory now (it reads nothing)
      artistsHeld: function () { return artists ? Object.keys(artists.byId).length : 0; }
    };
  }

  // On the TV: the real parts, the page's keys, and the app's exit.
  function boot(g) {
    var doc = g.document;
    var app = createApp({
      g: g,
      document: doc,
      WebSocket: g.WebSocket,
      fetch: typeof g.fetch === 'function' ? g.fetch.bind(g) : function () { return Promise.reject(new Error('no network here')); },
      AbortController: g.AbortController,
      setTimeout: g.setTimeout.bind(g),
      clearTimeout: g.clearTimeout.bind(g),
      store: (g.tizen ? FrameRecord.tizenStore(g) : FrameRecord.memoryStore()),
      seed: g.FrameArtSeed || null,
      bundled: g.FrameArtBundledLists,
      canvas: FrameCanvas.create(g),
      subtle: g.crypto && g.crypto.subtle,
      startWorker: function () { return new g.Worker('js/upload-worker.js'); },
      URL: g.URL,
      Blob: g.Blob,
      exit: function () {
        try {
          g.tizen.application.getCurrentApplication().exit();
        } catch (e) {
          // not on a TV: nothing to leave
        }
      }
    });
    doc.addEventListener('keydown', function (ev) {
      if (app.keyDown(ev.keyCode, ev.repeat === true)) {
        ev.preventDefault();
      }
    });
    doc.addEventListener('keyup', function (ev) {
      app.keyUp(ev.keyCode);
    });
    // Hidden or shown again (the standard page event; it also comes when the app exits), and the
    // page going away. Nothing is ever held up or asked here.
    var hidden = function () { return doc.hidden === true || doc.visibilityState === 'hidden'; };
    doc.addEventListener('visibilitychange', function () {
      if (hidden()) { app.pageHidden(); } else { app.pageShown(); }
    });
    if (typeof g.addEventListener === 'function') {
      g.addEventListener('pagehide', function () { app.pageHidden(); });
      g.addEventListener('beforeunload', function () { app.pageHidden(); });
    }
    app.start();
    return app;
  }

  return Object.freeze({ createApp: createApp, boot: boot });
}));
