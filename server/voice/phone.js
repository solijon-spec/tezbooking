/*
 * Telefon ko'prigi: Asterisk <-> Gemini Live. Bitta qo'ng'iroq uchun:
 *   dial() -> Gemini'ga ulanadi -> ARI orqali Asterisk raqamni teradi -> mijoz go'shakni ko'taradi -> Asterisk (AudioSocket, 8 kHz)
 *   shu yerga ulanadi -> ovoz ikki tomonga oqadi -> suhbat tugaydi yoki go'shak qo'yiladi -> onEnd('done' | 'no_answer' | 'failed').
 *
 * PHONE_TRUNK bo'sh — SINOV: raqam qanday bo'lsa ham faqat sinov telefoni (MicroSIP, 1001) jiringlaydi.
 * Asterisk sozlamasi va o'rnatish: deploy/phone/README.md
 */
'use strict';

const net = require('node:net');
const crypto = require('node:crypto');
const { VoiceLive, Silence, resample } = require('../../js/voice-live.js');

const RING_SEC = 40;
const FRAME = 320;                       // 20 ms: 8000 Hz, 16 bit
const AHEAD = 3;                         // Asterisk'ka shuncha kadr oldindan beriladi (tarmoq titrashi eshitilmasin)
const [OPEN_HOUR, CLOSE_HOUR] = [10, 18]; // haqiqiy mijozga faqat shu soatlarda (Toshkent)
const K = { HANGUP: 0x00, ID: 0x01, AUDIO: 0x10 };
const frame = (kind, payload = Buffer.alloc(0)) => { const h = Buffer.alloc(3); h[0] = kind; h.writeUInt16BE(payload.length, 1); return Buffer.concat([h, payload]); };

