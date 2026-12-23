/*
 * File-level guards for the screens: the page loads exactly the app's own files in the right order
 * (plus the TV's built-in $WEBAPIS library), no inline script, no outside address; only the arrows,
 * Enter and Back are read; batch.confirm() and FrameBatch.create( once in main.js, inside
 * confirmBatch, run only for the 'confirm-batch' effect, which the state machine makes in one
 * place; pictures only from blob: addresses; no fetch, WebSocket or markup in the screens' files;
 * the style sheet loads nothing and uses large text; every page script loads as a classic script
 * and the page starts on Home; the icon is what tools/make-icon.js makes; the docs page is
 * self-contained.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createFakeDocument, textOf, pressKey } = require('./helpers/fake-dom.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const UI = ['app/js/ui-state.js', 'app/js/ui-view.js', 'app/js/main.js'];

function stripComments(text) {
  return text.replace(/\/\*[^]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, a) => a);
}

// The body of the function named name in code (from "function name(" to its closing line).
function functionBody(code, name) {
  const at = code.indexOf('function ' + name + '(');
  assert.ok(at !== -1, 'no function ' + name);
  const indent = /\n( *)$/.exec(code.slice(0, at))[1];
  const end = code.indexOf('\n' + indent + '}\n', at);
  return code.slice(at, end + indent.length + 3);
}

const PAGE_SCRIPTS = ['js/config.js', 'js/net.js', 'js/artlink.js', 'js/upload.js', 'js/env.js', 'js/artservice.js', 'js/record.js',
  'js/picture.js', 'js/canvas.js', 'js/batch.js', 'js/checks.js', 'js/listformat.js', 'js/framecrop.js', 'js/sources.js',
  'js/bundled-lists.js', 'js/seed.js', 'js/ui-state.js', 'js/ui-view.js', 'js/main.js'];

test('index.html loads exactly the expected files in the right order, no inline script, no outside address', () => {
  const html = read('app/index.html');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([^]*?)<\/script>/gi)];
  assert.deepEqual(scripts.map((m) => (/\bsrc="([^"]+)"/.exec(m[1]) || [])[1]), ['$WEBAPIS/webapis/webapis.js'].concat(PAGE_SCRIPTS));
  for (const m of scripts) {
    assert.equal(m[2].trim(), '', 'inline script in index.html');
    assert.equal(m[1].trim().split(/\s+/).length, 1, 'only a src attribute: ' + m[1]);
  }
  assert.equal((html.match(/<script\b/gi) || []).length, PAGE_SCRIPTS.length + 1);
  const links = [...html.matchAll(/<link\b([^>]*)>/gi)].map((m) => m[1]);
  assert.deepEqual(links.map((l) => (/\bhref="([^"]+)"/.exec(l) || [])[1]), ['css/app.css']);
  assert.ok(!/<style\b/i.test(html), 'no style block');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handlers');
  assert.ok(!/(https?:)?\/\/[a-z0-9]/i.test(html), 'no outside address');
  assert.ok(!/<(img|iframe|object|embed|audio|video|source)\b/i.test(html));
  assert.match(html, /<div id="app"><\/div>/);
  for (const s of PAGE_SCRIPTS.concat(['css/app.css'])) {
    assert.ok(fs.existsSync(path.join(ROOT, 'app', s)), 'missing app/' + s);
  }
  for (const never of ['rawsock.js', 'tls12.js', 'upload-worker.js', 'probe-worker.js']) {
    assert.ok(!html.includes(never), 'the page must not load ' + never);
  }
});

test('only the arrows, Enter and Back are read; no key is registered', () => {
  const S = require('../app/js/ui-state.js');
  assert.deepEqual(Object.keys(S.REMOTE_CODES).map(Number).sort((a, b) => a - b), [13, 37, 38, 39, 40, 10009]);
  for (const f of fs.readdirSync(path.join(ROOT, 'app', 'js')).map((n) => 'app/js/' + n).concat(['app/index.html', 'app/config.xml'])) {
    const t = read(f);
    assert.ok(!/registerKey|tvinputdevice|getSupportedKeys/.test(t), f + ' registers keys');
  }
  // key codes are named in one place only (REMOTE_CODES); main.js reads them only through keyName
  for (const f of UI) {
    const code = stripComments(read(f));
    const numbers = code.match(/\b10\d{3}\b/g) || [];
    assert.ok(!/keyCode\s*[!=]==?|case\s+(13|3[789]|40)\s*:/.test(code), f + ' compares key codes itself');
    if (f === 'app/js/ui-state.js') {
      assert.deepEqual(numbers, ['10009'], f);
    } else {
      assert.deepEqual(numbers, [], f + ' names a key code');
    }
  }
  const main = stripComments(read('app/js/main.js'));
  assert.equal((main.match(/FrameUiState\.keyName\(/g) || []).length, 2, 'keyDown and keyUp both go through keyName');
  assert.deepEqual(main.match(/\.keyCode\b/g), ['.keyCode', '.keyCode']);
  assert.ok(functionBody(main, 'keyDown').includes("if (!key) { return false; }"), 'other keys are left alone');
});

test('the one place that adds: batch.confirm() and FrameBatch.create( once, in confirmBatch, for the confirm-batch effect only', () => {
  const main = stripComments(read('app/js/main.js'));
  assert.equal((main.match(/batch\.confirm\(\)/g) || []).length, 1);
  assert.equal((main.match(/FrameBatch\.create\(/g) || []).length, 1);
  assert.equal((main.match(/\.confirm\(/g) || []).length, 1);
  const body = functionBody(main, 'confirmBatch');
  assert.ok(body.includes('batch.confirm();'));
  assert.ok(body.includes('batch = FrameBatch.create(items, {'));
  assert.ok(body.indexOf('FrameBatch.create(') < body.indexOf('batch.confirm();'));
  assert.ok(body.indexOf('batch.confirm();') < body.indexOf('batch.run('));
  assert.equal((main.match(/\.run\(/g) || []).length, 2, 'batch.run and FrameChecks.run only');
  // confirmBatch is called once, from the 'confirm-batch' case
  const calls = [...main.matchAll(/confirmBatch\(/g)].map((m) => main.slice(main.lastIndexOf('\n', m.index) + 1, main.indexOf('\n', m.index)).trim());
  assert.deepEqual(calls, ['function confirmBatch(effect) {', "case 'confirm-batch': confirmBatch(effect); break;"]);
  // the batch holds exactly the pictures the Confirm screen listed
  assert.ok(body.includes('var items = confirmItems;'));
  assert.ok(body.includes('items.every(function (it, i) { return it.id === ids[i]; })'));
  // nothing else in the screens' files reaches the write side
  for (const f of UI) {
    const code = stripComments(read(f));
    for (const bad of [/\.arm\s*\(/, /uploadOne\s*\(/, /sendArtWrite/, /newBatchLatch/, /sendArtRequest/, /\.send\s*\(/]) {
      assert.ok(!bad.test(code), f + ' has ' + bad);
    }
  }
  // the state machine makes 'confirm-batch' in one place: Enter on the Confirm screen
  const state = stripComments(read('app/js/ui-state.js'));
  assert.equal((state.match(/'confirm-batch'/g) || []).length, 1);
  const confirmKey = functionBody(state, 'confirmKey');
  assert.ok(confirmKey.includes("fx.push({ type: 'confirm-batch', id: cf.id, itemIds: cf.itemIds.slice() });"));
  assert.ok(/key === 'enter'\) \{\s*if \(repeat\) \{ return; \}/.test(confirmKey), 'a held Enter never confirms');
  assert.equal((main.match(/'confirm-batch'/g) || []).length, 1);
});

test('pictures on screen only from blob: addresses; the screens\' files fetch nothing and write no markup', () => {
  const view = stripComments(read('app/js/ui-view.js'));
  const srcSets = [...view.matchAll(/\.src\s*=/g)];
  assert.equal(srcSets.length, 1);
  const pic = functionBody(view, 'pictureFor');
  assert.ok(pic.includes('img.src = url;'));
  assert.ok(pic.indexOf("url.indexOf('blob:') !== 0) { return null; }") < pic.indexOf('img.src = url;'), 'checked before use');
  assert.ok(!/setAttribute\(\s*'src'/.test(view));
  const main = stripComments(read('app/js/main.js'));
  assert.ok(!/\.src\b/.test(main));
  assert.equal((main.match(/createObjectURL\(/g) || []).length, 1);
  assert.ok(functionBody(main, 'startPreview').includes('net.getBytes(item.previewUrl, { purpose: FrameSources.previewPurpose(item) })'));
  for (const f of UI) {
    const raw = read(f);
    const code = stripComments(raw);
    assert.ok(!/(^|[^\w$.])fetch\s*\(|\.fetch\s*\(/.test(code), f + ' calls fetch');
    assert.ok(!/new\s+[\w$.]*WebSocket\s*\(/.test(code), f + ' opens a WebSocket');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/.test(code), f + ' writes markup');
    assert.ok(!/XMLHttpRequest|importScripts|localStorage|sessionStorage|indexedDB|eval\(|new Function/.test(code), f);
    assert.ok(!/\b(?:https?|wss?):\/\//.test(raw), f + ' holds an address');
    assert.ok(!/filesystem/.test(raw), f);
    assert.ok(!/console\./.test(code), f + ' writes to the console');
  }
  assert.ok(stripComments(read('app/js/ui-state.js')).indexOf('document') === -1, 'the state machine has no page');
});

test('the style sheet loads nothing and uses large text', () => {
  const css = read('app/css/app.css');
  assert.ok(!/@import/i.test(css));
  assert.ok(!/url\s*\(/i.test(css));
  assert.ok(!/(https?:)?\/\//i.test(stripComments(css)));
  const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 10);
  for (const s of sizes) { assert.ok(s >= 28, 'font-size ' + s + 'px is too small to read from a sofa'); }
  assert.ok(!/font-size:\s*\d+(\.\d+)?(em|rem|pt|%)/.test(css), 'sizes in px only');
  assert.match(css, /\.focus \{[^}]*border-color: #ffffff[^}]*box-shadow: 0 0 0 6px/);
  // a notice is always one line, so a long one never pushes the Add button off the screen
  const notice = /(^|\n)\.notice \{([^}]*)\}/.exec(stripComments(css));
  assert.ok(notice, 'there is a .notice rule');
  assert.match(notice[2], /white-space: nowrap;/);
  assert.match(notice[2], /overflow: hidden;/);
  assert.match(notice[2], /text-overflow: ellipsis;/);
  // Home's small lines (a problem, the Allow hint) stay on one line each, so the collections are
  // never pushed off the screen
  const homeSmall = /(^|\n)\.home \.small \{([^}]*)\}/.exec(stripComments(css));
  assert.ok(homeSmall, 'there is a .home .small rule');
  assert.match(homeSmall[2], /white-space: nowrap;/);
  assert.match(homeSmall[2], /overflow: hidden;/);
  assert.match(homeSmall[2], /text-overflow: ellipsis;/);
  // greyed tiles: the picture, name and mark are dimmed, never the tile itself, so the focus border
  // and ring on a greyed tile stay at full strength
  const rules = [...stripComments(css).matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((x) => x.trim()), body: m[2] }));
  const greyed = rules.filter((r) => r.selectors.some((x) => x.includes('.on-tv')));
  assert.ok(greyed.length > 0);
  for (const r of greyed) {
    for (const sel of r.selectors) {
      if (/\.tile\.on-tv$/.test(sel)) {
        assert.ok(!/opacity|filter/.test(r.body), 'the greyed tile itself must not be dimmed: ' + sel);
      }
    }
  }
  for (const part of ['pic', 'name', 'mark']) {
    assert.ok(greyed.some((r) => r.selectors.includes('.tile.on-tv .' + part) && /opacity: 0\.45/.test(r.body)), part + ' is dimmed');
  }
  for (const r of rules.filter((x) => x.selectors.some((s) => /(^|\s)\.tile$/.test(s) || /\.tile\.focus$|^\.focus$/.test(s)))) {
    assert.ok(!/opacity/.test(r.body), 'no opacity on the tile or the focus ring: ' + r.selectors.join(', '));
  }
});

// Loads every page script into a sandbox page and boots it. withWindowApi: the sandbox window has
// addEventListener (as on the TV); without it, boot must still work (it then listens on the
// document only).
async function bootPage(withWindowApi) {
  const globals = {
    'js/config.js': 'FrameConfig', 'js/net.js': 'FrameNet', 'js/artlink.js': 'ArtLink', 'js/upload.js': 'ArtUpload', 'js/env.js': 'FrameEnv',
    'js/artservice.js': 'FrameArtService', 'js/record.js': 'FrameRecord', 'js/picture.js': 'FramePicture', 'js/canvas.js': 'FrameCanvas',
    'js/batch.js': 'FrameBatch', 'js/checks.js': 'FrameChecks', 'js/listformat.js': 'FrameListFormat', 'js/framecrop.js': 'FrameCrop',
    'js/sources.js': 'FrameSources', 'js/bundled-lists.js': 'FrameArtBundledLists', 'js/seed.js': 'FrameArtSeed',
    'js/ui-state.js': 'FrameUiState', 'js/ui-view.js': 'FrameUiView', 'js/main.js': 'FrameMain'
  };
  const doc = createFakeDocument();
  doc.readyState = 'loading';
  const fetched = [];
  // the window's own events (the page going away), as on the TV
  const winListeners = {};
  const sandbox = {
    URL, Blob, TextDecoder, TextEncoder, setTimeout, clearTimeout, btoa, crypto: globalThis.crypto, WeakMap, Promise, AbortController,
    document: doc,
    // no TV here: no network, no art channel
    fetch: (url) => { fetched.push(url); return Promise.reject(new TypeError('no network in this test')); },
    WebSocket: function () { throw new Error('no TV in this test'); }
  };
  if (withWindowApi) {
    sandbox.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); };
  }
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const s of PAGE_SCRIPTS) {
    const before = new Set(Object.keys(sandbox));
    vm.runInContext(read('app/' + s), sandbox, { filename: s });
    assert.deepEqual(Object.keys(sandbox).filter((k) => !before.has(k)), [globals[s]], s);
  }
  assert.equal((doc.listeners.DOMContentLoaded || []).length, 1, 'main.js waits for the page');
  doc.listeners.DOMContentLoaded[0]();
  const root = doc.getElementById('app');
  assert.match(textOf(root), /Connecting to the TV/);
  const end = Date.now() + 5000;
  while (!/Lists from the copy in the app/.test(textOf(root)) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.match(textOf(root), /Lists from the copy in the app \(GitHub could not be read\)\./);
  assert.match(textOf(root), /TV link: not working/);
  assert.deepEqual(fetched, [sandbox.FrameConfig.LIST_BASE + 'index.json']);
  // the arrows move, other keys are not taken
  assert.equal(pressKey(doc, 40), true);
  assert.equal(pressKey(doc, 403), false);
  assert.equal(pressKey(doc, 10009, { repeat: true }), true, 'Back is taken, but a held Back does not leave');
  return { doc, winListeners };
}

test('every page script loads as a classic script in page order, sets its own global, and the page starts on Home', async () => {
  // a page with no window listener API: boot still works and listens on the document only
  const { doc } = await bootPage(false);
  assert.equal((doc.listeners.visibilitychange || []).length, 1);
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.listeners.visibilitychange[0]();
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.listeners.visibilitychange[0]();
  assert.equal(pressKey(doc, 40), true);
});

test('booted with a window listener API, the page listens for being hidden and for going away', async () => {
  const { doc, winListeners } = await bootPage(true);
  // hidden, gone and shown again: listened for once each, nothing breaks, no page is asked
  assert.equal((doc.listeners.visibilitychange || []).length, 1);
  assert.equal((doc.listeners.keydown || []).length >= 1, true);
  assert.equal((doc.listeners.keyup || []).length >= 1, true);
  assert.equal((winListeners.pagehide || []).length, 1);
  assert.equal((winListeners.beforeunload || []).length, 1);
  assert.deepEqual(Object.keys(winListeners).sort(), ['beforeunload', 'pagehide']);
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.listeners.visibilitychange[0]();
  winListeners.pagehide[0]();
  assert.equal(winListeners.beforeunload[0](), undefined, 'never asks the owner to stay');
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.listeners.visibilitychange[0]();
  assert.equal(pressKey(doc, 40), true);
});

test('app/icon.png is the 512 x 423 picture tools/make-icon.js makes', () => {
  const { makeIcon, WIDTH, HEIGHT } = require('../tools/make-icon.js');
  const png = fs.readFileSync(path.join(ROOT, 'app', 'icon.png'));
  assert.equal(WIDTH, 512);
  assert.equal(HEIGHT, 423);
  assert.equal(png.readUInt32BE(16), 512);
  assert.equal(png.readUInt32BE(20), 423);
  assert.ok(png.equals(makeIcon()), 'run node tools/make-icon.js again');
});

test('docs/index.html is short, self-contained and plain; the README says what the app never does', () => {
  const html = read('docs/index.html');
  assert.ok(!/<script\b/i.test(html), 'no scripts');
  assert.ok(!/<(img|iframe|object|embed|video|audio)\b/i.test(html), 'no pictures or frames');
  assert.ok(!/<link\b/i.test(html), 'no outside style sheets or fonts');
  assert.ok(!/@import|url\s*\(/i.test(html));
  const srcs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) {
    const repo = 'https://github.com/cliu032/frame-art';
    assert.ok(s === repo || s.startsWith(repo + '/') || s.startsWith(repo + '#') || s.startsWith('#'), 'only links to the repository: ' + s);
  }
  assert.ok(html.length < 12000, 'short');
  const readme = read('README.md');
  for (const must of ['mac/install.sh', 'mac/README.md', 'lists/README.md', 'tools/cleveland-list.js', 'Developer Mode', 'No licence chosen yet', 'Frame Crop']) {
    assert.ok(readme.includes(must), 'README.md should mention ' + must);
  }
  for (const text of [readme, html]) {
    assert.match(text, /never/i);
    assert.match(text, /not document/i, 'says the TV channel is not documented');
    // what to do when the art service stops answering, and not to update while adding
    assert.match(text, /Art Mode for a moment/);
    assert.match(text, /adding pictures/);
  }
  assert.match(readme, /never switches the TV to Art Mode/);
  // Frame Crop's picture service (1.2.1), with white space made single as the sentences wrap
  const flat = readme.replace(/\s+/g, ' ');
  for (const must of ['It never asks Wikimedia itself.', 'Most of these pictures are 1280 pixels wide',
    'asks the service nothing more until it is started again', 'two requests one right after the other',
    'before the app can check where it ended', 'one that would need more than 1.5 times (every landscape or square one) is not sent',
    'The line under the grid says which way a picture goes once its preview is in.']) {
    assert.ok(flat.includes(must), 'README.md should say: ' + must);
  }
});
