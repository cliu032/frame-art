/*
 * Frame Art - the only caller of fetch in the app (global FrameNet).
 *
 * Every request is checked against the one host and path list (FrameConfig.checkUrl) BEFORE fetch
 * is called. Redirects are refused, except that Frame Crop's picture service may send the app on to
 * Frame Crop's storage address (FrameConfig.LANDING_RULES), which is checked before the answer is
 * read; any answer of that service the app cannot check stops the app asking it until it is started
 * again. Every answer has a size cap and a time limit, and Frame Crop is asked politely: one request
 * at a time, each starting at least one second after the previous one ended. Other websites get at
 * most two requests at once.
 *
 * Classic script: global FrameNet on the TV, a CommonJS module under Node. Needs FrameConfig.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameNet = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfigDefault) {
  'use strict';

  function create(deps) {
    var d = deps || {};
    if (typeof d.fetch !== 'function') {
      throw new Error('FrameNet needs fetch');
    }
    var config = d.config || FrameConfigDefault;
    var LIMITS = config.LIMITS;
    var TIMEOUTS = config.TIMEOUTS;
    var doFetch = d.fetch;
    var setT = d.setTimeout || setTimeout;
    var clearT = d.clearTimeout || clearTimeout;
    var now = typeof d.now === 'function' ? d.now : function () { return Date.now(); };
    var AbortCtl = d.AbortController || (typeof AbortController === 'function' ? AbortController : null);
    var stats = { requests: 0, refused: 0, byGroup: {} };
    // Set after any answer of Frame Crop's picture service the app could not check; it lasts until
    // the app is started again.
    var serviceStopped = false;
    var serviceStopWhy = '';   // 'it could not be reached' | 'it did not answer in time' | 'it sent the app to an address it does not allow'
    var MOVED = 'The website sent the app somewhere else, which is not allowed.';
    var SERVICE_MOVED = 'Frame Crop\'s picture service sent the app to an address it does not allow.';
    function stopWhyFor(code) {
      if (code === 'network') { return 'it could not be reached'; }
      if (code === 'timeout') { return 'it did not answer in time'; }
      if (code === 'redirect') { return 'it sent the app to an address it does not allow'; }
      return null;
    }

    function err(code, message, extra) {
      return config.frameError(code, message, extra);
    }

    function defaultsFor(purpose) {
      switch (purpose) {
        case 'lists': return { maxBytes: LIMITS.maxListBytes, timeoutMs: TIMEOUTS.listMs };
        case 'page': return { maxBytes: LIMITS.maxPageBytes, timeoutMs: TIMEOUTS.pageMs };
        case 'sitemap': return { maxBytes: LIMITS.maxSitemapBytes, timeoutMs: TIMEOUTS.sitemapMs };
        case 'preview': return { maxBytes: LIMITS.maxPreviewBytes, timeoutMs: TIMEOUTS.previewMs };
        case 'picture': return { maxBytes: LIMITS.maxDownloadBytes, timeoutMs: TIMEOUTS.pictureMs };
        case 'tv-rest': return { maxBytes: 65536, timeoutMs: TIMEOUTS.restMs };
        default: return { maxBytes: 65536, timeoutMs: 10000 };
      }
    }

    // ------------------------------------------------------------ the gates

    // Frame Crop: a FIFO queue, one at a time, a gap after each one ends.
    var cropQueue = [];
    var cropBusy = false;
    var cropLastEnd = null;
    var cropTimer = null;

    function pumpCrop() {
      if (cropBusy || cropTimer !== null || cropQueue.length === 0) {
        return;
      }
      var wait = cropLastEnd === null ? 0 : (cropLastEnd + LIMITS.frameCropGapMs) - now();
      if (wait > 0) {
        cropTimer = setT(function () {
          cropTimer = null;
          pumpCrop();
        }, wait);
        return;
      }
      var job = cropQueue.shift();
      cropBusy = true;
      job.run().then(function (v) {
        cropBusy = false;
        cropLastEnd = now();
        job.resolve(v);
        pumpCrop();
      }, function (e) {
        cropBusy = false;
        cropLastEnd = now();
        job.reject(e);
        pumpCrop();
      });
    }

    // Other groups: at most LIMITS.otherParallel at once, per group.
    var busy = {};
    var waiting = {};

    function pumpGroup(group) {
      var q = waiting[group] || [];
      while (q.length > 0 && (busy[group] || 0) < LIMITS.otherParallel) {
        var job = q.shift();
        busy[group] = (busy[group] || 0) + 1;
        (function (j) {
          j.run().then(function (v) {
            busy[group] -= 1;
            j.resolve(v);
            pumpGroup(group);
          }, function (e) {
            busy[group] -= 1;
            j.reject(e);
            pumpGroup(group);
          });
        }(job));
      }
    }

    function schedule(group, run) {
      return new Promise(function (resolve, reject) {
        var job = { run: run, resolve: resolve, reject: reject };
        if (group === 'framecrop') {
          cropQueue.push(job);
          pumpCrop();
        } else {
          (waiting[group] = waiting[group] || []).push(job);
          pumpGroup(group);
        }
      });
    }

    // ------------------------------------------------------------ one request

    function contentLengthOf(res) {
      try {
        var v = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
        if (v === null || v === undefined || v === '') { return null; }
        var n = Number(v);
        return isFinite(n) && n >= 0 ? n : null;
      } catch (e) {
        return null;
      }
    }

    function contentTypeOf(res) {
      try {
        var v = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : null;
        return typeof v === 'string' ? v : null;
      } catch (e) {
        return null;
      }
    }

    function cancelBody(res) {
      try { if (res.body && typeof res.body.cancel === 'function') { res.body.cancel(); } } catch (e) { /* ignore */ }
    }

    // A service answer that could not be checked stops the service (an error status or a too big
    // answer does not: those came from an allowed place).
    function noteServiceFailure(e) {
      var why = e ? stopWhyFor(e.code) : null;
      if (why !== null) {
        serviceStopped = true;
        if (serviceStopWhy === '') { serviceStopWhy = why; }
      }
    }

    function serviceStoppedError() {
      stats.refused += 1;
      return err('redirect', 'The app has stopped asking Frame Crop\'s picture service because ' + serviceStopWhy + '. Start the app again to try again.');
    }

    function join(parts, total) {
      var out = new Uint8Array(total);
      var at = 0;
      for (var i = 0; i < parts.length; i += 1) {
        out.set(parts[i], at);
        at += parts[i].length;
      }
      return out.buffer;
    }

    function readBody(res, maxBytes) {
      var body = res.body;
      if (body && typeof body.getReader === 'function') {
        var reader = body.getReader();
        var parts = [];
        var total = 0;
        var step = function () {
          return reader.read().then(function (r) {
            if (r.done) {
              return join(parts, total);
            }
            var chunk = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value);
            total += chunk.length;
            if (total > maxBytes) {
              try { reader.cancel(); } catch (e) { /* ignore */ }
              throw err('too-big', 'The answer was bigger than allowed.');
            }
            parts.push(chunk);
            return step();
          });
        };
        return step();
      }
      return Promise.resolve(res.arrayBuffer()).then(function (buf) {
        if (buf.byteLength > maxBytes) {
          throw err('too-big', 'The answer was bigger than allowed.');
        }
        return buf;
      });
    }

    function once(checked, purpose, maxBytes, timeoutMs) {
      var follows = checked.redirect === 'landing';
      var who = follows ? 'Frame Crop\'s picture service' : 'The website';
      return new Promise(function (resolve, reject) {
        var done = false;
        var ctl = AbortCtl ? new AbortCtl() : null;
        var timer = setT(function () {
          if (done) { return; }
          done = true;
          if (ctl) { try { ctl.abort(); } catch (e) { /* ignore */ } }
          var late = err('timeout', who + ' did not answer in time.');
          if (follows) { noteServiceFailure(late); }
          reject(late);
        }, timeoutMs);
        var finish = function (fn, v) {
          if (done) { return; }
          done = true;
          clearT(timer);
          fn(v);
        };
        var init = { method: 'GET', redirect: follows ? 'follow' : 'error', credentials: 'omit',
                     cache: purpose === 'lists' ? 'no-store' : 'default' };
        if (ctl) { init.signal = ctl.signal; }
        stats.requests += 1;
        stats.byGroup[checked.group] = (stats.byGroup[checked.group] || 0) + 1;
        var started;
        try {
          started = Promise.resolve(doFetch(checked.url, init));
        } catch (e) {
          started = Promise.reject(e);
        }
        started.then(function (res) {
          if (done) { return undefined; }
          if (!res || typeof res !== 'object') {
            throw err('network', who + ' could not be reached.');
          }
          // where the answer came from, checked before the body is read
          if (res.type === 'opaqueredirect') { throw err('redirect', MOVED); }
          var finalUrl = typeof res.url === 'string' ? res.url : '';
          var finalHost = null;
          try { finalHost = finalUrl ? new URL(finalUrl).hostname.toLowerCase() : null; } catch (e) { finalHost = null; }
          var moved = res.redirected === true || (finalUrl !== '' && finalHost !== checked.host);
          if (moved && !follows) { throw err('redirect', MOVED); }
          if (moved && !config.checkLanding(finalUrl).ok) {
            cancelBody(res);
            throw err('redirect', SERVICE_MOVED);
          }
          if (res.status !== 200) {
            throw err('http', who + ' answered with error ' + res.status + '.', { status: res.status });
          }
          var len = contentLengthOf(res);
          if (len !== null && len > maxBytes) {
            cancelBody(res);
            throw err('too-big', 'The answer was bigger than allowed.');
          }
          var type = contentTypeOf(res);
          return readBody(res, maxBytes).then(function (bytes) {
            finish(resolve, { bytes: bytes, contentType: type, url: checked.url });
          });
        }).then(undefined, function (e) {
          if (done) { return; }
          var out = (e && typeof e.code === 'string' && config.ERROR_CODES.indexOf(e.code) !== -1 && e.extra) ?
            e : err('network', who + ' could not be reached.');
          if (follows) { noteServiceFailure(out); }
          finish(reject, out);
        });
      });
    }

    function request(url, opts) {
      var o = opts || {};
      var purpose = o.purpose;
      var checked = config.checkUrl(url, purpose);
      if (!checked.ok) {
        stats.refused += 1;
        return Promise.reject(err('host-not-allowed', checked.problem));
      }
      var service = checked.redirect === 'landing';
      if (service && serviceStopped) {
        return Promise.reject(serviceStoppedError());
      }
      var dflt = defaultsFor(purpose);
      var maxBytes = (typeof o.maxBytes === 'number' && o.maxBytes > 0) ? o.maxBytes : dflt.maxBytes;
      var timeoutMs = (typeof o.timeoutMs === 'number' && o.timeoutMs > 0) ? o.timeoutMs : dflt.timeoutMs;
      return schedule(checked.group, function () {
        // checked again: a service request queued before the stop was set is not asked either
        if (service && serviceStopped) { return Promise.reject(serviceStoppedError()); }
        return once(checked, purpose, maxBytes, timeoutMs);
      });
    }

    function decodeUtf8(buf) {
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(new Uint8Array(buf));
      }
      return Buffer.from(buf).toString('utf8');
    }

    return Object.freeze({
      getBytes: function (url, opts) {
        return request(url, opts);
      },
      getText: function (url, opts) {
        return request(url, opts).then(function (r) {
          return { text: decodeUtf8(r.bytes), contentType: r.contentType, url: r.url };
        });
      },
      getJson: function (url, opts) {
        return request(url, opts).then(function (r) {
          var value;
          try {
            value = JSON.parse(decodeUtf8(r.bytes));
          } catch (e) {
            throw err('bad-reply', 'The file could not be read.');
          }
          return { value: value, url: r.url };
        });
      },
      stats: function () {
        var by = {};
        Object.keys(stats.byGroup).forEach(function (k) { by[k] = stats.byGroup[k]; });
        return { requests: stats.requests, refused: stats.refused, byGroup: by };
      }
    });
  }

  return Object.freeze({ create: create });
}));
