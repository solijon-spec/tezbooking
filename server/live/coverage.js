'use strict';

/**
 * Operator × yo'nalish matritsasi (owner panel): har katakda — oxirgi haqiqiy holat, oxirgi muvaffaqiyat va xato,
 * paketlar soni, javob vaqti (mediana, P95), muvaffaqiyat ulushi. Faqat haqiqiy qidiruv natijalaridan (sayt, bot, fon,
 * rejali yig'ish, owner test) — bazadan berilgan javoblar va soxta ma'lumot yozilmaydi.
 *
 * Holat kodlari:
 *   SUCCESS, NO_RESULTS                       — operator javob berdi
 *   UNSUPPORTED                               — operatorning o'z ro'yxatida bu davlat (yoki kurort) yo'q
 *   DEPARTURE_UNSUPPORTED                     — operatorda bu jo'nash shahri yo'q
 *   MAPPING_MISSING                           — bizda bu davlat nomining moslamasi yo'q (operator so'ralmagan)
 *   QUEUE_TIMEOUT, OPERATOR_TIMEOUT, AUTH_REQUIRED, CAPTCHA_REQUIRED, SOURCE_BLOCKED, RATE_LIMITED, REJECTED, OPERATOR_ERROR
 * Ulush: javob bergan (SUCCESS/NO_RESULTS/UNSUPPORTED/DEPARTURE_UNSUPPORTED) / so'rov yuborilgan. "Yo'nalish yo'q" texnik
 * xato hisoblanmaydi, texnik xato esa "paket yo'q" deb sanalmaydi. So'rov yuborilmagan (pauza, limit) — ulushga kirmaydi.
 *
 * Faylda saqlanadi (qayta ishga tushganda yo'qolmaydi). Mijoz ma'lumoti, login, cookie, narx yozilmaydi.
 */

const fs = require('fs');
const path = require('path');

const ANSWERED = new Set(['SUCCESS', 'NO_RESULTS', 'UNSUPPORTED', 'DEPARTURE_UNSUPPORTED']);
const KEEP_MS = 20;               // har katakda oxirgi shuncha javob vaqti (mediana, P95 uchun)
const KEEP_RUNS = 50;             // muvaffaqiyat ulushi oxirgi shuncha yuborilgan qidiruv bo'yicha

function statusOf(r) {
  if (!r) return null;
  if (r.status === 'ok') return r.count > 0 ? 'SUCCESS' : 'NO_RESULTS';
  if (r.status === 'empty' || r.status === 'closed') return 'NO_RESULTS';
  if (r.status === 'no_country' || r.status === 'no_city' || r.status === 'no_page') return 'UNSUPPORTED';
  if (r.status === 'no_departure') return 'DEPARTURE_UNSUPPORTED';
  if (r.status === 'no_mapping') return 'MAPPING_MISSING';
  if (r.status === 'no_hotel') return 'NO_RESULTS';
  const e = r.error || '';
  if (e === 'queue_timeout') return 'QUEUE_TIMEOUT';
  if (e === 'timeout' || e === 'site_down') return 'OPERATOR_TIMEOUT';
  if (e === 'verification_required') return 'CAPTCHA_REQUIRED';
  if (/^auth/.test(e) || e === 'authorization_required') return 'AUTH_REQUIRED';
  if (e === 'source_blocked') return 'SOURCE_BLOCKED';
  if (e === 'throttled' || e === 'busy') return 'RATE_LIMITED';
  if (e === 'rejected') return 'REJECTED';
  return 'OPERATOR_ERROR';
}

const pct = (list, p) => {
  if (!list.length) return null;
  const s = list.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};

