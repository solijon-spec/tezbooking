'use strict';
// Sana, tunlar, paket va narx mosligi (2026-12-09): jo'nash kuni / jo'nash oralig'i, "6+1", tariflar, aniq summa.
// Bu testlar LOKAL namunalar bilan (soxta operator) — jonli operator kabineti bilan tasdiq emas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const P = require('../js/price.js');
const { parseLiveQuery } = require('../server/live/validation');
const pegas = require('../server/live/pegas');
const asialuxe = require('../server/live/asialuxe');

// Dekabr sanalari: shu yilning dekabri o'tib ketmagan bo'lsa — shu yil, aks holda keyingi yil (test vaqt o'tsa ham ishlaydi)
const now = new Date();
const YEAR = now.getUTCMonth() === 11 && now.getUTCDate() >= 15 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
const dec = (d) => YEAR + '-12-' + String(d).padStart(2, '0');
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const fromYmd = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);

// SAMO qatori (operator saytidagi tuzilish: class ichida kirish sanasi, tunlar, mehmonxona tunlari, tarif; td.sortie — reys)
function row(x) {
  return `<tr class="price_info hotel_availability_${x.avail || 'Y'} checkIn-${ymd(x.checkIn)} nights-${x.nights || 7} hnights-${x.hnights || x.nights || 7} ` +
    `tourKey-${x.tourKey || 7} spoKey-${x.spo} hotelKey-${x.hotelKey || 4401} roomKey-${x.roomKey || 31} mealKey-${x.mealKey || 9} adult-2 child-0">` +
    `<td class="arrival sortie">${dmy(x.dep)} ${x.depTime || '22:30'}</td><td class="tour">${x.tour}</td><td class="link-hotel">${x.hotel || 'Malibest Resort 3* (Langkawi)'}</td>` +
    `<td>${x.nights || 7}</td><td>RO</td><td>${x.room || 'Roadside Twin / DBL'}</td>` +
    `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="2" data-converted-price-number="${Math.round(x.price)}">${Math.round(x.price)} USD</span></td>` +
    `<td><span class="fr_place_r ${x.seat || 'Y'}"></span><span class="fr_place_l ${x.seat || 'Y'}"></span></td></tr>`;
}

// Soxta SAMO operator: CHECKIN_BEG..CHECKIN_END bo'yicha (SAMO filtri — mehmonxonaga kirish sanasi), bitta sahifa
function fakeSamo(rows) {
  const calls = [];
  const SEARCH = 'https://kompas.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select><select name="STATEINC"><option value="8">Малайзия</option></select>');
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '8', title: 'Малайзия'}] )");
    if (action === 'PRICES') {
      const beg = fromYmd(u.searchParams.get('CHECKIN_BEG')), end = fromYmd(u.searchParams.get('CHECKIN_END'));
      calls.push({ beg, end, nights: u.searchParams.get('NIGHTS_FROM') });
      return html('<table>' + rows.filter(r => r.checkIn >= beg && r.checkIn <= end).sort((a, b) => a.price - b.price).map(row).join('') + '</table>');
    }
    throw new Error('unexpected ' + url);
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

// Kompas, Toshkent → Langkavi, 2 katta, 7 tun. Tarixiy namuna (faqat testda): 19-dek, Malibest Resort, Roadside Twin / DBL,
// ROOM ONLY, "6+1" (mehmonxonada 6 tun, tunda uchadi — mehmonxonaga 20-dek kiradi): PROMO 1 335 va BLOCK 1 395 USD.
const LANGKAWI = [
  { dep: dec(19), checkIn: dec(20), nights: 7, hnights: 6, spo: 501, tour: 'LGK PROMO из Ташкента', price: 1335 },
  { dep: dec(19), checkIn: dec(20), nights: 7, hnights: 6, spo: 502, tour: 'LGK BLOCK из Ташкента', price: 1395 },
  { dep: dec(17), checkIn: dec(18), nights: 7, hnights: 6, spo: 501, tour: 'LGK PROMO из Ташкента', price: 1290 },   // 17-dek jo'naydi
  { dep: dec(18), checkIn: dec(18), nights: 7, spo: 503, tour: 'LGK GDS из Ташкента', price: 1499.5, depTime: '08:10' },   // 18-dek, 7 tun
  { dep: dec(26), checkIn: dec(26), nights: 7, spo: 501, tour: 'LGK PROMO из Ташкента', price: 1250, depTime: '06:00' },   // oraliqdan keyin
  { dep: dec(21), checkIn: dec(21), nights: 7, spo: 501, tour: 'LGK PROMO из Ташкента', price: 1410.25, depTime: '07:00', seat: 'N', roomKey: 32 } // joy yo'q
];

