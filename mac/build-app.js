#!/usr/bin/env node
/*
 * Frame Art - the build copy.
 *
 * Copies app/ into a new folder <buildDir>/frame-art-<stamp>/app (outside the repository),
 * writes js/seed.js there from the seed file (or the empty seed), checks the copy and zips it
 * with /usr/bin/zip into <buildDir>/frame-art-<stamp>/frame-art-unsigned.wgt. Signing and
 * installing are done by mac/install.sh with Samsung's tz tool.
 *
 *   node mac/build-app.js build --app-dir DIR --build-dir DIR --stamp TEXT [--seed FILE]
 *   node mac/build-app.js package-id --app-dir DIR
 *   node mac/build-app.js app-id --app-dir DIR
 *   node mac/build-app.js signed-name --app-dir DIR
 *
 * "build" prints { dir, zip, seedEntries, packageId, appId } as JSON. "signed-name" prints the
 * name mac/install.sh gives the signed package (see signedName below).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const childProcess = require('node:child_process');
const settingsLib = require('./settings.js');
const seedLib = require('./make-seed.js');

const ZIP_BIN = '/usr/bin/zip';
const UNZIP_BIN = '/usr/bin/unzip';
const UNSIGNED_NAME = 'frame-art-unsigned.wgt';
const SEED_REL = 'js/seed.js';

/* Names that never go into a build copy. */
const SKIP_NAMES = new Set(['.DS_Store', 'Thumbs.db']);
const REFUSED_DIRS = new Set(['test', 'tests', 'tools', 'mac', 'node_modules', '.git', '.sign']);
const REFUSED_FILE = /(\.test\.js|\.p12|\.pem|\.crt|\.cer|\.key|\.der|\.csr|\.wgt|\.zip|\.tpk)$/i;
const REFUSED_NAMES = new Set(['package.json', 'profiles.xml', 'local-settings.json', 'seed.json', 'author-signature.xml']);
/* Signing output left in the app folder (tz pack or Tizen Studio pointed at app/ by mistake): the
   distributor signature holds a certificate issued for the TV's device id. tz pack signs the copy. */
const REFUSED_SIGNATURE = /^signature\d*\.xml$/i;

/* The forbidden request names, assembled from parts so this file never holds them whole. */
const FORBIDDEN = Object.freeze([
  ['delete', '_image'], ['delete', '_image_list'], ['select', '_image'], ['set_art', 'mode_status'],
  ['set_bright', 'ness'], ['set_color', '_temperature'], ['change', '_matte'], ['set_photo', '_filter'],
  ['set_auto_rotation', '_status'], ['set_slide', 'show_status'], ['set_favo', 'rite'],
  ['ms.remote', '.control'], ['KEY', '_']
].map((p) => p.join('')));

function readAppIds(configXmlText) {
  const tag = /<tizen:application\b([^>]*)>/.exec(configXmlText || '');
  if (!tag) return null;
  const attr = (name) => {
    const m = new RegExp('\\s' + name + '\\s*=\\s*"([^"]*)"').exec(tag[1]);
    return m ? m[1] : null;
  };
  const packageId = attr('package');
  const appId = attr('id');
  if (!packageId || !appId) return null;
  return { packageId, appId };
}

function idProblems(ids) {
  if (!ids) return ['config.xml has no tizen:application line with an id and a package.'];
  const p = [];
  if (!/^[A-Za-z0-9]{10}$/.test(ids.packageId)) p.push('The package id in config.xml must be exactly 10 letters or digits.');
  if (!ids.appId.startsWith(ids.packageId + '.') || !/^[A-Za-z0-9]{10}\.[A-Za-z0-9]{1,52}$/.test(ids.appId)) {
    p.push('The application id in config.xml must be the package id, a dot and a name.');
  }
  return p;
}

/*
 * signedName(ids) -> the signed package's file name: the name part of the application id plus
 * .wgt (FrameArt01.FrameArt gives FrameArt.wgt). The TV lists an installed app as its package id,
 * a dot and the signed file's name without .wgt (measured: a package signed as frame-art.wgt was
 * listed as FrameArt01.frame-art), so with this name the TV lists the app by its application id.
 * Throws, in plain words, when there is no usable application id.
 */
function signedName(ids) {
  const problems = idProblems(ids);
  if (problems.length) {
    throw new Error('config.xml has no usable application id, so the signed file cannot be named. ' + problems.join(' '));
  }
  return ids.appId.slice(ids.packageId.length + 1) + '.wgt';
}

