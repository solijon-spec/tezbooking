'use strict';

/*
 * Operatorlarga so'rov limiti (soatiga), CAPTCHA'ga qarab o'zi moslashadi.
 *
 * SAMO operatorlari (Kompas, Easybooking, FlyKhiva, Centrum, Kazunion, ...) bitta IP'dan so'rov ko'payganda narx so'roviga
 * CAPTCHA qaytaradi. Chegarani operatorlar e'lon qilmaydi — tizim uni o'rganadi:
 *   - har operatorga soatlik limit (sukut: LIVE_OP_REQ_PER_HOUR=40); limit tugasa — operator so'ralmaydi (natija keshdan);
 *   - sutkalik limit (LIVE_OP_REQ_PER_DAY=500, oxirgi 24 soat): soatlik limit ichida bo'lsa ham kun bo'yi to'xtovsiz so'rash
 *     operatorga "robot" bo'lib ko'rinadi;
 *   - CAPTCHA bo'lsa — limit yarmiga (eng kami LIVE_OP_REQ_MIN=10) va "xavfsiz shift" eslab qolinadi: CAPTCHA kelgan paytdagi
 *     limitning 70% i (sutkalik ham — o'sha paytdagi 24 soatlik so'rovlarning 70% i);
 *   - RECOVER_MS (6 soat) CAPTCHA'siz o'tsa — limit +20%, lekin faqat shu shiftgacha (CAPTCHA bo'lmagan operatorda —
 *     LIVE_OP_REQ_PER_HOUR gacha). Shift o'zi 48 soat tinch o'tsa +10% (eng ko'pi LIVE_OP_REQ_MAX=60).
 *     (2026-12-06: oldin limit 6 soatda +20% bilan 120 gacha o'zi o'sardi, rejali yig'ish esa limitning 60% ini kun-u tun
 *     ishlatardi — so'rovlar soni o'zi CAPTCHA chegarasiga yetib borardi: "limit qo'ysak ham yana blokka tushyapti".)
 *   - fon ishlari (rejali yig'ish, fon yangilash; server/live/bg.js) soatlik va sutkalik limitning LIVE_BG_SHARE (0.5) qismidan
 *     oshmaydi va tinch soatlarda (LIVE_QUIET_HOURS=0-7, Toshkent vaqti) umuman yuborilmaydi. Foydalanuvchi qidiruvi doim birinchi.
 *   - so'rovlar orasidagi tanaffus bir xil emas (LIVE_OP_MIN_GAP_MS ning 1–1,5 baravari): aniq bir marom robotga o'xshaydi.
 * Hisob (oxirgi 1 soat / 24 soat so'rovlar, CAPTCHA'lar) owner panelda ko'rinadi; holat faylda saqlanadi (qayta ishga tushganda yo'qolmaydi).
 * Bu CAPTCHA'ni chetlab o'tish emas — operator chegarasidan oshmaslik uchun so'rovlarni kamaytirish.
 */

const fs = require('fs');
const path = require('path');
const { isBackground } = require('./bg');

const HOUR = 3600000;
const RECOVER_MS = 6 * HOUR;
const CEILING_RELAX_MS = 48 * HOUR;
const MAX_PAUSE_MS = 6 * HOUR;
const TZ_OFFSET_MS = 5 * HOUR;          // Toshkent (UTC+5)

// "0-7" -> 00:00–06:59 tinch; "23-6" — yarim tundan o'tadi; "off" / "" — tinch soat yo'q
function parseQuietHours(v) {
  const m = String(v == null ? '0-7' : v).trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  if (!m) return null;
  const from = Number(m[1]) % 24, till = Number(m[2]) % 24;
  return from === till ? null : { from, till };
}

