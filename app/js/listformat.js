/*
 * Frame Art - the list and index formats (global FrameListFormat).
 *
 * Classic script: in a page it sets the global FrameListFormat; under Node it is a CommonJS
 * module (the Mac tools use it too). It needs FrameConfig (app/js/config.js), loaded first.
 *
 * It checks the index (lists/index.json) and the list files (lists/<id>.json) and turns list
 * entries into the one common item shape that every source gives the screens:
 *
 *   { id: collectionId + '/' + localId, localId, collectionId, title, artist|null, date|null,
 *     credit|null, licence|null, previewUrl, fullUrl, fullWidth|null, fullHeight|null,
 *     fullBytes|null, expectedWidth|null, fit 'auto'|'border'|'crop', crop { x, y }|null,
 *     sourceKind 'list'|'framecrop' }
 *
 * expectedWidth is the width a Frame Crop picture-service address names (only framecrop.js sets
 * it; list files never carry it).
 *
 * Every address must pass FrameConfig.checkUrl: the preview for 'preview', the full picture for
 * 'picture'. List files may never hold Frame Crop addresses: that collection is read live from
 * the public artist page each time it is opened, and nothing from it is kept anywhere. An index
 * entry of kind 'framecrop-artists' (Frame Crop: all artists) holds no address and no name from
 * that website at all: the app reads the site's public site map when it is opened.
 *
 * The formats are described in plain words in lists/README.md.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameListFormat = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  var FORMAT_INDEX = 'frame-art-index';
  var FORMAT_LIST = 'frame-art-list';
  var VERSION = 1;

  var COLLECTION_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
  var ARTIST_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  var ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
  var LIST_LICENCES = ['CC0', 'Public domain'];
  var FITS = ['auto', 'border', 'crop'];
  var KINDS = ['list', 'framecrop', 'framecrop-artists'];
  var FRAMECROP_FIELDS = ['id', 'kind', 'title', 'subtitle', 'artist'];
  var FRAMECROP_ARTISTS_FIELDS = ['id', 'kind', 'title', 'subtitle'];
  var MAX_COLLECTIONS = 100;
  var MAX_LIST_ITEMS = 500;

  function isObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function isText(v, min, max) {
    return typeof v === 'string' && v.length >= min && v.length <= max;
  }

  function isPositiveInteger(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v > 0;
  }

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }

  function badList(message) {
    return FrameConfig.frameError('bad-list', message);
  }

  function shortText(v) {
    var s = String(v);
    return s.length > 40 ? s.slice(0, 40) + '...' : s;
  }

  // ---------------------------------------------------------------- the common item shape

  function optionalText(fields, name, max) {
    var v = fields[name];
    if (v === undefined || v === null) { return null; }
    if (typeof v !== 'string') {
      throw badList('The ' + name + ' of a picture is not text.');
    }
    var t = v.trim();
    if (t.length > max) {
      throw badList('The ' + name + ' of a picture is longer than ' + max + ' characters.');
    }
    return t.length ? t : null;
  }

  function optionalSize(fields, name) {
    var v = fields[name];
    if (v === undefined || v === null) { return null; }
    if (!isPositiveInteger(v)) {
      throw badList('The ' + name + ' of a picture is not a whole number above 0.');
    }
    return v;
  }

  /*
   * makeItem(fields) -> a frozen Item, or throws FrameError 'bad-list' with plain words.
   * fields: { collectionId, localId, title, artist?, date?, credit?, licence?, previewUrl, fullUrl,
   *           fullWidth?, fullHeight?, fullBytes?, expectedWidth?, fit?, crop?,
   *           sourceKind? ('list' when missing) }
   */
  function makeItem(fields) {
    if (!isObject(fields)) {
      throw badList('A picture entry is not an object.');
    }
    var sourceKind = fields.sourceKind === undefined ? 'list' : fields.sourceKind;
    if (sourceKind !== 'list' && sourceKind !== 'framecrop') {
      throw badList('A picture has an unknown source kind.');
    }
    if (typeof fields.collectionId !== 'string' || !COLLECTION_ID.test(fields.collectionId)) {
      throw badList('A picture has a collection name that is not allowed.');
    }
    if (typeof fields.localId !== 'string' || !ITEM_ID.test(fields.localId)) {
      throw badList('A picture has a name that is not allowed: ' + shortText(fields.localId));
    }
    if (typeof fields.title !== 'string' || fields.title.trim().length < 1 || fields.title.trim().length > 200) {
      throw badList('The picture ' + fields.localId + ' has no title, or one longer than 200 characters.');
    }
    var preview = FrameConfig.checkUrl(fields.previewUrl, 'preview');
    if (!preview.ok) {
      throw badList('The preview address of ' + fields.localId + ' is not allowed: ' + preview.problem);
    }
    var full = FrameConfig.checkUrl(fields.fullUrl, 'picture');
    if (!full.ok) {
      throw badList('The picture address of ' + fields.localId + ' is not allowed: ' + full.problem);
    }
    if (sourceKind === 'list' && (preview.group === 'framecrop' || full.group === 'framecrop')) {
      throw badList('List files may not hold Frame Crop addresses (' + fields.localId + ').');
    }
    if (sourceKind === 'framecrop' && (preview.group !== 'framecrop' || full.group !== 'framecrop')) {
      throw badList('A Frame Crop picture must come from the Frame Crop picture host.');
    }
    var fit = fields.fit === undefined || fields.fit === null ? 'auto' : fields.fit;
    if (FITS.indexOf(fit) === -1) {
      throw badList('The fit of ' + fields.localId + ' must be auto, border or crop.');
    }
    var crop = null;
    if (fields.crop !== undefined && fields.crop !== null) {
      var c = fields.crop;
      if (fit !== 'crop') {
        throw badList('The picture ' + fields.localId + ' has a crop point but its fit is not crop.');
      }
      if (!isObject(c) || typeof c.x !== 'number' || typeof c.y !== 'number' ||
          !(c.x >= 0 && c.x <= 1) || !(c.y >= 0 && c.y <= 1)) {
        throw badList('The crop point of ' + fields.localId + ' must have x and y from 0 to 1.');
      }
      crop = { x: c.x, y: c.y };
    }
    var item = {
      id: fields.collectionId + '/' + fields.localId,
      localId: fields.localId,
      collectionId: fields.collectionId,
      title: fields.title.trim(),
      artist: optionalText(fields, 'artist', 200),
      date: optionalText(fields, 'date', 200),
      credit: optionalText(fields, 'credit', 200),
      licence: optionalText(fields, 'licence', 200),
      previewUrl: preview.url,
      fullUrl: full.url,
      fullWidth: optionalSize(fields, 'fullWidth'),
      fullHeight: optionalSize(fields, 'fullHeight'),
      fullBytes: optionalSize(fields, 'fullBytes'),
      expectedWidth: optionalSize(fields, 'expectedWidth'),
      fit: fit,
      crop: crop,
      sourceKind: sourceKind
    };
    return deepFreeze(item);
  }

  // ---------------------------------------------------------------- the index

  function checkIndexEntry(c, n) {
    var where = 'Collection ' + (n + 1);
    if (!isObject(c)) { return { problem: where + ' is not an object.' }; }
    if (typeof c.id !== 'string' || !COLLECTION_ID.test(c.id)) {
      return { problem: where + ' has a name (id) that is not allowed.' };
    }
    where = 'Collection ' + c.id;
    if (KINDS.indexOf(c.kind) === -1) {
      return { problem: where + ' has a kind this app does not know, so it is left out.' };
    }
    if (!isText(c.title, 1, 80) || !c.title.trim()) {
      return { problem: where + ' has no title, or one longer than 80 characters.' };
    }
    var subtitle = c.subtitle === undefined || c.subtitle === null ? '' : c.subtitle;
    if (!isText(subtitle, 0, 80)) {
      return { problem: where + ' has a subtitle longer than 80 characters.' };
    }
    if (c.kind === 'list') {
      if (c.file !== c.id + '.json') {
        return { problem: where + ' must name the file ' + c.id + '.json.' };
      }
      var out = { id: c.id, kind: 'list', title: c.title.trim(), subtitle: subtitle.trim(), file: c.file };
      if (c.count !== undefined && c.count !== null) {
        if (typeof c.count !== 'number' || Math.floor(c.count) !== c.count || c.count < 0) {
          return { problem: where + ' has a count that is not a whole number.' };
        }
        out.count = c.count;
      }
      return { entry: out };
    }
    if (c.kind === 'framecrop-artists') {
      // Frame Crop: all artists: no address and no name from the site; the list is read live
      var more = Object.keys(c).filter(function (k) { return FRAMECROP_ARTISTS_FIELDS.indexOf(k) === -1; });
      if (more.length) {
        return { problem: where + ' may hold only id, kind, title and subtitle, so it is left out.' };
      }
      return { entry: { id: c.id, kind: 'framecrop-artists', title: c.title.trim(), subtitle: subtitle.trim() } };
    }
    // kind 'framecrop': only the artist page name, nothing else from the site.
    var extra = Object.keys(c).filter(function (k) { return FRAMECROP_FIELDS.indexOf(k) === -1; });
    if (extra.length) {
      return { problem: where + ' may hold only id, kind, title, subtitle and artist, so it is left out.' };
    }
    if (typeof c.artist !== 'string' || c.artist.length > 100 || !ARTIST_NAME.test(c.artist)) {
      return { problem: where + ' has an artist page name that is not allowed.' };
    }
    return { entry: { id: c.id, kind: 'framecrop', title: c.title.trim(), subtitle: subtitle.trim(), artist: c.artist } };
  }

  /*
   * validateIndex(obj) -> { ok, index (cleaned copy, or null), problems: string[] }.
   * A bad entry is left out with a problem line; the index is ok when its frame is right and at
   * least one collection is usable.
   */
  function validateIndex(obj) {
    var problems = [];
    if (!isObject(obj)) {
      return { ok: false, index: null, problems: ['The index is not a JSON object.'] };
    }
    if (obj.format !== FORMAT_INDEX || obj.version !== VERSION) {
      return { ok: false, index: null, problems: ['The index is not a Frame Art index of version 1.'] };
    }
    if (!Array.isArray(obj.collections) || obj.collections.length < 1 || obj.collections.length > MAX_COLLECTIONS) {
      return { ok: false, index: null, problems: ['The index must list from 1 to ' + MAX_COLLECTIONS + ' collections.'] };
    }
    var seen = {};
    var collections = [];
    obj.collections.forEach(function (c, n) {
      var r = checkIndexEntry(c, n);
      if (r.problem) {
        problems.push(r.problem);
        return;
      }
      if (seen[r.entry.id]) {
        problems.push('Collection ' + r.entry.id + ' is listed twice; the second one is left out.');
        return;
      }
      seen[r.entry.id] = true;
      collections.push(r.entry);
    });
    if (!collections.length) {
      problems.push('No collection in the index can be used.');
      return { ok: false, index: null, problems: problems };
    }
    return {
      ok: true,
      index: deepFreeze({ format: FORMAT_INDEX, version: VERSION, collections: collections }),
      problems: problems
    };
  }

  // ---------------------------------------------------------------- list files

  function listItemFields(raw, listId, listLicence) {
    if (!isObject(raw)) {
      throw badList('A picture entry is not an object.');
    }
    if (typeof raw.id !== 'string' || !ITEM_ID.test(raw.id)) {
      throw badList('A picture has a name (id) that is not allowed: ' + shortText(raw.id));
    }
    if (raw.licence !== undefined && raw.licence !== null && LIST_LICENCES.indexOf(raw.licence) === -1) {
      throw badList('The licence of ' + raw.id + ' must be CC0 or Public domain.');
    }
    return {
      collectionId: listId,
      localId: raw.id,
      title: raw.title,
      artist: raw.artist,
      date: raw.date,
      credit: raw.credit,
      licence: raw.licence === undefined || raw.licence === null ? listLicence : raw.licence,
      previewUrl: raw.previewUrl,
      fullUrl: raw.fullUrl,
      fullWidth: raw.fullWidth,
      fullHeight: raw.fullHeight,
      fullBytes: raw.fullBytes,
      fit: raw.fit === undefined ? 'auto' : raw.fit,
      crop: raw.crop,
      sourceKind: 'list'
    };
  }

  function isFrameCropAddress(v) {
    if (typeof v !== 'string') { return false; }
    var a = FrameConfig.checkUrl(v, 'preview');
    var b = FrameConfig.checkUrl(v, 'page');
    var c = FrameConfig.checkUrl(v, 'sitemap');
    if ((a.ok && a.group === 'framecrop') || (b.ok && b.group === 'framecrop') || (c.ok && c.group === 'framecrop')) {
      return true;
    }
    // any address on a Frame Crop host, even one the app would refuse (the picture service)
    var host = null;
    try { host = new URL(v).hostname.toLowerCase(); } catch (e) { host = null; }
    if (host === null) { return false; }
    return FrameConfig.HOST_RULES.some(function (r) { return r.group === 'framecrop' && r.host === host; });
  }

  /*
   * validateList(obj, expectedId) -> { ok, list (cleaned copy with items checked), problems }.
   * A bad picture entry is left out with a problem line. A Frame Crop address anywhere in the
   * items refuses the whole file: list files may never hold that site's pictures.
   */
  function validateList(obj, expectedId) {
    var problems = [];
    function fail(p) {
      problems.push(p);
      return { ok: false, list: null, problems: problems };
    }
    if (!isObject(obj)) { return fail('The list is not a JSON object.'); }
    if (obj.format !== FORMAT_LIST || obj.version !== VERSION) {
      return fail('The list is not a Frame Art list of version 1.');
    }
    if (typeof obj.id !== 'string' || !COLLECTION_ID.test(obj.id)) {
      return fail('The list has a name (id) that is not allowed.');
    }
    if (expectedId !== undefined && expectedId !== null && obj.id !== expectedId) {
      return fail('The list is named ' + obj.id + ', not ' + expectedId + '.');
    }
    if (!isText(obj.title, 1, 120) || !obj.title.trim()) {
      return fail('The list has no title, or one longer than 120 characters.');
    }
    if (LIST_LICENCES.indexOf(obj.licence) === -1) {
      return fail('The list licence must be CC0 or Public domain.');
    }
    if (!Array.isArray(obj.items) || obj.items.length < 1 || obj.items.length > MAX_LIST_ITEMS) {
      return fail('The list must hold from 1 to ' + MAX_LIST_ITEMS + ' pictures.');
    }
    for (var i = 0; i < obj.items.length; i += 1) {
      var it = obj.items[i];
      if (isObject(it) && (isFrameCropAddress(it.previewUrl) || isFrameCropAddress(it.fullUrl))) {
        return fail('List files may not hold Frame Crop addresses, so this list is not used.');
      }
    }
    var seen = {};
    var items = [];
    obj.items.forEach(function (raw) {
      var item;
      try {
        item = makeItem(listItemFields(raw, obj.id, obj.licence));
      } catch (e) {
        problems.push(e.message);
        return;
      }
      if (seen[item.localId]) {
        problems.push('The picture ' + item.localId + ' is listed twice; the second one is left out.');
        return;
      }
      seen[item.localId] = true;
      items.push(raw);
    });
    if (!items.length) {
      return fail('No picture in the list can be used.');
    }
    var list = {
      format: FORMAT_LIST,
      version: VERSION,
      id: obj.id,
      title: obj.title.trim(),
      source: typeof obj.source === 'string' ? obj.source : null,
      licence: obj.licence,
      madeAt: typeof obj.madeAt === 'string' ? obj.madeAt : null,
      madeBy: typeof obj.madeBy === 'string' ? obj.madeBy : null,
      items: items.map(function (raw) {
        var keep = {};
        ['id', 'title', 'artist', 'date', 'credit', 'licence', 'previewUrl', 'fullUrl',
          'fullWidth', 'fullHeight', 'fullBytes', 'fit', 'crop'].forEach(function (k) {
          if (raw[k] !== undefined) { keep[k] = raw[k]; }
        });
        return keep;
      })
    };
    return { ok: true, list: deepFreeze(list), problems: problems };
  }

  /*
   * itemsFromList(list, entry) -> Item[]. The list is checked first (validateList), so a list
   * that is not valid gives no items. entry is the index entry (its id must equal the list id).
   */
  function itemsFromList(list, entry) {
    var expected = entry && typeof entry.id === 'string' ? entry.id : undefined;
    var r = validateList(list, expected);
    if (!r.ok) { return []; }
    return r.list.items.map(function (raw) {
      return makeItem(listItemFields(raw, r.list.id, r.list.licence));
    });
  }

  return Object.freeze({
    FORMAT_INDEX: FORMAT_INDEX,
    FORMAT_LIST: FORMAT_LIST,
    VERSION: VERSION,
    validateIndex: validateIndex,
    validateList: validateList,
    itemsFromList: itemsFromList,
    makeItem: makeItem
  });
}));
