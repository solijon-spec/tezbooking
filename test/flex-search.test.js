'use strict';
// Moslashuvchan qidiruv (tunlar oralig'i) va "Qidirish" bosilganda eski baza natijasi berilmasligi — 2026-12-10.
// LOKAL soxta operatorlar bilan (jonli operator emas).
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLiveQuery } = require('../server/live/validation');
const { createLive } = require('../server/live');

const now = new Date();
const YEAR = now.getUTCMonth() === 11 && now.getUTCDate() >= 15 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
const dec = (d) => YEAR + '-12-' + String(d).padStart(2, '0');
const ymd = (s) => s.replace(/-/g, '');
const fromYmd = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
const MIN = 60000;

test('nightsTo: 1–30, nights dan kichik emas, nights+6 dan oshmaydi; teng bo\'lsa qo\'shilmaydi', () => {
  const nowFn = () => Date.parse(YEAR + '-12-01T07:00:00Z');
  const parse = (extra) => parseLiveQuery('tours', new URL('http://x/?country=vn&date=' + dec(19) + '&nights=7&adults=2&from=tas' + extra),
    { now: nowFn, countries: { vn: ['Вьетнам'] } });
  assert.equal(parse('').nightsTo, undefined);
  assert.equal(parse('&nightsTo=9').nightsTo, 9);
  assert.equal(parse('&nightsTo=7').nightsTo, undefined, 'teng — oddiy qidiruv');
  assert.equal(parse('&nightsTo=13').nightsTo, 13);
  for (const bad of ['&nightsTo=5', '&nightsTo=14', '&nightsTo=x', '&nightsTo=31']) assert.equal(parse(bad), null, bad);
});

function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}

test('SAMO: tunlar oralig\'i NIGHTS_FROM..NIGHTS_TILL bilan so\'raladi (ko\'pi 7 qiymat), oraliqdan tashqari paket olinmaydi', async () => {
  const SEARCH = 'https://op.example/search_tour';
  const sent = [];
  const rows = [7, 8, 9, 11].map((n, i) => `<tr class="price_info hotel_availability_Y checkIn-${ymd(dec(19))} nights-${n} hnights-${n} tourKey-7 spoKey-1 hotelKey-${440 + i} roomKey-31 mealKey-9 adult-2 child-0">` +
    `<td class="arrival sortie">${dec(19).slice(8, 10)}.12.${YEAR} 10:30</td><td class="tour">Тур</td><td class="link-hotel">Hotel ${n} 4* (Нячанг)</td><td>${n}</td><td>BB</td><td>DBL</td>` +
    `<td class="td_price"><span data-cat-price="${900 + n}" data-cat-currency="2" data-converted-price-number="${900 + n}">${900 + n} USD</span></td>` +
    '<td><span class="fr_place_r Y"></span><span class="fr_place_l Y"></span></td></tr>').join('');
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  const samo = loadSamo(async (url) => {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select><select name="STATEINC"><option value="8">Вьетнам</option></select>');
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '8', title: 'Вьетнам'}] )");
    if (action === 'PRICES') {
      sent.push([u.searchParams.get('NIGHTS_FROM'), u.searchParams.get('NIGHTS_TILL')]);
      assert.ok(fromYmd(u.searchParams.get('CHECKIN_BEG')) <= dec(19));
      return html('<table>' + rows + '</table>');
    }
    throw new Error('unexpected ' + url);
  });
  const Q = (extra) => Object.assign({ country: 'vn', from: 'tas', date: dec(19), nights: 7, adults: 2, childAges: [], window: 0 }, extra);
  const r = await samo.search({ id: 'kompas', search: SEARCH }, Q({ nightsTo: 9 }));
  assert.deepEqual(sent[0], ['7', '9']);
  assert.deepEqual(r.offers.map(o => o.nights).sort(), [7, 8, 9], '11 tun — oraliqdan tashqarida');
  sent.length = 0;
  const exact = await samo.search({ id: 'kompas', search: SEARCH }, Q({}));
  assert.deepEqual(sent[0], ['7', '7'], 'oddiy qidiruv o\'zgarmagan');
  assert.deepEqual(exact.offers.map(o => o.nights), [7]);
  sent.length = 0;
  await samo.search({ id: 'kompas', search: SEARCH }, Q({ nightsTo: 20 }));
  assert.deepEqual(sent[0], ['7', '13'], 'FUN&SUN: 7 dan ko\'p tun qiymati rad etiladi — kesiladi');
});

