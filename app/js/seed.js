/*
 * Frame Art - the seed for the record of pictures already on the TV (global FrameArtSeed).
 * The committed copy is always empty. mac/build-app.js writes the owner's own seed, made by
 * mac/make-seed.js, into the build copy only. Never commit a copy with entries.
 */
(function (root, seed) {
  'use strict';
  function freeze(v) {
    if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (k) { freeze(v[k]); });
      Object.freeze(v);
    }
    return v;
  }
  freeze(seed);
  if (typeof module === 'object' && module && module.exports) {
    module.exports = seed;
  } else {
    root.FrameArtSeed = seed;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, {
  "format": "frame-art-seed",
  "version": 1,
  "seedId": null,
  "entries": []
}));
