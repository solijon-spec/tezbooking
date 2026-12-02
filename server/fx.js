'use strict';

/*
 * Dollar kursi (so'mda) — O'zbekiston Markaziy banki ochiq API'sidan (cbu.uz), har 6 soatda.
 * Olib bo'lmasa — oxirgi olingan kurs, u ham bo'lmasa — js/data.js dagi UZS_RATE (fallback).
 * Owner panel narxlarni dollar va so'mda ko'rsatishi uchun.
 */

const URL_CBU = 'https://cbu.uz/uz/arkhiv-kursov-valyut/json/USD/';
const EVERY_MS = 6 * 3600000;

function createFx({ fallback = 0, fetchImpl = globalThis.fetch, now = Date.now, log = () => {} } = {}) {
  let rate = Number(fallback) > 0 ? Number(fallback) : 0;
  let date = null;          // Markaziy bank e'lon qilgan sana (DD.MM.YYYY)
  let source = rate ? 'fallback' : 'none';
  let at = 0;

  async function refresh() {
    if (typeof fetchImpl !== 'function') return false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetchImpl(URL_CBU, { signal: ctl.signal, headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error('http ' + r.status);
      const list = await r.json();
      const usd = Array.isArray(list) ? list.find(x => x && x.Ccy === 'USD') : null;
      const value = usd ? Number(String(usd.Rate).replace(',', '.')) : NaN;
      // Aqlga sig'adigan oraliq: noto'g'ri javob narxlarni buzmasin
      if (!(value > 1000 && value < 100000)) throw new Error('bad rate');
      rate = value; date = typeof usd.Date === 'string' ? usd.Date.slice(0, 10) : null; source = 'cbu'; at = now();
      return true;
    } catch (e) {
      log('fx: Markaziy bank kursini olib bo\'lmadi (' + (e.message || e) + ') — ' + (rate ? 'oldingi kurs: ' + rate : 'kurs yo\'q'));
      return false;
    } finally { clearTimeout(timer); }
  }

  let timer = null;
  function start() {
    refresh();
    timer = setInterval(refresh, EVERY_MS);
    if (timer.unref) timer.unref();
  }
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  const info = () => ({ rate, date, source, at: at || null });

  return { refresh, start, stop, info };
}

module.exports = { createFx };
