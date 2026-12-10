'use strict';

/*
 * Operatorlarni sinash (owner/admin panel → Operatorlar → «Yakka test» va «Navbat bilan sinash").
 *
 *   start([{ op, kind?, country, date, dateTo?, nights, adults, children?, from? }, ...])
 *     — bitta element: yakka test; bir nechta: navbat bilan (bitta operator tugagach keyingisi boshlanadi).
 *     Bir vaqtda faqat bitta sinov ishi: ikkinchi bosish yangi so'rov yubormaydi ({ error: 'busy', job }).
 *   status() — joriy ish va oxirgi natijalar.
 *
 * Har sinov live.testOne orqali (server/live/index.js): aynan bitta operator, oddiy qidiruv bilan bir xil yo'l.
 * CAPTCHA chiqsa o'sha operator to'xtaydi ("Qo'lda tekshirish kerak"), qayta urinish yo'q; navbatdagi operatorlar davom etadi.
 * Jurnalda faqat qidiruv mezonlari va sonlar — login, parol, cookie yozilmaydi.
 */

const crypto = require('crypto');

const MAX_ITEMS = 20;
const KEEP = 60;
const ITEM_KEYS = ['country', 'date', 'dateTo', 'nights', 'adults', 'children', 'from'];

function createLiveTester({ live, now = Date.now, maxItems = MAX_ITEMS }) {
  let job = null;
  const history = [];

  // Brauzerdan kelgan element: faqat ruxsat etilgan maydonlar, qisqa qiymatlar
  function clean(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const op = typeof raw.op === 'string' && /^[a-z0-9-]{1,40}$/.test(raw.op) ? raw.op : '';
    const kind = raw.kind === 'hotels' ? 'hotels' : 'tours';
    if (!op) return null;
    const params = {};
    for (const k of ITEM_KEYS) {
      if (raw[k] == null || raw[k] === '') continue;
      const v = String(raw[k]);
      if (v.length > 40) return null;
      params[k] = v;
    }
    params.window = '0';
    if (kind === 'hotels') delete params.from;
    else if (!params.from) params.from = 'tas';
    if (!live.allOperators().some(o => o.id === op)) return null;
    try { live.checkQuery(kind, params); } catch (e) { return null; }
    return { op, kind, params };
  }

  const view = (j) => (j ? {
    id: j.id, mode: j.mode, running: j.running, startedAt: j.startedAt, finishedAt: j.finishedAt || null,
    items: j.items.map(it => ({ op: it.op, kind: it.kind, params: it.params, status: it.status, startedAt: it.startedAt || null,
      finishedAt: it.finishedAt || null, error: it.error || null, result: it.result || null }))
  } : null);

  async function run(j) {
    for (const it of j.items) {
      it.status = 'running';
      it.startedAt = now();
      try {
        it.result = await live.testOne(it.kind, it.op, it.params);
        it.status = 'done';
      } catch (e) {
        it.status = 'error';
        it.error = e && e.code ? String(e.code).slice(0, 40) : 'error';
      }
      it.finishedAt = now();
      history.push({ jobId: j.id, op: it.op, kind: it.kind, params: it.params, status: it.status, error: it.error || null,
        result: it.result || null, startedAt: it.startedAt, finishedAt: it.finishedAt });
      if (history.length > KEEP) history.shift();
    }
    j.running = false;
    j.finishedAt = now();
  }

  function start(rawItems) {
    if (job && job.running) return { error: 'busy', job: view(job) };
    if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > maxItems) return { error: 'bad_request' };
    const items = rawItems.map(clean);
    if (items.some(x => !x)) return { error: 'bad_request' };
    job = {
      id: crypto.randomBytes(6).toString('hex'), mode: items.length > 1 ? 'sequence' : 'single', running: true, startedAt: now(),
      items: items.map(x => Object.assign({ status: 'queued' }, x))
    };
    job.done = run(job);
    return { job: view(job) };
  }

  function status() {
    return { job: view(job), history: history.slice().reverse() };
  }

  return { start, status, wait: () => (job ? job.done : Promise.resolve()) };
}

module.exports = { createLiveTester, MAX_ITEMS };
