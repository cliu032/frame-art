#!/usr/bin/env node
/*
 * Frame Art - the seed maker.
 *
 * Turns the Mac's own upload record (the pictures sent to the TV from the Mac before this app
 * existed) into a seed for the app's record, so those pictures show as already on the TV.
 *
 * Inputs (paths on this Mac, never inside the repository):
 *  - the upload record: a JSON object keyed by the SHA-256 of the bytes sent, each entry with
 *    bytes, content_id, file_name and status (other fields are ignored, and the free-text
 *    "source" field is never read);
 *  - optionally a manifest: { files: [{ localFilename, siteFilename, sourceUrl, sha256 }] } that
 *    maps file names to the addresses the pictures came from.
 *
 * Output: the seed file (default ~/.frame-art/seed.json), outside the repository. mac/build-app.js
 * bundles it into the build copy only, as js/seed.js. The committed app/js/seed.js stays empty.
 *
 *   node mac/make-seed.js [--settings FILE] [--state FILE] [--manifest FILE] [--out FILE] [--seed-id ID]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const settingsLib = require('./settings.js');

const FORMAT = 'frame-art-seed';
const VERSION = 1;
const STATES = Object.freeze(['on-tv', 'unconfirmed']);
const EMPTY_SEED = Object.freeze({ format: FORMAT, version: VERSION, seedId: null, entries: Object.freeze([]) });
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_ENTRIES = 5000;

function titleFromFileName(name) {
  if (typeof name !== 'string' || name.trim() === '') return null;
  const base = name.split(/[\\/]/).pop();
  const stem = base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const title = stem.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return title === '' ? null : title.slice(0, 200);
}

function httpsOrNull(url) {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch (e) {
    return null;
  }
}

function manifestIndex(manifest) {
  const bySha = new Map();
  const byName = new Map();
  const files = manifest && Array.isArray(manifest.files) ? manifest.files : [];
  for (const f of files) {
    if (!f || typeof f !== 'object') continue;
    const url = httpsOrNull(f.sourceUrl);
    if (!url) continue;
    if (typeof f.sha256 === 'string' && HEX64.test(f.sha256.toLowerCase())) bySha.set(f.sha256.toLowerCase(), url);
    for (const n of [f.localFilename, f.siteFilename]) {
      if (typeof n === 'string' && n !== '' && !byName.has(n)) byName.set(n, url);
    }
  }
  return { bySha, byName };
}

function seedIdFor(entries) {
  const text = JSON.stringify(entries.map((e) => [e.sha256, e.contentId, e.state]));
  return 'seed-' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/*
 * convert(state, { seedId, sourceBase, manifest, now }) -> { seed, skipped }.
 * seedFromUploadState(state, opts) -> seed (the same, without the count of skipped entries).
 */
function convert(state, opts) {
  const o = opts || {};
  if (state === null || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('The upload record must be a JSON object keyed by SHA-256.');
  }
  const sourceBase = o.sourceBase ? httpsOrNull(o.sourceBase) : null;
  const index = manifestIndex(o.manifest);
  const entries = [];
  let skipped = 0;
  for (const key of Object.keys(state)) {
    const sha = key.toLowerCase();
    const rec = state[key];
    if (!HEX64.test(sha) || rec === null || typeof rec !== 'object' || Array.isArray(rec)) {
      skipped++;
      continue;
    }
    // Only these four fields are read. "source", times and other fields are never copied.
    const fileName = typeof rec.file_name === 'string' ? rec.file_name : null;
    const contentId = typeof rec.content_id === 'string' && rec.content_id.trim() !== '' ? rec.content_id.trim() : null;
    const bytes = Number.isInteger(rec.bytes) && rec.bytes > 0 ? rec.bytes : null;
    const status = rec.status;

    let sourceUrl = index.bySha.get(sha) || (fileName !== null ? index.byName.get(fileName) : undefined) || null;
    if (!sourceUrl && sourceBase && fileName !== null) {
      sourceUrl = httpsOrNull(sourceBase + encodeURIComponent(fileName.split(/[\\/]/).pop()));
    }
    entries.push({
      sha256: sha,
      contentId: contentId,
      title: titleFromFileName(fileName) || 'Untitled picture',
      sourceUrl: sourceUrl,
      bytes: bytes,
      state: status === 'verified' ? 'on-tv' : 'unconfirmed'
    });
  }
  if (entries.length > MAX_ENTRIES) throw new Error('The upload record has more than ' + MAX_ENTRIES + ' entries.');
  entries.sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
  const seed = {
    format: FORMAT,
    version: VERSION,
    seedId: o.seedId || seedIdFor(entries),
    madeAt: (o.now ? new Date(o.now()) : new Date()).toISOString(),
    entries: entries
  };
  return { seed, skipped };
}

