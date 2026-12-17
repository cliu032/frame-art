/*
 * Helpers for test/tls12.test.js: a throwaway self-signed certificate made with the openssl binary
 * already on this computer, Node TLS servers on 127.0.0.1, a transport made from net.Socket that
 * follows the interface js/tls12.js expects, a record-aware proxy that can change bytes on the
 * way, and a reference TLS 1.2 PRF written on Node's own crypto (createHmac).
 *
 * Nothing here reaches beyond 127.0.0.1. The certificate folder is a fixed folder in the system
 * temporary directory; each run overwrites the same two files instead of adding new ones.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const LOOPBACK = '127.0.0.1';

// ------------------------------------------------------------------ certificate

let made = null;

function opensslBinary() {
  for (const p of ['/opt/homebrew/bin/openssl', '/usr/local/bin/openssl', '/usr/bin/openssl']) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  return 'openssl';
}

// RSA 2048 self-signed certificate, made at test time. Returns { key, cert, certDer, sha256 }.
function makeCertificate() {
  if (made) {
    return made;
  }
  const dir = path.join(os.tmpdir(), 'frame-art-tests', 'core-tls12');
  fs.mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, 'test-only.key.pem');
  const certPath = path.join(dir, 'test-only.cert.pem');
  const common = ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '2', '-sha512', '-subj', '/CN=Frame Art test only'];
  const bin = opensslBinary();
  try {
    execFileSync(bin, common.concat(['-noenc']), { stdio: 'pipe' });
  } catch (e) {
    execFileSync(bin, common.concat(['-nodes']), { stdio: 'pipe' });
  }
  const key = fs.readFileSync(keyPath);
  const cert = fs.readFileSync(certPath);
  const x509 = new crypto.X509Certificate(cert);
  made = {
    key,
    cert,
    certDer: x509.raw,
    sha256: x509.fingerprint256.replace(/:/g, '').toLowerCase(),
    keyBits: x509.publicKey.asymmetricKeyDetails.modulusLength
  };
  return made;
}

// ------------------------------------------------------------------ transport

/*
 * The transport interface of js/tls12.js on top of a net.Socket:
 *   read(maxBytes, timeoutMs) resolves with 1..maxBytes bytes, or an empty array at end of
 *   stream, and rejects with an Error whose code is 'timeout' when nothing came in time.
 * pieceSize: deliver at most this many bytes per read (1 = one byte at a time).
 * gatherMs: once something has arrived, wait this long and deliver everything that came (joined).
 */
class SocketTransport {
  constructor(socket, options = {}) {
    this.socket = socket;
    this.pieceSize = options.pieceSize || Infinity;
    this.gatherMs = options.gatherMs || 0;
    this.queue = [];
    this.size = 0;
    this.ended = false;
    this.failure = null;
    this.waiters = [];
    this.readCalls = 0;
    this.biggestPiece = 0;
    this.bytesWritten = 0;
    socket.on('data', (d) => {
      this.queue.push(d);
      this.size += d.length;
      this.wake();
    });
    socket.on('end', () => {
      this.ended = true;
      this.wake();
    });
    socket.on('close', () => {
      this.ended = true;
      this.wake();
    });
    socket.on('error', (e) => {
      this.failure = e;
      this.wake();
    });
  }

  wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) {
      f();
    }
  }

  take(maxBytes) {
    const n = Math.min(maxBytes, this.size, this.pieceSize);
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const c = this.queue[0];
      const k = Math.min(c.length, n - at);
      out.set(c.subarray(0, k), at);
      at += k;
      if (k === c.length) {
        this.queue.shift();
      } else {
        this.queue[0] = c.subarray(k);
      }
    }
    this.size -= n;
    this.biggestPiece = Math.max(this.biggestPiece, n);
    return out;
  }

  read(maxBytes, timeoutMs) {
    this.readCalls += 1;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          fn();
        }
      };
      const timer = setTimeout(() => finish(() => {
        const e = new Error('no data in time');
        e.code = 'timeout';
        reject(e);
      }), timeoutMs);
      const check = () => {
        if (done) {
          return;
        }
        if (this.size > 0) {
          if (this.gatherMs > 0) {
            setTimeout(() => finish(() => resolve(this.take(maxBytes))), this.gatherMs);
          } else {
            finish(() => resolve(this.take(maxBytes)));
          }
          return;
        }
        if (this.failure) {
          finish(() => reject(this.failure));
          return;
        }
        if (this.ended) {
          finish(() => resolve(new Uint8Array(0)));
          return;
        }
        this.waiters.push(check);
      };
      check();
    });
  }

  write(bytes) {
    this.bytesWritten += bytes.length;
    return new Promise((resolve, reject) => {
      this.socket.write(Buffer.from(bytes), (err) => (err ? reject(err) : resolve()));
    });
  }
}

function openTransport(port, options) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: LOOPBACK, port });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.removeListener('error', reject);
      resolve({ socket, transport: new SocketTransport(socket, options) });
    });
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server.address().port)));
}

function closeServer(server, sockets) {
  for (const s of sockets) {
    s.destroy();
  }
  return new Promise((resolve) => server.close(() => resolve()));
}

// ------------------------------------------------------------------ servers

/*
 * A Node TLS server on 127.0.0.1, by default pinned to TLS 1.2 with the given suite and curve.
 * onSecure(socket) runs for each finished handshake (default: echo). Keeps the server's keylog
 * lines (client random -> master secret, as hex) so tests can check the client's keys against
 * OpenSSL's own. Returns { port, keylog, waitKeylog(clientRandomHex), errors, ended, close() }.
 */
async function startTlsServer(options = {}) {
  const cert = makeCertificate();
  const settings = {
    key: cert.key,
    cert: cert.cert,
    minVersion: options.minVersion || 'TLSv1.2',
    maxVersion: options.maxVersion || 'TLSv1.2',
    ciphers: options.ciphers || options.suite || 'ECDHE-RSA-AES128-GCM-SHA256',
    ecdhCurve: options.curve || 'P-256'
  };
  if (options.secureOptions !== undefined) {
    settings.secureOptions = options.secureOptions;
  }
  if (options.requestCert) {
    settings.requestCert = true;
    settings.rejectUnauthorized = false;
  }
  const sockets = new Set();
  const keylog = new Map();
  const keylogWaiters = new Map();
  const errors = [];
  const ended = [];
  const onSecure = options.onSecure || ((s) => s.pipe(s));
  const server = tls.createServer(settings, (s) => {
    s.on('error', () => {});
    s.on('end', () => ended.push(true));
    onSecure(s);
  });
  server.on('connection', (raw) => {
    sockets.add(raw);
    raw.on('close', () => sockets.delete(raw));
  });
  server.on('tlsClientError', (e) => errors.push(e));
  server.on('keylog', (line) => {
    const m = /^CLIENT_RANDOM ([0-9a-fA-F]{64}) ([0-9a-fA-F]{96})/.exec(line.toString('latin1'));
    if (m) {
      const cr = m[1].toLowerCase();
      keylog.set(cr, Buffer.from(m[2], 'hex'));
      const w = keylogWaiters.get(cr);
      if (w) {
        keylogWaiters.delete(cr);
        w(keylog.get(cr));
      }
    }
  });
  const port = await listen(server);
  return {
    port,
    keylog,
    errors,
    ended,
    waitKeylog(clientRandomHex) {
      if (keylog.has(clientRandomHex)) {
        return Promise.resolve(keylog.get(clientRandomHex));
      }
      return new Promise((resolve) => keylogWaiters.set(clientRandomHex, resolve));
    },
    close: () => closeServer(server, sockets)
  };
}

// A plain TCP server on 127.0.0.1. onConnection(socket) decides what happens.
async function startRawServer(onConnection) {
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => {});
    onConnection(s);
  });
  const port = await listen(server);
  return { port, close: () => closeServer(server, sockets) };
}

