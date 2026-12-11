'use strict';
// Qamrov (2026-12-11): tungi reys (reys sanasi < kirish sanasi) va operator davlatni bir nechta yozuvga bo'lgan holatlar.
// LOKAL namunalar (soxta SAMO operator) — jonli tasdiq emas: Kompas Malayziya 2026-12-10 jonli sinovida reys sanasi = kirish
// sanasi edi (test/coverage-funnel.test.js), bunda tungi reys oqimi ishga tushmaydi. Sonlar o'ylab topilgan.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.LIVE_MAX_PAGES = '6';        // bu testlar sahifalash mexanikasini tekshiradi (sukut qiymat — 2)
const P = require('../js/price.js');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const fromYmd = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
const D = (n) => iso(20 + n);        // tanlangan jo'nash kuni D(0)

function row(x) {
  const hn = x.hnights || x.nights || 7;
  return `<tr class="price_info hotel_availability_${x.avail || 'Y'} checkIn-${ymd(x.checkIn)} nights-${x.nights || 7} hnights-${hn} ` +
    `tourKey-${x.tourKey || 7} spoKey-${x.spo || 1} hotelKey-${x.hotelKey || 100} roomKey-${x.roomKey || 31} mealKey-${x.mealKey || 9} adult-2 child-0">` +
    `<td class="arrival sortie">${dmy(x.dep)} ${x.depTime || '10:00'}</td><td class="tour">${x.tour || 'TOUR'}</td>` +
    `<td class="link-hotel">${x.hotel} ${x.stars || 4}* (${x.town})</td><td>${x.nights || 7}</td><td>${x.meal || 'BB'}</td><td>${x.room || 'Standard DBL'}</td>` +
    `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="${x.cur || 2}" data-converted-price-number="${x.conv || Math.round(x.price)}"></span></td>` +
    `<td><span class="fr_place_r ${x.seat || 'Y'}"></span><span class="fr_place_l ${x.seat || 'Y'}"></span></td></tr>`;
}

