'use strict';

/*
 * Agent-ko'prik (2026-12-17): operatorga so'rovni SERVER emas, agentlikning O'Z brauzeri (TezBooking kengaytmasi) yuboradi.
 *
 * G'oya: agentlik o'z kompyuterida operator saytlariga O'ZI kiradi (CAPTCHA'ni ham o'zi yechadi). Sayt qidiruv so'ralganda
 * server o'sha agentlikning ulangan kengaytmasiga "mana shu URL'ni o'z sessiyangda ol" degan VAZIFA yuboradi; kengaytma
 * login qilingan sessiyada (o'z cookie, o'z IP) sahifani olib, javobni serverga qaytaradi. Server esa javobni o'zining tayyor
 * o'qigichlari (samo.js va h.k.) bilan ajratadi. So'rov faqat haqiqiy qidiruvda ketadi; oraliqda hech narsa yuborilmaydi.
 *
 * Bu modul faqat TRANSPORT: u CAPTCHA'ni yechmaydi, aylanib o'tmaydi, akkaunt yaratmaydi, parol yubormaydi. Login va CAPTCHA
 * brauzerda odam qo'lida. Operator javobidan "robot/login" sahifasi aniqlanishi — yuqori qatlamning (live/index.js) ishi.
 *
 * Tashqi kutubxonasiz (Node built-ins).
 */
const crypto = require('crypto');

