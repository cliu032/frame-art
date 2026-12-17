/*
 * Frame Art - the link to the TV's art service (global FrameArtService).
 *
 * Opens the art channel on the TV itself (ws://127.0.0.1:8001, no token, as proven on the TV),
 * finds the client that answers (on the TV the word "host" gets no answer, the other host client
 * answers at once), and offers the reads (version, picture list, free space) and uploadOne, the
 * single caller of ArtLink.sendArtWrite in the app.
 *
 * This is the only file that opens a WebSocket. Every frame passes ArtLink.hideKeys before it is
 * kept; the transfer key is taken from the raw reply frame of one upload request only, and goes
 * only into the one upload Worker message.
 *
 * Classic script: global FrameArtService on the TV, a CommonJS module under Node. Needs FrameConfig,
 * ArtLink and ArtUpload.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var artLink = isNode ? require('./artlink.js') : root.ArtLink;
  var upload = isNode ? require('./upload.js') : root.ArtUpload;
  var api = factory(config, artLink, upload);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameArtService = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, ArtLink, ArtUpload) {
  'use strict';

  var CHECK_BY_HAND = ' Check My Photos by hand.';

  function errText(e) {
    return String((e && e.message) || e).slice(0, 160);
  }

  function fail(code, message, extra) {
    return FrameConfig.frameError(code, message, extra);
  }

  function timeoutsFrom(over) {
    var t = {};
    Object.keys(FrameConfig.TIMEOUTS).forEach(function (k) { t[k] = FrameConfig.TIMEOUTS[k]; });
    if (over && typeof over === 'object') {
      Object.keys(over).forEach(function (k) {
        if (typeof over[k] === 'number' && over[k] >= 0) { t[k] = over[k]; }
      });
    }
    return t;
  }

  // Wraps the one WebSocket: notes open, close, and every frame (keys hidden), and lets a step wait
  // for a condition. A tap sees each readable frame BEFORE keys are hidden; it is set only for the
  // reply to one upload request and cleared right after it.
  // onFrame (when set) sees each kept frame, keys already hidden, before any waiter does.
  function watchSocket(ws, setT, clearT) {
    var st = { ws: ws, opened: false, closed: false, errored: false, closeCode: null, messages: [], tap: null, onFrame: null };
    var waiters = [];
    function notify() {
      waiters.slice().forEach(function (w) { w(); });
    }
    function on(name, fn) {
      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener(name, fn);
      } else {
        ws['on' + name] = fn;
      }
    }
    on('open', function () { st.opened = true; notify(); });
    on('message', function (ev) {
      var data = ev ? ev.data : null;
      var m = typeof data === 'string' ? ArtLink.parseFrame(data) : null;
      if (m && typeof st.tap === 'function') {
        try { st.tap(m); } catch (e) { /* a tap must never break the socket */ }
      }
      if (!m) {
        m = typeof data === 'string' ? { event: '(unreadable text frame)', data: ArtLink.hideKeyText(data).slice(0, 300) } : { event: '(binary frame)' };
      } else {
        m = ArtLink.hideKeys(m);
      }
      st.messages.push(m);
      if (typeof st.onFrame === 'function') {
        try { st.onFrame(m); } catch (e) { /* a watcher must never break the socket */ }
      }
      notify();
    });
    on('error', function () { st.errored = true; notify(); });
    on('close', function (ev) {
      st.closed = true;
      st.closeCode = ev && typeof ev.code === 'number' ? ev.code : null;
      notify();
    });

    // check() returns undefined to keep waiting, anything else to finish. A time-out gives { timeout: true }.
    st.waitFor = function (check, ms) {
      return new Promise(function (resolve) {
        var done = false;
        var timer = null;
        var w = function () {
          if (done) { return; }
          var v;
          try {
            v = check();
          } catch (e) {
            v = { kind: 'error', error: errText(e) };
          }
          if (v !== undefined) {
            finish(v);
          }
        };
        var finish = function (v) {
          if (done) { return; }
          done = true;
          if (timer !== null) { clearT(timer); }
          var i = waiters.indexOf(w);
          if (i !== -1) { waiters.splice(i, 1); }
          resolve(v);
        };
        waiters.push(w);
        timer = setT(function () { finish({ timeout: true }); }, Math.max(0, ms));
        w();
      });
    };

    // Makes every waiter check again (for a wait that also depends on time).
    st.poke = notify;

    st.isOpen = function () {
      return !st.closed && ws.readyState === 1;
    };

    st.close = function () {
      try {
        if (ws.readyState === 0 || ws.readyState === 1) {
          ws.close(1000, 'done');
        }
      } catch (e) {
        // closing must never break the app
      }
    };
    return st;
  }

  // The receivers to try, in order: each other host client (never this app), then the word host,
  // then the other clients. Labels are plain words, never ids.
  function receiverOrder(who) {
    var others = (who && who.others) ? who.others : [];
    var hostOthers = others.filter(function (c) { return c.isHost; });
    var plainOthers = others.filter(function (c) { return !c.isHost; });
    var list = [];
    hostOthers.forEach(function (c, i) {
      list.push({ to: c.id, kind: 'client', label: hostOthers.length === 1 ? 'the other host client' : 'other host client ' + (i + 1) });
    });
    list.push({ to: 'host', kind: 'host', label: 'host' });
    plainOthers.forEach(function (c, i) {
      list.push({ to: c.id, kind: 'client', label: plainOthers.length === 1 ? 'the other client' : 'other client ' + (i + 1) });
    });
    return list;
  }

  function tvErrorWords(code) {
    var c = String(code);
    if (c === '-11') { return 'My Photos is full'; }
    if (c === '-14') { return 'the TV\'s storage is full'; }
    return 'the TV answered error ' + c.slice(0, 12);
  }

  function apiMajor(version) {
    var m = /^(\d+)/.exec(String(version || ''));
    return m ? Number(m[1]) : null;
  }

  function contentIdOf(sm) {
    return sm.data.content_id !== undefined && sm.data.content_id !== null ? String(sm.data.content_id) : null;
  }

  // The TV's own word that it added the picture of one upload: a service message whose event is the
  // upload request's name and which carries that request's id and the new content id. (This TV
  // sends it next to an image_added that has no request id.)
  function isCompletion(sm) {
    return Boolean(sm) && sm.event === ArtLink.WRITE_REQUESTS[0] && sm.requestId !== null &&
      sm.requestId !== undefined && contentIdOf(sm) !== null;
  }

  /*
   * The bookkeeping of uploads that ended unclear, kept apart from any one link: main.js makes one
   * book and passes it to every connect(), so a link that is replaced does not lose it, and a late
   * confirmation on the new link is still never credited to the next picture.
   *   abandoned: [{ id, at, link, from }] uploads whose bytes may have reached the TV but that were
   *              not confirmed (from: the message index on its own link when the request went out);
   *   owned: { contentId: at } content ids that a confirmation with a request id has named;
   *   completionsSeen: this TV has been seen to name the request id when it adds a picture.
   */
  function newBook() {
    return { abandoned: [], owned: {}, completionsSeen: false };
  }

  function isBook(b) {
    return Boolean(b) && typeof b === 'object' && Array.isArray(b.abandoned) && Boolean(b.owned) && typeof b.owned === 'object';
  }

  /*
   * connect(deps) -> Promise of a session, or rejects with a FrameError
   * ('no-connect' | 'refused' | 'no-answer' | 'closed' | 'timeout').
   * deps: { WebSocket, setTimeout, clearTimeout, now?, url?, timeouts?, ownIp, startWorker, book? }
   */
  function connect(deps) {
    var d = deps || {};
    var setT = d.setTimeout || setTimeout;
    var clearT = d.clearTimeout || clearTimeout;
    var now = typeof d.now === 'function' ? d.now : function () { return Date.now(); };
    var t = timeoutsFrom(d.timeouts);
    var url = d.url || FrameConfig.artChannelUrl();
    var ownIp = (typeof d.ownIp === 'string' && FrameConfig.isTvAddress(d.ownIp)) ? d.ownIp : null;
    var ws;
    try {
      ws = new d.WebSocket(url);
    } catch (e) {
      return Promise.reject(fail('no-connect', 'The TV link could not be opened.'));
    }
    var s = watchSocket(ws, setT, clearT);
    var who = null;
    var receiver = null;
    var apiVersion = null;
    // Uploads that ended unclear AFTER their request went out are kept in the book (see newBook):
    // the TV may still add the picture later and say so with an image_added that carries no
    // request id. Such a late event must never be taken as the confirmation of a later picture.
    var book = isBook(d.book) ? d.book : newBook();
    // This link, to tell its message indices from those of an earlier link in the book.
    var link = {};
    // Indices of this link's messages already matched to an upload (current or abandoned).
    var claimed = {};

    s.onFrame = function (m) {
      if (!m) { return; }
      if (isCompletion(ArtLink.parseServiceMessage(m))) { book.completionsSeen = true; }
      // The art service's client this app talks to has left the channel: the link can no longer
      // be used, so it counts as closed (a later batch makes a new link first).
      if (!receiver || receiver.kind !== 'client' || m.event !== 'ms.channel.clientDisconnect') { return; }
      var gone = (m.data && typeof m.data === 'object') ? m.data.id : null;
      if (gone !== undefined && gone !== null && String(gone) === receiver.to) {
        s.closed = true;
        s.close();
      }
    };

    // One read, addressed to rc, then wait for its reply.
    function read(name, fields, rc, ms) {
      var id = ArtLink.newRequestId();
      var start = s.messages.length;
      if (!s.isOpen()) {
        return Promise.resolve({ kind: 'closed' });
      }
      try {
        ArtLink.sendArtRequest(ws, name, fields || null, id, rc.to, who);
      } catch (e) {
        return Promise.resolve({ kind: 'refused', error: errText(e) });
      }
      return s.waitFor(function () {
        for (var i = start; i < s.messages.length; i += 1) {
          var sm = ArtLink.replyFor(s.messages[i], id, name);
          if (!sm) { continue; }
          if (sm.event === 'error') {
            return { kind: 'error', code: sm.data.error_code !== undefined ? String(sm.data.error_code) : '?' };
          }
          return { kind: 'reply', data: sm.data };
        }
        if (s.closed) { return { kind: 'closed' }; }
        return undefined;
      }, ms).then(function (r) {
        return r.timeout ? { kind: 'timeout' } : r;
      });
    }

    function versionOf(data) {
      var v = data && (data.version !== undefined ? data.version : data.api_version);
      return (typeof v === 'string' || typeof v === 'number') ? String(v).slice(0, 40) : null;
    }

    // api_version, then get_api_version. Resolves { answered, version, closed }.
    function versionFrom(rc) {
      return read('api_version', null, rc, t.artReadMs).then(function (v1) {
        if (v1.kind === 'reply') { return { answered: true, version: versionOf(v1.data) }; }
        if (v1.kind === 'closed') { return { answered: false, closed: true }; }
        if (v1.kind === 'refused') { return { answered: false }; }
        return read('get_api_version', null, rc, t.artReadMs).then(function (v2) {
          if (v2.kind === 'reply') { return { answered: true, version: versionOf(v2.data) }; }
          if (v2.kind === 'closed') { return { answered: false, closed: true }; }
          if (v1.kind === 'error' || v2.kind === 'error') { return { answered: true, version: null }; }
          return { answered: false };
        });
      });
    }

    function findReceiver() {
      var order = receiverOrder(who);
      var i = 0;
      function next() {
        if (i >= order.length) {
          return Promise.reject(fail('no-answer', 'The TV\'s art service did not answer.'));
        }
        var rc = order[i];
        i += 1;
        return versionFrom(rc).then(function (r) {
          if (r.answered) {
            receiver = rc;
            apiVersion = r.version;
            return rc;
          }
          if (r.closed) {
            return Promise.reject(fail('closed', 'The TV closed the link.'));
          }
          return next();
        });
      }
      return next();
    }

    function giveUp(e) {
      s.close();
      throw e;
    }

    var session = {
      get apiVersion() { return apiVersion; },
      get receiver() { return receiver ? { kind: receiver.kind, label: receiver.label } : null; },
      isOpen: function () { return s.isOpen(); },
      contentList: contentList,
      freeSpace: freeSpace,
      uploadOne: uploadOne,
      // Every kept frame as text (keys already hidden), for tests and troubleshooting only.
      keptText: function () { return s.messages.map(function (m) { return JSON.stringify(m); }).join('\n'); },
      close: function () { s.close(); }
    };

    // { ids, myPhotosIds, count, myPhotosCount, byCategory }
    function contentList() {
      if (!receiver) {
        return Promise.reject(fail('closed', 'The TV link is not ready.'));
      }
      return read('get_content_list', { category: null }, receiver, t.artListMs).then(function (r) {
        if (r.kind === 'error') {
          throw fail('tv-error', 'The TV answered error ' + r.code.slice(0, 12) + ' to the list request.', { tvErrorCode: r.code });
        }
        if (r.kind === 'timeout') {
          throw fail('timeout', 'The TV did not send its list of pictures in time.');
        }
        if (r.kind === 'closed') {
          throw fail('closed', 'The TV link closed.');
        }
        if (r.kind !== 'reply') {
          throw fail('refused', 'The list request was not sent.');
        }
        var sum = ArtLink.summariseContentList(r.data);
        if (!sum) {
          throw fail('bad-reply', 'The TV\'s list of pictures could not be read.');
        }
        return {
          ids: sum.ids,
          myPhotosIds: sum.myPhotosIds,
          count: sum.count,
          myPhotosCount: sum.inMyPhotos,
          byCategory: sum.byCategory
        };
      });
    }

    // { availableBytes, systemLow } or null. Never rejects.
    function freeSpace() {
      var major = apiMajor(apiVersion);
      if (!receiver || major === null || major < 6) {
        return Promise.resolve(null);
      }
      return read('get_myphoto_available_memory', null, receiver, t.artReadMs).then(function (r) {
        if (r.kind !== 'reply') { return null; }
        var n = Number(r.data.available_memory_byte);
        if (r.data.available_memory_byte === undefined || r.data.available_memory_byte === null || !isFinite(n) || n < 0) {
          return null;
        }
        var low = r.data.is_system_memory_insufficient;
        return { availableBytes: n, systemLow: low === true || low === 'true' };
      }, function () { return null; });
    }

    function result(itemId, state, extra) {
      var r = { itemId: itemId, state: state, contentId: null, tvErrorCode: null, reason: null, bytesSent: 0, seconds: 0, stopBatch: false, couldNotArrive: false };
      Object.keys(extra || {}).forEach(function (k) { r[k] = extra[k]; });
      return r;
    }

    // Starts the one Worker, hands it the message (the picture transferred) and waits for its
    // result until untilMs. The Worker is terminated in every case.
    function runWorker(msg, untilMs) {
      var w;
      try {
        w = d.startWorker();
      } catch (e) {
        return Promise.resolve({ error: 'the upload helper could not start', notStarted: true });
      }
      if (!w || typeof w.postMessage !== 'function') {
        return Promise.resolve({ error: 'the upload helper could not start', notStarted: true });
      }
      return new Promise(function (resolve) {
        var done = false;
        var timer = null;
        var finish = function (v) {
          if (done) { return; }
          done = true;
          if (timer !== null) { clearT(timer); }
          try { w.terminate(); } catch (e) { /* nothing else to do */ }
          resolve(v);
        };
        w.onmessage = function (ev) {
          var m = ev ? ev.data : null;
          if (m && typeof m === 'object' && m.type === 'result') {
            finish({ result: m.result });
          }
        };
        w.onerror = function (ev) {
          if (ev && typeof ev.preventDefault === 'function') { try { ev.preventDefault(); } catch (e) { /* ignore */ } }
          finish({ error: 'the upload helper stopped with an error' });
        };
        timer = setT(function () { finish({ timedOut: true }); }, Math.max(0, untilMs));
        try {
          w.postMessage(msg, [msg.picture]);
        } catch (e) {
          finish({ error: 'the upload helper did not take the picture', notStarted: true });
        }
      });
    }

    // An abandoned upload's message index on THIS link: an upload from an earlier link was sent
    // before every message of this one.
    function fromOf(a) {
      return a.link === link ? a.from : 0;
    }

    function prune() {
      var cutoff = now() - t.lateImageAddedMs;
      book.abandoned = book.abandoned.filter(function (a) { return a && a.at >= cutoff; });
      Object.keys(book.owned).forEach(function (cid) {
        if (book.owned[cid] < cutoff) { delete book.owned[cid]; }
      });
    }

    function settleAbandoned(requestId) {
      for (var j = 0; j < book.abandoned.length; j += 1) {
        if (book.abandoned[j].id === requestId) {
          book.abandoned.splice(j, 1);
          return true;
        }
      }
      return false;
    }

    /*
     * The TV's confirmation for the upload with request id `id` (sent at message index `start`).
     * Returns { kind: 'added', contentId } when it is certain, { kind: 'candidate', index,
     * contentId } for an image_added with no request id that may be this upload's, or undefined.
     *  1. A completion (the upload request's name, a request id, a content id) is preferred: with
     *     this id it confirms this upload; with any other id (an unclear upload's, which it then
     *     settles, or another app's) it sets its content id aside, never this upload's. Either way
     *     the image_added with the same content id is paired to it and given to nobody else.
     *  2. An image_added with this id confirms this upload; with an unclear upload's id it settles
     *     that one; with any other id it confirms nobody here.
     *  3. An image_added with no id is first given to the oldest unclear upload of the last few
     *     minutes that was sent before it; only when there is none may it be this upload's.
     * So a late event never confirms the wrong picture: at worst this picture ends unclear and the
     * owner checks My Photos by hand.
     */
    function matchImageAdded(id, start) {
      prune();
      var from = start;
      book.abandoned.forEach(function (a) { var f = fromOf(a); if (f < from) { from = f; } });
      var i;
      var sm;
      var cid;
      var mine = null;      // { contentId } once this upload is confirmed
      for (i = from; i < s.messages.length; i += 1) {
        if (claimed[i]) { continue; }
        sm = ArtLink.parseServiceMessage(s.messages[i]);
        if (!isCompletion(sm)) { continue; }
        cid = contentIdOf(sm);
        if (String(sm.requestId) === id && i >= start) {
          claimed[i] = true;
          book.owned[cid] = now();
          if (mine === null) { mine = { contentId: cid }; }
        } else if (String(sm.requestId) !== id) {
          // another upload's completion (an unclear one of ours, or another app's): its content id
          // is never this picture's, and its id-less image_added is paired to it
          settleAbandoned(String(sm.requestId));
          claimed[i] = true;
          book.owned[cid] = now();
        }
      }
      var candidate = null;
      for (i = from; i < s.messages.length; i += 1) {
        if (claimed[i]) { continue; }
        sm = ArtLink.parseServiceMessage(s.messages[i]);
        if (!sm || sm.event !== 'image_added') { continue; }
        cid = contentIdOf(sm);
        if (cid !== null && Object.prototype.hasOwnProperty.call(book.owned, cid)) {
          claimed[i] = true;    // the other half of a completion already matched
          continue;
        }
        if (sm.requestId) {
          if (String(sm.requestId) === id && i >= start) {
            claimed[i] = true;
            if (mine === null) { mine = { contentId: cid }; }
          } else if (settleAbandoned(String(sm.requestId))) {
            claimed[i] = true;
          }
          continue;
        }
        var j;
        for (j = 0; j < book.abandoned.length; j += 1) {
          if (fromOf(book.abandoned[j]) <= i) { break; }
        }
        if (j < book.abandoned.length) {
          book.abandoned.splice(j, 1);
          claimed[i] = true;
          continue;
        }
        if (i >= start && candidate === null && mine === null) {
          candidate = { kind: 'candidate', index: i, contentId: cid };
        }
      }
      if (mine !== null) {
        return { kind: 'added', contentId: mine.contentId };
      }
      return candidate || undefined;
    }

    /*
     * uploadOne(prepared, latch, onStage) -> Promise of an UploadResult; never rejects, never
     * loops, never sends a second request. prepared: { itemId, bytes (ArrayBuffer), byteLength }.
     */
    function uploadOne(prepared, latch, onStage) {
      var started = now();
      var p = prepared || {};
      var itemId = typeof p.itemId === 'string' ? p.itemId : '';
      var stage = function (name) {
        if (typeof onStage === 'function') {
          try { onStage(name); } catch (e) { /* the screen must not stop the upload */ }
        }
      };
      var seconds = function () { return Math.round((now() - started) / 100) / 10; };
      var before = function (reason) {
        var stopped = Boolean(latch && typeof latch.isStopped === 'function' && latch.isStopped());
        return Promise.resolve(result(itemId, 'failed-before-sending', { reason: reason, stopBatch: stopped, seconds: seconds() }));
      };
      // Only used once the request has gone out. When the picture's bytes may have reached the TV
      // (mayHaveArrived === true: the Worker was started and did not report a short send), the TV
      // may still add it later, so a later image_added with no request id is kept apart from the
      // next pictures' confirmations, and the owner is asked to check My Photos by hand. When the
      // TV cannot have the picture (no answer, a closed link, an unusable answer, a refused
      // address, a Worker that could not start, a short send), nothing is kept (otherwise the next
      // picture's own id-less confirmation would be used up by an upload that never arrived) and
      // the result carries couldNotArrive: the batch then records nothing for it.
      var unclear = function (reason, extra, mayHaveArrived) {
        if (mayHaveArrived === true) {
          book.abandoned.push({ id: id, at: now(), link: link, from: start });
          return result(itemId, 'sent-not-confirmed', Object.assign({ reason: reason + CHECK_BY_HAND, stopBatch: true, seconds: seconds() }, extra || {}));
        }
        return result(itemId, 'sent-not-confirmed', Object.assign({ reason: reason, stopBatch: true, couldNotArrive: true, seconds: seconds() }, extra || {}));
      };

      var check = ArtUpload.checkJpeg(p.bytes, FrameConfig.LIMITS.maxPictureBytes);
      if (!(p.bytes instanceof ArrayBuffer) || !check.ok) {
        return before('the picture is not a usable JPEG (' + (check.problem || 'no bytes') + ')');
      }
      if (!receiver || !s.isOpen()) {
        return before('the TV link is not open');
      }
      var byteLength = p.bytes.byteLength;
      var id = ArtLink.newRequestId();
      var fields = ArtLink.uploadFields(byteLength, id);
      var start = s.messages.length;
      var transferKey = null;
      var workerStarted = false;
      s.tap = function (m) {
        if (transferKey === null) { transferKey = ArtLink.transferKeyFrom(m, id); }
      };
      stage('asking');
      try {
        ArtLink.sendArtWrite(ws, 'send_image', fields, id, receiver.to, who, latch, itemId);
      } catch (e) {
        s.tap = null;
        return before('the app did not send it (' + errText(e).replace(/^refused: /, '') + ')');
      }

      return s.waitFor(function () {
        for (var i = start; i < s.messages.length; i += 1) {
          var sm = ArtLink.replyFor(s.messages[i], id, ArtLink.WRITE_REQUESTS[0]);
          if (!sm || sm.event === 'image_added') { continue; }
          if (sm.event === 'error') {
            return { kind: 'error', code: sm.data.error_code !== undefined ? String(sm.data.error_code) : '?' };
          }
          return { kind: 'reply', data: sm.data };
        }
        if (s.closed) { return { kind: 'closed' }; }
        return undefined;
      }, t.uploadReplyMs).then(function (reply) {
        s.tap = null;
        if (reply.timeout) {
          transferKey = null;
          return unclear('The TV did not answer the request.');
        }
        if (reply.kind === 'closed') {
          transferKey = null;
          return unclear('The TV link closed before the TV answered.');
        }
        if (reply.kind === 'error') {
          transferKey = null;
          return result(itemId, 'refused-by-tv', { tvErrorCode: reply.code, reason: tvErrorWords(reply.code), stopBatch: true, seconds: seconds() });
        }
        if (reply.kind !== 'reply') {
          transferKey = null;
          return unclear('The TV\'s answer could not be read.');
        }
        var ci = ArtLink.parseConnInfo(reply.data.conn_info);
        if (!ci.ok || !ci.keyPresent || !transferKey) {
          transferKey = null;
          return unclear('The TV\'s answer could not be used.');
        }
        var target = (ci.ip === FrameConfig.LOOPBACK || (ownIp !== null && ci.ip === ownIp)) ? ci.ip : null;
        if (target === null || ci.port < 1024) {
          transferKey = null;
          return unclear('The TV named a transfer address the app does not allow, so nothing was sent to it.');
        }
        var mb = Math.ceil(byteLength / 1e6);
        var budget = Math.min(t.workerMaxMs, t.workerBaseMs + t.workerPerMbMs * mb);
        var msg = {
          mode: 'upload',
          ownIp: target,
          port: ci.port,
          secured: ci.secured,
          key: transferKey,
          picture: p.bytes,
          fileType: 'jpg',
          budgetMs: Math.max(1000, budget - 1000)
        };
        transferKey = null;
        stage('sending');
        workerStarted = true; // from here the picture's bytes may reach the TV
        var running = runWorker(msg, budget);
        msg.key = null;
        msg.picture = null;
        return running.then(function (out) {
          var up = (out.result && out.result.upload) ? out.result.upload : null;
          var sent = up && typeof up.bytesSent === 'number' ? up.bytesSent : 0;
          if (!up) {
            return unclear(out.timedOut ? 'The upload helper did not finish in time.' : 'The upload helper stopped (' + (out.error || 'no result') + ').', undefined, out.notStarted !== true);
          }
          if (up.ok !== true || up.bytesSent !== byteLength) {
            // a short send cannot become a picture; when every byte went and only the end failed, the TV may still add it
            return unclear('The picture could not be sent in full (' + sent + ' of ' + byteLength + ' bytes).', { bytesSent: sent }, sent === byteLength);
          }
          stage('waiting');
          // An image_added with no request id is held back while this TV, known to name the
          // request id when it adds a picture, may still send this upload's own confirmation.
          var graceOver = false;
          var graceTimer = null;
          return s.waitFor(function () {
            var found = matchImageAdded(id, start);
            if (found && found.kind === 'added') { return found; }
            if (found && found.kind === 'candidate') {
              if (!book.completionsSeen || graceOver) {
                claimed[found.index] = true;
                return { kind: 'added', contentId: found.contentId };
              }
              if (graceTimer === null) {
                graceTimer = setT(function () { graceOver = true; s.poke(); }, Math.max(0, t.completionGraceMs));
              }
            }
            if (s.closed) { return { kind: 'closed' }; }
            return undefined;
          }, t.imageAddedMs).then(function (added) {
            if (graceTimer !== null) { clearT(graceTimer); }
            if (added.kind === 'added') {
              return result(itemId, 'added', { contentId: added.contentId, bytesSent: sent, seconds: seconds() });
            }
            return unclear(added.kind === 'closed' ? 'The TV link closed before the TV confirmed the picture.'
              : 'The TV did not confirm the picture.', { bytesSent: sent }, true);
          });
        });
      }).then(undefined, function (e) {
        s.tap = null;
        return unclear('Something went wrong after the request was sent (' + errText(e).slice(0, 80) + ').', undefined, workerStarted);
      });
    }

    return s.waitFor(function () {
      if (s.opened) { return 'open'; }
      if (s.closed || s.errored) { return 'closed'; }
      return undefined;
    }, t.artOpenMs).then(function (o) {
      if (o !== 'open') {
        throw fail('no-connect', 'The TV link could not be opened.');
      }
      var seen = 0;
      var readySeen = false;
      return s.waitFor(function () {
        while (seen < s.messages.length) {
          var m = s.messages[seen];
          seen += 1;
          var ev = (m && typeof m.event === 'string') ? m.event : '';
          if (ev === 'ms.channel.ready') { readySeen = true; }
          if (ev === 'ms.channel.connect') { who = ArtLink.sortClients(m); return 'connect'; }
          if (ev === 'ms.channel.unauthorized') { return 'unauthorized'; }
        }
        if (s.closed) { return 'closed'; }
        return undefined;
      }, t.artConnectMs).then(function (r) {
        if (r === 'unauthorized') { throw fail('refused', 'The TV refused the link.'); }
        if (r === 'closed') { throw fail('closed', 'The TV closed the link.'); }
        if (r !== 'connect') { throw fail('timeout', 'The TV did not answer in time.'); }
        // ms.channel.ready may or may not come: wait a little for it, never require it.
        return s.waitFor(function () {
          if (readySeen) { return 'ready'; }
          for (var i = seen; i < s.messages.length; i += 1) {
            if (s.messages[i] && s.messages[i].event === 'ms.channel.ready') { return 'ready'; }
          }
          if (s.closed) { return 'closed'; }
          return undefined;
        }, t.readyGraceMs);
      }).then(function (r) {
        if (r === 'closed') { throw fail('closed', 'The TV closed the link.'); }
        return findReceiver();
      }).then(function () {
        return session;
      });
    }).then(undefined, giveUp);
  }

  return Object.freeze({
    connect: connect,
    newBook: newBook,
    receiverOrder: receiverOrder,
    tvErrorWords: tvErrorWords
  });
}));