test('Kompas Langkavi, jo\'nash oralig\'i 18–25-dek: 19-dek "6+1" PROMO 1 335 va BLOCK 1 395 alohida, aniq summa', async () => {
  const op = fakeSamo(LANGKAWI);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH },
    { country: 'my', from: 'tas', date: dec(18), dateTo: dec(25), nights: 7, adults: 2, childAges: [], window: 0 });
  // SAMO filtri — kirish sanasi: tunda uchadigan reys uchun oraliq oxiridan bir kun keyingacha so'raladi (qaytish sanasi emas)
  assert.deepEqual(op.calls.map(c => [c.beg, c.end]), [[dec(18), dec(26)]]);
  const malibest = res.offers.filter(o => o.depDate === dec(19));
  assert.equal(malibest.length, 2, 'PROMO va BLOCK birlashmaydi');
  const promo = malibest.find(o => o.tariff === '501'), block = malibest.find(o => o.tariff === '502');
  assert.deepEqual(P.operatorAmount(promo), { amount: 1335, currency: 'USD' });
  assert.deepEqual(P.operatorAmount(block), { amount: 1395, currency: 'USD' });
  assert.deepEqual([promo.nights, promo.hotelNights, promo.checkIn], [7, 6, dec(20)], 'jo\'nash 19, mehmonxona 20 dan 6 tun');
  assert.deepEqual(P.nightsSplit(promo, 7), { hotel: 6, extra: 1, total: 7 }, 'kartada "6+1"');
  assert.notEqual(P.packageIdentity(promo), P.packageIdentity(block));
  // Oraliqqa jo'nash sanasi bo'yicha: 17-dek (kirishi 18) va 26-dek kirmaydi; 18 va 21 (joy yo'q, narxi bilan) kiradi
  const days = res.offers.map(o => o.depDate).sort();
  assert.deepEqual(days, [dec(18), dec(19), dec(19), dec(21)]);
  const sold = res.offers.find(o => o.depDate === dec(21));
  assert.deepEqual([sold.seats, sold.price], ['none', 1410.25], 'joyi yo\'q paketning narxi ko\'rinadi');
  assert.equal(res.offers.find(o => o.depDate === dec(18)).price, 1499.5, 'kasr saqlanadi');
});

test('Kompas Langkavi, faqat 18-dek tanlansa: 19-dek qatorlari asosiy natijaga kirmaydi', async () => {
  const op = fakeSamo(LANGKAWI);
  const samo = loadSamo(op.fetchImpl);
  // Qo'shni kunlar ham so'ralgan holat (window: 1): operator qaytargan hamma qator brauzerga boradi
  const res = await samo.search({ id: 'kompas', search: op.SEARCH },
    { country: 'my', from: 'tas', date: dec(18), nights: 7, adults: 2, childAges: [], window: 1 });
  const main = res.offers.filter(o => P.inDepartureRange(o, dec(18)));
  const near = res.offers.filter(o => !P.inDepartureRange(o, dec(18)));
  assert.deepEqual(main.map(o => o.depDate), [dec(18)], 'asosiy natija — faqat 18-dek jo\'naydigan paket');
  assert.ok(near.some(o => o.depDate === dec(17)), '17-dek uchib 18-dek kiradigan paket — "Yaqin sanalar"da, 18-dek deb emas');
  assert.ok(!main.some(o => o.depDate === dec(19)));
  // Oraliqda 19-dek kiradi
  assert.ok(LANGKAWI.filter(r => r.dep === dec(19)).every(r => P.inDepartureRange({ depDate: r.dep, checkIn: r.checkIn }, dec(18), dec(25))));
});

