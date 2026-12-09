/*
 * TezBooking — operator paketining narxi va kimligi (sayt va testlar uchun bitta qoida).
 *
 * Qoidalar (2026-12-08, Kompas bo'yicha tuzatish):
 *  - "Operator narxi": operator qaytargan jami summa aynan — kasr qismi va valyutasi bilan. Yaxlitlash, konvertatsiya, ustama yo'q.
 *  - "Mijoz narxi": agentlik ustamasi faqat shu yerda qo'shiladi.
 *  - Narx bo'lmasa — "narx yo'q" (0 yoki boshqa paketning narxi emas).
 *  - Paket kimligi: operatorning taklif ID'si va tarifi (spoKey); bo'lmasa — jo'nash sanasi va vaqti, kirish sanasi, xona, ovqat,
 *    tur dasturi, tunlar va mehmonxona tunlari ("6+1" va "7 kecha" — boshqa-boshqa paket).
 * Brauzerda: window.TB_PRICE; Node'da (testlar): require('./js/price.js').
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TB_PRICE = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  const hasPrice = (o) => !!o && typeof o.price === 'number' && isFinite(o.price) && o.price > 0;

  // Operator narxi: { amount, currency } yoki null. Operator boshqa valyutada bergan bo'lsa (EUR) — o'sha summa va valyuta.
  function operatorAmount(o) {
    if (!hasPrice(o)) return null;
    if (o.opCurrency && o.opCurrency !== 'USD' && typeof o.opPrice === 'number' && o.opPrice > 0) return { amount: o.opPrice, currency: o.opCurrency };
    return { amount: o.price, currency: 'USD' };
  }

  // Mijoz narxi: USD narx + agentlik ustamasi (%), $5 ga yaxlitlangan (avvalgidek). Ustama faqat shu yerda.
  function clientAmount(o, markupPct) {
    if (!hasPrice(o)) return null;
    const m = Number(markupPct) || 0;
    return { amount: Math.round(o.price * (1 + m / 100) / 5) * 5, currency: 'USD' };
  }

  const norm = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().toLowerCase());

  // Paket kimligi (bir operator, bir mehmonxona ichida). Operator ID bergan bo'lsa — u, aks holda paket belgilari.
  function packageIdentity(r) {
    const parts = [
      'o:' + norm(r.offerId),
      't:' + norm(r.tariff),
      'tk:' + norm(r.tourKey),
      'p:' + norm(r.pax),
      'r:' + norm(r.roomKey || r.room),
      'm:' + norm(r.mealKey || r.mealRaw || r.meal),
      'tour:' + norm(r.tour),
      'ci:' + norm(r.checkIn),
      'dd:' + norm(r.depDate),
      'dt:' + (typeof r.dep === 'number' ? r.dep : ''),
      'n:' + (r.nights || ''),
      'hn:' + (r.hotelNights || '')
    ];
    return parts.join('|');
  }

  // Tunlar yozuvi: "7" yoki "6+1" (mehmonxonada 6 tun, qolgani yo'lda). null — oddiy holat.
  function nightsSplit(o, nights) {
    const n = Number(o && o.nights) || Number(nights) || 0;
    const h = Number(o && o.hotelNights) || 0;
    return h > 0 && n > h ? { hotel: h, extra: n - h, total: n } : null;
  }

  // Paketning JO'NASH kuni: reys sanasi; reys ma'lumoti yo'q bo'lsa — mehmonxonaga kirish; u ham yo'q bo'lsa — operator aniq sana
  // bilan qidirilgan bo'lsa o'sha sana (searchDate). Hech biri yo'q — null (qidiruv sanasi o'ylab topilmaydi).
  const dayOf = (o) => (o && (o.depDate || o.checkIn || o.searchDate)) || null;

  // Qidiruv oynasi: bitta kun (from) yoki jo'nash oralig'i [from .. to]. Qaytish sanasi oraliq oxiri emas.
  function inDepartureRange(o, from, to) {
    const d = dayOf(o);
    return !!d && d >= from && d <= (to && to > from ? to : from);
  }

  return { hasPrice, operatorAmount, clientAmount, packageIdentity, nightsSplit, dayOf, inDepartureRange };
});
