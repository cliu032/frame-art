/*
 * Frame Art - the rows of the Check connection screen (global FrameChecks). Read-only.
 *
 * Each row says, in plain words, whether one part works: the TV link, the art service version,
 * My Photos, free space, the TV's own address (found or not, never the address), the upload helper,
 * the record, the lists and one museum preview. The Frame Crop row sends nothing: that website is
 * read only when its collection is opened. It never sends a write and never shows an address, a
 * picture id or a key.
 *
 * Classic script: global FrameChecks on the TV, a CommonJS module under Node. Needs FrameConfig and
 * ArtLink.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var artLink = isNode ? require('./artlink.js') : root.ArtLink;
  var api = factory(config, artLink);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameChecks = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, ArtLink) {
  'use strict';

  var ROWS = Object.freeze([
    Object.freeze({ id: 'tv-link', label: 'TV link' }),
    Object.freeze({ id: 'art-api', label: 'Art service version' }),
    Object.freeze({ id: 'my-photos', label: 'My Photos' }),
    Object.freeze({ id: 'free-space', label: 'Free space' }),
    Object.freeze({ id: 'own-address', label: 'The TV\'s own address' }),
    Object.freeze({ id: 'upload-helper', label: 'Upload helper' }),
    Object.freeze({ id: 'record', label: 'Record of sent pictures' }),
    Object.freeze({ id: 'lists', label: 'Picture lists' }),
    Object.freeze({ id: 'museum-pictures', label: 'Museum pictures' }),
    Object.freeze({ id: 'frame-crop', label: 'Frame Crop' })
  ]);

  function errText(e) {
    return String((e && e.message) || e || 'something went wrong');
  }

  // No address of any kind, no picture or client id on screen.
  function safeText(text, ownIp) {
    return ArtLink.screenSafe(String(text)
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s()<>"']+/gi, function (m) {
        var tail = /[.,;:!?]+$/.exec(m);
        return 'an address' + (tail ? tail[0] : '');
      }), ownIp)
      .slice(0, 200);
  }

  function gb(n) {
    return 'about ' + (Math.round(n / 1e8) / 10) + ' GB';
  }

  /*
   * run(deps, onRow) -> Promise of rows [{ id, label, status 'pass'|'fail'|'info', detail }].
   * deps: { connect: () => Promise<session>, envResult, net, record, sources, bundled, recordStore,
   *         keepSession? (true: the session from connect is left open at the end, for a shared one) }
   */
  function run(deps, onRow) {
    var d = deps || {};
    var env = d.envResult || {};
    var ownIp = typeof env.ownIp === 'string' ? env.ownIp : null;
    var rows = [];
    var session = null;
    var index = null;

    function row(id, status, detail) {
      var label = ROWS.filter(function (r) { return r.id === id; })[0].label;
      var r = { id: id, label: label, status: status, detail: safeText(detail, ownIp) };
      rows.push(r);
      if (typeof onRow === 'function') {
        try { onRow(r); } catch (e) { /* the screen must not stop the checks */ }
      }
      return r;
    }

    function step(fn) {
      return function () {
        return Promise.resolve().then(fn).then(undefined, function (e) {
          return e;
        });
      };
    }

    var steps = [
      step(function () {
        if (typeof d.connect !== 'function') {
          row('tv-link', 'fail', 'Not checked here.');
          return;
        }
        return d.connect().then(function (s) {
          session = s;
          row('tv-link', 'pass', 'The art service answered.');
        }, function (e) {
          row('tv-link', 'fail', 'The TV link did not work: ' + errText(e));
        });
      }),
      step(function () {
        if (!session) { row('art-api', 'fail', 'Not checked: no TV link.'); return; }
        row('art-api', session.apiVersion ? 'pass' : 'info', session.apiVersion ? 'Version ' + session.apiVersion : 'The TV did not say its version.');
      }),
      step(function () {
        if (!session) { row('my-photos', 'fail', 'Not checked: no TV link.'); return; }
        return session.contentList().then(function (l) {
          row('my-photos', 'pass', l.myPhotosCount + ' pictures in My Photos (' + l.count + ' in all).');
        }, function (e) {
          row('my-photos', 'fail', 'The list could not be read: ' + errText(e));
        });
      }),
      step(function () {
        if (!session) { row('free-space', 'info', 'Not checked: no TV link.'); return; }
        return session.freeSpace().then(function (fs) {
          if (!fs) {
            row('free-space', 'info', 'Not known on this TV.');
          } else {
            row('free-space', fs.systemLow ? 'fail' : 'pass', gb(fs.availableBytes) + ' free' + (fs.systemLow ? ', and the TV says its memory is low.' : '.'));
          }
        });
      }),
      step(function () {
        row('own-address', ownIp ? 'pass' : 'fail', ownIp ? 'Found.' : 'Not found. Adding pictures may still work.');
      }),
      step(function () {
        var rs = env.rawSocket || {};
        var w = rs.worker || null;
        var ok = Boolean(w && w.tizentvwasm && w.socketsManager);
        row('upload-helper', ok ? 'pass' : 'fail', ok ? 'Ready.' : (rs.workerError ? 'Could not be checked.' : 'Missing, so pictures cannot be sent.'));
      }),
      step(function () {
        var rec = d.record;
        var fileState = null;
        if (d.recordStore) {
          try {
            if (!d.recordStore.exists(FrameConfig.RECORD_PATHS.main)) {
              fileState = 'none';
            } else {
              JSON.parse(d.recordStore.read(FrameConfig.RECORD_PATHS.main));
              fileState = 'ok';
            }
          } catch (e) {
            fileState = 'bad';
          }
        }
        var c = rec && typeof rec.counts === 'function' ? rec.counts() : null;
        var counts = c ? (c.onTv + ' on the TV, ' + c.unconfirmed + ' not confirmed, ' + c.gone + ' removed from the TV.') : '';
        if (fileState === 'bad' || (rec && rec.problem)) {
          row('record', 'fail', ((rec && rec.problem) || 'The record file could not be read.') + (counts ? ' ' + counts : ''));
        } else if (fileState === 'none') {
          row('record', 'info', 'No record file yet (nothing sent from this app). ' + counts);
        } else {
          row('record', 'pass', 'Readable. ' + counts);
        }
      }),
      step(function () {
        if (!d.sources || typeof d.sources.loadIndex !== 'function') {
          row('lists', 'fail', 'Not checked here.');
          return;
        }
        return d.sources.loadIndex({ net: d.net, bundled: d.bundled }).then(function (r) {
          index = r && r.index;
          if (r && r.from === 'github') {
            row('lists', 'pass', 'Read from GitHub.');
          } else {
            row('lists', 'info', 'Using the copy in the app' + (r && r.problem ? ' (' + r.problem + ')' : '') + '.');
          }
        });
      }),
      step(function () {
        var entries = (index && Array.isArray(index.collections)) ? index.collections : [];
        var entry = entries.filter(function (e) { return e && e.kind === 'list'; })[0];
        if (!entry) { row('museum-pictures', 'info', 'No museum list to check.'); return; }
        return d.sources.loadCollection(entry, { net: d.net, bundled: d.bundled }).then(function (c) {
          var item = c && c.items && c.items[0];
          if (!item) {
            row('museum-pictures', 'fail', 'The list has no pictures' + (c && c.problem ? ' (' + c.problem + ')' : '') + '.');
            return;
          }
          return d.net.getBytes(item.previewUrl, { purpose: 'preview' }).then(function (r) {
            row('museum-pictures', 'pass', 'A preview came through (' + Math.round(r.bytes.byteLength / 1024) + ' KB).');
          }, function (e) {
            row('museum-pictures', 'fail', 'A preview could not be read: ' + errText(e));
          });
        });
      }),
      // Sends nothing: the Frame Crop website is read only when its collection is opened.
      step(function () {
        var entries = (index && Array.isArray(index.collections)) ? index.collections : [];
        var entry = entries.filter(function (e) { return e && e.kind === 'framecrop'; })[0];
        row('frame-crop', 'info', entry ? 'Read only when you open that collection.' : 'No Frame Crop collection in the lists.');
      })
    ];

    var i = 0;
    function next() {
      if (i >= steps.length) {
        return Promise.resolve();
      }
      var id = ROWS[i].id;
      var fn = steps[i];
      i += 1;
      var before = rows.length;
      return fn().then(function (e) {
        if (rows.length === before) {
          row(id, 'fail', e instanceof Error ? 'Could not be checked: ' + errText(e) : 'Could not be checked.');
        }
        return next();
      });
    }

    return next().then(function () {
      if (session && d.keepSession !== true) {
        try { session.close(); } catch (e) { /* ignore */ }
      }
      return rows;
    });
  }

  return Object.freeze({ ROWS: ROWS, run: run, safeText: safeText });
}));
