'use strict';
// 2026-12-12: har operatorga BITTA so'rov (ochilgan sahifa), boshqa so'rov yo'q — CAPTCHA kamroq.
// Bu fayl LIVE_NIGHT_STREAM va LIVE_MAX_PAGES ni sukut holatida qoldiradi (tungi oqim o'chiq, 1 sahifa).
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const D = (n) => iso(20 + n);

function rowHtml(x) {
  return `<tr class="price_info hotel_availability_Y checkIn-${ymd(x.checkIn)} nights-7 hnights-7 tourKey-7 spoKey-1 hotelKey-${x.hotelKey} roomKey-31 mealKey-9 adult-2 child-0">` +
    `<td class="arrival sortie">${dmy(x.dep)} 10:00</td><td class="tour">T</td><td class="link-hotel">${x.hotel} 4* (Город)</td><td>7</td><td>BB</td><td>DBL</td>` +
    `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="2" data-converted-price-number="${x.price}"></span></td>` +
    `<td><span class="fr_place_r Y"></span><span class="fr_place_l Y"></span></td></tr>`;
}
// Soxta SAMO: har PRICES so'rovini sanaydi; 300 qator (3 sahifa) qaytaradi
function fakeSamo(rows) {
  const calls = [];
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select>');
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '8', title: 'Малайзия'}] )");
    if (action === 'STATEINC') return html('controls.TOWNS).x(\'\')\ncontrols.END');
    if (action === 'PRICES') {
      const beg = u.searchParams.get('CHECKIN_BEG'), p = +u.searchParams.get('PRICEPAGE');
      calls.push({ beg, p });
      const all = rows.filter(r => ymd(r.checkIn) === beg).sort((a, b) => a.price - b.price);
      const slice = all.slice((p - 1) * 100, p * 100);
      const pager = all.length > p * 100 ? '<div class="pager"><span class="page" data-page="' + (p + 1) + '">' + (p + 1) + '</span></div>' : '';
      return html('<table>' + slice.map(rowHtml).join('') + '</table>' + pager);
    }
    throw new Error('unexpected');
  }
  return { fetchImpl, calls, SEARCH };
}
function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}
const q = (extra) => Object.assign({ country: 'my', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 0 }, extra);

test('kunduzgi yo\'nalish: operatorga bitta PRICES so\'rovi (ochilgan sahifa)', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ hotel: 'H' + i, hotelKey: 100 + i, dep: D(0), checkIn: D(0), price: 500 + i }));
  const op = fakeSamo(rows);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, q());
  assert.deepEqual(op.calls, [{ beg: ymd(D(0)), p: 1 }], 'aynan bitta so\'rov: 1-sahifa, kirish = tanlangan kun');
  assert.equal(res.offers.length, 100, 'ochilgan sahifa (eng arzon 100)');
  assert.equal(res.more, true, 'davomi bor — "Yana yuklash"');
});

test('tungi reysga o\'xshash ma\'lumot: sukut bo\'yicha baribir bitta so\'rov (ikkinchi oqim o\'chiq)', async () => {
  // dep = D(0), kirish = D(1) (tungi reys). Sukut bo'yicha B oqimi (kirish=D(1)) so'ralmaydi.
  const rows = Array.from({ length: 200 }, (_, i) => ({ hotel: 'N' + i, hotelKey: 200 + i, dep: D(0), checkIn: D(1), price: 600 + i }));
  const op = fakeSamo(rows);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'vietratour', search: op.SEARCH }, q({ country: 'my' }));
  assert.equal(op.calls.length, 1, 'faqat bitta so\'rov — ikkinchi oqim (kirish = kun+1) yuborilmaydi');
  assert.equal(op.calls[0].beg, ymd(D(0)), 'kirish = tanlangan kun');
});