// store (ixtiyoriy) — tokenlarni doimiy saqlash (DB): { loadTokens():[{token,agencyId}], saveToken(token,agencyId), deleteToken(token) }.
// Berilmasa — faqat xotirada (test uchun). Kodlar va navbatlar doim xotirada (ular qisqa umrli).
function createAgentBridge({ now = Date.now, jobTimeoutMs = 35000, pollMs = 25000, connectedMs = 60000, codeTtlMs = 10 * 60000, maxQueue = 50, store = null } = {}) {
  const agencies = new Map();   // agencyId -> { tokens:Set, lastSeen, queue:[job], waiters:[{resolve,timer}], pending:Map(jobId->{resolve,reject,timer}) }
  const tokens = new Map();     // token -> agencyId
  const codes = new Map();      // code -> { agencyId, exp }

  const stateOf = (agencyId) => {
    let s = agencies.get(agencyId);
    // relogin: origin -> {at, host} — kengaytma shu operatorga brauzerda qayta kirish kerakligini bildirdi (login/CAPTCHA)
    if (!s) { s = { tokens: new Set(), lastSeen: 0, queue: [], waiters: [], pending: new Map(), relogin: new Map() }; agencies.set(agencyId, s); }
    return s;
  };
  const originOf = (url) => { try { const u = new URL(url); return { origin: u.origin, host: u.host }; } catch (e) { return null; } };

  // Restartdan keyin saqlangan tokenlarni yuklaymiz — kengaytma qayta ulashsiz (keyingi poll'da) o'zi ulanib oladi.
  if (store && typeof store.loadTokens === 'function') {
    try {
      for (const r of (store.loadTokens() || [])) {
        if (!r || !r.token || !r.agencyId) continue;
        tokens.set(r.token, String(r.agencyId));
        stateOf(String(r.agencyId)).tokens.add(r.token);
      }
    } catch (e) { /* bazadan yuklash xatosi — xotirada davom etamiz */ }
  }

  // --- Bog'lash (agentlik kabinetida "Bu kompyuterni ulash" bosilganda kod chiqadi) ---
  function issueCode(agencyId) {
    const code = String(Math.floor(100000 + Math.random() * 900000));   // 6 xonali
    codes.set(code, { agencyId: String(agencyId), exp: now() + codeTtlMs });
    return { code, ttl: Math.floor(codeTtlMs / 1000) };
  }
  // Kengaytma kodni yuboradi → doimiy token oladi (shu agentlikka bog'langan)
  function pair(code) {
    const c = codes.get(String(code || '').trim());
    if (!c || c.exp < now()) { codes.delete(String(code || '').trim()); return null; }
    codes.delete(String(code).trim());
    const token = crypto.randomBytes(32).toString('hex');
    tokens.set(token, c.agencyId);
    stateOf(c.agencyId).tokens.add(token);
    if (store && typeof store.saveToken === 'function') { try { store.saveToken(token, c.agencyId); } catch (e) {} }
    return { token, agencyId: c.agencyId };
  }
  function agencyOfToken(token) { return tokens.get(String(token || '')) || null; }
  function unpair(token) {
    const agencyId = tokens.get(token);
    if (!agencyId) return false;
    tokens.delete(token);
    const s = agencies.get(agencyId);
    if (s) s.tokens.delete(token);
    if (store && typeof store.deleteToken === 'function') { try { store.deleteToken(token); } catch (e) {} }
    return true;
  }
  // Kengaytma yaqinda so'rov olib ketdimi (ulanganmi)
  function connected(agencyId) {
    const s = agencies.get(String(agencyId));
    return !!(s && s.tokens.size && s.lastSeen > 0 && now() - s.lastSeen < connectedMs);
  }
  function status(agencyId) {
    const s = agencies.get(String(agencyId));
    const relogin = s ? [...s.relogin.entries()].map(([origin, v]) => ({ origin, host: v.host, at: v.at })) : [];
    return { connected: connected(agencyId), lastSeen: s ? s.lastSeen || null : null, queued: s ? s.queue.length : 0, relogin };
  }

  // --- Server tomoni: operatorga so'rovni kengaytma orqali yuborish ---
  // job: { url, method?, headers?, body? }. Natija: { status, headers, body } yoki reject({code})
  function remoteFetch(agencyId, job) {
    agencyId = String(agencyId);
    return new Promise((resolve, reject) => {
      if (!connected(agencyId)) return reject(Object.assign(new Error('agent offline'), { code: 'agent_offline' }));
      const s = stateOf(agencyId);
      if (s.queue.length + s.pending.size >= maxQueue) return reject(Object.assign(new Error('agent busy'), { code: 'agent_busy' }));
      const id = crypto.randomBytes(8).toString('hex');
      const entry = {
        id, url: job.url, method: job.method || 'GET', headers: job.headers || {}, body: job.body, at: now(),
        resolve, reject,
        timer: setTimeout(() => {
          s.pending.delete(id);
          const i = s.queue.findIndex(j => j.id === id);
          if (i >= 0) s.queue.splice(i, 1);
          reject(Object.assign(new Error('agent timeout'), { code: 'agent_timeout' }));
        }, jobTimeoutMs)
      };
      s.queue.push(entry);
      // Kutib turgan long-poll bo'lsa — darhol uyg'otamiz
      const w = s.waiters.shift();
      if (w) { clearTimeout(w.timer); w.resolve(drainQueue(s)); }
    });
  }

  // Navbatdagi vazifalarni kengaytmaga uzatish uchun ko'chirish (pending'ga o'tkaziladi)
  function drainQueue(s) {
    const jobs = s.queue.splice(0, s.queue.length);
    jobs.forEach(j => s.pending.set(j.id, j));
    return jobs.map(j => ({ id: j.id, url: j.url, method: j.method, headers: j.headers, body: j.body }));
  }

  // --- Kengaytma tomoni: vazifa olish (long-poll) va natija qaytarish ---
  function claim(token) {
    const agencyId = tokens.get(token);
    if (!agencyId) return Promise.reject(Object.assign(new Error('bad token'), { code: 'bad_token' }));
    const s = stateOf(agencyId);
    s.lastSeen = now();
    if (s.queue.length) return Promise.resolve(drainQueue(s));
    // Vazifa yo'q — pollMs davomida kutamiz (vazifa kelsa darhol, bo'lmasa bo'sh ro'yxat)
    return new Promise(resolve => {
      const waiter = { resolve: null, timer: null };
      waiter.timer = setTimeout(() => {
        const i = s.waiters.indexOf(waiter);
        if (i >= 0) s.waiters.splice(i, 1);
        resolve([]);
      }, pollMs);
      waiter.resolve = (jobs) => resolve(jobs);
      s.waiters.push(waiter);
    });
  }

  // Kengaytma vazifa natijasini qaytaradi. result: { status, headers?, body } yoki { error }
  function deliver(token, jobId, result) {
    const agencyId = tokens.get(token);
    if (!agencyId) return false;
    const s = agencies.get(agencyId);
    if (!s) return false;
    s.lastSeen = now();
    const job = s.pending.get(jobId);
    if (!job) return false;
    s.pending.delete(jobId);
    clearTimeout(job.timer);
    // Qayta-kirish holati: kengaytma 'relogin_needed' xatosi yoki relogin:true bersa — shu operatorni belgilaymiz;
    // muvaffaqiyatli (xatosiz) natijada belgini olib tashlaymiz.
    const info = originOf(job.url);
    if (info) {
      if (result && (result.error === 'relogin_needed' || result.relogin === true)) s.relogin.set(info.origin, { at: now(), host: info.host });
      else if (result && !result.error) s.relogin.delete(info.origin);
    }
    if (result && result.error) job.reject(Object.assign(new Error('agent error'), { code: 'agent_error', detail: String(result.error).slice(0, 120) }));
    else job.resolve({ status: Number(result && result.status) || 0, headers: (result && result.headers) || {}, body: (result && result.body) || '' });
    return true;
  }

  // Davriy tozalash: muddati o'tgan kodlar
  const sweep = setInterval(() => {
    const t = now();
    codes.forEach((v, k) => { if (v.exp < t) codes.delete(k); });
  }, 60000);
  if (sweep.unref) sweep.unref();

  function stop() { clearInterval(sweep); }

  return { issueCode, pair, unpair, agencyOfToken, connected, status, remoteFetch, claim, deliver, stop,
    _state: stateOf };   // _state — faqat test uchun
}

