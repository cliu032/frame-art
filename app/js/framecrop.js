/*
 * Frame Art - the Frame Crop collection, read live (global FrameCrop).
 *
 * Classic script: in a page it sets the global FrameCrop; under Node it is a CommonJS module.
 * It needs FrameConfig and FrameListFormat, loaded first.
 *
 * Limits, on purpose:
 *   - It reads ONLY the public artist page (/artists/<name> on the art website), and only
 *     through the app's one network module (FrameNet, purpose 'page'), which checks the address,
 *     refuses redirects and keeps Frame Crop requests to one at a time with at least one second
 *     between them.
 *   - It uses ONLY the picture addresses that page itself contains: the schema.org ItemList of
 *     ImageObject entries (name, contentUrl, thumbnailUrl) and the page's own thumbnail links.
 *     The full picture address is the thumbnail address with /thumb/ replaced by /full/ on the
 *     same picture host. It never calls the site's own interface and never adds made-up headers.
 *   - Nothing is stored: the page, its pictures and its link list stay in memory while the
 *     collection is open. The index holds only the artist page name.
 *
 * The page and picture hosts are not written here: they come from FrameConfig.HOST_RULES, the
 * app's one list of places it may reach.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var listFormat = isNode ? require('./listformat.js') : root.FrameListFormat;
  var api = factory(config, listFormat);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameCrop = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, FrameListFormat) {
  'use strict';

  var ARTIST_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  var LOCAL_ID_OK = /[^A-Za-z0-9._-]/g;
  var LICENCE = 'public domain (as the site states)';
  var CREDIT = 'Frame Crop';
  var MAX_LD_BLOCKS = 20;
  var MAX_DEPTH = 6;

  function ruleFor(group, purpose) {
    var rules = FrameConfig.HOST_RULES;
    for (var i = 0; i < rules.length; i += 1) {
      if (rules[i].group === group && rules[i].purposes.indexOf(purpose) !== -1) {
        return rules[i];
      }
    }
    throw new Error('FrameConfig has no ' + group + ' rule for ' + purpose);
  }

  var PAGE_RULE = ruleFor('framecrop', 'page');
  var PICTURE_RULE = ruleFor('framecrop', 'picture');
  var PAGE_BASE = PAGE_RULE.scheme + '//' + PAGE_RULE.host + '/artists/';
  var PICTURE_HOST = PICTURE_RULE.host;

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Every thumbnail address on the picture host in the page text (after &amp; and \/ are undone).
  var THUMB_LINK = new RegExp('(?:https?:)?//' + escapeRegExp(PICTURE_HOST) +
    '/thumb/([a-z0-9-]+)/([^"\'\\s<>\\\\?#]+?\\.jpe?g)(?:\\?[^"\'\\s<>\\\\#]*)?(?=["\'\\s<>)\\\\,;&]|$)', 'gi');
  var LD_JSON = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;

  /*
   * pageUrl(artist) -> PAGE_BASE + artist (the art website's /artists/<artist>). Throws for a name that is
   * not lower-case words joined by single hyphens.
   */
  function pageUrl(artist) {
    if (typeof artist !== 'string' || artist.length > 100 || !ARTIST_NAME.test(artist)) {
      throw FrameConfig.frameError('bad-list', 'The Frame Crop artist page name is not allowed.');
    }
    return PAGE_BASE + artist;
  }

  function decodeText(s) {
    return String(s)
      .replace(/\\u002[fF]/g, '/')
      .replace(/\\\//g, '/')
      .replace(/&amp;/gi, '&')
      .replace(/&#x2[fF];|&#47;/g, '/');
  }

  // An address from the page: it must be on the picture host under /thumb/ or /full/ (as asked),
  // pass FrameConfig.checkUrl, and it loses any query. Returns the checked address or null.
  function pictureAddress(raw, folder, purpose) {
    if (typeof raw !== 'string') { return null; }
    var s = decodeText(raw.trim());
    if (s.indexOf('//') === 0) { s = 'https:' + s; }
    var cut = s.search(/[?#]/);
    if (cut !== -1) { s = s.slice(0, cut); }
    var r = FrameConfig.checkUrl(s, purpose);
    if (!r.ok || r.host !== PICTURE_HOST) { return null; }
    var path = r.url.slice(r.url.indexOf(PICTURE_HOST) + PICTURE_HOST.length);
    if (path.indexOf('/' + folder + '/') !== 0) { return null; }
    return r.url;
  }

  function swapFolder(url, from, to) {
    var marker = PICTURE_HOST + '/' + from + '/';
    var at = url.indexOf(marker);
    if (at === -1) { return null; }
    return url.slice(0, at) + PICTURE_HOST + '/' + to + '/' + url.slice(at + marker.length);
  }

  function segmentOf(url) {
    var m = new RegExp(escapeRegExp(PICTURE_HOST) + '/(?:thumb|full)/([^/]+)/').exec(url);
    return m ? m[1].toLowerCase() : null;
  }

  function fileStem(url) {
    var file = url.slice(url.lastIndexOf('/') + 1);
    var decoded;
    try {
      decoded = decodeURIComponent(file);
    } catch (e) {
      decoded = file;
    }
    return decoded.replace(/\.jpe?g$/i, '');
  }

  function cleanTitle(s) {
    if (typeof s !== 'string') { return ''; }
    var t = s.replace(/\s+/g, ' ').trim();
    return t.length > 200 ? t.slice(0, 197).trim() + '...' : t;
  }

  function titleFromStem(stem) {
    var t = cleanTitle(stem.replace(/_+/g, ' '));
    return t || 'Untitled';
  }

  function firstText(v) {
    if (typeof v === 'string') { return v; }
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i += 1) {
        if (typeof v[i] === 'string') { return v[i]; }
        if (v[i] && typeof v[i] === 'object' && typeof v[i].url === 'string') { return v[i].url; }
      }
      return null;
    }
    if (v && typeof v === 'object' && typeof v.url === 'string') { return v.url; }
    return null;
  }

  function hasType(node, type) {
    var t = node && node['@type'];
    return t === type || (Array.isArray(t) && t.indexOf(type) !== -1);
  }

  // ItemList objects at the top level, in @graph, in mainEntity or in hasPart.
  function findItemLists(node, depth, out) {
    if (depth > MAX_DEPTH || !node || typeof node !== 'object') { return; }
    if (Array.isArray(node)) {
      node.forEach(function (n) { findItemLists(n, depth + 1, out); });
      return;
    }
    if (hasType(node, 'ItemList')) { out.push(node); }
    ['@graph', 'mainEntity', 'hasPart'].forEach(function (k) {
      if (node[k] && typeof node[k] === 'object') { findItemLists(node[k], depth + 1, out); }
    });
  }

  function personName(v) {
    if (typeof v === 'string') { return cleanTitle(v); }
    if (Array.isArray(v)) { return personName(v[0]); }
    if (v && typeof v === 'object' && typeof v.name === 'string') { return cleanTitle(v.name); }
    return '';
  }

  /*
   * parsePage(html, entry) -> { items: Item[], problems: string[] }. Pure: it reads the text it is
   * given and nothing else. entry is the index entry { id, kind 'framecrop', title, subtitle, artist }.
   */
  function parsePage(html, entry) {
    var problems = [];
    var items = [];
    if (!entry || typeof entry.id !== 'string') {
      return { items: items, problems: ['The Frame Crop collection has no name.'] };
    }
    var text = typeof html === 'string' ? html : '';
    var max = FrameConfig.LIMITS.maxItemsPerCollection;
    var seenKeys = {};
    var usedIds = {};
    var folders = {};
    if (typeof entry.artist === 'string') { folders[entry.artist.toLowerCase()] = true; }
    var tooMany = false;

    function localIdFor(stem) {
      var base = stem.replace(LOCAL_ID_OK, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 72) || 'picture';
      var id = base;
      var n = 2;
      while (usedIds[id]) {
        id = base + '-' + n;
        n += 1;
      }
      usedIds[id] = true;
      return id;
    }

    function add(previewUrl, fullUrl, name, artist) {
      var key = FrameConfig.urlKey(fullUrl);
      if (!key || seenKeys[key]) { return; }
      if (items.length >= max) {
        tooMany = true;
        return;
      }
      var stem = fileStem(fullUrl);
      var title = cleanTitle(name) || titleFromStem(stem);
      try {
        var item = FrameListFormat.makeItem({
          collectionId: entry.id,
          localId: localIdFor(stem),
          title: title,
          artist: artist || (typeof entry.title === 'string' ? entry.title : null),
          date: null,
          credit: CREDIT,
          licence: LICENCE,
          previewUrl: previewUrl,
          fullUrl: fullUrl,
          fit: 'auto',
          crop: null,
          sourceKind: 'framecrop'
        });
        seenKeys[key] = true;
        items.push(item);
      } catch (e) {
        problems.push(e.message);
      }
    }

    // 1. The schema.org ItemList entries, first.
    var blocks = 0;
    var unusable = 0;
    var m;
    LD_JSON.lastIndex = 0;
    while ((m = LD_JSON.exec(text)) !== null && blocks < MAX_LD_BLOCKS) {
      blocks += 1;
      var data;
      try {
        data = JSON.parse(m[1].trim());
      } catch (e) {
        problems.push('One block of page data could not be read.');
        continue;
      }
      var lists = [];
      findItemLists(data, 0, lists);
      lists.forEach(function (list) {
        var els = list.itemListElement;
        if (!Array.isArray(els)) { els = els ? [els] : []; }
        els.forEach(function (el) {
          var node = el;
          if (hasType(node, 'ListItem') && node.item && typeof node.item === 'object') { node = node.item; }
          if (!node || typeof node !== 'object') { unusable += 1; return; }
          var thumb = pictureAddress(firstText(node.thumbnailUrl), 'thumb', 'preview');
          var full = pictureAddress(firstText(node.contentUrl), 'full', 'picture');
          if (!full && thumb) {
            full = pictureAddress(swapFolder(thumb, 'thumb', 'full'), 'full', 'picture');
          }
          if (!thumb || !full) { unusable += 1; return; }
          folders[segmentOf(full)] = true;
          add(thumb, full, typeof node.name === 'string' ? node.name : '', personName(node.creator || node.author));
        });
      });
    }
    if (unusable) {
      problems.push(unusable + ' entries in the page data had no usable picture address.');
    }

    // 2. The page's own thumbnail links, for pictures not in the ItemList. Only links in the same
    //    picture folders as this artist (the page name, or a folder the ItemList used).
    var page = decodeText(text);
    THUMB_LINK.lastIndex = 0;
    while ((m = THUMB_LINK.exec(page)) !== null) {
      if (!folders[m[1].toLowerCase()]) { continue; }
      var thumbUrl = pictureAddress(m[0], 'thumb', 'preview');
      if (!thumbUrl) { continue; }
      var fullUrl = pictureAddress(swapFolder(thumbUrl, 'thumb', 'full'), 'full', 'picture');
      if (!fullUrl) { continue; }
      add(thumbUrl, fullUrl, '', '');
    }

    if (tooMany) {
      problems.push('The page lists more than ' + max + ' pictures; only the first ' + max + ' are shown.');
    }
    if (!items.length) {
      problems.unshift('No pictures could be found on the Frame Crop page.');
    }
    return { items: items, problems: problems };
  }

  /*
   * load(entry, deps { net }) -> Promise<{ items, problem }>. Never rejects. One request: the
   * artist page, through net.getText with purpose 'page'. The previews are asked for later by the
   * screens, also through net (purpose 'preview'), one at a time.
   */
  function load(entry, deps) {
    var net = deps && deps.net;
    return new Promise(function (resolve) {
      var url;
      try {
        url = pageUrl(entry && entry.artist);
      } catch (e) {
        resolve({ items: [], problem: e.message });
        return;
      }
      if (!net || typeof net.getText !== 'function') {
        resolve({ items: [], problem: 'The app cannot reach the internet here.' });
        return;
      }
      var asking;
      try {
        asking = Promise.resolve(net.getText(url, {
          purpose: 'page',
          maxBytes: FrameConfig.LIMITS.maxPageBytes,
          timeoutMs: FrameConfig.TIMEOUTS.pageMs
        }));
      } catch (e2) {
        asking = Promise.reject(e2);
      }
      asking.then(function (res) {
        var parsed = parsePage(res && typeof res.text === 'string' ? res.text : '', entry);
        resolve({ items: parsed.items, problem: parsed.items.length ? null : parsed.problems[0] });
      }, function (e3) {
        var why = e3 && typeof e3.message === 'string' && e3.message ? e3.message : 'no answer';
        resolve({ items: [], problem: 'The Frame Crop page could not be read: ' + why });
      }).catch(function () {
        resolve({ items: [], problem: 'The Frame Crop page could not be read.' });
      });
    });
  }

  return Object.freeze({
    PAGE_BASE: PAGE_BASE,
    PICTURE_HOST: PICTURE_HOST,
    LICENCE: LICENCE,
    CREDIT: CREDIT,
    pageUrl: pageUrl,
    parsePage: parsePage,
    load: load
  });
}));
