'use strict';

/*
 * Operatorlarga so'rov limiti (soatiga), CAPTCHA'ga qarab o'zi moslashadi.
 *
 * SAMO operatorlari (Kompas, Easybooking, FlyKhiva, Centrum, Kazunion, ...) bitta IP'dan so'rov ko'payganda narx so'roviga
 * CAPTCHA qaytaradi. Chegarani operatorlar e'lon qilmaydi — tizim uni o'rganadi:
 *   - har operatorga soatlik limit (sukut: LIVE_OP_REQ_PER_HOUR=40); limit tugasa — operator so'ralmaydi (natija keshdan);
 *   - CAPTCHA bo'lsa — limit yarmiga (eng kami LIVE_OP_REQ_MIN=10);
 *   - RECOVER_MS (6 soat) CAPTCHA'siz o'tsa — limit +20% (eng ko'pi LIVE_OP_REQ_MAX=120).
 * Hisob (oxirgi 1 soat / 24 soat so'rovlar, CAPTCHA'lar) owner panelda ko'rinadi; holat faylda saqlanadi (qayta ishga tushganda yo'qolmaydi).
 * Bu CAPTCHA'ni chetlab o'tish emas — operator chegarasidan oshmaslik uchun so'rovlarni kamaytirish.
 */

const fs = require('fs');
const path = require('path');

const HOUR = 3600000;
const RECOVER_MS = 6 * HOUR;
const MAX_PAUSE_MS = 6 * HOUR;

