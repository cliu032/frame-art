/*
 * Frame Art - message shapes, the read allow-list, the one write, the batch latch, reply parsing
 * and key hiding for the TV's art channel (global ArtLink).
 *
 * Classic script: in a page or a classic Worker it sets the global ArtLink; under Node it is a
 * CommonJS module. It needs FrameConfig (js/config.js) loaded first. Nothing here opens a
 * connection by itself.
 *
 * Ported from the owner's test app (js/artlink.js), which proved every piece on the TV. Changed:
 *   - the read allow-list is the four reads this app needs (the version, the list, the free space);
 *   - the one-shot latch is now a batch latch: one per confirmed batch, at most 20 pictures, each
 *     picture sent at most once, and a stopped batch sends nothing more;
 *   - pairing, previews from the TV and the certificate fingerprint are gone.
 *
 * Safety design (the owner's standing limits):
 *   - sendArtRequest() is THE ONLY WebSocket send in the app. Called normally it sends only names
 *     on READ_REQUESTS, to an allowed receiver;
 *   - the upload request is on a SEPARATE frozen write allow-list and reaches that same send only
 *     through sendArtWrite(), which needs a genuine, armed, not stopped batch latch holding the
 *     picture, and marks the picture used before the send, so it can never be sent twice;
 *   - the transfer key in the TV's reply is hidden in every kept frame (hideKeys) and never shown.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.ArtLink = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  var MY_PHOTOS_CATEGORY = FrameConfig.MY_PHOTOS_CATEGORY;
  var LOOPBACK = FrameConfig.LOOPBACK;
  var WS_OPEN = 1;

  // The only art requests this app may send as reads. All of them only read.
  var READ_REQUESTS = Object.freeze([
    'api_version',                    // art API version, newer TVs
    'get_api_version',                // art API version, older TVs
    'get_content_list',               // the list of pictures
    'get_myphoto_available_memory'    // the room left in My Photos (art API 6.0; a pure read in the library)
  ]);

  // The only extra fields each read may carry.
  var ALLOWED_FIELDS = Object.freeze({
    api_version: Object.freeze([]),
    get_api_version: Object.freeze([]),
    get_content_list: Object.freeze(['category']),     // the value must be null, as proven on this TV
    get_myphoto_available_memory: Object.freeze([])
  });

  // The receiver ("to") of a request: the word host, or one client id from the current client list
  // of the art channel that is not this app.
  var RECEIVER_WORDS = Object.freeze(['host']);

  // THE WRITE ALLOW-LIST, kept apart from the reads. Exactly one request, the upload of one picture,
  // with exactly the fields the uploader's library sends for it (samsungframetv/async_art.py upload(),
  // art API 2 and later); the request, id and request_id are added by the envelope.
  var WRITE_ALLOW_LIST = Object.freeze({
    'send_image': Object.freeze(['file_type', 'conn_info', 'image_date', 'matte_id', 'portrait_matte_id', 'file_size'])
  });
  var WRITE_REQUESTS = Object.freeze(Object.keys(WRITE_ALLOW_LIST));
  var UPLOAD_REQUEST = WRITE_REQUESTS[0];

  function refused(text) {
    return new Error('refused: ' + text);
  }

  function base64Ascii(text) {
    var s = String(text);
    if (typeof btoa === 'function') {
      return btoa(unescape(encodeURIComponent(s)));
    }
    return Buffer.from(s, 'utf8').toString('base64');
  }

  function isIPv4(text) {
    var m = typeof text === 'string' ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text) : null;
    return Boolean(m) && [m[1], m[2], m[3], m[4]].every(function (p) { return Number(p) <= 255; });
  }

  function newRequestId() {
    var c = (typeof globalThis !== 'undefined' && globalThis.crypto) ? globalThis.crypto : null;
    if (c && typeof c.randomUUID === 'function') {
      return c.randomUUID();
    }
    var hex = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < 36; i += 1) {
      if (i === 8 || i === 13 || i === 18 || i === 23) {
        out += '-';
      } else if (i === 14) {
        out += '4';
      } else {
        out += hex.charAt(Math.floor(Math.random() * 16));
      }
    }
    return out;
  }

  // A random number below 2^32, as the library's random.randrange(4 * 1024 * 1024 * 1024).
  function randomConnectionId() {
    var cr = (typeof globalThis !== 'undefined' && globalThis.crypto) ? globalThis.crypto : null;
    if (cr && typeof cr.getRandomValues === 'function') {
      return cr.getRandomValues(new Uint32Array(1))[0];
    }
    return Math.floor(Math.random() * 4294967296);
  }

  function isReadRequest(name) {
    return typeof name === 'string' && READ_REQUESTS.indexOf(name) !== -1;
  }

  // 'host', 'client', or null when "to" is not allowed. who comes from sortClients().
  function receiverKind(to, who) {
    if (typeof to !== 'string' || !to) {
      return null;
    }
    if (RECEIVER_WORDS.indexOf(to) !== -1) {
      return to;
    }
    if (!who || typeof who !== 'object' || !Array.isArray(who.clients) || to === '?') {
      return null;
    }
    if (who.selfId !== null && who.selfId !== undefined && to === who.selfId) {
      return null;
    }
    for (var i = 0; i < who.clients.length; i += 1) {
      var c = who.clients[i];
      if (c && c.id === to && c.self !== true) {
        return 'client';
      }
    }
    return null;
  }

  function sameKeys(obj, names) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return false;
    }
    var keys = Object.keys(obj).sort();
    var want = names.slice().sort();
    return keys.length === want.length && keys.every(function (k, i) { return k === want[i]; });
  }

  // The envelope the library sends for a read. Throws for anything not on the read allow-list.
  function buildArtRequest(name, fields, id, to, who) {
    if (!isReadRequest(name)) {
      throw refused('"' + String(name) + '" is not a read request on the allow-list');
    }
    var receiver = (to === undefined) ? 'host' : to;
    if (!receiverKind(receiver, who)) {
      throw refused('the receiver is not host or another client from the current list');
    }
    var allowed = ALLOWED_FIELDS[name];
    var data = { request: name };
    var keys = fields ? Object.keys(fields) : [];
    for (var i = 0; i < keys.length; i += 1) {
      if (allowed.indexOf(keys[i]) === -1) {
        throw refused('field "' + keys[i] + '" is not allowed on ' + name);
      }
      if (name === 'get_content_list' && keys[i] === 'category' && fields.category !== null) {
        throw refused('the list is only asked for with category null');
      }
      data[keys[i]] = fields[keys[i]];
    }
    if (typeof id !== 'string' || !id) {
      throw refused('a request id is needed');
    }
    data.id = id;
    data.request_id = id;
    return {
      method: 'ms.channel.emit',
      params: { event: 'art_app_request', to: receiver, data: JSON.stringify(data) }
    };
  }

  // Private to this file: the one way sendArtWrite() hands its checked message to the single send
  // below. It is never exported, so no caller can reach the send with an unchecked message.
  var WRITE_GATE = { message: null };

  // THE ONLY CODE IN THE APP THAT WRITES TO A WEBSOCKET (the art channel). Reads only, to allowed
  // receivers only; the one upload request also leaves here, handed over by sendArtWrite() through
  // WRITE_GATE after its own checks.
  function sendArtRequest(socket, name, fields, id, to, who) {
    var message = (this === WRITE_GATE && WRITE_GATE.message) ? WRITE_GATE.message : buildArtRequest(name, fields, id, to, who);
    if (!socket || socket.readyState !== WS_OPEN) {
      throw refused('the art channel is not open');
    }
    socket.send(JSON.stringify(message));
    return id;
  }

  // ---------------------------------------------------------------- the batch latch

  // State of every genuine latch, kept here and not on the object, so a look-alike is refused.
  var LATCHES = new WeakMap();

  function latchError(code, text) {
    return FrameConfig.frameError(code, text);
  }

  /*
   * One latch per confirmed batch, made from the exact picture ids on the Confirm screen (at most
   * LIMITS.maxBatch, no repeats). arm() is one-way (the owner pressed Enter on Confirm); stop() is
   * one-way; each picture can be used (sent) once.
   */
  function newBatchLatch(itemIds) {
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      throw latchError('batch-empty', 'No pictures were picked.');
    }
    if (itemIds.length > FrameConfig.LIMITS.maxBatch) {
      throw latchError('batch-too-big', 'At most ' + FrameConfig.LIMITS.maxBatch + ' pictures in one go.');
    }
    var ids = {};
    for (var i = 0; i < itemIds.length; i += 1) {
      var id = itemIds[i];
      if (typeof id !== 'string' || id.length === 0) {
        throw latchError('batch-empty', 'A picture in the batch has no name.');
      }
      if (Object.prototype.hasOwnProperty.call(ids, id)) {
        throw latchError('batch-duplicate', 'The same picture is in the batch twice.');
      }
      ids[id] = false;
    }
    var state = { ids: ids, armed: false, stopped: false, reason: null };
    var latch = Object.freeze({
      arm: function () { state.armed = true; },
      isArmed: function () { return state.armed; },
      stop: function (reason) {
        if (!state.stopped) {
          state.stopped = true;
          state.reason = typeof reason === 'string' && reason ? reason : 'stopped';
        }
      },
      isStopped: function () { return state.stopped; },
      stopReason: function () { return state.reason; },
      has: function (itemId) { return typeof itemId === 'string' && Object.prototype.hasOwnProperty.call(state.ids, itemId); },
      isUsed: function (itemId) { return typeof itemId === 'string' && state.ids[itemId] === true; },
      size: itemIds.length
    });
    LATCHES.set(latch, state);
    return latch;
  }

  function latchState(latch) {
    if (!latch || typeof latch !== 'object' || !LATCHES.has(latch)) {
      return null;
    }
    return LATCHES.get(latch);
  }

  // ---------------------------------------------------------------- the one write

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  // The library's image_date: datetime.now().strftime("%Y:%m:%d %H:%M:%S"), local time.
  function imageDate(d) {
    var t = d || new Date();
    return t.getFullYear() + ':' + pad2(t.getMonth() + 1) + ':' + pad2(t.getDate()) + ' ' +
      pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ':' + pad2(t.getSeconds());
  }

  /*
   * The fields of the upload request for one JPEG of fileSize bytes, as the library builds them:
   * file_type "jpg", conn_info { d2d_mode "socket", connection_id random below 2^32, id }, image_date,
   * matte_id "none", portrait_matte_id "none", file_size. conn_info.id, id and request_id are the
   * same uuid in the library, so requestId is used for all three.
   */
  function uploadFields(fileSize, requestId, date) {
    return {
      file_type: 'jpg',
      conn_info: { d2d_mode: 'socket', connection_id: randomConnectionId(), id: requestId },
      image_date: imageDate(date),
      matte_id: 'none',
      portrait_matte_id: 'none',
      file_size: fileSize
    };
  }

  function checkWriteFields(name, fields, id) {
    var allowed = WRITE_ALLOW_LIST[name];
    if (!sameKeys(fields, allowed.slice())) {
      throw refused('the upload request needs exactly ' + allowed.join(', '));
    }
    if (fields.file_type !== 'jpg') {
      throw refused('the upload request is for one JPEG only');
    }
    if (fields.matte_id !== 'none' || fields.portrait_matte_id !== 'none') {
      throw refused('the upload request asks for no matte only');
    }
    var n = fields.file_size;
    if (typeof n !== 'number' || Math.floor(n) !== n || n < 1 || n > FrameConfig.LIMITS.maxPictureBytes) {
      throw refused('file_size is not a picture size');
    }
    if (typeof fields.image_date !== 'string' || !/^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(fields.image_date)) {
      throw refused('image_date is not in the library\'s form');
    }
    var c = fields.conn_info;
    if (!sameKeys(c, ['d2d_mode', 'connection_id', 'id']) || c.d2d_mode !== 'socket' ||
        typeof c.connection_id !== 'number' || Math.floor(c.connection_id) !== c.connection_id ||
        c.connection_id < 0 || c.connection_id >= 4294967296 || c.id !== id) {
      throw refused('conn_info is not the socket request the library sends');
    }
  }

  // The envelope of the upload request: data keys in the library's order.
  function buildArtWrite(name, fields, id, to, who) {
    if (typeof name !== 'string' || WRITE_REQUESTS.indexOf(name) === -1) {
      throw refused('"' + String(name) + '" is not on the write allow-list');
    }
    if (typeof id !== 'string' || !id) {
      throw refused('a request id is needed');
    }
    if (!receiverKind(to, who)) {
      throw refused('the receiver is not host or another client from the current list');
    }
    checkWriteFields(name, fields, id);
    var data = {
      request: name,
      file_type: fields.file_type,
      request_id: id,
      id: id,
      conn_info: { d2d_mode: fields.conn_info.d2d_mode, connection_id: fields.conn_info.connection_id, id: fields.conn_info.id },
      image_date: fields.image_date,
      matte_id: fields.matte_id,
      portrait_matte_id: fields.portrait_matte_id,
      file_size: fields.file_size
    };
    return {
      method: 'ms.channel.emit',
      params: { event: 'art_app_request', to: to, data: JSON.stringify(data) }
    };
  }

  /*
   * THE ONLY WAY TO SEND THE UPLOAD REQUEST. In this order, before anything is sent:
   *   1. the latch is genuine (made by newBatchLatch);
   *   2. it is armed (Enter on Confirm);
   *   3. it is not stopped;
   *   4. the picture is in the latch;
   *   5. the picture was not used yet;
   *   6. buildArtWrite passes (name, receiver, fields);
   *   7. the socket is open.
   * Then the picture is marked used BEFORE the send, so it can never be sent twice, even when the
   * send fails. The send itself is the app's single art socket send.
   */
  function sendArtWrite(socket, name, fields, id, to, who, latch, itemId) {
    var st = latchState(latch);
    if (!st) {
      throw refused('no batch latch for this upload');
    }
    if (!st.armed) {
      throw refused('the batch was not confirmed');
    }
    if (st.stopped) {
      throw refused('the batch was stopped');
    }
    if (typeof itemId !== 'string' || !Object.prototype.hasOwnProperty.call(st.ids, itemId)) {
      throw refused('this picture is not in the confirmed batch');
    }
    if (st.ids[itemId] === true) {
      throw refused('this picture was already sent in this batch');
    }
    var message = buildArtWrite(name, fields, id, to, who);
    if (!socket || socket.readyState !== WS_OPEN) {
      throw refused('the art channel is not open');
    }
    st.ids[itemId] = true;
    WRITE_GATE.message = message;
    try {
      return sendArtRequest.call(WRITE_GATE, socket, name, null, id, to, who);
    } finally {
      WRITE_GATE.message = null;
    }
  }

  // ---------------------------------------------------------------- parsing

  function decodeEntities(text) {
    return text
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 16)); })
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, '\'')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  // JSON held in a string (the TV nests JSON inside JSON). Some art API versions escape quotes as
  // HTML entities, so it tries again after decoding them.
  function parseJsonString(value, fallback) {
    if (value === null || value === undefined || value === '') {
      return fallback;
    }
    if (typeof value !== 'string') {
      return value;
    }
    try {
      return JSON.parse(value);
    } catch (e) {
      if (value.indexOf('&') !== -1) {
        try {
          return JSON.parse(decodeEntities(value));
        } catch (e2) {
          return fallback;
        }
      }
      return fallback;
    }
  }

  function parseFrame(text) {
    if (typeof text !== 'string') {
      return null;
    }
    try {
      var obj = JSON.parse(text);
      return (obj && typeof obj === 'object') ? obj : null;
    } catch (e) {
      return null;
    }
  }

  // d2d_service_message -> { event, requestId, data } or null.
  function parseServiceMessage(msg) {
    if (!msg || msg.event !== 'd2d_service_message') {
      return null;
    }
    var data = parseJsonString(msg.data, null);
    if (!data || typeof data !== 'object') {
      return null;
    }
    return {
      event: typeof data.event === 'string' ? data.event : '',
      requestId: data.request_id || data.id || null,
      data: data
    };
  }

  // Client list from ms.channel.connect: ids and the host flag only.
  function clientIds(msg) {
    var clients = (msg && msg.data && Array.isArray(msg.data.clients)) ? msg.data.clients : [];
    var out = [];
    for (var i = 0; i < clients.length; i += 1) {
      var c = clients[i] || {};
      out.push({ id: String(c.id || '?'), isHost: c.isHost === true });
    }
    return out;
  }

  // Who is who on the art channel: this app's own id and the others, hosts first.
  function sortClients(msg) {
    var data = (msg && msg.data && typeof msg.data === 'object') ? msg.data : {};
    var selfId = null;
    if (typeof data.id === 'string' && data.id) {
      selfId = data.id;
    } else if (typeof data.id === 'number') {
      selfId = String(data.id);
    }
    var clients = clientIds(msg).map(function (c) {
      return { id: c.id, isHost: c.isHost, self: selfId !== null && c.id === selfId };
    });
    var self = null;
    var hostOthers = [];
    var plainOthers = [];
    var seen = {};
    for (var i = 0; i < clients.length; i += 1) {
      var c = clients[i];
      if (c.self) {
        if (!self) { self = c; }
        continue;
      }
      if (c.id === '?' || seen[c.id]) {
        continue;
      }
      seen[c.id] = true;
      (c.isHost ? hostOthers : plainOthers).push(c);
    }
    return {
      selfId: selfId,
      self: self,
      clients: clients,
      others: hostOthers.concat(plainOthers),
      count: clients.length,
      hosts: clients.filter(function (c) { return c.isHost; }).length,
      selfIsHost: self ? self.isHost : null
    };
  }

  // The reply to request id (name) in one incoming message, or null. The app's own request coming
  // back is never a reply.
  function replyFor(msg, id, name) {
    if (!msg || typeof msg !== 'object' || typeof id !== 'string' || !id) {
      return null;
    }
    if (msg.event === 'art_app_request') {
      return null;
    }
    var data = parseJsonString(msg.data, null);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return null;
    }
    if (typeof data.request === 'string' && data.event === undefined) {
      return null;
    }
    var rid = data.request_id || data.id || null;
    var ev = typeof data.event === 'string' ? data.event : '';
    if (msg.event === 'd2d_service_message') {
      if (rid === id || (!rid && ev === name)) {
        return { event: ev, requestId: rid, data: data, via: msg.event };
      }
      return null;
    }
    if (rid === id) {
      return { event: ev || String(msg.event), requestId: rid, data: data, via: String(msg.event) };
    }
    return null;
  }

  // The transfer key from the TV's reply to the upload request, or null. Used only on the raw
  // frame, before the key is hidden, and only for that one request id.
  function transferKeyFrom(msg, id) {
    var sm = replyFor(msg, id, UPLOAD_REQUEST);
    if (!sm || sm.event === 'error' || sm.event === 'image_added') {
      return null;
    }
    var info = parseJsonString(sm.data.conn_info, null);
    var k = (info && typeof info === 'object') ? info.key : null;
    if (typeof k === 'number') {
      k = String(k);
    }
    return (typeof k === 'string' && /^[\x20-\x7e]{1,1024}$/.test(k)) ? k : null;
  }

  function listOf(data) {
    if (!data || typeof data !== 'object' || data.content_list === undefined) {
      return null;
    }
    var raw = data.content_list;
    var list = (raw === '' || raw === null) ? [] : parseJsonString(raw, null);
    return Array.isArray(list) ? list : null;
  }

  // Every content id of a list reply, in order, or null when unreadable. An empty content_list is
  // an empty list, as the library treats it.
  function contentIds(data) {
    var list = listOf(data);
    if (!list) {
      return null;
    }
    return list.map(function (item) { return String((item && item.content_id) || '?'); });
  }

  // { count, inMyPhotos, byCategory, ids (every id), myPhotosIds } or null.
  function summariseContentList(data) {
    var list = listOf(data);
    if (!list) {
      return null;
    }
    var byCategory = {};
    var ids = [];
    var myPhotosIds = [];
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i] || {};
      var cat = String(item.category_id || '?');
      var cid = String(item.content_id || '?');
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      ids.push(cid);
      if (cat === MY_PHOTOS_CATEGORY) {
        myPhotosIds.push(cid);
      }
    }
    return {
      count: list.length,
      inMyPhotos: myPhotosIds.length,
      byCategory: byCategory,
      ids: ids,
      myPhotosIds: myPhotosIds
    };
  }

  /*
   * conn_info from the reply (JSON in a string): the address, the port and whether the TV wants TLS.
   * The key's value is never returned; only whether it is there.
   */
  function parseConnInfo(raw) {
    var out = { ok: false, ip: null, port: null, secured: false, keyPresent: false, problem: null };
    var info = parseJsonString(raw, null);
    if (!info || typeof info !== 'object' || Array.isArray(info)) {
      out.problem = 'conn_info is missing or not readable';
      return out;
    }
    out.keyPresent = Object.prototype.hasOwnProperty.call(info, 'key') && info.key !== null && info.key !== '';
    out.ip = isIPv4(info.ip) ? info.ip : null;
    var port = Number(info.port);
    out.port = (Math.floor(port) === port && port >= 1 && port <= 65535) ? port : null;
    out.secured = info.secured === true || info.secured === 'true' || info.secured === 1;
    info = null;
    if (!out.ip) {
      out.problem = 'conn_info has no IPv4 address';
    } else if (out.port === null) {
      out.problem = 'conn_info has no usable port';
    } else {
      out.ok = true;
    }
    return out;
  }

  // ---------------------------------------------------------------- hiding and redaction

  // Every incoming art message passes through this before the app keeps it: any field named "key",
  // at any depth and inside JSON held in strings, becomes "(hidden)". The same object comes back
  // when there was no such field.
  function hideKeys(value) {
    return scrubKeys(value, 0).value;
  }

  function scrubKeys(value, depth) {
    if (depth > 6) {
      return { value: value, hidden: false };
    }
    if (typeof value === 'string') {
      if (value.indexOf('key') === -1) {
        return { value: value, hidden: false };
      }
      var parsed = parseJsonString(value, null);
      if (!parsed || typeof parsed !== 'object') {
        return { value: value, hidden: false };
      }
      var inner = scrubKeys(parsed, depth + 1);
      return inner.hidden ? { value: JSON.stringify(inner.value), hidden: true } : { value: value, hidden: false };
    }
    if (Array.isArray(value)) {
      var anyA = false;
      var outA = value.map(function (v) {
        var r = scrubKeys(v, depth + 1);
        if (r.hidden) { anyA = true; }
        return r.value;
      });
      return anyA ? { value: outA, hidden: true } : { value: value, hidden: false };
    }
    if (value && typeof value === 'object') {
      var anyO = false;
      var outO = {};
      Object.keys(value).forEach(function (k) {
        if (k === 'key') {
          outO[k] = '(hidden)';
          anyO = true;
          return;
        }
        var r = scrubKeys(value[k], depth + 1);
        if (r.hidden) { anyO = true; }
        outO[k] = r.value;
      });
      return anyO ? { value: outO, hidden: true } : { value: value, hidden: false };
    }
    return { value: value, hidden: false };
  }

  // Text backstop for the same.
  function hideKeyText(text) {
    return String(text)
      .replace(/((?:\\)*"key(?:\\)*"\s*:\s*(?:\\)*")[^"]*/g, '$1(hidden)')
      .replace(/((?:\\)*"key(?:\\)*"\s*:\s*)(-?\d+)/g, '$1"(hidden)"');
  }

  function redactText(text, secrets) {
    var out = hideKeyText(String(text)
      .replace(/token=[^&\s"'\\]*/g, 'token=(hidden)')
      .replace(/((?:\\)*"token(?:\\)*"\s*:\s*(?:\\)*")[^"\\]*/g, '$1(hidden)')
      .replace(/((?:\\)*"token(?:\\)*"\s*:\s*)(-?\d+)/g, '$1"(hidden)"'));
    var list = secrets || [];
    for (var i = 0; i < list.length; i += 1) {
      var s = list[i];
      if (typeof s === 'string' && s.length > 0) {
        out = out.split(s).join('(hidden)');
      }
    }
    return out;
  }

  function redact(value, secrets) {
    if (typeof value === 'string') {
      return redactText(value, secrets);
    }
    if (Array.isArray(value)) {
      return value.map(function (v) { return redact(v, secrets); });
    }
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        out[k] = (k === 'token' || k === 'key') ? '(hidden)' : redact(value[k], secrets);
      });
      return out;
    }
    return value;
  }

  // Backstop for anything shown on screen (the screen may be photographed): the TV's address and
  // other home addresses become words, picture ids and client ids become "(id)".
  function screenSafe(text, ownIp) {
    return String(text)
      .replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, function (ip) {
        if (ip === LOOPBACK || !FrameConfig.isTvAddress(ip)) { return ip; }
        return (ownIp && ip === ownIp) ? 'own address' : 'a home network address';
      })
      .replace(/\bMY_[A-Za-z0-9_-]+/g, '(id)')
      .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '(id)');
  }

  // The first max (default 300) characters of a value, keys and tokens removed before cutting.
  function excerpt(value, secrets, max) {
    var limit = typeof max === 'number' ? max : 300;
    if (value === undefined || value === null) {
      return '';
    }
    var v = value;
    if (typeof v === 'string') {
      var parsed = parseJsonString(v, null);
      if (parsed && typeof parsed === 'object') {
        v = parsed;
      }
    }
    var text;
    if (typeof v === 'string') {
      text = v;
    } else {
      try {
        text = JSON.stringify(redact(v, secrets));
      } catch (e) {
        text = '(data not readable)';
      }
    }
    return redactText(String(text), secrets).slice(0, limit);
  }

  return Object.freeze({
    ART_CHANNEL: FrameConfig.ART_CHANNEL,
    MY_PHOTOS_CATEGORY: MY_PHOTOS_CATEGORY,
    LOOPBACK: LOOPBACK,
    READ_REQUESTS: READ_REQUESTS,
    ALLOWED_FIELDS: ALLOWED_FIELDS,
    RECEIVER_WORDS: RECEIVER_WORDS,
    WRITE_ALLOW_LIST: WRITE_ALLOW_LIST,
    WRITE_REQUESTS: WRITE_REQUESTS,
    isReadRequest: isReadRequest,
    receiverKind: receiverKind,
    buildArtRequest: buildArtRequest,
    sendArtRequest: sendArtRequest,
    imageDate: imageDate,
    uploadFields: uploadFields,
    buildArtWrite: buildArtWrite,
    newBatchLatch: newBatchLatch,
    sendArtWrite: sendArtWrite,
    transferKeyFrom: transferKeyFrom,
    parseFrame: parseFrame,
    parseJsonString: parseJsonString,
    parseServiceMessage: parseServiceMessage,
    replyFor: replyFor,
    sortClients: sortClients,
    clientIds: clientIds,
    contentIds: contentIds,
    summariseContentList: summariseContentList,
    parseConnInfo: parseConnInfo,
    hideKeys: hideKeys,
    hideKeyText: hideKeyText,
    redact: redact,
    redactText: redactText,
    screenSafe: screenSafe,
    excerpt: excerpt,
    isIPv4: isIPv4,
    newRequestId: newRequestId,
    randomConnectionId: randomConnectionId,
    base64Ascii: base64Ascii
  });
}));
