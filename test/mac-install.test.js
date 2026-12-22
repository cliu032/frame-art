'use strict';
/*
 * mac/install.sh and mac/uninstall.sh, run with /bin/sh against made-up settings and the fake
 * Samsung tools (test/helpers/fake-tz.sh). Nothing here talks to a TV.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const fx = require('./helpers/mac-fixtures.js');

const DIR = fx.scratch('install');
const SPACED = path.join(DIR, 'folder with spaces');
const APP = fx.makeApp(path.join(SPACED, 'made-up app'));
const TOOLS_DIR = path.join(SPACED, 'tools dir');
const TOOLS = fx.makeTools(TOOLS_DIR);
const BUILD = path.join(SPACED, 'build out');
const SEED_FILE = path.join(SPACED, 'seed out', 'seed.json');
const STATE_FILE = fx.writeFile(path.join(SPACED, 'records', 'upload state.json'), JSON.stringify(fx.uploadState()));
const LOG = path.join(DIR, 'tool-log.txt');
const FAKE_STATE = path.join(DIR, 'fake-tv-state');
const PROFILE = "made-up profile's name";
const TARGET = fx.TV + ':26101';
const STAMP = 'test-stamp';
const OUT = path.join(BUILD, 'frame-art-' + STAMP);
const UNSIGNED = path.join(OUT, 'frame-art-unsigned.wgt');
// The signed file is named after the name part of the application id in config.xml (fx.APP_ID is
// FakeApp001.FrameArt), so the TV lists the app by its application id.
const SIGNED = path.join(OUT, 'FrameArt.wgt');
const NODE = process.execPath;

// App ids on the fake TV. The TV lists an app as its package id, a dot and the signed file's
// name without .wgt (measured), so an older build signed as frame-art.wgt is listed as OLD_ID.
const PKG = fx.PACKAGE_ID;
const CONFIG_ID = fx.APP_ID;
const OLD_ID = PKG + '.frame-art';
const OTHER_APP = 'Other00001.Thing';
// Apps of other packages with similar names: never touched.
const LOOK_ALIKES = ['FakeApp002.FrameArt', 'XFakeApp001.FrameArt', 'FakeApp001X.frame-art'];

function settingsFile(name, withSeed) {
  const obj = fx.settings({ toolsDir: TOOLS_DIR, certificateProfile: PROFILE, buildDir: BUILD });
  if (withSeed) obj.seed = { uploadStatePath: STATE_FILE, seedFile: SEED_FILE };
  return fx.writeFile(path.join(SPACED, name), JSON.stringify(obj, null, 2));
}
const SETTINGS = settingsFile('settings with seed.json', true);
const SETTINGS_NO_SEED = settingsFile('settings no seed.json', false);

/* Fresh fake TV state and log (overwritten, never deleted). */
function reset(opts) {
  const o = opts || {};
  fs.mkdirSync(FAKE_STATE, { recursive: true });
  fs.writeFileSync(LOG, '');
  fs.writeFileSync(path.join(FAKE_STATE, 'connected'), o.connected ? TARGET : '');
  fs.writeFileSync(path.join(FAKE_STATE, 'uninstalled'), '');
  fs.writeFileSync(path.join(FAKE_STATE, 'server'), '');
  fs.mkdirSync(path.dirname(SEED_FILE), { recursive: true });
  fs.writeFileSync(SEED_FILE, '');
}

function runScript(script, args, env) {
  return childProcess.spawnSync('/bin/sh', [path.join(fx.REPO_DIR, 'mac', script)].concat(args), {
    encoding: 'utf8',
    cwd: DIR,
    env: Object.assign({}, process.env, {
      FRAME_ART_NODE: NODE,
      FRAME_ART_TESTING: '1',
      FRAME_ART_APP_DIR: APP,
      FRAME_ART_STAMP: STAMP,
      FRAME_ART_BUILD_REUSE: '1',
      FAKE_TZ_LOG: LOG,
      FAKE_STATE_DIR: FAKE_STATE,
      FAKE_APPLIST: 'Made-up app list header',
      FAKE_APP_IDS: CONFIG_ID + ' ' + OTHER_APP
    }, env || {})
  });
}

function logLines() {
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
}

function toolLine(name, args) {
  return name + args.map((a) => ' [' + a + ']').join('');
}

function cmdLines(stdout) {
  return stdout.split('\n').filter((l) => l.startsWith('  $ '));
}

const L = fx.shLine;

// The check that the TV really answers (read-only: it only lists the installed apps).
const ANSWER_ARGS = ['-s', TARGET, 'shell', '0', 'applist'];

