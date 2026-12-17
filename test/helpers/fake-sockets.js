/*
 * A scripted, in-memory stand-in for the TV's tizentvwasm object (SocketsManager, NetAddress,
 * PollFd, PollFlags, SockFlags, ErrorCodes), for the offline tests of js/rawsock.js.
 *
 * Plain Node cannot give a real socket a synchronous poll(), so this fake plays a script instead.
 * Time is virtual: poll(fds, ms) with nothing ready moves the fake clock on by ms (or to the moment
 * the next scripted event is due) and returns at once, so time-outs are tested without waiting.
 * Nothing here touches the network.
 *
 * script: {
 *   connect: 'now' | 'inprogress' | 'refused' | 'refusedLater' | 'never'   (default 'inprogress')
 *   connectAfterMs: when an in-progress connect finishes (default 30)
 *   sendCaps: bytes accepted by each send call in turn (default: all of it), eg [3, 2]
 *   sendEagain: indexes of send calls (0-based) that throw EAGAIN instead
 *   writableAfterMs: POLLOUT is reported only from this time on (default 0)
 *   incoming: what the peer sends, in order: { atMs, bytes } (bytes a string or Uint8Array),
 *     'EAGAIN' (one recv throws EAGAIN although poll said readable), 'EOF' (end of stream),
 *     'RESET' (recv throws ECONNRESET)
 *   firstId: the id the first create returns (default 0, to check that 0 is a valid id)
 *   reply(sentBytes) (optional): called after each send with all bytes sent so far; may return
 *     more incoming items to append (used to answer the self-test request)
 * }
 */
'use strict';

const E = Object.freeze({
  EPERM: 1, EINTR: 4, EBADF: 9, EAGAIN: 11, EWOULDBLOCK: 11, EACCES: 13, EINVAL: 22, EPIPE: 32,
  ENETUNREACH: 101, ECONNRESET: 104, EISCONN: 106, ENOTCONN: 107, ETIMEDOUT: 110, ECONNREFUSED: 111,
  EHOSTUNREACH: 113, EALREADY: 114, EINPROGRESS: 115
});
const P = Object.freeze({ POLLIN: 1, POLLPRI: 2, POLLOUT: 4, POLLERR: 8, POLLHUP: 16, POLLNVAL: 32 });

function toBytes(b) {
  return typeof b === 'string' ? new Uint8Array(Buffer.from(b, 'latin1')) : new Uint8Array(b);
}

