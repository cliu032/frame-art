'use strict';
/*
 * The repository is public. This test walks every file in it (skipping .git, node_modules and
 * the files .gitignore keeps out) and fails when something personal or private shows up:
 * home folder paths, e-mail addresses, private network addresses, long hex fingerprints or
 * device ids, a token with a value, or a certificate, profile or package file.
 *
 * Every pattern below is built at run time, so this file never holds a match itself.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO_DIR = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules']);

const REQUIRED_IGNORES = [
  'mac/local-settings.json', '.frame-art/', '*.seed.json', 'seed.json', 'build/', 'dist/',
  '*.wgt', '*.zip', '*.p12', '*.pem', '*.crt', '*.cer', 'profiles.xml', 'node_modules/', '.DS_Store',
  // Tizen signing output: the distributor certificate in it is issued for the TV's device id
  'author-signature.xml', 'signature*.xml', '.sign/', '*.der', '*.csr'
];

/* ---- a small .gitignore reader (no negation, which the file does not use) ---- */

function globToRegExp(glob) {
  let out = '';
  for (const ch of glob) {
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[\\^$.|+(){}[\]]/g, '\\$&');
  }
  return new RegExp('^' + out + '$');
}

function readIgnore() {
  const file = path.join(REPO_DIR, '.gitignore');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const rules = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    let p = line;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.slice(0, -1);
    const anchored = p.includes('/');
    if (p.startsWith('/')) p = p.slice(1);
    rules.push({ line, negated: line.startsWith('!'), dirOnly, anchored, re: globToRegExp(p) });
  }
  return rules;
}

function ignored(rules, rel, isDir) {
  const base = rel.split('/').pop();
  return rules.some((r) => {
    if (r.dirOnly && !isDir) return false;
    return r.anchored ? r.re.test(rel) : r.re.test(base);
  });
}

function walk(rules) {
  const files = [];
  const visit = (abs, rel) => {
    for (const name of fs.readdirSync(abs).sort()) {
      const a = path.join(abs, name);
      const r = rel ? rel + '/' + name : name;
      const st = fs.lstatSync(a);
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || ignored(rules, r, true)) continue;
        visit(a, r);
      } else if (!ignored(rules, r, false)) {
        files.push(r);
      }
    }
  };
  visit(REPO_DIR, '');
  return files;
}

/* ---- the patterns ---- */

