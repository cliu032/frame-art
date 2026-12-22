/*
 * app/js/net.js with a fake fetch and a fake clock: the host check runs before fetch, redirects are
 * refused, size caps (Content-Length and streamed), time limits, the Frame Crop gate (one at a time,
 * at least 1000 ms between) and at most two requests at once to other websites.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const FrameNet = require('../app/js/net.js');
const { createFakeFetch } = require('./helpers/fake-fetch.js');

const CMA = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_web.jpg';
const CMA_FULL = 'https://openaccess-cdn.clevelandart.org/0000.001/0000.001_print.jpg';
const LIST = 'https://raw.githubusercontent.com/cliu032/frame-art/main/lists/index.json';
const PAGE = 'https://art.framecrop.app/artists/example-painter';
const SITEMAP = 'https://art.framecrop.app/sitemap.xml';
const THUMB = (n) => 'https://reframed.nyc3.cdn.digitaloceanspaces.com/thumb/example-painter/Made_Up_' + n + '.jpg';

function fakeClock() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) { await new Promise((r) => setImmediate(r)); }
  };
  return {
    now: () => t,
    setTimeout: (fn, ms) => { seq += 1; timers.set(seq, { at: t + Math.max(0, ms || 0), fn }); return seq; },
    clearTimeout: (id) => { timers.delete(id); },
    async runUntil(promise) {
      let settled = false;
      promise.then(() => { settled = true; }, () => { settled = true; });
      for (let i = 0; i < 100000; i += 1) {
        await flush();
        if (settled) { return; }
        if (timers.size === 0) { throw new Error('stuck: nothing more to run'); }
        const [id, tm] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        timers.delete(id);
        t = Math.max(t, tm.at);
        tm.fn();
      }
      throw new Error('too many steps');
    }
  };
}

function setup(routes, opts = {}) {
  const clock = fakeClock();
  const fetch = createFakeFetch(routes, { setTimeout: clock.setTimeout, now: clock.now });
  const net = FrameNet.create(Object.assign({ fetch, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now }, opts));
  const run = async (promise) => {
    let out;
    let err;
    const p = promise.then((v) => { out = v; }, (e) => { err = e; });
    await clock.runUntil(p);
    await p;
    return { out, err };
  };
  return { clock, fetch, net, run };
}

function jpegish(n) {
  const b = new Uint8Array(n);
  b.set([0xff, 0xd8, 0xff]);
  return b;
}

test('a refused address is refused before fetch is called', async () => {
  const { fetch, net, run } = setup({});
  for (const [url, purpose] of [['https://example.com/a.jpg', 'picture'], [CMA, 'page'], [PAGE + '?x=1', 'page'],
    ['http://127.0.0.1:8001/api/v2/', 'picture'], [CMA, undefined]]) {
    const { err } = await run(net.getBytes(url, { purpose }));
    assert.equal(err.code, 'host-not-allowed', url);
    assert.ok(err.message.length > 5);
  }
  assert.equal(fetch.calls.length, 0);
  assert.equal(net.stats().refused, 5);
  assert.equal(net.stats().requests, 0);
});

test('fetch gets GET, redirect error, no credentials, a signal, and no-store only for lists', async () => {
  const { fetch, net, run } = setup({ [CMA]: { body: jpegish(100) }, [LIST]: { body: '{"a":1}' } });
  const { out } = await run(net.getBytes(CMA, { purpose: 'preview' }));
  assert.equal(out.bytes.byteLength, 100);
  assert.equal(out.url, CMA);
  await run(net.getJson(LIST, { purpose: 'lists', maxBytes: 262144 }));
  const [a, b] = fetch.calls;
  assert.equal(a.init.method, 'GET');
  assert.equal(a.init.redirect, 'error');
  assert.equal(a.init.credentials, 'omit');
  assert.equal(a.init.cache, 'default');
  assert.ok(a.init.signal, 'a signal for the time limit');
  assert.equal(b.init.cache, 'no-store');
  assert.deepEqual(net.stats().byGroup, { cleveland: 1, lists: 1 });
  assert.deepEqual(fetch.unmapped, []);
});

test('an answer from another host, or a followed redirect, is refused', async () => {
  const { net, run } = setup({
    [CMA]: { body: jpegish(10), url: 'https://example.com/elsewhere.jpg' },
    [CMA_FULL]: { body: jpegish(10), redirected: true }
  });
  assert.equal((await run(net.getBytes(CMA, { purpose: 'preview' }))).err.code, 'redirect');
  assert.equal((await run(net.getBytes(CMA_FULL, { purpose: 'picture' }))).err.code, 'redirect');
});

test('a status other than 200 rejects http with the status', async () => {
  const { net, run } = setup({ [CMA]: { status: 404, body: 'gone' } });
  const { err } = await run(net.getBytes(CMA, { purpose: 'preview' }));
  assert.equal(err.code, 'http');
  assert.equal(err.extra.status, 404);
  assert.match(err.message, /404/);
});

test('size caps: Content-Length above the cap is refused before the body is read; streamed bodies stop at the cap', async () => {
  const { fetch, net, run } = setup({
    [CMA]: { headers: { 'content-length': String(1048577) }, body: jpegish(10) },
    [CMA_FULL]: { chunks: [jpegish(600), new Uint8Array(600)] },
    [THUMB(1)]: { body: jpegish(2000), noStream: true }
  });
  const a = await run(net.getBytes(CMA, { purpose: 'preview' }));
  assert.equal(a.err.code, 'too-big', 'preview cap is 1 MiB by default');
  assert.equal(fetch.calls[0].response.cancelled, true, 'the body was not read');
  const b = await run(net.getBytes(CMA_FULL, { purpose: 'picture', maxBytes: 1000 }));
  assert.equal(b.err.code, 'too-big');
  const c = await run(net.getBytes(THUMB(1), { purpose: 'preview', maxBytes: 1000 }));
  assert.equal(c.err.code, 'too-big', 'no stream: arrayBuffer then the check');
  // exactly at the cap is fine
  const { net: net2, run: run2 } = setup({ [CMA]: { chunks: [jpegish(500), new Uint8Array(500)] } });
  assert.equal((await run2(net2.getBytes(CMA, { purpose: 'preview', maxBytes: 1000 }))).out.bytes.byteLength, 1000);
});

test('the time limit covers the whole request and the body; the request is aborted', async () => {
  const { fetch, net, run, clock } = setup({ [CMA]: { hang: true }, [CMA_FULL]: { chunks: [jpegish(10), jpegish(10)], chunkDelayMs: 70000 } });
  const a = await run(net.getBytes(CMA, { purpose: 'preview' }));
  assert.equal(a.err.code, 'timeout');
  assert.equal(clock.now(), 15000, 'preview time limit 15 s');
  assert.equal(fetch.calls[0].init.signal.aborted, true);
  const b = await run(net.getBytes(CMA_FULL, { purpose: 'picture', timeoutMs: 5000 }));
  assert.equal(b.err.code, 'timeout', 'a slow body is cut off too');
});

test('a network failure rejects network; text and JSON helpers; bad JSON rejects bad-reply', async () => {
  const { net, run } = setup({
    [CMA]: { error: 'network' },
    [PAGE]: { body: '<html>Made-up page é</html>', headers: { 'content-type': 'text/html; charset=utf-8' } },
    [LIST]: { body: '{bad json' }
  });
  assert.equal((await run(net.getBytes(CMA, { purpose: 'preview' }))).err.code, 'network');
  const t = (await run(net.getText(PAGE, { purpose: 'page' }))).out;
  assert.equal(t.text, '<html>Made-up page é</html>');
  assert.equal(t.contentType, 'text/html; charset=utf-8');
  assert.equal((await run(net.getJson(LIST, { purpose: 'lists' }))).err.code, 'bad-reply');
});

test('Frame Crop: one request at a time, each starting at least 1000 ms after the previous one ended, failures too', async () => {
  const routes = { [PAGE]: { body: '<html></html>', delayMs: 300 } };
  for (let i = 1; i <= 4; i += 1) { routes[THUMB(i)] = { body: jpegish(50), delayMs: 120 }; }
  routes[THUMB(3)] = { status: 500, body: 'x', delayMs: 50 };
  const { fetch, net, run } = setup(routes);
  const all = Promise.all([
    net.getText(PAGE, { purpose: 'page' }),
    net.getBytes(THUMB(1), { purpose: 'preview' }),
    net.getBytes(THUMB(2), { purpose: 'preview' }),
    net.getBytes(THUMB(3), { purpose: 'preview' }).then(() => 'ok', (e) => e.code),
    net.getBytes(THUMB(4), { purpose: 'preview' })
  ]);
  const { out } = await run(all);
  assert.equal(out[3], 'http');
  assert.equal(fetch.calls.length, 5);
  assert.equal(fetch.maxActiveFor('art.framecrop.app') + fetch.maxActiveFor('reframed.nyc3.cdn.digitaloceanspaces.com'), 2,
    'one at a time on each host');
  assert.deepEqual(fetch.calls.map((c) => c.url), [PAGE, THUMB(1), THUMB(2), THUMB(3), THUMB(4)], 'first in, first out');
  for (let i = 1; i < fetch.calls.length; i += 1) {
    const gap = fetch.calls[i].at - fetch.calls[i - 1].endedAt;
    assert.ok(gap >= 1000, 'gap ' + gap + ' ms before request ' + i);
    assert.ok(fetch.calls[i].at >= fetch.calls[i - 1].endedAt, 'no overlap');
  }
});

test('other websites: at most two requests at once, all of them answered', async () => {
  const routes = {};
  const urls = [];
  for (let i = 0; i < 6; i += 1) {
    const u = 'https://openaccess-cdn.clevelandart.org/x/' + i + '_web.jpg';
    urls.push(u);
    routes[u] = { body: jpegish(20), delayMs: 100 + i * 10 };
  }
  const { fetch, net, run, clock } = setup(routes);
  const { out } = await run(Promise.all(urls.map((u) => net.getBytes(u, { purpose: 'preview' }))));
  assert.equal(out.length, 6);
  assert.equal(fetch.maxActiveFor('openaccess-cdn.clevelandart.org'), 2);
  assert.ok(clock.now() < 1000, 'no gap for other websites');
});

test('create needs fetch', () => {
  assert.throws(() => FrameNet.create({}), /fetch/);
});

test('the site map goes through the Frame Crop gate: a page asked after it starts at least 1000 ms after it ended', async () => {
  const routes = {
    [SITEMAP]: { body: '<urlset></urlset>', delayMs: 200 },
    [PAGE]: { body: '<html></html>', delayMs: 100 }
  };
  const { fetch, net, run } = setup(routes);
  const { out } = await run(Promise.all([
    net.getText(SITEMAP, { purpose: 'sitemap' }),
    net.getText(PAGE, { purpose: 'page' })
  ]));
  assert.equal(out[0].text, '<urlset></urlset>');
  assert.deepEqual(fetch.calls.map((c) => c.url), [SITEMAP, PAGE], 'first in, first out');
  assert.equal(fetch.maxActiveFor('art.framecrop.app'), 1, 'one at a time');
  const gap = fetch.calls[1].at - fetch.calls[0].endedAt;
  assert.ok(gap >= 1000, 'gap ' + gap + ' ms');
  assert.deepEqual(net.stats().byGroup, { framecrop: 2 });
  // the site map is asked like an artist page: the same cache mode as in 1.0.0 (only lists differ)
  assert.equal(fetch.calls[0].init.cache, fetch.calls[1].init.cache);
  assert.equal(fetch.calls[0].init.cache, 'default');
  assert.equal(fetch.calls[0].init.credentials, 'omit');
  assert.equal(fetch.calls[0].init.redirect, 'error');
  assert.equal(fetch.calls[0].init.headers, undefined, 'no headers of the app\'s own');
  // the site map address is refused for any other purpose, before fetch
  assert.equal((await run(net.getText(SITEMAP, { purpose: 'page' }))).err.code, 'host-not-allowed');
  assert.equal((await run(net.getText(PAGE, { purpose: 'sitemap' }))).err.code, 'host-not-allowed');
  assert.equal(fetch.calls.length, 2);
});

test('site map defaults: a body over 1 MiB is refused, exactly 1 MiB is read, 15 s time limit', async () => {
  const big = setup({ [SITEMAP]: { chunks: [new Uint8Array(1048576), new Uint8Array(1)] } });
  assert.equal((await big.run(big.net.getText(SITEMAP, { purpose: 'sitemap' }))).err.code, 'too-big');
  const exact = setup({ [SITEMAP]: { chunks: [new Uint8Array(524288), new Uint8Array(524288)] } });
  const ok = await exact.run(exact.net.getBytes(SITEMAP, { purpose: 'sitemap' }));
  assert.equal(ok.out.bytes.byteLength, 1048576);
  const declared = setup({ [SITEMAP]: { headers: { 'content-length': String(1048577) }, body: 'x' } });
  assert.equal((await declared.run(declared.net.getText(SITEMAP, { purpose: 'sitemap' }))).err.code, 'too-big');
  const slow = setup({ [SITEMAP]: { hang: true } });
  const t = await slow.run(slow.net.getText(SITEMAP, { purpose: 'sitemap' }));
  assert.equal(t.err.code, 'timeout');
  assert.equal(slow.clock.now(), 15000, 'site map time limit 15 s');
});

test('picture defaults (1.1.1): a file over 32 MiB is refused (declared or streamed) with the general words; 31 MiB and exactly 32 MiB are read', async () => {
  const MiB = 1048576;
  const declared = setup({ [CMA_FULL]: { headers: { 'content-length': String(33 * MiB) }, body: jpegish(10) } });
  const a = await declared.run(declared.net.getBytes(CMA_FULL, { purpose: 'picture' }));
  assert.equal(a.err.code, 'too-big');
  assert.equal(a.err.message, 'The answer was bigger than allowed.', 'FrameNet keeps its general words');
  assert.equal(declared.fetch.calls[0].response.cancelled, true, 'the body was not read');
  const streamed = setup({ [CMA_FULL]: { chunks: [jpegish(16 * MiB), new Uint8Array(17 * MiB)] } });
  assert.equal((await streamed.run(streamed.net.getBytes(CMA_FULL, { purpose: 'picture' }))).err.code, 'too-big');
  const justOver = setup({ [CMA_FULL]: { chunks: [jpegish(16 * MiB), new Uint8Array(16 * MiB + 1)] } });
  assert.equal((await justOver.run(justOver.net.getBytes(CMA_FULL, { purpose: 'picture' }))).err.code, 'too-big');
  const taken = setup({ [CMA_FULL]: { chunks: [jpegish(16 * MiB), new Uint8Array(15 * MiB)] } });
  const b = await taken.run(taken.net.getBytes(CMA_FULL, { purpose: 'picture' }));
  assert.equal(b.err, undefined);
  assert.equal(b.out.bytes.byteLength, 31 * MiB);
  const exact = setup({ [CMA_FULL]: { headers: { 'content-length': String(32 * MiB) }, chunks: [jpegish(16 * MiB), new Uint8Array(16 * MiB)] } });
  assert.equal((await exact.run(exact.net.getBytes(CMA_FULL, { purpose: 'picture' }))).out.bytes.byteLength, 32 * MiB);
  // previews keep their own 1 MiB cap
  const preview = setup({ [CMA]: { chunks: [jpegish(MiB), new Uint8Array(1)] } });
  assert.equal((await preview.run(preview.net.getBytes(CMA, { purpose: 'preview' }))).err.code, 'too-big');
});