// Soxta SAMO operator. states: [{ inc, title, towns: [{ key, name }] }], rows: [{ state, townKey, ... }]; sahifada PAGE qator.
// SAMO filtri — mehmonxonaga KIRISH sanasi (CHECKIN_BEG..END), TOWNS (kurort kodlari), narx bo'yicha arzonidan.
function fakeSamo({ states, rows, PAGE = 100, hang = false }) {
  const calls = [];
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url, opts) {
    if (hang) return new Promise((resolve, reject) => { if (opts && opts.signal) opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select><select name="STATEINC">' +
      states.map(s => `<option value="${s.inc}">${s.title}</option>`).join('') + '</select>');
    if (action === 'TOWNFROMINC') return html('controls.STATEINC).addOptions( [' + states.map(s => `{inc: '${s.inc}', title: '${s.title}'}`).join(', ') + '] )');
    if (action === 'STATEINC') {
      const st = states.find(s => s.inc === u.searchParams.get('STATEINC'));
      const towns = (st.towns || []).map(t => `<label><input type="checkbox" value="${t.key}"/> ${t.name}</label>`).join('');
      return html('samo.hotelDynamic = [];\ncontrols.TOWNS).x(\'' + towns + '\')\ncontrols.END');
    }
    if (action === 'PRICES') {
      const beg = fromYmd(u.searchParams.get('CHECKIN_BEG')), end = fromYmd(u.searchParams.get('CHECKIN_END'));
      const p = +u.searchParams.get('PRICEPAGE');
      const state = u.searchParams.get('STATEINC');
      const towns = u.searchParams.get('TOWNS') ? u.searchParams.get('TOWNS').split(',') : null;
      calls.push({ state, beg, end, p, towns });
      const all = rows.filter(r => r.state === state && r.checkIn >= beg && r.checkIn <= end && (!towns || towns.includes(r.townKey)))
        .sort((a, b) => a.price - b.price);
      const slice = all.slice((p - 1) * PAGE, p * PAGE);
      const pager = all.length > p * PAGE ? `<div class="pager"><span class="page" data-page="${p + 1}">${p + 1}</span></div>` : '';
      return html('<table>' + slice.map(row).join('') + '</table>' + pager);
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
const q = (country, extra) => Object.assign({ country, from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 0 }, extra || {});
const fill = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// ---------- Tungi reys: jo'nash D(0) kechasi, mehmonxonaga D(1) kiradi ----------
const MY = { inc: '8', title: 'Малайзия', towns: [{ key: '81', name: 'Лангкави' }, { key: '82', name: 'Куала-Лумпур' }] };
const myRows = [
  // D(0) da jo'naydigan (kirish D(1)): Langkavi va Kuala-Lumpur, bitta mehmonxonada ikki haqiqiy tarif (PROMO va BLOCK)
  { state: '8', townKey: '81', town: 'Лангкави', hotel: 'Malibest Resort', hotelKey: 501, dep: D(0), depTime: '23:40', checkIn: D(1), hnights: 6, spo: 11, tour: 'LGK PROMO', price: 1335 },
  { state: '8', townKey: '81', town: 'Лангкави', hotel: 'Malibest Resort', hotelKey: 501, dep: D(0), depTime: '23:40', checkIn: D(1), hnights: 6, spo: 12, tour: 'LGK BLOCK', price: 1395 },
  { state: '8', townKey: '82', town: 'Куала-Лумпур', hotel: 'KL Tower Inn', hotelKey: 502, dep: D(0), depTime: '23:40', checkIn: D(1), hnights: 6, spo: 13, tour: 'KUL PROMO', price: 1180.5 },
  // Bir kun oldin jo'nagan (kirish D(0)) — "Yaqin sanalar", asosiy natija emas
  { state: '8', townKey: '81', town: 'Лангкави', hotel: 'Malibest Resort', hotelKey: 501, dep: D(-1), depTime: '23:40', checkIn: D(0), hnights: 6, spo: 11, tour: 'LGK PROMO', price: 1290 },
  // D(1) kunduzi jo'naydigan (kirish D(1)) — boshqa kunning qidiruvi, olinmaydi
  { state: '8', townKey: '82', town: 'Куала-Лумпур', hotel: 'KL Day Hotel', hotelKey: 503, dep: D(1), depTime: '09:00', checkIn: D(1), spo: 14, tour: 'KUL GDS', price: 999 }
];

test('tungi reys (Malayziya): tanlangan kunga jo\'naydigan paketlar keladi — oldin kirish = shu kun so\'ralib, 0 ta edi', async () => {
  const op = fakeSamo({ states: [MY], rows: myRows });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, q('my'));
  const main = res.offers.filter(o => P.inDepartureRange(o, D(0)));
  assert.deepEqual(main.map(o => o.price).sort((a, b) => a - b), [1180.5, 1335, 1395], 'Langkavi PROMO/BLOCK va Kuala-Lumpur');
  assert.deepEqual(op.calls.map(c => [c.beg, c.end]), [[D(0), D(0)], [D(1), D(1)]], 'avval kirish = D(0), so\'ng tungi reys uchun kirish = D(1)');
  assert.ok(res.offers.some(o => o.depDate === D(-1)), 'bir kun oldin jo\'nagani "Yaqin sanalar" uchun qoladi');
  assert.ok(!res.offers.some(o => o.depDate === D(1)), 'ertasi kunduzgi reys bu kunning natijasiga kirmaydi');
  // Ikki haqiqiy tarif birlashmaydi; "6+1" saqlanadi
  const malibest = main.filter(o => o.hotel === 'Malibest Resort');
  assert.equal(malibest.length, 2);
  assert.notEqual(P.packageIdentity(malibest[0]), P.packageIdentity(malibest[1]));
  assert.deepEqual(P.nightsSplit(malibest[0], 7), { hotel: 6, extra: 1, total: 7 });
  // Hisob: ikkala oqim alohida; B dan faqat D(0) da jo'naydiganlari olindi, ertasi kunduzgi reys "date" bilan tushdi
  assert.deepEqual(res.stats.streams.map(s => [s.name, s.read]), [['checkIn=d', 1], ['checkIn=d+1', 4]]);
  assert.equal(res.stats.streams[1].departingD, 3);
  assert.equal(res.stats.kept, 4, '3 ta asosiy + 1 ta yaqin sana');
  assert.equal(res.stats.drop.date, 1, 'ertasi kungi kunduzgi reys');
});

test('kunduzgi reys (Turkiya/BAA nazorati): so\'rovlar avvalgidek faqat kirish = shu kun, natija o\'zgarmaydi', async () => {
  const TR = { inc: '3', title: 'Турция', towns: [] };
  const rows = fill(250, i => ({ state: '3', townKey: '31', town: i % 2 ? 'Кемер' : 'Аланья', hotel: 'Hotel ' + i, hotelKey: 1000 + i, dep: D(0), depTime: '07:30', checkIn: D(0), spo: 1, price: 500 + i }))
    .concat(fill(40, i => ({ state: '3', townKey: '31', town: 'Кемер', hotel: 'Next ' + i, hotelKey: 3000 + i, dep: D(1), depTime: '07:30', checkIn: D(1), spo: 1, price: 400 + i })));
  const op = fakeSamo({ states: [TR], rows });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'easybooking', search: op.SEARCH }, q('tr'));
  assert.ok(op.calls.every(c => c.beg === D(0) && c.end === D(0)), 'faqat kirish = D(0) — tungi reys oqimi so\'ralmaydi');
  // Avvalgi kod bilan bir xil: 1-sahifa yolg'iz, keyin 3 talik to'plam (2, 3, 4; 4-sahifa bo'sh — sahifalagich 3 da tugagan)
  assert.deepEqual(op.calls.map(c => c.p), [1, 2, 3, 4]);
  assert.equal(res.offers.length, 250, 'shu kunning hamma 250 paketi (3 sahifa)');
  assert.equal(res.more, false);
  assert.equal(res.stats.streams, undefined, 'tungi reys oqimi ishlamadi');
});

