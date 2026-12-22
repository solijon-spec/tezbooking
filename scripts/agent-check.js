#!/usr/bin/env node
'use strict';
/*
 * Agent natijasini tekshirish (deploydan keyin serverda): saytning jonli qidiruvidan bitta operator natijasini olib,
 * agent saralashidan (selectOffers) o'tkazadi va agentga qanday paketlar borishini jadval qilib chiqaradi.
 * Natijani operatorning o'z saytidagi shu qidiruv bilan solishtirish uchun: jo'nash kuni, kirish, tunlar, tarkib, narx.
 * Operatorga ochiq qidiruv orqali so'rov yuboriladi (serverdagi sayt bilan bir xil kod). Hech qanday sir chiqarilmaydi.
 *
 *   node scripts/agent-check.js --op kompas --country lk --date 2026-12-20 --nights 7 --adults 2 [--children 5] [--hotel "..."]
 *   node scripts/agent-check.js --all --country ae --date 2026-12-21 --nights 7 --adults 2 --rows 3   (hamma yoqilgan operatorlar)
 * Bo'sh/xato natijada (yoki --probe) operator sahifasi ham tekshiriladi: ochilish vaqti, jo'nash shahri, shu shahardan davlatlar.
 * Har operator uchun: holati (no_departure, no_country, ...), funnel (operator qaytargan / o'qilgan / tashlangan sababi), valyuta.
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

// Funnel: operator qaytargan (read) -> o'qilgan (parsed) -> qoldi (kept); tashlanganlar sababi bilan
function statsLine(st) {
  if (!st) return '';
  const drop = Object.entries(st.drop || {}).filter(([, v]) => v).map(([k, v]) => k + ' ' + v).join(', ');
  const parts = ['sahifa ' + (st.pages || 0), 'operator qaytargan ' + (st.read || 0), "o'qilgan " + (st.parsed || 0), 'qoldi ' + (st.kept || 0)];
  if (drop) parts.push('tashlangan: ' + drop);
  if (st.paxDropped) parts.push('tarkibi tushganlar (operator yozgani): ' + Object.entries(st.paxDropped).map(([k, v]) => k + ' x' + v).join(', '));
  if (st.states && st.states.length) parts.push('yo\'nalish: ' + st.states.join(' | '));
  return parts.join('; ');
}

// Operator sahifasi: ochilish vaqti, jo'nash shahri, shu shahardan sotiladigan davlatlar (faqat SAMO operatorlari)
async function probeLine(live, op, a) {
  const o = live.OPERATORS.find(x => x.id === op);
  if (!o || (o.adapter && o.adapter !== 'samo')) return;
  const p = await require('../server/live/samo').probe(o, a.from || 'tas');
  if (p.error) { console.log(`  sahifa: xato ${p.error}${p.http ? ' (HTTP ' + p.http + ')' : ''}, ${(p.ms / 1000).toFixed(1)} s`); return; }
  console.log(`  sahifa: ${(p.pageMs / 1000).toFixed(1)} s, shaharlar ${p.towns}${p.loginWall ? ', login kerak' : ''}; jo'nash: ${p.departure || "topilmadi (" + (p.townsSample || []).join(', ') + ')'}`);
  if (p.states) console.log(`  shu shahardan davlatlar (${(p.statesMs / 1000).toFixed(1)} s): ${p.states.join(', ') || '-'}`);
}

async function checkOne(live, op, a) {
  const qp = { country: a.country, date: a.date, nights: a.nights || '7', adults: a.adults || '2', from: a.from || 'tas', window: '0' };
  if (a.children) qp.children = a.children;
  if (a.hotel) qp.hotel = a.hotel;
  if (a.to) qp.dateTo = a.to;                                   // jo'nash oralig'i: --date .. --to
  let result;
  try { result = await live.searchOne('tours', op, qp); } catch (e) { console.log(`Operator ${op}: xato ${e.message}`); return; }
  const raw = result.offers || [];
  const params = {
    country: a.country, date: a.to ? undefined : a.date, nights: Number(a.nights || 7), adults: Number(a.adults || 2),
    childrenAges: a.children ? String(a.children).split(',').map(Number) : [], hotelName: a.hotel || undefined
  };
  const r = selectOffers(raw, params, { limit: Number(a.limit) || 30 });
  // status: ok | empty | no_departure (jo'nash shahri topilmadi) | no_country (davlat yo'q) | closed | error (sababi bilan)
  const status = (result.status || 'ok') + (result.error ? ' (' + result.error + ')' : '')
    + (result.detail ? ' [' + Object.entries(result.detail).map(([k, v]) => k + '=' + v).join(' ') + ']' : '')
    + (result.stale ? ' (eski natija)' : '') + (result.incomplete ? ' (qisman)' : '');
  console.log(`\nOperator ${op}: holati ${status}; ${((result.ms || 0) / 1000).toFixed(1)} s; saytdan ${raw.length} ta, agentga ${r.offers.length} ta (boshqa kun: ${r.offDay}); narxlar USD da`);
  const st = statsLine(result.stats);
  if (st) console.log('  ' + st);
  if (a.to) {                                                   // oraliq: har jo'nash kunida nechta paket
    const per = {};
    raw.forEach(o => { const d = o.depDate || o.checkIn || o.searchDate || '?'; per[d] = (per[d] || 0) + 1; });
    console.log('  saytdagi paketlar jo\'nash kuni bo\'yicha: ' + (Object.keys(per).sort().map(d => d + ' x' + per[d]).join(', ') || '-'));
  }
  // Bo'sh yoki xato bo'lsa (yoki --probe) — sababini ko'rish uchun operator sahifasini alohida tekshirish
  if (a.probe || result.status !== 'ok') { try { await probeLine(live, op, a); } catch (e) { console.log('  sahifa: tekshirib bo\'lmadi ' + e.message); } }
  if (!r.offers.length) return;
  console.table(r.offers.slice(0, Number(a.rows) || 30).map(o => ({
    mehmonxona: o.hotel, jonash: o.depDate || '-', kirish: o.checkIn || (o.searchDate ? o.searchDate + '?' : '-'),
    tun: o.nights + (o.hotelNights && o.hotelNights !== o.nights ? ' (' + o.hotelNights + ')' : ''),
    tarkib: o.pax || '-', ovqat: o.meal, xona: o.room, narx: o.price, valyuta: 'USD'
  })));
}

async function main() {
  const a = args(process.argv.slice(2));
  if ((!a.op && !a.all) || !a.country || !a.date) {
    console.log('Ishlatish: node scripts/agent-check.js --op kompas|--all --country ae --date 2026-12-21 --nights 7 --adults 2 [--children 5] [--to 2026-12-31] [--hotel "Nomi"] [--rows 3] [--probe]');
    process.exit(64);
  }
  // Serverdagi bilan bir xil jonli qidiruv moduli (sayt logini kerak emas; bazaga yozmaydi, fon yangilash o'chiq, keshsiz)
  const live = createLive({ sendJson: () => {}, refreshMs: 0 });
  const ops = a.all ? live.OPERATORS.map(o => o.id) : String(a.op).split(',');
  try {
    // Ketma-ket: operatorlarga bir vaqtda ko'p so'rov yuborilmaydi
    for (const op of ops) await checkOne(live, op, a);
  } finally { if (typeof live.stop === 'function') live.stop(); }
}

main().catch(e => { console.log('Xato: ' + e.message); process.exit(1); });
