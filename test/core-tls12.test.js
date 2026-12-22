/*
 * js/tls12.js against Node's own TLS server (OpenSSL) on 127.0.0.1, with an RSA 2048 self-signed
 * certificate made at test time. Every server is pinned to TLS 1.2 and to the suite and curve the
 * test names. Byte changes are made by a small record-aware proxy in front of the server.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Tls12 = require('../app/js/tls12.js');
const H = require('./helpers/tls12-helpers.js');

const SUITES = ['ECDHE-RSA-AES128-GCM-SHA256', 'ECDHE-RSA-AES256-GCM-SHA384'];
const CURVES = ['P-256', 'P-384'];
const SLOW = { timeout: 30000 };
const THUMBNAIL_SIZE = 43000;

// What the TV sends on the transfer connection for one thumbnail: a 4-byte big-endian header
// length, a JSON header, then the picture bytes.
function thumbnailStream(size) {
  const picture = crypto.randomBytes(size);
  picture[0] = 0xff;
  picture[1] = 0xd8;
  picture[2] = 0xff;
  const header = Buffer.from(JSON.stringify({ fileID: 'TEST_0001', fileType: 'jpg', fileLength: size, num: 0, total: 1 }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length, 0);
  return { stream: Buffer.concat([length, header, picture]), picture };
}

function parseThumbnailStream(bytes) {
  const headerLength = bytes.readUInt32BE(0);
  const header = JSON.parse(bytes.subarray(4, 4 + headerLength).toString('utf8'));
  const picture = bytes.subarray(4 + headerLength);
  return { header, picture };
}

function sha256(b) {
  return crypto.createHash('sha256').update(b).digest('hex');
}

async function withServer(serverOptions, run) {
  const server = await H.startTlsServer(serverOptions);
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

async function connectTo(port, transportOptions, tlsOptions) {
  const t = await H.openTransport(port, transportOptions);
  try {
    const session = await Tls12.connect(t.transport, tlsOptions);
    return Object.assign(t, { session });
  } catch (e) {
    t.socket.destroy();
    throw e;
  }
}

async function failedConnect(port, transportOptions, tlsOptions) {
  const t = await H.openTransport(port, transportOptions);
  try {
    await Tls12.connect(t.transport, tlsOptions);
  } catch (e) {
    return { error: e, transport: t.transport, socket: t.socket };
  } finally {
    t.socket.destroy();
  }
  throw new Error('the handshake was expected to fail');
}

async function echoCheck(session, size) {
  const data = crypto.randomBytes(size);
  await session.write(data);
  const back = await H.readExactly(session, size, 5000);
  assert.equal(sha256(back), sha256(data), 'echoed bytes differ');
}

// ------------------------------------------------------------------ handshakes

for (const suite of SUITES) {
  for (const curve of CURVES) {
    test('handshake and echo: ' + suite + ' on ' + curve, SLOW, async () => {
      await withServer({ suite, curve }, async (server) => {
        const curves = curve === 'P-384' ? ['P-256', 'P-384'] : undefined;
        const c = await connectTo(server.port, {}, { curves, suites: [suite] });
        const s = c.session;
        assert.equal(s.version, 'TLS 1.2');
        assert.equal(s.suite, suite);
        assert.equal(s.curve, curve);
        assert.equal(s.extendedMasterSecret, true);
        assert.equal(s.serverCertSha256, H.makeCertificate().sha256);
        assert.equal(s.certificateRequested, false);
        await echoCheck(s, 5);
        await echoCheck(s, 40000);   // three records each way: sequence numbers move on
        await s.close();
        await H.waitFor(() => server.ended.length === 1);
        await assert.rejects(s.write(new Uint8Array([1])), (e) => e.step === 'record' && e.code === 'closed');
        c.socket.destroy();
        assert.equal(server.errors.length, 0);
      });
    });
  }
}

test('the default offer (both suites, P-256) agrees with a server that takes either suite', SLOW, async () => {
  for (const suite of SUITES) {
    await withServer({ suite }, async (server) => {
      const c = await connectTo(server.port, {}, {});
      assert.equal(c.session.suite, suite);
      assert.equal(c.session.curve, 'P-256');
      await echoCheck(c.session, 100);
      await c.session.close();
      c.socket.destroy();
    });
  }
});

test('the test certificate is RSA 2048 and the fingerprint equals its SHA-256', SLOW, async () => {
  const cert = H.makeCertificate();
  assert.equal(cert.keyBits, 2048);
  assert.equal(cert.sha256, sha256(cert.certDer));
  await withServer({}, async (server) => {
    const c = await connectTo(server.port, {}, {});
    assert.match(c.session.serverCertSha256, /^[0-9a-f]{64}$/);
    assert.equal(c.session.serverCertSha256, cert.sha256);
    assert.equal(c.session.serverCertCount, 1);
    await c.session.close();
    c.socket.destroy();
  });
});

test('the test certificate is made in memory: no file is written, so parallel test files never mix keys', SLOW, async () => {
  const os = require('os');
  const { execFileSync } = require('child_process');
  // the folder older versions of the helper wrote to (shared by every test file run in parallel)
  const dir = path.join(os.tmpdir(), 'frame-art-tests', 'core-tls12');
  const files = ['test-only.key.pem', 'test-only.cert.pem'].map((f) => path.join(dir, f));
  const stamp = () => files.map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : null));
  const before = stamp();
  // a fresh process, so the helper's cache does not hide the making
  const out = execFileSync(process.execPath, ['-e',
    'const c = require(' + JSON.stringify(path.join(__dirname, 'helpers', 'tls12-helpers.js')) + ').makeCertificate();' +
    'const crypto = require("crypto");' +
    'process.stdout.write(String(new crypto.X509Certificate(c.cert).checkPrivateKey(crypto.createPrivateKey(c.key))));'
  ], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  assert.equal(out, 'true', 'the key belongs to the certificate');
  assert.deepEqual(stamp(), before, 'no key or certificate file was written');
});

test('a server without extended master secret: the classic master secret is used', SLOW, async () => {
  // 1 is SSL_OP_NO_EXTENDED_MASTER_SECRET in OpenSSL 3.
  for (const suite of SUITES) {
    await withServer({ suite, secureOptions: 1 }, async (server) => {
      const c = await connectTo(server.port, {}, {});
      assert.equal(c.session.extendedMasterSecret, false);
      await echoCheck(c.session, 3000);
      await c.session.close();
      c.socket.destroy();
    });
  }
});

test('a server that asks for a client certificate gets an empty one and goes on', SLOW, async () => {
  await withServer({ requestCert: true }, async (server) => {
    const c = await connectTo(server.port, {}, {});
    assert.equal(c.session.certificateRequested, true);
    await echoCheck(c.session, 1000);
    await c.session.close();
    c.socket.destroy();
  });
});

// ------------------------------------------------------------------ the thumbnail-sized download

function downloadServer(suite, curve, size) {
  const t = thumbnailStream(size);
  return {
    t,
    options: {
      suite,
      curve,
      onSecure: (s) => {
        s.end(t.stream);
      }
    }
  };
}

async function downloadCheck(transportOptions, piece, suite, curve) {
  const d = downloadServer(suite, curve, THUMBNAIL_SIZE);
  await withServer(d.options, async (server) => {
    const curves = curve === 'P-384' ? ['P-384'] : undefined;
    const c = await connectTo(server.port, transportOptions, { curves });
    const got = await H.readToEnd(c.session, piece, 5000);
    assert.equal(got.data.length, d.t.stream.length);
    const parsed = parseThumbnailStream(got.data);
    assert.equal(parsed.header.fileLength, THUMBNAIL_SIZE);
    assert.equal(parsed.picture.length, THUMBNAIL_SIZE);
    assert.equal(sha256(parsed.picture), sha256(d.t.picture));
    assert.ok(got.reads > Math.floor(d.t.stream.length / piece), 'read in pieces');
    assert.equal(c.session.endedWithoutCloseNotify(), false, 'the server ended with close_notify');
    const again = await c.session.read(10, 100);
    assert.equal(again.length, 0, 'reads after the end stay empty');
    c.socket.destroy();
    return c;
  });
}

test('a 43000-byte download (a thumbnail with its header) read in 1000-byte pieces, each suite', SLOW, async () => {
  await downloadCheck({}, 1000, SUITES[0], 'P-256');
  await downloadCheck({}, 1000, SUITES[1], 'P-384');
});

test('a transport that delivers one byte at a time: handshake, echo and the 43000-byte download', SLOW, async () => {
  await withServer({}, async (server) => {
    const c = await connectTo(server.port, { pieceSize: 1 }, {});
    await echoCheck(c.session, 2000);
    assert.equal(c.transport.biggestPiece, 1);
    await c.session.close();
    c.socket.destroy();
  });
  await downloadCheck({ pieceSize: 1 }, 4096, SUITES[1], 'P-256');
});

test('a transport that delivers everything that came in one piece (records and messages joined)', SLOW, async () => {
  await withServer({}, async (server) => {
    const c = await connectTo(server.port, { gatherMs: 40 }, {});
    await echoCheck(c.session, 40000);
    // the server's whole first flight (four handshake messages) and the three echo records
    // each came in one transport read
    assert.ok(c.transport.biggestPiece > 40000, 'joined records came in one piece');
    await c.session.close();
    c.socket.destroy();
  });
  await downloadCheck({ gatherMs: 40 }, 1000, SUITES[0], 'P-256');
});

// ------------------------------------------------------------------ records and messages split or joined by a proxy

test('handshake messages split over many small records, and several messages joined in one record', SLOW, async () => {
  await withServer({ suite: SUITES[1] }, async (server) => {
    // split: every plaintext handshake record from the server is cut into 7-byte records
    let smallRecords = 0;
    const split = await H.startProxy(server.port, {
      onServerRecord: (rec) => {
        if (rec.type !== 22 || rec.afterCcs) {
          return undefined;
        }
        const out = [];
        for (let at = 0; at < rec.data.length; at += 7) {
          out.push(H.record(22, rec.data.subarray(at, at + 7), rec.version));
        }
        smallRecords += out.length;
        return { forward: out };
      }
    });
    try {
      const c = await connectTo(split.port, {}, {});
      await echoCheck(c.session, 500);
      await c.session.close();
      c.socket.destroy();
      assert.ok(smallRecords > 100, 'many small records reached the client (' + smallRecords + ')');
    } finally {
      await split.close();
    }

    // joined: the server's plaintext handshake records are held back and sent as one record
    let held = [];
    let joinedMessages = 0;
    const joined = await H.startProxy(server.port, {
      onServerRecord: (rec) => {
        if (rec.type !== 22 || rec.afterCcs) {
          return undefined;
        }
        held.push(rec.data);
        const all = Buffer.concat(held);
        const last = H.splitHandshake(all).pop();
        if (last && last[0] === 14) {   // ServerHelloDone: send the whole flight as one record
          held = [];
          joinedMessages = H.splitHandshake(all).length;
          return { forward: [H.record(22, all)] };
        }
        return { forward: [] };
      }
    });
    try {
      const c = await connectTo(joined.port, {}, {});
      assert.equal(joinedMessages, 4, 'ServerHello, Certificate, ServerKeyExchange and ServerHelloDone in one record');
      await echoCheck(c.session, 500);
      await c.session.close();
      c.socket.destroy();
    } finally {
      await joined.close();
    }
  });
});

// ------------------------------------------------------------------ refusals and endings

test('a server that only speaks TLS 1.3 is refused cleanly with the alert protocol_version', SLOW, async () => {
  await withServer({ minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, async (server) => {
    const { error } = await failedConnect(server.port, {}, {});
    assert.equal(error.step, 'server hello');
    assert.equal(error.code, 'alert');
    assert.equal(error.alert, 70);
    assert.equal(error.alertName, 'protocol_version');
    assert.equal(error.sentAlert, undefined, 'no alert is sent back for the server\'s own alert');
    assert.match(error.message, /protocol_version \(70\)/);
  });
});

test('a server limited to a suite this client does not offer: handshake_failure', SLOW, async () => {
  await withServer({ ciphers: 'ECDHE-RSA-CHACHA20-POLY1305' }, async (server) => {
    const { error } = await failedConnect(server.port, {}, {});
    assert.equal(error.step, 'server hello');
    assert.equal(error.alert, 40);
    assert.equal(error.alertName, 'handshake_failure');
  });
  // only P-384 on the server, only P-256 offered
  await withServer({ curve: 'P-384' }, async (server) => {
    const { error } = await failedConnect(server.port, {}, {});
    assert.equal(error.alertName, 'handshake_failure');
  });
});

test('the server closing in the middle of a record: a clean error, in the handshake and after it', SLOW, async () => {
  await withServer({ onSecure: (s) => s.write(crypto.randomBytes(3000)) }, async (server) => {
    const cut = await H.startProxy(server.port, {
      onServerRecord: (rec) => {
        if (rec.type === 23) {
          return { forward: [rec.raw.subarray(0, 10)], end: true };
        }
        return undefined;
      }
    });
    try {
      const c = await connectTo(cut.port, {}, {});
      await assert.rejects(c.session.read(65536, 3000), (e) => {
        assert.equal(e.step, 'record');
        assert.equal(e.code, 'closed');
        assert.match(e.message, /middle of a record/);
        return true;
      });
      c.socket.destroy();
    } finally {
      await cut.close();
    }

    const early = await H.startProxy(server.port, {
      onServerRecord: (rec) => ({ forward: [rec.raw.subarray(0, 20)], end: true })
    });
    try {
      const { error } = await failedConnect(early.port, {}, {});
      assert.equal(error.step, 'server hello');
      assert.equal(error.code, 'closed');
    } finally {
      await early.close();
    }
  });
});

test('the server closing at a record boundary without close_notify ends the stream', SLOW, async () => {
  await withServer({ onSecure: (s) => s.write(Buffer.from('last bytes')) }, async (server) => {
    const drop = await H.startProxy(server.port, {
      onServerRecord: (rec) => (rec.type === 23 ? { forward: [rec.raw], end: true } : undefined)
    });
    try {
      const c = await connectTo(drop.port, {}, {});
      const got = await H.readToEnd(c.session, 100, 3000);
      assert.equal(got.data.toString(), 'last bytes');
      assert.equal(c.session.endedWithoutCloseNotify(), true);
      c.socket.destroy();
    } finally {
      await drop.close();
    }
  });
});

test('time-outs: a silent server ends the handshake in time; a slow read times out and the session goes on', SLOW, async () => {
  const silent = await H.startRawServer(() => {});
  try {
    const started = Date.now();
    const { error } = await failedConnect(silent.port, {}, { timeoutMs: 300 });
    const took = Date.now() - started;
    assert.equal(error.code, 'timeout');
    assert.equal(error.step, 'server hello');
    assert.ok(took >= 250 && took < 3000, 'took ' + took + ' ms');
  } finally {
    await silent.close();
  }

  let later = null;
  await withServer({ onSecure: (s) => { later = s; } }, async (server) => {
    const c = await connectTo(server.port, {}, {});
    const started = Date.now();
    await assert.rejects(c.session.read(100, 200), (e) => e.code === 'timeout' && e.step === 'record');
    assert.ok(Date.now() - started < 2000);
    await H.waitFor(() => later !== null);
    later.write(Buffer.from('after the wait'));
    const b = await c.session.read(100, 3000);
    assert.equal(Buffer.from(b).toString(), 'after the wait');
    await c.session.close();
    c.socket.destroy();
  });
});

test('a corrupted server Finished is refused: a changed byte, and a re-sealed wrong verify data', SLOW, async () => {
  for (const suite of SUITES) {
    await withServer({ suite }, async (server) => {
      // 1. one byte of the protected Finished record changed: its tag check fails
      const flip = await H.startProxy(server.port, {
        onServerRecord: (rec) => {
          if (rec.type === 22 && rec.afterCcs) {
            const raw = Buffer.from(rec.raw);
            raw[raw.length - 20] ^= 0x01;
            return { forward: [raw] };
          }
          return undefined;
        }
      });
      try {
        const { error } = await failedConnect(flip.port, {}, {});
        assert.equal(error.step, 'finished');
        assert.equal(error.code, 'crypto');
        assert.match(error.message, /bad_record_mac/);
        assert.equal(error.sentAlertName, 'bad_record_mac');
      } finally {
        await flip.close();
      }

      // 2. the Finished opened with the keys from OpenSSL's own key log, one byte of the verify
      //    data changed, and sealed again: the record check passes, the verify data check fails
      const reseal = await H.startProxy(server.port, {
        onServerRecord: async (rec, state) => {
          if (!(rec.type === 22 && rec.afterCcs)) {
            return undefined;
          }
          const ch = H.splitHandshake(Buffer.concat(state.client.filter((r) => r.type === 22 && !r.afterCcs).map((r) => r.data)))[0];
          const sh = H.splitHandshake(Buffer.concat(state.server.filter((r) => r.type === 22 && !r.afterCcs).map((r) => r.data)))[0];
          const clientRandom = ch.subarray(6, 38);
          const serverRandom = sh.subarray(6, 38);
          const suiteId = sh.readUInt16BE(4 + 2 + 32 + 1 + sh[4 + 2 + 32]);
          const master = await server.waitKeylog(clientRandom.toString('hex'));
          const kb = H.refKeyBlock(suiteId, master, clientRandom, serverRandom);
          const plain = H.refOpen(suiteId, kb.serverKey, kb.serverSalt, 0, 22, rec.data);
          assert.equal(plain[0], 20);
          assert.equal(plain.length, 16);
          plain[10] ^= 0x01;
          const sealed = H.refSeal(suiteId, kb.serverKey, kb.serverSalt, 0, 22, rec.data.subarray(0, 8), plain);
          return { forward: [H.record(22, sealed)] };
        }
      });
      try {
        const { error } = await failedConnect(reseal.port, {}, {});
        assert.equal(error.step, 'finished');
        assert.equal(error.code, 'crypto');
        assert.match(error.message, /verify data is wrong/);
        assert.equal(error.sentAlertName, 'decrypt_error');
      } finally {
        await reseal.close();
      }

      // 3. the same with alerts turned off: nothing is sent after the handshake bytes
      const quiet = await H.startProxy(server.port, {
        onServerRecord: (rec) => {
          if (rec.type === 22 && rec.afterCcs) {
            const raw = Buffer.from(rec.raw);
            raw[raw.length - 1] ^= 0x80;
            return { forward: [raw] };
          }
          return undefined;
        }
      });
      try {
        const { error } = await failedConnect(quiet.port, {}, { sendAlerts: false });
        assert.equal(error.step, 'finished');
        assert.equal(error.sentAlert, undefined);
        await H.waitFor(() => quiet.states.length === 1);
        await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(quiet.states[0].client.map((r) => r.type), [22, 22, 20, 22], 'only the handshake was sent');
      } finally {
        await quiet.close();
      }
    });
  }
});

test('a changed byte in an application data record (its tag) is refused with bad_record_mac', SLOW, async () => {
  await withServer({ onSecure: (s) => s.write(crypto.randomBytes(500)) }, async (server) => {
    const flip = await H.startProxy(server.port, {
      onServerRecord: (rec) => {
        if (rec.type === 23) {
          const raw = Buffer.from(rec.raw);
          raw[raw.length - 1] ^= 0x01;
          return { forward: [raw] };
        }
        return undefined;
      }
    });
    try {
      const c = await connectTo(flip.port, {}, {});
      await assert.rejects(c.session.read(1000, 3000), (e) => {
        assert.equal(e.step, 'record');
        assert.equal(e.code, 'crypto');
        assert.equal(e.sentAlertName, 'bad_record_mac');
        return true;
      });
      // the session stays failed
      await assert.rejects(c.session.read(1000, 100), (e) => e.code === 'crypto');
      await assert.rejects(c.session.write(new Uint8Array([1])), (e) => e.code === 'crypto');
      c.socket.destroy();
    } finally {
      await flip.close();
    }
  });
});

test('a record longer than allowed, a reply that is not TLS, and a ServerHello outside the offer', SLOW, async () => {
  const replies = [
    { bytes: Buffer.from([22, 3, 3, 0x4e, 0x20]), check: (e) => /longer than allowed/.test(e.message) && e.sentAlertName === 'record_overflow' },
    { bytes: Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n'), check: (e) => /did not answer with a TLS record/.test(e.message) },
    {
      bytes: H.record(22, H.handshakeMessage(2, Buffer.concat([Buffer.from([3, 2]), crypto.randomBytes(32), Buffer.from([0, 0xc0, 0x2f, 0])]))),
      check: (e) => /version 0x302/.test(e.message) && e.sentAlertName === 'protocol_version'
    },
    {
      bytes: H.record(22, H.handshakeMessage(2, Buffer.concat([Buffer.from([3, 3]), crypto.randomBytes(32), Buffer.from([0, 0xc0, 0x2b, 0])]))),
      check: (e) => /not offered/.test(e.message) && e.sentAlertName === 'illegal_parameter'
    },
    {
      bytes: H.record(22, H.handshakeMessage(2, Buffer.concat([Buffer.from([3, 3]), crypto.randomBytes(32), Buffer.from([0, 0xc0, 0x2f, 0, 0, 5, 0xff, 0x01, 0, 1, 7])]))),
      check: (e) => /renegotiation_info/.test(e.message) && e.sentAlertName === 'handshake_failure'
    },
    { bytes: H.record(21, Buffer.from([2, 47])), check: (e) => e.code === 'alert' && e.alertName === 'illegal_parameter' }
  ];
  for (const r of replies) {
    const got = [];
    const raw = await H.startRawServer((s) => {
      s.on('data', (d) => {
        got.push(d);
        if (got.length === 1) {
          s.write(r.bytes);
        }
      });
    });
    try {
      const { error } = await failedConnect(raw.port, {}, { timeoutMs: 2000 });
      assert.equal(error.step, 'server hello', error.message);
      assert.ok(r.check(error), 'unexpected error: ' + error.message);
    } finally {
      await raw.close();
    }
  }
});

test('the ClientHello offers TLS 1.2 only, the two suites, and the named extensions', SLOW, async () => {
  async function capture(tlsOptions) {
    let first = null;
    const raw = await H.startRawServer((s) => {
      s.once('data', (d) => {
        first = d;
        s.destroy();
      });
    });
    try {
      await failedConnect(raw.port, {}, Object.assign({ timeoutMs: 2000 }, tlsOptions));
      await H.waitFor(() => first !== null);
    } finally {
      await raw.close();
    }
    return first;
  }
  function parse(bytes) {
    assert.equal(bytes[0], 22);
    assert.equal(bytes.readUInt16BE(1), 0x0303, 'record version 3,3');
    const body = bytes.subarray(5 + 4);
    assert.equal(bytes[5], 1, 'ClientHello');
    let at = 0;
    assert.equal(body.readUInt16BE(at), 0x0303, 'client_version 3,3');
    at += 2 + 32;
    assert.equal(body[at], 0, 'no session id');
    at += 1;
    const suitesLength = body.readUInt16BE(at);
    const suites = [];
    for (let i = 0; i < suitesLength; i += 2) {
      suites.push(body.readUInt16BE(at + 2 + i));
    }
    at += 2 + suitesLength;
    assert.deepEqual([...body.subarray(at, at + 2)], [1, 0], 'null compression only');
    at += 2;
    const extEnd = at + 2 + body.readUInt16BE(at);
    at += 2;
    const exts = new Map();
    while (at < extEnd) {
      const type = body.readUInt16BE(at);
      const len = body.readUInt16BE(at + 2);
      exts.set(type, body.subarray(at + 4, at + 4 + len));
      at += 4 + len;
    }
    assert.equal(at, body.length);
    return { suites, exts };
  }
  const plain = parse(await capture({}));
  assert.deepEqual(plain.suites, [0xc02f, 0xc030]);
  assert.deepEqual([...plain.exts.keys()], [10, 11, 13, 23, 0xff01]);
  assert.deepEqual([...plain.exts.get(10)], [0, 2, 0, 23], 'P-256 only by default');
  assert.deepEqual([...plain.exts.get(11)], [1, 0], 'uncompressed points');
  assert.deepEqual([...plain.exts.get(13)], [0, 12, 4, 1, 5, 1, 6, 1, 8, 4, 8, 5, 8, 6]);
  assert.equal(plain.exts.get(23).length, 0);
  assert.deepEqual([...plain.exts.get(0xff01)], [0]);
  for (const t of [0, 43, 51, 41, 35]) {
    assert.ok(!plain.exts.has(t), 'no extension ' + t + ' (no SNI, no TLS 1.3 offer, no key share, no tickets)');
  }

  const wide = parse(await capture({ curves: ['P-256', 'P-384'], suites: [SUITES[1]] }));
  assert.deepEqual(wide.suites, [0xc030]);
  assert.deepEqual([...wide.exts.get(10)], [0, 4, 0, 23, 0, 24]);

  const named = parse(await capture({ serverName: 'tv.test' }));
  assert.equal(named.exts.get(0).subarray(5).toString('latin1'), 'tv.test');
});

test('bad options are refused before anything is sent', async () => {
  let wrote = 0;
  const transport = { read: () => new Promise(() => {}), write: async () => { wrote += 1; } };
  for (const [opts, re] of [
    [{ suites: ['ECDHE-RSA-CHACHA20-POLY1305'] }, /unknown suite/],
    [{ suites: [] }, /non-empty/],
    [{ curves: ['X25519'] }, /unknown curve/]
  ]) {
    await assert.rejects(Tls12.connect(transport, opts), (e) => e.step === 'client hello' && e.code === 'options' && re.test(e.message));
  }
  await assert.rejects(Tls12.connect({}, {}), (e) => e.step === 'client hello' && e.code === 'options');
  assert.equal(wrote, 0);
});

test('close sends close_notify; close with notify false sends nothing', SLOW, async () => {
  await withServer({}, async (server) => {
    const proxy = await H.startProxy(server.port, {});
    try {
      const a = await connectTo(proxy.port, {}, {});
      await echoCheck(a.session, 10);
      await a.session.close();
      await H.waitFor(() => server.ended.length === 1);
      const sent = proxy.states[0].client.filter((r) => r.afterCcs).map((r) => r.type);
      assert.deepEqual(sent, [22, 23, 21], 'Finished, the data, the close_notify alert');
      a.socket.destroy();

      const b = await connectTo(proxy.port, {}, {});
      await b.session.close({ notify: false });
      await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(proxy.states[1].client.filter((r) => r.afterCcs).map((r) => r.type), [22]);
      b.socket.destroy();
    } finally {
      await proxy.close();
    }
  });
});

// ------------------------------------------------------------------ known answers

test('PRF known answers: the published TLS 1.2 test vectors for SHA-256 and SHA-384', async () => {
  const v256 = await Tls12.forTests.prf(crypto.subtle, 'SHA-256', Buffer.from('9bbe436ba940f017b17652849a71db35', 'hex'),
    'test label', Buffer.from('a0ba9f936cda311827a6f796ffd5198c', 'hex'), 100);
  assert.equal(Buffer.from(v256).toString('hex'),
    'e3f229ba727be17b8d122620557cd453c2aab21d07c3d495329b52d4e61edb5a6b301791e90d35c9c9a46b4e14baf9af' +
    '0fa022f7077def17abfd3797c0564bab4fbc91666e9def9b97fce34f796789baa48082d122ee42c5a72e5a5110fff701' +
    '87347b66');
  const v384 = await Tls12.forTests.prf(crypto.subtle, 'SHA-384', Buffer.from('b80b733d6ceefcdc71566ea48e5567df', 'hex'),
    'test label', Buffer.from('cd665cf6a8447dd6ff8b27555edb7465', 'hex'), 148);
  assert.equal(Buffer.from(v384).toString('hex'),
    '7b0c18e9ced410ed1804f2cfa34a336a1c14dffb4900bb5fd7942107e81c83cde9ca0faa60be9fe34f82b1233c9146a0' +
    'e534cb400fed2700884f9dc236f80edd8bfa961144c9e8d792eca722a7b32fc3d416d473ebc2c5fd4abfdad05d918425' +
    '9b5bf8cd4d90fa0d31e2dec479e4f1a26066f2eea9a69236a3e52655c9e9aee691c8f3a26854308d5eaa3be85e099070' +
    '3d73e56f');
});

test('PRF, master secret and key block agree with a reference on Node\'s createHmac', async () => {
  for (const [hash, node] of [['SHA-256', 'sha256'], ['SHA-384', 'sha384']]) {
    for (const length of [1, 12, 31, 32, 33, 48, 72, 97]) {
      const secret = crypto.randomBytes(48);
      const seed = crypto.randomBytes(64);
      const mine = await Tls12.forTests.prf(crypto.subtle, hash, secret, 'key expansion', seed, length);
      assert.equal(Buffer.from(mine).toString('hex'), H.refPrf(node, secret, 'key expansion', seed, length).toString('hex'));
    }
  }
  for (const [name, id, node] of [[SUITES[0], 0xc02f, 'sha256'], [SUITES[1], 0xc030, 'sha384']]) {
    const pms = crypto.randomBytes(32);
    const cr = crypto.randomBytes(32);
    const sr = crypto.randomBytes(32);
    const sessionHash = crypto.randomBytes(node === 'sha256' ? 32 : 48);
    const ems = await Tls12.forTests.masterSecret(crypto.subtle, name, pms, true, sessionHash, cr, sr);
    assert.equal(Buffer.from(ems).toString('hex'), H.refPrf(node, pms, 'extended master secret', sessionHash, 48).toString('hex'));
    const classic = await Tls12.forTests.masterSecret(crypto.subtle, name, pms, false, null, cr, sr);
    assert.equal(Buffer.from(classic).toString('hex'), H.refPrf(node, pms, 'master secret', Buffer.concat([cr, sr]), 48).toString('hex'));
    const master = crypto.randomBytes(48);
    const kb = await Tls12.forTests.keyBlock(crypto.subtle, name, master, cr, sr);
    const ref = H.refKeyBlock(id, master, cr, sr);
    for (const k of ['clientKey', 'serverKey', 'clientSalt', 'serverSalt']) {
      assert.equal(Buffer.from(kb[k]).toString('hex'), ref[k].toString('hex'), name + ' ' + k);
    }
    assert.equal(kb.clientKey.length, name === SUITES[0] ? 16 : 32);
    assert.equal(kb.clientSalt.length, 4);
  }
  const aad = Tls12.forTests.additionalData(258, 23, 1000);
  assert.equal(Buffer.from(aad).toString('hex'), H.refAad(258, 23, 1000).toString('hex'));
  assert.equal(aad.length, 13);
});

test('the client Finished opens with keys from OpenSSL\'s own master secret and its verify data is right', SLOW, async () => {
  for (const suite of SUITES) {
    await withServer({ suite }, async (server) => {
      const proxy = await H.startProxy(server.port, {});
      try {
        const c = await connectTo(proxy.port, {}, {});
        await echoCheck(c.session, 10);
        const st = proxy.states[0];
        const clientHs = Buffer.concat(st.client.filter((r) => r.type === 22 && !r.afterCcs).map((r) => r.data));
        const serverHs = Buffer.concat(st.server.filter((r) => r.type === 22 && !r.afterCcs).map((r) => r.data));
        const cm = H.splitHandshake(clientHs);
        const sm = H.splitHandshake(serverHs);
        assert.deepEqual(cm.map((m) => m[0]), [1, 16]);
        assert.deepEqual(sm.map((m) => m[0]), [2, 11, 12, 14]);
        const clientRandom = cm[0].subarray(6, 38);
        const serverRandom = sm[0].subarray(6, 38);
        const suiteId = sm[0].readUInt16BE(4 + 2 + 32 + 1 + sm[0][4 + 2 + 32]);
        const info = H.SUITE_INFO[suiteId];
        assert.equal(info.name, suite);
        const master = server.keylog.get(clientRandom.toString('hex'));
        assert.ok(master, 'OpenSSL logged the master secret');
        const kb = H.refKeyBlock(suiteId, master, clientRandom, serverRandom);
        const finishedRecord = st.client.find((r) => r.type === 22 && r.afterCcs);
        assert.deepEqual([...finishedRecord.data.subarray(0, 8)], [0, 0, 0, 0, 0, 0, 0, 0], 'explicit nonce = sequence number 0');
        const plain = H.refOpen(suiteId, kb.clientKey, kb.clientSalt, 0, 22, finishedRecord.data);
        const transcript = Buffer.concat([cm[0], ...sm, cm[1]]);
        const hashValue = crypto.createHash(info.hash).update(transcript).digest();
        const expected = H.refPrf(info.hash, master, 'client finished', hashValue, 12);
        assert.equal(plain.toString('hex'), Buffer.concat([Buffer.from([20, 0, 0, 12]), expected]).toString('hex'));
        // the first application data record: sequence number 1, opens with the same keys
        const app = st.client.find((r) => r.type === 23);
        assert.deepEqual([...app.data.subarray(0, 8)], [0, 0, 0, 0, 0, 0, 0, 1]);
        assert.equal(H.refOpen(suiteId, kb.clientKey, kb.clientSalt, 1, 23, app.data).length, 10);
        await c.session.close();
        c.socket.destroy();
      } finally {
        await proxy.close();
      }
    });
  }
});

// ------------------------------------------------------------------ the file itself

test('tls12.js: no console output during a full run, no socket send, and it loads as a classic script', SLOW, async () => {
  const calls = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    saved[k] = console[k];
    console[k] = (...a) => calls.push(k + ' ' + a.length);
  }
  try {
    await withServer({}, async (server) => {
      const c = await connectTo(server.port, {}, {});
      await echoCheck(c.session, 100);
      await c.session.close();
      c.socket.destroy();
    });
    const silent = await H.startRawServer(() => {});
    try {
      await failedConnect(silent.port, {}, { timeoutMs: 100 });
    } finally {
      await silent.close();
    }
  } finally {
    Object.assign(console, saved);
  }
  assert.deepEqual(calls, []);

  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'js', 'tls12.js'), 'utf8');
  assert.ok(!/console\s*\./.test(src), 'no console calls');
  assert.ok(!/\.send\s*\(/.test(src), 'no socket send: the transport is written only through write()');
  const context = vm.createContext({});
  vm.runInContext(src, context, { filename: 'tls12.js' });
  assert.equal(typeof context.Tls12, 'object');
  assert.equal(typeof context.Tls12.connect, 'function');
  assert.deepEqual([...context.Tls12.SUITES], SUITES);
  assert.ok(Object.isFrozen(context.Tls12));
});
