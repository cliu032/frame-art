/*
 * app/js/config.js: the one host and path list (checkUrl) for every rule and refusal, the tools'
 * list, the TV-address rule, urlKey, the error shape and the frozen constants.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../app/js/config.js');

const CMA = 'https://openaccess-cdn.clevelandart.org/1958.39/1958.39_print.jpg';
const CROP_PIC = 'https://reframed.nyc3.cdn.digitaloceanspaces.com/full/example-painter/Made_Up_One.jpg';
const CROP_THUMB = 'https://reframed.nyc3.cdn.digitaloceanspaces.com/thumb/example-painter/Made_Up_One.jpg';
const CROP_PAGE = 'https://art.framecrop.app/artists/example-painter';
const LIST = 'https://raw.githubusercontent.com/cliu032/frame-art/main/lists/index.json';

test('names, addresses and the art channel address', () => {
  assert.equal(C.APP_NAME, 'Frame Art');
  assert.equal(C.CLIENT_NAME, 'Frame Art');
  assert.equal(C.VERSION, '1.0.0');
  assert.equal(C.LIST_BASE, 'https://raw.githubusercontent.com/cliu032/frame-art/main/lists/');
  assert.equal(C.artChannelUrl(), 'ws://127.0.0.1:8001/api/v2/channels/com.samsung.art-app?name=' + Buffer.from('Frame Art').toString('base64'));
  assert.equal(C.artChannelUrl('x'), 'ws://127.0.0.1:8001/api/v2/channels/com.samsung.art-app?name=eA==');
  assert.equal(C.restUrl(), 'http://127.0.0.1:8001/api/v2/');
  assert.equal(C.MY_PHOTOS_CATEGORY, 'MY-C0002');
});

test('checkUrl allows exactly the listed hosts, paths and purposes', () => {
  const ok = [
    ['http://127.0.0.1:8001/api/v2/', 'tv-rest', 'tv'],
    [LIST, 'lists', 'lists'],
    ['https://raw.githubusercontent.com/cliu032/frame-art/main/lists/cleveland-monet.json', 'lists', 'lists'],
    [CMA, 'picture', 'cleveland'],
    ['https://openaccess-cdn.clevelandart.org/1958.39/1958.39_web.JPG', 'preview', 'cleveland'],
    [CROP_PAGE, 'page', 'framecrop'],
    ['https://art.framecrop.app/artists/painter', 'page', 'framecrop'],
    [CROP_PIC, 'picture', 'framecrop'],
    [CROP_THUMB, 'preview', 'framecrop'],
    ['https://reframed.nyc3.cdn.digitaloceanspaces.com/full/example-painter/Made%20Up%20(two).jpeg', 'picture', 'framecrop'],
    ['HTTPS://Openaccess-CDN.ClevelandArt.org/a/b.jpg', 'preview', 'cleveland']
  ];
  for (const [url, purpose, group] of ok) {
    const r = C.checkUrl(url, purpose);
    assert.equal(r.ok, true, url + ' ' + JSON.stringify(r));
    assert.equal(r.group, group);
    assert.equal(typeof r.url, 'string');
    assert.equal(r.host, new URL(url).hostname.toLowerCase());
  }
});

test('checkUrl refuses everything else, in plain words', () => {
  const refused = [
    ['not an address', 'picture'],
    ['', 'picture'],
    [null, 'picture'],
    ['https://example.com/a.jpg', 'picture'],                                   // host
    ['http://openaccess-cdn.clevelandart.org/a.jpg', 'picture'],                // scheme
    ['https://openaccess-cdn.clevelandart.org:8443/a.jpg', 'picture'],          // port
    ['https://openaccess-cdn.clevelandart.org/a.png', 'picture'],               // path
    ['https://openaccess-cdn.clevelandart.org/a.jpg?x=1', 'picture'],           // query
    ['https://openaccess-cdn.clevelandart.org/a.jpg?', 'picture'],              // empty query
    ['https://openaccess-cdn.clevelandart.org/a.jpg#top', 'picture'],           // fragment
    [['https://user:pw', 'openaccess-cdn.clevelandart.org/a.jpg'].join('@'), 'picture'],   // userinfo (joined, so it never reads as an e-mail address)
    ['https://openaccess-cdn.clevelandart.org/a.jpg', 'page'],                  // purpose
    ['https://openaccess-cdn.clevelandart.org/a.jpg', 'lists'],
    ['https://art.framecrop.app/artists/Example', 'page'],                      // capitals
    ['https://art.framecrop.app/artists/example-painter/', 'page'],
    ['https://art.framecrop.app/api/artists/example-painter', 'page'],          // the site's interface
    ['https://api.framecrop.app/artists/example-painter', 'page'],
    ['https://art.framecrop.app/artists/example-painter', 'picture'],
    ['https://reframed.nyc3.cdn.digitaloceanspaces.com/other/x/a.jpg', 'picture'],
    ['https://reframed.nyc3.cdn.digitaloceanspaces.com/full/x/a.jpg', 'page'],
    ['https://raw.githubusercontent.com/someone-else/frame-art/main/lists/index.json', 'lists'],
    ['https://raw.githubusercontent.com/cliu032/frame-art/main/lists/../app/x.json', 'lists'],
    ['https://raw.githubusercontent.com/cliu032/frame-art/main/lists/Index.json', 'lists'],
    ['http://127.0.0.1:8002/api/v2/', 'tv-rest'],
    ['http://127.0.0.1:8001/api/v2/channels/x', 'tv-rest'],
    ['https://127.0.0.1:8001/api/v2/', 'tv-rest'],
    ['http://192.0.2.10:8001/api/v2/', 'tv-rest'],
    ['https://openaccess-api.clevelandart.org/api/artworks/', 'lists'],          // tools only
    ['https://openaccess-cdn.clevelandart.org/a b.jpg', 'picture'],
    ['https://openaccess-cdn.clevelandart.org\\@example.com/a.jpg', 'picture']
  ];
  for (const [url, purpose] of refused) {
    const r = C.checkUrl(url, purpose);
    assert.equal(r.ok, false, String(url) + ' for ' + purpose);
    assert.equal(typeof r.problem, 'string');
    assert.ok(r.problem.length > 5 && !/undefined|null/.test(r.problem));
  }
});

test('checkToolUrl allows only the Cleveland interface, with a query, for the Mac tool', () => {
  assert.equal(C.checkToolUrl('https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1').ok, true);
  assert.equal(C.checkToolUrl('https://openaccess-api.clevelandart.org/api/artworks').ok, true);
  assert.equal(C.checkToolUrl('https://openaccess-api.clevelandart.org/api/creators/').ok, false);
  assert.equal(C.checkToolUrl('http://openaccess-api.clevelandart.org/api/artworks/').ok, false);
  assert.equal(C.checkToolUrl(CMA).ok, false, 'the picture host is not a tool address');
  assert.equal(C.checkUrl('https://openaccess-api.clevelandart.org/api/artworks/', 'api').ok, false, 'the TV never uses it');
});

test('the TV-address rule: private ranges and the documentation range only', () => {
  const priv = [[10, 0, 0, 3], [10, 255, 1, 1], [172, 16, 0, 1], [172, 31, 9, 9], [192, 168, 1, 20], [169, 254, 3, 4]].map((p) => p.join('.'));
  for (const ip of priv) {
    assert.equal(C.isPrivateIPv4(ip), true, ip);
    assert.equal(C.isTvAddress(ip), true, ip);
  }
  for (const ip of ['192.0.2.1', '192.0.2.254']) {
    assert.equal(C.isDocAddress(ip), true);
    assert.equal(C.isPrivateIPv4(ip), false);
    assert.equal(C.isTvAddress(ip), true);
  }
  // boundary addresses outside the allowed ranges are built at run time, as the private ones are
  for (const ip of ['203.0.113.9', ...[[8, 8, 8, 8], [172, 32, 0, 1], [172, 15, 0, 1], [192, 0, 3, 1], [0, 0, 0, 0]].map((p) => p.join('.')),
    '127.0.0.1', '192.0.2', '192.0.2.1.5', '192.0.2.256', '192.0.2.01', 'tv.local', '', null, 5]) {
    assert.equal(C.isTvAddress(ip), false, String(ip));
  }
});

test('urlKey: lower-case host, each path segment decoded then encoded, no query', () => {
  assert.equal(C.urlKey(CROP_PIC), 'reframed.nyc3.cdn.digitaloceanspaces.com/full/example-painter/Made_Up_One.jpg');
  assert.equal(C.urlKey('https://REFRAMED.nyc3.cdn.digitaloceanspaces.com/full/x/Made Up.jpg?w=5'),
    C.urlKey('https://reframed.nyc3.cdn.digitaloceanspaces.com/full/x/Made%20Up.jpg'));
  assert.equal(C.urlKey('https://a.example/x/Caf%C3%A9%20(1).jpg'), C.urlKey('https://a.example/x/Café (1).jpg'));
  assert.equal(C.urlKey('https://a.example/x/A%2fB.jpg'), 'a.example/x/A%2FB.jpg');
  assert.notEqual(C.urlKey('https://a.example/x/a.jpg'), C.urlKey('https://a.example/x/A.jpg'), 'paths keep their case');
  assert.equal(C.urlKey('not an address'), null);
  assert.equal(C.urlKey(null), null);
  assert.equal(C.urlKey('https://a.example/x/%E0%A4%A.jpg'), 'a.example/x/%25E0%25A4%25A.jpg', 'a broken escape is kept as text');
});

test('frameError: a code from the list, plain words, an extra object', () => {
  const e = C.frameError('too-big', 'The answer was bigger than allowed.', { status: 1 });
  assert.ok(e instanceof Error);
  assert.equal(e.code, 'too-big');
  assert.equal(e.message, 'The answer was bigger than allowed.');
  assert.deepEqual(e.extra, { status: 1 });
  assert.deepEqual(C.frameError('timeout', 'x').extra, {});
  assert.ok(C.ERROR_CODES.includes(C.frameError('not-a-code', 'x').code), 'an unknown code never escapes');
  assert.equal(C.ERROR_CODES.length, 24);
});

test('constants are frozen and hold the planned values', () => {
  for (const o of [C, C.LIMITS, C.TIMEOUTS, C.RECORD_PATHS, C.ERROR_CODES, C.HOST_RULES, C.HOST_RULES[0], C.HOST_RULES[0].purposes, C.TOOL_HOST_RULES]) {
    assert.ok(Object.isFrozen(o));
  }
  assert.equal(C.LIMITS.maxBatch, 20);
  assert.equal(C.LIMITS.tvWidth, 3840);
  assert.equal(C.LIMITS.tvHeight, 2160);
  assert.equal(C.LIMITS.maxUpscale, 1.5);
  assert.equal(C.LIMITS.frameCropGapMs, 1000);
  assert.equal(C.LIMITS.maxPictureBytes, 16777216);
  assert.equal(C.TIMEOUTS.imageAddedMs, 45000);
  assert.equal(C.TIMEOUTS.artConnectMs, 60000, 'the connect wait is the proven code\'s and the library\'s (the TV may ask to allow the app first)');
  assert.ok(C.TIMEOUTS.connectHintMs >= 2000 && C.TIMEOUTS.connectHintMs <= 10000, 'the Allow hint after a few seconds');
  assert.equal(C.TIMEOUTS.completionGraceMs, 3000);
  assert.equal(C.TIMEOUTS.artReadMs, 5000, 'reads wait as long as the library does');
  assert.equal(C.TIMEOUTS.artListMs, 10000, 'the picture list waits as long as the library\'s available() does');
  assert.equal(C.TIMEOUTS.lateImageAddedMs, 300000, 'a late confirmation is expected for up to 5 minutes');
  assert.equal(C.TIMEOUTS.securedDelayMs, 1000);
  assert.deepEqual(Object.assign({}, C.RECORD_PATHS), { main: 'documents/frame-art-record.json', previous: 'documents/frame-art-record.previous.json' });
  assert.equal(C.BORDER_COLOR, '#000000');
  assert.deepEqual(C.HOST_RULES.map((r) => r.host), ['127.0.0.1', 'raw.githubusercontent.com', 'openaccess-cdn.clevelandart.org',
    'art.framecrop.app', 'reframed.nyc3.cdn.digitaloceanspaces.com']);
  assert.throws(() => { 'use strict'; C.LIMITS.maxBatch = 100; });
  assert.equal(C.LIMITS.maxBatch, 20);
});
