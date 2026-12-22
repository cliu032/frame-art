'use strict';
/*
 * Nothing copied from the art website. The repository is public, and Frame Crop is read live only:
 * no copy of its site map, no list of its artist page names, no picture names may ever be put here.
 * This test walks every file in the repository (skipping .git, node_modules and the files
 * .gitignore keeps out, as test/mac-privacy.test.js does) and fails on:
 *   (a) an artist page address whose name is not one the repository may hold: the artist names of
 *       the framecrop entries of lists/index.json, invented names (example-..., made-up-...,
 *       another-example-...), and the single invented name "painter";
 *   (b) a file with more than 10 different such names (generated made-up-painter-N names aside);
 *   (c) site map markup (urlset, sitemapindex, loc) outside the test files and the app's one
 *       reader, app/js/framecrop.js, which holds each of its two tag tests once;
 *   (d) the site map namespace (sitemaps.org) anywhere in app/;
 *   (e) any other page of the site ('/collections/<name>', '/community/<name>') whose name is not
 *       an invented one.
 * An address is found also when its slashes are written JSON-escaped ('\/') or percent-encoded
 * ('%2F'). A pasted list of the site's artist addresses fails (a) and (b). Bare names with no
 * address are covered by the written rule in lists/README.md.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_DIR = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules']);

/* ---- the same small .gitignore reader as test/mac-privacy.test.js ---- */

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
    rules.push({ dirOnly, anchored, re: globToRegExp(p) });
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

function walk() {
  const rules = readIgnore();
  const files = [];
  const visit = (abs, rel) => {
    for (const name of fs.readdirSync(abs).sort()) {
      const a = path.join(abs, name);
      const r = rel ? rel + '/' + name : name;
      const st = fs.lstatSync(a);
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || ignored(rules, r, true)) continue;
        visit(a, r);
      } else if (st.isFile() && !ignored(rules, r, false)) {
        files.push(r);
      }
    }
  };
  visit(REPO_DIR, '');
  return files;
}

const FILES = walk();
const read = (rel) => fs.readFileSync(path.join(REPO_DIR, rel), 'utf8');
const TEXT = new Map(FILES.filter((f) => !/\.(png|jpe?g|ico|gif|webp)$/i.test(f)).map((f) => [f, read(f)]));

// Only lower-case names can be the website's artist pages (the app's own page rule).
const SEP = '(?:\\\\?/|%2[Ff])';
const ARTIST_ADDRESS = new RegExp(SEP + 'artists' + SEP + '([a-z0-9][a-z0-9-]*)', 'g');
const OTHER_PAGE = new RegExp(SEP + '(collections|community)' + SEP + '([A-Za-z0-9][A-Za-z0-9-]*)', 'g');
const invented = (name) => name.startsWith('example-') || name.startsWith('made-up-') || name.startsWith('another-example-');
const INDEX_NAMES = JSON.parse(read('lists/index.json')).collections
  .filter((c) => c && c.kind === 'framecrop' && typeof c.artist === 'string').map((c) => c.artist);
const GENERATED = /^made-up-painter-\d+$/;

function allowedName(name) {
  return INDEX_NAMES.includes(name) ||
    name.startsWith('example-') || name.startsWith('made-up-') || name.startsWith('another-example-') ||
    // the one bare invented name, in the existing address check of test/core-config.test.js
    name === 'painter';
}

const isTestFile = (f) => f.startsWith('test/');

test('the walk sees the repository', () => {
  for (const f of ['lists/index.json', 'app/js/framecrop.js', 'test/helpers/sources-fixtures.js', 'README.md']) {
    assert.ok(TEXT.has(f), f);
  }
  assert.ok(!FILES.some((f) => f.startsWith('.git/') || f.startsWith('node_modules/')));
  assert.ok(INDEX_NAMES.length >= 1);
});

test('(a) every artist page address names an index artist or an invented name', () => {
  const bad = [];
  for (const [f, text] of TEXT) {
    for (const m of text.matchAll(ARTIST_ADDRESS)) {
      if (!allowedName(m[1])) { bad.push(f + ': ' + m[0]); }
    }
  }
  assert.deepEqual(bad, []);
});