function createPhone({ env = process.env, fetchImpl = globalThis.fetch, WebSocketImpl, now = Date.now, log = console }) {
  const v = (name, def = '') => (env[name] || '').trim() || def;
  const password = v('PHONE_ARI_PASSWORD'), trunk = v('PHONE_TRUNK'), port = Number(v('PHONE_SOCKET_PORT', '9092'));
  const ready = !!password, live = !!trunk, lines = Math.max(1, Number(v('PHONE_LINES')) || 1);
  const base = v('PHONE_ARI_URL', 'http://127.0.0.1:8088') + '/ari/channels/';
  const auth = 'Basic ' + Buffer.from(v('PHONE_ARI_USER', 'tezbooking') + ':' + password).toString('base64');
  const active = new Map();              // uuid -> qo'ng'iroq

  const ari = (method, path, body) => fetchImpl(base + path, { method, headers: { authorization: auth, 'content-type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });

  function refuse(number) {
    if (!ready) return 'phone_off';
    if (!/^\+998\d{9}$/.test(number)) return 'bad_phone';
    const hour = new Date(now() + 5 * 3600000).getUTCHours();
    if (live && (hour < OPEN_HOUR || hour >= CLOSE_HOUR)) return 'closed_hours';
    return active.size >= lines ? 'line_busy' : '';
  }

  async function dial({ id, number, session, onTool, onEnd }) {
    const uuid = crypto.randomUUID();
    const c = { id, uuid, state: 'ringing', out: Buffer.alloc(0), rest: new Int16Array(0), heard: [], searching: 0, socket: null, timers: [] };
    c.finish = (state) => {
      if (!active.delete(uuid)) return;
      c.timers.forEach(clearInterval);
      c.live.close();
      if (c.socket) c.socket.end(frame(K.HANGUP));
      else ari('DELETE', uuid).catch(() => {});            // hali jiringlayotgan bo'lsa — to'xtaydi
      onEnd(state);
    };
    active.set(uuid, c);
    c.live = new VoiceLive({
      url: session.url, setup: session.setup, WebSocketImpl,
      onAudio: (pcm) => play(c, pcm),
      onInterrupted: () => { c.out = Buffer.alloc(0); },
      onText: ({ who }) => { if (who === 'client' && c.quiet) c.quiet.heard(); },
      onTool: async (name, args) => {
        const search = name === 'search_packages';
        if (search) c.searching++;
        try { return await onTool(name, args); } finally { if (search) c.searching--; }
      },
      onEndCall: () => { c.bye = true; },                  // xayrlashuv eshitilib bo'lgach go'shak qo'yiladi (pump)
      onClose: ({ code, reason }) => {
        if (code !== 1000) log.error('[voice] Gemini uzildi:', code, String(reason).slice(0, 120));
        c.finish(c.socket ? 'done' : 'failed');
      }
    });
    c.live.connect();
    const r = await ari('POST', uuid, { endpoint: live ? `PJSIP/${number.slice(1)}@${trunk}` : 'PJSIP/' + v('PHONE_TEST', '1001'),
      context: 'tez-agent', extension: 's', priority: 1, timeout: RING_SEC, callerId: v('PHONE_CALLER_ID', 'TezBooking'), variables: { TEZ_ID: uuid } })
      .catch((e) => ({ ok: false, status: e.name }));
    if (!r.ok) { active.delete(uuid); c.live.close(); throw new Error('Asterisk qo\'ng\'iroqni qabul qilmadi: ' + r.status); }
    if (!active.has(uuid)) { ari('DELETE', uuid).catch(() => {}); return; }      // Gemini shu orada uzildi — telefon jiringlab qolmasin
    // Kanal yo'qolsa-yu, ovoz ulanmagan bo'lsa — mijoz ko'tarmadi yoki rad etdi
    c.timers.push(setInterval(async () => {
      if (c.socket) return;
      const st = await ari('GET', uuid).catch(() => null);
      if (st && st.status === 404 && !c.socket) c.finish('no_answer');
    }, 2000));
    c.timers.push(setTimeout(() => c.finish(c.socket ? 'done' : 'no_answer'), session.maxMs));
  }

  // Gemini 24 kHz -> telefon 8 kHz. Bo'lak 3 ga bo'linmasa, ortgani keyingi bo'lakka qo'shiladi
  function play(c, pcm) {
    const all = new Int16Array(c.rest.length + pcm.length);
    all.set(c.rest); all.set(pcm, c.rest.length);
    const n = all.length - all.length % 3;
    c.rest = all.slice(n);
    const low = resample(Float32Array.from(all.subarray(0, n), x => x / 32768), 24000, 8000);
    c.out = Buffer.concat([c.out, Buffer.from(low.buffer, low.byteOffset, low.byteLength)]);
  }

  // Ovoz haqiqiy vaqtda beriladi: hammasi birdan yuborilsa, Asterisk uni telefonga birdan tashlaydi va mijoz gapni bo'la olmaydi
  function talk(c, socket) {
    c.socket = socket; c.state = 'talking';
    c.quiet = new Silence((text) => c.live.sendText(text), { open: 1500 });
    const started = performance.now();
    let sent = 0, lastTick = started;
    c.timers.push(setInterval(() => {
      const t = performance.now(), due = Math.floor((t - started) / 20) + AHEAD;
      if (sent < due - AHEAD) sent = due - AHEAD;          // jimlikdan keyin orqada qolgan kadrlar quvib yuborilmaydi
      for (; sent < due && c.out.length; sent++) {
        const part = Buffer.alloc(FRAME);                  // oxirgi kadr to'lmasa — jimlik bilan to'ladi
        c.out.copy(part, 0, 0, FRAME);
        c.out = c.out.subarray(FRAME);
        socket.write(frame(K.AUDIO, part));
      }
      if (c.bye && !c.out.length) { c.byeAt = c.byeAt || t; if (t - c.byeAt > 1200) return c.finish('done'); }
      if (t - lastTick >= 250) {
        if (c.live.ready && !c.bye && c.quiet.tick(t - lastTick, { speaking: c.out.length > 0, searching: c.searching > 0 })) return c.finish('done');
        lastTick = t;
      }
    }, 20));
  }
  function heard(c, payload) {
    c.heard.push(payload);
    if (c.heard.length < 2) return;                        // 40 ms
    const b = Buffer.concat(c.heard); c.heard = [];
    c.live.sendAudio(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1))), 8000);
  }

  const server = ready && net.createServer((socket) => {
    let buf = Buffer.alloc(0), c = null;
    const idle = setTimeout(() => { if (!c) socket.destroy(); }, 5000);
    const gone = () => { clearTimeout(idle); if (c) c.finish('done'); };
    socket.setNoDelay(true);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 3 && buf.length >= 3 + buf.readUInt16BE(1)) {
        const kind = buf[0], end = 3 + buf.readUInt16BE(1), payload = buf.subarray(3, end);
        buf = buf.subarray(end);
        if (!c) {
          const h = payload.toString('hex');
          c = kind === K.ID ? active.get([h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-')) : null;
          if (!c || c.socket) { c = null; return socket.destroy(); }      // biz termagan qo'ng'iroq
          talk(c, socket);
        } else if (kind === K.AUDIO) heard(c, Buffer.from(payload));
        else if (kind === K.HANGUP) return gone();
      }
    });
    socket.on('close', gone);
    socket.on('error', gone);
  });
  if (server) {
    server.on('error', (e) => log.error('[voice] telefon porti ochilmadi:', e.message));
    server.listen(port, '127.0.0.1');
    server.unref();
  }

  return { ready, live, refuse, dial, state: (id) => ([...active.values()].find(c => c.id === id) || {}).state || '',
    close: () => { [...active.values()].forEach(c => c.finish('failed')); if (server) server.close(); } };
}

module.exports = { createPhone };