function createBudget({ env = process.env, file = null, now = Date.now } = {}) {
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : d; };
  const MIN = num(env.LIVE_OP_REQ_MIN, 10);
  const MAX = Math.max(MIN, num(env.LIVE_OP_REQ_MAX, 60));
  const BASE = Math.min(MAX, Math.max(MIN, num(env.LIVE_OP_REQ_PER_HOUR, 40)));
  const DAY = Math.max(MIN, num(env.LIVE_OP_REQ_PER_DAY, 500));
  const DAY_MIN = Math.min(DAY, MIN * 6);
  const BG_SHARE = (() => { const n = Number(env.LIVE_BG_SHARE); return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.5; })();
  const QUIET = parseQuietHours(env.LIVE_QUIET_HOURS);
  // Bitta operatorga ketma-ket so'rovlar orasidagi eng kam oraliq (ms): bir qidiruvning sahifalari birdaniga ketmasin
  const GAP = env.LIVE_OP_MIN_GAP_MS === '0' ? 0 : num(env.LIVE_OP_MIN_GAP_MS, 1500);
  const nextAt = new Map();
  const ops = new Map();   // id -> { limit, reqs: [vaqtlar, 24 soat], captchas: [vaqtlar, 24 soat], lastCaptcha, lastChange, denied }

  const state = (id) => {
    let s = ops.get(id);
    if (!s) { s = { limit: BASE, reqs: [], captchas: [], lastCaptcha: 0, lastChange: now(), denied: 0, ceiling: 0, dayCeil: 0, ceilAt: 0 }; ops.set(id, s); }
    return s;
  };
  const prune = (s, t) => {
    while (s.reqs.length && t - s.reqs[0] > 24 * HOUR) s.reqs.shift();
    while (s.captchas.length && t - s.captchas[0] > 24 * HOUR) s.captchas.shift();
  };
  // Soatlik limit ko'tarilishi mumkin bo'lgan eng yuqori qiymat: CAPTCHA bo'lgan operatorda — o'rganilgan shift, bo'lmaganda — BASE
  const capOf = (s) => Math.min(MAX, s.ceiling || BASE);
  const dayCapOf = (s) => Math.min(DAY, s.dayCeil || DAY);
  // CAPTCHA'siz uzoq vaqt — limit asta oshadi (faqat shiftgacha); shiftlar 48 soat tinch o'tsa — +10%
  const recover = (s, t) => {
    if ((s.ceiling || s.dayCeil) && t - s.lastCaptcha >= CEILING_RELAX_MS && t - (s.ceilAt || 0) >= CEILING_RELAX_MS) {
      if (s.ceiling) s.ceiling = Math.min(MAX, Math.ceil(s.ceiling * 1.1));
      if (s.dayCeil) s.dayCeil = Math.min(DAY, Math.ceil(s.dayCeil * 1.1));
      s.ceilAt = t;
      save();
    }
    const quiet = t - Math.max(s.lastCaptcha, s.lastChange);
    if (s.limit < capOf(s) && quiet >= RECOVER_MS) {
      s.limit = Math.min(capOf(s), Math.ceil(s.limit * 1.2));
      s.lastChange = t;
      save();
    }
  };
  // Tinch soatmi (Toshkent vaqti) — fon ishlari yuborilmaydi
  function quiet(t = now()) {
    if (!QUIET) return false;
    const h = new Date(t + TZ_OFFSET_MS).getUTCHours();
    return QUIET.from < QUIET.till ? h >= QUIET.from && h < QUIET.till : h >= QUIET.from || h < QUIET.till;
  }
  // Fon ishi uchun chegaralar (foydalanuvchiga joy qoladi)
  const bgHour = (s) => Math.max(1, Math.floor(s.limit * BG_SHARE));
  const bgDay = (s) => Math.max(1, Math.floor(dayCapOf(s) * BG_SHARE));
  const lastHour = (s, t) => { let n = 0; for (let i = s.reqs.length - 1; i >= 0 && t - s.reqs[i] < HOUR; i--) n++; return n; };

  // So'rov yuborish mumkinmi (mumkin bo'lsa — hisobga yoziladi). Fon ishida (bg.js) — limitning faqat bir qismi, tunda — yo'q.
  function take(id, { background = isBackground() } = {}) {
    const t = now(), s = state(id);
    prune(s, t); recover(s, t);
    const hour = lastHour(s, t), day = s.reqs.length;
    const over = background
      ? quiet(t) || hour >= bgHour(s) || day >= bgDay(s)
      : hour >= s.limit || day >= dayCapOf(s);
    if (over) { s.denied++; return false; }
    s.reqs.push(t);
    save(60000);                 // sutkalik hisob qayta ishga tushganda yo'qolmasin (ko'pi bilan daqiqada bir yoziladi)
    return true;
  }
  function onCaptcha(id) {
    const t = now(), s = state(id);
    s.captchas.push(t);
    // Bir CAPTCHA "to'lqini" (bir qidiruvdagi bir nechta sahifa) — limit bir marta kamayadi, ketma-ket to'lqinlar soni oshadi.
    // Shiftlar: shu paytdagi soatlik limit va 24 soatlik so'rovlarning 70% i — limit bundan yuqoriga o'zi ko'tarilmaydi.
    if (t - s.lastCaptcha > 10 * 60000) {
      prune(s, t);
      s.ceiling = Math.max(MIN, Math.min(capOf(s), Math.floor(s.limit * 0.7)));
      s.dayCeil = Math.max(DAY_MIN, Math.min(dayCapOf(s), Math.floor(s.reqs.length * 0.7)));
      s.ceilAt = t;
      s.limit = Math.max(MIN, Math.floor(s.limit / 2)); s.lastChange = t; s.streak = (s.streak || 0) + 1;
    }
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
  // Qo'lda qo'yilgan limit (owner panel) — shift ham shu (o'zi undan yuqoriga ko'tarilmaydi)
  function setLimit(id, limit) {
    const s = state(id);
    s.limit = Math.min(MAX, Math.max(MIN, Math.round(Number(limit) || BASE)));
    s.ceiling = s.limit; s.ceilAt = now();
    s.lastChange = now();
    save();
    return s.limit;
  }
  function stats() {
    const t = now();
    return [...ops.entries()].map(([id, s]) => {
      prune(s, t);
      return { id, limit: s.limit, hour: lastHour(s, t), day: s.reqs.length, captchasDay: s.captchas.length,
        lastCaptcha: s.lastCaptcha || null, denied: s.denied, streak: s.streak || 0,
        ceiling: capOf(s), dayLimit: dayCapOf(s), bgHour: bgHour(s), bgDay: bgDay(s), quiet: quiet(t) };
    }).sort((a, b) => a.id.localeCompare(b.id));
  }

  // ---------- Faylda saqlash (limit va CAPTCHA vaqtlari; so'rovlar soni — xotirada) ----------
  let saveTimer = null, saveDue = 0;
  function save(delay = 1000) {
    if (!file) return;
    const due = Date.now() + delay;
    if (saveTimer && saveDue <= due) return;          // undan oldinroq yozish allaqachon rejada
    if (saveTimer) clearTimeout(saveTimer);
    saveDue = due;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const data = {};
      ops.forEach((s, id) => { data[id] = { limit: s.limit, lastCaptcha: s.lastCaptcha, lastChange: s.lastChange, captchas: s.captchas, streak: s.streak || 0, downUntil: s.downUntil || 0,
        ceiling: s.ceiling || 0, dayCeil: s.dayCeil || 0, ceilAt: s.ceilAt || 0, reqs: s.reqs }; });
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); } catch (e) { /* saqlanmasa — xotirada davom etadi */ }
    }, delay);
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
        s.reqs = Array.isArray(d.reqs) ? d.reqs.filter(Number.isFinite).sort((a, b) => a - b) : [];
        s.ceiling = Math.min(MAX, Math.max(0, Number(d.ceiling) || 0)) || 0;
        s.dayCeil = Math.min(DAY, Math.max(0, Number(d.dayCeil) || 0)) || 0;
        s.ceilAt = Number(d.ceilAt) || 0;
        // Eski fayl (shiftsiz), lekin oxirgi 24 soatda CAPTCHA bo'lgan: limit o'sgan joyidan qaytib ko'tarilmasin
        if (!s.ceiling && s.captchas.length) s.ceiling = Math.max(MIN, Math.min(BASE, s.limit));
        // Eski qoidada o'zi o'sib ketgan limit (BASE dan yuqori, 120 gacha) — shiftga qaytadi
        if (s.limit > capOf(s)) s.limit = capOf(s);
        // Eski fayllarda streak yo'q: oxirgi 24 soatdagi CAPTCHA to'lqinlari (10 daqiqadan uzoq oraliq) soni
        s.downUntil = Number(d.downUntil) || 0;
        if (Number.isFinite(d.streak)) s.streak = Math.max(0, Math.min(20, d.streak));
        else s.streak = s.captchas.filter((c, i, a) => i === 0 || c - a[i - 1] > 10 * 60000).length;
      });
    } catch (e) { /* fayl yo'q — sukut */ }
  }

  // Navbatdagi so'rov vaqti: oldingisidan kamida GAP ms keyin (operatorga "to'lqin" bo'lib bormasin). Oraliq bir xil bo'lmaydi
  // (GAP..1,5×GAP) — aniq bir maromdagi so'rovlar robotga o'xshaydi. Fon ishi uchun alohida sekinlashtirilmaydi: uning so'rovlari
  // soni limitda kamaytirilgan, uzun tanaffus esa qidiruvni operator vaqt chegarasidan (LIVE_TIMEOUT_MS) chiqarib, shu operatorni
  // so'rayotgan foydalanuvchini navbatda ushlab turardi.
  function pace(id) {
    if (!GAP) return Promise.resolve();
    const t = Date.now();
    const at = Math.max(t, nextAt.get(id) || 0);
    nextAt.set(id, at + Math.round(GAP * (1 + Math.random() * 0.5)));
    const wait = at - t;
    return wait > 0 ? new Promise(resolve => { const tm = setTimeout(resolve, wait); if (tm.unref) tm.unref(); }) : Promise.resolve();
  }

  // Oxirgi CAPTCHA vaqti (faylda saqlanadi) — server qayta ishga tushganda pauza unutilmasin
  const lastCaptchaOf = (id) => (ops.get(id) || {}).lastCaptcha || 0;

  // Ishlamayotgan sayt holati (server/live/index.js: 3 marta javobsiz → 10 daqiqa so'ralmaydi) — faylda saqlanadi,
  // deploy/qayta ishga tushgandan keyin ham birinchi qidiruvlar o'chiq saytni 50 soniya kutmasin
  function setDown(id, until) { const s = state(id); s.downUntil = Number(until) || 0; save(); }
  const downOf = (id) => (ops.get(id) || {}).downUntil || 0;

  // Shu soatda yana nechta so'rov yuborish mumkin (rejali yig'ish foydalanuvchilarga joy qoldirishi uchun).
  // background: fon ishi uchun qolgan joy (soatlik va sutkalikning kichigi; tinch soatda 0)
  function headroom(id, { background = false } = {}) {
    const t = now(), s = state(id);
    prune(s, t); recover(s, t);
    if (background) return quiet(t) ? 0 : Math.min(bgHour(s) - lastHour(s, t), bgDay(s) - s.reqs.length);
    return Math.min(s.limit - lastHour(s, t), dayCapOf(s) - s.reqs.length);
  }
  const limitOf = (id) => state(id).limit;
  // Limiti kichraygan operatorda (CAPTCHA'dan keyin) bitta qidiruv kam so'rov sarflasin: eng arzon 2 sahifa, qolgani "yana yuklash" bilan.
  // (2026-12-03: Kompas limiti 18, bitta qidiruv 8 so'rov edi — soatiga 2 ta qidiruv, qolganlari "limit tugadi" bo'lib 0 paket chiqardi.)
  // Fon ishi (rejali yig'ish) — eng arzon 3 sahifa: uni hech kim kutmaydi, qolganini foydalanuvchi so'rasa olinadi.
  const pagesFor = (id, max) => (limitOf(id) < BASE ? Math.min(2, max) : isBackground() ? Math.min(3, max) : max);

  return { take, pace, onCaptcha, onSuccess, pauseMs, headroom, limitOf, pagesFor, setDown, downOf, setLimit, stats, lastCaptchaOf, quiet,
    settings: { base: BASE, min: MIN, max: MAX, gapMs: GAP, perDay: DAY, bgShare: BG_SHARE, quietHours: QUIET ? QUIET.from + '-' + QUIET.till : 'off' } };
}

module.exports = { createBudget };
