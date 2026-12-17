'use strict';
/*
 * Made-up fixtures for the mac tests: settings, an upload record, a manifest and a tiny app
 * folder. Nothing here comes from a real TV, a real record or a real website. Scratch files go
 * in fixed folders under os.tmpdir()/frame-art-tests/mac-<name>/ and are overwritten, never
 * deleted.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO_DIR = path.resolve(__dirname, '..', '..');
const FAKE_TZ = path.join(__dirname, 'fake-tz.sh');
const PACKAGE_ID = 'FakeApp001';
const APP_ID = PACKAGE_ID + '.FrameArt';
// Made at run time, from a range that is never a home network and is not the template's example
// range (the settings check refuses the template's 192.0.2.x and 203.0.113.x as unedited).
const TV = [198, 51, 100, 10].join('.');
const PICTURE_HOST = 'https://reframed.nyc3.cdn.digitaloceanspaces.com';

function scratch(name) {
  const dir = path.join(os.tmpdir(), 'frame-art-tests', 'mac-' + name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFile(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mode) fs.chmodSync(file, mode);
  return file;
}

/* A SHA-256 made at run time from made-up text, so no fixed 64-hex string is committed. */
function madeUpSha(text) {
  return crypto.createHash('sha256').update('made-up ' + text).digest('hex');
}

/* A made-up upload record in the Mac record's shape. */
function uploadState() {
  const s = {};
  s[madeUpSha('garden')] = {
    bytes: 3900000, content_id: 'MY_F9001', file_name: 'Made_Up_Garden.jpg',
    source: 'FREE-TEXT-NEVER-COPIED garden', status: 'verified', uploaded_at: '2026-01-02T03:04:05+00:00',
    verified_by: 'FREE-TEXT-NEVER-COPIED check'
  };
  s[madeUpSha('harbour')] = {
    bytes: 2100000, content_id: 'MY_F9002', file_name: 'Made_Up_Harbour_at_Dawn.jpg',
    source: 'FREE-TEXT-NEVER-COPIED harbour', status: 'verified', uploaded_at: '2026-01-02T03:05:05+00:00'
  };
  s[madeUpSha('bridge')] = {
    bytes: 1800000, content_id: 'MY_F9003', file_name: 'Made Up Bridge & Pond.jpeg',
    source: 'FREE-TEXT-NEVER-COPIED bridge', status: 'unconfirmed', uploaded_at: '2026-01-02T03:06:05+00:00',
    reason: 'FREE-TEXT-NEVER-COPIED reason', returned_id: 'MY_F9003'
  };
  s['not-a-sha'] = { bytes: 1, content_id: 'MY_F9004', file_name: 'Bad_Key.jpg', status: 'verified' };
  return s;
}

/* A made-up manifest: matches the garden picture by SHA-256 and the harbour picture by name. */
function manifest() {
  return {
    source: 'FREE-TEXT-NEVER-COPIED page',
    generated: '2026-01-02T00:00:00Z',
    count: 2,
    files: [
      {
        localFilename: 'Made_Up_Garden_local.jpg', siteFilename: 'Made_Up_Garden_site.jpg',
        sourceUrl: PICTURE_HOST + '/full/example-painter/Made_Up_Garden.jpg',
        bytes: 3900000, sha256: madeUpSha('garden'), pixelWidth: 3840, pixelHeight: 2160
      },
      {
        localFilename: 'Made_Up_Harbour_at_Dawn.jpg', siteFilename: 'Made_Up_Harbour_at_Dawn.jpg',
        sourceUrl: PICTURE_HOST + '/full/example-painter/Made_Up_Harbour_at_Dawn.jpg',
        bytes: 2100000, sha256: madeUpSha('other bytes'), pixelWidth: 3840, pixelHeight: 2160
      },
      { localFilename: 'Not_Https.jpg', sourceUrl: 'http://203.0.113.5/x.jpg', sha256: madeUpSha('bridge') }
    ]
  };
}

function configXml(packageId, appId) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="http://example.invalid/FakeApp" version="1.0.0">',
    '  <tizen:application id="' + (appId || APP_ID) + '" package="' + (packageId || PACKAGE_ID) + '" required_version="9.0"/>',
    '  <name>Made-up app</name>',
    '  <content src="index.html"/>',
    '</widget>',
    ''
  ].join('\n');
}

/* A tiny made-up app folder. Overwritten each time; the file set never changes. */
function makeApp(dir, opts) {
  const o = opts || {};
  const seedLib = require(path.join(REPO_DIR, 'mac', 'make-seed.js'));
  writeFile(path.join(dir, 'config.xml'), configXml(o.packageId, o.appId));
  writeFile(path.join(dir, 'index.html'), '<!DOCTYPE html>\n<title>Made-up</title>\n<script src="js/a.js"></script>\n');
  writeFile(path.join(dir, 'css', 'app.css'), 'body { background: #000; }\n');
  writeFile(path.join(dir, 'js', 'a.js'), '/* made-up */\nvar A = 1;\n');
  writeFile(path.join(dir, 'js', 'seed.js'), seedLib.seedScript(seedLib.EMPTY_SEED));
  writeFile(path.join(dir, 'img', 'pic.bin'), Buffer.from([0, 1, 2, 3, 255, 254]));
  for (const [rel, text] of Object.entries(o.extra || {})) writeFile(path.join(dir, rel), text);
  return dir;
}

/* Fake Samsung tools: <dir>/sdb and <dir>/tizen-core/tz, both running fake-tz.sh. */
function makeTools(dir) {
  const wrap = (name) => '#!/bin/sh\nFAKE_TOOL_NAME=' + name + " exec /bin/sh '" + FAKE_TZ + "' \"$@\"\n";
  writeFile(path.join(dir, 'sdb'), wrap('sdb'), 0o755);
  writeFile(path.join(dir, 'tizen-core', 'tz'), wrap('tz'), 0o755);
  return { tz: path.join(dir, 'tizen-core', 'tz'), sdb: path.join(dir, 'sdb') };
}

/* Settings as the real file would hold them, with made-up values. */
function settings(over) {
  return Object.assign({
    format: 'frame-art-local-settings',
    version: 1,
    tvAddress: TV,
    tvDevPort: 26101,
    toolsDir: '~/made-up/tools',
    certificateProfile: 'made-up-profile',
    buildDir: '~/.frame-art/build'
  }, over || {});
}

/* The same quoting as mac/install.sh, to build the expected printed commands. */
function shQuote(text) {
  if (text === '') return "''";
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(text)) return text;
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

function shLine(args) {
  return '  $ ' + args.map(shQuote).join(' ');
}

module.exports = {
  REPO_DIR, FAKE_TZ, PACKAGE_ID, APP_ID, TV, PICTURE_HOST,
  scratch, writeFile, madeUpSha, uploadState, manifest, configXml, makeApp, makeTools, settings, shQuote, shLine
};
