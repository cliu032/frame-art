/*
 * File-level guards over app/js (ported from the owner's test app and extended for Frame Art):
 * one WebSocket send, one raw send, one raw socket create, one upload call, one batch latch, one
 * arming inside batch confirm; fetch only in net.js, new WebSocket only in artservice.js,
 * tizen.filesystem only in record.js; banned APIs; the Worker files and their importScripts lists;
 * no addresses outside the allowed list; config.xml as planned.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const FrameConfig = require('../app/js/config.js');

const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'app', 'js');
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Every script in app/js as it is now (the screens' files may not exist yet; they are checked when they do).
const APP_JS = fs.readdirSync(JS).filter((n) => n.endsWith('.js')).map((n) => path.join(JS, n));
const CORE = ['config.js', 'net.js', 'artlink.js', 'tls12.js', 'rawsock.js', 'upload.js', 'upload-worker.js', 'probe-worker.js',
  'env.js', 'artservice.js', 'record.js', 'picture.js', 'canvas.js', 'batch.js', 'checks.js'].map((n) => 'app/js/' + n);

// Code without comments, so a word in a comment never counts as a use.
function stripComments(text) {
  return text.replace(/\/\*[^]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, a) => a);
}

function hitsOf(re, files = APP_JS) {
  const hits = [];
  for (const f of files) {
    const text = stripComments(fs.readFileSync(f, 'utf8'));
    const r = new RegExp(re.source, 'g');
    let m;
    while ((m = r.exec(text)) !== null) {
      hits.push({ file: rel(f), index: m.index, text, match: m[0] });
    }
  }
  return hits;
}

// The name of the function a match sits in (the nearest "function name(" before it).
function enclosingFunction(hit) {
  const before = hit.text.slice(0, hit.index);
  const m = /function\s+([A-Za-z0-9_$]+)\s*\(/.exec(before.slice(before.lastIndexOf('function ')));
  return m ? m[1] : null;
}

test('the core files are all there', () => {
  for (const f of CORE.concat(['app/config.xml', 'package.json'])) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), 'missing ' + f);
  }
});

test('exactly two socket sends in app/js: sendArtRequest (the art WebSocket) and writeAll (the raw socket)', () => {
  const hits = hitsOf(/\.send\s*\(/);
  assert.deepEqual(hits.map((h) => h.file).sort(), ['app/js/artlink.js', 'app/js/rawsock.js']);
  const ws = hits.find((h) => h.file === 'app/js/artlink.js');
  assert.equal(enclosingFunction(ws), 'sendArtRequest');
  const raw = hits.find((h) => h.file === 'app/js/rawsock.js');
  assert.equal(enclosingFunction(raw), 'writeAll');
  const rawsock = read('app/js/rawsock.js');
  const body = rawsock.slice(rawsock.indexOf('async function writeAll('), rawsock.indexOf('Connection.prototype.write = '));
  assert.ok(/^[^]{0,80}\{\s*if \(this\.sealed\) \{\s*throw/.test(body.slice(body.indexOf('writeAll('))), 'writeAll does not refuse first when sealed');
  assert.deepEqual(hitsOf(/\b(sendTo|sendMsg|SocketsHostBindings)\b/).map((h) => h.file), []);
});

test('exactly one raw socket create (openRaw, after the target check); the extension is called only in rawsock.js', () => {
  const creates = hitsOf(/\b(?:SM|SocketsManager)\.create\s*\(/);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].file, 'app/js/rawsock.js');
  assert.equal(enclosingFunction(creates[0]), 'openRaw');
  const text = read('app/js/rawsock.js');
  const fn = text.slice(text.indexOf('async function openRaw('), text.indexOf('SM.create('));
  assert.ok(fn.indexOf('checkTarget(host, port, allowed);') !== -1, 'openRaw does not check the target before creating');
  // any other .create( is one of the app's own module factories (FrameNet.create and the like)
  for (const h of hitsOf(/([A-Za-z_$][\w$]*)\.create\s*\(/)) {
    const receiver = /([A-Za-z_$][\w$]*)\.create/.exec(h.match)[1];
    assert.ok(receiver === 'SM' || /^Frame[A-Z][A-Za-z]*$/.test(receiver), h.file + ' calls ' + receiver + '.create(');
  }
  for (const h of hitsOf(/SocketsManager\.[a-zA-Z]+\s*\(|\bSM\.[a-zA-Z]+\s*\(/)) {
    assert.equal(h.file, 'app/js/rawsock.js', h.file + ' calls the socket extension');
  }
  assert.deepEqual(hitsOf(/RawSock\.openRaw\s*\(/).map((h) => h.file), ['app/js/upload-worker.js']);
});

test('one upload call, one batch latch, one arming inside batch confirm', () => {
  assert.deepEqual(hitsOf(/ArtLink\.sendArtWrite\s*\(/).map((h) => h.file), ['app/js/artservice.js']);
  assert.deepEqual(hitsOf(/\bsendArtWrite\s*\(/).map((h) => h.file).sort(), ['app/js/artlink.js', 'app/js/artservice.js'],
    'only the definition and the one call');
  assert.deepEqual(hitsOf(/ArtLink\.newBatchLatch\s*\(/).map((h) => h.file), ['app/js/batch.js']);
  assert.deepEqual(hitsOf(/\bnewBatchLatch\s*\(/).map((h) => h.file).sort(), ['app/js/artlink.js', 'app/js/batch.js']);
  const arms = hitsOf(/\.arm\s*\(/);
  assert.deepEqual(arms.map((h) => h.file), ['app/js/batch.js']);
  assert.equal(enclosingFunction(arms[0]), 'confirm');
  const batch = read('app/js/batch.js');
  assert.ok(/function confirm\(\) \{\s*if \(confirmed\) \{\s*return;\s*\}\s*confirmed = true;\s*latch\.arm\(\);\s*\}/.test(batch), 'confirm arms once only');
  // uploadOne is called once, in batch.js, and nowhere in a loop of its own
  assert.deepEqual(hitsOf(/\.uploadOne\s*\(/).map((h) => h.file), ['app/js/batch.js']);
  const svc = stripComments(read('app/js/artservice.js'));
  const upload = svc.slice(svc.indexOf('function uploadOne('), svc.indexOf('return s.waitFor(function () {\n      if (s.opened)'));
  assert.ok(!/\b(for|while)\s*\([^)]*\)\s*\{[^}]*sendArtWrite/.test(upload), 'sendArtWrite inside a loop');
  assert.equal((upload.match(/ArtLink\.sendArtWrite\(/g) || []).length, 1);
  assert.equal((upload.match(/runWorker\(/g) || []).length, 1, 'one Worker per picture');
});

test('the write guard checks in order, marks the picture used before the one send, and WRITE_GATE never leaves artlink.js', () => {
  const art = read('app/js/artlink.js');
  const fn = art.slice(art.indexOf('function sendArtWrite('), art.indexOf('// ---------------------------------------------------------------- parsing'));
  const order = ['var st = latchState(latch);', 'if (!st) {', 'if (!st.armed) {', 'if (st.stopped) {', 'hasOwnProperty.call(st.ids, itemId)',
    'if (st.ids[itemId] === true) {', 'buildArtWrite(', 'socket.readyState !== WS_OPEN', 'st.ids[itemId] = true;', 'sendArtRequest.call(WRITE_GATE, '];
  let last = -1;
  for (const o of order) {
    const at = fn.indexOf(o);
    assert.ok(at > last, 'out of order or missing: ' + o);
    last = at;
  }
  assert.ok(!/\.send\s*\(/.test(fn));
  const code = stripComments(art);
  const body = (name) => {
    const at = code.indexOf('  function ' + name + '(');
    return code.slice(at, code.indexOf('\n  }\n', at) + 4);
  };
  const inside = body('sendArtRequest') + body('sendArtWrite');
  assert.equal((code.match(/WRITE_GATE/g) || []).length, (inside.match(/WRITE_GATE/g) || []).length + 1);
  assert.equal((code.match(/var WRITE_GATE = \{ message: null \};/g) || []).length, 1);
  assert.ok(!/WRITE_GATE\s*:/.test(code));
  assert.ok(!/LATCHES\s*:/.test(code), 'the latch states are never exported');
  for (const f of APP_JS.filter((x) => !x.endsWith('artlink.js'))) {
    assert.ok(!fs.readFileSync(f, 'utf8').includes('WRITE_GATE'), rel(f));
  }
});

test('fetch only in net.js; new WebSocket only in artservice.js; tizen.filesystem only in record.js', () => {
  for (const h of hitsOf(/(^|[^\w$.])fetch\s*\(|\.fetch\s*\(/)) {
    assert.equal(h.file, 'app/js/net.js', h.file + ' calls fetch');
  }
  assert.deepEqual(hitsOf(/new\s+[\w$.]*WebSocket\s*\(/).map((h) => h.file), ['app/js/artservice.js']);
  for (const f of APP_JS) {
    const t = fs.readFileSync(f, 'utf8');
    if (rel(f) !== 'app/js/record.js') {
      assert.ok(!/tizen\.filesystem|\.filesystem\b/.test(t), rel(f) + ' touches the file system');
    }
  }
  assert.ok(read('app/js/record.js').includes('g.tizen.filesystem'));
  // the art channel address comes from config.js
  assert.ok(stripComments(read('app/js/artservice.js')).includes('FrameConfig.artChannelUrl()'));
});

test('banned APIs appear nowhere in app/js', () => {
  const banned = ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie', 'openDatabase', 'caches.open',
    'eval(', 'new Function', 'XMLHttpRequest', 'sendBeacon', 'getDuid', 'WebAssembly.instantiate', 'WebAssembly.compile'];
  for (const f of APP_JS) {
    const t = fs.readFileSync(f, 'utf8');
    for (const b of banned) {
      assert.ok(!t.includes(b), rel(f) + ' uses ' + b);
    }
  }
  // the core never writes to the console (nothing to leak a key or an address into)
  for (const f of CORE) {
    assert.ok(!/\bconsole\./.test(stripComments(read(f))), f + ' writes to the console');
  }
});

test('Workers: importScripts only in upload-worker.js with exactly the app\'s five files; Workers only from the two Worker files', () => {
  for (const f of APP_JS) {
    const text = fs.readFileSync(f, 'utf8');
    const calls = stripComments(text).match(/importScripts\s*\([^)]*\)/g) || [];
    if (rel(f) === 'app/js/upload-worker.js') {
      assert.deepEqual(calls, ["importScripts('config.js', 'artlink.js', 'rawsock.js', 'tls12.js', 'upload.js')"]);
      assert.ok(text.includes("if (!isNode && typeof importScripts === 'function') {"));
    } else {
      assert.deepEqual(calls, [], rel(f) + ' calls importScripts');
    }
  }
  const worker = read('app/js/upload-worker.js');
  assert.equal((worker.match(/ArtUpload\.sendPicture\(/g) || []).length, 1);
  assert.ok(!/selfTest|transfer\s*\(|SELF_TEST/.test(stripComments(worker)), 'the read paths of the test app are gone');
  // every Worker file named anywhere in app/js is one of the two
  for (const f of APP_JS) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/['"]([\w/.-]*worker\.js)['"]/gi)) {
      assert.ok(['js/upload-worker.js', 'js/probe-worker.js', 'config.js'].includes(m[1]) || m[1] === 'upload-worker.js',
        rel(f) + ' names a Worker file ' + m[1]);
    }
    for (const m of stripComments(fs.readFileSync(f, 'utf8')).matchAll(/new\s+[\w$.]*Worker\s*\(\s*'([^']*)'/g)) {
      assert.ok(['js/upload-worker.js', 'js/probe-worker.js'].includes(m[1]), rel(f) + ' starts a Worker from ' + m[1]);
    }
  }
  assert.ok(read('app/js/env.js').includes("o.workerUrl || 'js/probe-worker.js'"));
  // the probe Worker only looks; it opens nothing
  assert.ok(!/\.(create|connect|send|open)\s*\(/.test(read('app/js/probe-worker.js')));
});

test('the upload writes on the transfer connection in one place (writeWithin): header length, header and chunks; the key only into the header', () => {
  const up = read('app/js/upload.js');
  const writes = [...stripComments(up).matchAll(/\.write\s*\(/g)];
  assert.equal(writes.length, 1);
  assert.equal(enclosingFunction({ text: stripComments(up), index: writes[0].index }), 'writeWithin');
  const uses = up.match(/await writeWithin\(stream, [a-zA-Z(.]+/g) || [];
  assert.deepEqual(uses, ['await writeWithin(stream, lengthBytes(header.length', 'await writeWithin(stream, header', 'await writeWithin(stream, piece']);
  assert.ok(!/\.create\s*\(|\.send\s*\(|WebSocket|fetch\(/.test(stripComments(up)));
  assert.ok(up.includes('conn = await env.open(msg.ownIp, msg.port, allowed,'));
  assert.deepEqual(stripComments(up).match(/msg\.key/g), ['msg.key', 'msg.key', 'msg.key']);
  assert.ok(up.includes('header = asciiBytes(headerText(picture.length, msg.fileType, msg.key));'));
  assert.ok(up.includes('header.fill(0);'));
  // in artservice.js the key goes into the one Worker message and nowhere else
  const svc = stripComments(read('app/js/artservice.js'));
  const keyLines = svc.split('\n').filter((l) => l.includes('transferKey')).map((l) => l.trim());
  const allowedKeyLines = ['var transferKey = null;', 'if (transferKey === null) { transferKey = ArtLink.transferKeyFrom(m, id); }',
    'transferKey = null;', 'if (!ci.ok || !ci.keyPresent || !transferKey) {', 'key: transferKey,'];
  for (const l of keyLines) {
    assert.ok(allowedKeyLines.includes(l), 'the key is used in: ' + l);
  }
  assert.equal(keyLines.filter((l) => l === 'key: transferKey,').length, 1);
  assert.ok(svc.includes('key: transferKey,'));
  assert.ok(svc.includes('msg.key = null;'));
  assert.ok(!/progress|onStage\([^)]*key/i.test(svc.slice(svc.indexOf('key: transferKey,'), svc.indexOf('msg.key = null;'))));
});

test('no addresses outside the allowed list: the core has only loopback; config.js holds the host list', () => {
  const allowedHosts = FrameConfig.HOST_RULES.map((r) => r.host);
  const featureKey = 'http://tizen.org/feature/platform.version';
  for (const f of APP_JS) {
    const name = rel(f);
    const text = fs.readFileSync(f, 'utf8');
    const urls = text.match(/\b(?:https?|wss?):\/\/[^\s'"`)<>]*/g) || [];
    for (const raw of urls) {
      const u = raw.replace(/[.,;:]+$/, '');
      if (u === featureKey || u === 'http://' || u === 'ws://' || u === 'https://') { continue; }
      let host = null;
      try { host = new URL(u).hostname; } catch (e) { host = null; }
      if (name === 'app/js/config.js') {
        assert.ok(allowedHosts.includes(host) || FrameConfig.TOOL_HOST_RULES.some((r) => r.host === host), name + ' has ' + u);
      } else if (CORE.includes(name)) {
        assert.equal(host, '127.0.0.1', name + ' has an address: ' + u);
      } else {
        assert.ok(allowedHosts.includes(host), name + ' has an address outside the allowed list: ' + u);
      }
    }
    const ips = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
    for (const ip of new Set(ips)) {
      if (ip === '127.0.0.1') { continue; }
      if (name === 'app/js/config.js' && ip.startsWith('192.0.2.')) { continue; }   // the documentation range, in a comment
      // outside the core, four dotted numbers can be data (museum accession numbers), never a home address
      assert.ok(!CORE.includes(name) && !FrameConfig.isTvAddress(ip), name + ' has a fixed address ' + ip);
    }
  }
  // the host list lives in config.js only
  for (const f of CORE.filter((x) => x !== 'app/js/config.js')) {
    for (const h of allowedHosts.filter((x) => x !== '127.0.0.1')) {
      assert.ok(!read(f).includes(h), f + ' names ' + h);
    }
  }
});