test('Pegas: DurationsInNights — tunlar ro\'yxati; oraliqdan tashqari paket olinmaydi', async () => {
  const pegas = require('../server/live/pegas');
  let body = null;
  const item = (id, n) => ({ PackageId: id, Duration: n, Price: 1000 + n, CurrencyId: 37,
    HotelServices: [{ HotelId: 5, CheckInDate: dec(20) + 'T00:00:00', DurationInNights: n, RoomCategoryId: 6, MealId: 3, Availability: 0 }],
    FlightServices: [{ Availability: 0, Segments: [{ DepartureAirportId: 1, ArrivalAirportId: 2, DepartureDateTime: dec(20) + 'T08:00:00' }] }] });
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    const json = (x, h) => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status: 200, headers: h });
    if (u.endsWith('/Account/Login') && (!opts || !opts.method)) return json('<input id="RequestVerificationToken" value="tk">');
    if (u.endsWith('/Account/Login')) return json({ IsSucceeded: true }, { 'set-cookie': 's=1' });
    if (u.endsWith('/GetInitialOptions')) return json({ IsSucceeded: true, so: { di: [{ dli: 1, dci: 2, rli: 1 }], re: { soitni: { 1: 'Ташкент', 2: 'ОАЭ' } } } });
    if (u.endsWith('/PackageSearch/Search')) {
      body = JSON.parse(opts.body);
      return json({ IsSucceeded: true, MoreItemsAvailable: false, Items: [item(1, 7), item(2, 8), item(3, 10)],
        Reference: { soitni: { 5: 'Red Castle' }, IdToCurrencyIndex: { 37: { co: 'USD' } } } });
    }
    throw new Error('unexpected ' + u);
  };
  pegas.resetAuth();
  const op = { id: 'pegas-flex', search: 'https://pegas.example/PackageSearch', creds: { login: 'x', password: 'y' } };
  const Q = (extra) => Object.assign({ country: 'ae', from: 'tas', date: dec(20), nights: 7, adults: 2, childAges: [], window: 0 }, extra);
  const r = await pegas.search(op, Q({ nightsTo: 8 }), { fetchImpl });
  assert.deepEqual(JSON.stringify(body).match(/"DurationsInNights":\[[^\]]*\]/)[0], '"DurationsInNights":[7,8]');
  assert.deepEqual(r.offers.map(o => o.nights).sort(), [7, 8]);
  const e = await pegas.search(op, Q({}), { fetchImpl });
  assert.deepEqual(JSON.stringify(body).match(/"DurationsInNights":\[[^\]]*\]/)[0], '"DurationsInNights":[7]');
  assert.deepEqual(e.offers.map(o => o.nights), [7]);
});

test('Pegas tungi reys (Maldiv 2026-12-11): jo\'nash 20, kirish 21, mehmonxona 6 tun, qaytish 27 — 7 tunlik paket ("6+1"), tashlanmaydi', () => {
  const pegas = require('../server/live/pegas');
  const item = (dep, inDay, hn, backDep) => ({ PackageId: 1, Duration: hn, Price: 2500, CurrencyId: 37,
    HotelServices: [{ HotelId: 5, CheckInDate: inDay + 'T00:00:00', DurationInNights: hn, RoomCategoryId: 6, MealId: 3, Availability: 0 }],
    FlightServices: [{ Availability: 0, Segments: [{ DepartureAirportId: 1, ArrivalAirportId: 2, DepartureDateTime: dep }] },
      { Availability: 0, Segments: [{ DepartureAirportId: 2, ArrivalAirportId: 1, DepartureDateTime: backDep }] }] });
  const ref = { soitni: { 5: 'Sun Island' }, IdToCurrencyIndex: { 37: { co: 'USD' } } };
  const P = require('../js/price.js');
  const [night] = pegas.parseItems({ id: 'pegas' }, { Items: [item('2026-12-20T16:35:00', '2026-12-21', 6, '2026-12-27T23:30:00')], Reference: ref });
  assert.deepEqual([night.depDate, night.checkIn, night.nights, night.hotelNights], ['2026-12-20', '2026-12-21', 7, 6]);
  assert.deepEqual(P.nightsSplit(night, 7), { hotel: 6, extra: 1, total: 7 });
  // Kunduzgi reys (Turkiya/BAA): kirish = jo'nash kuni — o'zgarmaydi
  const [day] = pegas.parseItems({ id: 'pegas' }, { Items: [item('2026-12-20T08:00:00', '2026-12-20', 7, '2026-12-27T10:00:00')], Reference: ref });
  assert.deepEqual([day.nights, day.hotelNights], [7, 7]);
  // Kech qaytish (kirish = jo'nash kuni, qaytish 28-tun): tunlar Pegas Duration bo'yicha qoladi
  const [late] = pegas.parseItems({ id: 'pegas' }, { Items: [item('2026-12-20T08:00:00', '2026-12-20', 7, '2026-12-28T01:00:00')], Reference: ref });
  assert.equal(late.nights, 7);
});

test('"Qidirish" (fresh=1): bazadagi natija faqat 10 daqiqadan yangi bo\'lsa yangi deb beriladi; 45 daqiqalik — "aged", operator fonda qayta so\'raladi', async () => {
  let clock = Date.parse('2026-12-02T07:00:00Z');
  let calls = 0;
  const live = createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, dbFreshMs: 60 * MIN,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async (op, q) => { calls++; return { offers: [{ opId: op.id, hotel: 'H' + calls, checkIn: q.date, nights: q.nights, price: 1000 + calls, avail: 'ok' }] }; },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0', from: 'tas' };
  await live.search('tours', params, { fresh: true });
  assert.equal(calls, 1);
  clock += 5 * MIN;
  const recent = await live.search('tours', params, { fresh: true });
  assert.equal(calls, 1, '5 daqiqalik natija — bazadan (operatorga ortiqcha so\'rov yo\'q)');
  assert.equal(recent.offers[0].hotel, 'H1');
  clock += 40 * MIN;                                                // jami 45 daqiqa
  const plain = await live.search('tours', params);
  assert.equal(calls, 1, 'oddiy (fon/kesh) so\'rov: 1 soatgacha bazadan — o\'zgarmagan');
  assert.equal(plain.offers[0].hotel, 'H1');
  const explicit = await live.search('tours', params, { fresh: true });
  assert.equal(explicit.aged, true, 'foydalanuvchi qidiruvi: 45 daqiqalik natija "yangi" deb berilmaydi');
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal(calls, 2, 'operator fonda qayta so\'raldi');
  clock += 66000;
  const next = await live.search('tours', params, { fresh: true });
  assert.ok(!next.aged);
  assert.equal(next.offers[0].hotel, 'H2', 'sayt qayta so\'raganda yangi natija');
  assert.equal(calls, 2);
  assert.notEqual(next.searchId, explicit.searchId, 'har qidiruvning o\'z ID si');
  live.stop();
});
