'use strict';

/*
 * "Paket topildi" va "Narx tasdiqlandi" — alohida holatlar.
 * Narx faqat operator qaytargan JAMI summa va valyuta aynan shu paket bilan (mehmonxona, sana, xona, ovqat, tunlar,
 * mehmonxona tunlari, tarif, paket ID, yo'lovchi tarkibi) solishtirilganda tasdiqlanadi. CAPTCHA'dan o'tilgani,
 * paket topilgani yoki boshqa sana/tarifning narxi — tasdiq emas.
 *
 * offer — Owner bazasidagi taklif (normalize.js), quote — operatorning aynan shu paket uchun javobi (xuddi shu maydonlar).
 * Natija: { ok: true } yoki { ok: false, mismatches: ['totalPrice', ...] }.
 */

const norm = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().toLowerCase());
const cents = (v) => Math.round(Number(v) * 100);

// Majburiy: shu maydonlar ikkalasida ham bo'lishi va teng bo'lishi kerak (bo'lmasa — tasdiqlanmaydi)
const REQUIRED = ['hotelName', 'checkIn', 'nights', 'roomType', 'mealPlan', 'adults', 'children'];
// Paketni ajratuvchi: taklifda bo'lsa — javobda ham aynan shu bo'lishi kerak
const IF_PRESENT = ['tariff', 'packageId', 'hotelNights', 'departure'];

function matchQuote(offer, quote) {
  if (!offer || !quote || typeof quote !== 'object') return { ok: false, mismatches: ['quote'] };
  const mismatches = [];
  REQUIRED.forEach(f => {
    if (offer[f] == null || offer[f] === '' || quote[f] == null || norm(offer[f]) !== norm(quote[f])) mismatches.push(f);
  });
  IF_PRESENT.forEach(f => {
    if (offer[f] != null && offer[f] !== '' && norm(offer[f]) !== norm(quote[f])) mismatches.push(f);
  });
  // Bolalar yoshi: tarkib boshqa bo'lsa — boshqa narx
  const ages = (x) => (Array.isArray(x.childAges) ? x.childAges.slice().sort((a, b) => a - b).join(',') : '');
  if (ages(offer) !== ages(quote)) mismatches.push('childAges');
  // Summa aynan (sentgacha) va valyuta aynan; konvertatsiya va yaxlitlash yo'q
  const amount = Number(quote.totalPrice);
  if (!(amount > 0) || cents(amount) !== cents(offer.totalPrice)) mismatches.push('totalPrice');
  if (!/^[A-Z]{3}$/.test(String(quote.currency || '')) || quote.currency !== offer.currency) mismatches.push('currency');
  return mismatches.length ? { ok: false, mismatches } : { ok: true };
}

module.exports = { matchQuote, REQUIRED, IF_PRESENT };
