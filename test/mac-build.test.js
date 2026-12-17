'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const fx = require('./helpers/mac-fixtures.js');
const B = require('../mac/build-app.js');
const M = require('../mac/make-seed.js');

const DIR = fx.scratch('build');
const APP = fx.makeApp(path.join(DIR, 'made-up app'));
const OUT = path.join(DIR, 'build out');
const REPO_SEED = path.join(fx.REPO_DIR, 'app', 'js', 'seed.js');

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function seedFile() {
  const seed = M.seedFromUploadState(fx.uploadState(), { manifest: fx.manifest(), seedId: 'seed-made-up' });
  return M.writeSeedFile(path.join(DIR, 'seed', 'seed.json'), seed);
}

test('build: exact copy, seed only in the copy, zip made and listed', () => {
  const repoSeedBefore = fs.existsSync(REPO_SEED) ? sha(REPO_SEED) : null;
  const appSeedBefore = sha(path.join(APP, 'js', 'seed.js'));
  const r = B.build({ appDir: APP, buildDir: OUT, stamp: 'test', seedFile: seedFile(), allowExisting: true });

  assert.equal(r.dir, path.join(OUT, 'frame-art-test', 'app'));
  assert.equal(r.zip, path.join(OUT, 'frame-art-test', B.UNSIGNED_NAME));
  assert.equal(r.seedEntries, 3);
  assert.equal(r.packageId, fx.PACKAGE_ID);
  assert.equal(r.appId, fx.APP_ID);

  const files = B.listFiles(APP);
  assert.deepEqual(B.listFiles(r.dir), files);
  for (const rel of files) {
    if (rel === 'js/seed.js') continue;
    assert.ok(fs.readFileSync(path.join(APP, rel)).equals(fs.readFileSync(path.join(r.dir, rel))), rel + ' copied exactly');
  }
  const copySeed = require(path.join(r.dir, 'js', 'seed.js'));
  assert.equal(copySeed.seedId, 'seed-made-up');
  assert.equal(copySeed.entries.length, 3);

  assert.equal(sha(path.join(APP, 'js', 'seed.js')), appSeedBefore, 'the source app keeps its empty seed');
  if (repoSeedBefore !== null) assert.equal(sha(REPO_SEED), repoSeedBefore, 'the repository seed.js is untouched');
  assert.deepEqual(require(REPO_SEED).entries, []);

  const listed = childProcess.execFileSync('/usr/bin/unzip', ['-Z1', r.zip], { encoding: 'utf8' })
    .split('\n').filter((l) => l && !l.endsWith('/')).sort();
  assert.deepEqual(listed, files);
  const zippedSeed = childProcess.execFileSync('/usr/bin/unzip', ['-p', r.zip, 'js/seed.js'], { encoding: 'utf8' });
  assert.equal(zippedSeed, fs.readFileSync(path.join(r.dir, 'js', 'seed.js'), 'utf8'));
});

test('build without a seed bundles the empty seed', () => {
  const r = B.build({ appDir: APP, buildDir: OUT, stamp: 'test-empty', seedFile: null, allowExisting: true });
  assert.equal(r.seedEntries, 0);
  assert.equal(fs.readFileSync(path.join(r.dir, 'js', 'seed.js'), 'utf8'), M.seedScript(M.EMPTY_SEED));
});

test('build refusals', () => {
  assert.throws(() => B.build({ appDir: APP, buildDir: path.join(fx.REPO_DIR, 'build'), stamp: 'x' }), /outside the repository/);
  assert.equal(fs.existsSync(path.join(fx.REPO_DIR, 'build', 'frame-art-x')), false);
  B.build({ appDir: APP, buildDir: OUT, stamp: 'test', allowExisting: true });
  assert.throws(() => B.build({ appDir: APP, buildDir: OUT, stamp: 'test' }), /already exists/);
  assert.throws(() => B.build({ appDir: APP, buildDir: OUT, stamp: '../x' }), /stamp/);
  assert.throws(() => B.build({ appDir: path.join(DIR, 'no app'), buildDir: OUT, stamp: 'y' }), /config\.xml/);
  const badSeed = fx.writeFile(path.join(DIR, 'seed', 'bad-seed.json'), JSON.stringify({ format: 'frame-art-seed', version: 1, seedId: null, entries: [{}] }));
  assert.throws(() => B.build({ appDir: APP, buildDir: OUT, stamp: 'test-bad-seed', seedFile: badSeed, allowExisting: true }), /seed file is not valid/);
});