test('install refuses to run without the settings file and says how to make it', () => {
  reset();
  const r = runScript('install.sh', ['--settings', path.join(SPACED, 'no such settings.json')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /No settings file at: .*no such settings\.json/);
  assert.match(r.stderr, /cp mac\/local-settings\.example\.json mac\/local-settings\.json/);
  assert.deepEqual(logLines(), []);
  const u = runScript('uninstall.sh', ['--settings', path.join(SPACED, 'no such settings.json')]);
  assert.equal(u.status, 2);
  assert.match(u.stderr, /cp mac\/local-settings\.example\.json/);
  assert.equal(runScript('install.sh', ['--what']).status, 2);
});

test('install --dry-run prints the exact commands in order and runs none', () => {
  reset();
  const r = runScript('install.sh', ['--dry-run', '--run', '--settings', SETTINGS]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(cmdLines(r.stdout), [
    L([NODE, 'mac/settings.js', '--settings', SETTINGS, 'check']),
    '  $ ' + fx.shQuote(NODE) + ' --test test/*.test.js',
    L([NODE, 'mac/make-seed.js', '--settings', SETTINGS]),
    L([NODE, 'mac/build-app.js', 'build', '--app-dir', APP, '--build-dir', BUILD, '--stamp', STAMP, '--seed', SEED_FILE]),
    L([TOOLS.tz, 'pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', SIGNED]),
    L([TOOLS.sdb, 'devices']),
    L([TOOLS.sdb].concat(ANSWER_ARGS)),
    L([TOOLS.sdb, 'kill-server']),
    L([TOOLS.sdb, 'start-server']),
    L([TOOLS.sdb, 'connect', TARGET]),
    L([TOOLS.sdb, 'devices']),
    L([TOOLS.sdb].concat(ANSWER_ARGS)),
    L([TOOLS.tz, 'install', '-e', TARGET, '-p', SIGNED]),
    L([TOOLS.tz, 'run', '-e', TARGET, '-p', fx.PACKAGE_ID])
  ]);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /Step 8 of 8: start the app on the TV/);
  assert.match(r.stdout, /Dry run finished\. Nothing was run\./);
  assert.deepEqual(logLines(), [], 'no tz or sdb call');
  assert.equal(fs.readFileSync(SEED_FILE, 'utf8'), '', 'no seed made');
  // Quoting: the profile with a space and a quote is printed so the shell reads it back as one word.
  assert.ok(r.stdout.includes("-s 'made-up profile'\\''s name'"));
  const echoed = childProcess.execFileSync('/bin/sh', ['-c', 'printf "%s|" ' + fx.shQuote(PROFILE) + ' ' + fx.shQuote(SIGNED)], { encoding: 'utf8' });
  assert.equal(echoed, PROFILE + '|' + SIGNED + '|');
});

test('install --dry-run without a seed and without --run', () => {
  reset();
  const r = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED]);
  assert.equal(r.status, 0, r.stderr);
  const lines = cmdLines(r.stdout);
  assert.equal(lines.length, 11);
  assert.equal(lines[1], L([NODE, 'mac/build-app.js', 'build', '--app-dir', APP, '--build-dir', BUILD, '--stamp', STAMP]));
  assert.ok(!lines.some((l) => l.includes(' run ')));
  assert.match(r.stdout, /Skipped \(--no-tests\)/);
  assert.match(r.stdout, /No seed in the settings: the build holds an empty seed/);
  assert.match(r.stdout, /Step 7 of 7/);
  assert.deepEqual(logLines(), []);
});

test('install with the fake tools: build, sign, connect, install and run, in that order', () => {
  reset();
  const r = runScript('install.sh', ['--no-tests', '--run', '--settings', SETTINGS]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), [
    toolLine('tz', ['pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', SIGNED]),
    toolLine('sdb', ['devices']),
    toolLine('sdb', ['kill-server']),
    toolLine('sdb', ['start-server']),
    toolLine('sdb', ['connect', TARGET]),
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('tz', ['install', '-e', TARGET, '-p', SIGNED]),
    toolLine('tz', ['run', '-e', TARGET, '-p', fx.PACKAGE_ID])
  ]);
  assert.ok(fs.existsSync(UNSIGNED), 'zip made');
  assert.ok(fs.existsSync(SIGNED), 'fake signed file made');
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  assert.equal(seed.entries.length, 3);
  const bundled = require(path.join(OUT, 'app', 'js', 'seed.js'));
  assert.equal(bundled.entries.length, 3);
  assert.match(r.stdout, /Done\. Frame Art is installed on the TV\./);
});

test('install when the TV is already connected skips the reconnect', () => {
  reset({ connected: true });
  const r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(logLines(), [
    toolLine('tz', ['pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', SIGNED]),
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('tz', ['install', '-e', TARGET, '-p', SIGNED])
  ]);
  assert.equal(fs.readFileSync(SEED_FILE, 'utf8'), '', 'no seed without seed settings');
});

test('install stops at the first failing step', () => {
  reset();
  let r = runScript('install.sh', ['--no-tests', '--run', '--settings', SETTINGS], { FAKE_TZ_FAIL_ON: 'tz:pack', FAKE_TZ_EXIT: '3' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Stopped: this command failed \(exit 3\)/);
  assert.deepEqual(logLines(), [toolLine('tz', ['pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', SIGNED])]);

  reset();
  r = runScript('install.sh', ['--no-tests', '--run', '--settings', SETTINGS], { FAKE_TZ_FAIL_ON: 'tz:install' });
  assert.notEqual(r.status, 0);
  const lines = logLines();
  assert.equal(lines[lines.length - 1], toolLine('tz', ['install', '-e', TARGET, '-p', SIGNED]));
  assert.ok(!lines.some((l) => l.startsWith('tz [run]')));

  reset();
  r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS], { FAKE_SDB_NO_CONNECT: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /still not connected/);
  assert.ok(!logLines().some((l) => l.startsWith('tz [install]')));

  reset();
  const wrong = fx.writeFile(path.join(SPACED, 'wrong settings.json'), JSON.stringify({ tvAddress: 'nope' }));
  r = runScript('install.sh', ['--dry-run', '--settings', wrong]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs fixing/);
  assert.match(r.stderr, /Stopped: the settings need fixing/);
  assert.deepEqual(logLines(), []);
});

