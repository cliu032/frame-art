/*
 * Test helpers for the sources tests (owner: sources).
 *
 * startFakeWeb(): a local http server on 127.0.0.1 that plays GitHub, the museum's picture host,
 * the museum API and the art website with made-up content. A request for
 * https://<host>/<path>?<query> is served from http://127.0.0.1:<port>/<host>/<path>?<query>.
 *
 * createFakeNet({ web }): a stand-in for FrameNet (getText, getBytes, getJson with purposes),
 * independent of app/js/net.js. Like FrameNet it checks every address with FrameConfig.checkUrl
 * BEFORE any request (a refusal never reaches the server), honours maxBytes and time-outs, and
 * records every call. It sends requests only to 127.0.0.1.
 */
'use strict';

const http = require('http');
const FrameConfig = require('../../app/js/config.js');

function startFakeWeb() {
  const routes = new Map();
  const hits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const parts = u.pathname.split('/');
    const host = parts[1] || '';
    const path = '/' + parts.slice(2).join('/');
    hits.push({ host, path, query: u.search, method: req.method });
    const route = routes.get(host + path);
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const answer = typeof route === 'function' ? route({ host, path, query: u.searchParams }) : route;
    const send = () => {
      const body = typeof answer.body === 'string' || Buffer.isBuffer(answer.body)
        ? answer.body
        : JSON.stringify(answer.body);
      res.writeHead(answer.status || 200, Object.assign({ 'content-type': answer.type || 'application/json' }, answer.headers || {}));
      res.end(body);
    };
    if (answer.delayMs) {
      setTimeout(send, answer.delayMs);
    } else {
      send();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        hits,
        // set('https://host/path', { status, body, type, headers, delayMs }) or a function(req) -> that
        set(url, answer) {
          const u = new URL(url);
          routes.set(u.host + u.pathname, answer);
        },
        clear() {
          routes.clear();
          hits.length = 0;
        },
        toLocal(url) {
          const u = new URL(url);
          return 'http://127.0.0.1:' + port + '/' + u.host + u.pathname + u.search;
        },
        close() {
          return new Promise((r) => server.close(() => r()));
        }
      });
    });
  });
}

function defaultMax(purpose) {
  const L = FrameConfig.LIMITS;
  switch (purpose) {
    case 'lists': return L.maxListBytes;
    case 'page': return L.maxPageBytes;
    case 'preview': return L.maxPreviewBytes;
    case 'picture': return L.maxDownloadBytes;
    default: return 65536;
  }
}

function createFakeNet(opts) {
  const web = opts.web;
  const calls = [];
  const counts = { requests: 0, refused: 0 };

  async function getBytes(url, o) {
    const options = o || {};
    const purpose = options.purpose;
    calls.push({ url, purpose, maxBytes: options.maxBytes, timeoutMs: options.timeoutMs });
    const check = FrameConfig.checkUrl(url, purpose);
    if (!check.ok) {
      counts.refused += 1;
      throw FrameConfig.frameError('host-not-allowed', check.problem);
    }
    counts.requests += 1;
    const maxBytes = typeof options.maxBytes === 'number' ? options.maxBytes : defaultMax(purpose);
    let res;
    try {
      res = await fetch(web.toLocal(check.url), {
        redirect: 'error',
        signal: AbortSignal.timeout(typeof options.timeoutMs === 'number' ? options.timeoutMs : 5000)
      });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        throw FrameConfig.frameError('timeout', 'No answer in time.');
      }
      throw FrameConfig.frameError('network', 'The website could not be reached.');
    }
    if (res.status !== 200) {
      throw FrameConfig.frameError('http', 'The website answered ' + res.status + '.', { status: res.status });
    }
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > maxBytes) {
      throw FrameConfig.frameError('too-big', 'The answer is too big.');
    }
    return { bytes, contentType: res.headers.get('content-type'), url: check.url };
  }

  async function getText(url, o) {
    const r = await getBytes(url, o);
    return { text: new TextDecoder('utf-8').decode(r.bytes), contentType: r.contentType, url: r.url };
  }

  async function getJson(url, o) {
    const r = await getText(url, o);
    let value;
    try {
      value = JSON.parse(r.text);
    } catch (e) {
      throw FrameConfig.frameError('bad-reply', 'The answer is not readable.');
    }
    return { value, url: r.url };
  }

  return {
    getBytes,
    getText,
    getJson,
    calls,
    stats() {
      return { requests: counts.requests, refused: counts.refused };
    }
  };
}

// A net whose every call fails the test: for code that must not ask anything.
function createSilentNet() {
  const calls = [];
  const fail = (url) => {
    calls.push(url);
    return Promise.reject(new Error('no request was expected, got ' + url));
  };
  return { getBytes: fail, getText: fail, getJson: fail, calls };
}

module.exports = { startFakeWeb, createFakeNet, createSilentNet };
