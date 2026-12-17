/*
 * Frame Art - worker probe. Reports whether the raw-socket extension object exists
 * inside a Worker. Detection only: it opens nothing and creates nothing.
 */
(function () {
  'use strict';
  var out = { webAssembly: false, tizentvwasm: false, socketsManager: false, keys: [] };
  try {
    out.webAssembly = typeof self.WebAssembly === 'object' && self.WebAssembly !== null;
    var t = self.tizentvwasm;
    out.tizentvwasm = t !== undefined && t !== null;
    if (out.tizentvwasm) {
      out.socketsManager = t.SocketsManager !== undefined && t.SocketsManager !== null;
      out.keys = Object.keys(t).slice(0, 12);
    }
  } catch (e) {
    out.error = (e && e.message) ? e.message : String(e);
  }
  self.postMessage(out);
}());