test('uninstall --dry-run prints the exact commands and runs none, not even the list', () => {
  for (const connected of [false, true]) {
    reset({ connected });
    const r = runScript('uninstall.sh', ['--dry-run', '--settings', SETTINGS], { FAKE_APP_IDS: [CONFIG_ID, OLD_ID, OTHER_APP].join(' ') });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(cmdLines(r.stdout), [
      L([NODE, 'mac/settings.js', '--settings', SETTINGS, 'check']),
      L([TOOLS.sdb, 'devices']),
      L([TOOLS.sdb].concat(ANSWER_ARGS)),
      L([TOOLS.sdb, 'kill-server']),
      L([TOOLS.sdb, 'start-server']),
      L([TOOLS.sdb, 'connect', TARGET]),
      L([TOOLS.sdb, 'devices']),
      L([TOOLS.sdb].concat(ANSWER_ARGS)),
      L([TOOLS.sdb, '-s', TARGET, 'shell', '0', 'vd_applist']),
      L([TOOLS.sdb, '-s', TARGET, 'shell', '0', 'vd_appuninstall']) + ' <listed id>',
      L([TOOLS.sdb, '-s', TARGET, 'shell', '0', 'vd_applist'])
    ]);
    assert.ok(r.stdout.includes('  Application id: ' + CONFIG_ID + '\n  Package id: ' + PKG + '\n'), r.stdout);
    assert.ok(r.stdout.includes('before the first dot) is ' + PKG + ', such as ' + CONFIG_ID + '.\n  No app of another package is picked.'), r.stdout);
    assert.ok(!r.stdout.includes('Removing '), 'a dry run cannot know the listed ids');
    assert.match(r.stdout, /Dry run finished\. Nothing was run\./);
    assert.match(r.stdout, /record file is in the TV's shared documents folder and\nshould stay too \(this has not been tried yet\)/);
    assert.deepEqual(logLines(), [], 'no sdb call at all');
    assert.equal(fs.readFileSync(path.join(FAKE_STATE, 'uninstalled'), 'utf8'), '', 'nothing removed');
  }
});

/* ---- every failing step says what to do next ---- */

const HINTS = {
  seed: 'Check the seed paths in mac/local-settings.json, or remove the "seed" part to build without one. Nothing was installed.',
  build: 'Read the message above. Nothing was installed.',
  pack: 'Check that "certificateProfile" names the profile made for this TV and that it has not passed its end date. Nothing was installed.',
  sdb: 'Check that the TV is on, Developer Mode is on, its Host PC address is this Mac, and both are on the same network.',
  install: 'Check that the TV is on with Developer Mode on, then run sh mac/install.sh again. If the message says the certificate does not match, run sh mac/uninstall.sh first (the pictures in My Photos stay).',
  run: "Frame Art is installed; open it from the TV's Apps screen.",
  remove: "Run sh mac/uninstall.sh again, or remove Frame Art from the TV's Apps screen.",
  list: 'Nothing was removed. Check that the TV is on with Developer Mode on, then run sh mac/uninstall.sh again.',
  check: "Run sh mac/uninstall.sh again to check, or remove Frame Art from the TV's Apps screen."
};

function failsWith(r, hint, exit) {
  assert.notEqual(r.status, 0, r.stdout);
  assert.ok(r.stderr.includes('Stopped: this command failed (exit ' + (exit || 1) + '). ' + hint), r.stderr);
}

test('install: a failing step stops with its exit code and a plain next step', () => {
  // make-seed: the upload record named in the settings is not there
  const missingState = fx.writeFile(path.join(SPACED, 'settings missing state.json'), JSON.stringify(Object.assign(
    fx.settings({ toolsDir: TOOLS_DIR, certificateProfile: PROFILE, buildDir: BUILD }),
    { seed: { uploadStatePath: path.join(SPACED, 'records', 'no such record.json'), seedFile: SEED_FILE } }), null, 2));
  reset();
  let r = runScript('install.sh', ['--no-tests', '--settings', missingState]);
  failsWith(r, HINTS.seed);
  assert.deepEqual(logLines(), [], 'nothing reached tz or sdb');

  // build: signing output left in the app folder is refused by the build's checks
  const signedApp = fx.makeApp(path.join(SPACED, 'signed app'), { extra: { 'author-signature.xml': '<Signature>made-up</Signature>\n' } });
  reset();
  r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FRAME_ART_APP_DIR: signedApp, FRAME_ART_STAMP: 'test-stamp-signed' });
  failsWith(r, HINTS.build);
  assert.match(r.stderr, /must not be in the build: author-signature\.xml/);
  assert.deepEqual(logLines(), []);

  // tz pack
  reset();
  r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FAKE_TZ_FAIL_ON: 'tz:pack', FAKE_TZ_EXIT: '3' });
  failsWith(r, HINTS.pack, 3);

  // the developer connection: each of its three commands
  for (const what of ['kill-server', 'start-server', 'connect']) {
    reset();
    r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FAKE_TZ_FAIL_ON: 'sdb:' + what });
    failsWith(r, HINTS.sdb);
    assert.ok(!logLines().some((l) => l.startsWith('tz [install]')), what);
  }

  // tz install
  reset({ connected: true });
  r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FAKE_TZ_FAIL_ON: 'tz:install', FAKE_TZ_EXIT: '4' });
  failsWith(r, HINTS.install, 4);

  // tz run
  reset({ connected: true });
  r = runScript('install.sh', ['--no-tests', '--run', '--settings', SETTINGS_NO_SEED], { FAKE_TZ_FAIL_ON: 'tz:run' });
  failsWith(r, HINTS.run);
});

test('uninstall: a failing step stops with its exit code and a plain next step', () => {
  for (const what of ['kill-server', 'start-server', 'connect']) {
    reset();
    const r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_TZ_FAIL_ON: 'sdb:' + what });
    failsWith(r, HINTS.sdb);
    assert.ok(!logLines().some((l) => l.includes('vd_appuninstall')), what);
  }
  reset({ connected: true });
  const r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_TZ_FAIL_ON: 'sdb:vd_appuninstall', FAKE_TZ_EXIT: '5' });
  failsWith(r, HINTS.remove, 5);
  assert.deepEqual(logLines(), [
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('sdb', ['-s', TARGET, 'shell', '0', 'vd_applist']),
    toolLine('sdb', ['-s', TARGET, 'shell', '0', 'vd_appuninstall', fx.APP_ID])
  ]);
});