function seedFromUploadState(state, opts) {
  return convert(state, opts).seed;
}

/* validateSeed(seed) -> problems[] */
function validateSeed(seed) {
  const problems = [];
  if (!seed || typeof seed !== 'object' || Array.isArray(seed)) return ['The seed must be a JSON object.'];
  if (seed.format !== FORMAT) problems.push('The seed format must be "' + FORMAT + '".');
  if (seed.version !== VERSION) problems.push('The seed version must be ' + VERSION + '.');
  if (!(seed.seedId === null || (typeof seed.seedId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(seed.seedId)))) {
    problems.push('The seed id must be short plain text, or null.');
  }
  if (!Array.isArray(seed.entries)) {
    problems.push('The seed entries must be a list.');
    return problems;
  }
  if (seed.seedId === null && seed.entries.length > 0) problems.push('A seed with entries needs a seed id.');
  if (seed.entries.length > MAX_ENTRIES) problems.push('The seed has too many entries.');
  const seen = new Set();
  seed.entries.forEach((e, i) => {
    const where = 'Seed entry ' + (i + 1);
    if (!e || typeof e !== 'object') { problems.push(where + ' is not an object.'); return; }
    if (typeof e.sha256 !== 'string' || !HEX64.test(e.sha256)) problems.push(where + ' needs a lower-case SHA-256.');
    else if (seen.has(e.sha256)) problems.push(where + ' repeats a SHA-256.');
    else seen.add(e.sha256);
    if (!STATES.includes(e.state)) problems.push(where + ' has an unknown state.');
    if (typeof e.title !== 'string' || e.title === '' || e.title.length > 200) problems.push(where + ' needs a title.');
    if (!(e.contentId === null || typeof e.contentId === 'string')) problems.push(where + ' has a bad content id.');
    if (!(e.sourceUrl === null || httpsOrNull(e.sourceUrl) !== null)) problems.push(where + ' has a bad source address.');
    if (!(e.bytes === null || (Number.isInteger(e.bytes) && e.bytes > 0))) problems.push(where + ' has a bad size.');
  });
  return problems;
}

function jsonForScript(value) {
  return JSON.stringify(value, null, 2).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029').replace(/<\//g, '<\\/');
}

/* seedScript(seed) -> the text of js/seed.js (global FrameArtSeed, module.exports under Node). */
function seedScript(seed) {
  const problems = validateSeed(seed);
  if (problems.length) throw new Error('The seed is not valid:\n- ' + problems.join('\n- '));
  const clean = { format: seed.format, version: seed.version, seedId: seed.seedId };
  if (typeof seed.madeAt === 'string') clean.madeAt = seed.madeAt;
  clean.entries = seed.entries.map((e) => ({
    sha256: e.sha256, contentId: e.contentId, title: e.title, sourceUrl: e.sourceUrl, bytes: e.bytes, state: e.state
  }));
  return [
    '/*',
    ' * Frame Art - the seed for the record of pictures already on the TV (global FrameArtSeed).',
    ' * The committed copy is always empty. mac/build-app.js writes the owner\'s own seed, made by',
    ' * mac/make-seed.js, into the build copy only. Never commit a copy with entries.',
    ' */',
    '(function (root, seed) {',
    '  \'use strict\';',
    '  function freeze(v) {',
    '    if (v && typeof v === \'object\') {',
    '      Object.keys(v).forEach(function (k) { freeze(v[k]); });',
    '      Object.freeze(v);',
    '    }',
    '    return v;',
    '  }',
    '  freeze(seed);',
    '  if (typeof module === \'object\' && module && module.exports) {',
    '    module.exports = seed;',
    '  } else {',
    '    root.FrameArtSeed = seed;',
    '  }',
    '}(typeof globalThis !== \'undefined\' ? globalThis : this, ' + jsonForScript(clean) + '));',
    ''
  ].join('\n');
}

