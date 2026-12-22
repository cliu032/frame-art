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
const FrameConfig = require('../app/js/config.js');
const FAST = { artOpenMs: 2000, artConnectMs: 2000, readyGraceMs: 30, artReadMs: 300, artListMs: 300 };
const PREVIEW = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_web.jpg';
const UPLOAD = ['send', '_image'].join('');

const INDEX = { format: 'frame-art-index', version: 1, collections: [
  { id: 'cleveland-example', kind: 'list', title: 'Example Painter', subtitle: 'Cleveland', file: 'cleveland-example.json' },
  { id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter', subtitle: 'Frame Crop, read live', artist: 'example-painter' }
] };

function fakeSources(opts = {}) {
  const opened = [];
  const linksOpenAtLists = [];
  return {
    opened,
    linksOpenAtLists,
    loadIndex: async () => {
      if (opts.tv) { linksOpenAtLists.push(opts.tv.record.openNow()); }
      let index = opts.noCrop ? Object.assign({}, INDEX, { collections: INDEX.collections.filter((c) => c.kind !== 'framecrop') }) : INDEX;
      if (opts.onlyAllArtists) {
        index = Object.assign({}, INDEX, { collections: INDEX.collections.filter((c) => c.kind !== 'framecrop').concat([
          { id: 'framecrop-all-artists', kind: 'framecrop-artists', title: 'Frame Crop: all artists', subtitle: 'Read live' }]) });
      }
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

// Check connection's own short link, as main.js gives it: a keeper on the fake TV.
function linkFor(tv) {
  const keeper = FrameArtService.keeper({
    open: (control) => FrameArtService.connect({ WebSocket, setTimeout, clearTimeout, url: tv.artUrl(), timeouts: FAST, ownIp: OWN_IP, startWorker: () => null, control })
  });
  return { keeper, withLink: (work) => keeper.use('check', work) };
}

async function runWith(tv, extra = {}) {
  const fetch = createFakeFetch({ [PREVIEW]: { body: new Uint8Array(20480) } });
  const net = FrameNet.create({ fetch, setTimeout, clearTimeout });
  const store = FrameRecord.memoryStore();
  const record = await FrameRecord.load(store, null);
  const seen = [];
  const rows = await FrameChecks.run(Object.assign({
    withLink: linkFor(tv).withLink,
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
    const sources = fakeSources({ tv });
    const { rows, seen, fetch } = await runWith(tv, { sources });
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
    // one short link, closed with 1000 before the rows after it ran
    assert.equal(tv.artConnections().length, 1);
    assert.equal(tv.artConnections()[0].clientCloseCode, 1000);
    assert.equal(tv.artConnections()[0].ending, 'client');
    assert.deepEqual(sources.linksOpenAtLists, [0], 'no link open when the lists row ran');
    assert.ok(rows.every((r) => r.advice === undefined), 'no advice when all is well');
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

test('with only Frame Crop: all artists in the lists, the Frame Crop row says when it is read, and nothing is asked of that website', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    const sources = fakeSources({ onlyAllArtists: true });
    const { rows, fetch } = await runWith(tv, { sources });
    const row = rows.find((r) => r.id === 'frame-crop');
    assert.equal(row.status, 'info');
    assert.equal(row.detail, 'Read only when you open that collection.');
    assert.deepEqual(sources.opened, ['list'], 'the all-artists entry is never opened by the checks');
    assert.ok(fetch.calls.every((c) => !String(c.url || c).includes('framecrop')), 'no request to the Frame Crop website');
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

test('the link rows use one short link: one connection, closed with 1000 before the other rows', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    const sources = fakeSources({ tv });
    const { rows } = await runWith(tv, { sources });
    assert.equal(rows[0].status, 'pass');
    assert.equal(tv.artConnections().length, 1);
    const c = tv.artConnections()[0];
    assert.equal(c.clientCloseCode, 1000);
    assert.equal(c.ending, 'client');
    assert.deepEqual(sources.linksOpenAtLists, [0]);
    assert.equal(tv.record.maxOpen, 1);
    // no withLink at all: the link rows say so, the others still run
    const none = await runWith(tv, { withLink: undefined });
    const by = Object.fromEntries(none.rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].detail, 'Not checked here.');
    assert.equal(by['art-api'].detail, 'Not checked: no TV link.');
    assert.equal(by['free-space'].status, 'info');
    assert.equal(none.rows.length, 10);
  } finally {
    await tv.stop();
  }
});

test('the art service not answering: only this app listed, or a silent list; the rows say so with what to do', { timeout: 20000 }, async () => {
  const tv = createFakeTv({ art: { clients: [{ id: 'fake-host-2', isHost: true }] } });
  await tv.start();
  try {
    const { rows } = await runWith(tv);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].status, 'fail');
    assert.equal(by['tv-link'].detail, 'The art service is not answering.');
    assert.equal(by['tv-link'].advice, FrameConfig.TEXTS.noArtService);
    assert.deepEqual([by['art-api'].status, by['art-api'].detail], ['fail', 'Not checked: no TV link.']);
    assert.deepEqual([by['my-photos'].status, by['my-photos'].detail], ['fail', 'Not checked: no TV link.']);
    assert.deepEqual([by['free-space'].status, by['free-space'].detail], ['info', 'Not checked: no TV link.']);
    assert.equal(by.lists.detail, 'Read from GitHub.', 'the other rows still run');
    assert.equal(rows.length, 10);
    noSecrets(rows);
  } finally {
    await tv.stop();
  }
  const silent = createFakeTv({ contentListMode: 'silent' });
  await silent.start();
  try {
    const { rows } = await runWith(silent);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(by['tv-link'].status, 'pass');
    assert.equal(by['my-photos'].status, 'fail');
    assert.equal(by['my-photos'].detail, 'The list could not be read: the art service is not answering.');
    assert.equal(by['my-photos'].advice, FrameConfig.TEXTS.noArtService);
    assert.equal(silent.artConnections()[0].clientCloseCode, 1000);
  } finally {
    await silent.stop();
  }
});

test('the check stopped (the app was hidden): every row appears once, a row already written is kept', { timeout: 20000 }, async () => {
  const tv = createFakeTv({});
  await tv.start();
  try {
    // stopped after the TV link row was written
    const stopped = FrameConfig.frameError('stopped', 'Stopped.');
    const late = await runWith(tv, { withLink: (work) => work({ apiVersion: '6.0.0.0', contentList: () => Promise.reject(stopped), freeSpace: () => Promise.resolve(null) }).then(() => { throw stopped; }) });
    assert.deepEqual(late.rows.map((r) => r.id), FrameChecks.ROWS.map((r) => r.id), 'each id exactly once, in order');
    assert.equal(late.rows[0].status, 'pass');
    assert.equal(late.rows[0].detail, 'The art service answered.');
    // stopped before any row
    const early = await runWith(tv, { withLink: () => Promise.reject(stopped) });
    assert.deepEqual(early.rows.map((r) => r.id), FrameChecks.ROWS.map((r) => r.id));
    assert.equal(early.rows[0].detail, 'Not checked: the app was hidden. Press Enter to check again.');
    assert.equal(early.rows[1].detail, 'Not checked: no TV link.');
  } finally {
    await tv.stop();
  }
});

test('hidden while the link rows read: My Photos and free space say so, never what the closed link gave', { timeout: 20000 }, async () => {
  const HIDDEN = 'Not checked: the app was hidden. Press Enter to check again.';
  const ids = FrameChecks.ROWS.map((r) => r.id);
  const tv = createFakeTv({ contentListDelayMs: 600 });
  await tv.start();
  try {
    // a session whose list read ends 'closed' because the link was closed under it; the job's
    // work still resolves (as the keeper does for a stopped job), so withLink resolves
    const closed = FrameConfig.frameError('closed', 'The TV link closed.');
    let freeReads = 0;
    let reads = null;
    const fake = await runWith(tv, {
      wasStopped: () => true,
      withLink: (work) => work({
        apiVersion: '6.0.0.0',
        contentList: () => Promise.reject(closed),
        freeSpace: () => { freeReads += 1; return Promise.resolve(null); }
      }).then((r) => { reads = r; return r; })
    });
    assert.deepEqual(fake.rows.map((r) => r.id), ids, 'each id exactly once, in order');
    const by = Object.fromEntries(fake.rows.map((r) => [r.id, r]));
    assert.equal(by['my-photos'].status, 'fail');
    assert.equal(by['my-photos'].detail, HIDDEN);
    assert.equal(by['free-space'].status, 'info');
    assert.equal(by['free-space'].detail, HIDDEN);
    assert.ok(!/could not be read|Not known on this TV/.test(JSON.stringify(fake.rows)), JSON.stringify(fake.rows));
    assert.deepEqual(reads, { list: null, fs: null }, 'no read is passed on');
    assert.equal(freeReads, 0, 'no read on a link that is closing');

    // the same through a real keeper link: hidden (the job stopped) while the list read runs
    const link = linkFor(tv);
    let hidden = false;
    const p = runWith(tv, { wasStopped: () => hidden, withLink: link.withLink });
    const until = async (fn) => { const end = Date.now() + 5000; while (!fn()) { if (Date.now() > end) { throw new Error('waited too long'); } await new Promise((r) => setTimeout(r, 5)); } };
    await until(() => tv.record.requests.some((r) => r.request === 'get_content_list'));
    hidden = true;
    link.keeper.stop('check');
    const real = await p;
    assert.deepEqual(real.rows.map((r) => r.id), ids, 'each id exactly once, in order');
    const rb = Object.fromEntries(real.rows.map((r) => [r.id, r]));
    assert.equal(rb['tv-link'].status, 'pass', 'the row written before the hide is kept');
    assert.equal(rb['my-photos'].detail, HIDDEN);
    assert.equal(rb['free-space'].detail, HIDDEN);
    assert.equal(tv.artConnections()[0].clientCloseCode, 1000);
    // not hidden: the list read's own words, as always (here the list is slower than its time-out)
    const notHidden = await runWith(tv, { wasStopped: () => false });
    assert.equal(Object.fromEntries(notHidden.rows.map((r) => [r.id, r]))['my-photos'].detail, 'The list could not be read: the art service is not answering.');
  } finally {
    await tv.stop();
  }
});

test('safeText removes web addresses, home addresses and ids', () => {
  const home = [10, 0, 0, 3].join('.');
  assert.equal(FrameChecks.safeText('see https://example.com/x?y=1 and ws://127.0.0.1:8001/a at ' + home + ' item MY_F0001', null),
    'see an address and an address at a home network address item (id)');
});