function createCoverage({ file = null, now = Date.now, saveEveryMs = 30000 } = {}) {
  const cells = new Map();          // "op|cc" -> katak
  let dirty = false, timer = null;

  function load() {
    if (!file) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, c] of Object.entries(data.cells || {})) {
        if (!/^[a-z0-9-]{1,40}\|[a-z]{2}$/.test(k) || !c || typeof c !== 'object') continue;
        cells.set(k, {
          last: c.last || null, lastOk: c.lastOk || null, lastFail: c.lastFail || null,
          ms: Array.isArray(c.ms) ? c.ms.filter(Number.isFinite).slice(-KEEP_MS) : [],
          runs: Array.isArray(c.runs) ? c.runs.filter(x => x === 0 || x === 1).slice(-KEEP_RUNS) : [],
          queueTimeouts: Number(c.queueTimeouts) || 0
        });
      }
    } catch (e) { /* fayl yo'q yoki buzilgan — bo'sh boshlanadi */ }
  }
  function save() {
    if (!file || !dirty) return;
    dirty = false;
    const data = { v: 1, cells: Object.fromEntries(cells) };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch (e) { dirty = true; }
  }
  function schedule() {
    dirty = true;
    if (!file || timer) return;
    timer = setTimeout(() => { timer = null; save(); }, saveEveryMs);
    if (timer.unref) timer.unref();
  }

  /**
   * Bitta operator natijasi. r — runOperatorFresh natijasi (id, status, error, count, opMs/ms, sent, detail, incomplete).
   * Bazadan berilgan (dbAt) va eski (stale) natijalar yozilmaydi — ular yangi tekshiruv emas.
   */
  function record(country, r) {
    if (!r || !r.id || !/^[a-z]{2}$/.test(String(country || ''))) return;
    if (r.dbAt || r.stale || r.aged) return;
    const code = statusOf(r);
    if (!code) return;
    const k = r.id + '|' + country;
    const c = cells.get(k) || { last: null, lastOk: null, lastFail: null, ms: [], runs: [], queueTimeouts: 0 };
    const t = now();
    const ms = Number.isFinite(r.opMs) && r.opMs > 0 ? r.opMs : Number.isFinite(r.ms) ? r.ms : null;
    const sent = r.sent !== false && code !== 'MAPPING_MISSING';
    // Aniq sabab: faqat kodlar (xabar matni yo'q)
    const reason = [r.error || '', r.detail && r.detail.phase ? 'phase=' + r.detail.phase : '', r.detail && r.detail.http ? 'http=' + r.detail.http : '',
      r.detail && r.detail.code ? r.detail.code : '', r.paused ? 'paused=' + r.paused : '', r.incomplete ? 'partial' + (r.stoppedBy ? ':' + r.stoppedBy : '') : '']
      .filter(Boolean).join(' ') || null;
    c.last = { at: t, code, count: r.count || 0, ms: sent ? ms : null, sent, reason };
    if (code === 'QUEUE_TIMEOUT') c.queueTimeouts++;
    if (sent) {
      const ok = ANSWERED.has(code);
      c.runs.push(ok ? 1 : 0);
      if (c.runs.length > KEEP_RUNS) c.runs.shift();
      if (ms != null && ok) { c.ms.push(ms); if (c.ms.length > KEEP_MS) c.ms.shift(); }
      if (ok) c.lastOk = { at: t, code, count: r.count || 0, ms, partial: !!r.incomplete };
      else c.lastFail = { at: t, code, reason };
    }
    cells.set(k, c);
    schedule();
  }

  // Matritsa: qatorlar — operatorlar (ops), ustunlar — ustuvor davlatlar + natijasi bor boshqa davlatlar
  function matrix(ops, priority = ['tr', 'ae', 'lk', 'mv', 'eg', 'th', 'vn']) {
    const countries = priority.slice();
    for (const k of cells.keys()) { const cc = k.split('|')[1]; if (!countries.includes(cc)) countries.push(cc); }
    const rows = ops.map(op => ({
      id: op.id, name: op.name || op.id,
      cells: Object.fromEntries(countries.map(cc => {
        const c = cells.get(op.id + '|' + cc);
        if (!c) return [cc, { code: 'NOT_TESTED' }];
        const done = c.runs.length;
        return [cc, {
          code: c.last ? c.last.code : 'NOT_TESTED', last: c.last, lastOk: c.lastOk, lastFail: c.lastFail,
          medianMs: pct(c.ms, 0.5), p95Ms: pct(c.ms, 0.95), runs: done,
          successRate: done ? Math.round(100 * c.runs.reduce((a, b) => a + b, 0) / done) : null,
          queueTimeouts: c.queueTimeouts
        }];
      }))
    }));
    return { countries, rows, at: now() };
  }

  function stop() { if (timer) { clearTimeout(timer); timer = null; } save(); }

  load();
  return { record, matrix, stop, save, statusOf };
}

module.exports = { createCoverage, statusOf };
