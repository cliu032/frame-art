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
  assert.equal(C.VERSION, '1.1.1');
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
  assert.equal(C.ERROR_CODES.length, 25);
  assert.ok(C.ERROR_CODES.includes('no-art-service'));
});

test('the link time-outs and the shared words for an art service that is not answering', () => {
  assert.equal(C.TIMEOUTS.closeWaitMs, 1000, 'a clean close is waited for at most a second');
  assert.equal(C.TIMEOUTS.findReceiverMs, 15000);
  assert.equal(C.TIMEOUTS.startWatchMs, 150000, 'the start-up read always ends within 2.5 minutes');
  assert.ok(Object.isFrozen(C.TEXTS));
  assert.deepEqual(Object.keys(C.TEXTS).sort(), ['noArtService', 'noArtServiceShort', 'noArtServiceStatus']);
  assert.equal(C.TEXTS.noArtService, 'The TV\'s art service is not answering. Switch the TV to Art Mode for a moment (a short press of the power button), come back, and try again.');
  assert.equal(C.TEXTS.noArtServiceShort, 'The TV\'s art service is not answering. Press power briefly for Art Mode, come back and try again.');
  assert.equal(C.TEXTS.noArtServiceStatus, 'TV\'s art service: not answering');
  assert.ok(C.TEXTS.noArtServiceShort.length <= 100, 'the short line fits the one-line notice');
  for (const text of Object.values(C.TEXTS)) {
    // plain words only: no request or setting name (those are written with _ or dots), no address
    assert.ok(!/[_]|\bms\.|\bKEY|:\/\/|\d+\.\d+/.test(text), text);
  }
  assert.throws(() => { 'use strict'; C.TEXTS.noArtService = 'x'; });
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
  assert.equal(C.LIMITS.maxPictureBytes, 16777216, 'the most ever sent to the TV');
  assert.equal(C.LIMITS.maxDownloadBytes, 33554432, 'the most a picture\'s file may be (32 MiB)');
  assert.equal(C.LIMITS.maxSourcePixels, 7680 * 4320, 'four times the TV\'s own pixels');
  assert.equal(C.LIMITS.maxSourcePixels, 4 * C.LIMITS.tvWidth * C.LIMITS.tvHeight);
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
    'art.framecrop.app', 'art.framecrop.app', 'reframed.nyc3.cdn.digitaloceanspaces.com']);
  // all rules of one host share scheme and port (the host lookup relies on it)
  for (const r of C.HOST_RULES) {
    for (const o of C.HOST_RULES.filter((x) => x.host === r.host)) {
      assert.equal(o.scheme, r.scheme, r.host);
      assert.equal(o.port, r.port, r.host);
    }
  }
  assert.equal(C.LIMITS.maxSitemapBytes, 1048576);
  assert.equal(C.TIMEOUTS.sitemapMs, 15000);
  assert.throws(() => { 'use strict'; C.LIMITS.maxBatch = 100; });
  assert.equal(C.LIMITS.maxBatch, 20);
});

const SITEMAP = 'https://art.framecrop.app/sitemap.xml';

test('the site map rule: exactly one new address on the art website, for purpose sitemap only', () => {
  const r = C.checkUrl(SITEMAP, 'sitemap');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.group, 'framecrop', 'it goes through the slow one-at-a-time Frame Crop gate');
  assert.equal(r.url, SITEMAP);
  assert.equal(r.host, 'art.framecrop.app');
  const refused = [
    [SITEMAP, 'page'],
    [SITEMAP, 'preview'],
    [SITEMAP, 'picture'],
    [SITEMAP, 'lists'],
    [CROP_PAGE, 'sitemap'],                                                   // an artist page is not a site map
    ['https://art.framecrop.app/artists/painter', 'sitemap'],
    [SITEMAP + '?x=1', 'sitemap'],
    [SITEMAP + '?', 'sitemap'],
    [SITEMAP + '#top', 'sitemap'],
    [SITEMAP + '/', 'sitemap'],
    ['https://art.framecrop.app/sitemap_index.xml', 'sitemap'],
    ['https://art.framecrop.app/sitemap-artists.xml', 'sitemap'],
    ['https://art.framecrop.app/robots.txt', 'sitemap'],
    ['https://art.framecrop.app/SITEMAP.XML', 'sitemap'],
    ['https://art.framecrop.app/artists/example-painter.xml', 'sitemap'],
    ['https://art.framecrop.app/artists/example-painter.xml', 'page'],
    ['https://art.framecrop.app/', 'sitemap'],
    ['http://art.framecrop.app/sitemap.xml', 'sitemap'],
    ['https://art.framecrop.app:8443/sitemap.xml', 'sitemap'],
    [['https://someone', 'art.framecrop.app/sitemap.xml'].join('@'), 'sitemap'],
    ['https://api.framecrop.app/sitemap.xml', 'sitemap'],
    ['https://reframed.nyc3.cdn.digitaloceanspaces.com/sitemap.xml', 'sitemap'],
    ['https://openaccess-cdn.clevelandart.org/sitemap.xml', 'sitemap'],
    ['https://art.framecrop.app/artists', 'page'],
    ['https://art.framecrop.app/artists', 'sitemap'],
    ['https://art.framecrop.app/popular', 'page'],
    ['https://art.framecrop.app/collections/made-up-set', 'page']
  ];
  for (const [url, purpose] of refused) {
    const x = C.checkUrl(url, purpose);
    assert.equal(x.ok, false, url + ' for ' + purpose);
    assert.ok(typeof x.problem === 'string' && x.problem.length > 5);
  }
  // the artist page rule is unchanged
  assert.equal(C.checkUrl(CROP_PAGE, 'page').ok, true);
  assert.equal(C.checkUrl('https://art.framecrop.app/artists/example-painter/', 'page').problem,
    'This page of the website is not on the app\'s list.');
  // the purpose 'sitemap' is allowed for that one address and nowhere else in the list
  const withSitemap = C.HOST_RULES.filter((x) => x.purposes.includes('sitemap'));
  assert.equal(withSitemap.length, 1);
  assert.equal(withSitemap[0].host, 'art.framecrop.app');
  assert.equal(String(withSitemap[0].pathTest), String(/^\/sitemap\.xml$/));
  assert.ok(Object.isFrozen(withSitemap[0]) && Object.isFrozen(withSitemap[0].purposes));
});
