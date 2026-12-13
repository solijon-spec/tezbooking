'use strict';
// 2026-12-13: FlyKhiva sahifasi LANG berilmasa inglizcha ochiladi ("Tashkent", "TURKEY"). Adapter faqat ruscha nomlarni
// taniganda "jo'nash shahri yo'q" deb bo'sh qaytardi. Endi sessiya LANG=rus bilan ochiladi va inglizcha nomlar ham taniladi.
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const DAY = iso(20);

function rowHtml(i) {
  return `<tr class="price_info hotel_availability_Y checkIn-${ymd(DAY)} nights-7 hnights-7 tourKey-7 spoKey-1 hotelKey-${300 + i} roomKey-31 mealKey-9 adult-2 child-0">` +
    `<td class="arrival sortie">${dmy(DAY)} 10:00</td><td class="tour">T</td><td class="link-hotel">Hotel ${i} 4* (Sharjah)</td><td>7</td><td>BB</td><td>DBL</td>` +
    `<td class="td_price"><span data-cat-price="${700 + i}" data-cat-currency="2" data-converted-price-number="${700 + i}"></span></td>` +
    `<td><span class="fr_place_r Y"></span><span class="fr_place_l Y"></span></td></tr>`;
}
// Soxta SAMO: sahifa tili LANG parametriga qarab; english=true — sayt LANG'ni e'tiborsiz qoldiradi (har doim inglizcha)
function fakeSamo({ english = false } = {}) {
  const SEARCH = 'https://op.example/search_tour';
  const seen = [];
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url, opts) {
    const u = new URL(url, SEARCH);
    seen.push({ url: u.toString(), lang: ((opts && opts.headers) || {})['Accept-Language'] || '' });
    const action = u.searchParams.get('samo_action');
    const rus = !english && u.searchParams.get('LANG') === 'rus';
    if (!action) {
      return html(rus ? '<select name="TOWNFROMINC"><option value="1853">Ташкент</option></select>'
        : '<select name="TOWNFROMINC"><option value="1853">Tashkent</option></select>');
    }
    if (action === 'TOWNFROMINC') {
      return html(english ? "controls.STATEINC).addOptions( [{inc: '9', title: 'TURKEY'}, {inc: '12', title: 'United Arab Emirates'}] )"
        : "controls.STATEINC).addOptions( [{inc: '9', title: 'Турция'}, {inc: '12', title: 'ОАЭ'}] )");
    }
    if (action === 'STATEINC') return html('controls.TOWNS).x(\'\')\ncontrols.END');
    if (action === 'PRICES') return html('<table>' + [0, 1, 2].map(rowHtml).join('') + '</table>');
    throw new Error('unexpected');
  }
  return { fetchImpl, seen, SEARCH };
}
function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}
const q = { country: 'ae', from: 'tas', date: DAY, nights: 7, adults: 2, childAges: [], window: 0 };

test('sahifa LANG=rus va ruscha Accept-Language bilan ochiladi', async () => {
  const op = fakeSamo();
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'flykhiva', search: op.SEARCH }, q);
  const page = op.seen.find(s => !new URL(s.url).searchParams.get('samo_action'));
  assert.equal(new URL(page.url).searchParams.get('LANG'), 'rus');
  assert.match(page.lang, /^ru/);
  assert.ok(op.seen.every(s => /^ru/.test(s.lang)), 'hamma so\'rov ruscha');
  assert.equal(res.offers.length, 3);
});

test('sayt baribir inglizcha bersa ham jo\'nash shahri va davlat topiladi (bo\'sh qaytmaydi)', async () => {
  const op = fakeSamo({ english: true });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'flykhiva', search: op.SEARCH }, q);
  assert.notEqual(res.note, 'no_departure');
  assert.notEqual(res.note, 'no_country');
  assert.equal(res.offers.length, 3);
  const prices = op.seen.map(s => new URL(s.url)).find(u => u.searchParams.get('samo_action') === 'PRICES');
  assert.equal(prices.searchParams.get('TOWNFROMINC'), '1853');
  assert.equal(prices.searchParams.get('STATEINC'), '12', 'BAA (United Arab Emirates), Turkiya emas');
  assert.equal(prices.searchParams.get('CURRENCY'), '2', 'narx USD da');
});

test('inglizcha davlat nomlari: statesFor', () => {
  const samo = require('../server/live/samo');
  const list = [{ inc: '1', title: 'TURKEY' }, { inc: '2', title: 'Egypt' }, { inc: '3', title: 'Thailand' }, { inc: '4', title: 'Georgia' }];
  assert.deepEqual(samo.statesFor(list, 'tr').use.map(s => s.inc), ['1']);
  assert.deepEqual(samo.statesFor(list, 'eg').use.map(s => s.inc), ['2']);
  assert.deepEqual(samo.statesFor(list, 'th').use.map(s => s.inc), ['3']);
  assert.deepEqual(samo.statesFor(list, 'ae').use, []);
});

test('withLang: LANG bir marta qo\'shiladi', () => {
  const { withLang } = require('../server/live/samo');
  assert.equal(withLang('https://x/search_tour'), 'https://x/search_tour?LANG=rus');
  assert.equal(withLang('https://x/search_tour?A=1'), 'https://x/search_tour?A=1&LANG=rus');
  assert.equal(withLang('https://x/search_tour?LANG=eng'), 'https://x/search_tour?LANG=eng');
});
