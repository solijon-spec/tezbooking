#!/usr/bin/env node
'use strict';
/*
 * Agent natijasini tekshirish (deploydan keyin serverda): saytning jonli qidiruvidan bitta operator natijasini olib,
 * agent saralashidan (selectOffers) o'tkazadi va agentga qanday paketlar borishini jadval qilib chiqaradi.
 * Natijani operatorning o'z saytidagi shu qidiruv bilan solishtirish uchun: jo'nash kuni, kirish, tunlar, tarkib, narx.
 * Operatorga ochiq qidiruv orqali so'rov yuboriladi (serverdagi sayt bilan bir xil kod). Hech qanday sir chiqarilmaydi.
 *
 *   node scripts/agent-check.js --op kompas --country lk --date 2026-12-20 --nights 7 --adults 2 [--children 5] [--hotel "..."]
 */
const { selectOffers } = require('../server/owner/live-workers');
const { createLive } = require('../server/live');

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z]+)$/);
    if (m) out[m[1]] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '1';
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.op || !a.country || !a.date) {
    console.log('Ishlatish: node scripts/agent-check.js --op kompas --country lk --date 2026-12-20 --nights 7 --adults 2 [--children 5] [--hotel "Nomi"]');
    process.exit(64);
  }
  // Serverdagi bilan bir xil jonli qidiruv moduli (sayt logini kerak emas; bazaga yozmaydi, fon yangilash o'chiq)
  const live = createLive({ sendJson: () => {}, refreshMs: 0 });
  const qp = { country: a.country, date: a.date, nights: a.nights || '7', adults: a.adults || '2', from: a.from || 'tas', window: '0' };
  if (a.children) qp.children = a.children;
  if (a.hotel) qp.hotel = a.hotel;
  let result;
  try { result = await live.searchOne('tours', a.op, qp); } finally { if (typeof live.stop === 'function') live.stop(); }
  const status = { status: (result.status || 'ok') + (result.error ? ' (' + result.error + ')' : '') };
  const raw = result.offers || [];
  const params = {
    country: a.country, date: a.date, nights: Number(a.nights || 7), adults: Number(a.adults || 2),
    childrenAges: a.children ? String(a.children).split(',').map(Number) : [], hotelName: a.hotel || undefined
  };
  const r = selectOffers(raw, params, { limit: 30 });
  console.log(`Operator ${a.op}: holati ${status.status}; saytdan ${raw.length} ta, agentga ${r.offers.length} ta (boshqa kun: ${r.offDay})`);
  console.table(r.offers.map(o => ({
    mehmonxona: o.hotel, jonash: o.depDate || '-', kirish: o.checkIn, tun: o.nights + (o.hotelNights && o.hotelNights !== o.nights ? ' (' + o.hotelNights + ')' : ''),
    tarkib: o.pax || '-', ovqat: o.meal, xona: o.room, narx: o.price
  })));
}

main().catch(e => { console.log('Xato: ' + e.message); process.exit(1); });