test('only net.js follows a redirect, and only for a rule that says so', () => {
  // every text file of app/, its comments left out
  const appFiles = [];
  const visit = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const a = path.join(dir, name);
      if (fs.statSync(a).isDirectory()) { visit(a); } else if (/\.(js|html|css|xml)$/.test(name)) { appFiles.push(a); }
    }
  };
  visit(path.join(ROOT, 'app'));
  assert.ok(appFiles.length > APP_JS.length);
  for (const f of appFiles) {
    if (rel(f) === 'app/js/net.js') { continue; }
    assert.equal(stripComments(fs.readFileSync(f, 'utf8')).indexOf("'follow'"), -1, rel(f) + ' follows a redirect');
  }
  const net = stripComments(read('app/js/net.js'));
  const lines = net.split('\n');
  const initLine = "var init = { method: 'GET', redirect: follows ? 'follow' : 'error', credentials: 'omit',";
  assert.equal(net.split("'follow'").length - 1, 1, "'follow' once in net.js");
  assert.deepEqual(lines.filter((l) => l.indexOf("'follow'") !== -1).map((l) => l.trim()), [initLine]);
  assert.deepEqual(lines.filter((l) => l.indexOf('redirect:') !== -1).map((l) => l.trim()), [initLine], 'redirect: only on the init line');
  assert.deepEqual(lines.filter((l) => /(^|[^\w$.])follows\s*=[^=]/.test(l)).map((l) => l.trim()), ["var follows = checked.redirect === 'landing';"]);
  // no fetch init carries headers of the app's
  assert.ok(!/\bheaders\s*:/.test(net), 'a headers key in net.js');
  assert.ok(!/init\s*\.\s*headers|init\s*\[\s*'headers'\s*\]/.test(net), 'headers set on the init');
  assert.ok(!/new\s+Headers\b|new\s+Request\b/.test(net), 'a made-up request');
});

