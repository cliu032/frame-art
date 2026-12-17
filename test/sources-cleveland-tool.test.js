/*
 * tools/cleveland-list.js with MADE-UP museum answers: the query address, the CC0 and picture
 * checks, the fit choice, the index upsert, and main() against a local fake of the museum API on
 * 127.0.0.1 (paging; non-CC0, missing pictures, foreign hosts, other artists and too-small
 * pictures left out). Files are written to an in-memory map, never to the repository. It never
 * touches the real network.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const FrameConfig = require('../app/js/config.js');
const FrameListFormat = require('../app/js/listformat.js');
const tool = require('../tools/cleveland-list.js');
const bundleLists = require('../tools/bundle-lists.js');
const fx = require('./helpers/sources-fixtures.js');
const { startFakeWeb } = require('./helpers/sources-fake-net.js');

const LISTS = '/made-up/lists';
const OUT = '/made-up/app/js/bundled-lists.js';

test('buildQueryUrl: the v5 address with every asked parameter, and it passes the tool host check', () => {
  const url = tool.buildQueryUrl({ artist: 'Example Painter', type: 'Painting', limit: 50, skip: 100 });
  const u = new URL(url);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.host, fx.API_HOST);
  assert.equal(u.pathname, '/api/artworks/');
  assert.equal(u.searchParams.get('artists'), 'Example Painter');
  assert.equal(u.searchParams.get('cc0'), '1');
  assert.equal(u.searchParams.get('has_image'), '1');
  assert.equal(u.searchParams.get('type'), 'Painting');
  assert.equal(u.searchParams.get('limit'), '50');
  assert.equal(u.searchParams.get('skip'), '100');
  assert.deepEqual(u.searchParams.get('fields').split(','),
    ['id', 'accession_number', 'title', 'creators', 'creation_date', 'images', 'share_license_status', 'creditline']);
  assert.ok(FrameConfig.checkToolUrl(url).ok);
  assert.equal(FrameConfig.checkUrl(url, 'picture').ok, false, 'the TV app may never call the API');
  const d = new URL(tool.buildQueryUrl({ artist: 'Paul Cézanne' }));
  assert.equal(d.searchParams.get('artists'), 'Paul Cézanne');
  assert.equal(d.searchParams.get('type'), 'Painting');
  assert.equal(d.searchParams.get('limit'), '100');
  assert.equal(d.searchParams.get('skip'), '0');
  assert.throws(() => tool.buildQueryUrl({ artist: '  ' }));
});

test('itemsFromApi: keeps CC0 works by the artist with web and print JPEGs on the picture host', () => {
  const skipped = [];
  const items = tool.itemsFromApi({ data: fx.apiRecords() }, { artist: 'Example Painter', id: 'cleveland-example', onSkip: (l) => skipped.push(l) });
  assert.deepEqual(items.map((i) => i.id), ['cma-900001', 'cma-900002', 'cma-900005', 'cma-900009']);
  assert.equal(skipped.length, 6);
  for (const [n, re] of [[3, /not CC0/], [4, /no web and print/], [6, /not JPEGs on the museum picture host/],
    [7, /not JPEGs on the museum picture host/], [8, /not by Example Painter/], [10, /too small/]]) {
    assert.ok(skipped.some((l) => l.indexOf('cma-90000' + n) === 0 || l.indexOf('cma-9000' + n) === 0) && skipped.some((l) => re.test(l)), 'record ' + n);
  }
  const first = items[0];
  assert.deepEqual(first, {
    id: 'cma-900001',
    title: 'A Made-Up Field 1',
    artist: 'Example Painter',
    date: '1861',
    credit: 'Cleveland Museum of Art, Made-up Fund 1',
    licence: 'CC0',
    previewUrl: fx.museum('0000.001/0000.001_web.jpg'),
    fullUrl: fx.museum('0000.001/0000.001_print.jpg'),
    fullWidth: 3400,
    fullHeight: 2550,
    fullBytes: 2900000,
    fit: 'border'
  });
  assert.equal(items[1].fit, 'crop', '3400 x 1913 is within 1% of 16:9');
  assert.equal(items[2].fit, 'border', 'tall');
  assert.equal(items[3].title, 'A Made-Up Bridge', 'white space tidied');
});

test('itemsFromApi: the artist filter ignores accents and case; no artist keeps any creator', () => {
  const rec = fx.record(1, { creator: 'EXAMPLE PÁINTER (Nowhere)' });
  assert.equal(tool.itemsFromApi({ data: [rec] }, { artist: 'example painter' }).length, 1);
  const other = fx.record(2, { creator: 'Someone Else (Nowhere)' });
  const any = tool.itemsFromApi({ data: [other] }, {});
  assert.equal(any.length, 1);
  assert.equal(any[0].artist, 'Someone Else');
});

test('itemsFromApi: records without ids, duplicates and empty answers', () => {
  const a = fx.record(1);
  assert.deepEqual(tool.itemsFromApi({ data: [{ title: 'x' }, null] }, {}), []);
  assert.equal(tool.itemsFromApi({ data: [a, a] }, {}).length, 1);
  assert.deepEqual(tool.itemsFromApi(null, {}), []);
  assert.deepEqual(tool.itemsFromApi({ data: 'x' }, {}), []);
});

test('fit choice: crop only within 1% of 16:9, border otherwise', () => {
  assert.equal(tool.fitFor(3840, 2160), 'crop');
  assert.equal(tool.fitFor(3400, 1913), 'crop');
  assert.equal(tool.fitFor(3400, 1930), 'crop');
  assert.equal(tool.fitFor(3400, 1950), 'border');
  assert.equal(tool.fitFor(3400, 2550), 'border');
  assert.equal(tool.fitFor(2550, 3400), 'border');
  assert.equal(tool.fitFor(3400, 1700), 'border');
});

test('creator names lose the bracketed note', () => {
  assert.equal(tool.creatorName('Example Painter (Nowhere, 1840–1926)'), 'Example Painter');
  assert.equal(tool.creatorName('Plain Name'), 'Plain Name');
  assert.equal(tool.creatorName(null), null);
});

test('listFromItems makes a valid list', () => {
  const items = tool.itemsFromApi({ data: fx.apiRecords() }, { artist: 'Example Painter' });
  const list = tool.listFromItems({ id: 'cleveland-example', title: 'Example Painter', madeAt: '2026-12-17' }, items);
  assert.equal(list.format, 'frame-art-list');
  assert.equal(list.version, 1);
  assert.equal(list.licence, 'CC0');
  assert.equal(list.madeBy, 'tools/cleveland-list.js');
  const r = FrameListFormat.validateList(list, 'cleveland-example');
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
});

test('upsertIndex: replaces by id, or adds after the last museum list', () => {
  const fresh = tool.upsertIndex(null, { id: 'a', kind: 'list', title: 'A', subtitle: '', file: 'a.json' });
  assert.deepEqual(fresh.collections.map((c) => c.id), ['a']);
  assert.equal(fresh.format, 'frame-art-index');
  const ix = fx.index();
  const added = tool.upsertIndex(ix, { id: 'cleveland-new', kind: 'list', title: 'New', subtitle: '', file: 'cleveland-new.json', count: 4 });
  assert.deepEqual(added.collections.map((c) => c.id), ['cleveland-example', 'cleveland-new', 'framecrop-example-painter']);
  const replaced = tool.upsertIndex(added, { id: 'cleveland-example', kind: 'list', title: 'Changed', subtitle: '', file: 'cleveland-example.json', count: 9 });
  assert.deepEqual(replaced.collections.map((c) => c.id), ['cleveland-example', 'cleveland-new', 'framecrop-example-painter']);
  assert.equal(replaced.collections[0].title, 'Changed');
  assert.equal(ix.collections.length, 2, 'the input is not changed');
  const onlyFc = { format: 'frame-art-index', version: 1, collections: [fx.index().collections[1]] };
  assert.deepEqual(tool.upsertIndex(onlyFc, { id: 'x', kind: 'list', title: 'X', subtitle: '', file: 'x.json' }).collections.map((c) => c.id),
    ['x', 'framecrop-example-painter']);
});

test('parseArgs: the options and their refusals', () => {
  const a = tool.parseArgs(['--artist', 'Example Painter', '--id', 'cleveland-example']);
  assert.equal(a.title, 'Example Painter');
  assert.equal(a.type, 'Painting');
  assert.equal(a.limit, 100);
  assert.equal(a.min, 3);
  assert.throws(() => tool.parseArgs(['--id', 'x']), /--artist/);
  assert.throws(() => tool.parseArgs(['--artist', 'A', '--id', 'Bad Id']), /--id/);
  assert.throws(() => tool.parseArgs(['--artist', 'A', '--id', 'a', '--limit', '0']), /--limit/);
  assert.throws(() => tool.parseArgs(['--artist', 'A', '--id', 'a', '--colour', 'x']), /Unknown option/);
});

// ---------------------------------------------------------------- main() against a local fake API

function memoryFiles(initial) {
  const files = new Map(Object.entries(initial || {}));
  return {
    files,
    readFile(p) {
      if (!files.has(p)) {
        const e = new Error('no such file ' + p);
        e.code = 'ENOENT';
        throw e;
      }
      return files.get(p);
    },
    writeFile(p, text) {
      files.set(p, text);
    }
  };
}

function fakeApi(web, records) {
  const queries = [];
  web.set('https://' + fx.API_HOST + '/api/artworks/', (req) => {
    const q = req.query;
    queries.push(Object.fromEntries(q.entries()));
    const skip = Number(q.get('skip') || 0);
    const limit = Number(q.get('limit') || 1000);
    return { body: { info: { total: records.length, parameters: {} }, data: records.slice(skip, skip + limit) } };
  });
  return queries;
}

function toolFetch(web, seen) {
  return async (url, init) => {
    seen.push(url);
    assert.ok(FrameConfig.checkToolUrl(url).ok, 'the tool asks only the museum API address');
    assert.equal(init.redirect, 'error');
    return fetch(web.toLocal(url), init);
  };
}

test('main: pages through the fake API, writes the list, the index and the bundle', async () => {
  const web = await startFakeWeb();
  try {
    const queries = fakeApi(web, fx.apiRecords());
    const seen = [];
    const mem = memoryFiles({
      [path.join(LISTS, 'index.json')]: JSON.stringify(fx.index()),
      [path.join(LISTS, 'cleveland-example.json')]: JSON.stringify(fx.list())
    });
    const log = [];
    const code = await tool.main(['--artist', 'Example Painter', '--id', 'cleveland-made-up', '--title', 'Example Painter', '--limit', '3'], {
      fetch: toolFetch(web, seen),
      readFile: mem.readFile,
      writeFile: mem.writeFile,
      now: () => new Date('2026-12-17T10:00:00Z'),
      log: (l) => log.push(l),
      listsDir: LISTS,
      outFile: OUT
    });
    assert.equal(code, 0, log.join('\n'));
    assert.equal(seen.length, 4, 'ten records at three a page');
    assert.deepEqual(queries.map((q) => q.skip), ['0', '3', '6', '9']);
    assert.ok(queries.every((q) => q.cc0 === '1' && q.has_image === '1' && q.type === 'Painting' && q.artists === 'Example Painter'));
    const list = JSON.parse(mem.files.get(path.join(LISTS, 'cleveland-made-up.json')));
    assert.deepEqual(list.items.map((i) => i.id), ['cma-900001', 'cma-900002', 'cma-900005', 'cma-900009']);
    assert.equal(list.madeAt, '2026-12-17');
    assert.equal(list.source, 'Cleveland Museum of Art Open Access');
    const ix = JSON.parse(mem.files.get(path.join(LISTS, 'index.json')));
    assert.deepEqual(ix.collections.map((c) => c.id), ['cleveland-example', 'cleveland-made-up', 'framecrop-example-painter']);
    assert.deepEqual(ix.collections[1], {
      id: 'cleveland-made-up', kind: 'list', title: 'Example Painter', subtitle: 'Cleveland Museum of Art',
      file: 'cleveland-made-up.json', count: 4
    });
    const text = mem.files.get(OUT);
    assert.ok(text, 'the bundle was written');
    const b = bundleLists.readBundle({ readFile: mem.readFile, listsDir: LISTS });
    assert.equal(text, bundleLists.bundleText(b.index, b.lists));
    assert.deepEqual(Object.keys(b.lists).sort(), ['cleveland-example.json', 'cleveland-made-up.json']);
  } finally {
    await web.close();
  }
});

test('main: fewer than three usable works writes nothing and says so', async () => {
  const web = await startFakeWeb();
  try {
    fakeApi(web, [fx.record(1), fx.record(2), fx.record(3, { licence: 'Copyrighted' })]);
    const mem = memoryFiles();
    const log = [];
    const code = await tool.main(['--artist', 'Example Painter', '--id', 'cleveland-few'], {
      fetch: toolFetch(web, []), readFile: mem.readFile, writeFile: mem.writeFile, log: (l) => log.push(l), listsDir: LISTS, outFile: OUT
    });
    assert.equal(code, 3);
    assert.equal(mem.files.size, 0);
    assert.match(log[log.length - 1], /^Skipped Example Painter: only 2 usable works \(at least 3 are needed\)\. Nothing was written\.$/);
  } finally {
    await web.close();
  }
});

test('main: the API failing or answering nonsense writes nothing', async () => {
  const web = await startFakeWeb();
  try {
    web.set('https://' + fx.API_HOST + '/api/artworks/', { status: 500, body: 'x', type: 'text/plain' });
    const mem = memoryFiles();
    const log = [];
    assert.equal(await tool.main(['--artist', 'Example Painter', '--id', 'cleveland-x'], {
      fetch: toolFetch(web, []), readFile: mem.readFile, writeFile: mem.writeFile, log: (l) => log.push(l), listsDir: LISTS
    }), 1);
    web.set('https://' + fx.API_HOST + '/api/artworks/', { body: { info: {} } });
    assert.equal(await tool.main(['--artist', 'Example Painter', '--id', 'cleveland-x'], {
      fetch: toolFetch(web, []), readFile: mem.readFile, writeFile: mem.writeFile, log: (l) => log.push(l), listsDir: LISTS
    }), 1);
    assert.equal(await tool.main(['--id', 'cleveland-x'], { fetch: () => { throw new Error('no'); }, log: (l) => log.push(l) }), 1);
    assert.equal(mem.files.size, 0);
    assert.ok(log.some((l) => /answered 500/.test(l)));
  } finally {
    await web.close();
  }
});
