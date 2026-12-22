#!/usr/bin/env node
'use strict';
/*
 * Bitta SAMO operatorining bitta kun qidiruvi: TezBooking operatorga AYNAN qanday so'rov yuborganini (PRICES parametrlari)
 * va operator qaytargan paketlar qaysi tur, qaysi shahar, qaysi kun ekanini chiqaradi. Operator saytidagi (kabinetdagi)
 * xuddi shu qidiruv bilan solishtirish uchun. Server (.env) dagi agentlik logini bilan, sayt bilan bir xil kod.
 * Login/parol, cookie va boshqa sir chiqarilmaydi: faqat PRICES so'rovining parametrlari (sana, davlat, filtrlar).
 *
 *   node scripts/samo-day-check.js fstravel vn 2027-02-11 [tunlar=7] [kattalar=2]
 */
const sh = require('../server/live/safe-http');
const urls = [];
const orig = sh.createSafeFetch;
sh.createSafeFetch = (opts) => {
  const f = orig(opts);
  return (url, o) => {
    try {
      const u = new URL(String(url));
      if (u.searchParams.get('samo_action') === 'PRICES') {
        const keep = ['TOWNFROMINC', 'STATEINC', 'TOURINC', 'CHECKIN_BEG', 'CHECKIN_END', 'NIGHTS_FROM', 'NIGHTS_TILL', 'ADULT', 'CHILD',
          'FREIGHT', 'FILTER', 'FREIGHTTYPE', 'TOWNS', 'HOTELS', 'PRICEPAGE'];
        urls.push(keep.filter(k => u.searchParams.has(k)).map(k => k + '=' + u.searchParams.get(k)).join('&'));
      }
    } catch (e) { /* manzil emas */ }
    return f(url, o);
  };
};
const samo = require('../server/live/samo');
const { OPERATORS } = require('../server/live');

async function main() {
  const [opId, country, date, nights = '7', adults = '2'] = process.argv.slice(2);
  if (!opId || !country || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    console.log('Ishlatish: node scripts/samo-day-check.js fstravel vn 2027-02-11 [7] [2]');
    process.exit(1);
  }
  const op = OPERATORS.find(o => o.id === opId);
  if (!op || (op.adapter && op.adapter !== 'samo')) { console.log('SAMO operatori topilmadi: ' + opId); process.exit(1); }
  const res = await samo.search(op, { country, from: 'tas', date, nights: +nights, adults: +adults, childAges: [], window: 0 });
  // Kirish holati: authenticated — agentlik kabineti orqali, none — login berilmagan (ochiq sahifa), failed — kirib bo'lmadi
  console.log('Operator: ' + op.name + '; kabinet: ' + (samo.authStatus(op.id, process.env) || {}).status);
  console.log('\nOperatorga yuborilgan PRICES so\'rovlari (' + urls.length + '):');
  urls.forEach(u => console.log('  ' + u));
  const offers = res.offers || [];
  console.log('\nNatija: ' + offers.length + ' ta paket; holati ' + (res.note || 'ok'));
  if (res.stats) console.log('Funnel: ' + JSON.stringify(res.stats));
  const count = (f) => { const m = {}; offers.forEach(o => { const k = f(o) || '-'; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 10); };
  console.log('\nTurlar (operator yozgan nomi):'); count(o => o.tour).forEach(([k, v]) => console.log('  ' + v + ' x ' + k));
  console.log('Shaharlar:'); count(o => o.city).forEach(([k, v]) => console.log('  ' + v + ' x ' + k));
  console.log('Jo\'nash kuni (reys; yo\'q bo\'lsa kirish):'); count(o => o.depDate ? o.depDate + ' reys' : o.checkIn + ' kirish').forEach(([k, v]) => console.log('  ' + v + ' x ' + k));
  console.log('Reysda joy / mehmonxona:'); count(o => 'seats ' + o.seats + ', hotel ' + o.avail + (o.gds ? ', GDS' : '')).forEach(([k, v]) => console.log('  ' + v + ' x ' + k));
  console.log('\nEng arzon 5 ta:');
  offers.slice().sort((a, b) => (a.price || 1e12) - (b.price || 1e12)).slice(0, 5).forEach(o =>
    console.log('  ' + [o.hotel, o.city, o.tour, 'kirish ' + o.checkIn, 'reys ' + (o.depDate || '-'), o.nights + (o.hotelNights && o.hotelNights !== o.nights ? ' (' + o.hotelNights + '+' + (o.nights - o.hotelNights) + ')' : '') + ' tun', '$' + o.price].join(' | ')));
  process.exit(0);
}
main().catch(e => { console.log('Xato: ' + (e.code || '') + ' ' + e.message); process.exit(1); });
