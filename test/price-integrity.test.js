'use strict';
// Narx yaxlitligi (2026-12-08 audit): operator javobi -> TezBooking serveri -> "Operator narxi" kartasi.
// Bu testlar LOKAL namunalar bilan — jonli operator narxi bilan tasdiq emas.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const samo = require('../server/live/samo');
const pegas = require('../server/live/pegas');
const asialuxe = require('../server/live/asialuxe');
const { createLive, OPERATORS } = require('../server/live');
const P = require('../js/price.js');

// ---------- SAMO qatori (2026-12-08 da FlyKhiva'dan olingan haqiqiy tuzilish asosida) ----------
function samoRow(o) {
  const x = Object.assign({ checkIn: '20261214', nights: 7, hnights: 7, spo: 100, tourKey: 1, hotelKey: 900, roomKey: 11, mealKey: 4,
    adult: 2, child: 0, cat: '2316', cur: '2', conv: '2316', avail: 'Y', seat: 'Y', dep: '14.12.2026 02:20',
    hotel: 'Wish Heaven Resort 4* (Maafushi)', room: 'Deluxe Room / 2Adl', meal: 'BB', gds: false }, o);
  const price = x.cat == null ? '' : `<span data-cat-price="${x.cat}" data-cat-price_old="" data-converted_price_old="" data-cat-currency="${x.cur}"
      data-converted-price-number="${x.conv}" data-currency="2" data-currency_title="USD" class="price bron price_button">${x.conv} USD</span>`;
  return `<tr class="price_info${x.gds ? ' freight-external' : ''} hotel_availability_${x.avail} checkIn-${x.checkIn} nights-${x.nights} hnights-${x.hnights} ` +
    `tourKey-${x.tourKey} spoKey-${x.spo} hotelKey-${x.hotelKey} roomKey-${x.roomKey} mealKey-${x.mealKey} adult-${x.adult} child-${x.child}">` +
    `<td class="arrival sortie">${x.dep}</td><td class="tour">Мальдивы из Ташкента</td><td class="link-hotel">${x.hotel}</td><td>${x.nights}</td><td>${x.meal}</td>` +
    `<td>${x.room}</td><td class="td_price">${price}</td>` +
    `<td><span class="fr_place_r ${x.seat}" title=""></span><span class="fr_place_l ${x.seat}" title=""></span></td></tr>`;
}
const SAMO_IDS = OPERATORS.filter(o => !o.adapter).map(o => o.id);

// Wish Heaven tarixiy namunasi (Kompas, Maldiv, 7 kecha, 2 katta): 12-dek $2 349, 13-dek $2 331, 14-dek $2 316.
// Faqat testda. Shu kunlarda chalg'ituvchi qatorlar: boshqa tarif, "6+1", joyi yo'q, narxi yo'q.
const WISH = [
  samoRow({ checkIn: '20261212', dep: '12.12.2026 02:20', cat: '2349', conv: '2349' }),
  samoRow({ checkIn: '20261213', dep: '13.12.2026 02:20', cat: '2331', conv: '2331' }),
  samoRow({ checkIn: '20261214', dep: '14.12.2026 02:20', cat: '2316', conv: '2316' }),
  samoRow({ checkIn: '20261214', dep: '14.12.2026 02:20', spo: 200, cat: '2402.35', conv: '2402' }),              // ikkinchi tarif
  samoRow({ checkIn: '20261214', dep: '14.12.2026 02:20', hnights: 6, spo: 300, cat: '2209.9', conv: '2210' }),   // "6+1"
  samoRow({ checkIn: '20261214', dep: '14.12.2026 02:20', spo: 400, roomKey: 12, cat: '2150', conv: '2150', seat: 'N' }), // joy yo'q
  samoRow({ checkIn: '20261214', dep: '14.12.2026 02:20', spo: 500, roomKey: 13, cat: null })                      // narx yo'q
].join('');