function createBudget({ env = process.env, file = null, now = Date.now } = {}) {
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : d; };
  const MIN = num(env.LIVE_OP_REQ_MIN, 10);
  const MAX = Math.max(MIN, num(env.LIVE_OP_REQ_MAX, 120));
  const BASE = Math.min(MAX, Math.max(MIN, num(env.LIVE_OP_REQ_PER_HOUR, 40)));
  // Bitta operatorga ketma-ket so'rovlar orasidagi eng kam oraliq (ms): bir qidiruvning sahifalari birdaniga ketmasin
  const GAP = env.LIVE_OP_MIN_GAP_MS === '0' ? 0 : num(env.LIVE_OP_MIN_GAP_MS, 1500);
  const nextAt = new Map();
  const ops = new Map();   // id -> { limit, reqs: [vaqtlar, 24 soat], captchas: [vaqtlar, 24 soat], lastCaptcha, lastChange, denied }

  const state = (id) => {
    let s = ops.get(id);
    if (!s) { s = { limit: BASE, reqs: [], captchas: [], lastCaptcha: 0, lastChange: now(), denied: 0 }; ops.set(id, s); }
    return s;
  };
  const prune = (s, t) => {
    while (s.reqs.length && t - s.reqs[0] > 24 * HOUR) s.reqs.shift();
    while (s.captchas.length && t - s.captchas[0] > 24 * HOUR) s.captchas.shift();
  };
  // CAPTCHA'siz uzoq vaqt — limit asta oshadi
  const recover = (s, t) => {
    const quiet = t - Math.max(s.lastCaptcha, s.lastChange);
    if (s.limit < MAX && quiet >= RECOVER_MS) {
      s.limit = Math.min(MAX, Math.ceil(s.limit * 1.2));
      s.lastChange = t;
      save();
    }
  };
  const lastHour = (s, t) => { let n = 0; for (let i = s.reqs.length - 1; i >= 0 && t - s.reqs[i] < HOUR; i--) n++; return n; };

  // So'rov yuborish mumkinmi (mumkin bo'lsa — hisobga yoziladi)
  function take(id) {
    const t = now(), s = state(id);
    prune(s, t); recover(s, t);
    if (lastHour(s, t) >= s.limit) { s.denied++; return false; }
    s.reqs.push(t);
    return true;
  }
  function onCaptcha(id) {
    const t = now(), s = state(id);
    s.captchas.push(t);
    // Bir CAPTCHA "to'lqini" (bir qidiruvdagi bir nechta sahifa) — limit bir marta kamayadi, ketma-ket to'lqinlar soni oshadi
    if (t - s.lastCaptcha > 10 * 60000) { s.limit = Math.max(MIN, Math.floor(s.limit / 2)); s.lastChange = t; s.streak = (s.streak || 0) + 1; }
    s.lastCaptcha = t;
    save();
  }
  // Operator javob berdi (CAPTCHA'siz) — ketma-ket CAPTCHA hisobi nolga
  function onSuccess(id) {
    const s = ops.get(id);
    if (s && s.streak) { s.streak = 0; save(); }
  }
  // CAPTCHA'dan keyingi pauza: ketma-ket har CAPTCHA'da 2 baravar (20 → 40 → 80 daqiqa ...), eng ko'pi MAX_PAUSE_MS.
  // (2026-12-02: pauza 20 daqiqa bo'lganda Kompas/Kazunion/FlyKhiva har 20 daqiqada — pauzadan keyingi birinchi so'rovdayoq —
  // yana CAPTCHA berdi: operator blokni uzoqroq ushlaydi, tez-tez urinish uni yangilab turadi)
  function pauseMs(id, base) {
    const streak = (ops.get(id) || {}).streak || 0;
    return Math.min(MAX_PAUSE_MS, base * Math.pow(2, Math.max(0, streak - 1)));
  }
  function setLimit(id, limit) {
    const s = state(id);
    s.limit = Math.min(MAX, Math.max(MIN, Math.round(Number(limit) || BASE)));
    s.lastChange = now();
    save();
    return s.limit;
  }
  function stats() {
    const t = now();
    return [...ops.entries()].map(([id, s]) => {
      prune(s, t);
      return { id, limit: s.limit, hour: lastHour(s, t), day: s.reqs.length, captchasDay: s.captchas.length,
        lastCaptcha: s.lastCaptcha || null, denied: s.denied, streak: s.streak || 0 };
    }).sort((a, b) => a.id.localeCompare(b.id));
  }

  // ---------- Faylda saqlash (limit va CAPTCHA vaqtlari; so'rovlar soni — xotirada) ----------
  let saveTimer = null;
  function save() {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const data = {};
      ops.forEach((s, id) => { data[id] = { limit: s.limit, lastCaptcha: s.lastCaptcha, lastChange: s.lastChange, captchas: s.captchas, streak: s.streak || 0, downUntil: s.downUntil || 0 }; });
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); } catch (e) { /* saqlanmasa — xotirada davom etadi */ }
    }, 1000);
    if (saveTimer.unref) saveTimer.unref();
  }
  if (file) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.entries(data || {}).forEach(([id, d]) => {
        if (!/^[a-z0-9:-]{1,80}$/.test(id) || !d) return;
        const s = state(id);
        s.limit = Math.min(MAX, Math.max(MIN, Number(d.limit) || BASE));
        s.lastCaptcha = Number(d.lastCaptcha) || 0;
        s.lastChange = Number(d.lastChange) || now();
        s.captchas = Array.isArray(d.captchas) ? d.captchas.filter(Number.isFinite) : [];
        // Eski fayllarda streak yo'q: oxirgi 24 soatdagi CAPTCHA to'lqinlari (10 daqiqadan uzoq oraliq) soni
        s.downUntil = Number(d.downUntil) || 0;
        if (Number.isFinite(d.streak)) s.streak = Math.max(0, Math.min(20, d.streak));
        else s.streak = s.captchas.filter((c, i, a) => i === 0 || c - a[i - 1] > 10 * 60000).length;
      });
    } catch (e) { /* fayl yo'q — sukut */ }
  }

  // Navbatdagi so'rov vaqti: oldingisidan kamida GAP ms keyin (operatorga "to'lqin" bo'lib bormasin)
  function pace(id) {
    if (!GAP) return Promise.resolve();
    const t = Date.now();
    const at = Math.max(t, nextAt.get(id) || 0);
    nextAt.set(id, at + GAP);
    const wait = at - t;
    return wait > 0 ? new Promise(resolve => { const tm = setTimeout(resolve, wait); if (tm.unref) tm.unref(); }) : Promise.resolve();
  }

  // Oxirgi CAPTCHA vaqti (faylda saqlanadi) — server qayta ishga tushganda pauza unutilmasin
  const lastCaptchaOf = (id) => (ops.get(id) || {}).lastCaptcha || 0;

  // Ishlamayotgan sayt holati (server/live/index.js: 3 marta javobsiz → 10 daqiqa so'ralmaydi) — faylda saqlanadi,
  // deploy/qayta ishga tushgandan keyin ham birinchi qidiruvlar o'chiq saytni 50 soniya kutmasin
  function setDown(id, until) { const s = state(id); s.downUntil = Number(until) || 0; save(); }
  const downOf = (id) => (ops.get(id) || {}).downUntil || 0;

  // Shu soatda yana nechta so'rov yuborish mumkin (rejali yig'ish foydalanuvchilarga joy qoldirishi uchun)
  function headroom(id) {
    const t = now(), s = state(id);
    prune(s, t); recover(s, t);
    return s.limit - lastHour(s, t);
  }
  const limitOf = (id) => state(id).limit;
  // Limiti kichraygan operatorda (CAPTCHA'dan keyin) bitta qidiruv kam so'rov sarflasin: eng arzon 2 sahifa, qolgani "yana yuklash" bilan.
  // (2026-12-03: Kompas limiti 18, bitta qidiruv 8 so'rov edi — soatiga 2 ta qidiruv, qolganlari "limit tugadi" bo'lib 0 paket chiqardi.)
  const pagesFor = (id, max) => (limitOf(id) < BASE ? Math.min(2, max) : max);

  return { take, pace, onCaptcha, onSuccess, pauseMs, headroom, limitOf, pagesFor, setDown, downOf, setLimit, stats, lastCaptchaOf, settings: { base: BASE, min: MIN, max: MAX, gapMs: GAP } };
}

module.exports = { createBudget };