function appIdsFromDir(appDir) {
  const file = path.join(appDir, 'config.xml');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error('Could not read config.xml in the app folder.');
  }
  const ids = readAppIds(text);
  const problems = idProblems(ids);
  if (problems.length) throw new Error(problems.join(' '));
  return ids;
}

/* listFiles(dir) -> sorted relative paths (with /) of the files a build copy takes. */
function listFiles(dir) {
  const out = [];
  const walk = (abs, rel) => {
    const names = fs.readdirSync(abs).sort();
    for (const name of names) {
      if (SKIP_NAMES.has(name)) continue;
      const a = path.join(abs, name);
      const r = rel ? rel + '/' + name : name;
      const st = fs.lstatSync(a);
      if (st.isSymbolicLink()) throw new Error('The app folder holds a link, which a build does not follow: ' + r);
      if (st.isDirectory()) walk(a, r);
      else if (st.isFile()) out.push(r);
    }
  };
  walk(dir, '');
  return out;
}

function sameBytes(a, b) {
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

function readSeed(seedFile) {
  if (!seedFile) return seedLib.EMPTY_SEED;
  let seed;
  try {
    seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  } catch (e) {
    throw new Error('Could not read the seed file: ' + path.basename(seedFile));
  }
  const problems = seedLib.validateSeed(seed);
  if (problems.length) throw new Error('The seed file is not valid:\n- ' + problems.join('\n- '));
  return seed;
}

function evalSeed(text) {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(text, sandbox, { timeout: 1000, filename: SEED_REL });
  return sandbox.FrameArtSeed;
}

/*
 * checkBuild(dir, { appDir, expectedSeedEntries }) -> problems[] (empty when good).
 */
function checkBuild(dir, opts) {
  const o = opts || {};
  const problems = [];
  let files;
  try {
    files = listFiles(dir);
  } catch (e) {
    return [e.message];
  }
  try {
    appIdsFromDir(dir);
  } catch (e) {
    problems.push(e.message);
  }
  for (const rel of files) {
    const parts = rel.split('/');
    const base = parts[parts.length - 1];
    if (parts.slice(0, -1).some((p) => REFUSED_DIRS.has(p))) problems.push('A test, tool or Mac folder is in the build: ' + rel);
    if (REFUSED_FILE.test(base) || REFUSED_NAMES.has(base) || REFUSED_SIGNATURE.test(base)) problems.push('A file that must not be in the build: ' + rel);
    const text = fs.readFileSync(path.join(dir, rel)).toString('latin1');
    for (const name of FORBIDDEN) {
      if (text.includes(name)) problems.push('A forbidden request name is in ' + rel + '.');
    }
  }
  if (!files.includes(SEED_REL)) {
    problems.push('js/seed.js is missing from the build.');
  } else {
    try {
      const seed = evalSeed(fs.readFileSync(path.join(dir, SEED_REL), 'utf8'));
      const sp = seedLib.validateSeed(seed);
      if (sp.length) problems.push('js/seed.js does not hold a valid seed.');
      else if (Number.isInteger(o.expectedSeedEntries) && seed.entries.length !== o.expectedSeedEntries) {
        problems.push('js/seed.js holds the wrong number of entries.');
      }
    } catch (e) {
      problems.push('js/seed.js does not run: ' + e.message);
    }
  }
  if (o.appDir) {
    let source;
    try {
      source = listFiles(o.appDir);
    } catch (e) {
      source = null;
      problems.push(e.message);
    }
    if (source) {
      const want = new Set(source.concat([SEED_REL]));
      for (const rel of files) if (!want.has(rel)) problems.push('The build holds a file that is not in the app: ' + rel);
      for (const rel of want) if (!files.includes(rel)) problems.push('The build is missing a file of the app: ' + rel);
      for (const rel of source) {
        if (rel === SEED_REL || !files.includes(rel)) continue;
        if (!sameBytes(path.join(o.appDir, rel), path.join(dir, rel))) problems.push('The build copy differs from the app: ' + rel);
      }
    }
  }
  return problems;
}

function zipEntries(zipFile) {
  const out = childProcess.execFileSync(UNZIP_BIN, ['-Z1', zipFile], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l !== '' && !l.endsWith('/')).sort();
}

/*
 * build({ appDir, buildDir, stamp, seedFile|null, repoDir?, allowExisting? }) -> { dir, zip, seedEntries, packageId, appId }
 * allowExisting lets the tests rebuild into one fixed folder; it still refuses stray files.
 */
function build(opts) {
  const o = opts || {};
  const repoDir = o.repoDir || settingsLib.REPO_DIR;
  if (typeof o.stamp !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(o.stamp)) {
    throw new Error('The build stamp must be short plain text (letters, digits, dot, dash).');
  }
  if (!o.appDir || !fs.existsSync(path.join(o.appDir, 'config.xml'))) throw new Error('The app folder has no config.xml.');
  if (!o.buildDir) throw new Error('No build folder given.');
  const buildDir = path.resolve(o.buildDir);
  if (settingsLib.isInside(buildDir, repoDir)) throw new Error('The build folder must be outside the repository.');
  const appDir = path.resolve(o.appDir);
  const ids = appIdsFromDir(appDir);
  const seed = readSeed(o.seedFile || null);
  const seedText = seedLib.seedScript(seed);

  const outer = path.join(buildDir, 'frame-art-' + o.stamp);
  const dir = path.join(outer, 'app');
  const zip = path.join(outer, UNSIGNED_NAME);
  if (fs.existsSync(outer) && !o.allowExisting) throw new Error('The build folder already exists: frame-art-' + o.stamp);
  fs.mkdirSync(dir, { recursive: true });

  const files = listFiles(appDir);
  for (const rel of files) {
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (rel === SEED_REL) continue;
    fs.copyFileSync(path.join(appDir, rel), to);
  }
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, SEED_REL), seedText);

  const problems = checkBuild(dir, { appDir, expectedSeedEntries: seed.entries.length });
  if (problems.length) throw new Error('The build copy failed its checks:\n- ' + problems.join('\n- '));

  if (!fs.existsSync(ZIP_BIN)) throw new Error('The zip tool was not found at ' + ZIP_BIN + '.');
  const zipArgs = ['-q', '-r', '-X'];
  if (o.allowExisting && fs.existsSync(zip)) zipArgs.push('-FS');
  zipArgs.push(zip, '.');
  childProcess.execFileSync(ZIP_BIN, zipArgs, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });

  const inZip = zipEntries(zip);
  const want = listFiles(dir);
  if (JSON.stringify(inZip) !== JSON.stringify(want)) throw new Error('The zip does not hold exactly the build copy.');
  return { dir, zip, seedEntries: seed.entries.length, packageId: ids.packageId, appId: ids.appId };
}

