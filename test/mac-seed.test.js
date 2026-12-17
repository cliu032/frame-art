'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fx = require('./helpers/mac-fixtures.js');
const M = require('../mac/make-seed.js');

const DIR = fx.scratch('seed');
const NOW = () => Date.UTC(2026, 0, 2, 3, 4, 5);

function byTitle(seed) {
  const out = {};
  for (const e of seed.entries) out[e.title] = e;
  return out;
}

function runScript(text) {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(text, sandbox);
  return sandbox.FrameArtSeed;
}

test('upload record to seed: state, title, ids and sizes', () => {
  const { seed, skipped } = M.convert(fx.uploadState(), { now: NOW });
  assert.equal(skipped, 1, 'the entry with a bad key is left out');
  assert.equal(seed.format, 'frame-art-seed');
  assert.equal(seed.version, 1);
  assert.equal(seed.madeAt, '2026-01-02T03:04:05.000Z');
  assert.match(seed.seedId, /^seed-[0-9a-f]{12}$/);
  assert.equal(seed.entries.length, 3);
  const t = byTitle(seed);
  assert.deepEqual(Object.keys(t).sort(), ['Made Up Bridge & Pond', 'Made Up Garden', 'Made Up Harbour at Dawn']);
  assert.deepEqual(t['Made Up Garden'], {
    sha256: fx.madeUpSha('garden'), contentId: 'MY_F9001', title: 'Made Up Garden', sourceUrl: null, bytes: 3900000, state: 'on-tv'
  });
  assert.equal(t['Made Up Harbour at Dawn'].state, 'on-tv');
  assert.equal(t['Made Up Bridge & Pond'].state, 'unconfirmed');
  const shas = seed.entries.map((e) => e.sha256);
  assert.deepEqual(shas, shas.slice().sort(), 'entries are sorted by SHA-256');
  assert.deepEqual(M.validateSeed(seed), []);
});

test('the free-text source field, times and other fields are never copied', () => {
  const seed = M.seedFromUploadState(fx.uploadState(), { manifest: fx.manifest(), now: NOW });
  const text = JSON.stringify(seed);
  assert.ok(!text.includes('FREE-TEXT-NEVER-COPIED'));
  assert.ok(!text.includes('2026-01-02T03:05:05'));
  for (const e of seed.entries) {
    assert.deepEqual(Object.keys(e).sort(), ['bytes', 'contentId', 'sha256', 'sourceUrl', 'state', 'title']);
  }
  // Even if the source field holds an address, it is not used.
  const s = {};
  s[fx.madeUpSha('only source')] = { file_name: 'A.jpg', status: 'verified', source: fx.PICTURE_HOST + '/full/x/A.jpg' };
  assert.equal(M.seedFromUploadState(s, {}).entries[0].sourceUrl, null);
});

test('source addresses: manifest by SHA-256, then by file name, then sourceBase, else null', () => {
  const base = fx.PICTURE_HOST + '/full/example-painter/';
  const t = byTitle(M.seedFromUploadState(fx.uploadState(), { manifest: fx.manifest(), sourceBase: base }));
  assert.equal(t['Made Up Garden'].sourceUrl, fx.PICTURE_HOST + '/full/example-painter/Made_Up_Garden.jpg', 'by SHA-256');
  assert.equal(t['Made Up Harbour at Dawn'].sourceUrl, fx.PICTURE_HOST + '/full/example-painter/Made_Up_Harbour_at_Dawn.jpg', 'by name');
  // The manifest's http address is refused, so sourceBase is used, with the name encoded.
  assert.equal(t['Made Up Bridge & Pond'].sourceUrl, base + 'Made%20Up%20Bridge%20%26%20Pond.jpeg');
  const none = byTitle(M.seedFromUploadState(fx.uploadState(), {}));
  for (const e of Object.values(none)) assert.equal(e.sourceUrl, null);
});

test('titles from file names', () => {
  assert.equal(M.titleFromFileName('Made_Up_Garden.jpg'), 'Made Up Garden');
  assert.equal(M.titleFromFileName('folder/Two__Words_.JPEG'), 'Two Words');
  assert.equal(M.titleFromFileName('no-extension'), 'no-extension');
  assert.equal(M.titleFromFileName(''), null);
  assert.equal(M.titleFromFileName(null), null);
  const s = {};
  s[fx.madeUpSha('nameless')] = { status: 'verified', content_id: '', bytes: -5 };
  const e = M.seedFromUploadState(s, {}).entries[0];
  assert.equal(e.title, 'Untitled picture');
  assert.equal(e.contentId, null);
  assert.equal(e.bytes, null);
});

test('the seed id is stable for the same record and given ids are kept', () => {
  const a = M.seedFromUploadState(fx.uploadState(), { now: NOW });
  const b = M.seedFromUploadState(fx.uploadState(), { now: () => NOW() + 1000 });
  assert.equal(a.seedId, b.seedId);
  const s = fx.uploadState();
  s[fx.madeUpSha('garden')].status = 'unconfirmed';
  assert.notEqual(M.seedFromUploadState(s, {}).seedId, a.seedId);
  assert.equal(M.seedFromUploadState(fx.uploadState(), { seedId: 'seed-2026-01-02' }).seedId, 'seed-2026-01-02');
  assert.throws(() => M.seedFromUploadState([], {}), /keyed by SHA-256/);
});

