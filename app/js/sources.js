/*
 * Frame Art - where the collections come from (global FrameSources).
 *
 * Classic script: in a page it sets the global FrameSources; under Node it is a CommonJS module.
 * It needs FrameConfig, FrameListFormat and FrameCrop, loaded first.
 *
 *   - loadIndex: the index from GitHub (FrameConfig.LIST_BASE + 'index.json'); when that cannot
 *     be read or is not valid, the copy bundled in the app (js/bundled-lists.js).
 *   - loadCollection: a museum list from GitHub, else its bundled copy; or a Frame Crop
 *     collection, read live from the public artist page.
 *   - loadArtists: for Frame Crop: all artists, the artist pages named by that website's public
 *     site map, read live each time (FrameCrop.loadArtists).
 *
 * Every request goes through the net object passed in (FrameNet on the TV), which checks each
 * address against the app's one list before anything is sent. No function here ever rejects: a
 * failure gives a plain problem line and, where there is one, the bundled copy.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var listFormat = isNode ? require('./listformat.js') : root.FrameListFormat;
  var frameCrop = isNode ? require('./framecrop.js') : root.FrameCrop;
  var api = factory(config, listFormat, frameCrop);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameSources = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, FrameListFormat, FrameCrop) {
  'use strict';

  var EMPTY_INDEX = Object.freeze({
    format: FrameListFormat.FORMAT_INDEX,
    version: FrameListFormat.VERSION,
    collections: Object.freeze([])
  });

  function why(e) {
    var text = e && typeof e.message === 'string' && e.message ? e.message : 'no answer';
    return text.replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
  }

  // net.getJson as a promise that cannot throw synchronously.
  function askJson(net, url, opts) {
    try {
      if (!net || typeof net.getJson !== 'function') {
        return Promise.reject(new Error('the app cannot reach the internet here'));
      }
      return Promise.resolve(net.getJson(url, opts));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function bundledIndex(bundled) {
    var r = FrameListFormat.validateIndex(bundled && bundled.index);
    return r.ok ? r.index : null;
  }

  /*
   * loadIndex(deps { net, bundled, config? }) -> Promise<{ index, from 'github'|'bundled', problem }>.
   * Never rejects.
   */
  function loadIndex(deps) {
    var d = deps || {};
    var cfg = d.config || FrameConfig;
    var url = cfg.LIST_BASE + 'index.json';
    function fallback(reason) {
      var index = bundledIndex(d.bundled);
      if (!index) {
        return {
          index: EMPTY_INDEX,
          from: 'bundled',
          problem: 'GitHub could not be read (' + reason + ') and the copy in the app could not be used.'
        };
      }
      return {
        index: index,
        from: 'bundled',
        problem: 'GitHub could not be read (' + reason + '), so the copy in the app is used.'
      };
    }
    return askJson(d.net, url, {
      purpose: 'lists',
      maxBytes: cfg.LIMITS.maxIndexBytes,
      timeoutMs: cfg.TIMEOUTS.indexMs
    }).then(function (res) {
      var r = FrameListFormat.validateIndex(res && res.value);
      if (!r.ok) {
        return fallback('the index there is not valid: ' + why({ message: r.problems[0] }));
      }
      return {
        index: r.index,
        from: 'github',
        problem: r.problems.length ? 'Some collections were left out: ' + r.problems[0] : null
      };
    }, function (e) {
      return fallback(why(e));
    }).catch(function (e2) {
      return fallback(why(e2));
    });
  }

  function cap(items) {
    var max = FrameConfig.LIMITS.maxItemsPerCollection;
    return items.length > max ? items.slice(0, max) : items;
  }

  function collectionOf(entry) {
    return {
      id: entry && typeof entry.id === 'string' ? entry.id : '',
      title: entry && typeof entry.title === 'string' ? entry.title : '',
      subtitle: entry && typeof entry.subtitle === 'string' ? entry.subtitle : '',
      kind: entry && typeof entry.kind === 'string' ? entry.kind : ''
    };
  }

  function loadList(entry, deps) {
    var d = deps || {};
    var cfg = d.config || FrameConfig;
    var collection = collectionOf(entry);
    function fromBundled(reason) {
      var copy = d.bundled && d.bundled.lists ? d.bundled.lists[entry.file] : null;
      var r = FrameListFormat.validateList(copy, entry.id);
      if (!r.ok) {
        return {
          collection: collection,
          items: [],
          from: 'bundled',
          problem: 'This collection could not be loaded: GitHub could not be read (' + reason +
            ') and the app has no usable copy of it.'
        };
      }
      return {
        collection: collection,
        items: cap(FrameListFormat.itemsFromList(r.list, entry)),
        from: 'bundled',
        problem: 'GitHub could not be read (' + reason + '), so the copy in the app is used.'
      };
    }
    if (typeof entry.file !== 'string' || entry.file !== entry.id + '.json') {
      return Promise.resolve(fromBundled('the collection names no list file'));
    }
    return askJson(d.net, cfg.LIST_BASE + entry.file, {
      purpose: 'lists',
      maxBytes: cfg.LIMITS.maxListBytes,
      timeoutMs: cfg.TIMEOUTS.listMs
    }).then(function (res) {
      var r = FrameListFormat.validateList(res && res.value, entry.id);
      if (!r.ok) {
        return fromBundled('the list there is not valid: ' + why({ message: r.problems[0] }));
      }
      return {
        collection: collection,
        items: cap(FrameListFormat.itemsFromList(r.list, entry)),
        from: 'github',
        problem: r.problems.length ? 'Some pictures were left out: ' + r.problems[0] : null
      };
    }, function (e) {
      return fromBundled(why(e));
    }).catch(function (e2) {
      return fromBundled(why(e2));
    });
  }

  /*
   * loadCollection(entry, deps { net, bundled, config? }) ->
   *   Promise<{ collection { id, title, subtitle, kind }, items: Item[], from 'github'|'bundled'|'live', problem }>.
   * Never rejects. Items are capped at LIMITS.maxItemsPerCollection.
   */
  function loadCollection(entry, deps) {
    var collection = collectionOf(entry);
    try {
      if (!entry || typeof entry !== 'object') {
        return Promise.resolve({ collection: collection, items: [], from: 'bundled', problem: 'This collection is not known.' });
      }
      if (entry.kind === 'list') {
        return loadList(entry, deps).catch(function () {
          return { collection: collection, items: [], from: 'bundled', problem: 'This collection could not be loaded.' };
        });
      }
      if (entry.kind === 'framecrop') {
        return FrameCrop.load(entry, deps || {}).then(function (r) {
          return { collection: collection, items: cap(r.items), from: 'live', problem: r.problem };
        }).catch(function () {
          return { collection: collection, items: [], from: 'live', problem: 'The Frame Crop page could not be read.' };
        });
      }
      return Promise.resolve({ collection: collection, items: [], from: 'bundled', problem: 'This kind of collection is not known to this app.' });
    } catch (e) {
      return Promise.resolve({ collection: collection, items: [], from: 'bundled', problem: 'This collection could not be loaded.' });
    }
  }

  /*
   * loadArtists(deps { net }) -> Promise<{ entries, problem, note }>. Never rejects. The entries
   * have the shape of a Frame Crop index entry, so loadCollection reads each one as it is.
   */
  function loadArtists(deps) {
    var failed = { entries: [], problem: 'The Frame Crop site map could not be read.', note: null };
    try {
      return FrameCrop.loadArtists(deps || {}).catch(function () { return failed; });
    } catch (e) {
      return Promise.resolve(failed);
    }
  }

  // The purpose a preview is asked for with, through net.getBytes.
  function previewPurpose(item) {
    return 'preview';
  }

  return Object.freeze({
    loadIndex: loadIndex,
    loadCollection: loadCollection,
    loadArtists: loadArtists,
    previewPurpose: previewPurpose
  });
}));
