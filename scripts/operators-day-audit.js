#!/usr/bin/env node
'use strict';
/*
 * Barcha yoqilgan operatorlar bo'yicha bir xil so'rovlar: har operator TezBooking'ga nima qaytaradi va sayt/agent asosiy
 * ro'yxatiga (aynan so'ralgan kunda JO'NAYDIGAN paketlar) nechtasi tushadi. Operator saytidagi xuddi shu qidiruv bilan
 * solishtirish uchun. Login/parol, cookie, token chiqarilmaydi.
 *
 *   node scripts/operators-day-audit.js                       # sukut: vn 2027-02-11, vn 2027-02-13, my 2027-02-11, ae 2027-02-11
 *   node scripts/operators-day-audit.js vn:2027-02-11 tr:2027-05-20 [--nights=7] [--adults=2] [--only=kompas,flykhiva]
 */
const { OPERATORS } = require('../server/live');
const ADAPTERS = {
  samo: require('../server/live/samo'), pegas: require('../server/live/pegas'),
  asialuxe: require('../server/live/asialuxe'), anex: require('../server/live/anex')
};

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find(x => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
let cases = args.filter(a => /^[a-z]{2}:\d{4}-\d{2}-\d{2}$/.test(a)).map(a => { const [country, date] = a.split(':'); return { country, date }; });
if (!cases.length) cases = [['vn', '2027-02-11'], ['vn', '2027-02-13'], ['my', '2027-02-11'], ['ae', '2027-02-11']].map(([country, date]) => ({ country, date }));
const nights = Number(opt('nights', 7)), adults = Number(opt('adults', 2));
const only = opt('only', '') ? opt('only').split(',') : null;

function enabled() {
  const raw = String(process.env.LIVE_ENABLED_OPERATORS || '').trim();
  const want = raw ? new Set(raw.split(',').map(s => s.trim().toLowerCase())) : null;
  return OPERATORS.filter(o => !o.off && (want ? want.has(o.id) : (!o.optIn || String(process.env[o.optIn] || '') === '1')))
    .filter(o => !only || only.includes(o.id));
}

const dayOf = (o) => o.depDate || o.checkIn || o.searchDate || null;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout ' + ms + 'ms'), { code: 'TIMEOUT' })), ms))]);

async function one(op, c) {
  const ad = ADAPTERS[op.adapter || 'samo'];
  const t0 = Date.now();
  try {
    const res = await withTimeout(ad.search(op, { country: c.country, from: 'tas', date: c.date, nights, adults, childAges: [], window: 0 }), 120000);
    const offers = (res.offers || []).filter(o => o && o.hotel);
    const main = offers.filter(o => dayOf(o) === c.date);
    const days = {}; offers.forEach(o => { const k = o.depDate ? o.depDate + ' reys' : (o.checkIn ? o.checkIn + ' kirish' : '-'); days[k] = (days[k] || 0) + 1; });
    const nightsSet = {}; offers.forEach(o => { const k = String(o.nights) + (o.hotelNights && o.hotelNights !== o.nights ? '(' + o.hotelNights + ')' : ''); nightsSet[k] = (nightsSet[k] || 0) + 1; });
    const cheap = main.filter(o => o.price > 0).sort((a, b) => a.price - b.price).slice(0, 3)
      .map(o => [o.hotel, o.city, 'reys ' + (o.depDate || '-') + (o.dep != null ? ' ' + String(Math.floor(o.dep / 60)).padStart(2, '0') + ':' + String(o.dep % 60).padStart(2, '0') : ''),
        'kirish ' + (o.checkIn || '-'), o.nights + ' tun', o.meal || '', '$' + o.price + (o.opCurrency && o.opCurrency !== 'USD' ? ' (' + o.opPrice + ' ' + o.opCurrency + ')' : ''),
        o.gds ? 'GDS' + (o.via ? ' ' + o.via : '') : 'charter', 'joy ' + o.seats + '/' + o.avail].join(' | '));
    return { op: op.id, ok: true, ms: Date.now() - t0, note: res.note || '', total: offers.length, main: main.length, days, nightsSet,
      gds: offers.filter(o => o.gds).length, noPrice: offers.filter(o => !(o.price > 0)).length, cheap, stats: res.stats || null };
  } catch (e) {
    return { op: op.id, ok: false, ms: Date.now() - t0, err: (e.code || '') + ' ' + String(e.message || '').slice(0, 120) };
  }
}

async function main() {
  const ops = enabled();
  console.log('Operatorlar: ' + ops.map(o => o.id).join(', ') + ' | tunlar ' + nights + ', kattalar ' + adults);
  for (const c of cases) {
    console.log('\n===== ' + c.country.toUpperCase() + ' ' + c.date + ' =====');
    const rows = await Promise.all(ops.map(op => one(op, c)));
    for (const r of rows) {
      if (!r.ok) { console.log('- ' + r.op + ': XATO ' + r.err + ' (' + r.ms + 'ms)'); continue; }
      const top = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => v + 'x ' + k).join(', ');
      console.log('- ' + r.op + ': jami ' + r.total + ', asosiy ro\'yxat (shu kun jo\'nash) ' + r.main + ', GDS ' + r.gds + ', narxsiz ' + r.noPrice +
        (r.note ? ', holat ' + r.note : '') + ' (' + r.ms + 'ms)');
      if (r.total) console.log('    kunlar: ' + top(r.days) + ' | tunlar: ' + top(r.nightsSet));
      if (r.stats) console.log('    funnel: ' + JSON.stringify(r.stats).slice(0, 300));
      r.cheap.forEach(x => console.log('    ' + x));
    }
  }
  process.exit(0);
}
main().catch(e => { console.log('Xato: ' + (e.code || '') + ' ' + e.message); process.exit(1); });