test('checkBuild finds test, tool and private files, forbidden names, stray files and bad ids', () => {
  const name = ['set_bright', 'ness'].join('');
  const bad = fx.makeApp(path.join(DIR, 'bad app'), {
    extra: {
      'test/x.test.js': '// made-up\n',
      'js/extra.wgt': 'x',
      'js/uses.js': 'var n = "' + name + '";\n'
    }
  });
  const problems = B.checkBuild(bad, { appDir: APP });
  const text = problems.join('\n');
  assert.match(text, /test, tool or Mac folder is in the build: test\/x\.test\.js/);
  assert.match(text, /must not be in the build: js\/extra\.wgt/);
  assert.match(text, /forbidden request name is in js\/uses\.js/);
  assert.match(text, /not in the app: js\/uses\.js/);
  assert.throws(() => B.build({ appDir: bad, buildDir: OUT, stamp: 'test-bad', allowExisting: true }), /failed its checks/);

  const wrongIds = fx.makeApp(path.join(DIR, 'wrong ids app'), { packageId: 'short', appId: 'other.FrameArt' });
  const p2 = B.checkBuild(wrongIds, {});
  assert.ok(p2.some((t) => /10 letters or digits/.test(t)));
  assert.ok(p2.some((t) => /application id/.test(t)));
});

test('checkBuild refuses Tizen signing output left in the app folder', () => {
  const signed = fx.makeApp(path.join(DIR, 'signed app'), {
    extra: {
      'author-signature.xml': '<Signature>made-up</Signature>\n',
      'signature1.xml': '<Signature>made-up</Signature>\n',
      'js/signature2.xml': '<Signature>made-up</Signature>\n',
      '.sign/made-up.txt': 'made-up\n',
      'certs/dist.der': 'x',
      'certs/req.csr': 'x'
    }
  });
  const text = B.checkBuild(signed, {}).join('\n');
  for (const rel of ['author-signature.xml', 'signature1.xml', 'js/signature2.xml', 'certs/dist.der', 'certs/req.csr']) {
    assert.ok(text.includes('must not be in the build: ' + rel), rel + '\n' + text);
  }
  assert.ok(text.includes('folder is in the build: .sign/made-up.txt'), text);
  assert.throws(() => B.build({ appDir: signed, buildDir: OUT, stamp: 'test-signed', allowExisting: true }), /failed its checks/);
  // a file that only looks alike is fine
  const fine = fx.makeApp(path.join(DIR, 'look-alike app'), { extra: { 'js/my-signature-notes.xml': '<x/>\n' } });
  assert.ok(!B.checkBuild(fine, {}).some((t) => /must not be in the build/.test(t)));
});

test('config.xml ids and the CLI', () => {
  assert.deepEqual(B.readAppIds(fx.configXml()), { packageId: fx.PACKAGE_ID, appId: fx.APP_ID });
  assert.equal(B.readAppIds('<widget/>'), null);
  assert.deepEqual(B.idProblems({ packageId: 'FakeApp001', appId: 'FakeApp001.FrameArt' }), []);
  const run = (args) => childProcess.spawnSync(process.execPath, [path.join(fx.REPO_DIR, 'mac', 'build-app.js')].concat(args), { encoding: 'utf8' });
  assert.equal(run(['package-id', '--app-dir', APP]).stdout, fx.PACKAGE_ID + '\n');
  assert.equal(run(['app-id', '--app-dir', APP]).stdout, fx.APP_ID + '\n');
  const r = childProcess.spawnSync(process.execPath,
    [path.join(fx.REPO_DIR, 'mac', 'build-app.js'), 'build', '--app-dir', APP, '--build-dir', OUT, '--stamp', 'test-cli'],
    { encoding: 'utf8', env: Object.assign({}, process.env, { FRAME_ART_BUILD_REUSE: '1' }) });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.zip, path.join(OUT, 'frame-art-test-cli', B.UNSIGNED_NAME));
  assert.equal(run(['nonsense']).status, 1);
});

