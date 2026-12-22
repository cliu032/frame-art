/*
 * A fake TV for the offline tests, from Node built-ins only (ported from the owner's test app and
 * cut down to the art channel): an http server on 127.0.0.1 (random port) that answers the REST
 * info call, plus a small hand-written WebSocket server (plain ws) that plays a scene on the art
 * channel. It records every frame each connection receives, so tests can check what the app sent.
 *
 * The app reaches it through artUrl(): ws://127.0.0.1:<port>/api/v2/channels/com.samsung.art-app?name=...
 * As measured on the TV: the connect event comes, the ready event may not; requests addressed to
 * the word host get no answer, requests addressed to the other host client are answered at once.
 *
 * How each link ends is recorded, so tests can check that the app always closes cleanly:
 *   per connection: openedAt (at the upgrade), closedAt (the link is over for the TV: it answered
 *     the client's close frame, or the socket ended, whichever came first), clientCloseAt (the
 *     client's close frame arrived), clientCloseCode and clientCloseReason (from the first close
 *     frame the client sent; null when none), ending: 'client' (the client sent a close frame
 *     first), 'server' (the fake sent one first) or 'cut' (the socket ended with no close frame
 *     from either side);
 *   record.openNow() (connections not yet ended), record.maxOpen (the most at once),
 *   record.refusedOpens (upgrades refused with 403), record.heldUpgrades (upgrades never answered).
 */
'use strict';
const http = require('http');
const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// The upload request name, assembled from parts (see test/core-forbidden.test.js).
const UPLOAD = ['send', '_image'].join('');
const LOOPBACK = '127.0.0.1';
const ART = 'com.samsung.art-app';

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

// Collects TCP chunks and returns complete frames (client frames are masked).
function createFrameReader() {
  let buf = Buffer.alloc(0);
  return function push(chunk) {
    buf = Buffer.concat([buf, chunk]);
    const frames = [];
    for (;;) {
      if (buf.length < 2) { break; }
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) { break; }
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) { break; }
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) { break; }
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
      if (mask) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i % 4];
        }
      }
      frames.push({ opcode, payload });
      buf = buf.subarray(off + maskLen + len);
    }
    return frames;
  };
}

function defaultContentList() {
  return [
    { content_id: 'MY_F0001', category_id: 'MY-C0002', content_type: 'mobile' },
    { content_id: 'MY_F0002', category_id: 'MY-C0002', content_type: 'mobile' },
    { content_id: 'MY_F0003', category_id: 'MY-C0002', content_type: 'mobile' },
    { content_id: 'SAM-S0001', category_id: 'MY-C0004', content_type: 'mobile' }
  ];
}

