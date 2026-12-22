/*
 * Frame Art - the rows of the Check connection screen (global FrameChecks). Read-only.
 *
 * Each row says, in plain words, whether one part works: the TV link, the art service version,
 * My Photos, free space, the TV's own address (found or not, never the address), the upload helper,
 * the record, the lists and one museum preview. The Frame Crop row sends nothing: that website is
 * read only when its collection is opened. It never sends a write and never shows an address, a
 * picture id or a key.
 *
 * The link rows use their own short link, closed before the other rows run.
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

  var NO_LINK = 'Not checked: no TV link.';
  var HIDDEN_ROW = 'Not checked: the app was hidden. Press Enter to check again.';

  /*
   * run(deps, onRow) -> Promise of rows [{ id, label, status 'pass'|'fail'|'info', detail, advice? }].
   * deps: { withLink: (work) => Promise, wasStopped?: () => boolean, envResult, net, record, sources,
   *         bundled, recordStore }
   * withLink(work) runs work(session) on a fresh link and resolves after that link is closed; work
   * makes the four link rows and resolves { list, fs } (the reads it made, or null each), with
   * listError { code } when the list read found the art service not answering.
   * wasStopped() is true when the app was hidden since the check began: the My Photos and free
   * space rows then say so instead of showing what the closed link gave.
   */
  function run(deps, onRow) {
    var d = deps || {};
    var env = d.envResult || {};
    var ownIp = typeof env.ownIp === 'string' ? env.ownIp : null;
    var rows = [];
    var index = null;

    function has(id) {
      return rows.some(function (r) { return r.id === id; });
    }

    function row(id, status, detail, advice) {
      var label = ROWS.filter(function (r) { return r.id === id; })[0].label;
      var r = { id: id, label: label, status: status, detail: safeText(detail, ownIp) };
      if (typeof advice === 'string' && advice) { r.advice = safeText(advice, ownIp); }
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

    // The rows of the link step that have none yet, when there is no link.
    function noLinkRows() {
      if (!has('art-api')) { row('art-api', 'fail', NO_LINK); }
      if (!has('my-photos')) { row('my-photos', 'fail', NO_LINK); }
      if (!has('free-space')) { row('free-space', 'info', NO_LINK); }
    }

    // True when the app was hidden while the link rows ran: the link was then closed under the
    // reads, so what they gave is not the TV's answer and is not shown as one.
    function wasStopped() {
      return typeof d.wasStopped === 'function' && d.wasStopped() === true;
    }

    // The four link rows, on the one session of the check's own link.
    function linkRows(session) {
      var reads = { list: null, fs: null };
      var hiddenRow = function (id) {
        reads.list = null;
        reads.fs = null;
        row(id, id === 'free-space' ? 'info' : 'fail', HIDDEN_ROW);
      };
      row('tv-link', 'pass', 'The art service answered.');
      row('art-api', session.apiVersion ? 'pass' : 'info', session.apiVersion ? 'Version ' + session.apiVersion : 'The TV did not say its version.');
      return Promise.resolve().then(function () {
        return session.contentList();
      }).then(function (l) {
        if (wasStopped()) { hiddenRow('my-photos'); return; }
        reads.list = l;
        row('my-photos', 'pass', l.myPhotosCount + ' pictures in My Photos (' + l.count + ' in all).');
      }, function (e) {
        if (wasStopped()) {
          hiddenRow('my-photos');
        } else if (e && e.code === 'no-art-service') {
          reads.listError = { code: e.code };
          row('my-photos', 'fail', 'The list could not be read: the art service is not answering.', FrameConfig.TEXTS.noArtService);
        } else {
          row('my-photos', 'fail', 'The list could not be read: ' + errText(e));
        }
      }).then(function () {
        if (wasStopped()) { return null; }   // the link is closing: no read on it
        return session.freeSpace();
      }).then(function (fs) {
        if (wasStopped()) { hiddenRow('free-space'); return; }
        reads.fs = fs || null;
        if (!fs) {
          row('free-space', 'info', 'Not known on this TV.');
        } else {
          row('free-space', fs.systemLow ? 'fail' : 'pass', gb(fs.availableBytes) + ' free' + (fs.systemLow ? ', and the TV says its memory is low.' : '.'));
        }
      }, function () {
        if (wasStopped()) { hiddenRow('free-space'); return; }
        row('free-space', 'info', 'Not known on this TV.');
      }).then(function () {
        return reads;
      });
    }

    // Each step makes the rows of its ids; an id left without a row gets a plain fail row.
    var steps = [
      { ids: ['tv-link', 'art-api', 'my-photos', 'free-space'], fn: step(function () {
        if (typeof d.withLink !== 'function') {
          row('tv-link', 'fail', 'Not checked here.');
          noLinkRows();
          return undefined;
        }
        return Promise.resolve().then(function () {
          return d.withLink(linkRows);
        }).then(undefined, function (e) {
          if (!has('tv-link')) {
            if (e && e.code === 'no-art-service') {
              row('tv-link', 'fail', 'The art service is not answering.', FrameConfig.TEXTS.noArtService);
            } else if (e && e.code === 'stopped') {
              row('tv-link', 'fail', HIDDEN_ROW);
            } else {
              row('tv-link', 'fail', 'The TV link did not work: ' + errText(e));
            }
          }
          noLinkRows();
        });
      }) },
      { ids: ['own-address'], fn: step(function () {
        row('own-address', ownIp ? 'pass' : 'fail', ownIp ? 'Found.' : 'Not found. Adding pictures may still work.');
      }) },
      { ids: ['upload-helper'], fn: step(function () {
        var rs = env.rawSocket || {};
        var w = rs.worker || null;
        var ok = Boolean(w && w.tizentvwasm && w.socketsManager);
        row('upload-helper', ok ? 'pass' : 'fail', ok ? 'Ready.' : (rs.workerError ? 'Could not be checked.' : 'Missing, so pictures cannot be sent.'));
      }) },
      { ids: ['record'], fn: step(function () {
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
      }) },
      { ids: ['lists'], fn: step(function () {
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
      }) },
      { ids: ['museum-pictures'], fn: step(function () {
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
      }) },
      // Sends nothing: the Frame Crop website (an artist page, or its site map for all artists) is
      // read only when that collection is opened.
      { ids: ['frame-crop'], fn: step(function () {
        var entries = (index && Array.isArray(index.collections)) ? index.collections : [];
        var entry = entries.filter(function (e) { return e && (e.kind === 'framecrop' || e.kind === 'framecrop-artists'); })[0];
        row('frame-crop', 'info', entry ? 'Read only when you open that collection.' : 'No Frame Crop collection in the lists.');
      }) }
    ];

    var i = 0;
    function next() {
      if (i >= steps.length) {
        return Promise.resolve();
      }
      var st = steps[i];
      i += 1;
      return st.fn().then(function (e) {
        st.ids.forEach(function (id) {
          if (!has(id)) {
            row(id, 'fail', e instanceof Error ? 'Could not be checked: ' + errText(e) : 'Could not be checked.');
          }
        });
        return next();
      });
    }

    // the link is closed by withLink (the keeper), before the rows after the link step run
    return next().then(function () {
      return rows;
    });
  }

  return Object.freeze({ ROWS: ROWS, run: run, safeText: safeText });
}));