// ------------------------------------------------------------------ proxy

/*
 * A TCP proxy on 127.0.0.1 in front of targetPort that cuts both directions into TLS records.
 * Every record passes a hook in order (the hooks may be async):
 *   onServerRecord(record, state) / onClientRecord(record, state)
 * where record = { type, version, data (Buffer, the fragment), raw (Buffer, header + fragment) }
 * and state counts records and notes when each side sent ChangeCipherSpec. A hook returns
 * undefined to pass the record on unchanged, or { forward: [Buffer...], end: true|false }.
 * The proxy keeps every record it saw in state.server and state.client.
 */
async function startProxy(targetPort, hooks = {}) {
  const sockets = new Set();
  const states = [];
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('error', () => {});
    const upstream = net.connect({ host: LOOPBACK, port: targetPort });
    sockets.add(upstream);
    upstream.on('error', () => {});
    const state = { server: [], client: [], serverCcs: false, clientCcs: false };
    states.push(state);
    const pump = (from, to, side, hook) => {
      let buf = Buffer.alloc(0);
      let chain = Promise.resolve();
      let stopped = false;
      from.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const records = [];
        while (buf.length >= 5) {
          const len = buf.readUInt16BE(3);
          if (buf.length < 5 + len) {
            break;
          }
          const raw = buf.subarray(0, 5 + len);
          buf = buf.subarray(5 + len);
          records.push({ type: raw[0], version: raw.readUInt16BE(1), data: Buffer.from(raw.subarray(5)), raw: Buffer.from(raw) });
        }
        for (const rec of records) {
          chain = chain.then(async () => {
            if (stopped) {
              return;
            }
            const list = side === 'server' ? state.server : state.client;
            rec.index = list.length;
            rec.afterCcs = side === 'server' ? state.serverCcs : state.clientCcs;
            list.push(rec);
            const out = hook ? await hook(rec, state) : undefined;
            if (rec.type === 20) {
              if (side === 'server') {
                state.serverCcs = true;
              } else {
                state.clientCcs = true;
              }
            }
            const forward = out ? out.forward : [rec.raw];
            for (const b of forward) {
              to.write(b);
            }
            if (out && out.end) {
              stopped = true;
              to.end();
              from.destroy();
            }
          });
        }
      });
      from.on('end', () => {
        chain = chain.then(() => {
          if (!stopped) {
            to.end();
          }
        });
      });
    };
    pump(upstream, client, 'server', hooks.onServerRecord);
    pump(client, upstream, 'client', hooks.onClientRecord);
  });
  const port = await listen(server);
  return { port, states, close: () => closeServer(server, sockets) };
}

// ------------------------------------------------------------------ reference TLS 1.2 maths (Node crypto)

