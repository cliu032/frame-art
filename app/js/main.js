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
 * Adding pictures happens in one place only: confirmBatch(), run for the 'confirm-batch' effect,
 * which the state machine makes only for a fresh Enter on the Confirm screen. There the batch is
 * made from exactly the pictures that screen listed (this makes the batch latch), confirmed and
 * run. Nothing is ever retried by itself.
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

  var LINK_DOWN = 'The TV link is not working. Go back and open Check connection.';
  var PREVIEWS_AT_ONCE = 2;
  // A key that went down and has not come up again counts as held for this long (in case the TV
  // does not mark its auto-repeats), and a key-down this soon after the same key's last event is
  // part of the same burst (in case the TV sends an up and a down for each auto-repeat).
  var HELD_MS = 1500;
  var BURST_MS = 150;

  function words(e, fallback) {
    return (e && typeof e.message === 'string' && e.message) ? e.message : fallback;
  }

  /*
   * createApp(deps) -> { start, keyDown, keyUp, dispatch, getState, effectsLog, stop }
   * deps: { document?, WebSocket, fetch, AbortController?, setTimeout, clearTimeout, now?, store, seed,
   *   bundled, canvas, startWorker, probe? () => Promise<env result>, g? (for FrameEnv.probe),
   *   subtle?, URL, Blob, exit?, artUrl? (tests: the fake TV), timeouts? (art service),
   *   limits? (batch), settleMs? }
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
    var session = null;
    // The bookkeeping of unclear uploads, given to every link this app opens, so a replaced link
    // keeps it (see FrameArtService.newBook).
    var uploadBook = FrameArtService.newBook();
    var connecting = null;
    var connectHintTimer = null;
    var readyPromise = null;
    var indexById = {};
    var current = null;           // the open collection: { id, items, byId }
    var openGen = 0;
    var pv = newPreviews();
    var confirmItems = null;      // the pictures on the Confirm screen, in its order
    var runningBatch = null;
    var checksGen = 0;
    var stopped = false;
    var held = {};                // per key code: { at: last key-down time, released: a key-up came since }
    var lastEvent = {};           // per key code: the time of its last key-down or key-up

    function newPreviews() {
      return { map: {}, wanted: [], inFlight: 0 };
    }

    // ---------------------------------------------------------------- state and drawing

    function render() {
      if (!d.document) { return; }
      try {
        FrameUiView.render(d.document, state, {
          previewUrlFor: function (id) { var p = pv.map[id]; return p && p.state === 'ok' ? p.url : null; },
          previewStateFor: function (id) { var p = pv.map[id]; return p ? p.state : null; }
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
      held[code] = { at: t, released: false };
      lastEvent[code] = t;
      dispatch({ type: 'key', key: key, repeat: isRepeat, at: t });
      return true;
    }

    function keyUp(code) {
      if (!FrameUiState.keyName(code)) { return; }
      lastEvent[code] = now();
      if (held[code]) { held[code].released = true; }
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

    // The open art service link, or a new one (one attempt at a time).
    function ensureSession() {
      if (session && session.isOpen()) { return Promise.resolve(session); }
      if (connecting) { return connecting; }
      connecting = ready().then(function () {
        return FrameArtService.connect({
          WebSocket: d.WebSocket,
          setTimeout: setT,
          clearTimeout: clearT,
          url: d.artUrl,
          timeouts: d.timeouts,
          ownIp: env.ownIp,
          startWorker: d.startWorker,
          book: uploadBook
        });
      }).then(function (s) {
        connecting = null;
        if (stopped) { s.close(); throw FrameConfig.frameError('closed', 'The app is closing.'); }
        if (session && session !== s) { try { session.close(); } catch (e) { /* ignore */ } }
        session = s;
        return s;
      }, function (e) {
        connecting = null;
        throw e;
      });
      return connecting;
    }

    function linkDown(e) {
      dispatch({ type: 'status', link: 'down', myPhotos: null, freeBytes: null, problem: words(e, 'The TV link could not be opened.') });
    }

    // Reads the TV's list and free space, checks the record against the list and saves it.
    function refreshStatus() {
      if (runningBatch) { return Promise.resolve(); }
      return ready().then(function () {
        if (!session || !session.isOpen()) {
          linkDown({ message: 'The TV link closed.' });
          return undefined;
        }
        var s = session;
        return s.contentList().then(function (list) {
          record.reconcile(list.ids);
          return record.save().then(function () { return list; });
        }).then(function (list) {
          return s.freeSpace().then(function (fs) {
            dispatch({ type: 'status', link: 'ok', myPhotos: list.myPhotosCount, freeBytes: fs ? fs.availableBytes : null, problem: null, record: record.problem || null });
            refreshMarks(current ? current.id : null);
          });
        }, function (e) {
          dispatch({ type: 'status', link: s.isOpen() ? 'ok' : 'down', myPhotos: null, problem: words(e, 'The TV\'s list of pictures could not be read.') });
        });
      });
    }

    // While the first link is being made, Home says (after a few seconds) how to allow the app, in
    // case the TV asks. The hint goes when the link works or fails.
    function connectAtStart() {
      if (connectHintTimer === null) {
        var hintMs = (d.timeouts && typeof d.timeouts.connectHintMs === 'number') ? d.timeouts.connectHintMs : FrameConfig.TIMEOUTS.connectHintMs;
        connectHintTimer = setT(function () { dispatch({ type: 'connect-slow' }); }, Math.max(0, hintMs));
      }
      var done = function () {
        if (connectHintTimer !== null) { clearT(connectHintTimer); }
      };
      return ready().then(ensureSession).then(refreshStatus, linkDown).then(done, function (e) { done(); throw e; });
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

    function openCollection(id) {
      var gen = ++openGen;
      var entry = indexById[id];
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
          items: r.items.map(function (it) { return { id: it.id, title: it.title, artist: it.artist, mark: markOf(it) }; })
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
        mine.map[id] = { state: 'ok', url: url };
      }).then(undefined, function () {
        if (mine === pv) { mine.map[id] = { state: 'failed', url: null }; }
      }).then(function () {
        if (mine !== pv) { return; }
        mine.inFlight -= 1;
        render();
        pumpPreviews();
      });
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

    // A session that the TV has just answered. The link is kept open between batches, and the art
    // service may stop answering it (for example after standby) while it still looks open. So the
    // TV's list is read first; when no answer comes, the link is closed and made again once, and
    // read again. A second failure rejects. A read only: nothing is sent that changes anything.
    function liveSession(s) {
      var answered = function (list) {
        if (list && typeof list.myPhotosCount === 'number') { dispatch({ type: 'status', link: 'ok', myPhotos: list.myPhotosCount }); }
        return s;
      };
      var alive = function (e) {
        // the TV answered, only not with a usable list: the link itself works
        return Boolean(e && (e.code === 'tv-error' || e.code === 'bad-reply'));
      };
      return s.contentList().then(answered, function (e) {
        if (alive(e)) { return s; }
        try { s.close(); } catch (x) { /* ignore */ }
        if (session === s) { session = null; }
        return ensureSession().then(function (s2) {
          return s2.contentList().then(function (list) {
            if (list && typeof list.myPhotosCount === 'number') { dispatch({ type: 'status', link: 'ok', myPhotos: list.myPhotosCount }); }
            return s2;
          }, function (e2) {
            if (alive(e2)) { return s2; }
            throw e2;
          });
        });
      });
    }

    // Add was pressed: make the Confirm screen's list from the ticked pictures. Nothing is made,
    // armed or sent here; this only reads (the record, and the TV's free space).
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
        return ensureSession().then(liveSession).then(function (s) {
          return s.freeSpace();
        }, function (e) {
          linkDown(e);
          throw FrameConfig.frameError('no-connect', LINK_DOWN);
        }).then(function (fs) {
          if (stale()) { return; }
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
        });
      }).then(undefined, function (e) {
        refuse(words(e, LINK_DOWN));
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
      // The link closed while Confirm was on screen: stop here, before any picture is downloaded.
      if (!session || !session.isOpen()) {
        failAll(ids, 'Nothing was sent: the TV link closed. Go back and try again.');
        return;
      }
      var batch;
      try {
        batch = FrameBatch.create(items, {
          session: session, net: net, record: record, canvas: d.canvas, subtle: d.subtle,
          setTimeout: setT, clearTimeout: clearT, limits: d.limits
        });
      } catch (e) {
        failAll(ids, 'Nothing was sent: ' + words(e, 'the pictures could not be made ready.'));
        return;
      }
      runningBatch = batch;
      batch.confirm();
      batch.run(function (u) {
        dispatch({ type: 'progress', itemId: u.itemId, state: u.state, words: u.words });
      }).then(function (summary) {
        runningBatch = null;
        if (typeof summary.myPhotosCount === 'number') { dispatch({ type: 'status', myPhotos: summary.myPhotosCount }); }
        dispatch({ type: 'batch-done', line: summary.line });
      }, function (e) {
        runningBatch = null;
        dispatch({ type: 'batch-done', line: words(e, 'The pictures could not be sent.') });
      });
    }

    // ---------------------------------------------------------------- Check connection

    function runChecks() {
      var gen = ++checksGen;
      var linkProblem = null;
      FrameChecks.ROWS.forEach(function (r) {
        dispatch({ type: 'check-row', id: r.id, label: r.label, status: 'waiting', detail: '' });
      });
      return ready().then(function () {
        return FrameChecks.run({
          connect: function () {
            return ensureSession().then(undefined, function (e) { linkProblem = e; throw e; });
          },
          envResult: env,
          net: net,
          record: record,
          sources: FrameSources,
          bundled: d.bundled,
          recordStore: store,
          keepSession: true
        }, function (row) {
          if (gen === checksGen) { dispatch({ type: 'check-row', id: row.id, label: row.label, status: row.status, detail: row.detail }); }
        });
      }).then(function () {
        if (gen === checksGen) { dispatch({ type: 'check-done' }); }
        if (linkProblem) { linkDown(linkProblem); } else { refreshStatus(); }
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
          case 'refresh-status': job = refreshStatus(); break;
          case 'open-collection': job = openCollection(effect.id); break;
          case 'load-previews': wantPreviews(effect.id, effect.itemIds || []); break;
          case 'release-previews': releasePreviews(); break;
          case 'refresh-marks': refreshMarks(effect.id); break;
          case 'prepare-confirm': job = prepareConfirm(effect); break;
          case 'cancel-batch': confirmItems = null; break;
          case 'confirm-batch': confirmBatch(effect); break;
          case 'stop-after-current': if (runningBatch) { runningBatch.stopAfterCurrent(); } break;
          case 'run-checks': job = runChecks(); break;
          case 'stop-checks': checksGen += 1; break;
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

    function stop() {
      stopped = true;
      if (connectHintTimer !== null) { clearT(connectHintTimer); }
      releasePreviews();
      if (session) { try { session.close(); } catch (e) { /* ignore */ } }
      session = null;
    }

    function exitApp() {
      stop();
      if (typeof d.exit === 'function') { d.exit(); }
    }

    return {
      start: function () { dispatch({ type: 'start' }); },
      keyDown: keyDown,
      keyUp: keyUp,
      dispatch: dispatch,
      getState: function () { return state; },
      effectsLog: effectsLog,
      stop: stop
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
    app.start();
    return app;
  }

  return Object.freeze({ createApp: createApp, boot: boot });
}));