const HOME_PATHS = ['/' + 'Users' + '/', '/' + 'home' + '/'];
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const RESERVED_MAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|invalid|test|localhost)$/i;
const IPV4 = /(?<![0-9.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![0-9]|\.[0-9])/g;
const HEX64 = new RegExp('(?<![0-9A-Fa-f])[0-9A-Fa-f]{' + 64 + '}(?![0-9A-Fa-f])', 'g');
const MAC_ADDR = /(?<![0-9A-Fa-f:])[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}(?![0-9A-Fa-f:])/g;
const TOKEN = new RegExp('\\b' + 'tok' + 'en' + '["\']?\\s*[:=]\\s*["\']?([A-Za-z0-9._+/-]{8,})', 'gi');
const BAD_FILE = /\.(p12|pem|crt|cer|key|der|csr|wgt|zip|tpk|mobileprovision|keystore|jks)$/i;
const BAD_NAMES = new Set(['profiles.xml', 'local-settings.json', 'seed.json', 'author-signature.xml']);
const SIGNATURE_FILE = /^signature\d*\.xml$/i;

/* A certificate, signature, profile, package or settings file, by its name alone. */
function badFileName(base) {
  return BAD_FILE.test(base) || BAD_NAMES.has(base) || SIGNATURE_FILE.test(base);
}

function isPrivate(a, b) {
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/*
 * The only address literals the repository may hold: 127.0.0.1 and the documentation ranges
 * 192.0.2.x and 203.0.113.x. The art API version strings (such as 6.0.0.0 and 5.0.1.0) look like
 * addresses and are allowed where a version is meant. Any other address a test needs is built
 * at run time from its parts.
 */
function isAllowedAddress(n, raw) {
  if (n[0] === 127 && n[1] === 0 && n[2] === 0 && n[3] === 1) return true;
  if (n[0] === 192 && n[1] === 0 && n[2] === 2) return true;
  if (n[0] === 203 && n[1] === 0 && n[2] === 113) return true;
  return /^[1-9]\.0\.[01]\.0$/.test(raw);
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/* findings(rel, text) -> [ 'file:line: what' ] */
function findings(rel, text) {
  const out = [];
  const inTests = rel.startsWith('test/');
  const add = (index, what) => out.push(rel + ':' + lineOf(text, index) + ': ' + what);
  for (const h of HOME_PATHS) {
    let i = text.indexOf(h);
    while (i !== -1) {
      add(i, 'a home folder path');
      i = text.indexOf(h, i + 1);
    }
  }
  for (const m of text.matchAll(EMAIL)) {
    if (!RESERVED_MAIL_DOMAIN.test(m[1])) add(m.index, 'an e-mail address');
  }
  for (const m of text.matchAll(IPV4)) {
    const n = m.slice(1, 5).map(Number);
    if (n.every((x) => x <= 255) && isPrivate(n[0], n[1])) add(m.index, 'a private network address (use 192.0.2.x)');
    else if (!isAllowedAddress(n, m[0])) add(m.index, 'an address other than 127.0.0.1, 192.0.2.x or 203.0.113.x (build it at run time)');
  }
  if (!inTests) {
    for (const m of text.matchAll(HEX64)) add(m.index, 'a 64-character hex string (a fingerprint or key?)');
    for (const m of text.matchAll(MAC_ADDR)) add(m.index, 'a device hardware address');
    for (const m of text.matchAll(TOKEN)) {
      if (/[0-9]/.test(m[1])) add(m.index, 'a token with a value');
    }
  }
  return out;
}

/* ---- the checks ---- */

test('the pattern checks catch what they should (made-up samples built at run time)', () => {
  const home = HOME_PATHS[0] + 'someone/x';
  const mail = ['someone', 'mail.co'].join('@');
  const okMail = ['someone', 'example.com'].join('@');
  const priv = [192, 168, 1, 20].join('.');
  const priv2 = [172, 20, 0, 1].join('.');
  const doc = [192, 0, 2, 10].join('.');
  const hex = 'ab'.repeat(32);
  const mac = ['a0', 'b1', 'c2', 'd3', 'e4', 'f5'].join(':');
  const tok = 'tok' + 'en' + ': "12345678"';
  const sample = [home, mail, okMail, priv, priv2, doc, '6.0.0.0', '127.0.0.1', hex, mac, tok, 'tok' + 'en: tokenFromConnect'].join('\n');
  const f = findings('app/js/x.js', sample).map((t) => t.replace(/^app\/js\/x\.js:\d+: /, ''));
  assert.deepEqual(f, [
    'a home folder path',
    'an e-mail address',
    'a private network address (use 192.0.2.x)',
    'a private network address (use 192.0.2.x)',
    'a 64-character hex string (a fingerprint or key?)',
    'a device hardware address',
    'a token with a value'
  ]);
  // In tests, made-up hex values and tokens are allowed; private addresses and home paths are not.
  const t = findings('test/x.test.js', sample);
  assert.equal(t.length, 4);
  // Any other address literal is refused everywhere; version strings and the allowed ranges are not.
  const others = [[8, 8, 8, 8], [0, 0, 0, 0], [127, 0, 0, 2], [192, 0, 3, 1], [172, 32, 0, 1], [203, 0, 114, 1]].map((p) => p.join('.'));
  for (const rel of ['app/js/x.js', 'test/x.test.js']) {
    const o = findings(rel, others.join('\n')).map((x) => x.replace(/^[^:]+:\d+: /, ''));
    assert.deepEqual(o, others.map(() => 'an address other than 127.0.0.1, 192.0.2.x or 203.0.113.x (build it at run time)'), rel);
    const fine = ['6.0.0.0', '5.0.1.0', '4.0.0.0', '127.0.0.1', [192, 0, 2, 40].join('.'), [203, 0, 113, 9].join('.')].join('\n');
    assert.deepEqual(findings(rel, fine), [], rel);
  }
  assert.ok(ignored(readIgnore(), 'mac/local-settings.json', false));
  assert.ok(ignored(readIgnore(), 'some/where/out.wgt', false));
  assert.ok(ignored(readIgnore(), 'build', true));
  assert.ok(!ignored(readIgnore(), 'mac/local-settings.example.json', false));
  assert.ok(!ignored(readIgnore(), 'app/js/seed.js', false));
  // Tizen signing output is kept out, wherever tz pack or Tizen Studio writes it
  for (const f of ['app/author-signature.xml', 'app/signature1.xml', 'signature2.xml', 'app/signature.xml', 'x/dist.der', 'x/req.csr', 'app/.project', 'app/.tproject']) {
    assert.ok(ignored(readIgnore(), f, false), f + ' is git-ignored');
  }
  assert.ok(ignored(readIgnore(), 'app/.sign', true));
  for (const base of ['author-signature.xml', 'signature1.xml', 'signature12.xml', 'signature.xml', 'dist.der', 'req.csr', 'profiles.xml']) {
    assert.ok(badFileName(base), base + ' is refused by name');
  }
  for (const base of ['config.xml', 'signatures.xml', 'my-signature1.xml', 'index.html']) {
    assert.ok(!badFileName(base), base + ' is fine');
  }
});

test('.gitignore keeps the private and generated files out', () => {
  const rules = readIgnore();
  const lines = rules.map((r) => r.line);
  for (const want of REQUIRED_IGNORES) assert.ok(lines.includes(want), '.gitignore has ' + want);
  assert.ok(!rules.some((r) => r.negated), 'no ! lines');
});

test('no personal or private data anywhere in the repository', () => {
  const rules = readIgnore();
  const files = walk(rules);
  assert.ok(files.includes('mac/install.sh'), 'the walk sees the repository');
  const problems = [];
  for (const rel of files) {
    const base = rel.split('/').pop();
    if (badFileName(base)) problems.push(rel + ': a certificate, signature, profile, package or settings file');
    const st = fs.statSync(path.join(REPO_DIR, rel));
    if (st.size > 32 * 1024 * 1024) {
      problems.push(rel + ': too big to check');
      continue;
    }
    const text = fs.readFileSync(path.join(REPO_DIR, rel)).toString('latin1');
    problems.push(...findings(rel, text));
  }
  assert.deepEqual(problems, []);
});

test('the committed app/js/seed.js has zero entries', () => {
  const file = path.join(REPO_DIR, 'app', 'js', 'seed.js');
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
  const seed = sandbox.FrameArtSeed;
  assert.equal(seed.format, 'frame-art-seed');
  assert.equal(seed.seedId, null);
  assert.equal(seed.entries.length, 0);
});
