/*
 * Frame Art - the Frame Crop collection, read live (global FrameCrop).
 *
 * Classic script: in a page it sets the global FrameCrop; under Node it is a CommonJS module.
 * It needs FrameConfig and FrameListFormat, loaded first.
 *
 * Limits, on purpose:
 *   - It reads ONLY the public artist page (/artists/<name> on the art website), and only
 *     through the app's one network module (FrameNet, purpose 'page'), which checks the address,
 *     refuses redirects (except the picture service's own answer, checked as net.js says) and
 *     keeps Frame Crop requests to one at a time with at least one second between them.
 *   - It uses ONLY the picture addresses that page itself contains: the schema.org ItemList of
 *     ImageObject entries (name, contentUrl, thumbnailUrl) and the page's own thumbnail links.
 *     On the picture host the full address is the thumbnail address with /thumb/ replaced by
 *     /full/. Addresses of Frame Crop's picture service are used exactly as the page gives them,
 *     only when both are usable; none is ever made or changed. Apart from that service it never
 *     calls the site's own interface and never adds made-up headers.
 *   - For Frame Crop: all artists, it reads ONLY the website's public site map (/sitemap.xml),
 *     purpose 'sitemap', through the same module and gate, and keeps only the addresses in it
 *     that pass the app's artist page rule. It never follows a site map to other site maps.
 *   - Nothing is stored: the page, its pictures and its link list stay in memory while the
 *     collection is open, and the artist list while its screen is open. The index holds only the
 *     artist page name (or, for all artists, no name from the site at all).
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
  var CREDIT_SERVICE = 'Wikimedia Commons, via Frame Crop';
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
  // Frame Crop's picture service: the one rule whose answer may be followed (FrameConfig).
  var SERVICE_RULE = (function () {
    var rules = FrameConfig.HOST_RULES;
    for (var i = 0; i < rules.length; i += 1) {
      if (rules[i].group === 'framecrop' && rules[i].redirect === 'landing') { return rules[i]; }
    }
    throw new Error('FrameConfig has no framecrop rule for the picture service');
  }());
  var SITEMAP_RULE = ruleFor('framecrop', 'sitemap');
  var SITEMAP_URL = SITEMAP_RULE.scheme + '//' + SITEMAP_RULE.host + '/sitemap.xml';
  if (!SITEMAP_RULE.pathTest.test('/sitemap.xml')) {
    throw new Error('FrameConfig has no framecrop rule for the site map');
  }
  var ARTIST_ID_PREFIX = 'framecrop-artist-';
  var ARTIST_SUBTITLE = 'Frame Crop, read live';
  var MAX_ARTISTS = 500;
  var MAX_LOCS = 50000;
  var MAX_COLLECTION_ID = 63;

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

  // An address of the picture service (its host and path), as the page gives it.
  function isServiceAddress(raw) {
    if (typeof raw !== 'string') { return false; }
    try {
      var u = new URL(raw);
      return u.hostname.toLowerCase() === SERVICE_RULE.host && SERVICE_RULE.pathTest.test(u.pathname);
    } catch (e) {
      return false;
    }
  }

  // A file name without its last ending.
  function stemOf(file) {
    return String(file).replace(/\.[A-Za-z0-9]{1,5}$/, '');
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

  // The note on pictures of the page data that are left out, or null.
  function leftOutNote(notJpeg, halfUsable) {
    var parts = [];
    if (notJpeg === 1) {
      parts.push('1 picture on this page is not a JPEG file, so it is left out.');
    } else if (notJpeg > 1) {
      parts.push(notJpeg + ' pictures on this page are not JPEG files, so they are left out.');
    }
    if (halfUsable === 1) {
      parts.push('1 picture on this page has no usable preview or full picture address, so it is left out.');
    } else if (halfUsable > 1) {
      parts.push(halfUsable + ' pictures on this page have no usable preview or full picture address, so they are left out.');
    }
    return parts;
  }

  /*
   * parsePage(html, entry) -> { items: Item[], problems: string[], note: string|null }. Pure: it
   * reads the text it is given and nothing else. entry is the index entry { id, kind 'framecrop',
   * title, subtitle, artist }. note says which pictures of the page data are left out (not JPEG
   * files, or without two usable addresses of the picture service).
   */
  function parsePage(html, entry) {
    var problems = [];
    var items = [];
    if (!entry || typeof entry.id !== 'string') {
      return { items: items, problems: ['The Frame Crop collection has no name.'], note: null };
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

    // opts (pictures of the picture service only): { stem, credit, service, expectedWidth }.
    // Without opts the picture-host rules of 1.2.0 hold.
    function add(previewUrl, fullUrl, name, artist, opts) {
      var key = FrameConfig.urlKey(fullUrl);
      if (!key || seenKeys[key]) { return; }
      if (items.length >= max) {
        tooMany = true;
        return;
      }
      var stem = opts ? opts.stem : fileStem(fullUrl);
      var title;
      if (opts && opts.service) {
        // the page's name, unless it is the Commons file name cut short (or missing)
        var n = cleanTitle(name);
        var f = titleFromStem(stem);
        title = (!n || (f.length > n.length && f.toLowerCase().indexOf(n.toLowerCase()) === 0)) ? f : n;
      } else {
        title = cleanTitle(name) || titleFromStem(stem);
      }
      try {
        var item = FrameListFormat.makeItem({
          collectionId: entry.id,
          localId: localIdFor(stem),
          title: title,
          artist: artist || (typeof entry.title === 'string' ? entry.title : null),
          date: null,
          credit: opts ? opts.credit : CREDIT,
          licence: LICENCE,
          previewUrl: previewUrl,
          fullUrl: fullUrl,
          expectedWidth: opts ? opts.expectedWidth : null,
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
    var notJpeg = 0;
    var halfUsable = 0;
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
          var rawThumb = firstText(node.thumbnailUrl);
          var rawFull = firstText(node.contentUrl);
          // a picture-host preview with a service full address: the picture-host way, as in 1.2.0
          if (isServiceAddress(rawThumb) ||
              (isServiceAddress(rawFull) && !pictureAddress(rawThumb, 'thumb', 'preview'))) {
            // the picture service: both addresses exactly as given, nothing swapped or made
            var tTarget = FrameConfig.proxyTarget(rawThumb);
            var fTarget = FrameConfig.proxyTarget(rawFull);
            if ((tTarget && !tTarget.jpeg) || (fTarget && !fTarget.jpeg)) { notJpeg += 1; return; }
            var t = FrameConfig.checkUrl(rawThumb, 'preview');
            var f = FrameConfig.checkUrl(rawFull, 'picture');
            if (!t.ok || !f.ok || t.redirect !== 'landing' || f.redirect !== 'landing') { halfUsable += 1; return; }
            add(t.url, f.url, typeof node.name === 'string' ? node.name : '', personName(node.creator || node.author),
              { stem: stemOf(fTarget.file), credit: CREDIT_SERVICE, service: true, expectedWidth: fTarget.namedWidth });
            return;
          }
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
    var leftOut = leftOutNote(notJpeg, halfUsable);
    leftOut.forEach(function (p) { problems.push(p); });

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
    return { items: items, problems: problems, note: leftOut.length ? leftOut.join(' ') : null };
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
        resolve({ items: parsed.items, problem: parsed.items.length ? parsed.note : parsed.problems[0] });
      }, function (e3) {
        var why = e3 && typeof e3.message === 'string' && e3.message ? e3.message : 'no answer';
        resolve({ items: [], problem: 'The Frame Crop page could not be read: ' + why });
      }).catch(function () {
        resolve({ items: [], problem: 'The Frame Crop page could not be read.' });
      });
    });
  }

  // ---------------------------------------------------------------- Frame Crop: all artists

  /*
   * artistTitle(name) -> the page name made readable: each part between hyphens gets a first
   * capital, joined with single spaces ('example-van-painter' -> 'Example Van Painter'). No
   * guessing: it is visibly the page name.
   */
  function artistTitle(name) {
    return String(name).split('-').filter(function (p) { return p.length > 0; }).map(function (p) {
      return p.charAt(0).toUpperCase() + p.slice(1);
    }).join(' ');
  }

  function undoXmlEscapes(s) {
    return s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, '\'')
      .replace(/&amp;/g, '&');
  }

  var SITEMAP_PROBLEMS = Object.freeze({
    notRead: 'The Frame Crop site map could not be read.',
    index: 'The Frame Crop site map points to other site maps, which the app does not read.',
    none: 'The Frame Crop site map lists no artist pages.'
  });

  // The first letter of a page name, upper case, for the note on a cut list ('#' when not a to z).
  function firstLetter(name) {
    var c = String(name).charAt(0).toUpperCase();
    return c >= 'A' && c <= 'Z' ? c : '#';
  }

  // The note on what the list leaves out: names past MAX_ARTISTS, and page names too long for an
  // id. (Names with other characters fail the page rule first and are not artist pages.) null
  // when nothing is left out.
  function sitemapNote(total, lastKept, unusable) {
    var parts = [];
    if (total > MAX_ARTISTS) {
      parts.push('The site map lists ' + total + ' artists; only the first ' + MAX_ARTISTS + ' are shown (up to the letter ' + firstLetter(lastKept) + ').');
    }
    if (unusable === 1) {
      parts.push('1 artist page has a name too long for this app, so it is left out.');
    } else if (unusable > 1) {
      parts.push(unusable + ' artist pages have names too long for this app, so they are left out.');
    }
    return parts.length ? parts.join(' ') : null;
  }

  /*
   * parseSitemap(text) -> { entries, problem, note }. Pure: plain text matching, nothing else.
   * Only the loc values are read; every one must pass the app's own artist page rule
   * (FrameConfig.checkUrl, purpose 'page', on the page host), and the name is taken from the
   * checked address. entries: { id 'framecrop-artist-<name>', kind 'framecrop', title, subtitle,
   * artist <name> }, sorted by page name, duplicates once, at most MAX_ARTISTS. note says what is
   * left out: how many names there were past the cut, and how many page names could not be used.
   */
  function parseSitemap(text) {
    var t = typeof text === 'string' ? text : '';
    if (/<sitemapindex[\s>]/i.test(t)) {
      return { entries: [], problem: SITEMAP_PROBLEMS.index, note: null };
    }
    if (!/<urlset[\s>]/i.test(t)) {
      return { entries: [], problem: SITEMAP_PROBLEMS.notRead, note: null };
    }
    var LOC = /<loc\s*>([^<]{1,2048})<\/loc\s*>/gi;
    var seen = {};
    var unusableSeen = {};
    var unusable = 0;
    var names = [];
    var looked = 0;
    var m;
    while ((m = LOC.exec(t)) !== null && looked < MAX_LOCS) {
      looked += 1;
      var loc = undoXmlEscapes(m[1].trim());
      var r = FrameConfig.checkUrl(loc, 'page');
      if (!r.ok || r.host !== PAGE_RULE.host) { continue; }
      var name;
      try {
        name = new URL(r.url).pathname.slice('/artists/'.length);
      } catch (e) {
        continue;
      }
      if (!ARTIST_NAME.test(name) || (ARTIST_ID_PREFIX + name).length > MAX_COLLECTION_ID) {
        // counted once each, so the note can say how many were left out
        if (!Object.prototype.hasOwnProperty.call(unusableSeen, name)) {
          unusableSeen[name] = true;
          unusable += 1;
        }
        continue;
      }
      if (seen[name]) { continue; }
      seen[name] = true;
      names.push(name);
    }
    if (!names.length) {
      return { entries: [], problem: SITEMAP_PROBLEMS.none, note: null };
    }
    names.sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });
    var total = names.length;
    if (total > MAX_ARTISTS) {
      names = names.slice(0, MAX_ARTISTS);
    }
    var note = sitemapNote(total, names[names.length - 1], unusable);
    return {
      entries: names.map(function (n) {
        return { id: ARTIST_ID_PREFIX + n, kind: 'framecrop', title: artistTitle(n), subtitle: ARTIST_SUBTITLE, artist: n };
      }),
      problem: null,
      note: note
    };
  }

  /*
   * loadArtists(deps { net }) -> Promise<{ entries, problem, note }>. Never rejects. One request:
   * the site map, through net.getText with purpose 'sitemap'.
   */
  function loadArtists(deps) {
    var net = deps && deps.net;
    return new Promise(function (resolve) {
      if (!net || typeof net.getText !== 'function') {
        resolve({ entries: [], problem: 'The app cannot reach the internet here.', note: null });
        return;
      }
      var asking;
      try {
        asking = Promise.resolve(net.getText(SITEMAP_URL, {
          purpose: 'sitemap',
          maxBytes: FrameConfig.LIMITS.maxSitemapBytes,
          timeoutMs: FrameConfig.TIMEOUTS.sitemapMs
        }));
      } catch (e) {
        asking = Promise.reject(e);
      }
      asking.then(function (res) {
        resolve(parseSitemap(res && typeof res.text === 'string' ? res.text : ''));
      }, function (e2) {
        var why = e2 && typeof e2.message === 'string' && e2.message ? e2.message : 'no answer';
        resolve({ entries: [], problem: 'The Frame Crop site map could not be read: ' + why, note: null });
      }).catch(function () {
        resolve({ entries: [], problem: SITEMAP_PROBLEMS.notRead, note: null });
      });
    });
  }

  return Object.freeze({
    PAGE_BASE: PAGE_BASE,
    SITEMAP_URL: SITEMAP_URL,
    ARTIST_ID_PREFIX: ARTIST_ID_PREFIX,
    MAX_ARTISTS: MAX_ARTISTS,
    MAX_LOCS: MAX_LOCS,
    PICTURE_HOST: PICTURE_HOST,
    LICENCE: LICENCE,
    CREDIT: CREDIT,
    CREDIT_SERVICE: CREDIT_SERVICE,
    pageUrl: pageUrl,
    parsePage: parsePage,
    load: load,
    artistTitle: artistTitle,
    parseSitemap: parseSitemap,
    loadArtists: loadArtists
  });
}));