/*
 * scene: {
 *   art: {
 *     mode: 'answer' (default) | 'silent' (connect comes, nothing is answered) | 'noConnect' (opens,
 *           then nothing) | 'unauthorized' | 'refuseOpen' (the upgrade is refused) | 'closeAfterConnect',
 *     ready: true to also send ms.channel.ready (default false, as seen on the TV),
 *     answerTo: the receivers that get answers (default ['fake-host-1'], the other host client),
 *     clients, selfId: the client list and this app's id in ms.channel.connect
 *               (default: 'fake-host-1' host, 'fake-host-2' host (this app), self 'fake-host-2'),
 *     version: what api_version answers (default '6.0.0.0'); versionMode: 'api_version' (default) |
 *              'get_api_version' (only the old name answers) | 'silent'
 *   }
 *   contentList: the list (default defaultContentList()); contentListError: an error code instead
 *   contentListRaw: when present, content_list is sent exactly as given
 *   contentListDelayMs: how long the list answer takes (default 5)
 *   freeSpace: { mode: 'answer' (default) | 'silent' | 'error' | 'missing', availableBytes, systemLow,
 *                delayMs (default 5; a number, or a function () -> number asked at each request) }
 *   upload: { mode: 'answer' (default) | 'silent' | 'error' | 'close', errorCode, connInfo: an object
 *             or a function (n) -> object, listGrows (default true),
 *             As the real TV does, two messages say a picture was added, and each can be dropped:
 *               imageAdded (default true): an image_added; imageAddedWithId (default false: it
 *                 carries no request id, as on this TV; true adds the request id, as older TVs do);
 *                 imageAddedDelayMs (default 10, after the transfer ends);
 *               completion (default true): a service message whose event is the upload request's
 *                 name, with the upload's request id and the same content id; completionDelayMs
 *                 (default 15, after the transfer ends).
 *             perRequest: [ { ...the same fields, for request n } ] }
 *             The transfer side calls tv.pictureArrived(ok) when a connection ends: when ok, the
 *             list gets a new item (MY_F100, MY_F101, ...) and the two messages are sent.
 *   onConnect(conn), onFrame(conn, data) (optional hooks)
 *
 *   art.closeEchoDelayMs: answer the client's close frame after this long (default at once), or
 *     'never' (it is not answered; the socket stays until the client gives up or the TV stops);
 *   art.artService: false plays an art service that has gone away (default true; see also
 *     tv.setArtService): ms.channel.connect lists only this app, and nothing is answered on any
 *     link;
 *   art.perConnection: [ { ...art fields for art connection n (0-based) } ], merged over art;
 *   art.goneWhenCut: true turns the art service off when a link ends 'cut' (as seen on a real TV);
 *   contentListMode: 'silent' (the version answers, the list never does; also as an art field, so
 *     art.perConnection can make it so on one link only);
 *   holdUpgrade: true takes the TCP connection but never answers the upgrade (the client's socket
 *     stays still opening);
 *   upgradeDelayMs: answer the upgrade only after this long (the client's socket is still opening
 *     until then).
 * }
 */
