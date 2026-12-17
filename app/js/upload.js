/*
 * Frame Art - the pieces of one picture upload (global ArtUpload).
 *
 * Classic script: loaded by the page (SHA-256 and the JPEG check before anything is sent) and by
 * the upload Worker js/upload-worker.js (the transfer itself), after js/config.js. Under Node it is
 * a CommonJS module. It opens no connection by itself: the Worker passes its guarded open
 * (js/rawsock.js openRaw, with the address and port check), and every byte goes out through the
 * one transport write of that connection (rawsock writeAll) or the TLS session on top of it.
 *
 * Ported from the owner's test app, where it added a picture to the TV. The transfer mirrors the
 * uploader's library for art API 2 and later (samsungframetv/async_art.py):
 *   - _open_d2d_connection: when conn_info says secured, wait D2D_SECURED_CONNECT_DELAY (1 s),
 *     then connect with TLS (certificate not checked, as the library does), else plain;
 *   - upload: header = json.dumps({ num 0, total 1, fileLength, fileName "dummy", fileType, secKey
 *     (the key from the reply), version "0.0.1" }); write the header's length as 4 bytes big-endian,
 *     then the header (ASCII), then the file in chunks of 64 KiB; then _close_d2d: close, and wait at
 *     most D2D_CLOSE_TIMEOUT (2 s) for it.
 * On top of the library: every write has its own time-out, the whole transfer has a deadline, and
 * the transfer key is used only to build the header bytes, which are zeroed after they are sent.
 * The key is never put in a progress line or in the result.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.ArtUpload = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  var LIMITS = Object.freeze({
    budgetMs: 20000,        // the whole transfer when the page gives no budget
    securedDelayMs: FrameConfig.TIMEOUTS.securedDelayMs,   // helper.py D2D_SECURED_CONNECT_DELAY
    connectMs: 5000,        // the transfer connect
    handshakeMs: 8000,      // the TLS handshake
    writeMs: 10000,         // each single write (length, header, one chunk)
    closeMs: 2000,          // async_art.py D2D_CLOSE_TIMEOUT
    chunkBytes: 65536,      // async_art.py upload(CHUNK_SIZE=64*1024)
    minStageMs: 200         // a stage with less time left than this is not started
  });

  var LOOPBACK = '127.0.0.1';
  var HEADER_FILE_NAME = 'dummy';     // async_art.py line 993
  var HEADER_VERSION = '0.0.1';       // async_art.py line 996

  function errText(e) {
    return String((e && e.message) || e).slice(0, 160);
  }

  function errnoOf(e) {
    if (e && typeof e.code === 'string' && e.code !== 'alert' && e.code !== 'protocol' && e.code !== 'crypto' &&
        e.code !== 'closed' && e.code !== 'internal' && e.code !== 'options') {
      return e.code;
    }
    var m = /\b(E[A-Z]{3,}|timeout)\b/.exec(String((e && e.message) || ''));
    return m ? m[1] : null;
  }

  function hexOf(bytes) {
    var digits = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < bytes.length; i += 1) {
      out += digits.charAt(bytes[i] >>> 4) + digits.charAt(bytes[i] & 15);
    }
    return out;
  }

  function seconds(ms) {
    return Math.round(ms / 10) / 100;
  }

  // ---------------------------------------------------------------- SHA-256

  // SHA-256 from FIPS 180-4, for a page that has no crypto.subtle (a page from local files may not
  // count as a secure context).
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Plain(bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var n = bytes.length;
    var padded = new Uint8Array(((n + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[n] = 0x80;
    var bits = n * 8;
    var at = padded.length - 8;
    var hi = Math.floor(bits / 4294967296);
    var lo = bits >>> 0;
    padded[at] = hi >>> 24; padded[at + 1] = (hi >>> 16) & 255; padded[at + 2] = (hi >>> 8) & 255; padded[at + 3] = hi & 255;
    padded[at + 4] = lo >>> 24; padded[at + 5] = (lo >>> 16) & 255; padded[at + 6] = (lo >>> 8) & 255; padded[at + 7] = lo & 255;
    var w = new Uint32Array(64);
    for (var off = 0; off < padded.length; off += 64) {
      var i;
      for (i = 0; i < 16; i += 1) {
        var p = off + i * 4;
        w[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
      }
      for (i = 16; i < 64; i += 1) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i += 1) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    var out = new Uint8Array(32);
    for (var j = 0; j < 8; j += 1) {
      out[j * 4] = h[j] >>> 24; out[j * 4 + 1] = (h[j] >>> 16) & 255; out[j * 4 + 2] = (h[j] >>> 8) & 255; out[j * 4 + 3] = h[j] & 255;
    }
    return hexOf(out);
  }

  // SHA-256 as lower-case hex: WebCrypto when given (or present), else the plain version above.
  function sha256Hex(bytes, subtle) {
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var sub = subtle === undefined
      ? ((typeof crypto !== 'undefined' && crypto && crypto.subtle) ? crypto.subtle : null)
      : subtle;
    if (sub && typeof sub.digest === 'function') {
      return Promise.resolve(sub.digest('SHA-256', data)).then(function (d) {
        return hexOf(new Uint8Array(d));
      }, function () {
        return sha256Plain(data);
      });
    }
    return Promise.resolve(sha256Plain(data));
  }

  /*
   * checkJpeg(bytes, maxBytes) -> { ok, byteLength, problem }: a JPEG start (FF D8 FF) and 1 to
   * maxBytes bytes (default LIMITS.maxPictureBytes of FrameConfig).
   */
  function checkJpeg(bytes, maxBytes) {
    var data = null;
    if (bytes instanceof ArrayBuffer) {
      data = new Uint8Array(bytes);
    } else if (bytes && bytes.buffer instanceof ArrayBuffer && typeof bytes.byteLength === 'number') {
      data = new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength);
    }
    var max = (typeof maxBytes === 'number' && maxBytes > 0) ? maxBytes : FrameConfig.LIMITS.maxPictureBytes;
    var out = { ok: false, byteLength: data ? data.length : 0, problem: null };
    if (!data || data.length === 0) {
      out.problem = 'there are no picture bytes';
    } else if (data.length > max) {
      out.problem = 'the picture is too big (' + data.length + ' bytes, at most ' + max + ')';
    } else if (!(data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)) {
      out.problem = 'the picture is not a JPEG';
    } else {
      out.ok = true;
    }
    return out;
  }

  // ---------------------------------------------------------------- the header

  /*
   * The header bytes exactly as the library makes them: Python's json.dumps of the dict in this
   * key order, with its default separators (", " and ": "), encoded as ASCII. The key must be
   * printable ASCII (checked), so JSON.stringify of it is what json.dumps writes.
   */
  function headerText(fileLength, fileType, key) {
    if (typeof key !== 'string' || !/^[\x20-\x7e]{1,1024}$/.test(key)) {
      throw new Error('the transfer key from the reply is not usable');
    }
    if (typeof fileLength !== 'number' || Math.floor(fileLength) !== fileLength || fileLength < 1) {
      throw new Error('the file length is not usable');
    }
    if (fileType !== 'jpg') {
      throw new Error('only a JPEG is sent');
    }
    return '{"num": 0, "total": 1, "fileLength": ' + fileLength + ', "fileName": "' + HEADER_FILE_NAME +
      '", "fileType": "' + fileType + '", "secKey": ' + JSON.stringify(key) + ', "version": "' + HEADER_VERSION + '"}';
  }

  function asciiBytes(text) {
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i += 1) {
      out[i] = text.charCodeAt(i) & 127;
    }
    return out;
  }

  // len(header).to_bytes(4, "big")
  function lengthBytes(n) {
    return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  }

  // ---------------------------------------------------------------- the transfer (in the Worker)

  // THE ONLY WRITE OF THE UPLOAD: one write on the stream (the TLS session, or the plain
  // connection), with its own time-out. A write that does not finish in time is a failure.
  function writeWithin(stream, bytes, ms) {
    var writing;
    try {
      writing = Promise.resolve(stream.write(bytes));
    } catch (e) {
      writing = Promise.reject(e);
    }
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) { return; }
        done = true;
        var e = new Error('a write did not finish in ' + seconds(ms) + ' s');
        e.code = 'timeout';
        reject(e);
      }, Math.max(0, ms));
      writing.then(function () {
        if (done) { return; }
        done = true;
        clearTimeout(timer);
        resolve();
      }, function (e) {
        if (done) { return; }
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  function withinMs(promise, ms) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(false); }, Math.max(0, ms));
      Promise.resolve(promise).then(function () { clearTimeout(timer); resolve(true); },
        function () { clearTimeout(timer); resolve(false); });
    });
  }

  function emptyResult(msg) {
    return {
      ok: false, failedAt: null, errno: null, alert: null, reason: null,
      secured: Boolean(msg && msg.secured), opened: false, handshakeDone: false,
      tlsVersion: null, suite: null, curve: null,
      headerBytes: null, headerSent: false, fileLength: null, bytesSent: 0, chunks: 0,
      sha256First16: null, closedCleanly: null, connectSeconds: null, seconds: 0
    };
  }

  // The target the page passed: loopback or the TV's own address (FrameConfig.isTvAddress), a port
  // from 1024, secured true or false, a key, and the picture as an ArrayBuffer of 1 byte or more.
  function messageProblem(msg) {
    if (!msg || typeof msg !== 'object') {
      return 'no upload details';
    }
    if (typeof msg.ownIp !== 'string' || !(msg.ownIp === LOOPBACK || FrameConfig.isTvAddress(msg.ownIp))) {
      return 'the transfer address is not loopback or the TV\'s own address';
    }
    if (typeof msg.port !== 'number' || Math.floor(msg.port) !== msg.port || msg.port < 1024 || msg.port > 65535) {
      return 'the transfer port is not between 1024 and 65535';
    }
    if (typeof msg.secured !== 'boolean') {
      return 'secured is not true or false';
    }
    if (typeof msg.key !== 'string' || !msg.key) {
      return 'no transfer key';
    }
    var p = msg.picture;
    var size = (p instanceof ArrayBuffer) ? p.byteLength : ((p && p.buffer instanceof ArrayBuffer) ? p.byteLength : 0);
    if (!size) {
      return 'no picture bytes';
    }
    if (msg.fileType !== 'jpg') {
      return 'only a JPEG is sent';
    }
    return null;
  }

  function environment(env) {
    var e = env || {};
    var limits = {};
    Object.keys(LIMITS).forEach(function (k) {
      limits[k] = (e.limits && typeof e.limits[k] === 'number') ? e.limits[k] : LIMITS[k];
    });
    return {
      open: e.open,
      tls: e.tls,
      progress: typeof e.progress === 'function' ? e.progress : function () {},
      now: typeof e.now === 'function' ? e.now : function () { return Date.now(); },
      sleep: typeof e.sleep === 'function' ? e.sleep : function (ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
      },
      subtle: e.subtle || ((typeof crypto !== 'undefined' && crypto && crypto.subtle) ? crypto.subtle : null),
      randomBytes: e.randomBytes,
      limits: limits
    };
  }

  /*
   * sendPicture(env, msg, deadline) -> result (never throws; no key in it).
   * env: { open(host, port, allowed, connectMs) -> connection (read, write, sealWrites, close),
   *        tls (js/tls12.js), progress, now, sleep, subtle, randomBytes, limits }
   * msg: { ownIp, port, secured, key, picture (ArrayBuffer), fileType 'jpg', budgetMs }
   */
  async function sendPicture(envIn, msg, deadlineIn) {
    var env = environment(envIn);
    var start = env.now();
    var budget = (msg && typeof msg.budgetMs === 'number' && msg.budgetMs > 0) ? Math.min(msg.budgetMs, FrameConfig.TIMEOUTS.workerMaxMs) : env.limits.budgetMs;
    var deadline = deadlineIn || (start + budget);
    var out = emptyResult(msg);
    var conn = null;
    var session = null;
    var header = null;
    function left() {
      return deadline - env.now();
    }
    function stop(at, e, reason) {
      out.failedAt = at;
      if (e) {
        out.errno = errnoOf(e);
        if (e.alertName) {
          out.alert = e.alertName;
        }
      }
      out.reason = reason || (e ? errText(e) : null);
      env.progress('upload: FAIL at ' + at + (out.alert ? ' (alert ' + out.alert + ')' : (out.errno ? ' (' + out.errno + ')' : '')) +
        ', ' + out.bytesSent + ' of ' + (out.fileLength || 0) + ' picture bytes sent');
      return out;
    }
    try {
      var problem = messageProblem(msg);
      if (problem) {
        return stop('start', null, problem);
      }
      var picture = new Uint8Array(msg.picture instanceof ArrayBuffer ? msg.picture : msg.picture.buffer);
      out.fileLength = picture.length;
      if (env.subtle) {
        out.sha256First16 = hexOf(new Uint8Array(await env.subtle.digest('SHA-256', picture))).slice(0, 16);
      }
      // The key goes into the header bytes and nowhere else.
      try {
        header = asciiBytes(headerText(picture.length, msg.fileType, msg.key));
      } catch (eh) {
        return stop('start', null, errText(eh));
      }
      out.headerBytes = header.length;
      var allowed = { ownIp: msg.ownIp === LOOPBACK ? null : msg.ownIp, transferPort: msg.port };
      if (msg.secured) {
        // _open_d2d_connection: asyncio.sleep(D2D_SECURED_CONNECT_DELAY) before a secured connect
        var wait = Math.min(env.limits.securedDelayMs, Math.max(0, left() - env.limits.minStageMs));
        env.progress('upload: waiting ' + seconds(wait) + ' s before connecting, as the uploader does');
        await env.sleep(wait);
      }
      if (left() < env.limits.minStageMs) {
        return stop('connect', null, 'no time left');
      }
      env.progress('upload: connecting to ' + (msg.ownIp === LOOPBACK ? 'loopback' : 'own address') + ', the port from the reply');
      var t0 = env.now();
      try {
        conn = await env.open(msg.ownIp, msg.port, allowed, Math.min(env.limits.connectMs, left()));
      } catch (e) {
        return stop((e && (e.code === 'no-sockets' || e.code === 'refused')) ? 'start' : 'connect', e);
      }
      out.opened = true;
      out.connectSeconds = seconds(env.now() - t0);
      env.progress('upload: transfer connection opened');

      var stream = conn;
      if (msg.secured) {
        if (left() < env.limits.minStageMs) {
          return stop('tls handshake', null, 'no time left');
        }
        try {
          // As the library's SSL context: TLS, the certificate not checked; alerts and the closing
          // close_notify are sent as OpenSSL would.
          session = await env.tls.connect(conn, {
            timeoutMs: Math.min(env.limits.handshakeMs, left()),
            curves: ['P-256', 'P-384'],
            subtle: env.subtle || undefined,
            randomBytes: env.randomBytes || undefined,
            sendAlerts: true
          });
        } catch (e2) {
          return stop('tls handshake', e2);
        }
        out.handshakeDone = true;
        out.tlsVersion = session.version;
        out.suite = session.suite;
        out.curve = session.curve;
        env.progress('upload: TLS 1.2 handshake done: ' + session.suite + ' on ' + session.curve);
        stream = session;
      } else {
        env.progress('upload: the TV asked for a plain connection, no TLS');
      }

      // the library: write len(header).to_bytes(4, "big"), then header.encode("ascii")
      try {
        await writeWithin(stream, lengthBytes(header.length), Math.min(env.limits.writeMs, left()));
        await writeWithin(stream, header, Math.min(env.limits.writeMs, left()));
      } catch (e3) {
        return stop('header', e3);
      }
      out.headerSent = true;
      header.fill(0);
      env.progress('upload: header sent (' + out.headerBytes + ' bytes), sending ' + picture.length + ' picture bytes');
      // the library: for each 64 KiB chunk of the file, write the chunk, then await drain()
      for (var at = 0; at < picture.length; at += env.limits.chunkBytes) {
        if (left() <= 0) {
          return stop('picture', null, 'no time left after ' + out.bytesSent + ' of ' + picture.length + ' bytes');
        }
        var piece = picture.subarray(at, Math.min(picture.length, at + env.limits.chunkBytes));
        try {
          await writeWithin(stream, piece, Math.min(env.limits.writeMs, left()));
        } catch (e4) {
          return stop('picture', e4);
        }
        out.bytesSent += piece.length;
        out.chunks += 1;
      }
      out.ok = true;
      env.progress('upload: ' + out.bytesSent + ' of ' + picture.length + ' picture bytes sent');
      return out;
    } finally {
      if (header) {
        header.fill(0);
      }
      // _close_d2d: close, and wait at most D2D_CLOSE_TIMEOUT for it
      if (session) {
        out.closedCleanly = await withinMs(session.close(), env.limits.closeMs);
      }
      if (conn) {
        conn.close();
      }
      out.seconds = seconds(env.now() - start);
    }
  }

  return Object.freeze({
    LIMITS: LIMITS,
    sha256Hex: sha256Hex,
    sha256Plain: sha256Plain,
    checkJpeg: checkJpeg,
    headerText: headerText,
    lengthBytes: lengthBytes,
    messageProblem: messageProblem,
    sendPicture: sendPicture
  });
}));