test('1-bosqich, SAMO (har bir ulangan SAMO operatori): kasrli jami summa, tarif, 6+1, joy, narxsiz qator', () => {
  assert.ok(SAMO_IDS.length >= 13, 'SAMO operatorlari: ' + SAMO_IDS.join(','));
  for (const id of SAMO_IDS) {
    const rows = samo.parseRows({ id }, WISH);
    assert.strictEqual(rows.length, 7, id + ': hech bir qator tushib qolmaydi');
    const d14 = rows.filter(r => r.checkIn === '2026-12-14');
    const main = d14.find(r => r.tariff === '100');
    assert.strictEqual(main.price, 2316, id);
    assert.strictEqual(d14.find(r => r.tariff === '200').price, 2402.35, id + ': kasr qismi saqlanadi (ekrandagi 2402 emas)');
    const split = d14.find(r => r.tariff === '300');
    assert.deepStrictEqual([split.nights, split.hotelNights, split.price], [7, 6, 2209.9], id + ': 6+1 alohida');
    const sold = d14.find(r => r.tariff === '400');
    assert.deepStrictEqual([sold.price, sold.seats], [2150, 'none'], id + ': joyi yo\'q paketning narxi ham bor');
    assert.strictEqual(d14.find(r => r.tariff === '500').price, null, id + ': narx yo\'q — null, 0 emas');
    assert.strictEqual(main.pax, '2+0');
    assert.strictEqual(main.depDate, '2026-12-14');
  }
});

test('SAMO: boshqa valyuta (EUR) — operator summasi va valyutasi saqlanadi; bolali paket yo\'lovchi tarkibi bilan', () => {
  const [eur] = samo.parseRows({ id: 'kompas' }, samoRow({ cat: '1987.45', cur: '3', conv: '2180' }));
  assert.deepStrictEqual(P.operatorAmount(eur), { amount: 2180, currency: 'USD' }, '"Operator narxi" — endi USD (operatorning o\'z konvertatsiyasi)');
  assert.strictEqual(eur.price, 2180, 'USD — operatorning o\'z konvertatsiyasi (data-converted-price-number)');
  assert.strictEqual(eur.opPrice, 1987.45, 'asl summa saqlanadi (admin panel/bron tekshiruvi uchun)');
  assert.strictEqual(eur.opCurrency, 'EUR', 'asl valyuta saqlanadi');
  const [kid] = samo.parseRows({ id: 'kompas' }, samoRow({ adult: 2, child: 1, cat: '2799.5', conv: '2800' }));
  assert.deepStrictEqual([kid.pax, kid.price], ['2+1', 2799.5]);
  const [adultsOnly] = samo.parseRows({ id: 'kompas' }, samoRow({}));
  assert.notStrictEqual(P.packageIdentity(kid), P.packageIdentity(adultsOnly), 'yo\'lovchi tarkibi boshqa — boshqa paket');
});

test('Paket kimligi: tarif, 6+1, sana, jo\'nash — har biri alohida paket', () => {
  const rows = samo.parseRows({ id: 'kompas' }, WISH);
  const ids = new Set(rows.map(r => P.packageIdentity(r)));
  assert.strictEqual(ids.size, rows.length);
  const base = rows.find(r => r.checkIn === '2026-12-14' && r.tariff === '100');
  assert.deepStrictEqual(P.nightsSplit(rows.find(r => r.tariff === '300'), 7), { hotel: 6, extra: 1, total: 7 });
  assert.strictEqual(P.nightsSplit(base, 7), null);
  assert.notStrictEqual(P.packageIdentity(base), P.packageIdentity(Object.assign({}, base, { dep: base.dep + 60 })), 'boshqa reys vaqti');
});