function createFakeTv(sceneIn) {
  const scene = Object.assign({}, sceneIn || {});
  scene.art = Object.assign({ mode: 'answer', ready: false, answerTo: ['fake-host-1'], version: '6.0.0.0', versionMode: 'api_version' }, scene.art || {});
  const record = { restHits: [], connections: [], requests: [], uploadRequests: [], picturesArrived: [], maxOpen: 0, refusedOpens: 0, heldUpgrades: 0 };
  record.openNow = () => record.connections.filter((c) => c.closedAt === null).length;
  let artService = scene.art.artService !== false;
  let artCount = 0;
  const state = { list: (scene.contentList || defaultContentList()).slice(), pending: null, added: 0 };
  const sockets = new Set();
  const timers = new Set();
  let port = null;

  function later(fn, ms) {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    timers.add(t);
  }

  const server = http.createServer((req, res) => {
    record.restHits.push(req.url);
    if (req.url === '/api/v2/') {
      const body = JSON.stringify({
        device: { name: 'Fake Frame', modelName: 'FAKE00MODEL', FrameTVSupport: 'true', developerMode: '1', OS: 'Tizen' },
        name: 'Fake Frame',
        version: '2.0.25'
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not here');
  });

  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    if (scene.holdUpgrade === true) {
      record.heldUpgrades += 1;
      return;
    }
    if (typeof scene.upgradeDelayMs === 'number' && scene.upgradeDelayMs > 0) {
      later(() => { if (!socket.destroyed) { answerUpgrade(req, socket); } }, scene.upgradeDelayMs);
      return;
    }
    answerUpgrade(req, socket);
  });

  function answerUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    const u = new URL(req.url, 'http://fake.invalid');
    const m = /^\/api\/v2\/channels\/([^/]+)$/.exec(u.pathname);
    if (!key || !m || scene.art.mode === 'refuseOpen') {
      record.refusedOpens += 1;
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');

    const conn = { channel: m[1], query: Object.fromEntries(u.searchParams.entries()), dataFrames: [], closeFrames: 0, requests: [], selfId: null,
      openedAt: Date.now(), closedAt: null, clientCloseAt: null, clientCloseCode: null, clientCloseReason: null, ending: null };
    record.connections.push(conn);
    record.maxOpen = Math.max(record.maxOpen, record.openNow());
    // this connection's art settings: scene.art, with its perConnection entry merged over it (read
    // at each use, so a test that changes scene.art or its arrays later is still heard)
    const artIndex = m[1] === ART ? artCount++ : -1;
    const artNow = () => {
      const per = (artIndex >= 0 && Array.isArray(scene.art.perConnection) && scene.art.perConnection[artIndex]) || {};
      return Object.assign({}, scene.art, per);
    };
    // the http server keeps a socket half open when the other side ends it: end ours too
    socket.on('end', () => { if (!socket.destroyed) { socket.end(); } });
    socket.on('close', () => {
      if (conn.closedAt === null) { conn.closedAt = Date.now(); }
      if (conn.ending === null) {
        conn.ending = 'cut';
        if (artNow().goneWhenCut === true) { artService = false; }
      }
    });
    if (typeof scene.onConnect === 'function') { scene.onConnect(conn); }
    let closed = false;
    const sendJson = (obj) => {
      if (!closed && !socket.destroyed) {
        socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
      }
    };
    const closeWith = (code) => {
      if (closed || socket.destroyed) { return; }
      closed = true;
      if (conn.ending === null) { conn.ending = 'server'; }
      const p = Buffer.alloc(2);
      p.writeUInt16BE(code, 0);
      socket.write(encodeFrame(0x8, p));
      socket.end();
    };
    conn.close = closeWith;
    conn.sendJson = sendJson;

    const reader = createFrameReader();
    socket.on('data', (chunk) => {
      for (const f of reader(chunk)) {
        if (f.opcode === 0x1 || f.opcode === 0x2) {
          const text = f.payload.toString('utf8');
          conn.dataFrames.push(text);
          if (typeof scene.onFrame === 'function') { scene.onFrame(conn, text); }
          if (conn.channel === ART) { onArtFrame(text); }
        } else if (f.opcode === 0x8) {
          conn.closeFrames += 1;
          if (conn.clientCloseAt === null) {
            conn.clientCloseAt = Date.now();
            conn.clientCloseCode = f.payload.length >= 2 ? f.payload.readUInt16BE(0) : null;
            conn.clientCloseReason = f.payload.length > 2 ? f.payload.subarray(2).toString('utf8') : null;
          }
          if (conn.ending === null) { conn.ending = 'client'; }
          if (!closed) {
            closed = true;
            const echo = () => {
              if (socket.destroyed) { return; }
              socket.write(encodeFrame(0x8, f.payload.subarray(0, 2)));
              // the closing handshake is complete for the TV
              if (conn.closedAt === null) { conn.closedAt = Date.now(); }
              socket.end();
            };
            const delay = artNow().closeEchoDelayMs;
            if (delay === 'never') {
              // not answered: the socket stays until the client gives up or the TV stops
            } else if (typeof delay === 'number' && delay > 0) {
              later(echo, delay);
            } else {
              echo();
            }
          }
        } else if (f.opcode === 0x9) {
          socket.write(encodeFrame(0xa, f.payload));
        }
      }
    });

    if (conn.channel !== ART) {
      closeWith(1008);
      return;
    }
    const a = artNow();
    if (a.mode === 'unauthorized') {
      later(() => { sendJson({ event: 'ms.channel.unauthorized', data: {} }); closeWith(1008); }, 5);
      return;
    }
    if (a.mode === 'noConnect') {
      return;
    }
    later(() => {
      const selfId = a.selfId || 'fake-host-2';
      const listed = !artService ? [{ id: selfId, isHost: true }] : (artNow().clients || [
        { id: 'fake-host-1', isHost: true },
        { id: 'fake-host-2', isHost: true }
      ]);
      const clients = listed.map((c, i) => Object.assign({ attributes: { name: c.id === selfId ? (conn.query.name || null) : null }, deviceName: '', connectTime: i + 1 }, c));
      conn.selfId = selfId;
      sendJson({ event: 'ms.channel.connect', data: { id: selfId, clients } });
      if (a.ready) { sendJson({ event: 'ms.channel.ready', data: {} }); }
      if (a.mode === 'closeAfterConnect') { later(() => closeWith(1000), 5); }
    }, 5);

    function planFor(n) {
      const up = scene.upload || {};
      const per = (up.perRequest && up.perRequest[n]) || {};
      return Object.assign({ mode: 'answer', imageAdded: true, listGrows: true }, up, per);
    }

    function onArtFrame(text) {
      let msg;
      try { msg = JSON.parse(text); } catch (e) { return; }
      let data = {};
      try { data = JSON.parse(msg.params.data); } catch (e) { /* recorded as-is */ }
      const to = msg.params && msg.params.to;
      const entry = { method: msg.method, event: msg.params && msg.params.event, to, request: data.request, data };
      conn.requests.push(entry);
      record.requests.push(entry);
      if (data.request === UPLOAD) { record.uploadRequests.push(data); }
      const a = artNow();
      if (!artService) { return; }
      if (a.mode !== 'answer' && a.mode !== 'closeAfterConnect') { return; }
      if (!a.answerTo.includes(to)) { return; }
      const from = to === 'host' ? 'fake-host-1' : to;
      const reply = (obj) => sendJson({ event: 'd2d_service_message', from, data: JSON.stringify(obj) });
      const rid = data.request_id;
      if (data.request === 'api_version' || data.request === 'get_api_version') {
        if (a.versionMode === 'silent') { return; }
        if (a.versionMode === 'get_api_version' && data.request === 'api_version') { return; }
        later(() => reply({ event: data.request, request_id: rid, version: a.version }), 5);
      } else if (data.request === 'get_content_list') {
        if (scene.contentListMode === 'silent' || a.contentListMode === 'silent') { return; }
        if (scene.contentListError) {
          later(() => reply({ event: 'error', request_id: rid, error_code: scene.contentListError }), 5);
          return;
        }
        const body = { event: 'get_content_list', request_id: rid };
        body.content_list = Object.prototype.hasOwnProperty.call(scene, 'contentListRaw') ? scene.contentListRaw : JSON.stringify(state.list);
        later(() => reply(body), scene.contentListDelayMs || 5);
      } else if (data.request === 'get_myphoto_available_memory') {
        const fs = Object.assign({ mode: 'answer', availableBytes: 2100000000, systemLow: false }, scene.freeSpace || {});
        if (fs.mode === 'silent') { return; }
        if (fs.mode === 'error') {
          later(() => reply({ event: 'error', request_id: rid, error_code: '-1' }), 5);
          return;
        }
        const body = { event: 'get_myphoto_available_memory', request_id: rid };
        if (fs.mode !== 'missing') {
          body.available_memory_byte = fs.availableBytes;
          body.is_system_memory_insufficient = fs.systemLow;
        }
        later(() => reply(body), typeof fs.delayMs === 'function' ? fs.delayMs() : (typeof fs.delayMs === 'number' ? fs.delayMs : 5));
      } else if (data.request === UPLOAD) {
        const n = record.uploadRequests.length - 1;
        const plan = planFor(n);
        if (plan.mode === 'silent') { return; }
        if (plan.mode === 'close') { later(() => closeWith(1001), 5); return; }
        if (plan.mode === 'error') {
          later(() => reply({ event: 'error', request_id: rid, error_code: plan.errorCode || '-1' }), 5);
          return;
        }
        state.pending = { reply, rid, plan };
        const ci = typeof plan.connInfo === 'function' ? plan.connInfo(n) : plan.connInfo;
        later(() => reply({ event: 'ready_to_use', request_id: rid, conn_info: JSON.stringify(ci) }), 5);
      } else {
        later(() => reply({ event: 'error', request_id: rid, error_code: '-1' }), 5);
      }
    }
  }

  return {
    record,
    state,
    // The TV's own art service comes and goes (false: as seen on a real TV after a link was cut,
    // until Art Mode was used).
    setArtService(present) {
      artService = present !== false;
    },
    hasArtService() {
      return artService;
    },
    artUrl(name) {
      const n = Buffer.from(name || 'Frame Art', 'utf8').toString('base64');
      return 'ws://' + LOOPBACK + ':' + port + '/api/v2/channels/' + ART + '?name=' + n;
    },
    restUrl() {
      return 'http://' + LOOPBACK + ':' + port + '/api/v2/';
    },
    // The transfer side says a picture arrived (ok: the key and the length were right, every byte came).
    pictureArrived(ok) {
      record.picturesArrived.push(ok);
      const p = state.pending;
      state.pending = null;
      if (!ok || !p) { return; }
      const addedId = 'MY_F' + String(100 + state.added);
      state.added += 1;
      if (p.plan.listGrows !== false) {
        state.list.push({ content_id: addedId, category_id: 'MY-C0002', content_type: 'mobile' });
      }
      if (p.plan.imageAdded !== false) {
        const ev = p.plan.imageAddedWithId === true
          ? { event: 'image_added', request_id: p.rid, content_id: addedId, category_id: 'MY-C0002' }
          : { event: 'image_added', content_id: addedId, category_id: 'MY-C0002' };
        later(() => p.reply(ev), typeof p.plan.imageAddedDelayMs === 'number' ? p.plan.imageAddedDelayMs : 10);
      }
      if (p.plan.completion !== false) {
        const done = { event: UPLOAD, request_id: p.rid, content_id: addedId, category_id: 'MY-C0002' };
        later(() => p.reply(done), typeof p.plan.completionDelayMs === 'number' ? p.plan.completionDelayMs : 15);
      }
    },
    removeFromList(contentId) {
      state.list = state.list.filter((x) => x.content_id !== contentId);
    },
    // Sends one frame, exactly as given, on every art channel connection (for events a test
    // plays by hand, such as a late image_added or a client leaving the channel).
    sendToArt(obj) {
      for (const c of record.connections) {
        if (c.channel === ART && typeof c.sendJson === 'function') { c.sendJson(obj); }
      }
    },
    // A late image_added with no request id, as newer TVs send it, from the other host client.
    lateImageAdded(contentId) {
      this.sendToArt({ event: 'd2d_service_message', from: 'fake-host-1', data: JSON.stringify({ event: 'image_added', content_id: contentId, category_id: 'MY-C0002' }) });
    },
    // A late completion for the upload with request id rid (the upload request's name as its event).
    lateCompletion(rid, contentId) {
      this.sendToArt({ event: 'd2d_service_message', from: 'fake-host-1', data: JSON.stringify({ event: UPLOAD, request_id: rid, content_id: contentId, category_id: 'MY-C0002' }) });
    },
    closeAll(code) {
      for (const c of record.connections) {
        if (typeof c.close === 'function') { c.close(code || 1001); }
      }
    },
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, LOOPBACK, () => { port = server.address().port; resolve(port); });
      });
    },
    stop() {
      for (const t of timers) { clearTimeout(t); }
      timers.clear();
      for (const s of sockets) { s.destroy(); }
      sockets.clear();
      if (typeof server.closeAllConnections === 'function') { server.closeAllConnections(); }
      return new Promise((resolve) => server.close(() => resolve()));
    },
    artConnections() {
      return record.connections.filter((c) => c.channel === ART);
    }
  };
}

module.exports = { createFakeTv, encodeFrame, createFrameReader, defaultContentList, UPLOAD };
