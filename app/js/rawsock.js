/*
 * Frame Art - raw TCP sockets through Samsung's socket extension (global RawSock).
 *
 * An adapter from the TV's tizentvwasm.SocketsManager (present only inside a Worker) to the
 * transport that js/tls12.js expects: write(bytes) and read(maxBytes, timeoutMs), both promises.
 * It is written against an injected "tizentvwasm-like" object W, so the tests can pass a scripted
 * fake; on the TV the upload Worker passes self.tizentvwasm.
 *
 * Classic script: in the upload Worker (loaded after js/config.js and js/artlink.js) it sets the
 * global RawSock; under Node it is a CommonJS module. Ported from the owner's test app.
 *
 * Safety rules:
 *   - openRaw is the ONLY function in the app that creates a raw socket. It refuses (throws, before
 *     any socket exists) every host but 127.0.0.1 or the TV's own address passed in
 *     (FrameConfig.isTvAddress), and every port but the transfer port the TV's reply named
 *     (1024 to 65535). No other port is allowed;
 *   - writeAll is the ONLY function that sends on a raw socket, and it refuses everything once
 *     sealWrites() was called;
 *   - every socket is non-blocking and every wait is a poll() with a time-out, in short slices
 *     under an overall deadline;
 *   - close() always runs (the Worker calls it in finally; a failed open closes its own socket).
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var artLink = isNode ? require('./artlink.js') : root.ArtLink;
  var api = factory(config, artLink);
  if (isNode) {
    module.exports = api;
  } else {
    root.RawSock = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, ArtLink) {
  'use strict';

  var DEFAULTS = Object.freeze({
    connectMs: 5000,     // connect must finish within this
    writeMs: 10000,      // one writeAll must finish within this
    readMs: 10000,       // read() with no time-out given
    sliceMs: 250,        // longest single poll(): the Worker checks its deadline between slices
    maxRead: 65536       // largest single recv
  });

  // Linux errno numbers (the extension reports Linux numbers, matching tizentvwasm.ErrorCodes).
  // Used only when the injected object has no ErrorCodes table.
  var LINUX = Object.freeze({
    EPERM: 1, EINTR: 4, EBADF: 9, EAGAIN: 11, EACCES: 13, EINVAL: 22, EPIPE: 32,
    EADDRNOTAVAIL: 99, ENETUNREACH: 101, ECONNABORTED: 103, ECONNRESET: 104, EISCONN: 106,
    ENOTCONN: 107, ETIMEDOUT: 110, ECONNREFUSED: 111, EHOSTUNREACH: 113, EALREADY: 114, EINPROGRESS: 115
  });
  // When two names share a number, this one is shown.
  var PREFERRED = Object.freeze(['EAGAIN', 'ECONNREFUSED', 'EINPROGRESS', 'ETIMEDOUT', 'ECONNRESET', 'ENOTCONN',
    'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EBADF', 'EINVAL', 'EACCES', 'EPERM', 'EALREADY', 'EISCONN',
    'ECONNABORTED', 'EADDRNOTAVAIL', 'EINTR', 'EDEADLK', 'EOPNOTSUPP']);

  function rawError(code, message, errno) {
    var e = new Error(message);
    e.code = code;
    if (typeof errno === 'number') {
      e.errno = errno;
    }
    return e;
  }

  // ---------------------------------------------------------------- the target check

  function isPort(n) {
    return typeof n === 'number' && Math.floor(n) === n && n >= 1 && n <= 65535;
  }

  /*
   * Throws (code 'refused') unless BOTH hold:
   *   - host is 127.0.0.1, or equals allowed.ownIp where FrameConfig.isTvAddress(allowed.ownIp);
   *   - port === allowed.transferPort, which is from 1024 to 65535.
   */
  function checkTarget(host, port, allowed) {
    var a = allowed || {};
    var own = (typeof a.ownIp === 'string' && FrameConfig.isTvAddress(a.ownIp)) ? a.ownIp : null;
    if (!ArtLink.isIPv4(host) || !(host === FrameConfig.LOOPBACK || (own !== null && host === own))) {
      throw rawError('refused', 'refused: the address is not 127.0.0.1 or the TV\'s own address');
    }
    var tp = a.transferPort;
    if (!isPort(port) || !isPort(tp) || tp < 1024 || port !== tp) {
      throw rawError('refused', 'refused: the port is not the transfer port from the TV\'s reply');
    }
  }

  function addressBytes(host) {
    return new Uint8Array(host.split('.').map(Number));
  }

  // ---------------------------------------------------------------- errno helpers

  function codes(W) {
    var E = (W && W.ErrorCodes) ? W.ErrorCodes : null;
    function get(name) {
      var v = E ? E[name] : undefined;
      return typeof v === 'number' ? v : LINUX[name];
    }
    return {
      EAGAIN: get('EAGAIN'),
      EWOULDBLOCK: (E && typeof E.EWOULDBLOCK === 'number') ? E.EWOULDBLOCK : get('EAGAIN'),
      EINPROGRESS: get('EINPROGRESS'),
      EALREADY: get('EALREADY'),
      EINTR: get('EINTR'),
      EISCONN: get('EISCONN')
    };
  }

  // A plain name for an errno number, eg 111 -> 'ECONNREFUSED'.
  function errnoName(W, n) {
    if (typeof n !== 'number' || !n) {
      return 'unknown error';
    }
    var E = (W && W.ErrorCodes) ? W.ErrorCodes : LINUX;
    var i;
    for (i = 0; i < PREFERRED.length; i += 1) {
      var v = E[PREFERRED[i]];
      if (v === undefined && E !== LINUX) {
        v = LINUX[PREFERRED[i]];
      }
      if (v === n) {
        return PREFERRED[i];
      }
    }
    var names = [];
    try {
      names = Object.keys(E);
    } catch (e) {
      names = [];
    }
    for (i = 0; i < names.length; i += 1) {
      if (/^E[A-Z0-9]+$/.test(names[i]) && E[names[i]] === n) {
        return names[i];
      }
    }
    return 'errno ' + n;
  }

  // The errno after a call on socket id threw e: getErrorCode(id), then getErrorCode(), then a
  // trailing "(nnn)" in the message. 0 when none is known.
  function errnoAfter(SM, id, e) {
    var n = 0;
    try {
      n = Number(SM.getErrorCode(id)) || 0;
    } catch (x) {
      n = 0;
    }
    if (!n) {
      try {
        n = Number(SM.getErrorCode()) || 0;
      } catch (x2) {
        n = 0;
      }
    }
    if (!n) {
      var m = /\((\d+)\)\s*$/.exec(String((e && e.message) || ''));
      n = m ? Number(m[1]) : 0;
    }
    return n;
  }

  function defaultPause() {
    return new Promise(function (resolve) {
      if (typeof setTimeout === 'function') {
        setTimeout(resolve, 0);
      } else {
        resolve();
      }
    });
  }

  // ---------------------------------------------------------------- one connection

  function Connection(W, id, host, port, o) {
    this.W = W;
    this.SM = W.SocketsManager;
    this.id = id;
    this.host = host;
    this.port = port;
    this.o = o;
    this.E = codes(W);
    this.closed = false;
    this.sealed = false;
    this.ended = false;
    this.reading = false;
    this.stats = { bytesIn: 0, bytesOut: 0, sendCalls: 0, recvCalls: 0, polls: 0, partialSends: 0, eagain: 0 };
    this.closeErrors = [];
  }

  Connection.prototype.fail = function (what, e) {
    var n = errnoAfter(this.SM, this.id, e);
    var name = errnoName(this.W, n);
    return rawError(name, what + ' failed: ' + name, n || undefined);
  };

  // One poll() of at most ms milliseconds. Returns the revents (0 when nothing happened in time).
  Connection.prototype.pollOnce = function (events, ms) {
    var P = this.W.PollFlags;
    var pfd = new this.W.PollFd(this.id, events);
    var n;
    this.stats.polls += 1;
    try {
      n = this.SM.poll([pfd], Math.max(0, Math.floor(ms)));
    } catch (e) {
      throw this.fail('poll', e);
    }
    var revents = Number(pfd.revents) || 0;
    if (!(n > 0)) {
      return 0;
    }
    if (revents & P.POLLNVAL) {
      throw rawError('EBADF', 'poll: the socket is not valid', 9);
    }
    return revents || events;
  };

  // Waits for events in slices until the deadline. Returns the revents, or 0 when time ran out.
  Connection.prototype.waitFor = async function (events, deadline) {
    var P = this.W.PollFlags;
    for (;;) {
      var left = deadline - this.o.now();
      var r = this.pollOnce(events, Math.min(this.o.sliceMs, Math.max(0, left)));
      if (r & (events | P.POLLERR | P.POLLHUP)) {
        return r;
      }
      if (left <= 0 || this.o.now() >= deadline) {
        return 0;
      }
      await this.o.pause();
    }
  };

  /*
   * read(maxBytes, timeoutMs): resolves with 1 to maxBytes bytes, or an empty array at the end of
   * the stream; rejects with code 'timeout' when nothing came in time, or with the errno name.
   */
  Connection.prototype.read = async function (maxBytes, timeoutMs) {
    if (this.closed) {
      throw rawError('closed', 'the socket is closed');
    }
    if (this.ended) {
      return new Uint8Array(0);
    }
    if (this.reading) {
      throw rawError('busy', 'another read is still waiting');
    }
    var max = (typeof maxBytes === 'number' && maxBytes >= 1) ? Math.min(Math.floor(maxBytes), this.o.maxRead) : this.o.maxRead;
    var ms = (typeof timeoutMs === 'number' && timeoutMs >= 0) ? timeoutMs : this.o.readMs;
    var deadline = this.o.now() + ms;
    var P = this.W.PollFlags;
    this.reading = true;
    try {
      for (;;) {
        var r = await this.waitFor(P.POLLIN, deadline);
        if (this.closed) {
          throw rawError('closed', 'the socket was closed while reading');
        }
        if (r) {
          var buf = new Uint8Array(max);
          var n = null;
          this.stats.recvCalls += 1;
          try {
            n = this.SM.recv(this.id, buf, 0);
          } catch (e) {
            var code = errnoAfter(this.SM, this.id, e);
            if (code !== this.E.EAGAIN && code !== this.E.EWOULDBLOCK && code !== this.E.EINTR) {
              throw rawError(errnoName(this.W, code), 'recv failed: ' + errnoName(this.W, code), code || undefined);
            }
            this.stats.eagain += 1;
            n = null;
          }
          if (n === 0) {
            this.ended = true;
            return new Uint8Array(0);
          }
          if (typeof n === 'number' && n > 0) {
            var got = Math.min(n, max);
            this.stats.bytesIn += got;
            return buf.slice(0, got);
          }
          if (n !== null) {
            throw rawError('recv', 'recv returned ' + String(n).slice(0, 20));
          }
        }
        if (this.o.now() >= deadline) {
          throw rawError('timeout', 'no data in time');
        }
        await this.o.pause();
      }
    } finally {
      this.reading = false;
    }
  };

  /*
   * THE ONLY CODE IN THE APP THAT SENDS ON A RAW SOCKET. Sends every byte (partial sends and
   * EAGAIN are waited out with poll), or throws. Refuses everything once sealWrites() was called.
   */
  Connection.prototype.writeAll = async function writeAll(bytes) {
    if (this.sealed) {
      throw rawError('refused', 'refused: nothing more may be sent on this connection');
    }
    if (this.closed) {
      throw rawError('closed', 'the socket is closed');
    }
    var data = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
    var deadline = this.o.now() + this.o.writeMs;
    var P = this.W.PollFlags;
    var off = 0;
    while (off < data.length) {
      var r = await this.waitFor(P.POLLOUT, deadline);
      if (this.sealed || this.closed) {
        throw rawError('refused', 'refused: the connection was sealed or closed while sending');
      }
      if (!r) {
        throw rawError('timeout', 'could not send in time');
      }
      var k = null;
      this.stats.sendCalls += 1;
      try {
        k = this.SM.send(this.id, data.subarray(off), 0);
      } catch (e) {
        var code = errnoAfter(this.SM, this.id, e);
        if (code !== this.E.EAGAIN && code !== this.E.EWOULDBLOCK && code !== this.E.EINTR) {
          throw rawError(errnoName(this.W, code), 'send failed: ' + errnoName(this.W, code), code || undefined);
        }
        this.stats.eagain += 1;
        k = null;
      }
      if (k === null) {
        if (this.o.now() >= deadline) {
          throw rawError('timeout', 'could not send in time');
        }
        await this.o.pause();
        continue;
      }
      if (typeof k !== 'number' || k <= 0 || k > data.length - off) {
        throw rawError('send', 'send returned ' + String(k).slice(0, 20));
      }
      if (k < data.length - off) {
        this.stats.partialSends += 1;
      }
      off += k;
      this.stats.bytesOut += k;
    }
  };

  // The transport interface of js/tls12.js.
  Connection.prototype.write = function (bytes) {
    return this.writeAll(bytes);
  };

  // From now on nothing at all may be sent on this connection.
  Connection.prototype.sealWrites = function () {
    this.sealed = true;
  };

  // Shuts down and closes the socket. Never throws; safe to call more than once.
  Connection.prototype.close = function () {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.sealed = true;
    try {
      this.SM.shutdown(this.id, 'shut_rdwr');
    } catch (e) {
      // ENOTCONN after the peer closed is normal
      this.closeErrors.push('shutdown ' + errnoName(this.W, errnoAfter(this.SM, this.id, e)));
    }
    try {
      this.SM.close(this.id);
    } catch (e2) {
      this.closeErrors.push('close ' + errnoName(this.W, errnoAfter(this.SM, this.id, e2)));
    }
  };

  // ---------------------------------------------------------------- open

  function options(o) {
    var x = o || {};
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) {
      out[k] = (typeof x[k] === 'number' && x[k] >= 0) ? x[k] : DEFAULTS[k];
    });
    out.now = typeof x.now === 'function' ? x.now : function () { return Date.now(); };
    out.pause = typeof x.pause === 'function' ? x.pause : defaultPause;
    return out;
  }

  /*
   * THE ONLY FUNCTION IN THE APP THAT CREATES A RAW SOCKET.
   * openRaw(W, host, port, allowed, opts) -> Promise of a connection
   *   { read, write, writeAll, sealWrites, close, host, port, stats }.
   * W: the tizentvwasm object (or a fake); allowed: { ownIp, transferPort } (see checkTarget).
   * The target is checked first: a refused host or port throws before any socket exists.
   * Non-blocking connect: EINPROGRESS, then poll for POLLOUT, then so_error.
   */
  async function openRaw(W, host, port, allowed, opts) {
    checkTarget(host, port, allowed);
    var SM = W ? W.SocketsManager : null;
    if (!SM || typeof SM.create !== 'function' || typeof W.NetAddress !== 'function' || typeof W.PollFd !== 'function' ||
        !W.PollFlags || !W.SockFlags) {
      throw rawError('no-sockets', 'the raw-socket extension is not available here');
    }
    var o = options(opts);
    var id;
    try {
      id = SM.create('af_inet', 'sock_stream', W.SockFlags.SOCK_NONBLOCK);
    } catch (e) {
      var cn = errnoAfter(SM, undefined, e);
      throw rawError(errnoName(W, cn), 'create failed: ' + errnoName(W, cn), cn || undefined);
    }
    if (typeof id !== 'number' || id < 0) {
      throw rawError('create', 'create returned ' + String(id).slice(0, 20));
    }
    var conn = new Connection(W, id, host, port, o);
    try {
      var address = new W.NetAddress('af_inet', addressBytes(host), port);
      var pending = false;
      try {
        SM.connect(id, address);
      } catch (e2) {
        var code = errnoAfter(SM, id, e2);
        if (code !== conn.E.EINPROGRESS && code !== conn.E.EALREADY && code !== conn.E.EAGAIN && code !== conn.E.EINTR) {
          throw rawError(errnoName(W, code), 'connect failed: ' + errnoName(W, code), code || undefined);
        }
        pending = true;
      }
      if (pending) {
        var r = await conn.waitFor(W.PollFlags.POLLOUT, o.now() + o.connectMs);
        if (!r) {
          throw rawError('timeout', 'connect did not finish in ' + (o.connectMs / 1000) + ' s');
        }
      }
      var soError = 0;
      try {
        soError = Number(SM.getSockOpt(id, 'sol_socket', 'so_error')) || 0;
      } catch (e3) {
        soError = errnoAfter(SM, id, e3);
      }
      if (soError && soError !== conn.E.EISCONN) {
        throw rawError(errnoName(W, soError), 'connect failed: ' + errnoName(W, soError), soError);
      }
      return conn;
    } catch (err) {
      conn.close();
      throw err;
    }
  }

  return Object.freeze({
    DEFAULTS: DEFAULTS,
    checkTarget: checkTarget,
    errnoName: errnoName,
    openRaw: openRaw
  });
}));