test('Pegas: kasrli jami summa, tarif (paket), 6+1, joy yo\'q, narx yo\'q, bolali', () => {
  const item = (o) => Object.assign({ PackageId: 1, Duration: 7, Price: 1510.26, CurrencyId: 37, HasExternalServices: false,
    HotelServices: [Object.assign({ HotelId: 5, IsMainHotel: true, CheckInDate: '2026-12-14T00:00:00', DurationInNights: 7, RoomCategoryId: 6, MealId: 3, Availability: 0 }, o.hs || {})],
    FlightServices: [{ Availability: o.fa == null ? 0 : o.fa, Segments: [{ DepartureAirportId: 1, ArrivalAirportId: 2, DepartureDateTime: '2026-12-14T05:40:00' }] }] }, o.item || {});
  const j = { Items: [item({}), item({ item: { PackageId: 2, Price: 1620.4 } }), item({ hs: { DurationInNights: 6 }, item: { PackageId: 3, Price: 1400.1 } }),
    item({ fa: 3, item: { PackageId: 4, Price: 1300 } }), item({ item: { PackageId: 5, Price: 0 } })],
    Reference: { IdToHotelIndex: { 5: { LocationId: 9 } }, IdToMealIndex: { 3: { Code: 'BB' } }, IdToAirportIndex: { 1: { Code: 'TAS' }, 2: { Code: 'MLE' } },
      IdToCurrencyIndex: { 37: { co: 'USD' } }, IdToPackageIndex: {}, LocationIdToRegionIdIndex: {}, soitni: { 5: 'Wish Heaven' } } };
  const rows = pegas.parseItems({ id: 'pegas' }, j);
  assert.strictEqual(rows.length, 5);
  assert.deepStrictEqual(rows.map(r => r.price), [1510.26, 1620.4, 1400.1, 1300, null]);
  assert.deepStrictEqual([rows[2].nights, rows[2].hotelNights], [7, 6], '6+1');
  assert.strictEqual(rows[3].seats, 'none');
  assert.strictEqual(new Set(rows.map(r => P.packageIdentity(r))).size, 5);
});

test('Asialuxe: package_total kasri bilan, reys bo\'yicha paket, joy holati o\'ylab topilmaydi, narx yo\'q', () => {
  const j = { direction: { name: 'Мале', channel: 'charter' }, flight: { offers: [] }, hotels: [
    { id: 1, name: 'Wish Heaven', currency: 'USD', nights: 7, flight: { result_id: 'F1' }, rooms: [{ name: 'Deluxe', board: 'BB', package_total: 2316.45, room_code: 'D', board_code: 'B', currency: 'USD' }] },
    { id: 1, name: 'Wish Heaven', currency: 'USD', nights: 7, flight: { result_id: 'F2' }, rooms: [{ name: 'Deluxe', board: 'BB', package_total: 2399.1, room_code: 'D', board_code: 'B', currency: 'USD' }] },
    { id: 2, name: 'No Price Inn', currency: 'USD', nights: 7, rooms: [{ name: 'Std', board: 'RO', package_total: 0, currency: 'USD' }] }
  ] };
  const rows = asialuxe.parseHotels({ id: 'asialuxe' }, j, { date: '2026-12-14', nights: 7 }, 'Мале');
  assert.deepStrictEqual(rows.map(r => r.price), [2316.45, 2399.1, null]);
  assert.notStrictEqual(P.packageIdentity(rows[0]), P.packageIdentity(rows[1]), 'boshqa reys — boshqa paket');
  assert.strictEqual(rows[0].avail, 'req');
});

