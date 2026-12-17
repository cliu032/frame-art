/*
 * Frame Art - one batch of pictures going to the TV (global FrameBatch).
 *
 * A batch is made from exactly the pictures on the Confirm screen (at most 20). Making it creates
 * the batch latch (the ONLY call of ArtLink.newBatchLatch in the app); confirm() arms it (the ONLY arming
 * of a latch in the app), and only the screen code calls confirm(), when Enter is pressed on
 * Confirm. run() then goes picture by picture: download and fit, skip what the TV already has,
 * upload once, record the result. Nothing is ever retried by itself. An unclear answer from the TV
 * stops the batch and says to check My Photos by hand. A picture that cannot have reached the TV
 * (for example the TV did not answer the request) stops the batch too; its row says "Not added"
 * with the reason, and it is not recorded as possibly on the TV.
 *
 * Classic script: global FrameBatch on the TV, a CommonJS module under Node. Needs FrameConfig,
 * ArtLink and FramePicture.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var artLink = isNode ? require('./artlink.js') : root.ArtLink;
  var picture = isNode ? require('./picture.js') : root.FramePicture;
  var api = factory(config, artLink, picture);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameBatch = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, ArtLink, FramePicture) {
  'use strict';

  // 'not-added': the request went out, but the picture cannot have reached the TV (no answer, an
  // address the app refuses, a helper that could not start, a short send). Nothing is recorded.
  var STATES = Object.freeze(['added', 'skipped-already-on-tv', 'failed-before-sending', 'refused-by-tv', 'not-added', 'sent-not-confirmed', 'not-started']);

  var WORDS = Object.freeze({
    waiting: 'Waiting',
    'added': 'Added',
    'skipped-already-on-tv': 'Not sent: already on the TV',
    'failed-before-sending': 'Not sent: ',
    'refused-by-tv': 'Not added: ',
    'not-added': 'Not added: ',
    'sent-not-confirmed': 'Maybe added: the TV did not confirm. Check My Photos by hand.',
    'not-started': 'Not started: ',
    stages: Object.freeze({
      downloading: 'Getting the picture',
      fitting: 'Fitting it to the screen',
      asking: 'Asking the TV for a slot',
      sending: 'Sending',
      waiting: 'Waiting for the TV'
    })
  });

  var NO_ROOM = 'My Photos does not have enough room';
  var BACK = 'you stopped the batch';
  var UNCLEAR = 'the batch stopped because the TV did not confirm a picture';
  var REFUSED = 'the batch stopped because the TV refused a picture';
  var NOT_SENT = 'the batch stopped because a picture could not be sent';

  // A reason as the middle of a sentence: screen-safe (no address, id or key), and a first capital
  // made small unless the word is all capitals (for example "TV").
  function inSentence(r) {
    var t = ArtLink.screenSafe(r);
    return /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
  }

  // The plain words for a final state and its reason.
  function wordsFor(state, reason) {
    var r = String(reason || '').replace(/\s+$/, '');
    switch (state) {
      case 'added': return WORDS.added;
      case 'skipped-already-on-tv': return WORDS['skipped-already-on-tv'];
      case 'failed-before-sending': return WORDS['failed-before-sending'] + (r || 'something went wrong');
      case 'refused-by-tv': return WORDS['refused-by-tv'] + (r || 'the TV said no');
      case 'not-added': return WORDS['not-added'] + (r ? inSentence(r) : 'the picture could not be sent');
      case 'sent-not-confirmed': return r ? 'Maybe added: ' + inSentence(r) : WORDS['sent-not-confirmed'];
      case 'not-started': return WORDS['not-started'] + (r || 'stopped');
      default: return r;
    }
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function freezeItem(item) {
    var copy = {};
    Object.keys(item || {}).forEach(function (k) {
      var v = item[k];
      copy[k] = (v && typeof v === 'object') ? Object.freeze(Object.assign({}, v)) : v;
    });
    return Object.freeze(copy);
  }

  /*
   * create(items, deps) -> batch, or throws FrameError 'batch-empty' | 'batch-too-big' | 'batch-duplicate'.
   * deps: { session, net, record, canvas, subtle?, setTimeout, clearTimeout, now?, limits?, timeouts? }
   */
  function create(items, deps) {
    var d = deps || {};
    var list = Array.isArray(items) ? items : [];
    // THE ONLY CALL OF THE LATCH MAKER IN THE APP: exactly the pictures on the Confirm screen.
    var latch = ArtLink.newBatchLatch(list.map(function (i) { return i && i.id; }));
    var frozen = Object.freeze(list.map(freezeItem));
    var limits = {};
    Object.keys(FrameConfig.LIMITS).forEach(function (k) { limits[k] = FrameConfig.LIMITS[k]; });
    Object.keys(d.limits || {}).forEach(function (k) { if (typeof d.limits[k] === 'number') { limits[k] = d.limits[k]; } });
    var setT = d.setTimeout || setTimeout;
    var estimatedBytes = frozen.reduce(function (sum, it) { return sum + FramePicture.estimateBytes(it); }, 0);
    var maybeOnTvCount = frozen.filter(function (it) {
      try { return d.record && d.record.itemState(it) === 'maybe-on-tv'; } catch (e) { return false; }
    }).length;
    var confirmed = false;
    var ran = false;

    function pause(ms) {
      return new Promise(function (resolve) { setT(resolve, Math.max(0, ms)); });
    }

    function confirm() {
      if (confirmed) {
        return;
      }
      confirmed = true;
      latch.arm();
    }

    function stopAfterCurrent() {
      latch.stop(BACK);
    }

    function run(onUpdate) {
      if (!confirmed) {
        return Promise.reject(FrameConfig.frameError('not-confirmed', 'The batch was not confirmed, so nothing was sent.'));
      }
      if (ran) {
        return Promise.reject(FrameConfig.frameError('already-run', 'This batch already ran. Pick the pictures again to send more.'));
      }
      ran = true;
      var update = function (u) {
        if (typeof onUpdate === 'function') {
          try { onUpdate(u); } catch (e) { /* the screen must not stop the batch */ }
        }
      };
      var results = frozen.map(function (it) {
        return { itemId: it.id, title: it.title || 'Untitled', state: 'waiting', reason: null, contentId: null };
      });
      var stoppedBecause = null;
      var recordProblem = null;
      var myPhotosCount = null;
      var session = d.session;
      var record = d.record;

      function finish(i, state, reason, contentId) {
        results[i].state = state;
        results[i].reason = reason || null;
        results[i].contentId = contentId || null;
        update({ itemId: results[i].itemId, state: state, words: wordsFor(state, reason) });
      }

      function saveRecord() {
        return record.save().then(function (r) {
          if (!r.ok) { recordProblem = r.problem || 'The app could not save its record of this.'; }
        }, function () {
          recordProblem = 'The app could not save its record of this.';
        });
      }

      function stopReasonWords() {
        var r = latch.stopReason();
        return r || 'the batch was stopped';
      }

      function oneItem(i) {
        var it = frozen[i];
        if (latch.isStopped()) {
          finish(i, 'not-started', stopReasonWords());
          return Promise.resolve(false);
        }
        var stage = function (st) {
          update({ itemId: it.id, state: 'working', stage: st, words: WORDS.stages[st] || 'Working' });
        };
        return FramePicture.prepare(it, { net: d.net, canvas: d.canvas, subtle: d.subtle, onStage: stage }).then(function (prepared) {
          var known = record.has({ sha256: prepared.sha256 });
          if (known && known.state === 'on-tv') {
            finish(i, 'skipped-already-on-tv', null);
            return false;
          }
          if (latch.isStopped()) {
            finish(i, 'not-started', stopReasonWords());
            return false;
          }
          var sha = prepared.sha256;
          var size = prepared.byteLength;
          // THE ONLY UPLOAD CALL IN THE APP (once per picture, never in a retry).
          return session.uploadOne({ itemId: it.id, bytes: prepared.bytes, byteLength: size }, latch, stage).then(function (r) {
            var entry = { sha256: sha, sourceUrl: it.fullUrl || null, title: it.title || 'Untitled', collectionId: it.collectionId || null, itemId: it.id, bytes: size };
            if (r.state === 'added') {
              record.add(Object.assign(entry, { contentId: r.contentId, state: 'on-tv' }));
              finish(i, 'added', null, r.contentId);
              return saveRecord().then(function () { return true; });
            }
            if (r.state === 'sent-not-confirmed' && r.couldNotArrive === true) {
              // the request went out but the picture cannot have reached the TV: nothing is
              // recorded, the batch still stops, and nothing is tried again
              latch.stop(NOT_SENT);
              stoppedBecause = 'Stopped: a picture could not be sent to the TV.';
              finish(i, 'not-added', r.reason);
              return true;
            }
            if (r.state === 'sent-not-confirmed') {
              record.add(Object.assign(entry, { contentId: null, state: 'unconfirmed' }));
              latch.stop(UNCLEAR);
              stoppedBecause = 'Stopped: the TV did not confirm one picture. Check My Photos by hand.';
              finish(i, 'sent-not-confirmed', r.reason);
              return saveRecord().then(function () { return true; });
            }
            if (r.state === 'refused-by-tv') {
              latch.stop(REFUSED);
              stoppedBecause = 'Stopped: the TV refused a picture (' + (r.reason || 'no reason given') + ').';
              finish(i, 'refused-by-tv', r.reason);
              return true;
            }
            finish(i, 'failed-before-sending', r.reason);
            return false;
          });
        }, function (e) {
          finish(i, 'failed-before-sending', (e && e.message) ? String(e.message).replace(/\.$/, '') : 'the picture could not be made ready');
          return false;
        });
      }

      function loop(i) {
        if (i >= frozen.length) {
          return Promise.resolve();
        }
        return oneItem(i).then(undefined, function () {
          // Something unexpected went wrong. If the request may have gone, treat it as unclear:
          // record nothing new, stop the batch and say to check by hand. Never retried.
          var id = frozen[i].id;
          if (latch.isUsed(id)) {
            latch.stop(UNCLEAR);
            stoppedBecause = 'Stopped: the TV did not confirm one picture. Check My Photos by hand.';
            finish(i, 'sent-not-confirmed', 'Something went wrong after sending. Check My Photos by hand.');
            return true;
          }
          finish(i, 'failed-before-sending', 'something went wrong before sending');
          return false;
        }).then(function (sentSomething) {
          if (sentSomething && i + 1 < frozen.length && !latch.isStopped()) {
            return pause(limits.pauseBetweenUploadsMs);
          }
          return undefined;
        }).then(function () {
          return loop(i + 1);
        });
      }

      function enoughRoom() {
        return Promise.resolve().then(function () {
          return session.freeSpace();
        }).then(function (fs) {
          if (fs && typeof fs.availableBytes === 'number' &&
              (fs.availableBytes < estimatedBytes + limits.freeSpaceMarginBytes || fs.systemLow === true)) {
            return false;
          }
          return true;
        }, function () { return true; });
      }

      return enoughRoom().then(function (room) {
        if (!room) {
          stoppedBecause = NO_ROOM + '.';
          latch.stop(NO_ROOM);
          frozen.forEach(function (it, i) { finish(i, 'not-started', NO_ROOM); });
          return undefined;
        }
        return loop(0);
      }).then(function () {
        if (latch.isStopped() && latch.stopReason() === BACK && !stoppedBecause) {
          stoppedBecause = 'Stopped after you pressed Back.';
        }
        if (!session || typeof session.isOpen !== 'function' || !session.isOpen()) {
          return undefined;
        }
        return session.contentList().then(function (live) {
          myPhotosCount = live.myPhotosCount;
          record.reconcile(live.ids);
          return saveRecord();
        }, function () { return undefined; });
      }).then(function () {
        var added = results.filter(function (r) { return r.state === 'added'; }).length;
        var summary = {
          results: results.map(function (r) {
            return { itemId: r.itemId, title: r.title, state: r.state, reason: r.reason, contentId: r.contentId };
          }),
          added: added,
          notAdded: results.length - added,
          stoppedBecause: stoppedBecause,
          myPhotosCount: myPhotosCount,
          recordProblem: recordProblem,
          line: null
        };
        summary.line = summaryLine(summary);
        return summary;
      });
    }

    return Object.freeze({
      items: frozen,
      count: frozen.length,
      estimatedBytes: estimatedBytes,
      approxMB: Math.ceil(estimatedBytes / 1e6),
      maybeOnTvCount: maybeOnTvCount,
      confirm: confirm,
      isConfirmed: function () { return confirmed; },
      stopAfterCurrent: stopAfterCurrent,
      run: run
    });
  }

  // One plain sentence for the end of the Progress screen.
  function summaryLine(s) {
    var count = function (st) { return s.results.filter(function (r) { return r.state === st; }).length; };
    var parts = [];
    if (s.added) { parts.push(plural(s.added, 'added', 'added')); }
    var notSent = count('failed-before-sending') + count('skipped-already-on-tv');
    if (notSent) { parts.push(notSent + ' not sent'); }
    var refused = count('refused-by-tv') + count('not-added');
    if (refused) { parts.push(refused + ' not added'); }
    var maybe = count('sent-not-confirmed');
    if (maybe) { parts.push(maybe + ' maybe added'); }
    var notStarted = count('not-started');
    if (notStarted) { parts.push(notStarted + ' not started'); }
    var text = parts.length ? parts.join('. ') + '.' : 'Nothing was added.';
    text = text.charAt(0).toUpperCase() + text.slice(1);
    if (s.stoppedBecause) { text = s.stoppedBecause + ' ' + text; }
    if (s.recordProblem) { text += ' The app could not save its record of this.'; }
    return text;
  }

  return Object.freeze({
    STATES: STATES,
    WORDS: WORDS,
    wordsFor: wordsFor,
    summaryLine: summaryLine,
    create: create
  });
}));