function refuseInsideRepo(file, repoDir) {
  if (settingsLib.isInside(file, repoDir || settingsLib.REPO_DIR)) {
    throw new Error('The seed file must be outside the repository, so it can never be committed.');
  }
}

/* writeSeedFile(file, seed, { repoDir }) writes the JSON with owner-only permissions. */
function writeSeedFile(file, seed, opts) {
  const target = path.resolve(file);
  refuseInsideRepo(target, opts && opts.repoDir);
  const problems = validateSeed(seed);
  if (problems.length) throw new Error('The seed is not valid:\n- ' + problems.join('\n- '));
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, JSON.stringify(seed, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  return target;
}

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error('Could not read the ' + what + ': ' + path.basename(file));
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('The ' + what + ' is not valid JSON: ' + path.basename(file));
  }
}

function parseArgs(argv) {
  const out = { settings: null, state: null, manifest: null, out: null, seedId: null, sourceBase: null };
  const names = { '--settings': 'settings', '--state': 'state', '--manifest': 'manifest', '--out': 'out', '--seed-id': 'seedId', '--source-base': 'sourceBase' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key || i + 1 >= argv.length) {
      throw new Error('Use: node mac/make-seed.js [--settings FILE] [--state FILE] [--manifest FILE] [--out FILE] [--seed-id ID] [--source-base URL]');
    }
    out[key] = argv[++i];
  }
  return out;
}

/* main(argv, { log, err, now, repoDir, home }) -> exit code */
function main(argv, deps) {
  const d = deps || {};
  const log = d.log || ((t) => process.stdout.write(t + '\n'));
  const err = d.err || ((t) => process.stderr.write(t + '\n'));
  try {
    const args = parseArgs(argv);
    let seedSettings = null;
    const needSettings = !(args.state && args.out);
    if (needSettings || args.settings) {
      const s = settingsLib.load(args.settings || settingsLib.DEFAULT_FILE, { repoDir: d.repoDir, home: d.home });
      if (!s.seed && needSettings) {
        throw new Error('The settings have no "seed" part, so there is nothing to make. Add it, or give --state and --out.');
      }
      seedSettings = s.seed;
    }
    const pick = (arg, key) => (arg ? path.resolve(settingsLib.expandHome(arg, d.home)) : (seedSettings ? seedSettings[key] : null));
    const statePath = pick(args.state, 'uploadStatePath');
    const manifestPath = pick(args.manifest, 'manifestPath');
    const outPath = pick(args.out, 'seedFile');
    const seedId = args.seedId || (seedSettings && seedSettings.seedId) || null;
    const sourceBase = args.sourceBase || (seedSettings && seedSettings.sourceBase) || null;

    refuseInsideRepo(outPath, d.repoDir);
    const state = readJson(statePath, 'upload record');
    const manifest = manifestPath ? readJson(manifestPath, 'manifest') : null;
    const r = convert(state, { seedId, sourceBase, manifest, now: d.now });
    writeSeedFile(outPath, r.seed, { repoDir: d.repoDir });
    const onTv = r.seed.entries.filter((e) => e.state === 'on-tv').length;
    const withSource = r.seed.entries.filter((e) => e.sourceUrl !== null).length;
    log('Seed made: ' + r.seed.entries.length + ' pictures (' + onTv + ' confirmed on the TV, ' +
      (r.seed.entries.length - onTv) + ' not confirmed), ' + withSource + ' with a source address' +
      (r.skipped ? ', ' + r.skipped + ' unreadable entries left out' : '') + '.');
    log('Written outside the repository: ' + outPath);
    return 0;
  } catch (e) {
    err('Seed not made: ' + e.message);
    return e.code === 'missing' ? 2 : 1;
  }
}

module.exports = {
  FORMAT, VERSION, STATES, EMPTY_SEED, titleFromFileName, seedFromUploadState, convert, seedIdFor,
  validateSeed, seedScript, writeSeedFile, main
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