test('config.xml: new ids, required_version 9.0, the five privileges, the proven access lines', () => {
  const xml = read('app/config.xml');
  assert.ok(xml.includes('<name>Frame Art</name>'));
  const m = /<tizen:application id="([^"]+)" package="([^"]+)" required_version="([^"]+)"\/>/.exec(xml);
  assert.ok(m);
  assert.equal(m[1], 'FrameArt01.FrameArt');
  assert.equal(m[2], 'FrameArt01');
  assert.match(m[2], /^[0-9A-Za-z]{10}$/);
  assert.equal(m[3], '9.0');
  assert.ok(xml.includes('id="http://example.invalid/FrameArt"'));
  assert.ok(xml.includes('version="1.2.1"'));
  const privileges = [...xml.matchAll(/<tizen:privilege name="([^"]+)"\/>/g)].map((x) => x[1]);
  assert.deepEqual(privileges, ['http://tizen.org/privilege/internet', 'http://developer.samsung.com/privilege/network.public',
    'http://developer.samsung.com/privilege/productinfo', 'http://tizen.org/privilege/filesystem.read', 'http://tizen.org/privilege/filesystem.write']);
  assert.ok(!xml.includes('tv.inputdevice"/>'), 'no key registration privilege');
  const access = [...xml.matchAll(/<access origin="([^"]+)" subdomains="([^"]+)"\/>/g)].map((x) => x[1] + ' ' + x[2]);
  assert.deepEqual(access, ['http://127.0.0.1 false', 'https://127.0.0.1 false', '* true']);
  assert.ok(xml.includes('<tizen:profile name="tv-samsung"/>'));
  assert.ok(xml.includes('<content src="index.html"/>'));
  assert.ok(xml.includes('<icon src="icon.png"/>'));
  assert.ok(xml.includes('hwkey-event="enable"'));
  assert.ok(xml.includes('background-support="disable"'));
  assert.equal(FrameConfig.VERSION, '1.2.1', 'config.js and config.xml agree on the version');
});

