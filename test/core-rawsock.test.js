/*
 * Ported from the owner's test app: app/js/rawsock.js against a scripted, in-memory SocketsManager (test/fake-sockets.js).
 * Plain Node has no synchronous poll() on a real socket, so these tests play scripts with a fake
 * clock: EINPROGRESS then POLLOUT, partial sends, EAGAIN then data, end of stream, refusal,
 * time-outs, forbidden hosts and ports, and a close on every path. Nothing touches the network.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RawSock = require('../app/js/rawsock.js');
const { createFakeTizen, ERRNO } = require('./helpers/fake-sockets.js');

// 192.0.2.x is the documentation range: it stands in for the TV's own address in every test.
const OWN_IP = '192.0.2.77';
const TRANSFER_PORT = 53211;
const ALLOWED = Object.freeze({ ownIp: OWN_IP, transferPort: TRANSFER_PORT });
const LOOP = Object.freeze({ transferPort: TRANSFER_PORT });
// a home network address, built from numbers at run time (never written out as a literal)
const HOME_IP = [10, 0, 0, 3].join('.');

async function rejectsWith(promise, code) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'expected a failure with ' + code);
  assert.equal(err.code, code, err.message);
  return err;
}

test('connect: EINPROGRESS, then POLLOUT, then so_error 0; the address is built as the extension wants it', async () => {
  const f = createFakeTizen({ connect: 'inprogress', connectAfterMs: 40 });
  const c = await RawSock.openRaw(f.W, OWN_IP, TRANSFER_PORT, ALLOWED, f.opts());
  assert.deepEqual(f.log[0], ['create', 'af_inet', 'sock_stream', 2048], 'non-blocking TCP over IPv4');
  assert.deepEqual(f.log[1], ['connect', 0, { family: 'af_inet', bytes: [192, 0, 2, 77], port: TRANSFER_PORT }]);
  const polls = f.log.filter((l) => l[0] === 'poll');
  assert.ok(polls.length >= 1 && polls.every((p) => p[1][0] === 4 && p[2] <= 250), 'POLLOUT, in short slices');
  assert.ok(f.log.some((l) => l[0] === 'getSockOpt' && l[2] === 'sol_socket' && l[3] === 'so_error'));
  assert.equal(f.clock.t, 40);
  assert.equal(c.host, OWN_IP);
  c.close();
  assert.ok(f.allClosed());
});

test('connect that finishes at once (no EINPROGRESS) is fine too, and socket id 0 is a real id', async () => {
  const f = createFakeTizen({ connect: 'now', firstId: 0 });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  assert.equal(c.id, 0);
  assert.ok(!f.log.some((l) => l[0] === 'poll'));
  c.close();
  assert.deepEqual(f.log.slice(-2), [['shutdown', 0, 'shut_rdwr'], ['close', 0]]);
  // a second close does nothing more
  c.close();
  assert.equal(f.log.filter((l) => l[0] === 'close').length, 1);
});

test('partial sends and EAGAIN are waited out with POLLOUT until every byte is sent', async () => {
  const f = createFakeTizen({ connect: 'now', sendCaps: [3, 2, 1], sendEagain: [1], writableAfterMs: 0 });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  const data = new Uint8Array(Buffer.from('made-up bytes for a partial send test'));
  await c.write(data);
  assert.deepEqual(f.sentBytes(0), Buffer.from(data));
  assert.equal(c.stats.bytesOut, data.length);
  assert.ok(c.stats.partialSends >= 2);
  assert.equal(c.stats.eagain, 1);
  // every send came after a POLLOUT poll
  const kinds = f.log.filter((l) => l[0] === 'poll' || l[0] === 'send').map((l) => (l[0] === 'poll' ? 'poll' : 'send'));
  for (let i = 0; i < kinds.length; i += 1) {
    if (kinds[i] === 'send') { assert.equal(kinds[i - 1], 'poll'); }
  }
  c.close();
});

test('recv: EAGAIN then data, data in pieces, a read never gives more than asked, then end of stream', async () => {
  const f = createFakeTizen({
    connect: 'now',
    incoming: ['EAGAIN', { atMs: 100, bytes: 'hello world' }, { atMs: 300, bytes: '!' }, 'EOF']
  });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  const a = await c.read(5, 2000);
  assert.equal(Buffer.from(a).toString(), 'hello');
  assert.equal(f.clock.t, 100, 'waited (in fake time) for the data');
  const b = await c.read(100, 2000);
  assert.equal(Buffer.from(b).toString(), ' world');
  const d = await c.read(100, 2000);
  assert.equal(Buffer.from(d).toString(), '!');
  const end = await c.read(100, 2000);
  assert.equal(end.length, 0, 'end of stream is an empty array');
  const again = await c.read(100, 2000);
  assert.equal(again.length, 0);
  assert.ok(f.log.filter((l) => l[0] === 'recv').every((l) => l[2] <= 100));
  c.close();
  assert.ok(f.allClosed());
});

test('read time-out: nothing comes, the read rejects with code timeout in time, and the socket still works after', async () => {
  const f = createFakeTizen({ connect: 'now', incoming: [{ atMs: 5000, bytes: 'late' }] });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  await rejectsWith(c.read(10, 1200), 'timeout');
  assert.ok(f.clock.t >= 1200 && f.clock.t < 1600, 'gave up at the time-out, fake clock ' + f.clock.t);
  assert.ok(f.log.filter((l) => l[0] === 'poll').every((l) => l[2] <= 250), 'every wait is a bounded poll slice');
  const late = await c.read(10, 10000);
  assert.equal(Buffer.from(late).toString(), 'late');
  c.close();
});

test('refusal: ECONNREFUSED at once, or reported later through so_error; the socket is closed either way', async () => {
  const now = createFakeTizen({ connect: 'refused' });
  const e1 = await rejectsWith(RawSock.openRaw(now.W, OWN_IP, TRANSFER_PORT, ALLOWED, now.opts()), 'ECONNREFUSED');
  assert.equal(e1.errno, ERRNO.ECONNREFUSED);
  assert.equal(now.created(), 1);
  assert.ok(now.allClosed());

  const later = createFakeTizen({ connect: 'refusedLater', connectAfterMs: 20 });
  await rejectsWith(RawSock.openRaw(later.W, OWN_IP, TRANSFER_PORT, ALLOWED, later.opts()), 'ECONNREFUSED');
  assert.ok(later.allClosed());
});

test('a connect that never finishes times out after connectMs and the socket is closed', async () => {
  const f = createFakeTizen({ connect: 'never' });
  const e = await rejectsWith(RawSock.openRaw(f.W, OWN_IP, TRANSFER_PORT, ALLOWED, f.opts({ connectMs: 3000 })), 'timeout');
  assert.match(e.message, /3 s/);
  assert.ok(f.clock.t >= 3000 && f.clock.t <= 3300);
  assert.ok(f.allClosed());
});

test('a reset while reading rejects with ECONNRESET; close still runs', async () => {
  const f = createFakeTizen({ connect: 'now', incoming: [{ atMs: 0, bytes: 'ab' }, 'RESET'] });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  assert.equal((await c.read(10, 1000)).length, 2);
  await rejectsWith(c.read(10, 1000), 'ECONNRESET');
  c.close();
  assert.ok(f.allClosed());
});

test('forbidden hosts are refused before any socket exists', async () => {
  for (const [host, allowed] of [
    ['203.0.113.5', ALLOWED],            // not the TV
    ['192.0.2.78', ALLOWED],             // a neighbour of the TV's address
    [HOME_IP, ALLOWED],                  // another home network address
    ['203.0.113.5', { ownIp: '203.0.113.5', transferPort: TRANSFER_PORT }],  // "own" address that is not private
    [[127, 0, 0, 2].join('.'), ALLOWED],
    ['localhost', ALLOWED],
    ['', ALLOWED],
    [null, ALLOWED],
    ['192.0.2.77', { transferPort: TRANSFER_PORT }],   // the own address was not passed in
    ['192.0.2.077', ALLOWED]
  ]) {
    const f = createFakeTizen({ connect: 'now' });
    await rejectsWith(RawSock.openRaw(f.W, host, TRANSFER_PORT, allowed, f.opts()), 'refused');
    assert.equal(f.created(), 0, 'a socket was created for ' + host);
    assert.throws(() => RawSock.checkTarget(host, TRANSFER_PORT, allowed), /refused/);
  }
});

test('forbidden ports are refused before any socket exists: only the port from the reply (1024 to 65535); 8001 no longer', async () => {
  for (const [port, allowed] of [
    [8001, ALLOWED], [8002, ALLOWED], [80, ALLOWED], [22, ALLOWED], [0, ALLOWED], [70000, ALLOWED], ['8001', ALLOWED], [8001.5, ALLOWED],
    [8001, {}], [8001, { ownIp: OWN_IP }],
    [TRANSFER_PORT + 1, ALLOWED],
    [1023, { ownIp: OWN_IP, transferPort: 1023 }],        // a reply port below 1024 is never allowed
    [TRANSFER_PORT, { ownIp: OWN_IP }],                    // no reply port passed in
    [TRANSFER_PORT, { ownIp: OWN_IP, transferPort: String(TRANSFER_PORT) }]
  ]) {
    const f = createFakeTizen({ connect: 'now' });
    await rejectsWith(RawSock.openRaw(f.W, OWN_IP, port, allowed, f.opts()), 'refused');
    assert.equal(f.created(), 0, 'a socket was created for port ' + port);
  }
  // the allowed ones
  assert.doesNotThrow(() => RawSock.checkTarget(OWN_IP, TRANSFER_PORT, ALLOWED));
  assert.doesNotThrow(() => RawSock.checkTarget(HOME_IP, TRANSFER_PORT, { ownIp: HOME_IP, transferPort: TRANSFER_PORT }));
  assert.doesNotThrow(() => RawSock.checkTarget('127.0.0.1', TRANSFER_PORT, { transferPort: TRANSFER_PORT }));
});

test('no extension in this context: refused cleanly, nothing created', async () => {
  for (const W of [undefined, null, {}, { SocketsManager: {} }]) {
    await rejectsWith(RawSock.openRaw(W, '127.0.0.1', TRANSFER_PORT, LOOP, {}), 'no-sockets');
  }
});

test('after sealWrites nothing more can be sent, and send is never called', async () => {
  const f = createFakeTizen({ connect: 'now' });
  const c = await RawSock.openRaw(f.W, '127.0.0.1', TRANSFER_PORT, LOOP, f.opts());
  await c.write(new Uint8Array([1, 2, 3]));
  c.sealWrites();
  const before = f.log.filter((l) => l[0] === 'send').length;
  await rejectsWith(c.write(new Uint8Array([4])), 'refused');
  assert.equal(f.log.filter((l) => l[0] === 'send').length, before);
  c.close();
  await rejectsWith(c.write(new Uint8Array([5])), 'refused');
  await rejectsWith(c.read(1, 10), 'closed');
});

test('errno numbers become plain names', () => {
  const f = createFakeTizen({});
  assert.equal(RawSock.errnoName(f.W, 111), 'ECONNREFUSED');
  assert.equal(RawSock.errnoName(f.W, 11), 'EAGAIN');
  assert.equal(RawSock.errnoName(f.W, 104), 'ECONNRESET');
  assert.equal(RawSock.errnoName(f.W, 113), 'EHOSTUNREACH');
  assert.equal(RawSock.errnoName(null, 115), 'EINPROGRESS');
  assert.equal(RawSock.errnoName(f.W, 9999), 'errno 9999');
  assert.equal(RawSock.errnoName(f.W, 0), 'unknown error');
});