test('uninstall with the fake tools removes only this app, after checking it is listed', () => {
  reset({ connected: true });
  let r = runScript('uninstall.sh', ['--settings', SETTINGS]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), [
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('sdb', ['-s', TARGET, 'shell', '0', 'vd_applist']),
    toolLine('sdb', ['-s', TARGET, 'shell', '0', 'vd_appuninstall', fx.APP_ID]),
    toolLine('sdb', ['-s', TARGET, 'shell', '0', 'vd_applist'])
  ]);
  assert.match(r.stdout, /Done\. Frame Art is removed from the TV\./);

  // Not listed (only apps of other packages with similar names): nothing is removed.
  reset({ connected: true });
  r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_APP_IDS: LOOK_ALIKES.concat([OTHER_APP]).join(' ') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Frame Art is not on the TV\. Nothing to remove\./);
  assert.ok(!logLines().some((l) => l.includes('vd_appuninstall')));

  // The list cannot be read: stop before removing anything.
  reset({ connected: true });
  r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_TZ_FAIL_ON: 'sdb:vd_applist' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /could not read the list of apps/);
  assert.ok(r.stderr.includes(HINTS.list), r.stderr);
  assert.ok(!logLines().some((l) => l.includes('vd_appuninstall')));
});

/* ---- uninstall: every listed id of this package, one at a time, and no other ---- */

const LIST_ARGS = ['-s', TARGET, 'shell', '0', 'vd_applist'];
const removeArgs = (id) => ['-s', TARGET, 'shell', '0', 'vd_appuninstall', id];

/* The exact tool calls of a real uninstall, with the TV already connected, that removes these ids. */
function uninstallCalls(ids) {
  const calls = [toolLine('sdb', ['devices']), toolLine('sdb', ANSWER_ARGS), toolLine('sdb', LIST_ARGS)];
  if (ids.length === 0) return calls;
  return calls.concat(ids.map((id) => toolLine('sdb', removeArgs(id))), [toolLine('sdb', LIST_ARGS)]);
}

/* A real uninstall (fake tools, TV connected) with these app ids on the fake TV. */
function uninstallWith(appIds, env) {
  reset({ connected: true });
  return runScript('uninstall.sh', ['--settings', SETTINGS], Object.assign({ FAKE_APP_IDS: appIds.join(' ') }, env || {}));
}

/* Each removed id is printed on its own line just before its command. */
function assertPrintedBeforeRemoving(stdout, ids) {
  const lines = stdout.split('\n');
  for (const id of ids) {
    const at = lines.indexOf('  Removing ' + id);
    assert.ok(at >= 0, 'prints ' + id + '\n' + stdout);
    assert.equal(lines[at + 1], L([TOOLS.sdb].concat(removeArgs(id))), id);
  }
  assert.equal(lines.filter((l) => l.startsWith('  Removing ')).length, ids.length);
}

const UNINSTALL_CASES = [
  { what: '(a) the application id from config.xml', listed: [CONFIG_ID], removed: [CONFIG_ID] },
  { what: '(b) the older listed form, package id plus the old signed file name', listed: [OLD_ID], removed: [OLD_ID] },
  { what: '(c) both, in list order', listed: [OLD_ID, CONFIG_ID], removed: [OLD_ID, CONFIG_ID] },
  { what: '(d) neither', listed: [], removed: [] },
  { what: '(e) only apps of other packages with similar names', listed: LOOK_ALIKES, removed: [] },
  {
    what: '(e) apps of other packages with similar names around both of ours',
    listed: [LOOK_ALIKES[0], CONFIG_ID, LOOK_ALIKES[1], OLD_ID, LOOK_ALIKES[2]],
    removed: [CONFIG_ID, OLD_ID]
  }
];

for (const c of UNINSTALL_CASES) {
  test('uninstall removes exactly the listed ids of this package: ' + c.what, () => {
    const r = uninstallWith(c.listed.concat([OTHER_APP]));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(logLines(), uninstallCalls(c.removed));
    for (const id of LOOK_ALIKES.concat([OTHER_APP])) {
      assert.ok(!logLines().some((l) => l.includes('[' + id + ']')), id + ' is never touched');
    }
    assert.ok(r.stdout.includes('The TV lists ' + (c.listed.length + 1) + ' apps; ' + c.removed.length + ' of them with the package id ' + PKG + '.'), r.stdout);
    assertPrintedBeforeRemoving(r.stdout, c.removed);
    if (c.removed.length === 0) {
      assert.match(r.stdout, /Frame Art is not on the TV\. Nothing to remove\./);
      assert.ok(!r.stdout.includes('Done.'));
      assert.ok(!r.stdout.includes('Step 4 of 4'));
    } else {
      assert.ok(r.stdout.includes('The TV lists no app id with the package id ' + PKG + '.'), r.stdout);
      assert.match(r.stdout, /Done\. Frame Art is removed from the TV\./);
      // what is left on the fake TV: only the other packages' apps
      assert.deepEqual(fs.readFileSync(path.join(FAKE_STATE, 'uninstalled'), 'utf8').split('\n').filter(Boolean), c.removed);
    }
  });
}

test('uninstall with the real app/config.xml removes its package\'s ids only (FrameArt01.frame-art, not FrameArt02 or XFrameArt01)', () => {
  const B = require('../mac/build-app.js');
  const real = B.readAppIds(fs.readFileSync(path.join(fx.REPO_DIR, 'app', 'config.xml'), 'utf8'));
  const name = real.appId.slice(real.packageId.length + 1);
  const old = real.packageId + '.frame-art';
  const other = real.packageId.slice(0, -1) + (real.packageId.endsWith('2') ? '3' : '2');
  const alike = [other + '.' + name, 'X' + real.packageId + '.' + name];
  // FRAME_ART_TESTING 0: the scripts use app/ itself, whatever FRAME_ART_APP_DIR says
  const r = uninstallWith([alike[0], old, alike[1], OTHER_APP], { FRAME_ART_TESTING: '0' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), uninstallCalls([old]));
  assertPrintedBeforeRemoving(r.stdout, [old]);
  assert.ok(r.stdout.includes('  Package id: ' + real.packageId + '\n'));
  assert.match(r.stdout, /Done\. Frame Art is removed from the TV\./);
});

