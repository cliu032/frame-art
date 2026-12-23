/*
 * Frame Art - the app's settings in one place (global FrameConfig).
 *
 * Classic script: in a page or a classic Worker it sets the global FrameConfig; under Node it is a
 * CommonJS module. It has no dependencies.
 *
 * It holds the ONE list of hosts and paths the app may reach (HOST_RULES, checked by checkUrl),
 * the limits, the time-outs, the words shown in more than one place (TEXTS), the record file
 * paths, the rule for the TV's own address, urlKey (used to match the record with list and Frame
 * Crop addresses) and the error shape. LANDING_RULES (checkLanding) holds the one place Frame
 * Crop's picture service may send the app on to; it is never asked directly.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else {
    root.FrameConfig = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !(o instanceof RegExp) && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }

  // ---------------------------------------------------------------- names and addresses

  var APP_NAME = 'Frame Art';
  var CLIENT_NAME = 'Frame Art';
  var VERSION = '1.2.1';

  var LIST_BASE = 'https://raw.githubusercontent.com/cliu032/frame-art/main/lists/';
  var ART_CHANNEL = 'com.samsung.art-app';
  var MY_PHOTOS_CATEGORY = 'MY-C0002';
  var LOOPBACK = '127.0.0.1';
  var TV_PORT = 8001;

  var HOST_RULES = deepFreeze([
    {
      host: '127.0.0.1',
      scheme: 'http:',
      port: 8001,
      pathTest: /^\/api\/v2\/$/,
      purposes: ['tv-rest'],
      group: 'tv'
    },
    {
      host: 'raw.githubusercontent.com',
      scheme: 'https:',
      port: null,
      pathTest: /^\/cliu032\/frame-art\/main\/lists\/[a-z0-9-]+\.json$/,
      purposes: ['lists'],
      group: 'lists'
    },
    {
      host: 'openaccess-cdn.clevelandart.org',
      scheme: 'https:',
      port: null,
      pathTest: /^\/[A-Za-z0-9._/-]+\.jpe?g$/i,
      purposes: ['preview', 'picture'],
      group: 'cleveland'
    },
    {
      host: 'art.framecrop.app',
      scheme: 'https:',
      port: null,
      pathTest: /^\/artists\/[a-z0-9]+(-[a-z0-9]+)*$/,
      purposes: ['page'],
      group: 'framecrop'
    },
    {
      // the one site map of that website, for Frame Crop: all artists (and nothing else there)
      host: 'art.framecrop.app',
      scheme: 'https:',
      port: null,
      pathTest: /^\/sitemap\.xml$/,
      purposes: ['sitemap'],
      group: 'framecrop'
    },
    {
      host: 'reframed.nyc3.cdn.digitaloceanspaces.com',
      scheme: 'https:',
      port: null,
      pathTest: /^\/(full|thumb)\/[a-z0-9-]+\/[^/?#]+\.jpe?g$/i,
      purposes: ['preview', 'picture'],
      group: 'framecrop'
    },
    {
      // Frame Crop's picture service: only this path, only with the one url parameter checked by
      // proxyTarget, exactly as the artist page gives it. Its answer may send the app on to the
      // storage address in LANDING_RULES, and nowhere else (net.js).
      host: 'api.framecrop.app',
      scheme: 'https:',
      port: null,
      pathTest: /^\/api\/image-proxy$/,
      purposes: ['preview', 'picture'],
      group: 'framecrop',
      query: 'commons-picture',
      redirect: 'landing'
    }
  ]);

  var LANDING_RULES = deepFreeze([
    {
      // where Frame Crop's picture service sends the app for the picture itself. Never asked
      // directly: only accepted as the end of a followed answer of the service rule.
      host: 'framecrop.nyc3.digitaloceanspaces.com',
      scheme: 'https:',
      port: null,
      pathTest: /^\/proxy\/[0-9a-f]{32}\.jpg$/,
      purposes: ['landing'],
      group: 'framecrop'
    }
  ]);

  var SERVICE_RULE = HOST_RULES.filter(function (r) { return r.redirect === 'landing'; })[0];
  var SERVICE_PATH = '/api/image-proxy';
  var COMMONS_HOST = 'upload.wikimedia.org';   // only inside the service's url parameter; never asked
  var SERVICE_VALUE = /^[A-Za-z0-9%._~-]{1,1500}$/;
  var COMMONS_SEG = '(?:[A-Za-z0-9._-]|%[0-9A-F]{2})+';
  var COMMONS_BASE = '^https://' + COMMONS_HOST.replace(/\./g, '\\.') + '/wikipedia/commons/';
  // groups: 1 hash digit, 2 file segment, 3 width, 4 last name (after "<width>px-")
  var COMMONS_THUMB = new RegExp(COMMONS_BASE + 'thumb/([0-9a-f])/\\1[0-9a-f]/(' + COMMONS_SEG + ')/([1-9][0-9]{1,4})px-(' + COMMONS_SEG + ')$');
  // groups: 1 hash digit, 2 file segment
  var COMMONS_ORIGINAL = new RegExp(COMMONS_BASE + '([0-9a-f])/\\1[0-9a-f]/(' + COMMONS_SEG + ')$');
  var COMMONS_THUMB_NAME = /^thumbnail\.[A-Za-z]{3,4}$/;
  var JPEG_NAME = /\.jpe?g$/i;
  var SERVICE_REFUSED = 'This address of Frame Crop\'s picture service is not one the app takes.';
  var NOT_JPEG = 'The picture is not a JPEG file.';

  // Mac tools only (tools/cleveland-list.js). The TV app never uses these.
  var TOOL_HOST_RULES = deepFreeze([
    {
      host: 'openaccess-api.clevelandart.org',
      scheme: 'https:',
      port: null,
      pathTest: /^\/api\/artworks\/?$/,
      purposes: ['api'],
      group: 'cleveland-api',
      queryAllowed: true
    }
  ]);

  // ---------------------------------------------------------------- limits and time-outs

  var LIMITS = deepFreeze({
    maxBatch: 20,
    maxPictureBytes: 16777216,     // the most that is ever sent to the TV
    maxDownloadBytes: 33554432,    // the most a picture's file may be; over maxPictureBytes it is re-fitted
    maxSourcePixels: 33177600,     // 7680 x 4320: a picture with more pixels is never opened
    maxPreviewBytes: 1048576,
    maxIndexBytes: 262144,
    maxListBytes: 2097152,
    maxPageBytes: 4194304,
    maxSitemapBytes: 1048576,
    maxItemsPerCollection: 500,
    tvWidth: 3840,
    tvHeight: 2160,
    maxUpscale: 1.5,
    jpegQuality: 0.92,
    frameCropGapMs: 1000,
    otherParallel: 2,
    freeSpaceMarginBytes: 104857600,
    estimateBytes: 4500000,
    pauseBetweenUploadsMs: 1500
  });

  var TIMEOUTS = deepFreeze({
    indexMs: 8000,
    listMs: 10000,
    pageMs: 15000,
    sitemapMs: 15000,
    previewMs: 15000,
    pictureMs: 60000,
    restMs: 5000,
    artOpenMs: 10000,
    // As the proven code and the library wait without a token: the TV may first ask the owner to
    // allow the app. The wait ends at once when the TV connects, refuses or closes the link.
    artConnectMs: 60000,
    connectHintMs: 4000,      // Home says how to allow the app when connecting takes longer than this
    readyGraceMs: 2000,
    artReadMs: 5000,          // the library's ART_RESPONSE_TIMEOUT
    artListMs: 10000,         // the picture list can be slow (the library's available() waits 10 s)
    uploadReplyMs: 10000,
    workerBaseMs: 20000,
    workerPerMbMs: 8000,
    workerMaxMs: 180000,
    imageAddedMs: 45000,
    // Once this TV has shown that it names the upload's request id when it adds a picture, an
    // image_added without that id is used only after waiting this long for the named one.
    completionGraceMs: 3000,
    lateImageAddedMs: 300000, // a picture the TV did not confirm may still be added this late
    securedDelayMs: 1000,
    // A clean close (code 1000) is waited for this long at most; for a link still opening, once for
    // the open and once more for the TV's answer to the close.
    closeWaitMs: 1000,
    findReceiverMs: 15000,    // no further receiver is tried after this long
    startWatchMs: 150000      // the start-up read always ends by then, with a plain line
  });

  // Words shown in more than one place.
  var TEXTS = deepFreeze({
    noArtService: 'The TV\'s art service is not answering. Switch the TV to Art Mode for a moment (a short press of the power button), come back, and try again.',
    noArtServiceShort: 'The TV\'s art service is not answering. Press power briefly for Art Mode, come back and try again.',
    noArtServiceStatus: 'TV\'s art service: not answering'
  });

  var BORDER_COLOR = '#000000';

  var RECORD_PATHS = deepFreeze({
    main: 'documents/frame-art-record.json',
    previous: 'documents/frame-art-record.previous.json'
  });

  var ERROR_CODES = deepFreeze([
    'host-not-allowed', 'too-big', 'timeout', 'http', 'network', 'redirect', 'closed',
    'no-connect', 'refused', 'no-answer', 'tv-error', 'bad-reply', 'bad-list', 'not-a-picture',
    'too-small', 'decode', 'encode', 'batch-empty', 'batch-too-big', 'batch-duplicate',
    'not-confirmed', 'already-run', 'stopped', 'record', 'no-art-service'
  ]);

  // ---------------------------------------------------------------- address checks

  function no(problem) {
    return { ok: false, problem: problem };
  }

  function checkAgainst(rules, url, purpose, queryRule) {
    if (typeof url !== 'string' || url.length === 0 || url.length > 2048) {
      return no('The address is missing or too long.');
    }
    if (/[\s\u0000-\u001f\u007f\\]/.test(url)) {
      return no('The address has characters that are not allowed.');
    }
    var u;
    try {
      u = new URL(url);
    } catch (e) {
      return no('The address could not be read.');
    }
    if (u.username !== '' || u.password !== '' || /^[a-z]+:\/\/[^/]*@/i.test(url)) {
      return no('Addresses with a user name or password are not allowed.');
    }
    if (url.indexOf('#') !== -1 || u.hash !== '') {
      return no('Addresses with a # part are not allowed.');
    }
    var host = u.hostname.toLowerCase();
    // Among the rules for this host, the first whose path pattern fits; when none fits, the
    // host's first rule (so the path is then refused below). All rules of one host share scheme
    // and port.
    var rule = null;
    var first = null;
    for (var i = 0; i < rules.length; i += 1) {
      if (rules[i].host !== host) { continue; }
      if (!first) { first = rules[i]; }
      if (rules[i].pathTest.test(u.pathname)) { rule = rules[i]; break; }
    }
    rule = rule || first;
    if (!rule) {
      return no('This website is not on the app\'s list.');
    }
    if (u.protocol !== rule.scheme) {
      return no('This website must be reached over ' + (rule.scheme === 'https:' ? 'https' : 'http') + '.');
    }
    var port = u.port === '' ? null : Number(u.port);
    if (port !== rule.port) {
      return no('This port is not allowed for this website.');
    }
    var hasQuery = url.indexOf('?') !== -1 || u.search !== '';
    if (rule.query === 'commons-picture') {
      if (rule.pathTest.test(u.pathname)) {
        var target = proxyTarget(url);
        if (!target || u.href !== url) { return no(SERVICE_REFUSED); }
        if (!target.jpeg) { return no(NOT_JPEG); }
      }
    } else if (hasQuery && !(queryRule && rule.queryAllowed)) {
      return no('Addresses with a ? part are not allowed.');
    }
    if (!rule.pathTest.test(u.pathname)) {
      return no('This page of the website is not on the app\'s list.');
    }
    if (rule.purposes.indexOf(purpose) === -1) {
      return no('This website is not used for that.');
    }
    var result = { ok: true, url: u.href, host: host, group: rule.group };
    if (rule.redirect === 'landing') { result.redirect = 'landing'; }
    return result;
  }

  // A name decoded once: null when it cannot be decoded, starts with a dot, or holds a slash, a
  // backslash or a control character.
  function safeName(seg) {
    var d;
    try {
      d = decodeURIComponent(seg);
    } catch (e) {
      return null;
    }
    if (d.charAt(0) === '.' || /[\/\\\u0000-\u001f\u007f]/.test(d)) { return null; }
    return d;
  }

  // The Commons address inside an address of Frame Crop's picture service, exactly as the artist
  // page writes it: null, or { inner, file, jpeg, namedWidth }. Pure; nothing is built or changed.
  function proxyTarget(url) {
    var prefix = SERVICE_RULE.scheme + '//' + SERVICE_RULE.host + SERVICE_PATH + '?url=';
    if (typeof url !== 'string' || url.length > 2048 || url.indexOf(prefix) !== 0) { return null; }
    var raw = url.slice(prefix.length);
    if (!SERVICE_VALUE.test(raw)) { return null; }
    var inner;
    try {
      inner = decodeURIComponent(raw);
    } catch (e) {
      return null;
    }
    if (encodeURIComponent(inner) !== raw || inner.length > 1024) { return null; }
    var fileSeg;
    var lastSeg;
    var width = null;
    var m = COMMONS_THUMB.exec(inner);
    if (m) {
      fileSeg = m[2];
      lastSeg = m[4];
      width = Number(m[3]);
      if (lastSeg !== fileSeg && !COMMONS_THUMB_NAME.test(lastSeg)) { return null; }
    } else {
      m = COMMONS_ORIGINAL.exec(inner);
      if (!m) { return null; }
      fileSeg = m[2];
      lastSeg = m[2];
    }
    var file = safeName(fileSeg);
    var last = safeName(lastSeg);
    if (file === null || last === null) { return null; }
    return { inner: inner, file: file, jpeg: JPEG_NAME.test(file) && JPEG_NAME.test(last), namedWidth: width };
  }

  function checkUrl(url, purpose) {
    return checkAgainst(HOST_RULES, url, purpose, false);
  }

  function checkToolUrl(url) {
    return checkAgainst(TOOL_HOST_RULES, url, 'api', true);
  }

  // Only for the end of a followed answer of Frame Crop's picture service (net.js).
  function checkLanding(url) {
    return checkAgainst(LANDING_RULES, url, 'landing', false);
  }

  function base64Ascii(text) {
    var s = String(text);
    if (typeof btoa === 'function') {
      return btoa(unescape(encodeURIComponent(s)));
    }
    return Buffer.from(s, 'utf8').toString('base64');
  }

  function artChannelUrl(name) {
    var n = (typeof name === 'string' && name.length > 0) ? name : CLIENT_NAME;
    return 'ws://' + LOOPBACK + ':' + TV_PORT + '/api/v2/channels/' + ART_CHANNEL + '?name=' + base64Ascii(n);
  }

  function restUrl() {
    return 'http://' + LOOPBACK + ':' + TV_PORT + '/api/v2/';
  }

  function ipv4Parts(ip) {
    if (typeof ip !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { return null; }
    var parts = ip.split('.').map(Number);
    for (var i = 0; i < 4; i += 1) {
      if (parts[i] > 255) { return null; }
      if (String(parts[i]) !== ip.split('.')[i]) { return null; }
    }
    return parts;
  }

  function isPrivateIPv4(ip) {
    var p = ipv4Parts(ip);
    if (!p) { return false; }
    if (p[0] === 10) { return true; }
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) { return true; }
    if (p[0] === 192 && p[1] === 168) { return true; }
    if (p[0] === 169 && p[1] === 254) { return true; }
    return false;
  }

  // 192.0.2.0/24 is the documentation range: never given to a real TV. It lets tests stand in
  // for the TV's own address without writing a home address anywhere.
  function isDocAddress(ip) {
    var p = ipv4Parts(ip);
    return !!p && p[0] === 192 && p[1] === 0 && p[2] === 2;
  }

  function isTvAddress(ip) {
    return isPrivateIPv4(ip) || isDocAddress(ip);
  }

  function urlKey(url) {
    if (typeof url !== 'string' || url.length === 0) { return null; }
    var u;
    try {
      u = new URL(url);
    } catch (e) {
      return null;
    }
    if (!u.hostname) { return null; }
    var segs = u.pathname.split('/').map(function (seg) {
      var d;
      try {
        d = decodeURIComponent(seg);
      } catch (e) {
        d = seg;
      }
      return encodeURIComponent(d);
    });
    // An address of Frame Crop's picture service keeps its one parameter (the Commons address);
    // one that fails the check has no key.
    if (url.indexOf('?') !== -1 || u.search !== '') {
      var target = proxyTarget(url);
      if (target) { return u.hostname.toLowerCase() + SERVICE_PATH + '?url=' + encodeURIComponent(target.inner); }
      if (u.hostname.toLowerCase() === SERVICE_RULE.host && u.pathname === SERVICE_PATH) { return null; }
    }
    return u.hostname.toLowerCase() + segs.join('/');
  }

  function frameError(code, message, extra) {
    var c = ERROR_CODES.indexOf(code) !== -1 ? code : 'bad-reply';
    var e = new Error(typeof message === 'string' && message ? message : 'Something went wrong.');
    e.code = c;
    e.extra = (extra && typeof extra === 'object') ? extra : {};
    return e;
  }

  return Object.freeze({
    APP_NAME: APP_NAME,
    CLIENT_NAME: CLIENT_NAME,
    VERSION: VERSION,
    LIST_BASE: LIST_BASE,
    ART_CHANNEL: ART_CHANNEL,
    MY_PHOTOS_CATEGORY: MY_PHOTOS_CATEGORY,
    LOOPBACK: LOOPBACK,
    TV_PORT: TV_PORT,
    HOST_RULES: HOST_RULES,
    TOOL_HOST_RULES: TOOL_HOST_RULES,
    LANDING_RULES: LANDING_RULES,
    LIMITS: LIMITS,
    TIMEOUTS: TIMEOUTS,
    TEXTS: TEXTS,
    BORDER_COLOR: BORDER_COLOR,
    RECORD_PATHS: RECORD_PATHS,
    ERROR_CODES: ERROR_CODES,
    checkUrl: checkUrl,
    checkToolUrl: checkToolUrl,
    checkLanding: checkLanding,
    proxyTarget: proxyTarget,
    artChannelUrl: artChannelUrl,
    restUrl: restUrl,
    isPrivateIPv4: isPrivateIPv4,
    isDocAddress: isDocAddress,
    isTvAddress: isTvAddress,
    urlKey: urlKey,
    frameError: frameError
  });
}));
