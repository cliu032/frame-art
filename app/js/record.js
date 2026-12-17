/*
 * Frame Art - the record of what was sent to the TV (global FrameRecord).
 *
 * The record lives in the TV's documents folder (measured on the TV: an app update wipes the app's
 * own storage, a file under "documents" survives). It is the only file in the app that touches
 * tizen.filesystem. Entries are keyed by the SHA-256 of the bytes sent, with the picture's address,
 * its title and the TV's content id. It is checked against the TV's live list: a picture removed
 * from the TV becomes tickable again.
 *
 * Safe writing: before the main file is replaced, its current text (when it is a readable record)
 * is kept as the previous copy. A damaged main file falls back to the previous copy; when both are
 * damaged the record starts empty and says so. It holds no token, key or address of the home.
 *
 * Classic script: global FrameRecord on the TV, a CommonJS module under Node. Needs FrameConfig.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameRecord = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  var FORMAT = 'frame-art-record';
  var VERSION = 1;
  var STATES = Object.freeze(['on-tv', 'unconfirmed', 'gone']);
  var PATHS = FrameConfig.RECORD_PATHS;

  var WORDS = Object.freeze({
    usedPrevious: 'The record of sent pictures was damaged, so its backup copy was used.',
    startedEmpty: 'The record of sent pictures could not be read, so it starts empty. Pictures already on the TV may show as not sent.',
    notSaved: 'The app could not save its record of sent pictures.'
  });

  function isSha(s) {
    return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  }

  function str(v, max) {
    return (typeof v === 'string' && v.length > 0) ? v.slice(0, max) : null;
  }

  function cleanEntry(e, from) {
    if (!e || typeof e !== 'object' || !isSha(e.sha256) || STATES.indexOf(e.state) === -1) {
      return null;
    }
    var bytes = Number(e.bytes);
    return {
      sha256: e.sha256,
      contentId: str(e.contentId, 120),
      sourceUrl: str(e.sourceUrl, 2048),
      title: str(e.title, 200) || 'Untitled',
      collectionId: str(e.collectionId, 120),
      itemId: str(e.itemId, 200),
      bytes: isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : 0,
      state: e.state,
      addedAt: str(e.addedAt, 40),
      from: e.from === 'seed' || e.from === 'app' ? e.from : from
    };
  }

  // A record object from file text, or null when the text is not a readable record.
  function parseRecord(text) {
    if (typeof text !== 'string' || text.length === 0) { return null; }
    var obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      return null;
    }
    if (!obj || typeof obj !== 'object' || obj.format !== FORMAT || obj.version !== VERSION || !Array.isArray(obj.entries)) {
      return null;
    }
    var entries = [];
    var seen = {};
    obj.entries.forEach(function (e) {
      var c = cleanEntry(e, 'app');
      if (c && !seen[c.sha256]) {
        seen[c.sha256] = true;
        entries.push(c);
      }
    });
    var seeds = Array.isArray(obj.seedsMerged) ? obj.seedsMerged.filter(function (s) { return typeof s === 'string' && s; }) : [];
    return { updatedAt: str(obj.updatedAt, 40), seedsMerged: seeds, entries: entries };
  }

  // { state: 'missing' | 'bad' | 'ok', data } for one path.
  function readOne(store, path) {
    try {
      if (!store.exists(path)) {
        return { state: 'missing', data: null };
      }
      var data = parseRecord(store.read(path));
      return data ? { state: 'ok', data: data } : { state: 'bad', data: null };
    } catch (e) {
      return { state: 'bad', data: null };
    }
  }

  function copyEntry(e) {
    var out = {};
    Object.keys(e).forEach(function (k) { out[k] = e[k]; });
    return out;
  }

  /*
   * load(store, seed?, opts?) -> Promise of a record; never rejects.
   * opts: { now?: () => Date }
   */
  function load(store, seed, opts) {
    var o = opts || {};
    var nowDate = typeof o.now === 'function' ? o.now : function () { return new Date(); };
    return Promise.resolve().then(function () {
      var problem = null;
      var main = readOne(store, PATHS.main);
      var data = main.data;
      if (main.state !== 'ok') {
        var prev = readOne(store, PATHS.previous);
        if (prev.state === 'ok') {
          data = prev.data;
          if (main.state === 'bad') { problem = WORDS.usedPrevious; }
        } else if (main.state === 'bad' || prev.state === 'bad') {
          problem = WORDS.startedEmpty;
        }
      }
      if (!data) {
        data = { updatedAt: null, seedsMerged: [], entries: [] };
      }
      var rec = makeRecord(store, data, problem, nowDate);
      if (seed && typeof seed === 'object' && typeof seed.seedId === 'string' && seed.seedId &&
          Array.isArray(seed.entries) && data.seedsMerged.indexOf(seed.seedId) === -1) {
        var stamp = (typeof seed.madeAt === 'string' && seed.madeAt) ? seed.madeAt.slice(0, 40) : nowDate().toISOString();
        seed.entries.forEach(function (e) {
          var c = cleanEntry(e, 'seed');
          if (!c || c.state === 'gone' || rec.index[c.sha256]) { return; }
          c.from = 'seed';
          c.collectionId = c.collectionId || null;
          c.itemId = c.itemId || null;
          c.addedAt = c.addedAt || stamp;
          data.entries.push(c);
          rec.index[c.sha256] = c;
        });
        data.seedsMerged.push(seed.seedId);
        return rec.api.save().then(function () { return rec.api; });
      }
      return rec.api;
    }).then(undefined, function () {
      var empty = makeRecord(store, { updatedAt: null, seedsMerged: [], entries: [] }, WORDS.startedEmpty, nowDate);
      return empty.api;
    });
  }

  function makeRecord(store, data, problemIn, nowDate) {
    var index = {};
    data.entries.forEach(function (e) { index[e.sha256] = e; });
    var state = { problem: problemIn };

    function live(e) {
      return e && (e.state === 'on-tv' || e.state === 'unconfirmed');
    }

    function byUrl(url) {
      var key = FrameConfig.urlKey(url);
      if (!key) { return []; }
      return data.entries.filter(function (e) { return e.sourceUrl && FrameConfig.urlKey(e.sourceUrl) === key; });
    }

    var api = {
      get problem() { return state.problem; },
      has: function (q) {
        var query = q || {};
        if (isSha(query.sha256)) {
          var e = index[query.sha256];
          if (live(e)) { return copyEntry(e); }
        }
        if (typeof query.sourceUrl === 'string') {
          var list = byUrl(query.sourceUrl).filter(live);
          var onTv = list.filter(function (x) { return x.state === 'on-tv'; });
          if (onTv.length) { return copyEntry(onTv[0]); }
          if (list.length) { return copyEntry(list[0]); }
        }
        return null;
      },
      itemState: function (item) {
        var list = (item && typeof item.fullUrl === 'string') ? byUrl(item.fullUrl) : [];
        if (list.some(function (e) { return e.state === 'on-tv'; })) { return 'on-tv'; }
        if (list.some(function (e) { return e.state === 'unconfirmed'; })) { return 'maybe-on-tv'; }
        return 'tickable';
      },
      add: function (fields) {
        var f = fields || {};
        if (!isSha(f.sha256)) {
          throw FrameConfig.frameError('record', 'The record needs the picture\'s fingerprint.');
        }
        var entry = cleanEntry({
          sha256: f.sha256,
          contentId: f.contentId,
          sourceUrl: f.sourceUrl,
          title: f.title,
          collectionId: f.collectionId,
          itemId: f.itemId,
          bytes: f.bytes,
          state: f.state === 'on-tv' ? 'on-tv' : 'unconfirmed',
          addedAt: nowDate().toISOString(),
          from: 'app'
        }, 'app');
        entry.from = 'app';
        if (index[entry.sha256]) {
          var at = data.entries.indexOf(index[entry.sha256]);
          data.entries[at] = entry;
        } else {
          data.entries.push(entry);
        }
        index[entry.sha256] = entry;
        return copyEntry(entry);
      },
      reconcile: function (liveIds) {
        var set = {};
        (Array.isArray(liveIds) ? liveIds : []).forEach(function (id) { set[String(id)] = true; });
        var nowGone = 0;
        var back = 0;
        data.entries.forEach(function (e) {
          if (!e.contentId) { return; }
          if (e.state === 'on-tv' && !set[e.contentId]) {
            e.state = 'gone';
            nowGone += 1;
          } else if (e.state === 'gone' && set[e.contentId]) {
            e.state = 'on-tv';
            back += 1;
          }
        });
        return { nowGone: nowGone, back: back };
      },
      save: function () {
        return Promise.resolve().then(function () {
          data.updatedAt = nowDate().toISOString();
          var text = JSON.stringify({
            format: FORMAT,
            version: VERSION,
            updatedAt: data.updatedAt,
            seedsMerged: data.seedsMerged.slice(),
            entries: data.entries
          }, null, 1);
          // keep the current main file as the previous copy, but only when it is a readable record
          var current = readOne(store, PATHS.main);
          if (current.state === 'ok') {
            store.write(PATHS.previous, store.read(PATHS.main));
          }
          store.write(PATHS.main, text);
          if (store.read(PATHS.main) !== text) {
            throw new Error('not written');
          }
          if (state.problem === WORDS.notSaved) { state.problem = null; }
          return { ok: true, problem: null };
        }).then(undefined, function () {
          state.problem = WORDS.notSaved;
          return { ok: false, problem: WORDS.notSaved };
        });
      },
      entries: function () {
        return data.entries.map(copyEntry);
      },
      counts: function () {
        var c = { onTv: 0, unconfirmed: 0, gone: 0 };
        data.entries.forEach(function (e) {
          if (e.state === 'on-tv') { c.onTv += 1; } else if (e.state === 'unconfirmed') { c.unconfirmed += 1; } else { c.gone += 1; }
        });
        return c;
      },
      seedsMerged: function () {
        return data.seedsMerged.slice();
      }
    };
    return { api: api, index: index };
  }

  // ---------------------------------------------------------------- stores

  // The TV: tizen.filesystem (openFile, pathExists, readString, writeString, close).
  function tizenStore(g) {
    var fsys = g.tizen.filesystem;
    return Object.freeze({
      exists: function (path) {
        return fsys.pathExists(path) === true;
      },
      read: function (path) {
        var f = fsys.openFile(path, 'r');
        try {
          return f.readString();
        } finally {
          f.close();
        }
      },
      write: function (path, text) {
        var f = fsys.openFile(path, 'w');
        try {
          f.writeString(text);
        } finally {
          f.close();
        }
      }
    });
  }

  // Tests and tools: files in memory.
  function memoryStore(initial) {
    var files = {};
    Object.keys(initial || {}).forEach(function (k) { files[k] = String(initial[k]); });
    return {
      files: files,
      exists: function (path) { return Object.prototype.hasOwnProperty.call(files, path); },
      read: function (path) {
        if (!Object.prototype.hasOwnProperty.call(files, path)) { throw new Error('no such file'); }
        return files[path];
      },
      write: function (path, text) { files[path] = String(text); }
    };
  }

  return Object.freeze({
    FORMAT: FORMAT,
    VERSION: VERSION,
    STATES: STATES,
    WORDS: WORDS,
    load: load,
    parseRecord: parseRecord,
    tizenStore: tizenStore,
    memoryStore: memoryStore
  });
}));