test('paket faqat 2-sahifada: olinadi; 6 sahifadan keyingisi — "Yana yuklash" bilan (more), hammasi deb ko\'rsatilmaydi', async () => {
  const VN = { inc: '9', title: 'Вьетнам', towns: [] };
  const rows = fill(750, i => ({ state: '9', townKey: '91', town: 'Нячанг', hotel: 'NT ' + i, hotelKey: 2000 + i, dep: D(0), depTime: '23:55', checkIn: D(1), spo: 1, price: 600 + i }));
  const op = fakeSamo({ states: [VN], rows });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'vietratour', search: op.SEARCH }, q('vn'));
  assert.ok(res.offers.some(o => o.hotel === 'NT 150'), '2-sahifadagi paket (151-o\'rin) bor');
  assert.equal(res.offers.length, 600, '6 sahifa × 100');
  assert.ok(!res.offers.some(o => o.hotel === 'NT 650'), '7-sahifa birinchi qidiruvda olinmaydi');
  assert.equal(res.more, true, 'operatorda davomi bor — "Qisman natija" / "Yana yuklash"');
  // "Yana yuklash": reja bo'yicha faqat tungi reys oqimi davom etadi
  const before = op.calls.length;
  const more = await samo.search({ id: 'vietratour', search: op.SEARCH }, q('vn', { op: 'vietratour', page: res.next }));
  assert.ok(more.offers.some(o => o.hotel === 'NT 650'), '7-sahifadagi paket yana yuklashda keladi');
  assert.ok(op.calls.slice(before).every(c => c.beg === D(1)), 'kirish = D(0) oqimi (foydasiz) qayta so\'ralmaydi');
});

test('sukut bo\'yicha operatordan faqat 2 sahifa olinadi, davomi "Yana yuklash" bilan', async () => {
  const TR = { inc: '3', title: 'Турция', towns: [] };
  const rows = fill(450, i => ({ state: '3', townKey: '31', town: 'Кемер', hotel: 'H ' + i, hotelKey: 5000 + i, dep: D(0), depTime: '07:30', checkIn: D(0), spo: 1, price: 500 + i }));
  const op = fakeSamo({ states: [TR], rows });
  delete process.env.LIVE_MAX_PAGES;
  const samo = loadSamo(op.fetchImpl);
  process.env.LIVE_MAX_PAGES = '6';
  const res = await samo.search({ id: 'easybooking', search: op.SEARCH }, q('tr'));
  assert.deepEqual(op.calls.map(c => c.p), [1, 2]);
  assert.equal(res.offers.length, 200);
  assert.equal(res.more, true);
});