test('seedScript: a classic script that sets FrameArtSeed, and module.exports under Node', () => {
  const seed = M.seedFromUploadState(fx.uploadState(), { manifest: fx.manifest(), now: NOW });
  const text = M.seedScript(seed);
  const got = runScript(text);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), seed);
  assert.ok(Object.isFrozen(got) && Object.isFrozen(got.entries) && Object.isFrozen(got.entries[0]));
  const file = fx.writeFile(path.join(DIR, 'seed-module.js'), text);
  delete require.cache[file];
  assert.deepEqual(JSON.parse(JSON.stringify(require(file))), seed);
  assert.throws(() => M.seedScript({ format: 'x' }), /not valid/);
  assert.throws(() => M.seedScript({ format: 'frame-art-seed', version: 1, seedId: null, entries: [seed.entries[0]] }), /needs a seed id/);
});

test('the committed app/js/seed.js is exactly the empty seed', () => {
  const file = path.join(fx.REPO_DIR, 'app', 'js', 'seed.js');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text, M.seedScript(M.EMPTY_SEED));
  const got = runScript(text);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), { format: 'frame-art-seed', version: 1, seedId: null, entries: [] });
});

test('writeSeedFile refuses a path inside the repository and writes owner-only files', () => {
  const seed = M.seedFromUploadState(fx.uploadState(), {});
  assert.throws(() => M.writeSeedFile(path.join(fx.REPO_DIR, 'seed-made-up.json'), seed), /outside the repository/);
  assert.throws(() => M.writeSeedFile(path.join(fx.REPO_DIR, '.frame-art', 'seed.json'), seed), /outside the repository/);
  assert.equal(fs.existsSync(path.join(fx.REPO_DIR, 'seed-made-up.json')), false);
  const out = M.writeSeedFile(path.join(DIR, 'out', 'seed.json'), seed);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), seed);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test('main with paths on the command line', () => {
  const state = fx.writeFile(path.join(DIR, 'in', 'upload state.json'), JSON.stringify(fx.uploadState()));
  const man = fx.writeFile(path.join(DIR, 'in', 'manifest.json'), JSON.stringify(fx.manifest()));
  const out = path.join(DIR, 'out dir', 'seed.json');
  const logs = [];
  const errs = [];
  const code = M.main(['--state', state, '--manifest', man, '--out', out, '--seed-id', 'seed-made-up'],
    { log: (t) => logs.push(t), err: (t) => errs.push(t), now: NOW });
  assert.equal(code, 0, errs.join('\n'));
  const seed = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(seed.seedId, 'seed-made-up');
  assert.equal(seed.entries.length, 3);
  assert.match(logs[0], /3 pictures \(2 confirmed on the TV, 1 not confirmed\), 2 with a source address, 1 unreadable entries left out/);

  const refused = M.main(['--state', state, '--out', path.join(fx.REPO_DIR, 'made-up-seed.json')], { log() {}, err: (t) => errs.push(t) });
  assert.equal(refused, 1);
  assert.match(errs[errs.length - 1], /outside the repository/);
  assert.equal(fs.existsSync(path.join(fx.REPO_DIR, 'made-up-seed.json')), false);

  const bad = M.main(['--state', path.join(DIR, 'in', 'missing.json'), '--out', out], { log() {}, err: (t) => errs.push(t) });
  assert.equal(bad, 1);
  assert.match(errs[errs.length - 1], /Could not read the upload record/);
  assert.equal(M.main(['--what'], { log() {}, err() {} }), 1);
});

test('main with the settings file', () => {
  const home = path.join(DIR, 'home');
  fx.writeFile(path.join(home, 'records', 'upload-state.json'), JSON.stringify(fx.uploadState()));
  const settingsFile = fx.writeFile(path.join(DIR, 'settings.json'), JSON.stringify(fx.settings({
    seed: {
      uploadStatePath: '~/records/upload-state.json',
      sourceBase: fx.PICTURE_HOST + '/full/example-painter/',
      seedFile: '~/.frame-art/seed.json'
    }
  })));
  const errs = [];
  const code = M.main(['--settings', settingsFile], { log() {}, err: (t) => errs.push(t), home, now: NOW });
  assert.equal(code, 0, errs.join('\n'));
  const seed = JSON.parse(fs.readFileSync(path.join(home, '.frame-art', 'seed.json'), 'utf8'));
  assert.equal(seed.entries.length, 3);
  assert.ok(seed.entries.every((e) => e.sourceUrl && e.sourceUrl.startsWith(fx.PICTURE_HOST + '/full/example-painter/')));

  const noSeed = fx.writeFile(path.join(DIR, 'settings-noseed.json'), JSON.stringify(fx.settings()));
  assert.equal(M.main(['--settings', noSeed], { log() {}, err: (t) => errs.push(t), home }), 1);
  assert.match(errs[errs.length - 1], /no "seed" part/);
});