// samo http() uchun mos "fetch": operatorga so'rovni agentlik brauzeri (kengaytma) orqali bajaradi.
// http() javobdan .ok, .status, .text(), .url va .headers.getSetCookie() kutadi. Cookie'ni brauzer o'zi
// boshqargani uchun serverga set-cookie qaytmaydi (getSetCookie -> []). Xato (offline/timeout/busy) remoteFetch
// reject qiladi — samo uni operator xatosi sifatida ko'rsatadi (eski paket emas).
// Tashxis: LIVE_AGENT_DEBUG=1 bo'lsa, har transport fetch journalga yoziladi (status, uzunlik, login belgisi).
const AGENT_DBG = process.env.LIVE_AGENT_DEBUG === '1';
function dbgLogin(body) {
  const s = (body || '').slice(0, 40000).toLowerCase();
  if (s.includes('name="logon_key"') || s.includes('samo_action=logon')) return 'logon_key';
  if (s.includes('id="loginform"')) return 'loginform';
  if (s.includes('g-recaptcha') || s.includes('recaptcha') || s.includes('hcaptcha') || s.includes('cf-challenge')) return 'captcha';
  return '';
}
function browserFetch(bridge, agencyId) {
  return async (url, opts = {}) => {
    const u = String(url);
    const short = u.replace(/^https?:\/\//, '').slice(0, 80);
    let res;
    try {
      res = await bridge.remoteFetch(agencyId, {
        url: u, method: (opts.method || 'GET').toUpperCase(), headers: opts.headers || {}, body: opts.body
      });
    } catch (e) {
      if (AGENT_DBG) console.log('[AGENTDBG]', agencyId, short, 'XATO', (e && e.code) || (e && e.message) || e);
      throw e;
    }
    const status = Number(res.status) || 0;
    const body = typeof res.body === 'string' ? res.body : '';
    if (AGENT_DBG) console.log('[AGENTDBG]', agencyId, short, 'status=' + status, 'len=' + body.length, 'login=' + (dbgLogin(body) || '-'), res.relogin ? 'relogin' : '');
    return {
      ok: status >= 200 && status < 400,
      status,
      url: u,
      text: async () => body,
      headers: { getSetCookie: () => [], get: () => null }
    };
  };
}

module.exports = { createAgentBridge, browserFetch };