test('uninstall reads only app_id lines, with or without carriage returns', () => {
  // Our ids outside an app_id line are not app ids the TV lists for an app.
  const decoys = [
    '--------------' + 'app_title'.padEnd(38) + '=' + CONFIG_ID + '-------------',
    CONFIG_ID + '\t' + OLD_ID,
    'app_ids =' + CONFIG_ID
  ].join('\n');
  let r = uninstallWith([OTHER_APP], { FAKE_APPLIST: decoys });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Frame Art is not on the TV\. Nothing to remove\./);
  assert.deepEqual(logLines(), uninstallCalls([]));

  // Lines ending with a carriage return and a newline: the ids come without it.
  r = uninstallWith([OLD_ID, CONFIG_ID, OTHER_APP], { FAKE_APPLIST_CRLF: '1' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), uninstallCalls([OLD_ID, CONFIG_ID]));

  // An id listed twice is removed once.
  r = uninstallWith([CONFIG_ID, OTHER_APP, CONFIG_ID]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), uninstallCalls([CONFIG_ID]));
});

test('uninstall stops at the first failure with a plain next step and goes no further', () => {
  // The first of two removals fails: the second is never tried and the list is not read again.
  let r = uninstallWith([CONFIG_ID, OLD_ID, OTHER_APP], { FAKE_TZ_FAIL_ON: 'sdb:vd_appuninstall', FAKE_TZ_EXIT: '6' });
  failsWith(r, HINTS.remove, 6);
  assert.deepEqual(logLines(), uninstallCalls([]).concat([toolLine('sdb', removeArgs(CONFIG_ID))]));
  assert.ok(r.stdout.includes('  Removing ' + CONFIG_ID + '\n'));
  assert.ok(!r.stdout.includes('  Removing ' + OLD_ID));

  // The second fails: nothing after it is tried.
  r = uninstallWith([CONFIG_ID, OLD_ID, OTHER_APP], { FAKE_UNINSTALL_FAIL_ID: OLD_ID });
  failsWith(r, HINTS.remove, 1);
  assert.deepEqual(logLines(), uninstallCalls([]).concat([toolLine('sdb', removeArgs(CONFIG_ID)), toolLine('sdb', removeArgs(OLD_ID))]));
  assert.ok(!r.stdout.includes('Done.'));

  // The removal says it worked but the TV still lists the ids: stop and name them.
  r = uninstallWith([CONFIG_ID, OLD_ID, OTHER_APP], { FAKE_UNINSTALL_KEEPS: '1' });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Stopped: the TV still lists ' + CONFIG_ID + ' ' + OLD_ID + '. ' + HINTS.check), r.stderr);
  assert.deepEqual(logLines(), uninstallCalls([CONFIG_ID, OLD_ID]));
  assert.ok(!r.stdout.includes('Done.'));

  // A list with no app id at all is not the measured shape: stop, remove nothing.
  r = uninstallWith([], { FAKE_APPLIST: 'error: made-up message' });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("Stopped: the TV's app list holds no app id at all, so it could not be read as expected. " + HINTS.list), r.stderr);
  assert.deepEqual(logLines(), uninstallCalls([]));

  // An id of this package with characters that must not reach the TV's shell: stop, remove nothing.
  r = uninstallWith([PKG + '.Frame;Art', CONFIG_ID, OTHER_APP]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('does not pass to the TV: ' + PKG + '.Frame?Art. Nothing was removed.'), r.stderr);
  assert.deepEqual(logLines(), uninstallCalls([]));
});