function refPrf(hash, secret, label, seed, length) {
  const labelSeed = Buffer.concat([Buffer.from(label, 'latin1'), Buffer.from(seed)]);
  const out = [];
  let got = 0;
  let a = labelSeed;
  while (got < length) {
    a = crypto.createHmac(hash, secret).update(a).digest();
    const block = crypto.createHmac(hash, secret).update(Buffer.concat([a, labelSeed])).digest();
    out.push(block);
    got += block.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

const SUITE_INFO = {
  0xc02f: { name: 'ECDHE-RSA-AES128-GCM-SHA256', hash: 'sha256', keyLen: 16, cipher: 'aes-128-gcm' },
  0xc030: { name: 'ECDHE-RSA-AES256-GCM-SHA384', hash: 'sha384', keyLen: 32, cipher: 'aes-256-gcm' }
};

function refKeyBlock(suiteId, master, clientRandom, serverRandom) {
  const s = SUITE_INFO[suiteId];
  const kb = refPrf(s.hash, master, 'key expansion', Buffer.concat([serverRandom, clientRandom]), 2 * s.keyLen + 8);
  return {
    clientKey: kb.subarray(0, s.keyLen),
    serverKey: kb.subarray(s.keyLen, 2 * s.keyLen),
    clientSalt: kb.subarray(2 * s.keyLen, 2 * s.keyLen + 4),
    serverSalt: kb.subarray(2 * s.keyLen + 4, 2 * s.keyLen + 8)
  };
}

function refAad(seq, type, length) {
  const b = Buffer.alloc(13);
  b.writeBigUInt64BE(BigInt(seq), 0);
  b[8] = type;
  b[9] = 3;
  b[10] = 3;
  b.writeUInt16BE(length, 11);
  return b;
}

// Opens one AES-GCM record fragment (explicit nonce + ciphertext + tag) with Node's crypto.
function refOpen(suiteId, key, salt, seq, type, fragment) {
  const s = SUITE_INFO[suiteId];
  const explicit = fragment.subarray(0, 8);
  const body = fragment.subarray(8, fragment.length - 16);
  const tag = fragment.subarray(fragment.length - 16);
  const d = crypto.createDecipheriv(s.cipher, key, Buffer.concat([salt, explicit]), { authTagLength: 16 });
  d.setAAD(refAad(seq, type, body.length));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]);
}

function refSeal(suiteId, key, salt, seq, type, explicit, plain) {
  const s = SUITE_INFO[suiteId];
  const c = crypto.createCipheriv(s.cipher, key, Buffer.concat([salt, explicit]), { authTagLength: 16 });
  c.setAAD(refAad(seq, type, plain.length));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([explicit, body, c.getAuthTag()]);
}

// Splits handshake bytes (as carried in records) into whole messages.
function splitHandshake(bytes) {
  const out = [];
  let at = 0;
  while (at + 4 <= bytes.length) {
    const len = bytes.readUIntBE(at + 1, 3);
    out.push(bytes.subarray(at, at + 4 + len));
    at += 4 + len;
  }
  return out;
}

function record(type, data, version = 0x0303) {
  const h = Buffer.alloc(5);
  h[0] = type;
  h.writeUInt16BE(version, 1);
  h.writeUInt16BE(data.length, 3);
  return Buffer.concat([h, data]);
}

function handshakeMessage(type, body) {
  const h = Buffer.alloc(4);
  h[0] = type;
  h.writeUIntBE(body.length, 1, 3);
  return Buffer.concat([h, body]);
}

// ------------------------------------------------------------------ session helpers

async function readExactly(session, n, timeoutMs = 5000, piece = 65536) {
  const parts = [];
  let got = 0;
  while (got < n) {
    const b = await session.read(Math.min(piece, n - got), timeoutMs);
    if (b.length === 0) {
      throw new Error('ended after ' + got + ' of ' + n + ' bytes');
    }
    parts.push(Buffer.from(b));
    got += b.length;
  }
  return Buffer.concat(parts);
}

async function readToEnd(session, piece, timeoutMs = 5000) {
  const parts = [];
  let reads = 0;
  for (;;) {
    const b = await session.read(piece, timeoutMs);
    reads += 1;
    if (b.length === 0) {
      break;
    }
    if (b.length > piece) {
      throw new Error('a read gave more than asked');
    }
    parts.push(Buffer.from(b));
  }
  return { data: Buffer.concat(parts), reads };
}

function waitFor(check, ms = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) {
        resolve();
      } else if (Date.now() - started > ms) {
        reject(new Error('condition not met in time'));
      } else {
        setTimeout(tick, 10);
      }
    };
    tick();
  });
}

module.exports = {
  LOOPBACK,
  makeCertificate,
  SocketTransport,
  openTransport,
  startTlsServer,
  startRawServer,
  startProxy,
  refPrf,
  refKeyBlock,
  refOpen,
  refSeal,
  refAad,
  SUITE_INFO,
  splitHandshake,
  record,
  handshakeMessage,
  readExactly,
  readToEnd,
  waitFor
};
