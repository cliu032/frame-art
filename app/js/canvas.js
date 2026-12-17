/*
 * Frame Art - the TV's own picture drawing (global FrameCanvas), injected into FramePicture.
 *
 * decode: createImageBitmap of the downloaded bytes (it follows the picture's EXIF rotation).
 * render: a 3840 x 2160 canvas, the plain border colour, the picture drawn at the planned place,
 *         saved as a JPEG with toBlob, returned as bytes. The canvas is shrunk afterwards so its
 *         memory is given back at once.
 * release: closes the decoded picture.
 * Each failure throws a FrameError 'decode' or 'encode' in plain words.
 *
 * Measured on the TV: createImageBitmap plus a 3840 x 2160 canvas and toBlob JPEG take about 2 s.
 * Classic script: global FrameCanvas on the TV; under Node only its shape is tested with stubs.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameCanvas = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  function create(g) {
    function decode(bytes) {
      return Promise.resolve().then(function () {
        return g.createImageBitmap(new g.Blob([bytes]));
      }).then(function (bmp) {
        if (!bmp || !(bmp.width > 0) || !(bmp.height > 0)) {
          throw new Error('empty');
        }
        return { width: bmp.width, height: bmp.height, image: bmp };
      }).then(undefined, function () {
        throw FrameConfig.frameError('decode', 'The picture could not be opened.');
      });
    }

    function render(image, plan, opts) {
      var o = opts || {};
      var width = o.width || FrameConfig.LIMITS.tvWidth;
      var height = o.height || FrameConfig.LIMITS.tvHeight;
      var canvas = null;
      return Promise.resolve().then(function () {
        canvas = g.document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = o.background || FrameConfig.BORDER_COLOR;
        ctx.fillRect(0, 0, width, height);
        var dr = plan.draw;
        ctx.drawImage(image, dr.sx, dr.sy, dr.sw, dr.sh, dr.dx, dr.dy, dr.dw, dr.dh);
        return new Promise(function (resolve, reject) {
          canvas.toBlob(function (blob) {
            if (blob) { resolve(blob); } else { reject(new Error('no blob')); }
          }, 'image/jpeg', typeof o.quality === 'number' ? o.quality : FrameConfig.LIMITS.jpegQuality);
        });
      }).then(function (blob) {
        return blob.arrayBuffer();
      }).then(function (buf) {
        shrink(canvas);
        return buf;
      }, function () {
        shrink(canvas);
        throw FrameConfig.frameError('encode', 'The picture could not be fitted to the screen.');
      });
    }

    function shrink(canvas) {
      if (canvas) {
        try { canvas.width = 1; canvas.height = 1; } catch (e) { /* nothing more to do */ }
      }
    }

    function release(image) {
      if (image && typeof image.close === 'function') {
        try { image.close(); } catch (e) { /* nothing more to do */ }
      }
    }

    return Object.freeze({ decode: decode, render: render, release: release });
  }

  return Object.freeze({ create: create });
}));