test('the signed file name is derived from the application id in config.xml', () => {
  const run = (args) => childProcess.spawnSync(process.execPath, [path.join(fx.REPO_DIR, 'mac', 'build-app.js')].concat(args), { encoding: 'utf8' });
  // the name part of the application id, plus .wgt
  assert.equal(B.signedName({ packageId: fx.PACKAGE_ID, appId: fx.APP_ID }), 'FrameArt.wgt');
  assert.equal(B.signedName(B.readAppIds(fx.configXml(fx.PACKAGE_ID, fx.PACKAGE_ID + '.OtherName'))), 'OtherName.wgt');
  assert.equal(B.signedName({ packageId: 'Abc1234567', appId: 'Abc1234567.X' }), 'X.wgt');
  assert.equal(B.SIGNED_NAME, undefined, 'no fixed signed file name any more');

  // refused, in plain words, when config.xml has no usable application id
  const refused = (e) => e instanceof Error && e.message.startsWith('config.xml has no usable application id, so the signed file cannot be named.');
  assert.throws(() => B.signedName(null), refused);
  assert.throws(() => B.signedName(B.readAppIds('<widget/>')), refused);
  for (const appId of [fx.PACKAGE_ID + '.', fx.PACKAGE_ID + '.frame-art', fx.PACKAGE_ID + '.a.b', 'FakeApp002.FrameArt', 'FrameArt']) {
    assert.throws(() => B.signedName({ packageId: fx.PACKAGE_ID, appId }), refused, appId);
  }

  // the CLI, on a made-up app folder
  const named = fx.makeApp(path.join(DIR, 'named app'), { appId: fx.PACKAGE_ID + '.OtherName' });
  assert.equal(run(['signed-name', '--app-dir', APP]).stdout, 'FrameArt.wgt\n');
  assert.equal(run(['signed-name', '--app-dir', named]).stdout, 'OtherName.wgt\n');
  const noId = fx.makeApp(path.join(DIR, 'no id app'), { extra: { 'config.xml': '<widget xmlns:tizen="http://tizen.org/ns/widgets"><tizen:application package="' + fx.PACKAGE_ID + '"/></widget>\n' } });
  const r = run(['signed-name', '--app-dir', noId]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /config\.xml has no tizen:application line with an id and a package/);
  const badName = fx.makeApp(path.join(DIR, 'bad name app'), { appId: fx.PACKAGE_ID + '.frame-art' });
  assert.equal(run(['signed-name', '--app-dir', badName]).status, 1);

  // and on the real app/ folder: the name part of its application id
  const realAppId = /<tizen:application id="([^"]+)"/.exec(fs.readFileSync(path.join(fx.REPO_DIR, 'app', 'config.xml'), 'utf8'))[1];
  const realName = realAppId.slice(realAppId.indexOf('.') + 1) + '.wgt';
  assert.match(realName, /^[A-Za-z0-9]+\.wgt$/);
  assert.equal(run(['signed-name', '--app-dir', path.join(fx.REPO_DIR, 'app')]).stdout, realName + '\n');
});

test('the forbidden list is assembled from parts and has 13 names', () => {
  assert.equal(B.FORBIDDEN.length, 13);
  const src = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', 'build-app.js'), 'utf8');
  for (const n of B.FORBIDDEN) assert.ok(!src.includes(n));
});