test('Jo\'nash va kirish sanasi: P.dayOf reys sanasini oladi; noma\'lum sana qidiruv sanasi bilan to\'ldirilmaydi', () => {
  assert.equal(P.dayOf({ depDate: dec(19), checkIn: dec(20) }), dec(19));
  assert.equal(P.dayOf({ checkIn: dec(20) }), dec(20));
  assert.equal(P.dayOf({ searchDate: dec(18) }), dec(18));
  assert.equal(P.dayOf({}), null);
  assert.equal(P.inDepartureRange({}, dec(18), dec(25)), false);
  assert.equal(P.inDepartureRange({ depDate: dec(25) }, dec(18), dec(25)), true, 'oraliq oxiri kiradi');
  assert.equal(P.inDepartureRange({ depDate: dec(26) }, dec(18), dec(25)), false);
});

test('validation: dateTo — jo\'nash oralig\'i (14 kungacha), noto\'g\'ri qiymat rad etiladi', () => {
  const nowFn = () => Date.parse(dec(1) + 'T08:00:00Z');
  const parse = (extra) => parseLiveQuery('tours', new URL('http://x/?country=my&date=' + dec(18) + '&nights=7&adults=2&from=tas' + extra), { now: nowFn, countries: { my: ['Малайзия'] } });
  assert.equal(parse('&dateTo=' + dec(25)).dateTo, dec(25));
  assert.equal(parse('').dateTo, undefined);
  assert.equal(parse('&dateTo=' + dec(18)).dateTo, undefined, 'bir xil kun — oddiy qidiruv');
  assert.equal(parse('&dateTo=' + dec(17)), null, 'jo\'nashdan oldin');
  assert.equal(parse('&dateTo=' + dec(31)).dateTo, dec(31), '18–31: 14 kun — chegara');
  assert.equal(parse('&dateTo=' + (YEAR + 1) + '-01-01'), null, '15 kun — uzun');
  assert.equal(parse('&dateTo=2026-13-01'), null);
  assert.equal(parse('&dateTo=' + dec(20) + '&dateTo=' + dec(21)), null);
});

test('Pegas: jo\'nash 18 (tungi reys), kirish 19 — jo\'nash kuni 18; "6+1"; kasr; tarif (paket)', () => {
  const j = { Items: [{ PackageId: 77, Duration: 7, Price: 1335.4, CurrencyId: 37,
    HotelServices: [{ HotelId: 5, CheckInDate: dec(19) + 'T00:00:00', DurationInNights: 6, RoomCategoryId: 6, MealId: 3, Availability: 0 }],
    FlightServices: [{ Availability: 0, Segments: [{ DepartureAirportId: 1, ArrivalAirportId: 2, DepartureDateTime: dec(18) + 'T23:50:00' }] }] }],
    Reference: { IdToHotelIndex: { 5: {} }, IdToMealIndex: { 3: { Code: 'RO' } }, IdToAirportIndex: { 1: { Code: 'TAS' }, 2: { Code: 'LGK' } },
      IdToCurrencyIndex: { 37: { co: 'USD' } }, IdToPackageIndex: {}, LocationIdToRegionIdIndex: {}, soitni: { 5: 'Malibest Resort' } } };
  const [o] = pegas.parseItems({ id: 'pegas' }, j);
  assert.deepEqual([o.depDate, o.checkIn, P.dayOf(o)], [dec(18), dec(19), dec(18)]);
  assert.deepEqual([o.nights, o.hotelNights, o.price, o.tourKey], [7, 6, 1335.4, '77']);
  assert.ok(P.inDepartureRange(o, dec(18)), '18-dek tanlansa — asosiy natijada (oldin kirish sanasi bo\'yicha tashlanardi)');
});