test('package.json: no dependencies, commonjs, node 22, the test scripts, no licence yet', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.type, 'commonjs');
  assert.equal(pkg.engines.node, '>=22');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.license, undefined);
  assert.equal(pkg.version, '1.2.1', 'package.json, config.js and config.xml agree on the version');
  assert.deepEqual(pkg.scripts, {
    test: 'node --test test/*.test.js',
    'test:core': 'node --test test/core-*.test.js',
    'test:sources': 'node --test test/sources-*.test.js',
    'test:mac': 'node --test test/mac-*.test.js',
    'test:ui': 'node --test test/ui-*.test.js'
  });
});

test('every core script loads as a classic script and sets only its own global', () => {
  const vm = require('vm');
  const globals = {
    'config.js': 'FrameConfig', 'artlink.js': 'ArtLink', 'tls12.js': 'Tls12', 'rawsock.js': 'RawSock', 'upload.js': 'ArtUpload',
    'net.js': 'FrameNet', 'env.js': 'FrameEnv', 'artservice.js': 'FrameArtService', 'record.js': 'FrameRecord',
    'picture.js': 'FramePicture', 'canvas.js': 'FrameCanvas', 'batch.js': 'FrameBatch', 'checks.js': 'FrameChecks'
  };
  const order = ['config.js', 'artlink.js', 'tls12.js', 'rawsock.js', 'upload.js', 'net.js', 'env.js', 'artservice.js', 'record.js', 'picture.js', 'canvas.js', 'batch.js', 'checks.js'];
  const sandbox = { URL, TextDecoder, setTimeout, clearTimeout, btoa, crypto: globalThis.crypto, WeakMap, Promise };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const n of order) {
    const before = new Set(Object.keys(sandbox));
    vm.runInContext(read('app/js/' + n), sandbox, { filename: n });
    const added = Object.keys(sandbox).filter((k) => !before.has(k));
    assert.deepEqual(added, [globals[n]], n + ' set ' + added.join(', '));
  }
  assert.equal(sandbox.FrameArtService.connect.length, 1);
  // the upload Worker in a Worker-like scope: it loads its five files and listens
  const loaded = [];
  const scope = { URL, setTimeout, clearTimeout, btoa, crypto: globalThis.crypto, WeakMap, Promise };
  scope.self = scope;
  scope.globalThis = scope;
  scope.importScripts = (...names) => {
    for (const n of names) {
      loaded.push(n);
      vm.runInContext(read('app/js/' + n), scope, { filename: n });
    }
  };
  vm.createContext(scope);
  vm.runInContext(read('app/js/upload-worker.js'), scope, { filename: 'upload-worker.js' });
  assert.deepEqual(loaded, ['config.js', 'artlink.js', 'rawsock.js', 'tls12.js', 'upload.js']);
  assert.equal(typeof scope.onmessage, 'function');
  assert.ok(scope.UploadWorker && scope.RawSock && scope.ArtUpload);
});

