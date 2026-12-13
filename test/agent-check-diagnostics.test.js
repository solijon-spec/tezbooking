'use strict';
// 2026-12-13 server sinovi: Kazunion bolali so'rovda 7 qatorni, FUN&SUN 171 qatorni tarkib filtri tushirdi; 4 operator
// "timeout", 3 tasi "no_country". Sababini ko'rish uchun: tushgan qatorlarning operator yozgan tarkibi va operator
// sahifasi tekshiruvi (ochilish vaqti, jo'nash shahri, shu shahardan davlatlar).
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const DAY = iso(20);

const row = (i, adult, child) => `<tr class="price_info hotel_availability_Y checkIn-${ymd(DAY)} nights-7 hnights-7 tourKey-7 spoKey-1 hotelKey-${400 + i} roomKey-31 mealKey-9 adult-${adult} child-${child}">` +
  `<td class="arrival sortie">${dmy(DAY)} 10:00</td><td class="tour">T</td><td class="link-hotel">Hotel ${i} 4* (Шарджа)</td><td>7</td><td>BB</td><td>DBL</td>` +
  `<td class="td_price"><span data-cat-price="${800 + i}" data-cat-currency="2" data-converted-price-number="${800 + i}"></span></td>` +
  `<td><span class="fr_place_r Y"></span><span class="fr_place_l Y"></span></td></tr>`;

function fakeSamo() {
  const SEARCH = 'https://op.example/search_tour';
  let pageLoads = 0;
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) { pageLoads++; return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option><option value="2">Алматы</option></select>'); }
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '9', title: 'Турция'}, {inc: '12', title: 'ОАЭ'}] )");
    if (action === 'STATEINC') return html('controls.TOWNS).x(\'\')\ncontrols.END');
    // Bolali so'rovga operator kattalar narxini (2+0) va bitta to'g'ri (2+1) qatorni qaytaradi
    if (action === 'PRICES') return html('<table>' + [row(0, 2, 0), row(1, 2, 0), row(2, 2, 1)].join('') + '</table>');
    throw new Error('unexpected');
  }
  return { fetchImpl, SEARCH, loads: () => pageLoads };
}
function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}

test('tarkib filtri: tushgan qatorlarning operator yozgan tarkibi statistikada', async () => {
  const op = fakeSamo();
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kazunion', search: op.SEARCH }, { country: 'ae', from: 'tas', date: DAY, nights: 7, adults: 2, childAges: [5], window: 0 });
  assert.equal(res.offers.length, 1);
  assert.equal(res.offers[0].pax, '2+1');
  assert.equal(res.stats.drop.pax, 2);
  assert.deepEqual(res.stats.paxDropped, { '2+0': 2 });
});

test('probe: sahifa qayta ochiladi, jo\'nash shahri va shu shahardan davlatlar', async () => {
  const op = fakeSamo();
  const samo = loadSamo(op.fetchImpl);
  const o = { id: 'savtour', search: op.SEARCH };
  const p1 = await samo.probe(o, 'tas');
  assert.equal(p1.departure, 'Ташкент');
  assert.deepEqual(p1.states, ['Турция', 'ОАЭ']);
  assert.equal(p1.towns, 2);
  assert.ok(p1.pageMs >= 0);
  await samo.probe(o, 'tas');
  assert.equal(op.loads(), 2, 'keshdagi sessiya ishlatilmaydi');
  const p2 = await samo.probe(o, 'skd');
  assert.equal(p2.departure, null);
  assert.deepEqual(p2.townsSample, ['Ташкент', 'Алматы']);
});

test('probe: sahifa xato bersa — xato kodi, HTTP holati, vaqt', async () => {
  const SEARCH = 'https://op.example/search_tour';
  const samo = loadSamo(async () => new Response('down', { status: 503 }));
  const p = await samo.probe({ id: 'malva', search: SEARCH }, 'tas');
  assert.equal(p.error, 'LIVE_UPSTREAM_STATUS');
  assert.equal(p.http, 503);
  assert.ok(p.ms >= 0);
});
