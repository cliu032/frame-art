/*
 * The owner's standing limits, checked over the WHOLE repository: every file of every kind (code,
 * JSON, Markdown, HTML, XML, shell, pictures read as bytes), except this file itself, the .git and
 * node_modules folders, the git-ignored local settings file and git-ignored build folders.
 *
 * - None of the 13 names that delete, select or change art, change TV settings or press remote keys
 *   appears anywhere (case-sensitive substring, so the remote key prefix inside any word fails too).
 *   They are assembled from parts here, so this file never contains them either.
 * - The upload request name (also assembled from parts) appears on exactly two lines: the write
 *   allow-list definition in app/js/artlink.js, and the single guarded write call in
 *   app/js/artservice.js. Its upper-case and camel-case spellings appear nowhere.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SELF = path.resolve(__filename);
const SKIP_DIRS = new Set(['.git', 'node_modules']);
// git-ignored folders at the top that may hold build copies on the owner's Mac
const SKIP_TOP = new Set(['build', 'dist', '.frame-art']);
const SKIP_FILES = new Set([path.join(ROOT, 'mac', 'local-settings.json')]);

const FORBIDDEN = [
  ['delete', '_image'],
  ['delete', '_image_list'],
  ['select', '_image'],
  ['set_art', 'mode_status'],
  ['set_bright', 'ness'],
  ['set_color', '_temperature'],
  ['change', '_matte'],
  ['set_photo', '_filter'],
  ['set_auto_rotation', '_status'],
  ['set_slide', 'show_status'],
  ['set_favo', 'rite'],
  ['ms.remote', '.control'],
  ['KEY', '_']
].map((p) => p.join(''));

const UPLOAD = ['send', '_image'].join('');
const OTHER_SPELLINGS = [UPLOAD.toUpperCase(), ['send', 'Image'].join(''), ['Send', 'Image'].join(''), ['send', '-image'].join('')];

function walk(dir, top) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || (top && SKIP_TOP.has(entry.name))) { continue; }
      out.push(...walk(full, false));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      if (path.resolve(full) === SELF || SKIP_FILES.has(full)) { continue; }
      out.push(full);
    }
  }
  return out;
}

const FILES = walk(ROOT, true);
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

test('the walk covers the whole repository', () => {
  const names = FILES.map(rel);
  assert.ok(names.length > 20, names.length + ' files');
  for (const must of ['package.json', 'app/config.xml', 'app/js/artlink.js', 'app/js/artservice.js', 'test/core-static.test.js', 'test/helpers/fake-tv.js']) {
    assert.ok(names.includes(must), 'not walked: ' + must);
  }
  assert.ok(!names.includes('test/core-forbidden.test.js'), 'this file itself is left out');
  assert.ok(!names.some((n) => n.startsWith('.git/')));
  assert.equal(FORBIDDEN.length, 13);
  assert.ok(!FORBIDDEN.includes(UPLOAD));
});

test('none of the 13 forbidden names appears in any file', () => {
  const found = [];
  for (const f of FILES) {
    const text = fs.readFileSync(f).toString('latin1');
    for (const word of FORBIDDEN) {
      if (text.includes(word)) {
        found.push(rel(f) + ' (a forbidden name of ' + word.length + ' characters)');
      }
    }
  }
  assert.deepEqual(found, []);
});

test('the upload request name appears on exactly two lines: the write allow-list definition and the one guarded call', () => {
  const hits = [];
  for (const f of FILES) {
    const text = fs.readFileSync(f).toString('latin1');
    let at = text.indexOf(UPLOAD);
    while (at !== -1) {
      const lineStart = text.lastIndexOf('\n', at) + 1;
      const lineEnd = text.indexOf('\n', at);
      hits.push({ file: rel(f), line: text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim(), text, at });
      at = text.indexOf(UPLOAD, at + 1);
    }
  }
  assert.deepEqual(hits.map((h) => h.file), ['app/js/artlink.js', 'app/js/artservice.js'], 'found in: ' + hits.map((h) => h.file).join(', '));
  const def = hits[0];
  assert.equal(def.line, "'" + UPLOAD + "': Object.freeze(['file_type', 'conn_info', 'image_date', 'matte_id', 'portrait_matte_id', 'file_size'])");
  assert.match(def.text.slice(0, def.at).split('\n').slice(-2)[0], /^\s*var WRITE_ALLOW_LIST = Object\.freeze\(\{\s*$/,
    'the name is not inside the write allow-list definition');
  assert.equal(hits[1].line, "ArtLink.sendArtWrite(ws, '" + UPLOAD + "', fields, id, receiver.to, who, latch, itemId);");
});

test('the upload request name in other spellings appears nowhere', () => {
  for (const f of FILES) {
    const text = fs.readFileSync(f).toString('latin1');
    for (const w of OTHER_SPELLINGS) {
      assert.ok(!text.includes(w), rel(f) + ' has another spelling of the upload name');
    }
  }
});
