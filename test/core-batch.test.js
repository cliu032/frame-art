/*
 * app/js/batch.js end to end with fakes: the fake TV (art channel), a local TLS 1.2 server playing
 * the TV's receiving side, the upload Worker run in process, a fake fetch for the pictures, a fake
 * canvas and a record in memory. Three made-up pictures per batch. The fake TV's log must hold at
 * most one upload request per confirmed picture, and none without the confirm.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const FrameBatch = require('../app/js/batch.js');
const FrameArtService = require('../app/js/artservice.js');
const FrameNet = require('../app/js/net.js');
const FrameRecord = require('../app/js/record.js');
const { createFakeTv } = require('./helpers/fake-tv.js');
const { startUploadTls, startWorkerStub } = require('./helpers/upload-helpers.js');
const { createFakeFetch } = require('./helpers/fake-fetch.js');
const { createFakeCanvas } = require('./helpers/fake-canvas.js');
const { jpegBytes } = require('./helpers/jpeg-bytes.js');

const OWN_IP = '192.0.2.40';
const KEY = 'made-up-key-for-the-batch-test';
const SLOW = { timeout: 60000 };
const FAST = { artOpenMs: 2000, artConnectMs: 2000, readyGraceMs: 30, artReadMs: 400, artListMs: 400, uploadReplyMs: 500, imageAddedMs: 1500,
  workerBaseMs: 8000, workerPerMbMs: 1000, workerMaxMs: 15000 };

const BASE = 'https://openaccess-cdn.clevelandart.org/0000.00';
const ITEMS = [1, 2, 3].map((n) => ({
  id: 'cleveland-example/cma-' + n, localId: 'cma-' + n, collectionId: 'cleveland-example', title: 'Made-Up Picture ' + n,
  artist: 'Example Painter', date: null, credit: null, licence: 'CC0',
  previewUrl: BASE + n + '/web.jpg', fullUrl: BASE + n + '/print.jpg',
  fullWidth: n === 2 ? 3400 : 3840, fullHeight: n === 2 ? 2550 : 2160, fullBytes: null, fit: 'auto', crop: null, sourceKind: 'list'
}));
const BYTES = {
  1: jpegBytes({ width: 3840, height: 2160, fill: 90000, seed: 'batch one' }),
  2: jpegBytes({ width: 3400, height: 2550, fill: 40000, seed: 'batch two' }),
  3: jpegBytes({ width: 3840, height: 2160, fill: 70000, seed: 'batch three' })
};
const sha = (b) => crypto.createHash('sha256').update(Buffer.from(b)).digest('hex');

async function setup(opts = {}) {
  const ref = {};
  const tls = await startUploadTls(Object.assign({ key: KEY, onDone: (rec) => ref.tv.pictureArrived(rec.complete) }, opts.tls || {}));
  const scene = Object.assign({}, opts.scene || {});
  scene.upload = Object.assign({ connInfo: { ip: OWN_IP, port: 53001, key: KEY, secured: true } }, scene.upload || {});
  const tv = createFakeTv(scene);
  ref.tv = tv;
  await tv.start();
  const worker = startWorkerStub(() => tls.port, { extra: { sleep: () => Promise.resolve() } });
  const session = await FrameArtService.connect({ WebSocket, setTimeout, clearTimeout, url: tv.artUrl(), timeouts: FAST, ownIp: OWN_IP, startWorker: worker });
  const routes = {};
  ITEMS.forEach((it, i) => { routes[it.fullUrl] = { body: BYTES[i + 1] }; });
  Object.assign(routes, opts.routes || {});
  const fetch = createFakeFetch(routes);
  const net = FrameNet.create({ fetch, setTimeout, clearTimeout });
  const store = FrameRecord.memoryStore();
  const writes = [];
  const write = store.write;
  store.write = (path, text) => { writes.push(path); return write(path, text); };
  const record = await FrameRecord.load(store, null);
  const canvas = createFakeCanvas();
  const deps = { session, net, record, canvas, setTimeout, clearTimeout, limits: { pauseBetweenUploadsMs: 10 } };
  const updates = [];
  return {
    tv, tls, worker, session, fetch, net, record, store, writes, canvas, deps, updates,
    onUpdate: (u) => updates.push(u),
    async close() {
      session.close();
      await tv.stop();
      await tls.close();
    }
  };
}

async function withSetup(opts, fn) {
  const s = await setup(opts);
  try {
    return await fn(s);
  } finally {
    await s.close();
  }
}

function states(summary) {
  return summary.results.map((r) => r.state);
}

function atMostOnePerItem(s, confirmedCount) {
  const reqs = s.tv.record.uploadRequests;
  assert.ok(reqs.length <= confirmedCount, reqs.length + ' upload requests for ' + confirmedCount + ' pictures');
  assert.equal(new Set(reqs.map((r) => r.request_id)).size, reqs.length, 'every request is a new one, never a repeat');
}

test('happy path: three pictures added, recorded and saved after each, the list read again at the end', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    assert.equal(batch.count, 3);
    assert.equal(batch.estimatedBytes, 3 * 4500000);
    assert.equal(batch.approxMB, 14);
    assert.equal(batch.maybeOnTvCount, 0);
    assert.ok(Object.isFrozen(batch.items) && Object.isFrozen(batch.items[0]));
    assert.equal(batch.isConfirmed(), false);
    batch.confirm();
    batch.confirm();
    assert.equal(batch.isConfirmed(), true);
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'added', 'added']);
    assert.equal(summary.added, 3);
    assert.equal(summary.notAdded, 0);
    assert.equal(summary.stoppedBecause, null);
    assert.equal(summary.recordProblem, null);
    assert.equal(summary.myPhotosCount, 6);
    assert.equal(summary.line, '3 added.');
    assert.deepEqual(summary.results.map((r) => r.contentId), ['MY_F100', 'MY_F101', 'MY_F102']);
    assert.equal(s.tv.record.uploadRequests.length, 3);
    atMostOnePerItem(s, 3);
    // what arrived on the TV side is exactly what the record says was sent
    const got = s.tls.got.received.map((r) => r.sha256);
    assert.equal(got[0], sha(BYTES[1]), 'a 3840 x 2160 JPEG goes through untouched');
    assert.equal(got[2], sha(BYTES[3]));
    assert.notEqual(got[1], sha(BYTES[2]), 'the other one was fitted on the canvas');
    const entries = s.record.entries();
    assert.deepEqual(entries.map((e) => e.sha256), got);
    assert.ok(entries.every((e) => e.state === 'on-tv' && e.from === 'app'));
    assert.equal(entries[0].sourceUrl, ITEMS[0].fullUrl);
    assert.equal(entries[0].collectionId, 'cleveland-example');
    assert.equal(s.record.itemState(ITEMS[1]), 'on-tv');
    // saved after each picture and once more after the final list read
    assert.equal(s.writes.filter((p) => p.endsWith('frame-art-record.json')).length, 4);
    // the screen got stage words and the final words, in plain text
    const words = s.updates.filter((u) => u.itemId === ITEMS[0].id).map((u) => u.words);
    assert.deepEqual(words, ['Getting the picture', 'Asking the TV for a slot', 'Sending', 'Waiting for the TV', 'Added']);
    assert.ok(s.updates.some((u) => u.itemId === ITEMS[1].id && u.words === 'Fitting it to the screen'));
    assert.ok(s.updates.every((u) => !JSON.stringify(u).includes(KEY) && !JSON.stringify(u).includes(OWN_IP)));
    assert.deepEqual(s.fetch.unmapped, []);
    assert.ok(s.worker.workers.every((w) => w.terminated));
  });
});

test('a TV error stops the batch: the rest are not started', SLOW, async () => {
  await withSetup({ scene: { upload: { perRequest: [{}, { mode: 'error', errorCode: '-11' }] } } }, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'refused-by-tv', 'not-started']);
    assert.equal(summary.results[1].reason, 'My Photos is full');
    assert.ok(s.updates.some((u) => u.words === 'Not added: My Photos is full'));
    assert.ok(s.updates.some((u) => u.words === 'Not started: the batch stopped because the TV refused a picture'));
    assert.match(summary.stoppedBecause, /refused a picture \(My Photos is full\)/);
    assert.equal(s.tv.record.uploadRequests.length, 2);
    assert.equal(summary.line.endsWith('1 added. 1 not added. 1 not started.'), true, summary.line);
  });
});

test('no reply to the request: stopped after exactly one request; the picture cannot have arrived, so it is not added and not recorded', SLOW, async () => {
  await withSetup({ scene: { upload: { mode: 'silent' } } }, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['not-added', 'not-started', 'not-started']);
    assert.equal(s.tv.record.uploadRequests.length, 1, 'never tried again');
    assert.equal(summary.results[0].reason, 'The TV did not answer the request.');
    assert.ok(s.updates.some((u) => u.itemId === ITEMS[0].id && u.words === 'Not added: the TV did not answer the request.'));
    assert.ok(s.updates.some((u) => u.words === 'Not started: the batch stopped because a picture could not be sent'));
    assert.match(summary.line, /^Stopped: a picture could not be sent to the TV\. 1 not added\. 2 not started\.$/);
    assert.ok(!/Check My Photos by hand/.test(summary.line));
    assert.deepEqual(s.record.entries(), [], 'nothing is recorded as possibly added');
    assert.equal(s.record.itemState(ITEMS[0]), 'tickable');
  });
});

test('no confirmation from the TV after the picture went: stopped after the second picture, recorded as unconfirmed, the row gives the reason', SLOW, async () => {
  await withSetup({ scene: { upload: { perRequest: [{}, { imageAdded: false, completion: false }] } } }, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'sent-not-confirmed', 'not-started']);
    assert.equal(s.tv.record.uploadRequests.length, 2);
    assert.match(summary.results[1].reason, /did not confirm the picture/);
    assert.ok(s.updates.some((u) => u.itemId === ITEMS[1].id && u.words === 'Maybe added: the TV did not confirm the picture. Check My Photos by hand.'));
    assert.match(summary.line, /^Stopped: the TV did not confirm one picture\. Check My Photos by hand\./);
    const e = s.record.entries();
    assert.equal(e.length, 2);
    assert.equal(e[1].state, 'unconfirmed');
    assert.equal(e[1].contentId, null);
    assert.equal(s.record.itemState(ITEMS[1]), 'maybe-on-tv');
  });
});

test('the transfer dropping half way stops the batch after that one picture; a short send is not added and not recorded', SLOW, async () => {
  await withSetup({ tls: { dropAfterHalf: true } }, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.equal(summary.results[0].state, 'not-added');
    assert.match(s.updates.filter((u) => u.itemId === ITEMS[0].id).pop().words, /^Not added: the picture could not be sent in full/);
    assert.deepEqual(states(summary).slice(1), ['not-started', 'not-started']);
    assert.equal(s.tv.record.uploadRequests.length, 1);
    assert.deepEqual(s.record.entries(), []);
  });
});

test('a download failure is not sent and the batch goes on', SLOW, async () => {
  await withSetup({ routes: { [ITEMS[1].fullUrl]: { status: 404, body: 'gone' } } }, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'failed-before-sending', 'added']);
    assert.equal(summary.results[1].reason, 'The website answered with error 404');
    assert.ok(s.updates.some((u) => u.words === 'Not sent: The website answered with error 404'));
    assert.equal(s.tv.record.uploadRequests.length, 2);
    assert.equal(summary.line, '2 added. 1 not sent.');
  });
});

test('a picture already on the TV (same SHA-256 in the record) is skipped without a request', SLOW, async () => {
  await withSetup({}, async (s) => {
    s.record.add({ sha256: sha(BYTES[1]), contentId: 'MY_F0001', sourceUrl: null, title: 'Sent from the Mac', bytes: BYTES[1].length, state: 'on-tv' });
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['skipped-already-on-tv', 'added', 'added']);
    assert.ok(s.updates.some((u) => u.words === 'Not sent: already on the TV'));
    assert.equal(s.tv.record.uploadRequests.length, 2);
  });
});

test('not enough room in My Photos: nothing is sent, every picture is not started', SLOW, async () => {
  for (const fs of [{ availableBytes: 1000000 }, { availableBytes: 9e12, systemLow: true }]) {
    await withSetup({ scene: { freeSpace: fs } }, async (s) => {
      const batch = FrameBatch.create(ITEMS, s.deps);
      batch.confirm();
      const summary = await batch.run(s.onUpdate);
      assert.deepEqual(states(summary), ['not-started', 'not-started', 'not-started']);
      assert.ok(summary.results.every((r) => r.reason === 'My Photos does not have enough room'));
      assert.equal(s.tv.record.uploadRequests.length, 0);
      assert.equal(s.fetch.calls.length, 0, 'nothing was even downloaded');
    });
  }
  // free space not known on this TV: never blocks
  await withSetup({ scene: { freeSpace: { mode: 'missing' } } }, async (s) => {
    const batch = FrameBatch.create(ITEMS.slice(0, 1), s.deps);
    batch.confirm();
    assert.deepEqual(states(await batch.run()), ['added']);
  });
});

test('not confirmed: run refuses and sends nothing; a batch runs only once', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    await assert.rejects(batch.run(s.onUpdate), (e) => e.code === 'not-confirmed');
    assert.equal(s.tv.record.uploadRequests.length, 0);
    assert.equal(s.fetch.calls.length, 0);
    batch.confirm();
    const first = batch.run();
    await assert.rejects(batch.run(), (e) => e.code === 'already-run');
    await first;
    await assert.rejects(batch.run(), (e) => e.code === 'already-run');
    assert.equal(s.tv.record.uploadRequests.length, 3);
    atMostOnePerItem(s, 3);
  });
});

test('Back during Progress stops after the current picture', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run((u) => {
      s.updates.push(u);
      if (u.itemId === ITEMS[0].id && u.stage === 'sending') { batch.stopAfterCurrent(); }
    });
    assert.deepEqual(states(summary), ['added', 'not-started', 'not-started']);
    assert.ok(s.updates.some((u) => u.words === 'Not started: you stopped the batch'));
    assert.equal(summary.stoppedBecause, 'Stopped after you pressed Back.');
    assert.equal(s.tv.record.uploadRequests.length, 1);
  });
});

test('a TV link that closed before the run: nothing is sent, each picture says why', SLOW, async () => {
  await withSetup({}, async (s) => {
    s.session.close();
    await new Promise((r) => setTimeout(r, 50));
    const batch = FrameBatch.create(ITEMS.slice(0, 2), s.deps);
    batch.confirm();
    const summary = await batch.run();
    assert.deepEqual(states(summary), ['failed-before-sending', 'failed-before-sending']);
    assert.match(summary.results[0].reason, /TV link is not open/);
    assert.equal(s.tv.record.uploadRequests.length, 0);
    assert.equal(summary.myPhotosCount, null);
  });
});

test('a record that cannot be saved is said on the Progress line', SLOW, async () => {
  await withSetup({}, async (s) => {
    s.store.write = () => { throw new Error('made-up disk failure'); };
    const batch = FrameBatch.create(ITEMS.slice(0, 1), s.deps);
    batch.confirm();
    const summary = await batch.run();
    assert.deepEqual(states(summary), ['added']);
    assert.match(summary.recordProblem, /could not save/);
    assert.equal(summary.line, '1 added. The app could not save its record of this.');
  });
});

test('create: empty, more than 20 and duplicate batches are refused; maybe-on-TV pictures are counted', () => {
  const record = { itemState: (it) => (it.id === 'c/2' ? 'maybe-on-tv' : 'tickable') };
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: 'c/' + i, title: 'T' + i, fullUrl: BASE + i + '/print.jpg' }));
  const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
  assert.equal(codeOf(() => FrameBatch.create([], { record })), 'batch-empty');
  assert.equal(codeOf(() => FrameBatch.create(null, { record })), 'batch-empty');
  assert.equal(codeOf(() => FrameBatch.create(mk(21), { record })), 'batch-too-big');
  assert.equal(codeOf(() => FrameBatch.create(mk(2).concat(mk(1)), { record })), 'batch-duplicate');
  const b = FrameBatch.create(mk(20), { record });
  assert.equal(b.count, 20);
  assert.equal(b.maybeOnTvCount, 1);
  assert.equal(b.approxMB, 90);
  const exact = FrameBatch.create([{ id: 'c/x', fullUrl: BASE + '9/print.jpg', fullWidth: 3840, fullHeight: 2160, fullBytes: 3100000 }], { record });
  assert.equal(exact.estimatedBytes, 3100000);
  assert.equal(exact.approxMB, 4);
});

test('words: every final state has plain words', () => {
  assert.deepEqual([...FrameBatch.STATES], ['added', 'skipped-already-on-tv', 'failed-before-sending', 'refused-by-tv', 'not-added', 'sent-not-confirmed', 'not-started']);
  assert.equal(FrameBatch.wordsFor('added'), 'Added');
  assert.equal(FrameBatch.wordsFor('failed-before-sending', 'the download failed'), 'Not sent: the download failed');
  assert.equal(FrameBatch.wordsFor('refused-by-tv', 'My Photos is full'), 'Not added: My Photos is full');
  assert.equal(FrameBatch.wordsFor('not-started', 'you stopped the batch'), 'Not started: you stopped the batch');
  // an unclear row shows its real reason, made safe for the screen
  assert.equal(FrameBatch.wordsFor('sent-not-confirmed', 'The upload helper did not finish in time. Check My Photos by hand.'),
    'Maybe added: the upload helper did not finish in time. Check My Photos by hand.');
  assert.equal(FrameBatch.wordsFor('sent-not-confirmed', 'TV link closed. Check My Photos by hand.'), 'Maybe added: TV link closed. Check My Photos by hand.');
  assert.equal(FrameBatch.wordsFor('sent-not-confirmed', null), 'Maybe added: the TV did not confirm. Check My Photos by hand.');
  const leaky = FrameBatch.wordsFor('sent-not-confirmed', 'Failed at 192.0.2.40 for MY_F0001 (0b6f1c1e-1d2a-4c55-9a0e-2a7c0e4b9d11). Check My Photos by hand.');
  assert.ok(!/192\.0\.2\.40|MY_F0001|0b6f1c1e/.test(leaky), leaky);
  assert.equal(FrameBatch.wordsFor('not-added', 'The TV did not answer the request.'), 'Not added: the TV did not answer the request.');
  assert.ok(Object.isFrozen(FrameBatch.WORDS) && Object.isFrozen(FrameBatch.WORDS.stages));
  assert.equal(FrameBatch.WORDS.stages.asking, 'Asking the TV for a slot');
});

test('something unexpected after the request went counts as unclear and stops; before it, as not sent', async () => {
  const ArtLink = require('../app/js/artlink.js');
  const UPLOAD = ['send', '_image'].join('');
  const who = ArtLink.sortClients({ data: { id: 'me', clients: [{ id: 'me', isHost: true }, { id: 'tv', isHost: true }] } });
  const routes = {};
  ITEMS.forEach((it, i) => { routes[it.fullUrl] = { body: BYTES[i + 1] }; });
  for (const after of [true, false]) {
    const sent = [];
    const socket = { readyState: 1, send: (x) => sent.push(x) };
    const session = {
      isOpen: () => false,
      freeSpace: async () => null,
      uploadOne: (p, latch) => {
        if (after) {
          const id = ArtLink.newRequestId();
          ArtLink.sendArtWrite(socket, UPLOAD, ArtLink.uploadFields(p.byteLength, id), id, 'tv', who, latch, p.itemId);
        }
        throw new Error('made-up failure');
      }
    };
    const net = FrameNet.create({ fetch: createFakeFetch(routes), setTimeout, clearTimeout });
    const record = await FrameRecord.load(FrameRecord.memoryStore(), null);
    const batch = FrameBatch.create([ITEMS[0], ITEMS[2]], { session, net, record, canvas: createFakeCanvas(), setTimeout, clearTimeout, limits: { pauseBetweenUploadsMs: 1 } });
    batch.confirm();
    const summary = await batch.run();
    if (after) {
      assert.deepEqual(states(summary), ['sent-not-confirmed', 'not-started']);
      assert.equal(summary.results[0].reason, 'Something went wrong after sending. Check My Photos by hand.');
      assert.match(summary.line, /Check My Photos by hand/);
      assert.equal(sent.length, 1);
    } else {
      assert.deepEqual(states(summary), ['failed-before-sending', 'failed-before-sending']);
      assert.equal(sent.length, 0);
    }
  }
});

// ---------------------------------------------------------------- 1.1.0: the batch on its own short link

test('run(onUpdate, session) uses the link it is given (no session in deps); the summary carries the free space read at the end', SLOW, async () => {
  await withSetup({ scene: { freeSpace: { availableBytes: 1900000000 } } }, async (s) => {
    const deps = Object.assign({}, s.deps);
    delete deps.session;
    const batch = FrameBatch.create(ITEMS.slice(0, 2), deps);
    batch.confirm();
    const freeReads = () => s.tv.record.requests.filter((r) => r.request === 'get_myphoto_available_memory').length;
    assert.equal(freeReads(), 0);
    const summary = await batch.run(s.onUpdate, s.session);
    assert.deepEqual(states(summary), ['added', 'added']);
    assert.equal(freeReads(), 2, 'one before the pictures, one after');
    assert.equal(summary.freeBytes, 1900000000);
    assert.equal(summary.myPhotosCount, 5);
    assert.equal(s.tv.record.uploadRequests.length, 2);
  });
  // a link that closed: the final reads are skipped
  await withSetup({}, async (s) => {
    await s.session.close();
    const batch = FrameBatch.create(ITEMS.slice(0, 1), s.deps);
    batch.confirm();
    const summary = await batch.run();
    assert.equal(summary.freeBytes, null);
    assert.equal(summary.myPhotosCount, null);
  });
});

test('isSending() is true only while a picture is with the TV', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS.slice(0, 2), s.deps);
    batch.confirm();
    const seen = [];
    assert.equal(batch.isSending(), false);
    const summary = await batch.run((u) => {
      if (u.stage === 'downloading' || u.stage === 'sending' || u.stage === 'waiting' || u.state === 'added') {
        seen.push((u.stage || u.state) + ':' + batch.isSending());
      }
    });
    assert.deepEqual(states(summary), ['added', 'added']);
    assert.ok(seen.includes('sending:true'), seen.join(' '));
    assert.ok(seen.includes('waiting:true'), seen.join(' '));
    assert.ok(seen.includes('downloading:false'), 'not while the picture is fetched: ' + seen.join(' '));
    assert.equal(batch.isSending(), false, 'false after run settles');
  });
});

test('stopAfterCurrent(\'hidden\'): the picture being sent finishes, the rest say the app was hidden', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run((u) => {
      s.updates.push(u);
      if (u.itemId === ITEMS[0].id && u.stage === 'sending') { batch.stopAfterCurrent('hidden'); }
    });
    assert.deepEqual(states(summary), ['added', 'not-started', 'not-started']);
    assert.ok(s.updates.some((u) => u.words === 'Not started: the app was hidden'));
    assert.equal(summary.stoppedBecause, 'Stopped because the app was hidden.');
    assert.match(summary.line, /^Stopped because the app was hidden\. 1 added\. 2 not started\.$/);
    assert.equal(s.tv.record.uploadRequests.length, 1);
  });
});

test('stopAfterCurrent(\'hidden\') during a picture: no final read after it, so the link can close at once', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run((u) => {
      if (u.itemId === ITEMS[0].id && u.stage === 'sending') { batch.stopAfterCurrent('hidden'); }
    });
    assert.deepEqual(states(summary), ['added', 'not-started', 'not-started']);
    const names = s.tv.record.requests.map((r) => r.request);
    const after = names.slice(names.indexOf(['send', '_image'].join('')) + 1);
    assert.deepEqual(after.filter((n) => n === 'get_content_list' || n === 'get_myphoto_available_memory'), [], 'no read after the stop: ' + names.join(' '));
    assert.equal(summary.myPhotosCount, null);
    assert.equal(summary.freeBytes, null);
    assert.equal(summary.finalReadError, null);
  });
  // Back first, then hidden: the latch keeps the Back reason, and still no final read
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run((u) => {
      if (u.itemId === ITEMS[0].id && u.stage === 'sending') { batch.stopAfterCurrent(); batch.stopAfterCurrent('hidden'); }
    });
    assert.equal(summary.stoppedBecause, 'Stopped after you pressed Back.');
    const names = s.tv.record.requests.map((r) => r.request);
    assert.equal(names.filter((n) => n === 'get_content_list').length, 0, names.join(' '));
  });
});

test('a batch stopped before it ran makes no free-space read for its pictures and starts nothing', SLOW, async () => {
  await withSetup({}, async (s) => {
    const batch = FrameBatch.create(ITEMS.slice(0, 2), s.deps);
    batch.confirm();
    batch.stopAfterCurrent();
    const before = s.tv.record.requests.length;
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['not-started', 'not-started']);
    assert.equal(batch.hasSent(), false);
    // only the final reads for Home (Back keeps them); no free-space read for the pictures first
    assert.deepEqual(s.tv.record.requests.slice(before).map((r) => r.request), ['get_content_list', 'get_myphoto_available_memory']);
    assert.equal(s.tv.record.uploadRequests.length, 0);
  });
});

test('a fault in the final reads never loses the results of the pictures already added', SLOW, async () => {
  await withSetup({}, async (s) => {
    const rec = new Proxy(s.record, {
      get: (t, k) => (k === 'reconcile' ? () => { throw new Error('made-up fault in the final read'); } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]))
    });
    const batch = FrameBatch.create(ITEMS.slice(0, 2), Object.assign({}, s.deps, { record: rec }));
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'added']);
    assert.equal(batch.hasSent(), true);
    assert.equal(summary.myPhotosCount, null, 'no figures from a read that went wrong');
    assert.equal(summary.line, '2 added.');
  });
});

test('the final list read finds the link closed by the TV: the summary says so for Home', SLOW, async () => {
  const ref = { sent: false };
  const scene = {
    onFrame: (conn, text) => {
      if (text.includes(['send', '_image'].join(''))) { ref.sent = true; }
      if (ref.sent && text.includes('get_content_list')) { conn.close(1001); }
    }
  };
  await withSetup({ scene }, async (s) => {
    const batch = FrameBatch.create(ITEMS.slice(0, 1), s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added']);
    assert.equal(summary.myPhotosCount, null);
    assert.ok(summary.finalReadError, 'a final read error');
    assert.equal(summary.finalReadError.code, 'closed');
  });
});

// ---------------------------------------------------------------- 1.1.1: big files

const MiB = 1048576;

// A made-up 3840 x 2160 JPEG header with a quick filler, exactly totalBytes long.
function bigTvJpeg(totalBytes, tag) {
  const head = Buffer.from(jpegBytes({ width: 3840, height: 2160, fill: 0 }));
  const start = head.subarray(0, head.length - 2);
  const pattern = Buffer.from(Array.from({ length: 241 }, (_, i) => (i * 5 + tag) % 255));
  return new Uint8Array(Buffer.concat([start, Buffer.alloc(totalBytes - start.length - 2, pattern), Buffer.from([0xff, 0xd9])]));
}

test('a 17 MiB 3840 x 2160 original is re-fitted and the re-fitted bytes are what reach the TV; a 33 MiB file is not sent, in plain words', SLOW, async () => {
  const original = bigTvJpeg(17 * MiB, 1);
  const routes = {
    [ITEMS[0].fullUrl]: { body: original },
    [ITEMS[1].fullUrl]: { headers: { 'content-length': String(33 * MiB) }, body: BYTES[2] }
  };
  await withSetup({ routes }, async (s) => {
    const made = [];
    const render = s.canvas.render;
    s.canvas.render = (image, plan, opts) => render(image, plan, opts).then((buf) => { made.push({ plan, bytes: Buffer.from(new Uint8Array(buf).slice()) }); return buf; });
    const batch = FrameBatch.create(ITEMS, s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['added', 'failed-before-sending', 'added']);
    assert.equal(made.length, 1, 'only the big original is drawn (the 33 MiB one is never opened)');
    assert.equal(made[0].plan.kind, 'refit');
    const mine = s.updates.filter((u) => u.itemId === ITEMS[0].id).map((u) => u.words);
    assert.ok(mine.includes('Fitting it to the screen'), 'the fitting stage is shown');
    const got = s.tls.got.received.map((r) => r.sha256);
    assert.equal(got.length, 2);
    assert.equal(got[0], sha(made[0].bytes), 'the re-fitted bytes were sent');
    assert.notEqual(got[0], sha(original), 'never the original');
    assert.equal(got[1], sha(BYTES[3]));
    assert.equal(s.record.entries()[0].sha256, sha(made[0].bytes));
    assert.equal(summary.results[1].reason, 'The picture\'s file is bigger than the app takes (32 MB)');
    assert.ok(s.updates.some((u) => u.itemId === ITEMS[1].id && u.words === 'Not sent: The picture\'s file is bigger than the app takes (32 MB)'));
    assert.equal(s.tv.record.uploadRequests.length, 2);
    atMostOnePerItem(s, 3);
  });
});

test('a re-fitted original still over 16 MiB is not sent: no upload request, plain words', SLOW, async () => {
  await withSetup({ routes: { [ITEMS[0].fullUrl]: { body: bigTvJpeg(17 * MiB, 2) } } }, async (s) => {
    s.deps.canvas = createFakeCanvas({ renderFill: 16 * MiB });
    const batch = FrameBatch.create(ITEMS.slice(0, 1), s.deps);
    batch.confirm();
    const summary = await batch.run(s.onUpdate);
    assert.deepEqual(states(summary), ['failed-before-sending']);
    assert.equal(summary.results[0].reason, 'The picture is still too big to send after fitting it to the screen (more than 16 MB)');
    assert.equal(s.tv.record.uploadRequests.length, 0, 'nothing was sent');
    assert.equal(s.tls.got.received.length, 0);
    assert.deepEqual(s.record.entries(), []);
    assert.equal(s.deps.canvas.log.live, 0);
  });
});