test('the scripts are POSIX sh files with set -eu', () => {
  for (const name of ['install.sh', 'uninstall.sh']) {
    const text = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', name), 'utf8');
    assert.ok(text.startsWith('#!/bin/sh\n'), name);
    assert.match(text, /^set -eu$/m, name);
    assert.ok(!/\blocal\s/.test(text), name + ' uses no "local"');
    assert.ok(!text.includes('[['), name + ' uses no [[');
    const r = childProcess.spawnSync('/bin/sh', ['-n', path.join(fx.REPO_DIR, 'mac', name)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
});

test('mac/README.md and uninstall.sh claim only what has been tried', () => {
  const readme = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', 'README.md'), 'utf8');
  const un = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', 'uninstall.sh'), 'utf8');
  assert.ok(!/the ones that worked/.test(readme), 'the untried commands are not called proven');
  assert.match(readme, /`tz run` and the remove\n {2}command \(`sdb -s <tv> shell 0 vd_appuninstall <listed id>`\) have not been tried yet/);
  assert.match(un, /the remove command\n# \(vd_appuninstall\) has not been tried on a TV yet/);
  assert.match(readme, /Run\n {2}`--dry-run` first, and on the first real use check each step's output\./);
  for (const text of [readme, un]) {
    assert.ok(!/and so does the (app's )?record file/.test(text));
    assert.ok(!/record file in the TV's documents folder also stays/.test(text));
    assert.match(text, /shared documents folder and\s+(# )?should stay too \(this has not\s+(# )?been tried yet\)/);
  }
});

/* ---- review fixes: the tools run from the build folder, the test-only app folder, a dry run notes missing tools ---- */

test('install runs Samsung\'s tools from the build output folder, never from the repository folder', () => {
  reset();
  const cwdLog = path.join(DIR, 'tool-cwd-log.txt');
  fs.writeFileSync(cwdLog, '');
  const r = runScript('install.sh', ['--no-tests', '--run', '--settings', SETTINGS_NO_SEED], { FAKE_TZ_CWD_LOG: cwdLog });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const lines = fs.readFileSync(cwdLog, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, logLines().length, 'one folder line per tool call');
  assert.ok(lines.length >= 4);
  const out = fs.realpathSync(OUT);
  for (const line of lines) {
    const folder = line.replace(/^(tz|sdb) /, '');
    assert.equal(folder, out, line);
    assert.ok(!folder.startsWith(fs.realpathSync(fx.REPO_DIR)), 'never the repository folder: ' + line);
  }
  // a dry run says where they will run, and changes no folder
  reset();
  const dry = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(dry.stdout.includes("Samsung's tools will run from the build output folder: " + OUT), dry.stdout);
});

test('the test-only app folder is ignored unless FRAME_ART_TESTING is 1', () => {
  const realAppId = /<tizen:application id="([^"]+)"/.exec(fs.readFileSync(path.join(fx.REPO_DIR, 'app', 'config.xml'), 'utf8'))[1];
  assert.notEqual(realAppId, fx.APP_ID);
  for (const testing of ['', '0']) {
    reset();
    const r = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED], { FRAME_ART_TESTING: testing });
    assert.equal(r.status, 0, r.stderr);
    const build = cmdLines(r.stdout).find((l) => l.includes('build-app.js'));
    assert.equal(build, L([NODE, 'mac/build-app.js', 'build', '--app-dir', 'app', '--build-dir', BUILD, '--stamp', STAMP]));
    // the signed file is named after the real application id's name part
    const realSigned = path.join(OUT, realAppId.slice(realAppId.indexOf('.') + 1) + '.wgt');
    assert.ok(cmdLines(r.stdout).includes(L([TOOLS.tz, 'pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', realSigned])), r.stdout);
    assert.ok(cmdLines(r.stdout).includes(L([TOOLS.tz, 'install', '-e', TARGET, '-p', realSigned])), r.stdout);
    const u = runScript('uninstall.sh', ['--dry-run', '--settings', SETTINGS], { FRAME_ART_TESTING: testing });
    assert.equal(u.status, 0, u.stderr);
    assert.match(u.stdout, new RegExp('Application id: ' + realAppId.replace(/\./g, '\\.') + '\n'));
    assert.ok(!u.stdout.includes(fx.APP_ID), 'the other app folder was not used');
    assert.deepEqual(logLines(), []);
  }
});

test('install --dry-run notes Samsung\'s tools missing where the settings say, without stopping', () => {
  reset();
  const missing = fx.writeFile(path.join(SPACED, 'settings missing tools.json'),
    JSON.stringify(fx.settings({ toolsDir: path.join(SPACED, 'no tools here'), certificateProfile: PROFILE, buildDir: BUILD }), null, 2));
  const r = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', missing]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Note: Samsung's tz tool was not found where the settings say\./);
  assert.match(r.stdout, /Note: Samsung's sdb tool was not found where the settings say\./);
  assert.match(r.stdout, /Dry run finished\. Nothing was run\./);
  // with the tools present there is no note
  const ok = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED]);
  assert.ok(!/Note: Samsung's/.test(ok.stdout));
  // a real run stops there
  const real = runScript('install.sh', ['--no-tests', '--settings', missing]);
  assert.equal(real.status, 1);
  assert.match(real.stderr, /Stopped: Samsung's tz tool was not found where the settings say\./);
  assert.deepEqual(logLines(), []);
});

/* ---- the signed file is named after the application id in config.xml ---- */

test('install names the signed file after the name part of the application id in config.xml', () => {
  assert.equal(path.basename(SIGNED), CONFIG_ID.slice(PKG.length + 1) + '.wgt', 'the fixture app gives FrameArt.wgt');
  const named = fx.makeApp(path.join(SPACED, 'named app'), { appId: PKG + '.OtherName' });
  const stamp = 'test-stamp-named';
  const out = path.join(BUILD, 'frame-art-' + stamp);
  const unsigned = path.join(out, 'frame-art-unsigned.wgt');
  const signed = path.join(out, 'OtherName.wgt');
  const env = { FRAME_ART_APP_DIR: named, FRAME_ART_STAMP: stamp };

  reset();
  const dry = runScript('install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED], env);
  assert.equal(dry.status, 0, dry.stderr);
  const lines = cmdLines(dry.stdout);
  assert.ok(lines.includes(L([TOOLS.tz, 'pack', '-t', 'wgt', '-s', PROFILE, '-b', unsigned, '-o', signed])), dry.stdout);
  assert.ok(lines.includes(L([TOOLS.tz, 'install', '-e', TARGET, '-p', signed])), dry.stdout);
  assert.ok(dry.stdout.includes('The signed file is named after the application id in config.xml: OtherName.wgt\n'));
  assert.deepEqual(logLines(), []);

  reset({ connected: true });
  fx.writeFile(signed, ''); // overwritten, so only this run's tz pack can fill it
  const r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), [
    toolLine('tz', ['pack', '-t', 'wgt', '-s', PROFILE, '-b', unsigned, '-o', signed]),
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('tz', ['install', '-e', TARGET, '-p', signed])
  ]);
  assert.equal(fs.readFileSync(signed, 'utf8'), 'fake signed package\n');
});

test('install stops, before the tests, the build and Samsung\'s tools, when config.xml has no usable application id', () => {
  const noId = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="http://example.invalid/FakeApp" version="1.0.0">',
    '  <tizen:application package="' + PKG + '" required_version="9.0"/>',
    '</widget>',
    ''
  ].join('\n');
  const apps = [
    { name: 'no id app', opts: { extra: { 'config.xml': noId } }, says: /config\.xml has no tizen:application line with an id and a package/ },
    { name: 'empty name app', opts: { appId: PKG + '.' }, says: /application id in config\.xml must be the package id, a dot and a name/ },
    { name: 'dash name app', opts: { appId: PKG + '.frame-art' }, says: /application id in config\.xml must be the package id, a dot and a name/ },
    { name: 'other package app', opts: { appId: 'FakeApp002.FrameArt' }, says: /application id in config\.xml must be the package id, a dot and a name/ }
  ];
  for (const a of apps) {
    const app = fx.makeApp(path.join(SPACED, a.name), a.opts);
    for (const args of [['--dry-run', '--no-tests'], ['--no-tests']]) {
      reset();
      const r = runScript('install.sh', args.concat(['--settings', SETTINGS_NO_SEED]), { FRAME_ART_APP_DIR: app, FRAME_ART_STAMP: 'test-stamp-no-id' });
      assert.equal(r.status, 1, a.name + ' ' + args.join(' ') + '\n' + r.stdout + r.stderr);
      assert.ok(r.stderr.includes('Stopped: config.xml has no usable application id, so the signed file cannot be named.'), r.stderr);
      assert.match(r.stderr, a.says, a.name);
      assert.deepEqual(cmdLines(r.stdout), [L([NODE, 'mac/settings.js', '--settings', SETTINGS_NO_SEED, 'check'])], 'only the settings check ran');
      assert.ok(!r.stdout.includes('Step 2 of'), a.name);
      assert.deepEqual(logLines(), []);
    }
  }
});

/* ---- 1.1.0: a plain reminder before the scripts touch the TV ---- */

const INSTALL_REMINDER = 'Before this updates the TV: if Frame Art is open on the TV, leave it first (Back on its Home screen). Never update it while it is adding pictures.';
const UNINSTALL_REMINDER = 'Before this removes the app: if Frame Art is open on the TV, leave it first (Back on its Home screen). Never remove it while it is adding pictures.';

test('install and uninstall print the reminder line first, in dry runs and real runs, and do not wait', () => {
  const runs = [
    ['install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED], INSTALL_REMINDER, 'Step 1 of'],
    ['install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], INSTALL_REMINDER, 'Step 1 of'],
    ['uninstall.sh', ['--dry-run', '--settings', SETTINGS], UNINSTALL_REMINDER, 'Step 1 of 4'],
    ['uninstall.sh', ['--settings', SETTINGS], UNINSTALL_REMINDER, 'Step 1 of 4']
  ];
  for (const [script, args, line, firstStep] of runs) {
    reset({ connected: true });
    const r = runScript(script, args);
    assert.equal(r.status, 0, script + ' ' + args.join(' ') + '\n' + r.stderr + r.stdout);
    const lines = r.stdout.split('\n');
    const at = lines.indexOf(line);
    assert.ok(at >= 0, script + ' prints the reminder:\n' + r.stdout);
    assert.equal(lines.filter((l) => l === line).length, 1, 'once');
    const step = lines.findIndex((l) => l.startsWith(firstStep));
    assert.ok(step > at, script + ': the reminder comes before ' + firstStep);
    assert.ok(!line.startsWith('  $'), 'not a command line');
  }
  // and they never pause or ask: no sleep and no read command anywhere in either script
  for (const script of ['install.sh', 'uninstall.sh']) {
    const code = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', script), 'utf8').split('\n')
      .filter((l) => !/^\s*#/.test(l)).join('\n');
    const pause = code.match(/(^|[;&|(]|\bthen|\bdo|\belse)\s*(sleep|read|wait)(\s|$)/m);
    assert.equal(pause, null, script + ' pauses or asks: ' + (pause && pause[0]));
  }
});

test('mac/README.md holds the reminder paragraph under Updating and under Removing the app', () => {
  const readme = fs.readFileSync(path.join(fx.REPO_DIR, 'mac', 'README.md'), 'utf8');
  const para = 'Before you run it, leave Frame Art on the TV if it is open (Back on its Home screen), and never run\n' +
    'it while the app is adding pictures; the script prints this reminder and does not wait. If the TV\'s\n' +
    'art service stops answering afterwards, switch the TV to Art Mode for a moment (a short press of the\n' +
    'power button), or restart the TV.';
  const flat = (t) => t.replace(/\s+/g, ' ');
  assert.equal(flat(readme).split(flat(para)).length - 1, 2, 'the paragraph twice');
  // one copy at the end of each of the two sections
  for (const heading of ['## Updating', '## Removing the app']) {
    const at = readme.indexOf(heading);
    assert.ok(at >= 0, heading);
    const next = readme.indexOf('\n## ', at + 1);
    assert.ok(flat(readme.slice(at, next)).includes(flat(para)), 'the paragraph under ' + heading);
  }
});

/* ---- a stale developer connection: sdb still lists the TV, but the TV does not answer ---- */

// After a TV restart sdb can keep listing the TV as "device" although the connection has gone
// stale (seen on a real TV): the next command says "error: target not found". The scripts check
// that the TV really answers, and start the connection again when it does not.
const RESTART_CALLS = [
  toolLine('sdb', ['kill-server']),
  toolLine('sdb', ['start-server']),
  toolLine('sdb', ['connect', TARGET])
];
const STALE_LINE = '  The TV is not listed, or its connection has gone stale. Starting the connection again:';
const CONNECTED_LINE = '  The TV is connected.';
const STILL_NOT = 'Stopped: the TV is still not connected. Check that Developer Mode is on, that its Host PC address is this Mac, and that both are on the same network.';

function countLine(lines, line) {
  return lines.filter((l) => l === line).length;
}

test('install, stale connection: listed but not answering, so it starts the connection again, then installs', () => {
  reset({ connected: true });
  const r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FAKE_SDB_STALE: '1' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), [
    toolLine('tz', ['pack', '-t', 'wgt', '-s', PROFILE, '-b', UNSIGNED, '-o', SIGNED]),
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    ...RESTART_CALLS,
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('tz', ['install', '-e', TARGET, '-p', SIGNED])
  ]);
  const out = r.stdout.split('\n');
  assert.equal(countLine(out, STALE_LINE), 1, r.stdout);
  assert.equal(countLine(out, CONNECTED_LINE), 1, r.stdout);
  assert.ok(out.indexOf(STALE_LINE) < out.indexOf(CONNECTED_LINE));
  assert.ok(!r.stdout.includes('target not found'), 'the check\'s own output is thrown away');
  assert.match(r.stdout, /Done\. Frame Art is installed on the TV\./);
});

test('install, live connection: listed and answering, so no restart and one check', () => {
  reset({ connected: true });
  const r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const calls = logLines();
  for (const c of RESTART_CALLS) assert.ok(!calls.includes(c), c);
  assert.equal(countLine(calls, toolLine('sdb', ANSWER_ARGS)), 1);
  assert.ok(calls.indexOf(toolLine('sdb', ANSWER_ARGS)) < calls.indexOf(toolLine('tz', ['install', '-e', TARGET, '-p', SIGNED])));
  assert.equal(countLine(cmdLines(r.stdout), L([TOOLS.sdb].concat(ANSWER_ARGS))), 1, 'the check is printed once');
  assert.ok(r.stdout.split('\n').includes(CONNECTED_LINE));
  assert.ok(!r.stdout.includes('gone stale'));
});

test('install, still not answering after the restart: stops with "still not connected" and never installs', () => {
  for (const connected of [true, false]) {
    reset({ connected });
    const r = runScript('install.sh', ['--no-tests', '--settings', SETTINGS_NO_SEED], { FAKE_SDB_DEAD: '1' });
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.ok(r.stderr.includes(STILL_NOT), r.stderr);
    const calls = logLines();
    assert.ok(!calls.some((l) => l.startsWith('tz [install]')), calls.join('\n'));
    const at = calls.indexOf(RESTART_CALLS[0]);
    assert.deepEqual(calls.slice(at), RESTART_CALLS.concat([toolLine('sdb', ['devices']), toolLine('sdb', ANSWER_ARGS)]));
    assert.ok(!r.stdout.split('\n').includes(CONNECTED_LINE), r.stdout);
  }
});

test('uninstall, stale connection: listed but not answering, so it starts the connection again, then removes', () => {
  reset({ connected: true });
  const r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_SDB_STALE: '1' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(logLines(), [
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    ...RESTART_CALLS,
    toolLine('sdb', ['devices']),
    toolLine('sdb', ANSWER_ARGS),
    toolLine('sdb', LIST_ARGS),
    toolLine('sdb', removeArgs(CONFIG_ID)),
    toolLine('sdb', LIST_ARGS)
  ]);
  const out = r.stdout.split('\n');
  assert.equal(countLine(out, STALE_LINE), 1, r.stdout);
  assert.equal(countLine(out, CONNECTED_LINE), 1, r.stdout);
  assert.match(r.stdout, /Done\. Frame Art is removed from the TV\./);
});

test('uninstall, live connection: listed and answering, so no restart and one check', () => {
  reset({ connected: true });
  const r = runScript('uninstall.sh', ['--settings', SETTINGS]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const calls = logLines();
  for (const c of RESTART_CALLS) assert.ok(!calls.includes(c), c);
  assert.equal(countLine(calls, toolLine('sdb', ANSWER_ARGS)), 1);
  assert.equal(calls.indexOf(toolLine('sdb', ANSWER_ARGS)), 1, 'right after sdb devices');
  assert.ok(!r.stdout.includes('gone stale'));
});

test('uninstall, still not answering after the restart: stops with "still not connected" and removes nothing', () => {
  for (const connected of [true, false]) {
    reset({ connected });
    const r = runScript('uninstall.sh', ['--settings', SETTINGS], { FAKE_SDB_DEAD: '1' });
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.ok(r.stderr.includes(STILL_NOT), r.stderr);
    const calls = logLines();
    assert.ok(!calls.some((l) => l.includes('vd_appuninstall')), calls.join('\n'));
    assert.ok(!calls.some((l) => l.includes('vd_applist')), 'the app list is not even read');
    assert.equal(fs.readFileSync(path.join(FAKE_STATE, 'uninstalled'), 'utf8'), '', 'nothing removed');
  }
});

test('dry runs print the check that the TV answers, before and after the restart, and run nothing', () => {
  const check = L([TOOLS.sdb].concat(ANSWER_ARGS));
  const runs = [
    ['install.sh', ['--dry-run', '--no-tests', '--settings', SETTINGS_NO_SEED]],
    ['uninstall.sh', ['--dry-run', '--settings', SETTINGS]]
  ];
  for (const [script, args] of runs) {
    reset({ connected: true });
    const r = runScript(script, args, { FAKE_SDB_STALE: '1' });
    assert.equal(r.status, 0, r.stderr);
    const lines = cmdLines(r.stdout);
    const devices = L([TOOLS.sdb, 'devices']);
    assert.equal(countLine(lines, check), 2, script);
    assert.equal(lines[lines.indexOf(devices) + 1], check, script + ': the check follows sdb devices');
    assert.equal(lines[lines.lastIndexOf(devices) + 1], check, script + ': and again after the restart');
    assert.ok(r.stdout.includes('  When the TV is not listed, or does not answer:\n'), r.stdout);
    assert.deepEqual(logLines(), [], script + ': no sdb call at all');
  }
});
