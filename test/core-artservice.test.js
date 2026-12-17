/*
 * app/js/artservice.js against the fake TV (test/helpers/fake-tv.js) over Node's own WebSocket
 * client, with the TV's receiving side of an upload played by a local TLS 1.2 server and the upload
 * Worker run in process (startWorkerStub). Everything stays on 127.0.0.1; the TV's own address is
 * played by 192.0.2.40 (documentation range), mapped to the local server.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ArtLink = require('../app/js/artlink.js');
const FrameArtService = require('../app/js/artservice.js');
const { createFakeTv } = require('./helpers/fake-tv.js');
const { startUploadTls, startWorkerStub } = require('./helpers/upload-helpers.js');
const { jpegBytes, toArrayBuffer } = require('./helpers/jpeg-bytes.js');

const OWN_IP = '192.0.2.40';
const KEY = 'made-up-key-for-the-artservice-test';
const SLOW = { timeout: 30000 };
const FAST = { artOpenMs: 2000, artConnectMs: 2000, readyGraceMs: 50, artReadMs: 300, artListMs: 300, uploadReplyMs: 500, imageAddedMs: 1500,
  completionGraceMs: 600, workerBaseMs: 8000, workerPerMbMs: 1000, workerMaxMs: 15000 };

function deps(tv, extra = {}) {
  return Object.assign({ WebSocket, setTimeout, clearTimeout, url: tv.artUrl(), timeouts: FAST, ownIp: OWN_IP,
    startWorker: () => { throw new Error('no Worker in this test'); } }, extra);
}

async function withTv(scene, fn) {
  const tv = createFakeTv(scene);
  await tv.start();
  try {
    return await fn(tv);
  } finally {
    await tv.stop();
  }
}

async function rejectsCode(promise, code) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, 'expected ' + code);
  assert.equal(err.code, code, err.message);
  return err;
}

test('as on the TV: no ready event, the other host client answers at once; never addressed to this app', SLOW, async () => {
  await withTv({}, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    try {
      assert.equal(s.apiVersion, '6.0.0.0');
      assert.deepEqual(s.receiver, { kind: 'client', label: 'the other host client' });
      assert.equal(s.isOpen(), true);
      const reqs = tv.record.requests;
      assert.equal(reqs[0].request, 'api_version');
      assert.equal(reqs[0].to, 'fake-host-1');
      assert.ok(reqs.every((r) => r.to !== 'fake-host-2'), 'never addressed to this app');
      assert.equal(tv.artConnections()[0].query.name, Buffer.from('Frame Art').toString('base64'));
    } finally {
      s.close();
    }
  });
});

test('the word host is tried after the other host client; host answering alone still works', SLOW, async () => {
  await withTv({ art: { answerTo: ['host'] } }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    try {
      assert.deepEqual(s.receiver, { kind: 'host', label: 'host' });
      const order = tv.record.requests.map((r) => r.request + '>' + r.to);
      assert.deepEqual(order, ['api_version>fake-host-1', 'get_api_version>fake-host-1', 'api_version>host']);
    } finally {
      s.close();
    }
  });
});

test('only the old version request answers: get_api_version is used; a ready event is fine too', SLOW, async () => {
  await withTv({ art: { versionMode: 'get_api_version', ready: true, version: '5.0.1.0' } }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    try {
      assert.equal(s.apiVersion, '5.0.1.0');
      // art API 5: the free-space read is not sent at all
      assert.equal(await s.freeSpace(), null);
      assert.ok(!tv.record.requests.some((r) => r.request === 'get_myphoto_available_memory'));
    } finally {
      s.close();
    }
  });
});

test('reads: the list (category null) with My Photos counted, and the free space', SLOW, async () => {
  await withTv({ freeSpace: { availableBytes: 2100000000, systemLow: false } }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    try {
      const list = await s.contentList();
      assert.deepEqual(list.ids, ['MY_F0001', 'MY_F0002', 'MY_F0003', 'SAM-S0001']);
      assert.deepEqual(list.myPhotosIds, ['MY_F0001', 'MY_F0002', 'MY_F0003']);
      assert.equal(list.count, 4);
      assert.equal(list.myPhotosCount, 3);
      const req = tv.record.requests.find((r) => r.request === 'get_content_list');
      assert.ok(Object.prototype.hasOwnProperty.call(req.data, 'category'));
      assert.equal(req.data.category, null);
      assert.deepEqual(await s.freeSpace(), { availableBytes: 2100000000, systemLow: false });
    } finally {
      s.close();
    }
  });
});

test('free space: missing fields, an error, silence or a low-memory flag', SLOW, async () => {
  for (const [fs, want] of [
    [{ mode: 'missing' }, null],
    [{ mode: 'error' }, null],
    [{ mode: 'silent' }, null],
    [{ availableBytes: '5000', systemLow: 'true' }, { availableBytes: 5000, systemLow: true }]
  ]) {
    await withTv({ freeSpace: fs }, async (tv) => {
      const s = await FrameArtService.connect(deps(tv));
      try {
        assert.deepEqual(await s.freeSpace(), want, JSON.stringify(fs));
      } finally {
        s.close();
      }
    });
  }
});

test('the list: an error code rejects tv-error with the code; an unreadable list rejects bad-reply', SLOW, async () => {
  await withTv({ contentListError: '-7' }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    const e = await rejectsCode(s.contentList(), 'tv-error');
    assert.equal(e.extra.tvErrorCode, '-7');
    s.close();
  });
  await withTv({ contentListRaw: '{bad' }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    await rejectsCode(s.contentList(), 'bad-reply');
    s.close();
  });
  await withTv({ contentListRaw: '' }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    assert.equal((await s.contentList()).count, 0, 'an empty list is a list with 0 pictures');
    s.close();
  });
});

test('failures: refused, no answer, closed, never opened, never connected', SLOW, async () => {
  await withTv({ art: { mode: 'unauthorized' } }, (tv) => rejectsCode(FrameArtService.connect(deps(tv)), 'refused'));
  await withTv({ art: { mode: 'silent' } }, (tv) => rejectsCode(FrameArtService.connect(deps(tv)), 'no-answer'));
  await withTv({ art: { mode: 'closeAfterConnect', answerTo: [] } }, (tv) => rejectsCode(FrameArtService.connect(deps(tv)), 'closed'));
  await withTv({ art: { mode: 'refuseOpen' } }, (tv) => rejectsCode(FrameArtService.connect(deps(tv)), 'no-connect'));
  await withTv({ art: { mode: 'noConnect' } }, (tv) => rejectsCode(FrameArtService.connect(deps(tv, { timeouts: Object.assign({}, FAST, { artConnectMs: 200 }) })), 'timeout'));
  // a WebSocket that cannot even be made
  await rejectsCode(FrameArtService.connect({ WebSocket: function () { throw new Error('no'); }, setTimeout, clearTimeout }), 'no-connect');
});

// ---------------------------------------------------------------- uploads

const PICTURE = jpegBytes({ width: 3840, height: 2160, fill: 150000, seed: 'artservice picture' });

function prepared(itemId = 'example/one') {
  return { itemId, bytes: toArrayBuffer(PICTURE), byteLength: PICTURE.length };
}

function armedLatch(ids = ['example/one']) {
  const latch = ArtLink.newBatchLatch(ids);
  latch.arm();
  return latch;
}

async function uploadScene(scene, run) {
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => tvRef.tv.pictureArrived(rec.complete) });
  const tvRef = {};
  const fullScene = Object.assign({}, scene);
  fullScene.upload = Object.assign({ connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } }, scene.upload || {});
  try {
    await withTv(fullScene, async (tv) => {
      tvRef.tv = tv;
      const worker = startWorkerStub(() => tls.port, { extra: { sleep: () => Promise.resolve() } });
      const s = await FrameArtService.connect(deps(tv, { startWorker: worker }));
      try {
        await run({ tv, s, worker, tls });
      } finally {
        s.close();
      }
    });
  } finally {
    await tls.close();
  }
}

test('uploadOne happy path: one request, the key only in the Worker message, image_added gives the content id', SLOW, async () => {
  await uploadScene({}, async ({ tv, s, worker, tls }) => {
    const stages = [];
    const latch = armedLatch();
    const p = prepared();
    const r = await s.uploadOne(p, latch, (st) => stages.push(st));
    assert.equal(r.state, 'added', JSON.stringify(r));
    assert.equal(r.contentId, 'MY_F100');
    assert.equal(r.stopBatch, false);
    assert.equal(r.bytesSent, PICTURE.length);
    assert.deepEqual(stages, ['asking', 'sending', 'waiting']);
    assert.equal(tv.record.uploadRequests.length, 1);
    const sent = tv.record.uploadRequests[0];
    assert.deepEqual(Object.keys(sent), ['request', 'file_type', 'request_id', 'id', 'conn_info', 'image_date', 'matte_id', 'portrait_matte_id', 'file_size']);
    assert.equal(sent.file_size, PICTURE.length);
    assert.equal(sent.matte_id, 'none');
    assert.equal(tv.record.requests.find((q) => q.request === sent.request).to, 'fake-host-1');
    assert.equal(worker.workers.length, 1);
    assert.equal(worker.workers[0].terminated, true);
    assert.equal(worker.messages[0].key, '(seen)', 'the key went into the one Worker message');
    assert.equal(worker.messages[0].ownIp, OWN_IP);
    assert.equal(worker.messages[0].pictureBytes, PICTURE.length);
    assert.equal(p.bytes.byteLength, 0, 'the picture was transferred to the Worker, not copied');
    assert.equal(tls.got.received[0].complete, true);
    assert.ok(!s.keptText().includes(KEY), 'the key is hidden in every kept frame');
    assert.ok(s.keptText().includes('(hidden)'));
    assert.ok(!JSON.stringify(r).includes(KEY));
    // the same picture cannot go twice in the same batch
    const again = await s.uploadOne(prepared(), latch);
    assert.equal(again.state, 'failed-before-sending');
    assert.equal(tv.record.uploadRequests.length, 1);
  });
});

test('uploadOne: a TV error stops the batch with plain words (-11 My Photos is full, -14 storage, others)', SLOW, async () => {
  for (const [code, words] of [['-11', 'My Photos is full'], ['-14', 'the TV\'s storage is full'], ['-3', 'the TV answered error -3']]) {
    await uploadScene({ upload: { mode: 'error', errorCode: code } }, async ({ tv, s, worker }) => {
      const r = await s.uploadOne(prepared(), armedLatch());
      assert.equal(r.state, 'refused-by-tv');
      assert.equal(r.reason, words);
      assert.equal(r.tvErrorCode, code);
      assert.equal(r.stopBatch, true);
      assert.equal(worker.workers.length, 0);
      assert.equal(tv.record.uploadRequests.length, 1);
    });
  }
});

test('uploadOne: unclear answers are sent-not-confirmed and stop the batch; only one that may have arrived says Check My Photos by hand', SLOW, async () => {
  // the last field: the picture may have reached the TV (true), or cannot have (false: the result
  // carries couldNotArrive and no "check by hand")
  const scenes = [
    [{ upload: { mode: 'silent' } }, 0, /did not answer/, false],
    [{ upload: { mode: 'close' } }, 0, /closed/, false],
    [{ upload: { connInfo: { ip: '203.0.113.9', port: 53001, key: KEY, secured: true } } }, 0, /address the app does not allow/, false],
    [{ upload: { connInfo: { ip: OWN_IP, port: 80, key: KEY, secured: true } } }, 0, /address the app does not allow/, false],
    [{ upload: { connInfo: { ip: OWN_IP, port: 53001, secured: true } } }, 0, /could not be used/, false],
    [{ upload: { imageAdded: false, completion: false } }, 1, /did not confirm/, true]
  ];
  for (const [scene, workers, why, mayHaveArrived] of scenes) {
    await uploadScene(scene, async ({ tv, s, worker }) => {
      const r = await s.uploadOne(prepared(), armedLatch());
      assert.equal(r.state, 'sent-not-confirmed', JSON.stringify(scene));
      assert.match(r.reason, why);
      if (mayHaveArrived) {
        assert.match(r.reason, /Check My Photos by hand\.$/);
        assert.equal(r.couldNotArrive, false);
      } else {
        assert.ok(!/Check My Photos by hand/.test(r.reason), r.reason);
        assert.equal(r.couldNotArrive, true, JSON.stringify(scene));
      }
      assert.equal(r.stopBatch, true);
      assert.equal(worker.workers.length, workers);
      assert.equal(tv.record.uploadRequests.length, 1);
      assert.ok(!r.reason.includes('203.0.113.9') && !r.reason.includes(OWN_IP) && !r.reason.includes(KEY));
    });
  }
});

test('uploadOne: a Worker that never answers or fails is terminated and the result is unclear', SLOW, async () => {
  for (const mode of ['silent', 'error', 'throw']) {
    const tls = await startUploadTls({ key: KEY });
    try {
      await withTv({ upload: { connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } } }, async (tv) => {
        const worker = startWorkerStub(() => tls.port, { mode });
        const s = await FrameArtService.connect(deps(tv, { startWorker: worker, timeouts: Object.assign({}, FAST, { workerBaseMs: 300, workerPerMbMs: 0 }) }));
        const r = await s.uploadOne(prepared(), armedLatch());
        assert.equal(r.state, 'sent-not-confirmed', mode);
        // a Worker that started may have sent the picture; one that could not start cannot have
        assert.equal(r.couldNotArrive, mode === 'throw', mode);
        assert.ok(worker.workers.every((w) => w.terminated));
        s.close();
      });
    } finally {
      await tls.close();
    }
  }
});

test('uploadOne: nothing is sent without a genuine armed latch that holds the picture', SLOW, async () => {
  await uploadScene({}, async ({ tv, s }) => {
    const unarmed = ArtLink.newBatchLatch(['example/one']);
    const fake = Object.freeze({ arm() {}, isArmed: () => true, isStopped: () => false, has: () => true, isUsed: () => false });
    const stopped = armedLatch();
    stopped.stop('stopped by Back');
    for (const [latch, id] of [[unarmed, 'example/one'], [fake, 'example/one'], [null, 'example/one'], [stopped, 'example/one'], [armedLatch(), 'example/other']]) {
      const r = await s.uploadOne(prepared(id), latch);
      assert.equal(r.state, 'failed-before-sending');
    }
    const r = await s.uploadOne(prepared(), stopped);
    assert.equal(r.stopBatch, true, 'a stopped latch stops the batch');
    // not a JPEG, or no bytes
    const notJpeg = await s.uploadOne({ itemId: 'example/one', bytes: new TextEncoder().encode('<html>').buffer }, armedLatch());
    assert.equal(notJpeg.state, 'failed-before-sending');
    assert.equal(tv.record.uploadRequests.length, 0, 'no upload request reached the TV');
  });
});

// ---------------------------------------------------------------- review fixes: list wait, late confirmations, a client that leaves

test('the picture list waits artListMs (10 s on the TV), not the shorter artReadMs of the other reads', SLOW, async () => {
  await withTv({ contentListDelayMs: 700 }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv, { timeouts: Object.assign({}, FAST, { artReadMs: 300, artListMs: 2000 }) }));
    try {
      assert.equal((await s.contentList()).count, 4, 'a slow list still arrives');
    } finally {
      s.close();
    }
  });
  await withTv({ contentListDelayMs: 700 }, async (tv) => {
    const s = await FrameArtService.connect(deps(tv, { timeouts: Object.assign({}, FAST, { artReadMs: 2000, artListMs: 300 }) }));
    try {
      await rejectsCode(s.contentList(), 'timeout');
    } finally {
      s.close();
    }
  });
});

function latchFor(id) {
  return armedLatch([id]);
}

test('a late image_added with no request id never confirms the next picture', SLOW, async () => {
  await uploadScene({ upload: { perRequest: [{ imageAdded: false, completion: false }, { imageAdded: false, completion: false }] } }, async ({ tv, s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
    // the next batch: while picture B waits for its confirmation, the TV says (with no request id)
    // that picture A has now been added
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
      if (stage === 'waiting') { tv.lateImageAdded('MY_F100'); }
    });
    assert.equal(b.state, 'sent-not-confirmed', 'B was never confirmed: ' + JSON.stringify(b));
    assert.equal(b.contentId, null, 'A\'s content id is never given to B');
    assert.match(b.reason, /Check My Photos by hand\.$/);
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
});

test('an image_added with no request id still confirms a picture when no earlier one is waiting', SLOW, async () => {
  // nothing unclear before: the id-less confirmation is this picture's
  await uploadScene({ upload: { completion: false } }, async ({ s }) => {
    const r = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(r.state, 'added', JSON.stringify(r));
    assert.equal(r.contentId, 'MY_F100');
  });
  // the earlier unclear picture's late event came BETWEEN the batches: it is used up, so the next
  // picture's own id-less confirmation counts
  await uploadScene({ upload: { perRequest: [{ imageAdded: false, completion: false }, { completion: false }] } }, async ({ tv, s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).state, 'sent-not-confirmed');
    tv.lateImageAdded('MY_F100');
    await new Promise((r) => setTimeout(r, 100));
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101');
  });
  // the earlier picture's late event carries ITS request id: it settles that one, not this one
  await uploadScene({ upload: { perRequest: [{ imageAdded: false, completion: false }, { completion: false }] } }, async ({ tv, s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).state, 'sent-not-confirmed');
    const aId = tv.record.uploadRequests[0].request_id;
    tv.sendToArt({ event: 'd2d_service_message', from: 'fake-host-1', data: JSON.stringify({ event: 'image_added', request_id: aId, content_id: 'MY_F100' }) });
    await new Promise((r) => setTimeout(r, 100));
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101');
  });
});

test('an unclear picture is no longer waited for after lateImageAddedMs', SLOW, async () => {
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => ref.tv.pictureArrived(rec.complete) });
  const ref = {};
  try {
    await withTv({ upload: { connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true }, perRequest: [{ imageAdded: false, completion: false }, { completion: false }] } }, async (tv) => {
      ref.tv = tv;
      const worker = startWorkerStub(() => tls.port, { extra: { sleep: () => Promise.resolve() } });
      const s = await FrameArtService.connect(deps(tv, { startWorker: worker, timeouts: Object.assign({}, FAST, { lateImageAddedMs: 200 }) }));
      try {
        assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).state, 'sent-not-confirmed');
        await new Promise((r) => setTimeout(r, 300));
        const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
        assert.equal(b.state, 'added', 'A was given up on, so B\'s id-less confirmation is B\'s: ' + JSON.stringify(b));
      } finally {
        s.close();
      }
    });
  } finally {
    await tls.close();
  }
});

test('the art service client this app talks to leaving the channel closes the link; another client leaving does not', SLOW, async () => {
  await withTv({}, async (tv) => {
    const s = await FrameArtService.connect(deps(tv));
    try {
      tv.sendToArt({ event: 'ms.channel.clientDisconnect', data: { id: 'fake-other-9', isHost: false } });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(s.isOpen(), true, 'someone else leaving changes nothing');
      assert.equal((await s.contentList()).count, 4);
      tv.sendToArt({ event: 'ms.channel.clientDisconnect', data: { id: 'fake-host-1', isHost: true } });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(s.isOpen(), false, 'the receiver left: the link is closed');
      await rejectsCode(s.contentList(), 'closed');
      const before = tv.record.requests.length;
      const r = await s.uploadOne(prepared(), armedLatch());
      assert.equal(r.state, 'failed-before-sending');
      assert.equal(tv.record.requests.length, before, 'nothing goes to a client that has left');
    } finally {
      s.close();
    }
  });
});

// ---------------------------------------------------------------- review fix: only an upload whose bytes may have reached the TV waits for a late confirmation

// A Worker stand-in that reports a finished send of `bytesSent` bytes that did not end well.
function reportingWorker(bytesSent) {
  const w = {
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage() {
      setTimeout(() => {
        if (!w.terminated && w.onmessage) { w.onmessage({ data: { type: 'result', result: { upload: { ok: false, bytesSent } } } }); }
      }, 5);
    },
    terminate() { w.terminated = true; }
  };
  return w;
}

// The first picture's Worker is `first` (a function making it, or throwing); later ones are real.
async function twoPictureScene(scene, first, run) {
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => ref.tv.pictureArrived(rec.complete) });
  const ref = {};
  const fullScene = Object.assign({}, scene);
  fullScene.upload = Object.assign({ connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } }, scene.upload || {});
  try {
    await withTv(fullScene, async (tv) => {
      ref.tv = tv;
      const real = startWorkerStub(() => tls.port, { extra: { sleep: () => Promise.resolve() } });
      let calls = 0;
      const startWorker = () => {
        calls += 1;
        return (calls === 1 && first) ? first() : real();
      };
      const s = await FrameArtService.connect(deps(tv, { startWorker }));
      try {
        await run({ tv, s });
      } finally {
        s.close();
      }
    });
  } finally {
    await tls.close();
  }
}

test('an upload the TV cannot have received does not take the next picture\'s id-less confirmation', SLOW, async () => {
  // picture A's request gets no answer, then picture B on the same link is added (as on this TV,
  // image_added carries no request id): B is 'added' with its own content id
  await twoPictureScene({ upload: { completion: false, perRequest: [{ mode: 'silent' }] } }, null, async ({ tv, s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
    assert.match(a.reason, /did not answer/);
    assert.equal(a.couldNotArrive, true);
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', 'B\'s own confirmation is B\'s: ' + JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F100');
    assert.equal(b.stopBatch, false);
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
  // the same after an answer that cannot be used, or an address the app refuses
  const firsts = [
    [{ connInfo: { ip: OWN_IP, port: 53001, secured: true } }, /could not be used/],
    [{ connInfo: { ip: '203.0.113.9', port: 53001, key: KEY, secured: true } }, /address the app does not allow/],
    [{ connInfo: { ip: OWN_IP, port: 80, key: KEY, secured: true } }, /address the app does not allow/]
  ];
  for (const [plan, why] of firsts) {
    await twoPictureScene({ upload: { completion: false, perRequest: [plan] } }, null, async ({ s }) => {
      const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
      assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
      assert.match(a.reason, why);
      assert.equal(a.couldNotArrive, true, JSON.stringify(a));
      const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
      assert.equal(b.state, 'added', JSON.stringify(plan) + ' ' + JSON.stringify(b));
      assert.equal(b.contentId, 'MY_F100');
    });
  }
  // a Worker that could not start, and one that sent only part of the picture
  const workers = [
    [() => { throw new Error('no Worker here'); }, /could not start/],
    [() => reportingWorker(10), /could not be sent in full \(10 of /]
  ];
  for (const [first, why] of workers) {
    await twoPictureScene({ upload: { completion: false } }, first, async ({ s }) => {
      const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
      assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
      assert.match(a.reason, why);
      assert.equal(a.couldNotArrive, true, JSON.stringify(a));
      const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
      assert.equal(b.state, 'added', JSON.stringify(b));
      assert.equal(b.contentId, 'MY_F100');
    });
  }
});

test('an upload whose every byte went but whose end failed still keeps a late id-less confirmation apart', SLOW, async () => {
  // A's Worker reports the full length but not ok: the TV may still add A, so an id-less
  // image_added that arrives during B's wait is never given to B
  await twoPictureScene({ upload: { completion: false } }, () => reportingWorker(PICTURE.length), async ({ tv, s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
    assert.equal(a.bytesSent, PICTURE.length);
    assert.equal(a.couldNotArrive, false, 'every byte went: the picture may have arrived');
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'sent-not-confirmed', 'the id-less event may be A\'s: ' + JSON.stringify(b));
    assert.equal(b.contentId, null);
    assert.match(b.reason, /Check My Photos by hand\.$/);
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
});

// ---------------------------------------------------------------- review fixes: the TV's completion with the request id, and a book kept across links

test('the TV\'s completion (the upload\'s request id and a content id) confirms the upload; either message alone also does', SLOW, async () => {
  // as on this TV: an image_added with no request id and the completion with the request id
  await uploadScene({}, async ({ tv, s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.state, 'added', JSON.stringify(a));
    assert.equal(a.contentId, 'MY_F100');
    // the first picture's two messages are both used up: the second picture gets its own id
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101');
    assert.equal(tv.record.uploadRequests.length, 2);
  });
  // the completion alone
  await uploadScene({ upload: { imageAdded: false } }, async ({ s }) => {
    const r = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(r.state, 'added', JSON.stringify(r));
    assert.equal(r.contentId, 'MY_F100');
  });
  // the completion before the image_added
  await uploadScene({ upload: { completionDelayMs: 5, imageAddedDelayMs: 60 } }, async ({ s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.contentId, 'MY_F100');
    await new Promise((r) => setTimeout(r, 100));
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101', 'the first picture\'s late image_added was paired to its completion');
  });
});

test('once the TV is known to send completions, an image_added from someone else never confirms this picture', SLOW, async () => {
  // picture A shows that this TV sends completions; while B waits, an id-less image_added for a
  // picture from another app comes first, and B's own completion only later
  await uploadScene({ upload: { perRequest: [{}, { imageAdded: false, completionDelayMs: 300 }] } }, async ({ tv, s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).contentId, 'MY_F100');
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
      if (stage === 'waiting') { tv.lateImageAdded('MY_F900'); }
    });
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101', 'the content id named with B\'s own request id');
  });
  // when B's completion does not come, its own id-less image_added is still used after the grace time
  await uploadScene({ upload: { perRequest: [{}, { completion: false }] } }, async ({ s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).contentId, 'MY_F100');
    const started = Date.now();
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'));
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101');
    assert.ok(Date.now() - started >= 550, 'it waited for the completion first');
  });
});

test('a late completion settles an unclear upload, and its id-less image_added is never given to the next picture', SLOW, async () => {
  await uploadScene({ upload: { perRequest: [{ imageAdded: false, completion: false }, { completion: false, imageAddedDelayMs: 300 }] } }, async ({ tv, s }) => {
    const a = await s.uploadOne(prepared('example/a'), latchFor('example/a'));
    assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
    const aId = tv.record.uploadRequests[0].request_id;
    // while B waits, the TV says that A was added after all: first the completion with A's id,
    // then the id-less image_added for the same picture; B's own image_added comes later
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
      if (stage === 'waiting') {
        tv.lateCompletion(aId, 'MY_F100');
        tv.lateImageAdded('MY_F100');
      }
    });
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101', 'A\'s content id is never given to B');
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
});

// ---------------------------------------------------------------- review fix: another app's completion sets its content id aside

test('another app\'s completion and its id-less image_added never confirm this picture', SLOW, async () => {
  // picture A shows that this TV sends completions; while B waits, another app's upload finishes
  // (its completion with a request id this app never sent, then its id-less image_added), and B's
  // own messages come only after the grace time
  const late = FAST.completionGraceMs + 300;
  await uploadScene({ upload: { perRequest: [{}, { completionDelayMs: late, imageAddedDelayMs: late + 1 }] } }, async ({ tv, s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).contentId, 'MY_F100');
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
      if (stage === 'waiting') {
        tv.lateCompletion('another-apps-request', 'MY_F900');
        tv.lateImageAdded('MY_F900');
      }
    });
    assert.equal(b.state, 'added', JSON.stringify(b));
    assert.equal(b.contentId, 'MY_F101', 'the content id named with B\'s own request id, never the other app\'s');
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
  // B's own confirmation never comes: B ends unclear, and the other app's picture is never used
  await uploadScene({ upload: { perRequest: [{}, { imageAdded: false, completion: false }] } }, async ({ tv, s }) => {
    assert.equal((await s.uploadOne(prepared('example/a'), latchFor('example/a'))).contentId, 'MY_F100');
    const b = await s.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
      if (stage === 'waiting') {
        tv.lateCompletion('another-apps-request', 'MY_F900');
        tv.lateImageAdded('MY_F900');
      }
    });
    assert.equal(b.state, 'sent-not-confirmed', JSON.stringify(b));
    assert.notEqual(b.contentId, 'MY_F900', 'the other app\'s picture is never this one');
    assert.equal(b.contentId, null);
    assert.match(b.reason, /Check My Photos by hand\.$/);
    assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
  });
});

test('the unclear-upload book survives a replaced link: a late id-less confirmation on the new link is not credited to the next picture', SLOW, async () => {
  const tls = await startUploadTls({ key: KEY, onDone: (rec) => ref.tv.pictureArrived(rec.complete) });
  const ref = {};
  try {
    const none = { imageAdded: false, completion: false };
    await withTv({ upload: { connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true }, perRequest: [none, none] } }, async (tv) => {
      ref.tv = tv;
      const worker = startWorkerStub(() => tls.port, { extra: { sleep: () => Promise.resolve() } });
      const book = FrameArtService.newBook();
      const first = await FrameArtService.connect(deps(tv, { startWorker: worker, book }));
      const a = await first.uploadOne(prepared('example/a'), latchFor('example/a'));
      assert.equal(a.state, 'sent-not-confirmed', JSON.stringify(a));
      assert.equal(a.couldNotArrive, false);
      first.close();
      // a new link, as main.js makes when the old one stopped answering, with the same book
      const second = await FrameArtService.connect(deps(tv, { startWorker: worker, book }));
      try {
        const b = await second.uploadOne(prepared('example/b'), latchFor('example/b'), (stage) => {
          if (stage === 'waiting') { tv.lateImageAdded('MY_F100'); }
        });
        assert.equal(b.state, 'sent-not-confirmed', 'the late event may be A\'s: ' + JSON.stringify(b));
        assert.equal(b.contentId, null);
        assert.equal(tv.record.uploadRequests.length, 2, 'nothing was sent again');
      } finally {
        second.close();
      }
    });
  } finally {
    await tls.close();
  }
  // main.js makes one book and gives it to every link it opens
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'js', 'main.js'), 'utf8');
  assert.equal((src.match(/FrameArtService\.newBook\(\)/g) || []).length, 1);
  assert.match(src, /book: uploadBook/);
});
