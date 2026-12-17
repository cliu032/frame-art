/*
 * Helpers for the upload tests (ported from the owner's test app, test/raw-helpers.js):
 *   - startUploadTls: a TLS 1.2 server on 127.0.0.1 playing the TV's receiving side of an upload;
 *   - nodeEnv: a transport factory over Node sockets for app/js/upload-worker.js that applies the
 *     same target check as on the TV (RawSock.checkTarget) before mapping the address to a local port;
 *   - startWorkerStub: a stand-in for new Worker('js/upload-worker.js') that runs
 *     UploadWorker.runMessage in this process over nodeEnv.
 * Nothing here reaches beyond 127.0.0.1.
 */
'use strict';
const crypto = require('crypto');
const RawSock = require('../../app/js/rawsock.js');
const UploadWorker = require('../../app/js/upload-worker.js');
const H = require('./tls12-helpers.js');

/*
 * An environment for UploadWorker.runMessage over Node sockets. map(host, port) gives the local
 * port. Refuses writes after sealWrites() as app/js/rawsock.js does, and notes what was opened,
 * written and closed in rec. opts.failWritesAfter: the connection drops (as a reset) once this
 * many bytes were written on it.
 */
function nodeEnv(map, extra = {}, opts = {}) {
  const rec = { opened: [], written: [], refusedWrites: 0, closed: 0, sealed: 0, progress: [] };
  const env = Object.assign({
    open: async (host, port, allowed, connectMs) => {
      RawSock.checkTarget(host, port, allowed);
      rec.opened.push(host + ':' + port);
      const real = map(host, port);
      let timer = null;
      const t = await Promise.race([
        H.openTransport(real),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('connect timed out'), { code: 'timeout' })), connectMs);
        })
      ]).finally(() => clearTimeout(timer));
      let sealed = false;
      const entry = { host, port, bytes: 0 };
      rec.written.push(entry);
      return {
        read: (n, ms) => t.transport.read(n, ms),
        write: (b) => {
          if (sealed) {
            rec.refusedWrites += 1;
            return Promise.reject(Object.assign(new Error('refused: sealed'), { code: 'refused' }));
          }
          if (typeof opts.failWritesAfter === 'number' && entry.bytes >= opts.failWritesAfter) {
            t.socket.destroy();
            return Promise.reject(Object.assign(new Error('send failed: ECONNRESET'), { code: 'ECONNRESET' }));
          }
          entry.bytes += b.length;
          return t.transport.write(b);
        },
        sealWrites: () => { sealed = true; rec.sealed += 1; },
        close: () => { rec.closed += 1; t.socket.destroy(); }
      };
    },
    progress: (text) => rec.progress.push(text),
    subtle: crypto.webcrypto.subtle,
    randomBytes: (a) => crypto.webcrypto.getRandomValues(a)
  }, extra);
  return { env, rec };
}

/*
 * A TLS 1.2 server playing the TV's receiving side of the upload. For each connection it reads the
 * 4-byte big-endian header length, the JSON header and then the picture bytes; when the connection
 * ends it checks that the header's secKey is the key it issued (opts.key) and that fileLength
 * equals the bytes received, notes the SHA-256 of what it received, and calls opts.onDone(rec).
 * It sends nothing. opts.dropAfterHalf: it drops the connection once half of fileLength arrived.
 */
async function startUploadTls(opts = {}) {
  const got = { received: [] };
  const server = await H.startTlsServer(Object.assign({}, opts.server || {}, {
    onSecure: (s) => {
      const rec = { headerLength: null, headerText: null, header: null, bytes: Buffer.alloc(0), keyOk: false, lengthOk: false,
        complete: false, sha256: null, dropped: false, done: false };
      got.received.push(rec);
      let buf = Buffer.alloc(0);
      const finish = () => {
        if (rec.done) { return; }
        rec.done = true;
        rec.keyOk = Boolean(rec.header) && rec.header.secKey === opts.key;
        rec.lengthOk = Boolean(rec.header) && Number(rec.header.fileLength) === rec.bytes.length;
        rec.complete = rec.keyOk && rec.lengthOk && !rec.dropped;
        rec.sha256 = crypto.createHash('sha256').update(rec.bytes).digest('hex');
        if (typeof opts.onDone === 'function') { opts.onDone(rec); }
      };
      s.on('data', (d) => {
        if (rec.done) { return; }
        buf = Buffer.concat([buf, d]);
        if (rec.header === null && buf.length >= 4) {
          const n = buf.readUInt32BE(0);
          if (buf.length >= 4 + n) {
            rec.headerLength = n;
            rec.headerText = buf.subarray(4, 4 + n).toString('latin1');
            try { rec.header = JSON.parse(rec.headerText); } catch (e) { rec.header = {}; }
            buf = buf.subarray(4 + n);
          }
        }
        if (rec.header !== null) {
          rec.bytes = Buffer.from(buf);
          if (opts.dropAfterHalf && rec.bytes.length >= Number(rec.header.fileLength) / 2) {
            rec.dropped = true;
            s.destroy();
            finish();
          }
        }
      });
      s.on('end', finish);
      s.on('close', finish);
    }
  }));
  return Object.assign(server, { got });
}

/*
 * startWorkerStub(map, options) -> a function that makes Worker stand-ins. Each stand-in runs
 * UploadWorker.runMessage(nodeEnv, message) in this process when it gets its message, and posts
 * progress lines and the result back through onmessage, as the real Worker does.
 * options: { extra (nodeEnv extra), opts (nodeEnv opts), mode: 'normal' | 'silent' (never answers) |
 *   'throw' (cannot start) | 'error' (onerror at once) }
 * The returned function has .workers (every stand-in made) and .messages (every message posted,
 * with the key replaced by '(seen)' so tests can check where it went without keeping it).
 */
function startWorkerStub(map, options = {}) {
  const workers = [];
  const messages = [];
  const make = () => {
    if (options.mode === 'throw') {
      throw new Error('no Worker here');
    }
    const w = {
      terminated: false,
      posted: [],
      transfer: null,
      onmessage: null,
      onerror: null,
      postMessage(msg, transfer) {
        w.transfer = transfer || null;
        const keyType = typeof (msg && msg.key);
        messages.push(Object.assign({}, msg, { key: keyType === 'string' ? '(seen)' : null, picture: msg && msg.picture ? '(bytes)' : null,
          pictureBytes: msg && msg.picture ? msg.picture.byteLength : 0 }));
        if (options.mode === 'silent') { return; }
        if (options.mode === 'error') {
          setTimeout(() => { if (w.onerror) { w.onerror({ message: 'made-up Worker error' }); } }, 5);
          return;
        }
        // as with a real Worker, a transferred picture is moved: the page's own copy is detached
        const moved = msg.picture instanceof ArrayBuffer && Array.isArray(transfer) && transfer.includes(msg.picture);
        const picture = moved ? structuredClone(msg.picture, { transfer: [msg.picture] }) : msg.picture;
        const message = Object.assign({}, msg, { picture });
        const { env } = nodeEnv(map, Object.assign({
          progress: (text) => {
            if (!w.terminated && w.onmessage) { w.onmessage({ data: { type: 'progress', text } }); }
          }
        }, options.extra || {}), options.opts || {});
        UploadWorker.runMessage(env, message).then((result) => {
          if (!w.terminated && w.onmessage) { w.onmessage({ data: { type: 'result', result } }); }
        });
      },
      terminate() { w.terminated = true; }
    };
    workers.push(w);
    return w;
  };
  make.workers = workers;
  make.messages = messages;
  return make;
}

module.exports = { nodeEnv, startUploadTls, startWorkerStub };