test('bir davlatda ikki kurort va operator davlatni ikki yozuvga bo\'lgan: hammasi so\'raladi, faqat birinchisi emas', async () => {
  const states = [
    { inc: '8', title: 'Малайзия', towns: MY.towns },
    { inc: '18', title: 'Малайзия (Лангкави)', towns: [{ key: '181', name: 'Лангкави' }] },
    { inc: '6', title: 'Мальдивы', towns: [] }
  ];
  const rows = myRows.concat([
    { state: '18', townKey: '181', town: 'Лангкави', hotel: 'Pelangi Beach', hotelKey: 601, dep: D(0), depTime: '22:10', checkIn: D(1), hnights: 6, spo: 21, tour: 'LGK CHARTER', price: 1450 },
    { state: '6', townKey: '61', town: 'Мале', hotel: 'Maldives Inn', hotelKey: 701, dep: D(0), depTime: '22:10', checkIn: D(1), spo: 31, price: 2000 }
  ]);
  const op = fakeSamo({ states, rows });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, q('my'));
  assert.deepEqual(res.stats.states, ['Малайзия', 'Малайзия (Лангкави)']);
  const main = res.offers.filter(o => P.inDepartureRange(o, D(0)));
  assert.deepEqual([...new Set(main.map(o => o.city))].sort(), ['Куала-Лумпур', 'Лангкави']);
  assert.ok(main.some(o => o.hotel === 'Pelangi Beach'), 'ikkinchi yozuvdagi paket');
  assert.ok(!res.offers.some(o => o.hotel === 'Maldives Inn'), 'boshqa davlat olinmaydi');
  // Kurort tanlansa — faqat o'sha (operatorning TOWNS filtri bilan)
  const lgk = await samo.search({ id: 'kompas', search: op.SEARCH }, q('my', { city: 'langkawi' }));
  assert.ok(lgk.offers.length > 0 && lgk.offers.every(o => o.city === 'Лангкави'));
});

test('operator davlatni bilmaydi / jo\'nash shahri yo\'q — "yo\'nalish moslanmagan" (bo\'sh javobdan alohida)', async () => {
  const op = fakeSamo({ states: [{ inc: '6', title: 'Мальдивы', towns: [] }], rows: [] });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, q('lk'));
  assert.equal(res.note, 'no_country');
  const empty = await samo.search({ id: 'kompas', search: op.SEARCH }, q('mv'));
  assert.equal(empty.note, 'empty', 'yo\'nalish bor, paket yo\'q — muvaffaqiyatli bo\'sh javob');
});


test('Asialuxe: mehmonxonaning hamma xonalari alohida paket (oldin faqat birinchisi); boshqa xonaga mehmonxona narxi qo\'yilmaydi', () => {
  const asialuxe = require('../server/live/asialuxe');
  const j = { direction: { name: 'Лангкави', channel: 'charter' }, flight: { offers: [] }, hotels: [
    { id: 7, name: 'Pelangi Beach', currency: 'USD', total: 1450, nights: 7, flight: { result_id: 'F1' }, rooms: [
      { name: 'Deluxe', board: 'BB', package_total: 1450.4, room_code: 'D', board_code: 'BB', currency: 'USD' },
      { name: 'Deluxe', board: 'HB', package_total: 1612, room_code: 'D', board_code: 'HB', currency: 'USD' },
      { name: 'Suite', board: 'BB', room_code: 'S', board_code: 'BB', currency: 'USD' }
    ] }
  ] };
  const rows = asialuxe.parseHotels({ id: 'asialuxe' }, j, { date: D(0), nights: 7 }, 'Лангкави');
  assert.deepEqual(rows.map(r => [r.room, r.meal, r.price]), [['Deluxe', 'BB', 1450.4], ['Deluxe', 'HB', 1612], ['Suite', 'BB', null]]);
  assert.equal(new Set(rows.map(r => P.packageIdentity(r))).size, 3);
});

