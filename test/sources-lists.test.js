/*
 * The committed lists/ files and their bundled copy:
 *   - the index and every list it names pass the app's own checks, with no problem lines;
 *   - every list file is named in the index; counts match;
 *   - no Frame Crop page or picture-host address anywhere in lists/ (that collection is read live);
 *   - app/js/bundled-lists.js equals what tools/bundle-lists.js writes, is plain ASCII, and sets
 *     only its one global.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const FrameConfig = require('../app/js/config.js');
const FrameListFormat = require('../app/js/listformat.js');
const bundleLists = require('../tools/bundle-lists.js');

const ROOT = path.join(__dirname, '..');
const LISTS = path.join(ROOT, 'lists');
const BUNDLE = path.join(ROOT, 'app', 'js', 'bundled-lists.js');

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(LISTS, file), 'utf8'));
}

const FRAMECROP_HOSTS = FrameConfig.HOST_RULES.filter((r) => r.group === 'framecrop').map((r) => r.host);

test('the index is valid, with no problem lines', () => {
  const r = FrameListFormat.validateIndex(readJson('index.json'));
  assert.equal(r.ok, true, r.problems.join(' '));
  assert.deepEqual(r.problems, []);
  assert.ok(r.index.collections.some((c) => c.kind === 'list'));
});

test('every list the index names is valid and its count matches', () => {
  const ix = readJson('index.json');
  for (const c of ix.collections.filter((x) => x.kind === 'list')) {
    const raw = readJson(c.file);
    const r = FrameListFormat.validateList(raw, c.id);
    assert.equal(r.ok, true, c.file + ': ' + r.problems.join(' '));
    assert.deepEqual(r.problems, [], c.file);
    assert.ok(raw.items.length >= 3, c.file + ' has at least three works');
    if (c.count !== undefined) {
      assert.equal(c.count, raw.items.length, c.file + ' count');
    }
    const items = FrameListFormat.itemsFromList(raw, c);
    assert.equal(items.length, raw.items.length);
    for (const it of items) {
      assert.equal(FrameConfig.checkUrl(it.previewUrl, 'preview').group, 'cleveland');
      assert.equal(FrameConfig.checkUrl(it.fullUrl, 'picture').group, 'cleveland');
      assert.equal(it.licence, 'CC0');
    }
  }
});

test('every list file in lists/ is named in the index', () => {
  const named = new Set(readJson('index.json').collections.filter((c) => c.kind === 'list').map((c) => c.file));
  const files = fs.readdirSync(LISTS).filter((f) => f.endsWith('.json') && f !== 'index.json');
  for (const f of files) {
    assert.ok(named.has(f), f + ' is not in the index');
  }
});

test('Frame Crop entries hold only the artist page name', () => {
  const fc = readJson('index.json').collections.filter((c) => c.kind === 'framecrop');
  assert.equal(fc.length, 1);
  assert.deepEqual(Object.keys(fc[0]).sort(), ['artist', 'id', 'kind', 'subtitle', 'title']);
  assert.equal(fc[0].artist, 'claude-monet');
});

test('Frame Crop: all artists is one entry with no address and no name from that website', () => {
  const all = readJson('index.json').collections.filter((c) => c.kind === 'framecrop-artists');
  assert.equal(all.length, 1);
  assert.deepEqual(Object.keys(all[0]).sort(), ['id', 'kind', 'subtitle', 'title']);
  assert.equal(all[0].id, 'framecrop-all-artists');
  assert.equal(all[0].title, 'Frame Crop: all artists');
  assert.equal(all[0].subtitle, 'Read live');
  const ix = readJson('index.json').collections;
  assert.equal(ix[ix.length - 1].id, 'framecrop-all-artists', 'the last collection on Home');
});

// What version 1.0.0 (installed on the TV until the update) makes of today's index: it knows only
// the kinds list and framecrop, so it must keep every one of those and leave the others out.
test('what 1.0.0 still reads: the entries of the kinds it knows pass on their own, the rest is of a kind it does not know', () => {
  const OLD_KINDS = ['list', 'framecrop'];
  const raw = readJson('index.json');
  assert.ok(raw.collections.length <= 100, 'at most 100 raw entries');
  const known = Object.assign({}, raw, { collections: raw.collections.filter((c) => OLD_KINDS.includes(c.kind)) });
  const r = FrameListFormat.validateIndex(known);
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  assert.ok(r.index.collections.length >= 1);
  assert.equal(r.index.collections.length, 5);
  for (const c of raw.collections.filter((x) => !OLD_KINDS.includes(x.kind))) {
    assert.equal(typeof c.kind, 'string');
    assert.ok(!OLD_KINDS.includes(c.kind), c.id);
    assert.ok(!('file' in c) && !('artist' in c), c.id + ' cannot be misread as an old kind');
  }
});

// The same, with 1.0.0's own code (a frozen copy of its list checks, test/helpers/listformat-1.0.0.js):
// between the push to GitHub and the reinstall, the TV reads today's index with exactly this.
test('1.0.0\'s own checks on today\'s index: it is read, the five old collections are kept, one line says the new one is left out', () => {
  const Old = require('./helpers/listformat-1.0.0.js');
  const r = Old.validateIndex(readJson('index.json'));
  assert.equal(r.ok, true);
  assert.equal(r.index.collections.length, 5);
  assert.deepEqual(r.index.collections.map((c) => c.id), readJson('index.json').collections.filter((c) => c.kind !== 'framecrop-artists').map((c) => c.id));
  assert.deepEqual(r.problems, ['Collection framecrop-all-artists has a kind this app does not know, so it is left out.']);
});

test('no Frame Crop page or picture address anywhere in lists/', () => {
  for (const f of fs.readdirSync(LISTS)) {
    const text = fs.readFileSync(path.join(LISTS, f), 'utf8');
    for (const host of FRAMECROP_HOSTS) {
      assert.equal(text.indexOf(host), -1, f + ' names ' + host);
    }
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>)`]+/g)) {
      const u = new URL(m[0]);
      assert.ok(FRAMECROP_HOSTS.indexOf(u.host) === -1 && !/framecrop/i.test(u.host), f + ': ' + m[0]);
    }
  }
});

test('the bundled copy equals what tools/bundle-lists.js writes', () => {
  const b = bundleLists.readBundle();
  const expected = bundleLists.bundleText(b.index, b.lists);
  const actual = fs.readFileSync(BUNDLE, 'utf8');
  assert.equal(actual, expected, 'run: node tools/bundle-lists.js');
  assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(actual), false, 'plain ASCII');
});

test('the bundled copy sets only its one global, and is frozen', () => {
  const src = fs.readFileSync(BUNDLE, 'utf8');
  const sandbox = {};
  vm.runInNewContext(src, sandbox, { filename: 'bundled-lists.js' });
  assert.deepEqual(Object.keys(sandbox), ['FrameArtBundledLists']);
  const g = sandbox.FrameArtBundledLists;
  assert.ok(Object.isFrozen(g));
  assert.ok(Object.isFrozen(g.index.collections[0]));
  const viaNode = require(BUNDLE);
  assert.deepEqual(JSON.parse(JSON.stringify(viaNode)), JSON.parse(JSON.stringify(g)));
  assert.deepEqual(JSON.parse(JSON.stringify(viaNode.index)), readJson('index.json'));
  for (const file of Object.keys(viaNode.lists)) {
    assert.deepEqual(JSON.parse(JSON.stringify(viaNode.lists[file])), readJson(file));
  }
  assert.ok(Object.isFrozen(viaNode.lists[Object.keys(viaNode.lists)[0]].items[0]));
});

test('bundleText is deterministic and sorts keys', () => {
  const a = bundleLists.bundleText({ b: 1, a: { d: 2, c: [{ z: 1, y: 2 }] } }, {});
  const b = bundleLists.bundleText({ a: { c: [{ y: 2, z: 1 }], d: 2 }, b: 1 }, {});
  assert.equal(a, b);
  assert.ok(a.indexOf('"a": {') < a.indexOf('"b": 1'));
  assert.match(bundleLists.bundleText({ t: 'Cézanne' }, {}), /C\\u00e9zanne/);
});

test('lists/README.md explains the formats and the tool', () => {
  const text = fs.readFileSync(path.join(LISTS, 'README.md'), 'utf8');
  for (const word of ['frame-art-index', 'frame-art-list', 'tools/cleveland-list.js', 'tools/bundle-lists.js', 'Frame Crop']) {
    assert.ok(text.indexOf(word) !== -1, word);
  }
  // Frame Crop's picture service (1.2.1), with white space made single as the sentences wrap
  const flat = text.replace(/\s+/g, ' ');
  assert.ok(flat.includes('Apart from that picture service, the app never uses the site\'s interface.'));
});
