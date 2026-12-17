/*
 * Frame Art - the upload Worker (global UploadWorker). Upload mode only.
 *
 * A classic Worker: new Worker('js/upload-worker.js'). It loads only the app's own files
 * (config.js, artlink.js, rawsock.js, tls12.js, upload.js, from this folder), takes ONE message
 *   { mode: 'upload', ownIp, port, secured, key, picture (a transferred ArrayBuffer), fileType 'jpg',
 *     budgetMs }
 * and runs js/upload.js sendPicture: the guarded open (rawsock openRaw, with the address and port
 * check), the TLS 1.2 handshake when secured, the 4-byte header length, the JSON header and the
 * picture in 64 KiB chunks, then close. It posts { type: 'progress', text } lines and one
 * { type: 'result', result: { upload } }. Any other mode gives a failed result and sends nothing.
 *
 * The key is only put into the header bytes by upload.js; it is never in a progress line or the
 * result. Ported from the owner's test app (js/raw-worker.js), upload mode only.
 *
 * Under Node the same file is a CommonJS module, so the tests can run runMessage over Node sockets.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  if (!isNode && typeof importScripts === 'function') {
    // Paths are relative to this file: the app's own scripts, nothing else.
    importScripts('config.js', 'artlink.js', 'rawsock.js', 'tls12.js', 'upload.js');
  }
  var deps = isNode
    ? { RawSock: require('./rawsock.js'), Tls12: require('./tls12.js'), ArtUpload: require('./upload.js') }
    : { RawSock: root.RawSock, Tls12: root.Tls12, ArtUpload: root.ArtUpload };
  var api = factory(deps);
  if (isNode) {
    module.exports = api;
  } else {
    root.UploadWorker = api;
    api.listen(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (deps) {
  'use strict';
  var RawSock = deps.RawSock;
  var Tls12 = deps.Tls12;
  var ArtUpload = deps.ArtUpload;

  var LIMITS = ArtUpload.LIMITS;

  function errText(e) {
    return String((e && e.message) || e).slice(0, 160);
  }

  function failed(msg, reason) {
    return {
      ok: false, failedAt: 'start', errno: null, alert: null, reason: reason,
      secured: Boolean(msg && msg.secured), opened: false, handshakeDone: false,
      tlsVersion: null, suite: null, curve: null,
      headerBytes: null, headerSent: false, fileLength: null, bytesSent: 0, chunks: 0,
      sha256First16: null, closedCleanly: null, connectSeconds: null, seconds: 0
    };
  }

  /*
   * One Worker message, one run. Resolves { upload: result }. Only mode 'upload' does anything.
   * env: { open(host, port, allowed, connectMs), progress, now, sleep, subtle, randomBytes, tls, limits }
   */
  function runMessage(envIn, msg) {
    var m = (msg && typeof msg === 'object') ? msg : {};
    if (m.mode !== 'upload') {
      return Promise.resolve({ upload: failed(m, 'not an upload message; nothing was sent') });
    }
    var env = Object.assign({}, envIn || {}, { tls: (envIn && envIn.tls) || Tls12 });
    return ArtUpload.sendPicture(env, {
      ownIp: m.ownIp,
      port: m.port,
      secured: m.secured,
      key: m.key,
      picture: m.picture,
      fileType: m.fileType,
      budgetMs: m.budgetMs
    }).then(function (upload) { return { upload: upload }; }, function (e) {
      return { upload: failed(m, 'the upload stopped: ' + errText(e)) };
    });
  }

  // In the Worker: one message, one run, one result.
  function listen(scope) {
    var started = false;
    scope.onmessage = function (ev) {
      if (started) {
        return;
      }
      started = true;
      var msg = (ev && ev.data && typeof ev.data === 'object') ? ev.data : {};
      var W = scope.tizentvwasm;
      var cryptoObj = scope.crypto || null;
      var env = {
        open: function (host, port, allowed, connectMs) {
          return RawSock.openRaw(W, host, port, allowed, { connectMs: Math.max(0, connectMs) });
        },
        progress: function (text) {
          scope.postMessage({ type: 'progress', text: String(text).slice(0, 160) });
        },
        subtle: cryptoObj ? cryptoObj.subtle : null,
        randomBytes: (cryptoObj && typeof cryptoObj.getRandomValues === 'function')
          ? function (a) { return cryptoObj.getRandomValues(a); } : undefined
      };
      runMessage(env, msg).then(function (result) {
        scope.postMessage({ type: 'result', result: result });
      });
    };
  }

  return Object.freeze({
    LIMITS: LIMITS,
    runMessage: runMessage,
    listen: listen
  });
}));
