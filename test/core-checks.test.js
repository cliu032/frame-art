/*
 * app/js/checks.js with fakes: the rows in order with plain words, a TV link that does not work,
 * no write request ever sent, and no address, picture id or key in any row text.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const FrameChecks = require('../app/js/checks.js');
const FrameArtService = require('../app/js/artservice.js');
const FrameNet = require('../app/js/net.js');
const FrameRecord = require('../app/js/record.js');
const { createFakeTv } = require('./helpers/fake-tv.js');
const { createFakeFetch } = require('./helpers/fake-fetch.js');

const OWN_IP = '192.0.2.40';
const FAST = { artOpenMs: 2000, artConnectMs: 2000, readyGraceMs: 30, artReadMs: 300, artListMs: 300 };
const PREVIEW = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_web.jpg';
const UPLOAD = ['send', '_image'].join('');

const INDEX = { format: 'frame-art-index', version: 1, collections: [
  { id: 'cleveland-example', kind: 'list', title: 'Example Painter', subtitle: 'Cleveland', file: 'cleveland-example.json' },
  { id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter', subtitle: 'Frame Crop, read live', artist: 'example-painter' }
] };

function fakeSources(opts = {}) {
  const opened = [];
  return {
    opened,
    loadIndex: async () => {
      const index = opts.noCrop ? Object.assign({}, INDEX, { collections: INDEX.collections.filter((c) => c.kind !== 'framecrop') }) : INDEX;
      return opts.bundled ? { index, from: 'bundled', problem: 'GitHub could not be read' } : { index, from: 'github', problem: null };
    },
    loadCollection: async (entry) => {
      opened.push(entry.kind);
      if (entry.kind === 'list') {
        return { collection: { id: entry.id }, items: [{ id: entry.id + '/cma-1', previewUrl: PREVIEW, fullUrl: PREVIEW.replace('_web', '_print') }], from: 'github', problem: null };
      }
      if (opts.cropEmpty) {
        return { collection: { id: entry.id }, items: [], from: 'live', problem: 'The artist page could not be read (https://art.framecrop.app/artists/example-painter).' };
      }
      return { collection: { id: entry.id }, items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], from: 'live', problem: null };
    }
  };
}

const ENV_OK = { ownIp: OWN_IP, rawSocket: { main: { tizentvwasm: false }, worker: { tizentvwasm: true, socketsManager: true }, workerError: null } };

async function runWith(tv, extra = {}) {
  const fetch = createFakeFetch({ [PREVIEW]: { body: new Uint8Array(20480) } });
  const net = FrameNet.create({ fetch, setTimeout, clearTimeout });
  const store = FrameRecord.memoryStore();
  const record = await FrameRecord.load(store, null);
  const seen = [];
  const rows = await FrameChecks.run(Object.assign({
    connect: () => FrameArtService.connect({ WebSocket, setTimeout, clearTimeout, url: tv.artUrl(), timeouts: FAST, ownIp: OWN_IP, startWorker: () => null }),
    envResult: ENV_OK,
    net,
    record,
    sources: fakeSources(),
    bundled: { index: INDEX, lists: {} },
    recordStore: store
  }, extra), (r) => seen.push(r));
  return { rows, seen, fetch };
}

function noSecrets(rows) {
  const text = JSON.stringify(rows);
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(text.replace(/Version \d+\.\d+\.\d+\.\d+/g, '')), 'no address in ' + text);
  assert.ok(!/MY_F|fake-host|https?:/.test(text), 'no id or web address in ' + text);
}

test('all rows in order, plain words, read-only', { timeout: 20000 }, async () => {
  const tv = createFakeTv({ freeSpace: { availableBytes: 2100000000 } });
  await tv.start();
  try {
    const { rows, seen, fetch } = await runWith(tv);
    assert.deepEqual(rows.map((r) => r.id), ['tv-link', 'art-api', 'my-photos', 'free-space', 'own-address', 'upload-helper', 'record', 'lists', 'museum-pictures', 'frame-crop']);
    assert.deepEqual(seen, rows, 'each row reached the screen as it was done');
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].status, 'pass');
    assert.equal(by['tv-link'].detail, 'The art service answered.');
    assert.equal(by['art-api'].detail, 'Version 6.0.0.0');
    assert.equal(by['my-photos'].detail, '3 pictures in My Photos (4 in all).');
    assert.equal(by['free-space'].detail, 'about 2.1 GB free.');
    assert.equal(by['own-address'].detail, 'Found.');
    assert.equal(by['upload-helper'].status, 'pass');
    assert.equal(by['upload-helper'].detail, 'Ready.');
    assert.equal(by.record.status, 'info');
    assert.match(by.record.detail, /No record file yet/);
    assert.equal(by.lists.detail, 'Read from GitHub.');
    assert.equal(by['museum-pictures'].detail, 'A preview came through (20 KB).');
    assert.equal(by['frame-crop'].status, 'info');
    assert.equal(by['frame-crop'].detail, 'Read only when you open that collection.');
    assert.ok(rows.every((r) => ['pass', 'fail', 'info'].includes(r.status) && typeof r.label === 'string' && r.label.length > 2));
    noSecrets(rows);
    assert.ok(!tv.record.requests.some((r) => r.request === UPLOAD), 'never a write');
    assert.deepEqual([...new Set(tv.record.requests.map((r) => r.request))].sort(), ['api_version', 'get_content_list', 'get_myphoto_available_memory']);
    assert.deepEqual(fetch.unmapped, []);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tv.artConnections()[0].closeFrames, 1, 'the link is closed at the end');
  } finally {
    await tv.stop();
  }
});

test('the TV link down: the TV rows fail plainly, the others still run; nothing secret on screen', { timeout: 20000 }, async () => {
  const tv = createFakeTv({ art: { mode: 'unauthorized' } });
  await tv.start();
  try {
    const { rows } = await runWith(tv, {
      envResult: { ownIp: null, rawSocket: { main: null, worker: null, workerError: 'Worker not available' } },
      sources: fakeSources({ bundled: true, cropEmpty: true })
    });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].status, 'fail');
    assert.equal(by['tv-link'].detail, 'The TV link did not work: The TV refused the link.');
    assert.equal(by['art-api'].detail, 'Not checked: no TV link.');
    assert.equal(by['my-photos'].status, 'fail');
    assert.equal(by['free-space'].status, 'info');
    assert.equal(by['own-address'].status, 'fail');
    assert.equal(by['own-address'].detail, 'Not found. Adding pictures may still work.');
    assert.equal(by['upload-helper'].detail, 'Could not be checked.');
    assert.equal(by.lists.status, 'info');
    assert.match(by.lists.detail, /copy in the app/);
    assert.equal(by['frame-crop'].status, 'info');
    assert.equal(by['frame-crop'].detail, 'Read only when you open that collection.');
    noSecrets(rows);
  } finally {
    await tv.stop();
  }
});

// Review fix: Check connection never reads the Frame Crop website (it is read only when that
// collection is opened), and its words carry no jargon.
test('the Frame Crop row sends nothing; the other rows say what they mean without jargon', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    const sources = fakeSources();
    const { rows, fetch } = await runWith(tv, { sources });
    assert.deepEqual(sources.opened, ['list'], 'only the museum list was opened, never the Frame Crop collection');
    assert.ok(fetch.calls.every((c) => !String(c.url || c).includes('framecrop')), 'no request to the Frame Crop website');
    const text = rows.map((r) => r.detail).join(' ');
    for (const word of ['host client', 'loopback', 'socket extension', 'socket']) {
      assert.ok(!text.includes(word), 'jargon on screen: ' + word + ' in ' + text);
    }
    const noCrop = fakeSources({ noCrop: true });
    const second = await runWith(tv, { sources: noCrop });
    const row = second.rows.find((r) => r.id === 'frame-crop');
    assert.equal(row.status, 'info');
    assert.equal(row.detail, 'No Frame Crop collection in the lists.');
    assert.deepEqual(noCrop.opened, ['list']);
  } finally {
    await tv.stop();
  }
});

test('a step that throws still gives its row; a damaged record file is a failed row', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    const badStore = FrameRecord.memoryStore({ 'documents/frame-art-record.json': 'not json' });
    const record = await FrameRecord.load(badStore, null);
    const { rows } = await runWith(tv, {
      record,
      recordStore: badStore,
      sources: { loadIndex: () => { throw new Error('made-up failure at 192.0.2.40'); } }
    });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by.record.status, 'fail');
    assert.match(by.record.detail, /could not be read/);
    assert.equal(by.lists.status, 'fail');
    assert.equal(by.lists.detail, 'Could not be checked: made-up failure at own address');
    assert.equal(by['museum-pictures'].status, 'info');
    assert.equal(rows.length, 10);
  } finally {
    await tv.stop();
  }
});

test('keepSession leaves a shared session open', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    const shared = await FrameArtService.connect({ WebSocket, setTimeout, clearTimeout, url: tv.artUrl(), timeouts: FAST, ownIp: OWN_IP, startWorker: () => null });
    const { rows } = await runWith(tv, { connect: () => Promise.resolve(shared), keepSession: true });
    assert.equal(rows[0].status, 'pass');
    assert.equal(shared.isOpen(), true);
    shared.close();
  } finally {
    await tv.stop();
  }
});

test('safeText removes web addresses, home addresses and ids', () => {
  const home = [10, 0, 0, 3].join('.');
  assert.equal(FrameChecks.safeText('see https://example.com/x?y=1 and ws://127.0.0.1:8001/a at ' + home + ' item MY_F0001', null),
    'see an address and an address at a home network address item (id)');
});