// ---------- Sekin operator: tayyor natijalar kutilmaydi; u "pending", keyin alohida yuklanadi (ikkinchi so'rovsiz) ----------
test('sekin operator boshqalarning tayyor natijasini ushlab turmaydi; keyin alohida yuklanadi, operatorga qayta so\'rov ketmaydi', async () => {
  const { createLive } = require('../server/live');
  let slowCalls = 0;
  const ops = [{ id: 'fast', name: 'Fast', search: 'https://fast.example/search_tour' }, { id: 'slow', name: 'Slow', search: 'https://slow.example/search_tour' }];
  const sent = [];
  const live = createLive({
    sendJson: (res, status, body) => sent.push({ status, body }), operators: ops, refreshMs: 0, siteWaitMs: 20000,
    env: { LIVE_FIRST_WAIT_MS: '3000' }, config: { tourTickets: false },
    searches: {
      tours: async (op, q) => {
        if (op.id === 'fast') return { offers: [{ opId: 'fast', hotel: 'Fast Hotel', checkIn: q.date, nights: 7, price: 700.5, avail: 'ok' }], note: '' };
        slowCalls++;
        await new Promise(r => setTimeout(r, 5000));
        return { offers: [{ opId: 'slow', hotel: 'Slow Hotel', checkIn: q.date, nights: 7, price: 810, avail: 'ok' }], note: '' };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    }
  });
  const call = async (qs) => {
    const url = new URL('http://x/api/live/tours?' + qs);
    await live.handle({ method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.9' } }, { setHeader() {} }, url.pathname, url);
    return sent[sent.length - 1].body;
  };
  try {
    const base = 'country=my&date=' + D(0) + '&nights=7&adults=2&from=tas&window=0';
    const t0 = Date.now();
    const first = await call(base);
    const waited = Date.now() - t0;
    assert.ok(waited >= 2900 && waited < 4900, 'tayyor natija ~3 s da (sekin operator 5 s)');
    const st = Object.fromEntries(first.operators.map(o => [o.id, o.status]));
    assert.deepEqual(st, { fast: 'ok', slow: 'pending' });
    assert.deepEqual(first.offers.map(o => o.hotel), ['Fast Hotel']);
    // Sayt kutilayotgan operatorni alohida so'raydi: ketayotgan qidiruvga qo'shiladi
    const late = await call(base + '&op=slow&page=1');
    assert.deepEqual(late.offers.map(o => o.hotel), ['Slow Hotel']);
    assert.equal(slowCalls, 1, 'operatorga ikkinchi so\'rov ketmadi');
    // Kesh yozuvi va jurnal ham to'ldirildi; bot/agentlar to'liq natijani oladi
    const again = await call(base);
    assert.deepEqual(again.operators.map(o => o.status).sort(), ['ok', 'ok']);
    const log = live.searchLog({ id: first.searchId })[0];
    assert.deepEqual(log.operators.map(o => o.outcome).sort(), ['ok', 'ok']);
    const bot = await live.search('tours', { country: 'my', date: D(0), nights: '7', adults: '2', from: 'tas', window: '0' });
    assert.equal(bot.offers.length, 2);
  } finally { live.stop(); }
});

test('sayt: bir javobda bir xil belgili, lekin boshqa narxli ikki qator — ikkalasi ko\'rinadi; aynan takror — bittasi', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const context = { window: {}, Date, Math, JSON, Object, String, Number, Array, Set, Map, localStorage: { getItem: () => null, setItem: () => {} } };
  context.window.TB_PRICE = P;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8'), context);
  const TB = context.window.TB;
  const q = { nights: 7, adults: 2, childAges: [], from: 'tas' };
  const base = { opId: 'kompas', hotel: 'NEST By Hawks Hotels', city: 'Дубай', checkIn: D(0), depDate: D(0), nights: 7, room: 'DBL', roomKey: '31', meal: 'BB', mealKey: '9', tariff: '501', tour: 'DXB', avail: 'ok', seats: 'ok' };
  const e = TB.live.set('ae', q, D(0), { operators: [{ id: 'kompas', status: 'ok', count: 3 }], searchId: 'abc123def456', offers: [
    Object.assign({}, base, { hotelKey: '9001', price: 2394 }),
    Object.assign({}, base, { hotelKey: '9002', price: 2418 }),          // operatorda ikkinchi yozuv, boshqa narx
    Object.assign({}, base, { hotelKey: '9001', price: 2394 })           // aynan takror
  ] });
  const offers = Object.values(e.offers)[0];
  assert.deepEqual(Array.from(offers, o => o.price).sort(), [2394, 2418]);
  assert.equal(new Set(offers.map(o => o.key)).size, 2);
  assert.deepEqual(Array.from(e.searchIds), ['abc123def456']);
});

test('Asialuxe: "Yana yuklash" chegaradan tashqaridagi shaharlarni ham olib keladi (navbat bilan, cheksiz emas)', async () => {
  const asialuxe = require('../server/live/asialuxe');
  const codes = ['CXR', 'PQC', 'DAD', 'SGN', 'HAN', 'VCA'];
  const cities = codes.map((code, i) => ({ code, name: code, location_id: i + 1 }));
  const asked = [];
  const json = (x) => new Response(JSON.stringify(x), { status: 200 });
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (u.endsWith('/v1/user/b2b-sign-in')) return json({ data: { token: 't' } });
    if (u.includes('/v2/location/airports')) return json({ from: [{ cities: [{ code: 'TAS', to: [{ country: 'VN', cities }] }] }] });
    if (u.includes('/v2/tour/directions')) return json({ directions: [] });
    if (u.includes('/v2/tour/list')) {
      const b = JSON.parse(opts.body);
      asked.push(b.arrive + ':' + b.page);
      // CXR da 2 sahifa, qolganlarida 1 sahifa
      const more = b.arrive === 'CXR' && b.page === 1;
      return json({ hotels: [{ id: b.arrive + b.page, name: 'Hotel ' + b.arrive + ' p' + b.page, currency: 'USD', nights: 7,
        rooms: [{ name: 'Std', board: 'BB', package_total: 900 + b.page, room_code: 'S', board_code: 'BB', currency: 'USD' }] }],
        pagination: { page: b.page, has_more: more } });
    }
    throw new Error('unexpected ' + u);
  };
  asialuxe.resetAuth();
  const op = { id: 'asialuxe-cursor', creds: { login: 'x', password: 'y' } };
  const q = { country: 'vn', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [] };
  const p1 = await asialuxe.search(op, q, { fetchImpl });
  assert.deepEqual(asked.sort(), ['CXR:1', 'DAD:1', 'PQC:1', 'SGN:1']);
  assert.equal(p1.more, true, 'so\'ralmagan shaharlar bor — davomi bor');
  assert.equal(p1.incomplete, true);
  asked.length = 0;
  const p2 = await asialuxe.search(op, Object.assign({}, q, { page: p1.next }), { fetchImpl });
  assert.deepEqual(asked.sort(), ['CXR:2', 'HAN:1', 'VCA:1'], 'CXR keyingi sahifasi + qolgan shaharlar');
  assert.ok(p2.offers.some(o => o.hotel === 'Hotel HAN p1') && p2.offers.some(o => o.hotel === 'Hotel CXR p2'));
  assert.ok(!p2.more, 'hammasi olindi — yana yuklash tugadi');
});

test('Aqua (yangi portalga ko\'chgan) qidiruvga yuborilmaydi; .env ro\'yxatida qolsa ham server ishga tushadi', () => {
  const { createLive } = require('../server/live');
  const base = { sendJson: () => {}, refreshMs: 0, config: { tourTickets: false } };
  const a = createLive(Object.assign({}, base, { env: {} }));
  const b = createLive(Object.assign({}, base, { env: { LIVE_ENABLED_OPERATORS: 'kompas,aqua' } }));
  try {
    assert.ok(!a.OPERATORS.some(o => o.id === 'aqua'));
    assert.deepEqual(b.OPERATORS.map(o => o.id), ['kompas']);
  } finally { a.stop(); b.stop(); }
});