function createFakeTizen(scriptIn) {
  const script = Object.assign({ connect: 'inprogress', connectAfterMs: 30, writableAfterMs: 0, firstId: 0 }, scriptIn || {});
  const clock = { t: 0 };
  const log = [];
  const sockets = new Map();
  let nextId = script.firstId;
  let lastError = 0;

  function fail(code, what) {
    lastError = code;
    throw new Error(what + ' failed (' + code + ')');
  }

  class NetAddress {
    constructor(family, bytes, port) {
      this.family = family;
      this.bytes = bytes;
      this.port = port;
    }
  }
  class PollFd {
    constructor(handle, events) {
      this.handle = handle;
      this.events = events;
      this.revents = 0;
    }
  }

  function sock(id) {
    const s = sockets.get(id);
    if (!s || s.closed) {
      fail(E.EBADF, 'socket');
    }
    return s;
  }

  // revents for one socket now, and when (in fake time) something will next be ready
  function readiness(s, events) {
    let revents = 0;
    let nextAt = Infinity;
    if (s.state === 'connecting') {
      if (script.connect === 'never') {
        return { revents: 0, nextAt: Infinity };
      }
      if (clock.t >= s.connectAt) {
        if (script.connect === 'refusedLater') {
          s.state = 'failed';
          s.soError = E.ECONNREFUSED;
        } else {
          s.state = 'connected';
        }
      } else {
        return { revents: 0, nextAt: s.connectAt };
      }
    }
    if (s.state === 'failed') {
      return { revents: P.POLLERR | P.POLLHUP | (events & P.POLLOUT), nextAt };
    }
    if (events & P.POLLOUT) {
      if (clock.t >= script.writableAfterMs) {
        revents |= P.POLLOUT;
      } else {
        nextAt = Math.min(nextAt, script.writableAfterMs);
      }
    }
    if (events & P.POLLIN) {
      const head = s.incoming[0];
      if (head !== undefined) {
        const at = (typeof head === 'object' && head.atMs) ? head.atMs : 0;
        if (clock.t >= at) {
          revents |= (head === 'EOF') ? (P.POLLIN | P.POLLHUP) : P.POLLIN;
        } else {
          nextAt = Math.min(nextAt, at);
        }
      }
    }
    return { revents, nextAt };
  }

  const SocketsManager = {
    create(family, type, flags) {
      log.push(['create', family, type, flags]);
      const id = nextId;
      nextId += 1;
      sockets.set(id, {
        id, state: 'new', closed: false, shutdown: false, soError: 0, connectAt: 0,
        incoming: (script.incoming || []).slice(), sent: [], sendCalls: 0, recvCalls: 0, address: null
      });
      return id;
    },
    connect(id, address) {
      const s = sock(id);
      s.address = { family: address.family, bytes: Array.from(address.bytes), port: address.port };
      log.push(['connect', id, s.address]);
      if (script.connect === 'now') {
        s.state = 'connected';
        return 0;
      }
      if (script.connect === 'refused') {
        s.state = 'failed';
        fail(E.ECONNREFUSED, 'connect');
      }
      s.state = 'connecting';
      s.connectAt = clock.t + script.connectAfterMs;
      return fail(E.EINPROGRESS, 'connect');
    },
    poll(fds, ms) {
      log.push(['poll', fds.map((f) => f.events), ms]);
      let ready = 0;
      let soonest = Infinity;
      for (const f of fds) {
        const r = readiness(sock(f.handle), f.events);
        f.revents = r.revents;
        if (r.revents) {
          ready += 1;
        }
        soonest = Math.min(soonest, r.nextAt);
      }
      if (ready) {
        return ready;
      }
      // nothing ready: "block" until the next event or the time-out, whichever comes first
      if (soonest <= clock.t + ms) {
        clock.t = soonest;
        return SocketsManager.poll(fds, 0);
      }
      clock.t += ms;
      return 0;
    },
    send(id, data, flags) {
      const s = sock(id);
      const call = s.sendCalls;
      s.sendCalls += 1;
      log.push(['send', id, data.length, flags]);
      if (!(data instanceof Uint8Array)) {
        fail(E.EINVAL, 'send');
      }
      if (s.state !== 'connected') {
        fail(E.ENOTCONN, 'send');
      }
      if ((script.sendEagain || []).includes(call)) {
        fail(E.EAGAIN, 'send');
      }
      const caps = script.sendCaps || [];
      const cap = call < caps.length ? caps[call] : Infinity;
      const n = Math.min(cap, data.length);
      s.sent.push(Uint8Array.from(data.subarray(0, n)));
      if (typeof script.reply === 'function') {
        const more = script.reply(Buffer.concat(s.sent.map((b) => Buffer.from(b))));
        if (more) {
          s.incoming.push(...more);
        }
      }
      return n;
    },
    recv(id, buffer, flags) {
      const s = sock(id);
      s.recvCalls += 1;
      log.push(['recv', id, buffer.length, flags]);
      const head = s.incoming[0];
      if (head === undefined) {
        fail(E.EAGAIN, 'recv');
      }
      if (head === 'EAGAIN') {
        s.incoming.shift();
        fail(E.EAGAIN, 'recv');
      }
      if (head === 'RESET') {
        s.incoming.shift();
        fail(E.ECONNRESET, 'recv');
      }
      if (head === 'EOF') {
        return 0;
      }
      if (head.atMs && clock.t < head.atMs) {
        fail(E.EAGAIN, 'recv');
      }
      const bytes = toBytes(head.bytes);
      const n = Math.min(buffer.length, bytes.length);
      buffer.set(bytes.subarray(0, n));
      if (n < bytes.length) {
        s.incoming[0] = { atMs: head.atMs, bytes: bytes.subarray(n) };
      } else {
        s.incoming.shift();
      }
      return n;
    },
    getErrorCode() {
      return lastError;
    },
    getSockOpt(id, level, name) {
      const s = sock(id);
      log.push(['getSockOpt', id, level, name]);
      if (level === 'sol_socket' && name === 'so_error') {
        return s.soError;
      }
      return fail(E.EINVAL, 'getSockOpt');
    },
    shutdown(id, how) {
      const s = sock(id);
      log.push(['shutdown', id, how]);
      if (s.state !== 'connected') {
        fail(E.ENOTCONN, 'shutdown');
      }
      s.shutdown = true;
    },
    close(id) {
      const s = sock(id);
      log.push(['close', id]);
      s.closed = true;
    }
  };

  const W = {
    SocketsManager,
    NetAddress,
    PollFd,
    PollFlags: P,
    SockFlags: Object.freeze({ SOCK_DEFAULT: 0, SOCK_NONBLOCK: 2048, SOCK_CLOEXEC: 524288 }),
    ErrorCodes: E
  };
  return {
    W,
    log,
    clock,
    sockets,
    now: () => clock.t,
    // options for RawSock.openRaw that use the fake clock and never really wait
    opts: (extra) => Object.assign({ now: () => clock.t, pause: () => Promise.resolve() }, extra || {}),
    created: () => log.filter((l) => l[0] === 'create').length,
    allClosed: () => [...sockets.values()].every((s) => s.closed),
    sentBytes: (id) => Buffer.concat([...sockets.get(id).sent].map((b) => Buffer.from(b)))
  };
}

module.exports = { createFakeTizen, ERRNO: E, POLL: P };