test('(b) no file holds more than 10 different artist page names', () => {
  for (const [f, text] of TEXT) {
    const names = new Set();
    for (const m of text.matchAll(ARTIST_ADDRESS)) {
      if (!GENERATED.test(m[1])) { names.add(m[1]); }
    }
    assert.ok(names.size <= 10, f + ' holds ' + names.size + ' artist page names');
  }
});

test('(c) site map markup only in the tests and in the app\'s one reader', () => {
  for (const [f, text] of TEXT) {
    if (isTestFile(f)) { continue; }
    const urlset = (text.match(/<urlset/g) || []).length;
    const index = (text.match(/<sitemapindex/g) || []).length;
    if (f === 'app/js/framecrop.js') {
      assert.equal(urlset, 1, 'the reader tests for urlset once');
      assert.equal(index, 1, 'the reader tests for sitemapindex once');
    } else {
      assert.equal(urlset, 0, f + ' holds site map markup');
      assert.equal(index, 0, f + ' holds site map markup');
    }
    assert.equal(/<loc\s*>/i.test(text), false, f + ' holds a site map entry');
  }
});

test('(d) no file in app/ holds the site map namespace', () => {
  for (const [f, text] of TEXT) {
    if (f.startsWith('app/')) { assert.equal(text.indexOf('sitemaps.org'), -1, f); }
  }
});

test('(e) every other page of the site named anywhere has an invented name', () => {
  const bad = [];
  for (const [f, text] of TEXT) {
    for (const m of text.matchAll(OTHER_PAGE)) {
      if (!invented(m[2])) { bad.push(f + ': ' + m[0]); }
    }
  }
  assert.deepEqual(bad, []);
});

test('the rules catch a pasted list (made-up stand-ins for real names)', () => {
  // stand-ins only: names a real list might hold are replaced by plain made-up words here
  const pasted = ['alpha-beta', 'gamma-delta', 'epsilon-zeta', 'eta-theta', 'iota-kappa', 'lambda-mu',
    'nu-xi', 'omicron-pi', 'rho-sigma', 'tau-upsilon', 'phi-chi']
    .map((n) => '<url><loc>https://art.framecrop.app/artists/' + n + '</loc></url>').join('\n');
  const names = [...pasted.matchAll(ARTIST_ADDRESS)].map((m) => m[1]);
  assert.equal(names.length, 11);
  assert.ok(names.every((n) => !allowedName(n)), '(a) refuses every one');
  assert.ok(new Set(names).size > 10, '(b) refuses the count');
  assert.ok(/<loc\s*>/i.test(pasted), '(c) refuses the markup outside the tests');
  // the same addresses written JSON-escaped or percent-encoded are found too
  // (each address is put together from parts, so this file does not trip its own rules)
  const at = (sep, kind, name) => [kind, name].map((x) => sep + x).join('');
  const escaped = JSON.stringify({ u: 'https://art.framecrop.app' + at('/', 'artists', 'alpha-beta') }).replace(/\//g, '\\/');
  assert.ok(escaped.includes('\\/artists\\/'), escaped);
  assert.deepEqual([...escaped.matchAll(ARTIST_ADDRESS)].map((m) => m[1]), ['alpha-beta']);
  assert.deepEqual([...('https%3A%2F%2Fart.framecrop.app' + at('%2F', 'artists', 'gamma-delta')).matchAll(ARTIST_ADDRESS)].map((m) => m[1]), ['gamma-delta']);
  // (e): other pages of the site with names that are not invented
  const others = [at('/', 'collections', 'alpha-beta'), at('\\/', 'community', '0a1b2c3d-made-up'), at('%2F', 'collections', 'gamma')].join(' ');
  assert.deepEqual([...others.matchAll(OTHER_PAGE)].map((m) => m[2]).filter((n) => !invented(n)), ['alpha-beta', '0a1b2c3d-made-up', 'gamma']);
  assert.ok(invented('made-up-set') && invented('made-up-post'));
  // and lets the invented names through
  assert.ok(['example-painter', 'made-up-landscapist', 'another-example-painter', 'made-up-painter-42', 'painter', 'claude-monet'].every(allowedName));
});

test('lists/README.md states the rule for bare names', () => {
  assert.match(read('lists/README.md'),
    /Never commit a list of artist names or page names from the Frame Crop website, in any form\./);
});
