/*
 * Frame Art - one picture made ready for the TV (global FramePicture).
 *
 * A JPEG that is already 3840 x 2160 (and upright) and at most LIMITS.maxPictureBytes goes to the TV
 * with its bytes untouched. Any other picture is drawn on a 3840 x 2160 canvas, either whole with a
 * plain border, or cropped to fill the screen when the list says so, then saved again as a JPEG; so
 * is a 3840 x 2160 JPEG whose file is bigger than that ('refit': drawn as it is, saved again at the
 * usual quality). What is sent is never bigger than LIMITS.maxPictureBytes. A picture that would
 * have to be enlarged more than 1.5 times is refused (it would look soft on the TV), and so is one
 * with more than LIMITS.maxSourcePixels pixels (opening it could use up the TV's memory).
 *
 * The canvas work itself is injected (js/canvas.js on the TV, a fake in the tests), so everything
 * here runs under Node. Classic script: global FramePicture on the TV, a CommonJS module under Node.
 * Needs FrameConfig and ArtUpload.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var upload = isNode ? require('./upload.js') : root.ArtUpload;
  var api = factory(config, upload);
  if (isNode) {
    module.exports = api;
  } else {
    root.FramePicture = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig, ArtUpload) {
  'use strict';

  var LIMITS = FrameConfig.LIMITS;

  function asBytes(b) {
    if (b instanceof Uint8Array) { return b; }
    if (b instanceof ArrayBuffer) { return new Uint8Array(b); }
    if (b && b.buffer instanceof ArrayBuffer) { return new Uint8Array(b.buffer, b.byteOffset || 0, b.byteLength); }
    return null;
  }

  // The EXIF orientation inside an APP1 block (start = first byte after the length), or 1.
  function exifOrientation(b, start, end) {
    if (end - start < 14) { return 1; }
    if (!(b[start] === 0x45 && b[start + 1] === 0x78 && b[start + 2] === 0x69 && b[start + 3] === 0x66 && b[start + 4] === 0 && b[start + 5] === 0)) {
      return 1;
    }
    var t = start + 6;
    var little;
    if (b[t] === 0x49 && b[t + 1] === 0x49) {
      little = true;
    } else if (b[t] === 0x4d && b[t + 1] === 0x4d) {
      little = false;
    } else {
      return 1;
    }
    var u16 = function (p) { return little ? (b[p] | (b[p + 1] << 8)) : ((b[p] << 8) | b[p + 1]); };
    var u32 = function (p) {
      return little ? ((b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216)
        : (b[p] * 16777216 + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]));
    };
    if (u16(t + 2) !== 42) { return 1; }
    var ifd = t + u32(t + 4);
    if (ifd + 2 > end) { return 1; }
    var count = u16(ifd);
    for (var i = 0; i < count; i += 1) {
      var e = ifd + 2 + i * 12;
      if (e + 12 > end) { break; }
      if (u16(e) === 0x0112) {
        var v = u16(e + 8);
        return (v >= 1 && v <= 8) ? v : 1;
      }
    }
    return 1;
  }

  /*
   * jpegInfo(bytes) -> { isJpeg: true, width, height, progressive, orientation } | { isJpeg: false }.
   * Reads the markers only, up to the frame header.
   */
  function jpegInfo(bytes) {
    var b = asBytes(bytes);
    if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) {
      return { isJpeg: false };
    }
    var orientation = 1;
    var p = 2;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) {
        return { isJpeg: false };
      }
      var marker = b[p + 1];
      if (marker === 0xff) { p += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) {
        return { isJpeg: false };
      }
      var len = (b[p + 2] << 8) | b[p + 3];
      if (len < 2 || p + 2 + len > b.length) {
        return { isJpeg: false };
      }
      var isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (len < 7) { return { isJpeg: false }; }
        var height = (b[p + 5] << 8) | b[p + 6];
        var width = (b[p + 7] << 8) | b[p + 8];
        if (!width || !height) { return { isJpeg: false }; }
        return {
          isJpeg: true,
          width: width,
          height: height,
          progressive: marker === 0xc2 || marker === 0xc6 || marker === 0xca || marker === 0xce,
          orientation: orientation
        };
      }
      if (marker === 0xe1 && orientation === 1) {
        orientation = exifOrientation(b, p + 4, p + 2 + len);
      }
      p += 2 + len;
    }
    return { isJpeg: false };
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /*
   * planFit(size, options, limits?) -> { kind 'pass'|'border'|'crop', scale, draw { sx, sy, sw, sh,
   * dx, dy, dw, dh } (integer pixels), problem null|'too-small' }. Pure.
   * options: { fit 'auto'|'border'|'crop', crop { x, y } (0..1) | null, isJpeg, orientation }
   */
  function planFit(size, options, limitsIn) {
    var L = limitsIn || LIMITS;
    var W = L.tvWidth;
    var H = L.tvHeight;
    var o = options || {};
    var w = Math.floor(Number(size && size.width) || 0);
    var h = Math.floor(Number(size && size.height) || 0);
    if (w < 1 || h < 1) {
      return { kind: 'border', scale: 0, draw: { sx: 0, sy: 0, sw: 0, sh: 0, dx: 0, dy: 0, dw: 0, dh: 0 }, problem: 'too-small' };
    }
    var orientation = o.orientation === undefined || o.orientation === null ? 1 : o.orientation;
    if (o.isJpeg && w === W && h === H && orientation === 1) {
      return { kind: 'pass', scale: 1, draw: { sx: 0, sy: 0, sw: w, sh: h, dx: 0, dy: 0, dw: W, dh: H }, problem: null };
    }
    var scale;
    var draw;
    var kind;
    if (o.fit === 'crop') {
      kind = 'crop';
      scale = Math.max(W / w, H / h);
      var sw = Math.min(w, Math.round(W / scale));
      var sh = Math.min(h, Math.round(H / scale));
      var fx = (o.crop && typeof o.crop.x === 'number') ? clamp(o.crop.x, 0, 1) : 0.5;
      var fy = (o.crop && typeof o.crop.y === 'number') ? clamp(o.crop.y, 0, 1) : 0.5;
      var sx = Math.round(clamp(fx * w - sw / 2, 0, w - sw));
      var sy = Math.round(clamp(fy * h - sh / 2, 0, h - sh));
      draw = { sx: sx, sy: sy, sw: sw, sh: sh, dx: 0, dy: 0, dw: W, dh: H };
    } else {
      kind = 'border';
      scale = Math.min(W / w, H / h);
      var dw = Math.min(W, Math.round(w * scale));
      var dh = Math.min(H, Math.round(h * scale));
      draw = { sx: 0, sy: 0, sw: w, sh: h, dx: Math.floor((W - dw) / 2), dy: Math.floor((H - dh) / 2), dw: dw, dh: dh };
    }
    return { kind: kind, scale: scale, draw: draw, problem: scale > L.maxUpscale ? 'too-small' : null };
  }

  // About how many bytes the picture sent to the TV will be.
  function estimateBytes(item) {
    var i = item || {};
    var isJpeg = typeof i.fullUrl === 'string' && /\.jpe?g$/i.test(i.fullUrl.split('?')[0]);
    if (isJpeg && i.fullWidth === LIMITS.tvWidth && i.fullHeight === LIMITS.tvHeight &&
        typeof i.fullBytes === 'number' && i.fullBytes > 0) {
      return i.fullBytes;
    }
    return LIMITS.estimateBytes;
  }

  function fail(code, message) {
    return FrameConfig.frameError(code, message);
  }

  // A byte count in whole MB (1 MB = 1048576 bytes here), for the words on the screen.
  function wholeMB(n) {
    return Math.round(n / 1048576);
  }

  function tooManyPixels(w, h) {
    return w * h > LIMITS.maxSourcePixels;
  }

  function tooManyPixelsError(w, h) {
    return fail('too-big', 'The picture has too many pixels for the TV (' + w + ' x ' + h + ').');
  }

  function isFrameError(e) {
    return Boolean(e && typeof e.code === 'string' && FrameConfig.ERROR_CODES.indexOf(e.code) !== -1 && e.extra);
  }

  function toArrayBuffer(b) {
    if (b instanceof ArrayBuffer) { return b; }
    var u = asBytes(b);
    if (!u) { return null; }
    return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
  }

  /*
   * prepare(item, deps) -> Promise of { itemId, item, bytes (ArrayBuffer), byteLength, sha256, kind,
   * sourceWidth, sourceHeight }, or rejects with a FrameError in plain words.
   * kind: 'pass' (the downloaded bytes, untouched) | 'border' | 'crop' | 'refit' (drawn on the canvas).
   * deps: { net, canvas { decode, render, release }, subtle?, onStage?('downloading'|'fitting') }
   */
  function prepare(item, deps) {
    var d = deps || {};
    var stage = function (s) {
      if (typeof d.onStage === 'function') {
        try { d.onStage(s); } catch (e) { /* the screen must not stop the work */ }
      }
    };
    var it = item || {};
    stage('downloading');
    return Promise.resolve().then(function () {
      return d.net.getBytes(it.fullUrl, { purpose: 'picture' });
    }).then(undefined, function (e) {
      // FrameNet's general words, said for a picture in the owner's terms
      if (e && e.code === 'too-big') {
        throw fail('too-big', 'The picture\'s file is bigger than the app takes (' + wholeMB(LIMITS.maxDownloadBytes) + ' MB).');
      }
      if (e && e.code === 'timeout') {
        throw fail('timeout', 'The picture took too long to download (more than ' + Math.round(FrameConfig.TIMEOUTS.pictureMs / 1000) + ' seconds).');
      }
      throw e;
    }).then(function (got) {
      var bytes = toArrayBuffer(got && got.bytes);
      if (!bytes || bytes.byteLength === 0) {
        throw fail('not-a-picture', 'The download was empty.');
      }
      var info = jpegInfo(bytes);
      if (!info.isJpeg) {
        throw fail('not-a-picture', 'The download is not a JPEG picture.');
      }
      // checked before the picture is ever opened
      if (tooManyPixels(info.width, info.height)) {
        throw tooManyPixelsError(info.width, info.height);
      }
      var headerPlan = planFit({ width: info.width, height: info.height }, { fit: it.fit, crop: it.crop || null, isJpeg: true, orientation: info.orientation });
      if (headerPlan.kind === 'pass' && bytes.byteLength <= LIMITS.maxPictureBytes) {
        return { bytes: bytes, kind: 'pass', w: info.width, h: info.height };
      }
      // from here on the picture is drawn on the canvas (a 'pass' too big to send is re-fitted)
      stage('fitting');
      var decoded = null;
      // the original is not needed once it is opened: hold it only until then (TV memory)
      var src = bytes;
      bytes = null;
      got = null;
      return Promise.resolve().then(function () {
        var s = src;
        src = null;
        return d.canvas.decode(s);
      }).then(undefined, function (e) {
        throw isFrameError(e) ? e : fail('decode', 'The picture could not be opened.');
      }).then(function (dec) {
        decoded = dec;
        if (!dec || !(dec.width > 0) || !(dec.height > 0)) {
          throw fail('decode', 'The picture could not be opened.');
        }
        // in case the header was wrong (the opened picture is released below)
        if (tooManyPixels(dec.width, dec.height)) {
          throw tooManyPixelsError(dec.width, dec.height);
        }
        var plan = planFit({ width: dec.width, height: dec.height }, { fit: it.fit, crop: it.crop || null, isJpeg: true, orientation: info.orientation });
        if (plan.kind === 'pass') {
          // already the TV's size: drawn as it is, the whole picture, no border, no crop
          plan = { kind: 'refit', scale: plan.scale, draw: plan.draw, problem: plan.problem };
        }
        if (plan.problem === 'too-small') {
          throw fail('too-small', 'The picture is too small for the TV (it would need to be enlarged more than ' + LIMITS.maxUpscale + ' times).');
        }
        return Promise.resolve().then(function () {
          return d.canvas.render(dec.image, plan, {
            width: LIMITS.tvWidth,
            height: LIMITS.tvHeight,
            background: FrameConfig.BORDER_COLOR,
            quality: LIMITS.jpegQuality
          });
        }).then(undefined, function (e) {
          throw isFrameError(e) ? e : fail('encode', 'The picture could not be fitted to the screen.');
        }).then(function (out) {
          var buf = toArrayBuffer(out);
          if (!buf) {
            throw fail('encode', 'The picture could not be fitted to the screen.');
          }
          return { bytes: buf, kind: plan.kind, w: dec.width, h: dec.height };
        });
      }).then(function (v) {
        release(decoded);
        return v;
      }, function (e) {
        release(decoded);
        throw e;
      });

      function release(dec) {
        if (dec && dec.image !== undefined) {
          try { d.canvas.release(dec.image); } catch (e) { /* nothing more to do */ }
        }
      }
    }).then(function (made) {
      var check = ArtUpload.checkJpeg(made.bytes, LIMITS.maxPictureBytes);
      if (!check.ok) {
        if (made.kind === 'pass') {
          throw fail(check.byteLength > LIMITS.maxPictureBytes ? 'too-big' : 'not-a-picture', 'The picture cannot be sent: ' + check.problem + '.');
        }
        if (check.byteLength > LIMITS.maxPictureBytes) {
          throw fail('too-big', 'The picture is still too big to send after fitting it to the screen (more than ' +
            wholeMB(LIMITS.maxPictureBytes) + ' MB).');
        }
        throw fail('encode', 'The fitted picture cannot be sent: ' + check.problem + '.');
      }
      return ArtUpload.sha256Hex(made.bytes, d.subtle).then(function (hex) {
        return {
          itemId: it.id,
          item: it,
          bytes: made.bytes,
          byteLength: made.bytes.byteLength,
          sha256: hex,
          kind: made.kind,
          sourceWidth: made.w,
          sourceHeight: made.h
        };
      });
    });
  }

  return Object.freeze({
    jpegInfo: jpegInfo,
    planFit: planFit,
    estimateBytes: estimateBytes,
    prepare: prepare
  });
}));
