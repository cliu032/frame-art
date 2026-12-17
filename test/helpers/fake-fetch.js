/*
 * A fake fetch for the tests: maps allowed addresses to made-up responses and records every call.
 * Any call to an address that is not mapped is noted in unmapped and rejected, and the tests check
 * that unmapped stays empty. Nothing here touches the network.
 *
 * routes: { [url]: {
 *   status (default 200), headers ({ name: value }), chunks ([Uint8Array | string]) or body
 *   (Uint8Array | string), delayMs (before the answer), chunkDelayMs, url (the response's own url,
 *   default the asked one), noStream (only arrayBuffer, no body.getReader), error ('network'),
 *   hang (never answers, but honours abort), redirected
 * } }
 * A route may also be a function (url, init, n) -> route, for answers that change per call.
 */
'use strict';

function toBytes(b) {
  if (typeof b === 'string') { return new Uint8Array(Buffer.from(b, 'utf8')); }
  return new Uint8Array(b);
}

function createFakeFetch(routes = {}, options = {}) {
  const calls = [];
  const unmapped = [];
  const later = options.setTimeout || setTimeout;
  let active = 0;
  let maxActive = 0;
  const activeByHost = {};
  const maxByHost = {};
  const now = options.now || (() => Date.now());

  function fetch(url, init) {
    const n = calls.filter((c) => c.url === url).length;
    const call = { url, init: Object.assign({}, init), at: now(), endedAt: null };
    calls.push(call);
    const host = (() => { try { return new URL(url).hostname; } catch (e) { return '?'; } })();
    let route = routes[url];
    if (typeof route === 'function') { route = route(url, init, n); }
    if (!route) {
      unmapped.push(url);
      return Promise.reject(new TypeError('unmapped address in the test'));
    }
    active += 1;
    activeByHost[host] = (activeByHost[host] || 0) + 1;
    maxActive = Math.max(maxActive, active);
    maxByHost[host] = Math.max(maxByHost[host] || 0, activeByHost[host]);
    const done = () => {
      active -= 1;
      activeByHost[host] -= 1;
      call.endedAt = now();
    };
    return new Promise((resolve, reject) => {
      const signal = init && init.signal;
      let finished = false;
      const end = (fn, v) => {
        if (finished) { return; }
        finished = true;
        done();
        fn(v);
      };
      if (signal) {
        signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          end(reject, e);
        });
      }
      if (route.hang) { return; }
      later(() => {
        if (route.error) {
          end(reject, new TypeError('fetch failed'));
          return;
        }
        const chunks = (route.chunks || (route.body !== undefined ? [route.body] : [])).map(toBytes);
        const headers = Object.assign({}, route.headers || {});
        const lower = {};
        Object.keys(headers).forEach((k) => { lower[k.toLowerCase()] = String(headers[k]); });
        let i = 0;
        const response = {
          status: route.status === undefined ? 200 : route.status,
          url: route.url === undefined ? url : route.url,
          redirected: Boolean(route.redirected),
          type: 'basic',
          headers: { get: (name) => (Object.prototype.hasOwnProperty.call(lower, name.toLowerCase()) ? lower[name.toLowerCase()] : null) },
          arrayBuffer: () => Promise.resolve(Buffer.concat(chunks.map((c) => Buffer.from(c))).buffer.slice(0)),
          body: route.noStream ? null : {
            cancelled: false,
            getReader() {
              const body = this;
              return {
                read: () => new Promise((res) => {
                  later(() => {
                    if (i >= chunks.length || body.cancelled) { res({ done: true, value: undefined }); return; }
                    res({ done: false, value: chunks[i++] });
                  }, route.chunkDelayMs || 0);
                }),
                cancel: () => { body.cancelled = true; response.cancelled = true; return Promise.resolve(); }
              };
            },
            cancel() { this.cancelled = true; response.cancelled = true; return Promise.resolve(); }
          }
        };
        call.response = response;
        end(resolve, response);
      }, route.delayMs || 0);
    });
  }

  fetch.calls = calls;
  fetch.unmapped = unmapped;
  fetch.maxActive = () => maxActive;
  fetch.maxActiveFor = (host) => maxByHost[host] || 0;
  return fetch;
}

module.exports = { createFakeFetch };