function parseArgs(argv) {
  const out = { cmd: 'build', appDir: null, buildDir: null, stamp: null, seed: null };
  const names = { '--app-dir': 'appDir', '--build-dir': 'buildDir', '--stamp': 'stamp', '--seed': 'seed' };
  let i = 0;
  if (argv[0] && !argv[0].startsWith('--')) {
    out.cmd = argv[0];
    i = 1;
  }
  for (; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key || i + 1 >= argv.length) throw new Error('Unknown or incomplete option: ' + argv[i]);
    out[key] = argv[++i];
  }
  return out;
}

function main(argv, io) {
  const out = (io && io.out) || ((t) => process.stdout.write(t + '\n'));
  const err = (io && io.err) || ((t) => process.stderr.write(t + '\n'));
  try {
    const a = parseArgs(argv);
    if (a.cmd === 'package-id' || a.cmd === 'app-id' || a.cmd === 'signed-name') {
      const ids = appIdsFromDir(a.appDir || path.join(settingsLib.REPO_DIR, 'app'));
      if (a.cmd === 'signed-name') out(signedName(ids));
      else out(a.cmd === 'package-id' ? ids.packageId : ids.appId);
      return 0;
    }
    if (a.cmd !== 'build') throw new Error('Use: node mac/build-app.js build | package-id | app-id | signed-name');
    // FRAME_ART_BUILD_REUSE=1 is for the tests only: they rebuild into one fixed scratch folder.
    const r = build({
      appDir: a.appDir || path.join(settingsLib.REPO_DIR, 'app'),
      buildDir: a.buildDir,
      stamp: a.stamp,
      seedFile: a.seed,
      allowExisting: process.env.FRAME_ART_BUILD_REUSE === '1'
    });
    out(JSON.stringify(r));
    return 0;
  } catch (e) {
    err('Build stopped: ' + e.message);
    return 1;
  }
}

module.exports = {
  UNSIGNED_NAME, SEED_REL, FORBIDDEN, readAppIds, idProblems, signedName, appIdsFromDir, listFiles,
  checkBuild, zipEntries, build, main
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
