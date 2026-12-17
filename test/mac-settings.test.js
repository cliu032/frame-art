'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const fx = require('./helpers/mac-fixtures.js');
const S = require('../mac/settings.js');

const HOME = path.join(fx.scratch('settings'), 'made-up home');
const CLI = path.join(fx.REPO_DIR, 'mac', 'settings.js');

function writeSettings(name, obj) {
  return fx.writeFile(path.join(fx.scratch('settings'), name), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
}

function runCli(args) {
  return childProcess.spawnSync(process.execPath, [CLI].concat(args), { encoding: 'utf8', cwd: fx.REPO_DIR });
}

test('the committed template holds placeholders only, and the check refuses every one of them with plain words', () => {
  const raw = JSON.parse(fs.readFileSync(S.EXAMPLE_FILE, 'utf8'));
  assert.deepEqual(S.check(raw), [
    '"tvAddress" is still the example value from the template. Put in the TV\'s own address (on the TV: Settings, General, Network, Network Status).',
    '"certificateProfile" is still the example value from the template. Put in the name of the certificate profile made for this TV.',
    '"toolsDir" is still the example value from the template. Put in the real path on this Mac.',
    '"seed.uploadStatePath" is still the example value from the template. Put in the real path on this Mac.',
    '"seed.manifestPath" is still the example value from the template. Put in the real path on this Mac.'
  ]);
  // once the placeholders are filled in, the rest of the template is right as it is
  const filled = JSON.parse(JSON.stringify(raw));
  filled.tvAddress = fx.TV;
  filled.certificateProfile = 'made-up-profile';
  filled.toolsDir = '~/made-up/tools';
  filled.seed.uploadStatePath = '~/made-up/upload-state.json';
  filled.seed.manifestPath = '~/made-up/manifest.json';
  assert.deepEqual(S.check(filled), []);
  assert.match(raw.tvAddress, /^192\.0\.2\.\d{1,3}$/);
  assert.equal(raw.format, S.FORMAT);
  const text = JSON.stringify(raw);
  assert.ok(!text.includes('/' + 'Users/'), 'no home folder path');
  for (const key of ['toolsDir', 'buildDir']) assert.ok(raw[key].startsWith('~/'), key + ' is a ~ placeholder');
  for (const key of ['uploadStatePath', 'manifestPath', 'seedFile']) assert.ok(raw.seed[key].startsWith('~/'), key);
});

test('required fields are checked with plain words', () => {
  const p = S.check({ format: S.FORMAT, version: 1 });
  assert.ok(p.some((t) => t.includes('"tvAddress"')));
  assert.ok(p.some((t) => t.includes('"certificateProfile"')));
  assert.ok(p.some((t) => t.includes('"toolsDir"')));
  assert.deepEqual(S.check(fx.settings()), []);
  assert.ok(S.check(fx.settings({ tvAddress: '192.0.2.300' })).length === 1);
  assert.ok(S.check(fx.settings({ tvAddress: 'tv.local' })).length === 1);
  assert.ok(S.check(fx.settings({ tvDevPort: 0 })).some((t) => t.includes('"tvDevPort"')));
  assert.ok(S.check(fx.settings({ tvDevPort: 70000 })).some((t) => t.includes('"tvDevPort"')));
  assert.ok(S.check(fx.settings({ certificateProfile: '  ' })).length === 1);
  assert.ok(S.check(fx.settings({ certificateProfile: 'bad\nname' })).length === 1);
  assert.ok(S.check(fx.settings({ format: 'other' })).length === 1);
  assert.ok(S.check(fx.settings({ version: 2 })).length === 1);
  assert.ok(S.check(fx.settings({ toolsDir: 'relative/tools' })).some((t) => t.includes('"toolsDir"')));
  assert.ok(S.check(fx.settings({ buildDir: 'relative/build' })).some((t) => t.includes('"buildDir"')));
  assert.deepEqual(S.check(fx.settings({ toolsDir: undefined, tzPath: 'tz', sdbPath: '~/x/sdb' })), []);
  assert.ok(S.check(fx.settings({ toolsDir: undefined, tzPath: 'tz' })).length === 1, 'sdb is needed too');
  assert.ok(S.check(fx.settings({ tzPath: 'bad name;rm' })).length === 1);
  assert.deepEqual(S.check([]), ['The settings file must hold one JSON object.']);
  assert.ok(S.check(fx.settings({ seed: { seedFile: '~/x.json' } })).some((t) => t.includes('uploadStatePath')));
  assert.ok(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', sourceBase: 'http://203.0.113.1/x/' } })).some((t) => t.includes('sourceBase')));
  assert.ok(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', sourceBase: fx.PICTURE_HOST + '/full/a' } })).some((t) => t.includes('sourceBase')));
  assert.deepEqual(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', sourceBase: fx.PICTURE_HOST + '/full/a/' } })), []);
  assert.ok(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', seedId: 'bad id!' } })).some((t) => t.includes('seedId')));
});

test('the template\'s placeholder values are refused one by one; the CLI says so', () => {
  const still = (problems, key) => problems.some((t) => t.startsWith('"' + key + '" is still the example value'));
  for (const ip of ['192.0.2.10', '192.0.2.200', '203.0.113.7']) {
    const p = S.check(fx.settings({ tvAddress: ip }));
    assert.equal(p.length, 1, ip);
    assert.ok(still(p, 'tvAddress'), ip);
  }
  assert.ok(still(S.check(fx.settings({ certificateProfile: 'your-certificate-profile-name' })), 'certificateProfile'));
  assert.ok(still(S.check(fx.settings({ toolsDir: '~/path/to/samsung-tv-tools' })), 'toolsDir'));
  assert.ok(still(S.check(fx.settings({ toolsDir: undefined, tzPath: '~/path/to/tz', sdbPath: 'sdb' })), 'tzPath'));
  assert.ok(still(S.check(fx.settings({ toolsDir: undefined, tzPath: 'tz', sdbPath: '/path/to/sdb' })), 'sdbPath'));
  assert.ok(still(S.check(fx.settings({ buildDir: '~/path/to/build' })), 'buildDir'));
  assert.ok(still(S.check(fx.settings({ seed: { uploadStatePath: '~/path/to/upload-state.json' } })), 'seed.uploadStatePath'));
  assert.ok(still(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', seedFile: '~/path/to/seed.json' } })), 'seed.seedFile'));
  // the fixtures' own address is fine
  assert.deepEqual(S.check(fx.settings()), []);
  assert.equal(S.isExampleAddress(fx.TV), false);
  const r = runCli(['--settings', writeSettings('cli-template.json', fs.readFileSync(S.EXAMPLE_FILE, 'utf8')), 'check']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"tvAddress" is still the example value/);
  assert.equal(r.stdout, '', 'never "Settings look right."');
});

test('~ is expanded, defaults are filled and the tools are found in toolsDir', () => {
  const file = writeSettings('expand.json', fx.settings({
    tvDevPort: undefined, buildDir: undefined,
    seed: { uploadStatePath: '~/records/upload state.json', sourceBase: fx.PICTURE_HOST + '/full/example-painter/' }
  }));
  const s = S.load(file, { home: HOME });
  assert.equal(s.tvDevPort, 26101);
  assert.equal(s.target, fx.TV + ':26101');
  assert.equal(s.toolsDir, path.join(HOME, 'made-up', 'tools'));
  assert.equal(s.tz, path.join(HOME, 'made-up', 'tools', 'tizen-core', 'tz'));
  assert.equal(s.sdb, path.join(HOME, 'made-up', 'tools', 'sdb'));
  assert.equal(s.buildDir, path.join(HOME, '.frame-art', 'build'));
  assert.equal(s.seed.uploadStatePath, path.join(HOME, 'records', 'upload state.json'));
  assert.equal(s.seed.seedFile, path.join(HOME, '.frame-art', 'seed.json'));
  assert.equal(s.seed.manifestPath, null);
  assert.equal(s.seed.seedId, null);

  const s2 = S.load(writeSettings('override.json', fx.settings({ tzPath: 'tz', sdbPath: '/opt/made-up/sdb' })), { home: HOME });
  assert.equal(s2.tz, 'tz');
  assert.equal(s2.sdb, '/opt/made-up/sdb');
  assert.equal(s2.seed, null);
});

test('build and seed folders inside the repository are refused', () => {
  const inside = path.join(fx.REPO_DIR, 'build');
  assert.ok(S.check(fx.settings({ buildDir: inside })).some((t) => t.includes('outside the repository')));
  assert.ok(S.check(fx.settings({ buildDir: fx.REPO_DIR })).some((t) => t.includes('outside the repository')));
  assert.ok(S.check(fx.settings({ seed: { uploadStatePath: '~/s.json', seedFile: path.join(fx.REPO_DIR, 'mac', 'seed.json') } }))
    .some((t) => t.includes('"seed.seedFile"')));
  // A ~ path that lands inside the repository is refused too.
  const home = path.dirname(fx.REPO_DIR);
  const tilde = '~/' + path.basename(fx.REPO_DIR) + '/build';
  assert.ok(S.check(fx.settings({ buildDir: tilde }), { home }).some((t) => t.includes('outside the repository')));
  assert.equal(S.isInside(path.join(fx.REPO_DIR, '..', 'elsewhere'), fx.REPO_DIR), false);
  assert.equal(S.isInside(path.join(fx.REPO_DIR, 'a', '..', 'b'), fx.REPO_DIR), true);
});

test('load explains a missing, unreadable or wrong file', () => {
  const missing = path.join(fx.scratch('settings'), 'missing-settings.json');
  assert.throws(() => S.load(missing), (e) => e.code === 'missing' && /local-settings\.example\.json/.test(e.message) && /cp /.test(e.message));
  assert.throws(() => S.load(writeSettings('bad.json', '{ not json')), (e) => e.code === 'unreadable');
  assert.throws(() => S.load(writeSettings('wrong.json', { tvAddress: 'x' })), (e) => e.code === 'invalid' && e.problems.length >= 2);
});

test('CLI: check and get', () => {
  const file = writeSettings('cli dir settings.json', fx.settings({
    certificateProfile: "made-up profile's name",
    seed: { uploadStatePath: '~/s.json' }
  }));
  let r = runCli(['--settings', file, 'check']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Settings look right.\n');
  r = runCli(['--settings', file, 'get', 'target']);
  assert.equal(r.stdout, fx.TV + ':26101\n');
  r = runCli(['--settings', file, 'get', 'certificateProfile']);
  assert.equal(r.stdout, "made-up profile's name\n");
  r = runCli(['--settings', file, 'get', 'seed']);
  assert.equal(r.stdout, 'yes\n');
  r = runCli(['--settings', file, 'get', 'seed.sourceBase']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '\n');
  r = runCli(['--settings', file, 'get', 'unknown']);
  assert.equal(r.status, 2);
  r = runCli(['--settings', file]);
  assert.equal(r.status, 2);

  r = runCli(['--settings', writeSettings('cli-wrong.json', { tvAddress: 'x' }), 'check']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs fixing/);
  assert.equal(r.stdout, '');

  r = runCli(['--settings', path.join(fx.scratch('settings'), 'nothing-here.json'), 'check']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cp mac\/local-settings\.example\.json/);

  const noSeed = writeSettings('cli-noseed.json', fx.settings());
  assert.equal(runCli(['--settings', noSeed, 'get', 'seed']).stdout, 'no\n');
  assert.equal(runCli(['--settings', noSeed, 'get', 'seed.seedFile']).stdout, '\n');
});