// ---------- 2-bosqich: server (createLive) operator summasini o'zgartirmaydi ----------
async function serverOffers(rows) {
  const live = createLive({
    sendJson: () => {}, now: () => Date.parse('2026-12-08T10:00:00Z'), env: {}, refreshMs: 0,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: { tours: async () => ({ offers: rows }), hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  try { return await live.search('tours', { country: 'mv', date: '2026-12-14', nights: '7', adults: '2', window: '3' }); }
  finally { live.stop(); }
}

// ---------- 3-bosqich: brauzer (js/data.js -> js/price.js) ----------
function browser() {
  const store = {};
  const ctx = { console, Date, Math, JSON, Object, Array, String, Number, Set, Map, isFinite, parseInt, parseFloat, RegExp, Error };
  ctx.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['js/price.js', 'js/data.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
  return ctx;
}

test('3 bosqich: Wish Heaven — har kun o\'z narxi (12: 2349, 13: 2331, 14: 2316), boshqa kun/tarif/6+1 narxi qo\'yilmaydi', async () => {
  const res = await serverOffers(samo.parseRows({ id: 'kompas' }, WISH));
  assert.strictEqual(res.offers.length, 7, 'server hech bir paketni tashlamaydi');
  const srv = res.offers.find(o => o.checkIn === '2026-12-14' && o.tariff === '200');
  assert.strictEqual(srv.price, 2402.35, 'server summani o\'zgartirmaydi');
  const order = res.offers.map(o => o.price);
  assert.ok(order.indexOf(null) > order.indexOf(2402.35), 'narxsiz paket — sotiladiganlardan keyin, 0 deb saralanmaydi');

  const w = browser();
  const D = w.TB;
  D.registerOps([]);
  const q = { nights: 7, adults: 2, childAges: [], from: 'tas' };
  const days = ['2026-12-12', '2026-12-13', '2026-12-14'];
  // Sayt (app.js fetchLive) javobni kunlarga checkIn bo'yicha bo'ladi
  days.forEach(d => D.live.set('mv', q, d, { operators: res.operators, offers: res.offers.filter(o => o.checkIn === d) }));
  const offersOf = (d) => D.live.hotels(['mv'], q, d).flatMap(h => D.offersFor(h, q, d));
  const main = (d) => offersOf(d).find(o => o.tariff === '100' && !P.nightsSplit(o, 7));
  assert.deepStrictEqual(days.map(d => P.operatorAmount(main(d))), [
    { amount: 2349, currency: 'USD' }, { amount: 2331, currency: 'USD' }, { amount: 2316, currency: 'USD' }]);
  days.forEach(d => offersOf(d).forEach(o => assert.strictEqual(o.checkIn, d, 'boshqa kundagi paket ' + d + ' ga tushmaydi')));
  const d14 = offersOf('2026-12-14');
  assert.strictEqual(d14.length, 5, '14-dek: 5 ta alohida paket (tarif, 6+1, joyi yo\'q, narxi yo\'q birlashmaydi)');
  assert.strictEqual(new Set(d14.map(o => o.key)).size, 5);
  const split = d14.find(o => o.tariff === '300');
  assert.deepStrictEqual([P.operatorAmount(split).amount, P.nightsSplit(split, 7).hotel], [2209.9, 6], '6+1 — o\'z narxi va belgisi bilan');
  const sold = d14.find(o => o.seats === 'none');
  assert.deepStrictEqual(P.operatorAmount(sold), { amount: 2150, currency: 'USD' }, 'joyi yo\'q paketning narxi ko\'rinadi');
  const noPrice = d14.find(o => o.noPrice);
  assert.strictEqual(P.operatorAmount(noPrice), null, '"Narx mavjud emas"');
  assert.strictEqual(P.clientAmount(noPrice, 8), null);
});

test('Mijoz narxi: ustama bir marta, faqat mijoz narxida; operator narxi ustamasiz', () => {
  const o = { price: 2316, opPrice: null };
  assert.deepStrictEqual(P.operatorAmount(o), { amount: 2316, currency: 'USD' });
  assert.deepStrictEqual(P.clientAmount(o, 8), { amount: 2500, currency: 'USD' });       // 2316 × 1.08 = 2501.28 -> $5 ga: 2500
  assert.deepStrictEqual(P.clientAmount(o, 0), { amount: 2315, currency: 'USD' }, 'ustama 0 — faqat $5 ga yaxlitlash (avvalgidek)');
  const eur = { price: 2180, opPrice: 1987.45, opCurrency: 'EUR' };
  assert.deepStrictEqual(P.operatorAmount(eur), { amount: 2180, currency: 'USD' }, 'EUR operator ham USD ko\'rsatiladi');
  assert.deepStrictEqual(P.clientAmount(eur, 10), { amount: 2400, currency: 'USD' });   // 2180 × 1.1 = 2398 -> 2400, bir marta
});