test('Asialuxe: kirish sanasi o\'ylab topilmaydi; jo\'nash — reys sanasi; operator bergan kirish sanasi olinadi', () => {
  const j = { direction: { name: 'Лангкави', channel: 'charter' }, flight: { offers: [] }, hotels: [
    { id: 1, name: 'Malibest Resort', currency: 'USD', nights: 7, flight: { result_id: 'F1', segments: [{ departure_date: dec(18), departure_time: '23:40', departure: 'TAS', arrival: 'LGK' }] },
      rooms: [{ name: 'Roadside Twin', board: 'RO', package_total: 1335.5, room_code: 'R', board_code: 'RO', currency: 'USD' }] },
    { id: 2, name: 'Other Inn', currency: 'USD', nights: 7, rooms: [{ name: 'Std', board: 'RO', package_total: 990, currency: 'USD', check_in: dec(19) }] }
  ] };
  const [a, b] = asialuxe.parseHotels({ id: 'asialuxe' }, j, { date: dec(18), nights: 7 }, 'Лангкави');
  assert.deepEqual([a.checkIn, a.depDate, a.searchDate, a.price], [null, dec(18), dec(18), 1335.5]);
  assert.deepEqual([b.checkIn, b.depDate, P.dayOf(b)], [dec(19), null, dec(19)]);
});

// Brauzer (js/data.js): kirish sanasi qidiruv sanasi bilan to'ldirilmaydi; oraliq qidiruvi alohida kesh
function browser() {
  const store = {};
  const ctx = { console, Date, Math, JSON, Object, Array, String, Number, Set, Map, isFinite, parseInt, parseFloat, RegExp, Error };
  ctx.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['js/price.js', 'js/data.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('Brauzer: PROMO/BLOCK alohida kartalar, aniq summa; noma\'lum kirish sanasi bo\'sh; oraliq natijasi alohida', async () => {
  const op = fakeSamo(LANGKAWI);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH },
    { country: 'my', from: 'tas', date: dec(18), dateTo: dec(25), nights: 7, adults: 2, childAges: [], window: 0 });
  const D = browser().TB;
  D.registerOps([]);
  const range = { nights: 7, adults: 2, childAges: [], from: 'tas', dateTo: dec(25) };
  const single = Object.assign({}, range, { dateTo: '' });
  assert.notEqual(D.live.sig('my', range, dec(18)), D.live.sig('my', single, dec(18)), 'oraliq va bitta kun keshi aralashmaydi');
  D.live.set('my', range, dec(18), { operators: [{ id: 'kompas', status: 'ok', count: res.offers.length }],
    offers: res.offers.concat([{ opId: 'asialuxe', hotel: 'Other Inn', city: 'Langkawi', nights: 7, price: 990, searchDate: dec(18), avail: 'req', seats: 'ok' }]) });
  const all = D.live.hotels(['my'], range, dec(18)).flatMap(h => D.offersFor(h, range, dec(18)));
  assert.equal(D.live.entry('my', single, dec(18)), null);
  const m19 = all.filter(o => o.depDate === dec(19));
  assert.equal(m19.map(o => P.operatorAmount(o).amount).sort().join(','), '1335,1395');
  assert.equal(new Set(m19.map(o => o.key)).size, 2);
  m19.forEach(o => assert.equal([o.checkIn, o.hotelNights, o.nights].join('|'), [dec(20), 6, 7].join('|')));
  const inn = all.find(o => o.op.id === 'asialuxe');
  assert.equal(inn.checkIn, null, 'kirish sanasi o\'ylab topilmaydi');
  assert.equal(inn.searchDate, dec(18));
  assert.equal(inn.price, 990);
});
