/*
 * Frame Art - a small TLS 1.2 client on WebCrypto, for the TV's picture transfer connection.
 *
 * Ported unchanged from the owner's test app, which proved it on the TV: only this header differs.
 *
 * Classic script: in a page or a classic Worker it sets the global Tls12; under Node it is a
 * CommonJS module. It opens no connection by itself: the caller passes a transport (bytes in,
 * bytes out), so the same code runs over the TV's raw socket and over a Node socket in the tests.
 *
 * Written from RFC 5246 (TLS 1.2), RFC 5288 and RFC 5289 (AES-GCM suites), RFC 7627 (extended
 * master secret), RFC 8422 (ECDHE) and RFC 5746 (renegotiation_info).
 *
 * What it speaks, and nothing else:
 *   - TLS 1.2 only (no TLS 1.3 offer, no older version accepted);
 *   - ECDHE-RSA-AES128-GCM-SHA256 (0xC02F) and ECDHE-RSA-AES256-GCM-SHA384 (0xC030);
 *   - ECDH on P-256, and on P-384 when asked (WebCrypto on the TV has no X25519).
 *
 * DELIBERATE: the server's certificate is NOT checked (no chain, no names, no dates) and the
 * signature in ServerKeyExchange is parsed but NOT verified. The peer is the TV itself, which uses
 * a self-signed certificate; the uploader's Python library turns certificate checks off in the same
 * way. Instead the SHA-256 of the server's first certificate is handed back (serverCertSha256), so
 * the caller can see it (Frame Art does not keep or compare it).
 *
 * The server's Finished IS verified: a wrong one fails the handshake.
 *
 * Secrets (the pre-master secret, the master secret, the key block, the ECDH private key) stay in
 * local variables or in non-extractable CryptoKeys. Nothing here writes to the console or keeps a
 * log, and no error message carries key material.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else {
    root.Tls12 = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  // ---------------------------------------------------------------- constants

  var SUITES = Object.freeze({
    'ECDHE-RSA-AES128-GCM-SHA256': Object.freeze({ id: 0xc02f, hash: 'SHA-256', hashLen: 32, keyLen: 16 }),
    'ECDHE-RSA-AES256-GCM-SHA384': Object.freeze({ id: 0xc030, hash: 'SHA-384', hashLen: 48, keyLen: 32 })
  });
  var SUITE_NAMES = Object.freeze(Object.keys(SUITES));

  var CURVES = Object.freeze({
    'P-256': Object.freeze({ id: 23, bits: 256, pointLen: 65 }),   // secp256r1
    'P-384': Object.freeze({ id: 24, bits: 384, pointLen: 97 })    // secp384r1
  });
  var CURVE_NAMES = Object.freeze(Object.keys(CURVES));

  // signature_algorithms offered (RFC 5246, the signature algorithms extension; RFC 8446 for the
  // RSA-PSS RSAE codes):
  // rsa_pkcs1 with SHA-256, 384, 512, then rsa_pss_rsae with SHA-256, 384, 512.
  var SIGNATURE_ALGORITHMS = Object.freeze([0x0401, 0x0501, 0x0601, 0x0804, 0x0805, 0x0806]);

  var CONTENT = Object.freeze({ changeCipherSpec: 20, alert: 21, handshake: 22, applicationData: 23 });

  var HS = Object.freeze({
    helloRequest: 0,
    clientHello: 1,
    serverHello: 2,
    newSessionTicket: 4,
    certificate: 11,
    serverKeyExchange: 12,
    certificateRequest: 13,
    serverHelloDone: 14,
    certificateVerify: 15,
    clientKeyExchange: 16,
    finished: 20
  });

  var EXT = Object.freeze({
    serverName: 0,
    supportedGroups: 10,
    ecPointFormats: 11,
    signatureAlgorithms: 13,
    extendedMasterSecret: 23,
    renegotiationInfo: 0xff01
  });

  var ALERT_NAMES = Object.freeze({
    0: 'close_notify',
    10: 'unexpected_message',
    20: 'bad_record_mac',
    21: 'decryption_failed',
    22: 'record_overflow',
    30: 'decompression_failure',
    40: 'handshake_failure',
    41: 'no_certificate',
    42: 'bad_certificate',
    43: 'unsupported_certificate',
    44: 'certificate_revoked',
    45: 'certificate_expired',
    46: 'certificate_unknown',
    47: 'illegal_parameter',
    48: 'unknown_ca',
    49: 'access_denied',
    50: 'decode_error',
    51: 'decrypt_error',
    60: 'export_restriction',
    70: 'protocol_version',
    71: 'insufficient_security',
    80: 'internal_error',
    86: 'inappropriate_fallback',
    90: 'user_canceled',
    100: 'no_renegotiation',
    109: 'missing_extension',
    110: 'unsupported_extension',
    112: 'unrecognized_name',
    113: 'bad_certificate_status_response',
    115: 'unknown_psk_identity',
    116: 'certificate_required',
    120: 'no_application_protocol'
  });
  var A = Object.freeze({
    closeNotify: 0,
    unexpectedMessage: 10,
    badRecordMac: 20,
    recordOverflow: 22,
    handshakeFailure: 40,
    illegalParameter: 47,
    decodeError: 50,
    decryptError: 51,
    protocolVersion: 70,
    internalError: 80
  });
  // Warning alerts that may be ignored during and after the handshake. Every other alert is
  // treated as fatal, whatever level the server gave it.
  var HARMLESS_WARNINGS = Object.freeze([90, 100, 112]);

  var STEPS = Object.freeze(['client hello', 'server hello', 'certificate', 'server key exchange',
    'server hello done', 'client key exchange', 'finished', 'record']);

  var MAX_PLAIN = 16384;                 // 2^14, RFC 5246 6.2.1
  var MAX_CIPHER = 16384 + 2048;         // RFC 5246 6.2.3
  var MAX_HANDSHAKE_MESSAGE = 262144;    // far above any certificate the TV sends
  var GCM_EXPLICIT = 8;
  var GCM_TAG = 16;
  var DEFAULT_TIMEOUT_MS = 15000;
  var DEFAULT_READ_SIZE = 65536;
  var ALERT_WAIT_MS = 1000;

  // ---------------------------------------------------------------- errors

  function alertName(n) {
    return Object.prototype.hasOwnProperty.call(ALERT_NAMES, n) ? ALERT_NAMES[n] : 'alert ' + n;
  }

  /*
   * Every failure is an Error with:
   *   step: the part of the handshake (or 'record' after it) the client was in;
   *   code: 'alert' (the server sent one), 'timeout', 'closed', 'protocol', 'crypto', 'options' or 'internal';
   *   alert, alertName: only when the server sent an alert;
   *   sentAlert, sentAlertName: when this client told the server why it stopped.
   */
  function tlsError(step, message, extra) {
    var e = new Error('TLS ' + step + ': ' + message);
    e.step = step;
    var x = extra || {};
    e.code = x.code || 'protocol';
    if (typeof x.alert === 'number') {
      e.alert = x.alert;
      e.alertName = alertName(x.alert);
    }
    if (typeof x.send === 'number') {
      Object.defineProperty(e, 'toSend', { value: x.send, enumerable: false, writable: true });
    }
    return e;
  }

  function protocolError(step, message, sendAlert) {
    return tlsError(step, message, { code: 'protocol', send: sendAlert });
  }

  // ---------------------------------------------------------------- bytes

  function u8a(x) {
    if (x instanceof Uint8Array) {
      return x;
    }
    if (x instanceof ArrayBuffer) {
      return new Uint8Array(x);
    }
    if (ArrayBuffer.isView(x)) {
      return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    }
    return new Uint8Array(x);
  }

  function concat(parts) {
    var total = 0;
    var i;
    for (i = 0; i < parts.length; i += 1) {
      total += parts[i].length;
    }
    var out = new Uint8Array(total);
    var at = 0;
    for (i = 0; i < parts.length; i += 1) {
      out.set(parts[i], at);
      at += parts[i].length;
    }
    return out;
  }

  function be16(n) {
    return new Uint8Array([(n >>> 8) & 255, n & 255]);
  }

  function be24(n) {
    return new Uint8Array([(n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  }

  // 64-bit big-endian sequence number from a plain number (safe far beyond any real session).
  function be64(n) {
    var out = new Uint8Array(8);
    var high = Math.floor(n / 4294967296);
    var low = n % 4294967296;
    out[0] = (high >>> 24) & 255;
    out[1] = (high >>> 16) & 255;
    out[2] = (high >>> 8) & 255;
    out[3] = high & 255;
    out[4] = (low >>> 24) & 255;
    out[5] = (low >>> 16) & 255;
    out[6] = (low >>> 8) & 255;
    out[7] = low & 255;
    return out;
  }

  function ascii(text) {
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i += 1) {
      out[i] = text.charCodeAt(i) & 255;
    }
    return out;
  }

  function hex(bytes) {
    var digits = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < bytes.length; i += 1) {
      out += digits.charAt(bytes[i] >>> 4) + digits.charAt(bytes[i] & 15);
    }
    return out;
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) {
      return false;
    }
    var diff = 0;
    for (var i = 0; i < a.length; i += 1) {
      diff |= a[i] ^ b[i];
    }
    return diff === 0;
  }

  // A queue of incoming bytes, kept as the chunks the transport delivered.
  function ByteQueue() {
    this.chunks = [];
    this.length = 0;
  }
  ByteQueue.prototype.push = function (bytes) {
    if (bytes.length > 0) {
      this.chunks.push(bytes);
      this.length += bytes.length;
    }
  };
  ByteQueue.prototype.peek = function (n) {
    var out = new Uint8Array(n);
    var at = 0;
    for (var i = 0; i < this.chunks.length && at < n; i += 1) {
      var c = this.chunks[i];
      var k = Math.min(c.length, n - at);
      out.set(c.subarray(0, k), at);
      at += k;
    }
    return out;
  };
  ByteQueue.prototype.take = function (n) {
    var out = new Uint8Array(n);
    var at = 0;
    while (at < n) {
      var c = this.chunks[0];
      var k = Math.min(c.length, n - at);
      out.set(c.subarray(0, k), at);
      at += k;
      if (k === c.length) {
        this.chunks.shift();
      } else {
        this.chunks[0] = c.subarray(k);
      }
    }
    this.length -= n;
    return out;
  };

  // Bounds-checked reader for one handshake message body.
  function Reader(bytes, step) {
    this.b = bytes;
    this.p = 0;
    this.step = step;
  }
  Reader.prototype.need = function (n) {
    if (this.p + n > this.b.length) {
      throw protocolError(this.step, 'a message from the server is too short', A.decodeError);
    }
  };
  Reader.prototype.left = function () {
    return this.b.length - this.p;
  };
  Reader.prototype.u8 = function () {
    this.need(1);
    var v = this.b[this.p];
    this.p += 1;
    return v;
  };
  Reader.prototype.u16 = function () {
    this.need(2);
    var v = (this.b[this.p] << 8) | this.b[this.p + 1];
    this.p += 2;
    return v;
  };
  Reader.prototype.u24 = function () {
    this.need(3);
    var v = (this.b[this.p] << 16) | (this.b[this.p + 1] << 8) | this.b[this.p + 2];
    this.p += 3;
    return v;
  };
  Reader.prototype.bytes = function (n) {
    this.need(n);
    var v = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return v;
  };
  Reader.prototype.vec8 = function () {
    return this.bytes(this.u8());
  };
  Reader.prototype.vec16 = function () {
    return this.bytes(this.u16());
  };
  Reader.prototype.vec24 = function () {
    return this.bytes(this.u24());
  };
  Reader.prototype.end = function () {
    if (this.p !== this.b.length) {
      throw protocolError(this.step, 'a message from the server has extra bytes at the end', A.decodeError);
    }
  };

  function handshakeMessage(type, body) {
    return concat([new Uint8Array([type]), be24(body.length), body]);
  }

  function extension(type, data) {
    return concat([be16(type), be16(data.length), data]);
  }

  // ---------------------------------------------------------------- PRF and keys (RFC 5246 section 5)

  // PRF(secret, label, seed) = P_hash(secret, label + seed), cut to length bytes.
  async function prf(subtle, hash, secret, label, seed, length) {
    var key = await subtle.importKey('raw', secret, { name: 'HMAC', hash: hash }, false, ['sign']);
    var labelSeed = concat([ascii(label), seed]);
    var out = new Uint8Array(length);
    var got = 0;
    var a = labelSeed;
    while (got < length) {
      a = new Uint8Array(await subtle.sign('HMAC', key, a));
      var block = new Uint8Array(await subtle.sign('HMAC', key, concat([a, labelSeed])));
      var n = Math.min(block.length, length - got);
      out.set(block.subarray(0, n), got);
      got += n;
    }
    return out;
  }

  // master_secret: RFC 7627 section 4 when extended master secret was agreed (seed = the session
  // hash, the hash of every handshake message up to and including ClientKeyExchange), RFC 5246
  // section 8.1 otherwise (seed = client random + server random).
  async function masterSecret(subtle, suite, preMaster, extended, sessionHash, clientRandom, serverRandom) {
    if (extended) {
      return prf(subtle, suite.hash, preMaster, 'extended master secret', sessionHash, 48);
    }
    return prf(subtle, suite.hash, preMaster, 'master secret', concat([clientRandom, serverRandom]), 48);
  }

  // key_block for AES-GCM (RFC 5246 section 6.3, RFC 5288 section 3): no MAC keys; client key,
  // server key, then a 4-byte implicit salt for each side. Note the seed is server random first.
  async function keyBlock(subtle, suite, master, clientRandom, serverRandom) {
    var size = 2 * suite.keyLen + 8;
    var kb = await prf(subtle, suite.hash, master, 'key expansion', concat([serverRandom, clientRandom]), size);
    var k = suite.keyLen;
    return {
      clientKey: kb.slice(0, k),
      serverKey: kb.slice(k, 2 * k),
      clientSalt: kb.slice(2 * k, 2 * k + 4),
      serverSalt: kb.slice(2 * k + 4, 2 * k + 8)
    };
  }

  async function digest(subtle, hash, parts) {
    return new Uint8Array(await subtle.digest(hash, concat(parts)));
  }

  // ---------------------------------------------------------------- ClientHello

  function buildClientHello(clientRandom, suiteNames, curveNames, serverName) {
    var exts = [];
    if (typeof serverName === 'string' && serverName.length > 0) {
      var name = ascii(serverName);
      exts.push(extension(EXT.serverName, concat([be16(name.length + 3), new Uint8Array([0]), be16(name.length), name])));
    }
    var groups = curveNames.map(function (c) { return be16(CURVES[c].id); });
    exts.push(extension(EXT.supportedGroups, concat([be16(groups.length * 2)].concat(groups))));
    exts.push(extension(EXT.ecPointFormats, new Uint8Array([1, 0])));   // uncompressed only
    var sigs = SIGNATURE_ALGORITHMS.map(be16);
    exts.push(extension(EXT.signatureAlgorithms, concat([be16(sigs.length * 2)].concat(sigs))));
    exts.push(extension(EXT.extendedMasterSecret, new Uint8Array(0)));
    exts.push(extension(EXT.renegotiationInfo, new Uint8Array([0])));    // empty renegotiated_connection
    var extBytes = concat(exts);
    var suites = suiteNames.map(function (s) { return be16(SUITES[s].id); });
    var body = concat([
      new Uint8Array([3, 3]),                // client_version: TLS 1.2
      clientRandom,
      new Uint8Array([0]),                   // no session id (no resumption)
      be16(suites.length * 2)
    ].concat(suites).concat([
      new Uint8Array([1, 0]),                // compression: null only
      be16(extBytes.length),
      extBytes
    ]));
    return handshakeMessage(HS.clientHello, body);
  }

  // ---------------------------------------------------------------- record layer

  function now() {
    return Date.now();
  }

  // Waits for at least need bytes in the input queue. Returns false at end of stream.
  async function fill(c, need, deadline) {
    while (c.inq.length < need) {
      var left = deadline - now();
      if (left <= 0) {
        throw tlsError(c.step, 'no answer in time', { code: 'timeout' });
      }
      var chunk;
      try {
        chunk = await c.transport.read(Math.max(need - c.inq.length, c.readSize), left);
      } catch (e) {
        if (e && e.code === 'timeout') {
          throw tlsError(c.step, 'no answer in time', { code: 'timeout' });
        }
        throw tlsError(c.step, 'the connection failed (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'closed' });
      }
      if (!chunk || chunk.length === 0) {
        return false;
      }
      c.inq.push(u8a(chunk));
    }
    return true;
  }

  // One whole record, decrypted when the read side is protected. null at a clean end of stream
  // (no byte of a further record has arrived).
  async function readRecord(c, deadline) {
    if (!(await fill(c, 5, deadline))) {
      if (c.inq.length === 0) {
        return null;
      }
      throw tlsError(c.step, 'the connection ended in the middle of a record', { code: 'closed' });
    }
    var h = c.inq.peek(5);
    var type = h[0];
    var length = (h[3] << 8) | h[4];
    if (h[1] !== 3) {
      throw protocolError(c.step, 'the server did not answer with a TLS record', A.decodeError);
    }
    if (type < CONTENT.changeCipherSpec || type > CONTENT.applicationData) {
      throw protocolError(c.step, 'unknown record type ' + type, A.unexpectedMessage);
    }
    if (length > (c.readCipher ? MAX_CIPHER : MAX_PLAIN)) {
      throw protocolError(c.step, 'a record is longer than allowed', A.recordOverflow);
    }
    if (!(await fill(c, 5 + length, deadline))) {
      throw tlsError(c.step, 'the connection ended in the middle of a record', { code: 'closed' });
    }
    c.inq.take(5);
    var fragment = c.inq.take(length);
    if (c.readCipher) {
      fragment = await openRecord(c, type, fragment);
    }
    if (fragment.length > MAX_PLAIN) {
      throw protocolError(c.step, 'a record is longer than allowed', A.recordOverflow);
    }
    if (fragment.length === 0 && type !== CONTENT.applicationData) {
      throw protocolError(c.step, 'an empty record that may not be empty', A.unexpectedMessage);
    }
    return { type: type, data: fragment };
  }

  // AES-GCM record (RFC 5288 section 3, RFC 5246 on AEAD ciphers):
  //   nonce = 4-byte salt || 8-byte explicit nonce (sent at the start of the record);
  //   additional data = seq_num(8) || type(1) || version(2) || plaintext length(2);
  //   the record carries explicit nonce || ciphertext || 16-byte tag.
  function additionalData(seq, type, plainLength) {
    return concat([be64(seq), new Uint8Array([type, 3, 3]), be16(plainLength)]);
  }

  async function openRecord(c, type, fragment) {
    if (fragment.length < GCM_EXPLICIT + GCM_TAG) {
      throw tlsError(c.step, 'a protected record failed its check (bad_record_mac)', { code: 'crypto', send: A.badRecordMac });
    }
    var plainLength = fragment.length - GCM_EXPLICIT - GCM_TAG;
    if (plainLength > MAX_PLAIN) {
      throw protocolError(c.step, 'a record is longer than allowed', A.recordOverflow);
    }
    var nonce = concat([c.readCipher.salt, fragment.subarray(0, GCM_EXPLICIT)]);
    var aad = additionalData(c.readSeq, type, plainLength);
    var plain;
    try {
      plain = await c.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
        c.readCipher.key, fragment.subarray(GCM_EXPLICIT));
    } catch (e) {
      throw tlsError(c.step, 'a protected record failed its check (bad_record_mac)', { code: 'crypto', send: A.badRecordMac });
    }
    c.readSeq += 1;
    return new Uint8Array(plain);
  }

  async function sealRecord(c, type, data) {
    var seq = c.writeSeq;
    c.writeSeq += 1;
    var explicit = be64(seq);   // the explicit nonce is the sequence number, so it never repeats
    var nonce = concat([c.writeCipher.salt, explicit]);
    var aad = additionalData(seq, type, data.length);
    var sealed = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
      c.writeCipher.key, data));
    return concat([explicit, sealed]);
  }

  // Every record leaves through this queue, so sequence numbers and byte order always agree.
  function writeRecord(c, type, data) {
    var job = c.writeQueue.then(async function () {
      var fragment = c.writeCipher ? await sealRecord(c, type, data) : data;
      var record = concat([new Uint8Array([type, 3, 3]), be16(fragment.length), fragment]);
      await c.transport.write(record);
    });
    c.writeQueue = job.catch(function () { return undefined; });
    return job;
  }

  function withTimeLimit(promise, ms) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(false); }, ms);
      promise.then(function () {
        clearTimeout(timer);
        resolve(true);
      }, function () {
        clearTimeout(timer);
        resolve(false);
      });
    });
  }

  // Best effort: tells the server why this client stops. Never throws, waits at most a second.
  async function sendAlert(c, level, description) {
    if (!c.sendAlerts || c.alertSent) {
      return false;
    }
    c.alertSent = true;
    return withTimeLimit(writeRecord(c, CONTENT.alert, new Uint8Array([level, description])), ALERT_WAIT_MS);
  }

  // An alert record from the server. Returns 'close' for close_notify, 'ignore' for a harmless
  // warning, and throws for anything else.
  function readAlert(c, data) {
    if (data.length !== 2) {
      throw protocolError(c.step, 'an alert record of the wrong size', A.decodeError);
    }
    var level = data[0];
    var description = data[1];
    if (description === A.closeNotify) {
      return 'close';
    }
    if (level === 1 && HARMLESS_WARNINGS.indexOf(description) !== -1) {
      return 'ignore';
    }
    throw tlsError(c.step, 'the server sent alert ' + alertName(description) + ' (' + description + ')',
      { code: 'alert', alert: description });
  }

  // ---------------------------------------------------------------- handshake messages

  function takeHandshake(c) {
    if (c.hsq.length < 4) {
      return null;
    }
    var h = c.hsq.peek(4);
    var length = (h[1] << 16) | (h[2] << 8) | h[3];
    if (length > MAX_HANDSHAKE_MESSAGE) {
      throw protocolError(c.step, 'a handshake message is longer than allowed', A.decodeError);
    }
    if (c.hsq.length < 4 + length) {
      return null;
    }
    var raw = c.hsq.take(4 + length);
    return { type: raw[0], body: raw.subarray(4), raw: raw };
  }

  // The next whole handshake message (joined across records, or one of several in a record), or
  // { ccs: true } for a ChangeCipherSpec. Alerts are handled here.
  async function nextMessage(c) {
    for (;;) {
      var m = takeHandshake(c);
      if (m) {
        return m;
      }
      var rec = await readRecord(c, c.deadline);
      if (!rec) {
        throw tlsError(c.step, 'the server closed the connection', { code: 'closed' });
      }
      if (rec.type === CONTENT.handshake) {
        c.hsq.push(rec.data);
        continue;
      }
      if (c.hsq.length > 0) {
        throw protocolError(c.step, 'a handshake message was cut by another kind of record', A.unexpectedMessage);
      }
      if (rec.type === CONTENT.alert) {
        if (readAlert(c, rec.data) === 'close') {
          throw tlsError(c.step, 'the server closed the connection (close_notify)', { code: 'closed', alert: A.closeNotify });
        }
        continue;
      }
      if (rec.type === CONTENT.changeCipherSpec) {
        if (rec.data.length !== 1 || rec.data[0] !== 1) {
          throw protocolError(c.step, 'a malformed ChangeCipherSpec', A.decodeError);
        }
        return { ccs: true };
      }
      throw protocolError(c.step, 'application data before the handshake finished', A.unexpectedMessage);
    }
  }

  async function expectHandshake(c, type, what) {
    var m = await nextMessage(c);
    if (m.ccs || m.type !== type) {
      throw protocolError(c.step, 'expected ' + what + ' but the server sent ' +
        (m.ccs ? 'ChangeCipherSpec' : 'handshake message ' + m.type), A.unexpectedMessage);
    }
    return m;
  }

  function parseServerHello(c, body) {
    var r = new Reader(body, c.step);
    var version = r.u16();
    if (version !== 0x0303) {
      throw protocolError(c.step, 'the server chose version 0x' + version.toString(16) + ', only TLS 1.2 is offered', A.protocolVersion);
    }
    var serverRandom = r.bytes(32).slice();
    var sessionId = r.vec8();
    if (sessionId.length > 32) {
      throw protocolError(c.step, 'the session id is too long', A.illegalParameter);
    }
    var suiteId = r.u16();
    var suiteName = null;
    for (var i = 0; i < c.suiteNames.length; i += 1) {
      if (SUITES[c.suiteNames[i]].id === suiteId) {
        suiteName = c.suiteNames[i];
      }
    }
    if (!suiteName) {
      throw protocolError(c.step, 'the server chose suite 0x' + suiteId.toString(16) + ', which was not offered', A.illegalParameter);
    }
    if (r.u8() !== 0) {
      throw protocolError(c.step, 'the server chose compression, which was not offered', A.illegalParameter);
    }
    var ems = false;
    var seen = [];
    if (r.left() > 0) {
      var er = new Reader(r.vec16(), c.step);
      while (er.left() > 0) {
        var type = er.u16();
        var data = er.vec16();
        if (seen.indexOf(type) !== -1) {
          throw protocolError(c.step, 'the server sent extension ' + type + ' twice', A.decodeError);
        }
        seen.push(type);
        if (type === EXT.extendedMasterSecret) {
          if (data.length !== 0) {
            throw protocolError(c.step, 'a malformed extended_master_secret', A.decodeError);
          }
          ems = true;
        } else if (type === EXT.renegotiationInfo) {
          // RFC 5746 3.4: on a first handshake it must be empty.
          if (data.length !== 1 || data[0] !== 0) {
            throw protocolError(c.step, 'renegotiation_info is not empty', A.handshakeFailure);
          }
        } else if (type === EXT.ecPointFormats) {
          var formats = new Reader(data, c.step).vec8();
          if (Array.prototype.indexOf.call(formats, 0) === -1) {
            throw protocolError(c.step, 'the server does not accept uncompressed points', A.illegalParameter);
          }
        }
        // Any other extension is noted (by number only) and otherwise left alone.
      }
    }
    r.end();
    return { serverRandom: serverRandom, suiteName: suiteName, extendedMasterSecret: ems, extensions: seen };
  }

  function parseCertificate(c, body) {
    var r = new Reader(body, c.step);
    var listLength = r.u24();
    if (listLength !== r.left()) {
      throw protocolError(c.step, 'the certificate list length does not match', A.decodeError);
    }
    var first = null;
    var count = 0;
    while (r.left() > 0) {
      var cert = r.vec24();
      if (cert.length === 0) {
        throw protocolError(c.step, 'an empty certificate', A.decodeError);
      }
      if (!first) {
        first = cert.slice();
      }
      count += 1;
    }
    if (!first) {
      throw protocolError(c.step, 'the server sent no certificate', A.handshakeFailure);
    }
    // DELIBERATE: no chain, name, date or key-usage checks (see the top of this file).
    return { first: first, count: count };
  }

  async function parseServerKeyExchange(c, body) {
    var r = new Reader(body, c.step);
    if (r.u8() !== 3) {   // ECCurveType named_curve (RFC 8422 5.4)
      throw protocolError(c.step, 'the server did not use a named curve', A.illegalParameter);
    }
    var curveId = r.u16();
    var curveName = null;
    for (var i = 0; i < c.curveNames.length; i += 1) {
      if (CURVES[c.curveNames[i]].id === curveId) {
        curveName = c.curveNames[i];
      }
    }
    if (!curveName) {
      throw protocolError(c.step, 'the server chose curve ' + curveId + ', which was not offered', A.illegalParameter);
    }
    var point = r.vec8().slice();
    if (point.length !== CURVES[curveName].pointLen || point[0] !== 4) {
      throw protocolError(c.step, 'the server key is not an uncompressed point on ' + curveName, A.illegalParameter);
    }
    // The signature over the key exchange parameters is parsed for its shape and deliberately NOT
    // verified (see the top of this file).
    r.u16();      // SignatureAndHashAlgorithm
    r.vec16();    // signature
    r.end();
    var serverPublic;
    try {
      serverPublic = await c.subtle.importKey('raw', point, { name: 'ECDH', namedCurve: curveName }, false, []);
    } catch (e) {
      throw protocolError(c.step, 'the server key is not a valid point on ' + curveName, A.illegalParameter);
    }
    return { curveName: curveName, serverPublic: serverPublic };
  }

  function parseCertificateRequest(c, body) {
    var r = new Reader(body, c.step);
    r.vec8();     // certificate types
    r.vec16();    // signature algorithms
    r.vec16();    // certificate authorities
    r.end();
  }

  // ---------------------------------------------------------------- the handshake

  async function handshake(c) {
    c.step = 'client hello';
    var clientRandom = c.randomBytes(32);
    var transcript = [];
    var hello = buildClientHello(clientRandom, c.suiteNames, c.curveNames, c.serverName);
    transcript.push(hello);
    try {
      await writeRecord(c, CONTENT.handshake, hello);
    } catch (e) {
      throw tlsError(c.step, 'could not send (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'closed' });
    }

    c.step = 'server hello';
    var m = await expectHandshake(c, HS.serverHello, 'ServerHello');
    var sh = parseServerHello(c, m.body);
    transcript.push(m.raw);
    var suite = SUITES[sh.suiteName];

    c.step = 'certificate';
    m = await expectHandshake(c, HS.certificate, 'Certificate');
    var cert = parseCertificate(c, m.body);
    transcript.push(m.raw);
    var certSha256 = hex(await digest(c.subtle, 'SHA-256', [cert.first]));

    c.step = 'server key exchange';
    m = await expectHandshake(c, HS.serverKeyExchange, 'ServerKeyExchange');
    var ske = await parseServerKeyExchange(c, m.body);
    transcript.push(m.raw);

    c.step = 'server hello done';
    var certificateRequested = false;
    m = await nextMessage(c);
    if (!m.ccs && m.type === HS.certificateRequest) {
      parseCertificateRequest(c, m.body);
      transcript.push(m.raw);
      certificateRequested = true;
      m = await nextMessage(c);
    }
    if (m.ccs || m.type !== HS.serverHelloDone) {
      throw protocolError(c.step, 'expected ServerHelloDone', A.unexpectedMessage);
    }
    if (m.body.length !== 0) {
      throw protocolError(c.step, 'ServerHelloDone is not empty', A.decodeError);
    }
    transcript.push(m.raw);

    c.step = 'client key exchange';
    var curve = CURVES[ske.curveName];
    var mine = await c.subtle.generateKey({ name: 'ECDH', namedCurve: ske.curveName }, false, ['deriveBits']);
    var myPoint = new Uint8Array(await c.subtle.exportKey('raw', mine.publicKey));
    var preMaster = new Uint8Array(await c.subtle.deriveBits({ name: 'ECDH', public: ske.serverPublic }, mine.privateKey, curve.bits));
    mine = null;
    var flight = [];
    if (certificateRequested) {
      // No client certificate: an empty list, as RFC 5246 7.4.6 allows.
      var emptyCertificate = handshakeMessage(HS.certificate, be24(0));
      transcript.push(emptyCertificate);
      flight.push(emptyCertificate);
    }
    var cke = handshakeMessage(HS.clientKeyExchange, concat([new Uint8Array([myPoint.length]), myPoint]));
    transcript.push(cke);
    flight.push(cke);
    var sessionHash = sh.extendedMasterSecret ? await digest(c.subtle, suite.hash, transcript) : null;
    var master = await masterSecret(c.subtle, suite, preMaster, sh.extendedMasterSecret, sessionHash, clientRandom, sh.serverRandom);
    preMaster.fill(0);
    var kb = await keyBlock(c.subtle, suite, master, clientRandom, sh.serverRandom);
    var usage = ['encrypt', 'decrypt'];
    var clientCipher = { key: await c.subtle.importKey('raw', kb.clientKey, { name: 'AES-GCM' }, false, usage), salt: kb.clientSalt };
    var serverCipher = { key: await c.subtle.importKey('raw', kb.serverKey, { name: 'AES-GCM' }, false, usage), salt: kb.serverSalt };
    kb.clientKey.fill(0);
    kb.serverKey.fill(0);
    try {
      for (var i = 0; i < flight.length; i += 1) {
        await writeRecord(c, CONTENT.handshake, flight[i]);
      }
      await writeRecord(c, CONTENT.changeCipherSpec, new Uint8Array([1]));
    } catch (e) {
      throw tlsError(c.step, 'could not send (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'closed' });
    }
    c.writeCipher = clientCipher;
    c.writeSeq = 0;

    c.step = 'finished';
    var clientVerify = await prf(c.subtle, suite.hash, master, 'client finished', await digest(c.subtle, suite.hash, transcript), 12);
    var clientFinished = handshakeMessage(HS.finished, clientVerify);
    transcript.push(clientFinished);
    try {
      await writeRecord(c, CONTENT.handshake, clientFinished);
    } catch (e) {
      throw tlsError(c.step, 'could not send (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'closed' });
    }
    for (;;) {
      m = await nextMessage(c);
      if (m.ccs) {
        break;
      }
      if (m.type === HS.newSessionTicket) {
        // Not asked for, and ignored; it is still part of the transcript (RFC 5077 3.3).
        transcript.push(m.raw);
        continue;
      }
      throw protocolError(c.step, 'expected ChangeCipherSpec', A.unexpectedMessage);
    }
    c.readCipher = serverCipher;
    c.readSeq = 0;
    var expected = await prf(c.subtle, suite.hash, master, 'server finished', await digest(c.subtle, suite.hash, transcript), 12);
    master.fill(0);
    m = await expectHandshake(c, HS.finished, 'Finished');
    if (m.body.length !== 12) {
      throw protocolError(c.step, 'the server Finished has the wrong size', A.decodeError);
    }
    if (!sameBytes(m.body, expected)) {
      throw tlsError(c.step, 'the server Finished verify data is wrong', { code: 'crypto', send: A.decryptError });
    }
    if (c.hsq.length > 0) {
      throw protocolError(c.step, 'extra handshake bytes after Finished', A.unexpectedMessage);
    }

    c.step = 'record';
    return {
      suite: sh.suiteName,
      curve: ske.curveName,
      extendedMasterSecret: sh.extendedMasterSecret,
      serverCertSha256: certSha256,
      serverCertCount: cert.count,
      certificateRequested: certificateRequested,
      serverExtensions: sh.extensions.slice()
    };
  }

  // ---------------------------------------------------------------- after the handshake

  async function fail(c, err) {
    c.failed = err;
    if (typeof err.toSend === 'number') {
      var sent = await sendAlert(c, 2, err.toSend);
      if (sent) {
        err.sentAlert = err.toSend;
        err.sentAlertName = alertName(err.toSend);
      }
    }
    return err;
  }

  function asTlsError(c, e) {
    if (e && typeof e.step === 'string' && STEPS.indexOf(e.step) !== -1) {
      return e;
    }
    return tlsError(c.step, 'internal error (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'internal', send: A.internalError });
  }

  async function appRead(c, maxBytes, timeoutMs) {
    if (c.failed) {
      throw c.failed;
    }
    var max = (typeof maxBytes === 'number' && maxBytes >= 1) ? Math.floor(maxBytes) : DEFAULT_READ_SIZE;
    if (c.appq.length > 0) {
      return c.appq.take(Math.min(max, c.appq.length));
    }
    if (c.peerClosed || c.closed) {
      return new Uint8Array(0);
    }
    if (c.reading) {
      throw tlsError('record', 'another read is still waiting', { code: 'options' });
    }
    c.reading = true;
    var deadline = now() + ((typeof timeoutMs === 'number' && timeoutMs >= 0) ? timeoutMs : DEFAULT_TIMEOUT_MS);
    try {
      while (c.appq.length === 0) {
        var rec = await readRecord(c, deadline);
        if (!rec) {
          // End of stream without close_notify: the TV may simply close after the last byte.
          c.peerClosed = true;
          c.endedWithoutCloseNotify = true;
          break;
        }
        if (rec.type === CONTENT.applicationData) {
          c.appq.push(rec.data);
        } else if (rec.type === CONTENT.alert) {
          if (readAlert(c, rec.data) === 'close') {
            c.peerClosed = true;
            break;
          }
        } else if (rec.type === CONTENT.handshake) {
          c.hsq.push(rec.data);
          var m;
          while ((m = takeHandshake(c)) !== null) {
            // A HelloRequest (renegotiation) or a late NewSessionTicket is ignored.
            if (m.type !== HS.helloRequest && m.type !== HS.newSessionTicket) {
              throw protocolError(c.step, 'unexpected handshake message ' + m.type + ' after the handshake', A.unexpectedMessage);
            }
          }
        } else {
          throw protocolError(c.step, 'unexpected ChangeCipherSpec after the handshake', A.unexpectedMessage);
        }
      }
    } catch (e) {
      var err = asTlsError(c, e);
      if (err.code !== 'timeout') {
        throw await fail(c, err);
      }
      throw err;   // a time-out leaves the session usable: bytes that came in stay queued
    } finally {
      c.reading = false;
    }
    if (c.appq.length === 0) {
      return new Uint8Array(0);
    }
    return c.appq.take(Math.min(max, c.appq.length));
  }

  async function appWrite(c, bytes) {
    if (c.failed) {
      throw c.failed;
    }
    if (c.closed) {
      throw tlsError('record', 'the session is closed', { code: 'closed' });
    }
    var data = u8a(bytes);
    for (var at = 0; at < data.length; at += MAX_PLAIN) {
      try {
        await writeRecord(c, CONTENT.applicationData, data.subarray(at, Math.min(data.length, at + MAX_PLAIN)));
      } catch (e) {
        throw tlsError('record', 'could not send (' + String((e && e.message) || e).slice(0, 120) + ')', { code: 'closed' });
      }
    }
  }

  async function appClose(c, options) {
    if (c.closed) {
      return;
    }
    c.closed = true;
    var notify = !(options && options.notify === false);
    if (notify && !c.failed) {
      await sendAlert(c, 1, A.closeNotify);
    }
  }

  // ---------------------------------------------------------------- connect

  function pickList(value, fallback, known, what) {
    var list = (value === undefined || value === null) ? fallback : value;
    if (!Array.isArray(list) || list.length === 0) {
      throw tlsError('client hello', what + ' must be a non-empty list', { code: 'options' });
    }
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      if (known.indexOf(list[i]) === -1) {
        throw tlsError('client hello', 'unknown ' + what.replace(/s$/, '') + ' "' + String(list[i]).slice(0, 40) + '"', { code: 'options' });
      }
      if (out.indexOf(list[i]) === -1) {
        out.push(list[i]);
      }
    }
    return out;
  }

  function makeRandom(option) {
    var fn = option;
    if (typeof fn !== 'function') {
      var g = (typeof globalThis !== 'undefined') ? globalThis : null;
      if (!g || !g.crypto || typeof g.crypto.getRandomValues !== 'function') {
        throw tlsError('client hello', 'no source of random bytes', { code: 'options' });
      }
      fn = function (a) { return g.crypto.getRandomValues(a); };
    }
    return function (n) {
      var a = new Uint8Array(n);
      var r = fn(a);
      var out = (r && r.length === n) ? u8a(r) : a;
      return out;
    };
  }

  function makeConnection(transport, o) {
    if (!transport || typeof transport.read !== 'function' || typeof transport.write !== 'function') {
      throw tlsError('client hello', 'the transport needs read and write', { code: 'options' });
    }
    var subtle = o.subtle;
    if (!subtle) {
      var g = (typeof globalThis !== 'undefined') ? globalThis : null;
      subtle = (g && g.crypto) ? g.crypto.subtle : null;
    }
    if (!subtle) {
      throw tlsError('client hello', 'WebCrypto is not available', { code: 'options' });
    }
    var timeoutMs = (typeof o.timeoutMs === 'number' && o.timeoutMs > 0) ? o.timeoutMs : DEFAULT_TIMEOUT_MS;
    return {
      transport: transport,
      subtle: subtle,
      randomBytes: makeRandom(o.randomBytes),
      suiteNames: pickList(o.suites, SUITE_NAMES, SUITE_NAMES, 'suites'),
      curveNames: pickList(o.curves, ['P-256'], CURVE_NAMES, 'curves'),
      serverName: (typeof o.serverName === 'string' && o.serverName) ? o.serverName : null,
      sendAlerts: o.sendAlerts !== false,
      readSize: (typeof o.readSize === 'number' && o.readSize >= 1) ? Math.floor(o.readSize) : DEFAULT_READ_SIZE,
      deadline: now() + timeoutMs,
      step: 'client hello',
      inq: new ByteQueue(),
      hsq: new ByteQueue(),
      appq: new ByteQueue(),
      writeQueue: Promise.resolve(),
      readCipher: null,
      writeCipher: null,
      readSeq: 0,
      writeSeq: 0,
      failed: null,
      closed: false,
      peerClosed: false,
      endedWithoutCloseNotify: false,
      reading: false,
      alertSent: false
    };
  }

  /*
   * connect(transport, options) -> Promise of a session.
   *   transport: { write(Uint8Array) -> Promise, read(maxBytes, timeoutMs) -> Promise<Uint8Array> }
   *     read resolves with at least one byte, or an empty array at end of stream, and rejects with
   *     an Error whose code is 'timeout' when nothing came in time.
   *   options: timeoutMs (whole handshake, default 15000), suites, curves (default ['P-256']),
   *     subtle, randomBytes, serverName (default none), sendAlerts (default true; false means
   *     nothing but the handshake itself is ever sent), readSize (bytes asked of each transport read).
   */
  async function connect(transport, options) {
    var c = makeConnection(transport, options || {});
    var info;
    try {
      info = await handshake(c);
    } catch (e) {
      throw await fail(c, asTlsError(c, e));
    }
    return Object.freeze({
      version: 'TLS 1.2',
      suite: info.suite,
      curve: info.curve,
      extendedMasterSecret: info.extendedMasterSecret,
      serverCertSha256: info.serverCertSha256,
      serverCertCount: info.serverCertCount,
      certificateRequested: info.certificateRequested,
      serverExtensions: Object.freeze(info.serverExtensions),
      read: function (maxBytes, timeoutMs) { return appRead(c, maxBytes, timeoutMs); },
      write: function (bytes) { return appWrite(c, bytes); },
      close: function (closeOptions) { return appClose(c, closeOptions); },
      endedWithoutCloseNotify: function () { return c.endedWithoutCloseNotify; }
    });
  }

  return Object.freeze({
    connect: connect,
    SUITES: SUITE_NAMES,
    CURVES: CURVE_NAMES,
    STEPS: STEPS,
    ALERT_NAMES: ALERT_NAMES,
    alertName: alertName,
    // Pure helpers, exposed only so the tests can check them against Node's own crypto.
    forTests: Object.freeze({
      prf: prf,
      masterSecret: function (subtle, suiteName, preMaster, extended, sessionHash, clientRandom, serverRandom) {
        return masterSecret(subtle, SUITES[suiteName], preMaster, extended, sessionHash, clientRandom, serverRandom);
      },
      keyBlock: function (subtle, suiteName, master, clientRandom, serverRandom) {
        return keyBlock(subtle, SUITES[suiteName], master, clientRandom, serverRandom);
      },
      buildClientHello: buildClientHello,
      additionalData: additionalData
    })
  });
}));
