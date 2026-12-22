#!/usr/bin/env node
'use strict';
/*
 * Asialuxe: bitta shahar, bitta kun. Operator javobidagi narx maydonlarini (mehmonxona va xona darajasida) chiqaradi —
 * kabinetdagi narx (chegirmali / chizilgan eski narx) bilan TezBooking narxini solishtirish uchun. Shuningdek shahar
 * charter yo'nalishmi (/v2/tour/directions) va operator tanlagan reys qanday ekanini ko'rsatadi.
 * Login/parol va token chiqarilmaydi: faqat qidiruv javobining narx/sana maydonlari.
 *
 *   node scripts/asialuxe-price-check.js vn PQC 2027-02-11 [tunlar=7] [kattalar=2]
 */
const al = require('../server/live/asialuxe');
const { OPERATORS } = require('../server/live');

const PRICEY = /total|price|amount|discount|old|sale|commission|markup|net|gross|b2b|b2c|cost|sum/i;
const pick = (o) => {
  const out = {};
  Object.keys(o || {}).forEach(k => {
    const v = o[k];
    if (PRICEY.test(k) && (typeof v === 'number' || typeof v === 'string' || v === null)) out[k] = v;
    else if (PRICEY.test(k) && v && typeof v === 'object') out[k] = JSON.stringify(v).slice(0, 200);
  });
  return out;
};

async function main() {
  const [country, code, date, nights = '7', adults = '2'] = process.argv.slice(2);
  if (!country || !code || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    console.log('Ishlatish: node scripts/asialuxe-price-check.js vn PQC 2027-02-11 [7] [2]');
    process.exit(1);
  }
  const op = OPERATORS.find(o => o.adapter === 'asialuxe' || o.id === 'asialuxe');
  if (!op) { console.log('Asialuxe operatori topilmadi'); process.exit(1); }
  const found = await al.citiesFor(op, 'TAS', country.toUpperCase());
  console.log('Shaharlar (charter = Asialuxe charter yo\'nalishi):');
  (found.cities || []).concat(found.rest || []).forEach(c => console.log('  ' + String(c.code).toUpperCase() + ' ' + c.name + (c.charter ? ' — charter' : '')));
  const city = (found.cities || []).concat(found.rest || []).find(c => String(c.code).toUpperCase() === code.toUpperCase());
  if (!city) { console.log('Shahar topilmadi: ' + code); process.exit(1); }
  const q = { fromCode: 'TAS', date, nights: +nights, adults: +adults, childAges: [] };
  const j = await al._listCity(op, q, city, null, undefined, undefined, Date.now() + 90000);
  const fl = j.flight || {};
  const sel = (fl.offers || []).find(o => o.result_id === fl.selected_id) || (fl.offers || [])[0];
  const segs = (o) => (o && o.segments || []).map(s => (s.is_return ? '<' : '>') + s.departure + '-' + s.arrival + ' ' + s.departure_date + ' ' + s.departure_time).join(' ');
  console.log('\nOperator tanlagan reys: ' + (sel ? segs(sel) + ' | ' + JSON.stringify(pick(sel)) : '-'));
  console.log('Javobdagi reyslar soni: ' + (fl.offers || []).length);
  console.log('Javob darajasidagi kalitlar: ' + Object.keys(j).join(', '));
  const hotels = (j.hotels || []).slice(0, 10);
  if (hotels[0]) {
    console.log('Mehmonxona kalitlari: ' + Object.keys(hotels[0]).join(', '));
    console.log('Xona kalitlari: ' + Object.keys((hotels[0].rooms || [])[0] || {}).join(', '));
  }
  console.log('\nBirinchi 10 mehmonxona (narx maydonlari):');
  hotels.forEach(h => {
    const r = (h.rooms || [])[0] || {};
    console.log('  ' + h.name + ' | mehmonxona: ' + JSON.stringify(pick(h)) + ' | 1-xona ' + (r.name || '') + ' ' + (r.board || '') + ': ' + JSON.stringify(pick(r)));
  });
  const offers = al.parseHotels(op, j, q, city.name).slice(0, 10);
  console.log('\nTezBooking narxi (parseHotels):');
  offers.forEach(o => console.log('  ' + o.hotel + ' | ' + o.room + ' ' + o.meal + ' | $' + o.price + ' | reys ' + (o.depDate || '-') + (o.gds ? ' GDS' : '')));
  process.exit(0);
}
main().catch(e => { console.log('Xato: ' + (e.code || '') + ' ' + e.message); process.exit(1); });
