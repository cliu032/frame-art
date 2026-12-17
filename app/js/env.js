/*
 * Frame Art - what the app can learn about the TV it runs on (global FrameEnv).
 *
 * The TV's own home network address (webapis.network.getIp and the systeminfo network
 * properties), the model and firmware, and whether the raw-socket extension exists inside a Worker.
 * Every probe is wrapped: a missing or silent API becomes a plain line, never a crash. The device's
 * unique id is never read. Ported from the owner's test app (js/env.js).
 *
 * Classic script: global FrameEnv on the TV, a CommonJS module under Node. Needs FrameConfig.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module && module.exports;
  var config = isNode ? require('./config.js') : root.FrameConfig;
  var api = factory(config);
  if (isNode) {
    module.exports = api;
  } else {
    root.FrameEnv = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (FrameConfig) {
  'use strict';

  function errText(e) {
    return (e && e.message) ? String(e.message) : String(e);
  }

  function safe(fn) {
    try {
      return { ok: true, value: fn() };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  }

  function has(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i += 1) {
      if (cur === null || cur === undefined) {
        return false;
      }
      try {
        cur = cur[path[i]];
      } catch (e) {
        return false;
      }
    }
    return cur !== undefined && cur !== null;
  }

  function withTimeout(promise, ms, setT, clearT) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setT(function () {
        if (!done) {
          done = true;
          resolve({ ok: false, error: 'no answer in ' + ms + ' ms' });
        }
      }, ms);
      promise.then(function (v) {
        if (!done) {
          done = true;
          clearT(timer);
          resolve(v);
        }
      }, function (e) {
        if (!done) {
          done = true;
          clearT(timer);
          resolve({ ok: false, error: errText(e) });
        }
      });
    });
  }

  // tizen.systeminfo.getPropertyValue as a promise of { ok, value | error }.
  function systemProperty(g, name) {
    return new Promise(function (resolve) {
      if (!has(g, ['tizen', 'systeminfo', 'getPropertyValue'])) {
        resolve({ ok: false, error: 'tizen.systeminfo not available' });
        return;
      }
      try {
        g.tizen.systeminfo.getPropertyValue(name, function (v) {
          resolve({ ok: true, value: v });
        }, function (e) {
          resolve({ ok: false, error: errText(e) });
        });
      } catch (e) {
        resolve({ ok: false, error: errText(e) });
      }
    });
  }

  // What a script can see about the raw-socket extension in one context. Detection only.
  function describeRawSocket(g) {
    var out = { tizentvwasm: false, socketsManager: false };
    var r = safe(function () {
      var t = g.tizentvwasm;
      out.tizentvwasm = t !== undefined && t !== null;
      if (out.tizentvwasm) {
        out.socketsManager = t.SocketsManager !== undefined && t.SocketsManager !== null;
      }
      return out;
    });
    if (!r.ok) {
      out.error = r.error;
    }
    return out;
  }

  // Same detection inside a Worker (the socket calls exist only there). Opens nothing.
  function probeWorker(g, scriptUrl, ms, setT, clearT) {
    if (typeof g.Worker !== 'function') {
      return Promise.resolve({ ok: false, error: 'Worker not available' });
    }
    var p = new Promise(function (resolve) {
      var w;
      try {
        w = new g.Worker(scriptUrl);
      } catch (e) {
        resolve({ ok: false, error: 'Worker could not start: ' + errText(e) });
        return;
      }
      var finish = function (v) {
        try { w.terminate(); } catch (e) { /* ignore */ }
        resolve(v);
      };
      w.onmessage = function (ev) {
        finish({ ok: true, value: ev.data });
      };
      w.onerror = function (ev) {
        finish({ ok: false, error: 'Worker error: ' + ((ev && ev.message) ? ev.message : 'unknown') });
      };
    });
    return withTimeout(p, ms, setT, clearT);
  }

  // The first candidate that is a TV address (FrameConfig.isTvAddress).
  function pickOwnIp(candidates) {
    var list = Array.isArray(candidates) ? candidates : [];
    for (var i = 0; i < list.length; i += 1) {
      var c = list[i];
      if (c && c.value && FrameConfig.isTvAddress(String(c.value))) {
        return { ip: String(c.value), source: c.source };
      }
    }
    return { ip: null, source: null };
  }

  /*
   * probe(g, opts) -> Promise of { ownIp, ownIpSource, facts { platformVersion, model, firmware,
   *   connectionType }, rawSocket { main, worker, workerError }, lines [{ status, text }] }.
   * Never rejects. The address itself is never put in a line.
   * opts: { setTimeout, clearTimeout, workerUrl, workerTimeoutMs, propertyTimeoutMs }
   */
  function probe(g, opts) {
    var o = opts || {};
    var setT = o.setTimeout || setTimeout;
    var clearT = o.clearTimeout || clearTimeout;
    var lines = [];
    var facts = { platformVersion: null, model: null, firmware: null, connectionType: null };
    var info = function (text) { lines.push({ status: 'info', text: text }); };
    var gg = g || {};

    return Promise.resolve().then(function () {
      if (has(gg, ['tizen', 'systeminfo', 'getCapability'])) {
        var pv = safe(function () { return gg.tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version'); });
        facts.platformVersion = pv.ok ? String(pv.value) : null;
        info(pv.ok ? 'Tizen ' + pv.value : 'Tizen version: could not be read');
      } else {
        info('Tizen system information is not available here');
      }

      // Model and firmware. The device unique id is deliberately never read.
      if (has(gg, ['webapis', 'productinfo'])) {
        var pi = gg.webapis.productinfo;
        var m = safe(function () { return pi.getModel(); });
        var f = safe(function () { return pi.getFirmware(); });
        facts.model = m.ok && m.value ? String(m.value) : null;
        facts.firmware = f.ok && f.value ? String(f.value) : null;
        info('Model ' + (facts.model || 'not known') + ', firmware ' + (facts.firmware || 'not known'));
      } else {
        info('Model and firmware: not available here');
      }

      var ipCandidates = [];
      if (has(gg, ['webapis', 'network'])) {
        var ipr = safe(function () { return gg.webapis.network.getIp(); });
        var ctr = safe(function () { return gg.webapis.network.getActiveConnectionType(); });
        var types = { 0: 'not connected', 1: 'wifi', 2: 'mobile', 3: 'cable' };
        facts.connectionType = ctr.ok ? (types[ctr.value] || String(ctr.value)) : null;
        ipCandidates.push({ source: 'webapis.network', value: ipr.ok ? ipr.value : null });
      }

      var mainSockets = describeRawSocket(gg);
      var propMs = (typeof o.propertyTimeoutMs === 'number') ? o.propertyTimeoutMs : 3000;
      return Promise.all([
        withTimeout(systemProperty(gg, 'WIFI_NETWORK'), propMs, setT, clearT),
        withTimeout(systemProperty(gg, 'ETHERNET_NETWORK'), propMs, setT, clearT)
      ]).then(function (props) {
        if (props[0].ok && props[0].value) {
          ipCandidates.push({ source: 'systeminfo WIFI_NETWORK', value: props[0].value.ipAddress });
        }
        if (props[1].ok && props[1].value) {
          ipCandidates.push({ source: 'systeminfo ETHERNET_NETWORK', value: props[1].value.ipAddress });
        }
        var own = pickOwnIp(ipCandidates);
        info(own.ip ? 'The TV\'s own address: found' : 'The TV\'s own address: not found (only the TV itself, 127.0.0.1, is used)');
        var workerUrl = o.workerUrl || 'js/probe-worker.js';
        var workerMs = (typeof o.workerTimeoutMs === 'number') ? o.workerTimeoutMs : 3000;
        return probeWorker(gg, workerUrl, workerMs, setT, clearT).then(function (worker) {
          var w = worker.ok ? worker.value : null;
          var inWorker = Boolean(w && w.tizentvwasm && w.socketsManager);
          info(worker.ok ? ('Upload helper (socket extension in a Worker): ' + (inWorker ? 'present' : 'missing'))
            : 'Upload helper: could not be checked');
          return {
            ownIp: own.ip,
            ownIpSource: own.source,
            facts: facts,
            rawSocket: { main: mainSockets, worker: w, workerError: worker.ok ? null : worker.error },
            lines: lines
          };
        });
      });
    }).then(undefined, function (e) {
      info('The TV could not be checked: ' + errText(e).slice(0, 80));
      return {
        ownIp: null,
        ownIpSource: null,
        facts: facts,
        rawSocket: { main: null, worker: null, workerError: 'not checked' },
        lines: lines
      };
    });
  }

  return Object.freeze({
    probe: probe,
    pickOwnIp: pickOwnIp,
    describeRawSocket: describeRawSocket
  });
}));