test('main.js: links only through the one keeper, one connect call with the shared book; no long-lived session left', () => {
  const main = stripComments(read('app/js/main.js'));
  assert.equal((main.match(/FrameArtService\.connect\(/g) || []).length, 1, 'one connect call');
  assert.equal((main.match(/FrameArtService\.keeper\(/g) || []).length, 1, 'one keeper');
  assert.equal((main.match(/FrameArtService\.newBook\(\)/g) || []).length, 1, 'one book');
  assert.equal((main.match(/book: uploadBook/g) || []).length, 1);
  assert.ok(main.indexOf('FrameArtService.connect(') > main.indexOf('FrameArtService.keeper('), 'connect only inside the keeper\'s open');
  for (const gone of ['.isOpen(', 'ensureSession', 'liveSession', 'refreshStatus', "'refresh-status'", 'LINK_DOWN']) {
    assert.ok(!main.includes(gone), 'main.js should not have ' + gone);
  }
  for (const f of APP_JS) {
    assert.ok(!stripComments(fs.readFileSync(f, 'utf8')).includes('keepSession'), rel(f) + ' should not have keepSession');
  }
  // every close in artservice.js is the normal close
  const svc = stripComments(read('app/js/artservice.js'));
  for (const m of svc.matchAll(/\.close\(([^)]*)\)/g)) {
    if (/^\s*$/.test(m[1])) { continue; }
    assert.ok(/^1000\b|^t\.closeWaitMs$|^waitMs$|^closeWaitMs$/.test(m[1].trim()), 'close with ' + m[1]);
  }
  // the app never turns Art Mode on by itself
  for (const f of APP_JS) {
    assert.ok(!/set_artmode|artmode_status/i.test(stripComments(fs.readFileSync(f, 'utf8'))), rel(f));
  }
});

test('README.md states the picture size limits as app/js/config.js sets them', () => {
  const L = FrameConfig.LIMITS;
  const readme = read('README.md').replace(/\s+/g, ' ');
  assert.equal(7680 * 4320, L.maxSourcePixels);
  assert.ok(readme.includes('Picture files up to ' + (L.maxDownloadBytes / 1048576) + ' MB are taken; bigger files are refused.'), 'download limit');
  assert.ok(readme.includes('never more than ' + (L.maxPictureBytes / 1048576) + ' MB'), 'send limit');
  assert.ok(readme.includes('more than 7680 x 4320 pixels are refused'), 'pixel limit');
});
