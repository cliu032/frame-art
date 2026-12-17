/*
 * app/js/artlink.js (ported from the owner's test app and rewritten for Frame Art): the read
 * allow-list exactly, the receivers, the write allow-list with one name and the library's fields,
 * and the batch latch: unarmed, fake, stopped, unknown picture, second use and over-20 are all
 * refused before anything is sent; a failed send still uses the picture.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ArtLink = require('../app/js/artlink.js');

// Names that change or show art, or press keys, assembled from parts (see test/core-forbidden.test.js).
const UPLOAD = ['send', '_image'].join('');
const OTHER_NAMES = [
  ['delete', '_image'], ['delete', '_image_list'], ['select', '_image'], ['set_art', 'mode_status'],
  ['set_bright', 'ness'], ['set_color', '_temperature'], ['change', '_matte'], ['set_photo', '_filter'],
  ['set_auto_rotation', '_status'], ['set_slide', 'show_status'], ['set_favo', 'rite'], ['ms.remote', '.control'],
  ['get_current', '_artwork'], ['get_thumbnail', '_list']
].map((p) => p.join(''));

const WHO = ArtLink.sortClients({ event: 'ms.channel.connect', data: { id: 'me-1', clients: [
  { id: 'me-1', isHost: true }, { id: 'host-2', isHost: true }, { id: 'phone-3', isHost: false }
] } });

const LIBRARY_UPLOAD_FIELDS = ['file_type', 'conn_info', 'image_date', 'matte_id', 'portrait_matte_id', 'file_size'];

function fakeSocket() {
  return { readyState: 1, sent: [], send(x) { this.sent.push(x); } };
}

function armed(ids = ['c/one']) {
  const l = ArtLink.newBatchLatch(ids);
  l.arm();
  return l;
}

// write(socket, latch, itemId, id, name, fields, to): only the arguments given (even undefined or
// null) replace the defaults, so a test can pass a missing value on purpose.
function write(socket, latch, ...rest) {
  const has = (i) => rest.length > i;
  const itemId = has(0) ? rest[0] : 'c/one';
  const id = has(1) ? rest[1] : 'up-1';
  const name = has(2) ? rest[2] : UPLOAD;
  const fields = has(3) ? rest[3] : ArtLink.uploadFields(5000, id);
  const to = has(4) ? rest[4] : 'host-2';
  return ArtLink.sendArtWrite(socket, name, fields, id, to, WHO, latch, itemId);
}

test('the read allow-list is exactly the four reads, frozen, with category null only', () => {
  assert.deepEqual([...ArtLink.READ_REQUESTS], ['api_version', 'get_api_version', 'get_content_list', 'get_myphoto_available_memory']);
  assert.ok(Object.isFrozen(ArtLink.READ_REQUESTS));
  assert.ok(Object.isFrozen(ArtLink.ALLOWED_FIELDS));
  assert.deepEqual([...ArtLink.ALLOWED_FIELDS.get_content_list], ['category']);
  assert.deepEqual([...ArtLink.ALLOWED_FIELDS.get_myphoto_available_memory], []);
  const s = fakeSocket();
  ArtLink.sendArtRequest(s, 'get_content_list', { category: null }, 'r1', 'host-2', WHO);
  const data = JSON.parse(JSON.parse(s.sent[0]).params.data);
  assert.deepEqual(data, { request: 'get_content_list', category: null, id: 'r1', request_id: 'r1' });
  assert.throws(() => ArtLink.sendArtRequest(s, 'get_content_list', { category: 'MY-C0002' }, 'r2', 'host', WHO), /category null/);
  ArtLink.sendArtRequest(s, 'get_myphoto_available_memory', null, 'r3', 'host', WHO);
  assert.deepEqual(JSON.parse(JSON.parse(s.sent[1]).params.data), { request: 'get_myphoto_available_memory', id: 'r3', request_id: 'r3' });
  assert.equal(s.sent.length, 2);
});

test('the read send refuses every other name, the upload name included, and extra fields, ids and closed sockets', () => {
  for (const name of OTHER_NAMES.concat([UPLOAD, 'API_VERSION', '', null, 5])) {
    const s = fakeSocket();
    assert.throws(() => ArtLink.sendArtRequest(s, name, null, 'r1', 'host', WHO), /refused/, String(name));
    assert.throws(() => ArtLink.buildArtRequest(name, ArtLink.uploadFields(5, 'r1'), 'r1', 'host', WHO), /refused/);
    assert.equal(s.sent.length, 0);
  }
  const s = fakeSocket();
  assert.throws(() => ArtLink.sendArtRequest(s, 'api_version', { extra: 1 }, 'r1', 'host', WHO), /refused/);
  assert.throws(() => ArtLink.sendArtRequest(s, 'api_version', null, '', 'host', WHO), /refused/);
  s.readyState = 2;
  assert.throws(() => ArtLink.sendArtRequest(s, 'api_version', null, 'r1', 'host', WHO), /not open/);
  assert.equal(s.sent.length, 0);
});

test('receivers: host, or one other client from the current list; never this app, never free text', () => {
  assert.deepEqual([...ArtLink.RECEIVER_WORDS], ['host']);
  assert.equal(ArtLink.receiverKind('host', WHO), 'host');
  assert.equal(ArtLink.receiverKind('host-2', WHO), 'client');
  assert.equal(ArtLink.receiverKind('phone-3', WHO), 'client');
  for (const to of ['me-1', 'all', 'broadcast', 'HOST', 'someone', '?', '', null]) {
    assert.equal(ArtLink.receiverKind(to, WHO), null, String(to));
    assert.throws(() => ArtLink.sendArtRequest(fakeSocket(), 'api_version', null, 'r', to, WHO), /refused/);
  }
  assert.equal(ArtLink.receiverKind('host-2', null), null, 'no client list: only the word host');
  assert.deepEqual(WHO.others.map((c) => c.id), ['host-2', 'phone-3'], 'hosts first, this app left out');
  assert.equal(WHO.selfId, 'me-1');
  // a read is sent in the library envelope to the receiver
  const s = fakeSocket();
  ArtLink.sendArtRequest(s, 'api_version', null, 'r9', 'host-2', WHO);
  const msg = JSON.parse(s.sent[0]);
  assert.deepEqual(Object.keys(msg), ['method', 'params']);
  assert.equal(msg.method, 'ms.channel.emit');
  assert.equal(msg.params.event, 'art_app_request');
  assert.equal(msg.params.to, 'host-2');
});

test('the write allow-list holds exactly one name, with exactly the library\'s fields, frozen and apart from the reads', () => {
  assert.deepEqual(Object.keys(ArtLink.WRITE_ALLOW_LIST), [UPLOAD]);
  assert.deepEqual([...ArtLink.WRITE_ALLOW_LIST[UPLOAD]], LIBRARY_UPLOAD_FIELDS);
  assert.deepEqual([...ArtLink.WRITE_REQUESTS], [UPLOAD]);
  assert.ok(Object.isFrozen(ArtLink.WRITE_ALLOW_LIST) && Object.isFrozen(ArtLink.WRITE_ALLOW_LIST[UPLOAD]) && Object.isFrozen(ArtLink.WRITE_REQUESTS));
  assert.ok(!ArtLink.READ_REQUESTS.includes(UPLOAD));
  assert.ok(Object.isFrozen(ArtLink));
  assert.equal(ArtLink.WRITE_GATE, undefined, 'the gate is never exported');
  assert.equal(ArtLink.newWriteLatch, undefined, 'the one-shot latch is gone');
});

test('the upload request goes out once, in the library\'s shape, through the single send', () => {
  const s = fakeSocket();
  const latch = armed();
  const fields = ArtLink.uploadFields(219749, 'up-1', new Date(2026, 11, 17, 9, 5, 7));
  assert.deepEqual(Object.keys(fields), LIBRARY_UPLOAD_FIELDS);
  write(s, latch, 'c/one', 'up-1', UPLOAD, fields);
  assert.equal(s.sent.length, 1);
  const msg = JSON.parse(s.sent[0]);
  assert.equal(msg.method, 'ms.channel.emit');
  assert.equal(msg.params.event, 'art_app_request');
  assert.equal(msg.params.to, 'host-2');
  const data = JSON.parse(msg.params.data);
  assert.deepEqual(Object.keys(data), ['request', 'file_type', 'request_id', 'id', 'conn_info', 'image_date', 'matte_id', 'portrait_matte_id', 'file_size']);
  assert.equal(data.request, UPLOAD);
  assert.equal(data.file_type, 'jpg');
  assert.equal(data.request_id, 'up-1');
  assert.equal(data.id, 'up-1');
  assert.deepEqual(Object.keys(data.conn_info), ['d2d_mode', 'connection_id', 'id']);
  assert.equal(data.conn_info.d2d_mode, 'socket');
  assert.equal(data.conn_info.id, 'up-1');
  assert.ok(Number.isInteger(data.conn_info.connection_id) && data.conn_info.connection_id >= 0 && data.conn_info.connection_id < 4294967296);
  assert.equal(data.image_date, '2026:12:17 09:05:07');
  assert.equal(data.matte_id, 'none');
  assert.equal(data.portrait_matte_id, 'none');
  assert.equal(data.file_size, 219749);
  assert.equal(latch.isUsed('c/one'), true);
});

test('the batch latch: made from 1 to 20 distinct ids, frozen, one-way arm and stop', () => {
  const ids = Array.from({ length: 20 }, (_, i) => 'c/p' + i);
  const l = ArtLink.newBatchLatch(ids);
  assert.ok(Object.isFrozen(l));
  assert.equal(l.size, 20);
  assert.equal(l.isArmed(), false);
  assert.equal(l.isStopped(), false);
  assert.equal(l.stopReason(), null);
  assert.equal(l.has('c/p19'), true);
  assert.equal(l.has('c/p20'), false);
  assert.equal(l.isUsed('c/p0'), false);
  l.arm();
  assert.equal(l.isArmed(), true);
  l.stop('first reason');
  l.stop('second reason');
  assert.equal(l.isStopped(), true);
  assert.equal(l.stopReason(), 'first reason', 'stop is one-way: the first reason stays');
  const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
  assert.equal(codeOf(() => ArtLink.newBatchLatch(ids.concat(['c/p20']))), 'batch-too-big', 'the twenty-first picture is refused');
  assert.equal(codeOf(() => ArtLink.newBatchLatch([])), 'batch-empty');
  assert.equal(codeOf(() => ArtLink.newBatchLatch(null)), 'batch-empty');
  assert.equal(codeOf(() => ArtLink.newBatchLatch(['a', ''])), 'batch-empty');
  assert.equal(codeOf(() => ArtLink.newBatchLatch(['a', 5])), 'batch-empty');
  assert.equal(codeOf(() => ArtLink.newBatchLatch(['a', 'b', 'a'])), 'batch-duplicate');
  // a property added to the latch cannot change it
  assert.throws(() => { 'use strict'; l.armed = false; });
});

test('nothing is sent without a genuine, armed, not stopped latch holding the picture', () => {
  const lookAlike = Object.freeze({ arm() {}, isArmed: () => true, isStopped: () => false, stopReason: () => null, has: () => true, isUsed: () => false, size: 1 });
  const unarmed = ArtLink.newBatchLatch(['c/one']);
  const stopped = armed();
  stopped.stop('stopped by Back');
  const cases = [
    [null, 'c/one', /no batch latch/],
    [undefined, 'c/one', /no batch latch/],
    [{}, 'c/one', /no batch latch/],
    [lookAlike, 'c/one', /no batch latch/],
    ['armed', 'c/one', /no batch latch/],
    [unarmed, 'c/one', /not confirmed/],
    [stopped, 'c/one', /stopped/],
    [armed(), 'c/two', /not in the confirmed batch/],
    [armed(), undefined, /not in the confirmed batch/]
  ];
  for (const [latch, itemId, why] of cases) {
    const s = fakeSocket();
    assert.throws(() => write(s, latch, itemId), why);
    assert.equal(s.sent.length, 0);
  }
  assert.equal(unarmed.isUsed('c/one'), false, 'a refused call does not use the picture');
  assert.equal(stopped.isUsed('c/one'), false);
});

test('each picture goes at most once: a second use throws before sending, also after a failed send; arming again does not reopen it', () => {
  const s = fakeSocket();
  const latch = armed(['c/one', 'c/two']);
  write(s, latch, 'c/one', 'a');
  assert.throws(() => write(s, latch, 'c/one', 'b'), /already sent/);
  latch.arm();
  assert.throws(() => write(s, latch, 'c/one', 'c'), /already sent/);
  write(s, latch, 'c/two', 'd');
  assert.equal(s.sent.length, 2);
  // a send that fails still uses the picture: it is never retried
  const broken = { readyState: 1, send() { throw new Error('socket broke'); } };
  const l2 = armed();
  assert.throws(() => write(broken, l2, 'c/one', 'e'), /socket broke/);
  assert.equal(l2.isUsed('c/one'), true);
  const s2 = fakeSocket();
  assert.throws(() => write(s2, l2, 'c/one', 'f'), /already sent/);
  assert.equal(s2.sent.length, 0);
  // after a stop (for example an unclear answer) nothing more goes, even a picture not yet used
  const l3 = armed(['c/one', 'c/two']);
  write(fakeSocket(), l3, 'c/one', 'g');
  l3.stop('the TV did not confirm');
  const s3 = fakeSocket();
  assert.throws(() => write(s3, l3, 'c/two', 'h'), /stopped/);
  assert.equal(s3.sent.length, 0);
});

test('the write refuses any other name, extra or missing fields, other values, other receivers and a closed socket', () => {
  const good = () => ArtLink.uploadFields(5000, 'a');
  for (const name of OTHER_NAMES.concat(['get_content_list', 'api_version', UPLOAD.toUpperCase(), UPLOAD + ' ', UPLOAD + '_list', '', null, 7])) {
    const s = fakeSocket();
    const l = armed();
    assert.throws(() => write(s, l, 'c/one', 'a', name, good()), /refused/, String(name));
    assert.equal(s.sent.length, 0);
    assert.equal(l.isUsed('c/one'), false);
  }
  const bad = [
    Object.assign(good(), { extra: 1 }),
    Object.assign(good(), { request: 'x' }),
    Object.assign(good(), { content_id: 'MY_F0001' }),
    (() => { const f = good(); delete f.portrait_matte_id; return f; })(),
    (() => { const f = good(); delete f.conn_info; return f; })(),
    Object.assign(good(), { file_type: 'png' }),
    Object.assign(good(), { matte_id: 'shadowbox_polar' }),
    Object.assign(good(), { portrait_matte_id: 'flexible_apricot' }),
    Object.assign(good(), { file_size: 0 }),
    Object.assign(good(), { file_size: 1.5 }),
    Object.assign(good(), { file_size: 16777216 + 1 }),
    Object.assign(good(), { file_size: '5000' }),
    Object.assign(good(), { image_date: '2026-12-17 09:05:07' }),
    Object.assign(good(), { conn_info: Object.assign(good().conn_info, { key: 'x' }) }),
    Object.assign(good(), { conn_info: Object.assign(good().conn_info, { d2d_mode: 'other' }) }),
    Object.assign(good(), { conn_info: Object.assign(good().conn_info, { id: 'b' }) }),
    Object.assign(good(), { conn_info: Object.assign(good().conn_info, { connection_id: 4294967296 }) }),
    Object.assign(good(), { conn_info: JSON.stringify(good().conn_info) }),
    null
  ];
  for (const f of bad) {
    const s = fakeSocket();
    const l = armed();
    assert.throws(() => write(s, l, 'c/one', 'a', UPLOAD, f), /refused/, JSON.stringify(f));
    assert.equal(s.sent.length, 0);
    assert.equal(l.isUsed('c/one'), false);
  }
  assert.doesNotThrow(() => write(fakeSocket(), armed(), 'c/one', 'a', UPLOAD, Object.assign(good(), { file_size: 16777216 })));
  for (const to of ['me-1', 'someone-else', 'HOST', 'all', '', null]) {
    const s = fakeSocket();
    assert.throws(() => write(s, armed(), 'c/one', 'a', UPLOAD, good(), to), /refused/);
    assert.equal(s.sent.length, 0);
  }
  const closed = fakeSocket();
  closed.readyState = 3;
  const l = armed();
  assert.throws(() => write(closed, l, 'c/one', 'a'), /not open/);
  assert.equal(l.isUsed('c/one'), false);
});

test('reply parsing: nested and escaped JSON, the list summary with every id, an empty list, the client list', () => {
  const sm = ArtLink.parseServiceMessage({ event: 'd2d_service_message', data: JSON.stringify({ event: 'api_version', request_id: 'r1', version: '6.0.0.0' }) });
  assert.deepEqual([sm.event, sm.requestId, sm.data.version], ['api_version', 'r1', '6.0.0.0']);
  assert.equal(ArtLink.parseServiceMessage({ event: 'ms.channel.ready' }), null);
  const escaped = '[{&#34;content_id&#34;:&#34;MY_A&#34;,&#34;category_id&#34;:&#34;MY-C0002&#34;}]';
  assert.deepEqual(ArtLink.parseJsonString(escaped, null), [{ content_id: 'MY_A', category_id: 'MY-C0002' }]);
  assert.equal(ArtLink.parseJsonString('', 'fallback'), 'fallback');
  assert.equal(ArtLink.parseJsonString('{bad', 'fallback'), 'fallback');
  const sum = ArtLink.summariseContentList({ content_list: JSON.stringify([
    { content_id: 'A', category_id: 'MY-C0002' }, { content_id: 'B', category_id: 'MY-C0008' },
    { content_id: 'C', category_id: 'MY-C0002' }, { content_id: 'D', category_id: 'MY-C0002' }
  ]) });
  assert.deepEqual(sum, { count: 4, inMyPhotos: 3, byCategory: { 'MY-C0002': 3, 'MY-C0008': 1 }, ids: ['A', 'B', 'C', 'D'], myPhotosIds: ['A', 'C', 'D'] });
  const empty = { count: 0, inMyPhotos: 0, byCategory: {}, ids: [], myPhotosIds: [] };
  for (const raw of ['', null, '[]', []]) {
    assert.deepEqual(ArtLink.summariseContentList({ content_list: raw }), empty);
  }
  for (const v of [{}, null, { content_list: '{bad' }, { content_list: '{"a":1}' }, { content_list: 7 }]) {
    assert.equal(ArtLink.summariseContentList(v), null);
  }
  assert.deepEqual(ArtLink.contentIds({ content_list: JSON.stringify([{ content_id: 'A' }, { content_id: 'B' }, {}]) }), ['A', 'B', '?']);
  assert.equal(ArtLink.contentIds({}), null);
  const ids = ArtLink.clientIds({ event: 'ms.channel.connect', data: { clients: [{ id: 'h', isHost: true, attributes: { name: 'x' } }, { id: 'c' }] } });
  assert.deepEqual(ids, [{ id: 'h', isHost: true }, { id: 'c', isHost: false }]);
});

test('a reply is found by request id, but a request echoed back is never a reply', () => {
  const d2d = { event: 'd2d_service_message', data: JSON.stringify({ event: 'api_version', request_id: 'r1', version: '6' }) };
  assert.equal(ArtLink.replyFor(d2d, 'r1', 'api_version').data.version, '6');
  assert.equal(ArtLink.replyFor(d2d, 'r2', 'api_version'), null);
  const other = { event: 'art_app_response', data: JSON.stringify({ event: 'api_version', id: 'r1', version: '6' }) };
  assert.equal(ArtLink.replyFor(other, 'r1', 'api_version').via, 'art_app_response');
  const echo = { event: 'art_app_request', data: JSON.stringify({ request: 'api_version', id: 'r1', request_id: 'r1' }) };
  assert.equal(ArtLink.replyFor(echo, 'r1', 'api_version'), null);
  const wrapped = { event: 'd2d_service_message', data: JSON.stringify({ request: 'api_version', id: 'r1', request_id: 'r1' }) };
  assert.equal(ArtLink.replyFor(wrapped, 'r1', 'api_version'), null);
  assert.equal(ArtLink.replyFor({ event: 'x', data: '{bad' }, 'r1', 'api_version'), null);
});

const TRANSFER_KEY = 'made-up-transfer-key-7f3a9c41';

test('conn_info gives the address, port and secured only; the key value is never returned', () => {
  const raw = JSON.stringify({ ip: '192.0.2.77', port: '53211', key: TRANSFER_KEY, secured: true, mode: 'x' });
  const ci = ArtLink.parseConnInfo(raw);
  assert.deepEqual(ci, { ok: true, ip: '192.0.2.77', port: 53211, secured: true, keyPresent: true, problem: null });
  assert.ok(!JSON.stringify(ci).includes(TRANSFER_KEY));
  assert.equal(ArtLink.parseConnInfo(JSON.stringify({ ip: '192.0.2.77', port: 5000 })).secured, false);
  assert.equal(ArtLink.parseConnInfo(JSON.stringify({ ip: '192.0.2.77', port: 5000, secured: 'true' })).secured, true);
  assert.equal(ArtLink.parseConnInfo(JSON.stringify({ ip: 'tv.local', port: 5000 })).problem, 'conn_info has no IPv4 address');
  assert.equal(ArtLink.parseConnInfo(JSON.stringify({ ip: '192.0.2.300', port: 5000 })).ok, false);
  assert.equal(ArtLink.parseConnInfo(JSON.stringify({ ip: '192.0.2.3', port: 70000 })).problem, 'conn_info has no usable port');
  assert.equal(ArtLink.parseConnInfo('{bad').problem, 'conn_info is missing or not readable');
  assert.equal(ArtLink.parseConnInfo(undefined).ok, false);
  assert.equal(ArtLink.parseConnInfo('{&quot;ip&quot;:&quot;192.0.2.3&quot;,&quot;port&quot;:5001}').port, 5001);
});

test('the transfer key is hidden at any depth and in text, and read only from the reply to the one upload id', () => {
  const conn = JSON.stringify({ ip: '192.0.2.77', port: 53211, key: TRANSFER_KEY, secured: true });
  const frame = { event: 'd2d_service_message', from: 'h', data: JSON.stringify({ event: 'ready_to_use', request_id: 'up-1', conn_info: conn }) };
  const hidden = ArtLink.hideKeys(frame);
  assert.ok(!JSON.stringify(hidden).includes(TRANSFER_KEY));
  assert.equal(JSON.parse(JSON.parse(hidden.data).conn_info).key, '(hidden)');
  const plain = { event: 'x', data: '{"a":1}' };
  assert.equal(ArtLink.hideKeys(plain), plain);
  assert.ok(!ArtLink.hideKeyText(JSON.stringify(frame)).includes(TRANSFER_KEY));
  assert.ok(!ArtLink.redactText(JSON.stringify(frame), []).includes(TRANSFER_KEY));
  assert.deepEqual(ArtLink.redact({ key: TRANSFER_KEY, a: [{ key: 5 }] }, []), { key: '(hidden)', a: [{ key: '(hidden)' }] });
  assert.ok(!ArtLink.excerpt(frame.data, [], 300).includes(TRANSFER_KEY));
  assert.equal(ArtLink.hideKeyText('{"key":12345}'), '{"key":"(hidden)"}');
  assert.equal(ArtLink.transferKeyFrom(frame, 'up-1'), TRANSFER_KEY);
  assert.equal(ArtLink.transferKeyFrom(frame, 'up-2'), null);
  const err = { event: 'd2d_service_message', data: JSON.stringify({ event: 'error', request_id: 'up-1', error_code: '-1' }) };
  assert.equal(ArtLink.transferKeyFrom(err, 'up-1'), null);
  const odd = { event: 'd2d_service_message', data: JSON.stringify({ event: 'ready_to_use', request_id: 'up-1', conn_info: JSON.stringify({ key: 'bad\nkey' }) }) };
  assert.equal(ArtLink.transferKeyFrom(odd, 'up-1'), null);
  assert.equal(ArtLink.transferKeyFrom(hidden, 'up-1'), '(hidden)', 'a kept frame holds only the placeholder');
});

test('screen text never carries a home address, the documentation address, picture ids or client ids', () => {
  const home = [10, 0, 0, 3].join('.');
  const t = ArtLink.screenSafe('from ' + home + ' and 192.0.2.40, item MY_F0001, client 1f2e3d4c-aaaa-bbbb-cccc-000011112222, 127.0.0.1 and 203.0.113.9', '192.0.2.40');
  assert.ok(!t.includes(home) && !t.includes('192.0.2.40') && !t.includes('MY_F0001') && !t.includes('1f2e3d4c'));
  assert.match(t, /own address/);
  assert.match(t, /a home network address/);
  assert.match(t, /127\.0\.0\.1/);
});

test('helpers: request ids, connection ids, base64, IPv4, image dates', () => {
  assert.match(ArtLink.newRequestId(), /^[0-9a-f-]{36}$/);
  assert.notEqual(ArtLink.newRequestId(), ArtLink.newRequestId());
  const c = ArtLink.randomConnectionId();
  assert.ok(Number.isInteger(c) && c >= 0 && c < 4294967296);
  assert.equal(ArtLink.base64Ascii('Frame Art'), Buffer.from('Frame Art').toString('base64'));
  assert.equal(ArtLink.isIPv4('192.0.2.1'), true);
  assert.equal(ArtLink.isIPv4('192.0.2'), false);
  assert.equal(ArtLink.imageDate(new Date(2026, 0, 2, 3, 4, 5)), '2026:01:02 03:04:05');
  assert.equal(ArtLink.excerpt('y'.repeat(400), [], 300), 'y'.repeat(300));
  assert.equal(ArtLink.excerpt({ a: 1, token: '99887766' }, [], 300), '{"a":1,"token":"(hidden)"}');
});
