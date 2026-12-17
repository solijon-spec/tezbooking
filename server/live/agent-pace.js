/*
 * Agent yo'li uchun yumshoq tezlik chegarasi (per firma × operator).
 *
 * Maqsad: firmaning o'z brauzeri (kengaytma) orqali ketadigan qidiruvlar operatorning CAPTCHA/limit chegarasiga
 * YETMASDAN ozgina OLDIN o'sha operatorni biroz "dam"ga qo'yish — shunda operator umuman CAPTCHA so'ramaydi.
 *
 * MUHIM: bu CAPTCHA'ni yechmaydi va aylanib o'tmaydi. Aksincha — operatorga so'rovni kamaytirib, CAPTCHA chiqishining
 * oldini oladi. CAPTCHA baribir chiqsa, uni odam o'z brauzerida yechadi (bu modul unga tegmaydi).
 *
 * Soddagina: har (firma, operator) uchun oynadagi (windowMs) qidiruvlar sanaladi. softMax ga yetganda — o'sha operator
 * cooldownMs davomida o'tkazib yuboriladi (so'rov yuborilmaydi). minGapMs — ketma-ket qidiruvlar orasidagi eng kichik oraliq.
 */
'use strict';

function createAgentPace({ now = Date.now, windowMs = 60000, softMax = 18, minGapMs = 400, cooldownMs = 20000 } = {}) {
  const map = new Map();   // key -> { times:[ms], last:ms, cooldownUntil:ms }
  const entry = (key) => {
    let e = map.get(key);
    if (!e) { e = { times: [], last: 0, cooldownUntil: 0 }; map.set(key, e); }
    return e;
  };

  // Ruxsat bormi? ok:false bo'lsa — operator biroz dam olsin (retryAt gacha so'rov yubormaymiz).
  function gate(key) {
    const t = now();
    const e = entry(key);
    if (e.cooldownUntil > t) return { ok: false, reason: 'cooldown', retryAt: e.cooldownUntil };
    // oynadan tashqari eski yozuvlarni tozalaymiz
    const from = t - windowMs;
    if (e.times.length) e.times = e.times.filter(x => x > from);
    if (e.times.length >= softMax) {
      e.cooldownUntil = t + cooldownMs;     // limitga yaqinlashdi — dam
      return { ok: false, reason: 'window', retryAt: e.cooldownUntil };
    }
    if (minGapMs && e.last && t - e.last < minGapMs) return { ok: false, reason: 'gap', retryAt: e.last + minGapMs };
    return { ok: true };
  }

  // So'rov yuborilganda chaqiriladi (oynaga qo'shamiz)
  function record(key) {
    const t = now();
    const e = entry(key);
    e.times.push(t);
    e.last = t;
  }

  function reset(key) { if (key == null) map.clear(); else map.delete(key); }
  const size = () => map.size;

  return { gate, record, reset, size, _config: { windowMs, softMax, minGapMs, cooldownMs } };
}

module.exports = { createAgentPace };
