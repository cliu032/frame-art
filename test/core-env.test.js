/*
 * app/js/env.js (ported from the owner's test app): every probe is wrapped, silent APIs are cut off
 * at their limit, the TV's own address is picked by the TV-address rule and never printed, and the
 * device's unique id is never read. Addresses: 192.0.2.x for the TV, home addresses built at run time.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const FrameEnv = require('../app/js/env.js');

const opts = { setTimeout, clearTimeout, workerTimeoutMs: 300 };
const HOME = [10, 20, 30, 40].join('.');

test('with no TV APIs at all every probe becomes a plain line', async () => {
  const env = await FrameEnv.probe({}, opts);
  assert.ok(env.lines.length >= 4);
  assert.ok(env.lines.every((l) => l.status === 'info'));
  assert.equal(env.ownIp, null);
  assert.ok(env.lines.some((l) => l.text === 'Tizen system information is not available here'));
  assert.ok(env.lines.some((l) => l.text === 'Upload helper: could not be checked'));
  assert.equal(env.rawSocket.workerError, 'Worker not available');
});

test('APIs that throw are reported, not fatal', async () => {
  const boom = () => { throw new Error('denied'); };
  const g = {
    tizen: { systeminfo: { getCapability: boom, getPropertyValue: boom } },
    webapis: { productinfo: { getModel: boom, getFirmware: boom }, network: { getIp: boom, getActiveConnectionType: boom } },
    get tizentvwasm() { throw new Error('no access'); },
    Worker: function () { throw new Error('no workers'); }
  };
  const env = await FrameEnv.probe(g, opts);
  assert.ok(env.lines.some((l) => l.text === 'Tizen version: could not be read'));
  assert.ok(env.lines.some((l) => l.text === 'Model not known, firmware not known'));
  assert.match(env.rawSocket.workerError, /Worker could not start: no workers/);
  assert.equal(env.ownIp, null);
});

test('a TV-like global gives version, model, firmware, own address and the extension in a Worker; the unique id is never read', async () => {
  class FakeWorker {
    constructor(url) {
      FakeWorker.url = url;
      setTimeout(() => this.onmessage({ data: { webAssembly: true, tizentvwasm: true, socketsManager: true, keys: ['SocketsManager'] } }), 5);
    }
    terminate() { FakeWorker.terminated = true; }
  }
  let duidRead = false;
  const g = {
    tizen: { systeminfo: { getCapability: (k) => (k === 'http://tizen.org/feature/platform.version' ? '10.0' : null), getPropertyValue: (n, ok, fail) => fail(new Error('n/a')) } },
    webapis: {
      productinfo: { getModel: () => 'FAKE-MODEL', getFirmware: () => 'FW-1', getDuid: () => { duidRead = true; return 'x'; } },
      network: { getIp: () => '192.0.2.40', getActiveConnectionType: () => 3 }
    },
    Worker: FakeWorker
  };
  const env = await FrameEnv.probe(g, opts);
  assert.deepEqual(env.facts, { platformVersion: '10.0', model: 'FAKE-MODEL', firmware: 'FW-1', connectionType: 'cable' });
  assert.equal(env.ownIp, '192.0.2.40');
  assert.equal(env.ownIpSource, 'webapis.network');
  assert.equal(env.rawSocket.worker.socketsManager, true);
  assert.equal(env.rawSocket.main.tizentvwasm, false);
  assert.equal(FakeWorker.url, 'js/probe-worker.js');
  assert.equal(FakeWorker.terminated, true);
  assert.equal(duidRead, false);
  assert.ok(env.lines.some((l) => l.text === 'Upload helper (socket extension in a Worker): present'));
  assert.ok(env.lines.some((l) => l.text === 'Tizen 10.0'));
});

test('a public address from the TV is not used as its own address; systeminfo is the fallback', async () => {
  const g = {
    tizen: { systeminfo: { getCapability: () => '10.0', getPropertyValue: (name, ok) => ok(name === 'WIFI_NETWORK' ? { ipAddress: HOME } : {}) } },
    webapis: { network: { getIp: () => '203.0.113.9', getActiveConnectionType: () => 1 } }
  };
  const env = await FrameEnv.probe(g, opts);
  assert.equal(env.ownIp, HOME);
  assert.equal(env.ownIpSource, 'systeminfo WIFI_NETWORK');
  assert.deepEqual(FrameEnv.pickOwnIp([{ source: 'a', value: '203.0.113.9' }, { source: 'b', value: '192.0.2.7' }]), { ip: '192.0.2.7', source: 'b' });
  assert.deepEqual(FrameEnv.pickOwnIp(null), { ip: null, source: null });
});

test('a Worker that never answers is cut off at its limit', async () => {
  class SilentWorker { terminate() {} }
  const env = await FrameEnv.probe({ Worker: SilentWorker }, opts);
  assert.equal(env.rawSocket.workerError, 'no answer in 300 ms');
});

test('a property read that never calls back is cut off at its limit, and the probe still resolves', { timeout: 10000 }, async () => {
  const g = {
    tizen: { systeminfo: { getCapability: () => '10.0', getPropertyValue: () => {} } },
    webapis: { network: { getIp: () => HOME, getActiveConnectionType: () => 3 } }
  };
  const started = Date.now();
  const env = await FrameEnv.probe(g, Object.assign({ propertyTimeoutMs: 200 }, opts));
  assert.ok(Date.now() - started < 1500);
  assert.equal(env.ownIp, HOME);
});

test('with the default limit a silent property read ends after about 3 s', { timeout: 10000 }, async () => {
  const g = { tizen: { systeminfo: { getCapability: () => '10.0', getPropertyValue: () => {} } } };
  const started = Date.now();
  await FrameEnv.probe(g, opts);
  const took = Date.now() - started;
  assert.ok(took >= 2900 && took < 5000, 'probe took ' + took + ' ms');
});

test('the own address is reported as found, never printed', async () => {
  const g = { webapis: { network: { getIp: () => HOME, getActiveConnectionType: () => 1 } } };
  const env = await FrameEnv.probe(g, opts);
  assert.equal(env.ownIp, HOME);
  assert.ok(env.lines.every((l) => !l.text.includes(HOME)));
  assert.ok(env.lines.some((l) => l.text === 'The TV\'s own address: found'));
});
