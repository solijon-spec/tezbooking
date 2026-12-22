'use strict';
// 2026-12-22: FUN&SUN Vyetnam 11-fevral. SAMO GDS qatorida reys ustuni (sortie) yo'q; checkIn — mehmonxonaga kirish.
// "6+1" (tur 7 tun, mehmonxonada 6) paket tunda uchadi: kirish 11 bo'lsa, jo'nash 10-fevral. Oldin 11-fevral deb ko'rsatilardi.
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectOffers } = require('../server/owner/live-workers');

const SEARCH = 'https://op.example/search_tour';
function gdsRow(x) {
  return `<tr class="price_info freight-external hotel_availability_Y checkIn-${x.checkIn.replace(/-/g, '')} nights-${x.nights} hnights-${x.hnights} tourKey-7 spoKey-1 hotelKey-${x.key} roomKey-31 mealKey-9 adult-2 child-0">` +
    `<td class="tour">Nha Trang (GDS)</td><td class="link-hotel">${x.hotel} 3* (Нячанг)</td><td>${x.nights}</td><td>BB</td><td>DBL</td>` +
    `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="2" data-converted-price-number="${x.price}"></span></td></tr>`;
}
function loadSamo(rows) {
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  const fetchImpl = async (url) => {
    const u = new URL(url, SEARCH);
    const a = u.searchParams.get('samo_action');
    if (!a) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select>');
    if (a === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '8', title: 'Вьетнам'}, {inc: '9', title: 'Малайзия'}] )");
    if (a === 'STATEINC') return html("controls.TOWNS).x('')\ncontrols.END");
    if (a === 'PRICES') return html('<table>' + rows.filter(r => { const c = r.checkIn.replace(/-/g, ''); return c >= u.searchParams.get('CHECKIN_BEG') && c <= u.searchParams.get('CHECKIN_END'); }).map(gdsRow).join('') + '</table>');
    throw new Error('unexpected ' + a);
  };
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}
const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('GDS "6+1" (kirish = kun): jo\'nash bir kun oldin; tunlar teng bo\'lsa jo\'nash noma\'lum qoladi', async () => {
  const day = iso(40), before = iso(39);
  const samo = loadSamo([
    { hotel: 'Prime Hotel Nha Trang', key: 1, checkIn: day, nights: 7, hnights: 6, price: 2670 },
    { hotel: 'Day Hotel', key: 2, checkIn: day, nights: 7, hnights: 7, price: 2800 }
  ]);
  const res = await samo.search({ id: 'fstravel', search: SEARCH }, { country: 'vn', from: 'tas', date: day, nights: 7, adults: 2, childAges: [], window: 0 });
  const prime = res.offers.find(o => o.hotel === 'Prime Hotel Nha Trang');
  const plain = res.offers.find(o => o.hotel === 'Day Hotel');
  assert.deepEqual([prime.checkIn, prime.depDate, prime.depDerived, prime.dep, prime.gds], [day, before, true, null, true]);
  assert.deepEqual([plain.checkIn, plain.depDate, plain.depDerived], [day, null, undefined]);
  // Agent (va sayt asosiy ro'yxati) so'ralgan kunda jo'naydiganlarini oladi: "6+1" paket 11-fevral qidiruviga kirmaydi
  const sel = selectOffers(res.offers, { date: day, nights: 7, adults: 2 }, { uzsRate: 12000, limit: 10, cityApplied: true });
  assert.deepEqual(sel.offers.map(o => o.hotel), ['Day Hotel'], 'boshqa kun (10) jo\'naydigan paket so\'ralgan kunga kirmaydi');
  assert.equal(sel.offDay, 1);
});


// Umumiy qoida: har qanday sana va davlat. Har kun uchun: shu kunda jo'naydigan paket (kunduzgi reys yoki "6+1" ertasi kiradigani)
// qidiruvda qoladi; kirishi shu kun bo'lgan "6+1" (bir kun oldin jo'nagan) — so'ralgan kunga kirmaydi.
for (const [country, title] of [['vn', 'Вьетнам'], ['my', 'Малайзия']]) {
  for (const n of [30, 41, 55]) {
    test(`${country} ${n}-kun: faqat shu kunda jo'naydiganlar so'ralgan kunga`, async () => {
      const day = iso(n), next = iso(n + 1);
      const samo = loadSamo([
        { hotel: 'Overnight Arrives Today', key: 1, checkIn: day, nights: 7, hnights: 6, price: 1000 },   // jo'nash day-1
        { hotel: 'Daytime Today', key: 2, checkIn: day, nights: 7, hnights: 7, price: 1100 },             // jo'nash noma'lum, kirish day
        { hotel: 'Overnight Leaves Today', key: 3, checkIn: next, nights: 7, hnights: 6, price: 1200 }    // jo'nash day, kirish day+1
      ]);
      void title;
      const res = await samo.search({ id: 'fstravel', search: SEARCH }, { country, from: 'tas', date: day, nights: 7, adults: 2, childAges: [], window: 1 });
      const dep = Object.fromEntries(res.offers.map(o => [o.hotel, o.depDate || o.checkIn]));
      assert.equal(dep['Overnight Arrives Today'], iso(n - 1));
      assert.equal(dep['Daytime Today'], day);
      if (dep['Overnight Leaves Today']) assert.equal(dep['Overnight Leaves Today'], day);
      const sel = selectOffers(res.offers, { date: day, nights: 7, adults: 2 }, { uzsRate: 12000, limit: 10, cityApplied: true });
      assert.ok(!sel.offers.some(o => o.hotel === 'Overnight Arrives Today'), 'oldingi kun jo\'nagan paket yo\'q');
      assert.ok(sel.offers.some(o => o.hotel === 'Daytime Today'));
    });
  }
}

test('ANEX (SAMO asosli): "6+1" qatorda jo\'nash kirishdan bir kun oldin, tunlar teng bo\'lsa noma\'lum', () => {
  const { parseRows } = require('../server/live/anex');
  const rows = parseRows({ id: 'anex' }, [{ prices: [
    { hotelName: 'A', checkIn: '2027-02-11T00:00:00', nights: 7, hNights: 6, currencyInc: 2, price: 1000 },
    { hotelName: 'B', checkIn: '2027-02-11T00:00:00', nights: 7, hNights: 7, currencyInc: 2, price: 1000 }
  ] }]);
  assert.deepEqual(rows.map(r => [r.hotel, r.checkIn, r.depDate]), [['A', '2027-02-11', '2027-02-10'], ['B', '2027-02-11', null]]);
});
