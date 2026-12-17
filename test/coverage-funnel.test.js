'use strict';
// Bu testlar ko'p sahifali / tungi reys mexanikasini tekshiradi (sukut: 1 sahifa, 1 so'rov). Shuning uchun shu yo'lni
// yoqamiz: LIVE_MAX_PAGES=6 (ko'p sahifa), LIVE_NIGHT_STREAM=1 (tungi reys oqimi).
process.env.LIVE_MAX_PAGES = '6';
process.env.LIVE_NIGHT_STREAM = '1';
// Paketlar to'liqligi, holatlar va hisob (funnel) — 2026-12-10.
// Bu testlar LOKAL namunalar bilan (soxta operator) — jonli operator kabineti bilan tasdiq emas.
// Kompas Langkavi summalari (PROMO 1 335 / BLOCK 1 395 USD) — tarixiy namuna, faqat testda.
const test = require('node:test');
process.env.LIVE_MAX_PAGES = '6';        // bu testlar sahifalash mexanikasini tekshiradi (sukut qiymat — 2)
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const P = require('../js/price.js');

const now = new Date();
// Testlar "dekabr" kunlarini (dec(15)..dec(29)) NISBIY ishlatadi — muhimi ular ertangidan keyin va 365 kun ichida bo'lsin
// (parseLiveQuery chegarasi). Kalendar dekabriga bog'lab qo'ysak, dekabr o'rtasida ishga tushganda sanalar 365 kundan oshib
// ketardi. Shuning uchun "19-dekabr"ni bugundan ~40 kun keyinga bog'laymiz; kunlar orasidagi masofa saqlanadi.
const decBase = new Date(now.getTime()); decBase.setUTCDate(decBase.getUTCDate() + 40);
const dec = (d) => { const x = new Date(decBase.getTime()); x.setUTCDate(x.getUTCDate() + (d - 19)); return x.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const fromYmd = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);

function row(x) {
  return `<tr class="price_info hotel_availability_${x.avail || 'Y'} checkIn-${ymd(x.checkIn)} nights-${x.nights || 7} hnights-${x.hnights || x.nights || 7} ` +
    `tourKey-${x.tourKey || 7} spoKey-${x.spo || 1} hotelKey-${x.hotelKey || 4401} roomKey-${x.roomKey || 31} mealKey-${x.mealKey || 9} adult-2 child-0">` +
    (x.dep ? `<td class="arrival sortie">${dmy(x.dep)} ${x.depTime || '10:30'}</td>` : '') +
    `<td class="tour">${x.tour || 'Тур'}</td><td class="link-hotel">${x.hotel || 'Malibest Resort 3*'} (${x.city || 'Лангкави'})</td>` +
    `<td>${x.nights || 7}</td><td>RO</td><td>${x.room || 'Roadside Twin / DBL'}</td>` +
    (x.price == null ? '<td class="td_price"></td>'
      : `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="2" data-converted-price-number="${Math.round(x.price)}">${Math.round(x.price)} USD</span></td>`) +
    `<td><span class="fr_place_r ${x.seat || 'Y'}"></span><span class="fr_place_l ${x.seat || 'Y'}"></span></td></tr>`;
}

// Soxta SAMO operator: CHECKIN_BEG..CHECKIN_END bo'yicha, narx bo'yicha saralangan, pageSize qatorli sahifalar (pager bilan).
// maxRange — operator shundan uzun kirish oralig'ini rad etadi (FUN&SUN: "Уменьшите интервал дат до 10").
// captchaFrom — shu sahifadan boshlab operator CAPTCHA formasini qaytaradi (Easybooking serverda, 2026-12-10: 2 sahifadan keyin)
function fakeSamo(rows, { pageSize = 3, maxRange = 0, reject = '', loginWall = false, country = 'Малайзия', captchaFrom = 0 } = {}) {
  const calls = [];
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  const notify = (text) => html(`samo.jQuery.notify({type: "error", text: "${text}", permanent: 0});samo.jQuery(samo.controls.resultset).ehtml(" ");`);
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) {
      if (loginWall) return html('<form id="loginForm"><input name="login"></form>');
      return html(`<select name="TOWNFROMINC"><option value="1">Ташкент</option></select><select name="STATEINC"><option value="8">${country}</option></select>`);
    }
    if (action === 'TOWNFROMINC') return html(`controls.STATEINC).addOptions( [{inc: '8', title: '${country}'}] )`);
    if (action === 'PRICES') {
      const beg = fromYmd(u.searchParams.get('CHECKIN_BEG')), end = fromYmd(u.searchParams.get('CHECKIN_END'));
      const page = +u.searchParams.get('PRICEPAGE');
      calls.push({ beg, end, page });
      if (reject) return notify(reject);
      if (captchaFrom && page >= captchaFrom) return html('<div class="captcha-wrapper"><form id="captchaForm"></form></div>');
      const days = Math.round((Date.parse(end) - Date.parse(beg)) / 86400000) + 1;
      if (maxRange && days > maxRange) return notify('Уменьшите интервал дат до ' + maxRange);
      const all = rows.filter(r => r.checkIn >= beg && r.checkIn <= end).sort((a, b) => (a.price || 1e9) - (b.price || 1e9));
      const pages = Math.max(1, Math.ceil(all.length / pageSize));
      const list = all.slice((page - 1) * pageSize, page * pageSize);
      if (!list.length) return html(' Нет данных. Уточните параметры поиска.');
      const pager = pages > 1 ? '<div class="pager">' + Array.from({ length: pages }, (_, i) => `<span class="page" data-page="${i + 1}">${i + 1}</span>`).join('') + '</div>' : '';
      return html('<table>' + list.map(row).join('') + '</table>' + pager);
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
const Q = (extra) => Object.assign({ country: 'my', from: 'tas', nights: 7, adults: 2, childAges: [], window: 0 }, extra);

// Kompas, Toshkent → Langkavi, 19-dek, 2 katta, 7 tun ("6+1": mehmonxonada 6 tun). 2026-12-10 jonli sinovida Kompas Malayziya
// qatorlarida reys sanasi = kirish sanasi edi (sortie 19 → checkIn 19), mehmonxona tunlari hnights=6.
const KOMPAS = [
  { dep: dec(19), checkIn: dec(19), hnights: 6, spo: 501, tour: 'LGK PROMO из Ташкента', price: 1335 },
  { dep: dec(19), checkIn: dec(19), hnights: 6, spo: 502, tour: 'LGK BLOCK из Ташкента', price: 1395 },
  { dep: dec(19), checkIn: dec(19), hotel: 'Aseania Resort 4*', hotelKey: 4402, spo: 501, price: 1180.75 },
  { dep: dec(19), checkIn: dec(19), hotel: 'Bayview Hotel 4*', hotelKey: 4403, city: 'Куала-Лумпур', spo: 601, price: 1210.5 },   // 2-kurort
  { dep: dec(19), checkIn: dec(19), hotel: 'Berjaya Langkawi 5*', hotelKey: 4404, spo: 501, price: 1999.99, seat: 'N' },          // joy yo'q
  { dep: dec(19), checkIn: dec(19), hotel: 'Meritus Pelangi 5*', hotelKey: 4405, spo: 501, price: 2450, tour: 'LGK GDS (GDS)' },  // 2-sahifa
  { dep: dec(19), checkIn: dec(19), hotel: 'No Price Inn 3*', hotelKey: 4406, spo: 501, price: null }                              // narxsiz
];

test('Kompas Langkavi 19-dek: 2-sahifa olinadi, PROMO/BLOCK alohida, 6+1, kasr, joyi yo\'q va narxsiz paket qoladi; hisob to\'g\'ri', async () => {
  const op = fakeSamo(KOMPAS, { pageSize: 3 });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, Q({ date: dec(19) }));
  // Operatorning keyingi sahifalari so'raladi (ekrandagi "Yana 50 ta" emas). 2–4 sahifalar parallel ketadi; 4-sahifa bo'sh —
  // 3-sahifa "keyingisi yo'q" degani uchun hisobga olinmaydi.
  assert.deepEqual(op.calls.map(c => c.page).slice(0, 3), [1, 2, 3]);
  assert.equal(res.offers.length, KOMPAS.length, 'operator qaytargan hamma mos paket keldi');
  const { timing, ...counts } = res.stats;
  assert.deepEqual(counts, { pages: 3, read: 7, parsed: 7, kept: 7, drop: {} });
  // Bosqich vaqtlari: sahifa/ro'yxatlar (meta), 1-sahifa, hamma sahifalar, tahlil, jami — hammasi son
  for (const k of ['metaMs', 'firstPageMs', 'pagesMs', 'parseMs', 'totalMs']) assert.ok(Number.isFinite(timing[k]) && timing[k] >= 0, k);
  assert.ok(timing.totalMs >= timing.metaMs && timing.pagesMs >= timing.firstPageMs);
  const malibest = res.offers.filter(o => o.hotel === 'Malibest Resort');
  assert.equal(malibest.length, 2, 'bitta xonadagi ikki tarif birlashmaydi');
  const promo = malibest.find(o => o.tariff === '501'), block = malibest.find(o => o.tariff === '502');
  assert.deepEqual(P.operatorAmount(promo), { amount: 1335, currency: 'USD' });
  assert.deepEqual(P.operatorAmount(block), { amount: 1395, currency: 'USD' });
  assert.notEqual(P.packageIdentity(promo), P.packageIdentity(block));
  assert.deepEqual(P.nightsSplit(promo, 7), { hotel: 6, extra: 1, total: 7 }, '"6+1"');
  assert.equal(res.offers.find(o => o.hotelKey === '4402').price, 1180.75, 'kasr saqlanadi');
  assert.ok(res.offers.some(o => o.city === 'Куала-Лумпур') && res.offers.some(o => o.city === 'Лангкави'), 'ikkinchi kurort ham');
  const sold = res.offers.find(o => o.hotelKey === '4404');
  assert.deepEqual([sold.seats, sold.price], ['none', 1999.99], 'joyi yo\'q paket narxi bilan');
  assert.equal(res.offers.find(o => o.hotelKey === '4405').gds, true, '2-sahifadagi GDS paket');
  assert.equal(res.offers.find(o => o.hotelKey === '4406').price, null, 'narx boshqa paketdan olinmaydi');
});

test('Uchish va check-in sanasi har xil (oraliq): jo\'nash bo\'yicha olinadi; filtrdan tushganlar sababi sanaladi', async () => {
  const rows = [
    { dep: dec(19), checkIn: dec(20), hnights: 6, spo: 501, price: 1335 },     // tungi reys: 19 jo'nab, 20 kiradi
    { dep: dec(17), checkIn: dec(18), hnights: 6, spo: 501, price: 1290 },     // 17 jo'naydi — oraliqdan tashqarida
    { dep: dec(19), checkIn: dec(19), nights: 9, spo: 501, price: 1500 }        // 9 tun — so'ralmagan
  ];
  const op = fakeSamo(rows, { pageSize: 10 });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas', search: op.SEARCH }, Q({ date: dec(18), dateTo: dec(20) }));
  assert.deepEqual(res.offers.map(o => [o.depDate, o.checkIn]), [[dec(19), dec(20)]]);
  assert.deepEqual(res.stats.drop, { date: 1, nights: 1 });
});

test('FUN&SUN: 14 kunlik oraliq — operator "interval 10 gacha" deydi; oraliq bo\'laklarga bo\'linadi, "paket yo\'q" deyilmaydi', async () => {
  const rows = [
    { dep: dec(16), checkIn: dec(16), spo: 1, price: 900 },
    { dep: dec(27), checkIn: dec(27), spo: 1, hotelKey: 4410, price: 950.4 }
  ];
  const op = fakeSamo(rows, { pageSize: 10, maxRange: 10, country: 'Вьетнам' });
  const samo = loadSamo(op.fetchImpl);
  const o = { id: 'fstravel', search: op.SEARCH };
  const res = await samo.search(o, Q({ country: 'vn', date: dec(15), dateTo: dec(28) }));
  assert.deepEqual(res.offers.map(x => x.depDate).sort(), [dec(16), dec(27)], 'ikkala bo\'lakdagi paketlar');
  assert.deepEqual(op.calls.map(c => [c.beg, c.end]), [[dec(15), dec(29)], [dec(15), dec(24)], [dec(25), dec(29)]]);
  // Keyingi qidiruv darhol bo'laklab so'raydi (rad javobi qayta olinmaydi)
  op.calls.length = 0;
  await samo.search(o, Q({ country: 'vn', date: dec(15), dateTo: dec(28) }));
  assert.deepEqual(op.calls.map(c => [c.beg, c.end]), [[dec(15), dec(24)], [dec(25), dec(29)]]);
  assert.deepEqual(samo.splitRange(dec(15), dec(29), 10), [[dec(15), dec(24)], [dec(25), dec(29)]]);
});

test('Operator rad etdi (boshqa xato xabari) — xato "rejected", "paket yo\'q" emas; "Нет данных" esa muvaffaqiyatli bo\'sh javob', async () => {
  const bad = fakeSamo([], { reject: 'Ошибка параметров' });
  const samoBad = loadSamo(bad.fetchImpl);
  await assert.rejects(samoBad.search({ id: 'x', search: bad.SEARCH }, Q({ date: dec(19) })), e => e.code === 'LIVE_SUPPLIER_REJECTED');
  const empty = fakeSamo([], {});
  const samoEmpty = loadSamo(empty.fetchImpl);
  const r = await samoEmpty.search({ id: 'y', search: empty.SEARCH }, Q({ date: dec(19) }));
  assert.deepEqual([r.offers.length, r.note], [0, 'empty']);
  assert.equal(samoEmpty.supplierRejection('samo.jQuery.notify({type: "error", text: "Уменьшите интервал дат до 10", permanent: 0})'), 'Уменьшите интервал дат до 10');
  assert.equal(samoEmpty.supplierRejection(' Нет данных. Уточните параметры поиска.'), null);
});

test('Ochiq sahifa o\'rniga kirish formasi (Centrum) — "login kerak", "javob bermadi" emas', async () => {
  const op = fakeSamo([], { loginWall: true });
  const samo = loadSamo(op.fetchImpl);
  await assert.rejects(samo.search({ id: 'centrum-test', search: op.SEARCH }, Q({ country: 'lk', date: dec(19) })), e => e.code === 'LIVE_AUTH_REQUIRED');
});

test('Keyingi sahifada CAPTCHA (Easybooking serverda): olingan sahifalar qoladi, natija "qisman — CAPTCHA", qayta so\'ralmaydi', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ dep: dec(19), checkIn: dec(19), hotel: 'Hotel ' + i + ' 4*', hotelKey: 5000 + i, spo: 1597153, price: 1415.38 + i }));
  const op = fakeSamo(rows, { pageSize: 3, captchaFrom: 3 });
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'easybooking-test', search: op.SEARCH }, Q({ country: 'my', date: dec(19) }));
  assert.equal(res.offers.length, 6, '1–2 sahifalar (6 paket) saqlanadi');
  assert.equal(res.incomplete, true);
  assert.equal(res.stoppedBy, 'verification_required');
  assert.equal(res.stats.pages, 2);
  assert.equal(res.offers.find(o => o.hotelKey === '5000').price, 1415.38, 'narx aynan');
  // 1-sahifa yolg'iz, keyin 2–4 bir to'plamda; 3-sahifa CAPTCHA — keyingi to'plam (5+) yuborilmaydi
  assert.ok(Math.max(...op.calls.map(c => c.page)) <= 4, 'CAPTCHA\'dan keyin yangi sahifa so\'ralmadi');
});

test('Keyingi sahifada CAPTCHA bo\'lsa — operator pauzaga oladi: keyingi qidiruvda so\'ralmaydi, jurnalda sababi bor', async () => {
  let calls = 0;
  const live = liveWith({
    a: async (q) => { calls++; return { offers: [{ opId: 'a', hotel: 'H', checkIn: q.date, nights: 7, price: 1415.38, avail: 'ok', seats: 'ok' }],
      note: '', incomplete: true, stoppedBy: 'verification_required', stats: { pages: 2, read: 1, parsed: 1, kept: 1, drop: {} } }; }
  });
  try {
    const params = { country: 'tr', date: dec(19), nights: '7', adults: '2', from: 'tas', window: '0' };
    const first = await live.search('tours', params);
    assert.equal(first.operators[0].count, 1, 'olingan paketlar beriladi');
    assert.equal(first.offers[0].price, 1415.38);
    const log = live.searchLog({ id: first.searchId })[0].operators[0];
    assert.deepEqual([log.outcome, log.incomplete, log.stoppedBy], ['ok', true, 'verification_required']);
    const test2 = await live.testOne('tours', 'a', params);
    assert.equal(calls, 1, 'CAPTCHA pauzasida operatorga qayta so\'rov ketmadi');
    assert.deepEqual([test2.paused, test2.sent], ['captcha', false]);
  } finally { live.stop(); }
});

// ---------- Server (createLive): bitta operator ishlamasa qolganlari natija beradi; holatlar alohida; qidiruv ID va jurnal ----------
const { createLive } = require('../server/live');
function liveWith(behaviour, opts = {}) {
  const ops = Object.keys(behaviour).map(id => ({ id, name: id, search: 'https://' + id + '.example/search_tour' }));
  return createLive({
    sendJson: () => {}, operators: ops, refreshMs: 0, siteWaitMs: opts.wait || 300, env: {},
    searches: { tours: (op, q) => behaviour[op.id](q), hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: { tourTickets: false }
  });
}
const err = (code) => async () => { throw Object.assign(new Error(code), { code }); };
const okOffers = (n) => async (q) => ({ offers: Array.from({ length: n }, (_, i) => ({ opId: 'a', hotel: 'H' + i, checkIn: q.date, nights: 7, price: 100 + i + 0.5, avail: 'ok', seats: i === 0 ? 'none' : 'ok' })),
  note: '', stats: { pages: 2, read: n + 1, parsed: n + 1, kept: n, drop: { nights: 1 } } });

test('Holatlar: paket bor / javob berdi-paket yo\'q / yo\'nalish yo\'q / vaqt tugadi / login kerak / CAPTCHA / rad etdi / javob bermadi; ID va jurnal', async () => {
  const live = liveWith({
    a: okOffers(3),
    b: async () => ({ offers: [], note: 'empty', stats: { pages: 1, read: 0, parsed: 0, kept: 0, drop: {} } }),
    c: async () => ({ offers: [], note: 'no_country' }),
    d: () => new Promise(() => {}),                   // javob bermaydi — kutilmaydi
    e: err('LIVE_AUTH_REQUIRED'),
    f: err('LIVE_VERIFICATION_REQUIRED'),
    g: err('LIVE_SUPPLIER_REJECTED'),
    h: err('ECONNRESET'),
    i: err('LIVE_UNSAFE_URL')                         // operator sayti boshqa tizimga yo'naltiradi (Aqua, 2026-12-10)
  });
  try {
    const t0 = Date.now();
    const data = await live.search('tours', { country: 'lk', date: dec(19), nights: '7', adults: '2', from: 'tas', window: '0' });
    assert.ok(Date.now() - t0 < 3000, 'javob bermagan operator boshqalarni kutdirmaydi');
    assert.match(data.searchId, /^[a-f0-9]{12}$/);
    const byId = Object.fromEntries(data.operators.map(s => [s.id, s]));
    assert.equal(byId.a.count, 3);
    assert.deepEqual(byId.a.stats, { pages: 2, read: 4, parsed: 4, kept: 3, drop: { nights: 1 }, returned: 3 });
    assert.equal(data.offers.filter(o => o.opId === 'a').length, 3, 'joyi yo\'q paket ham qaytadi');
    assert.equal(data.offers.find(o => o.hotel === 'H1').price, 101.5, 'narx aynan');
    const log = live.searchLog({ id: data.searchId })[0];
    const out = Object.fromEntries(log.operators.map(s => [s.id, s.outcome]));
    assert.deepEqual(out, { a: 'ok', b: 'empty', c: 'no_route', d: 'timeout', e: 'auth', f: 'manual', g: 'rejected', h: 'no_answer', i: 'blocked' });
    assert.deepEqual(log.sent, { kind: 'tours', country: 'lk', from: 'tas', date: dec(19), nights: 7, adults: 2, children: 0 });
    assert.equal(byId.e.error, 'auth_required');
    assert.doesNotMatch(JSON.stringify(log), /password|cookie|token/i, 'jurnalda maxfiy ma\'lumot yo\'q');
  } finally { live.stop(); }
});

test('Aqua (yangi platformaga ko\'chgan): so\'rov yuborilmaydi, holat "ruxsat kerak" va aniq sabab; boshqalar ishlaydi', async () => {
  let aquaCalls = 0;
  const live = createLive({
    sendJson: () => {}, refreshMs: 0, siteWaitMs: 300, env: {}, config: { tourTickets: false },
    operators: [{ id: 'aqua', name: 'aqua', search: 'https://aqua.example/search_tour', needsAuthorization: 'OPERATOR_MOVED_TO_NEW_PLATFORM' },
      { id: 'a', name: 'a', search: 'https://a.example/search_tour' }],
    searches: { tours: (op, q) => { if (op.id === 'aqua') aquaCalls++; return okOffers(2)(q); }, hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) }
  });
  try {
    const data = await live.search('tours', { country: 'tr', date: dec(19), nights: '7', adults: '2', from: 'tas', window: '0' });
    const aqua = data.operators.find(o => o.id === 'aqua');
    assert.equal(aquaCalls, 0, 'operatorga so\'rov ketmadi');
    assert.deepEqual([aqua.status, aqua.error, aqua.sent], ['error', 'authorization_required', false]);
    assert.equal(aqua.detail, undefined, 'sayt javobida tafsilot yo\'q');
    assert.equal(data.operators.find(o => o.id === 'a').count, 2, 'boshqa operator natija berdi');
    const log = live.searchLog({ id: data.searchId })[0].operators.find(o => o.id === 'aqua');
    assert.equal(log.outcome, 'auth');
    assert.deepEqual(log.detail, { code: 'OPERATOR_MOVED_TO_NEW_PLATFORM' }, 'jurnalda aniq sabab');
  } finally { live.stop(); }
});

test('PER_OP chegarasiga yetsa — "qisman natija" va kesilgani sanaladi', async () => {
  const prev = process.env.LIVE_PER_OPERATOR;
  process.env.LIVE_PER_OPERATOR = '100';
  delete require.cache[require.resolve('../server/live')];
  const { createLive: cl } = require('../server/live');
  const live = cl({ sendJson: () => {}, operators: [{ id: 'a', name: 'a', search: 'https://a.example/search_tour' }], refreshMs: 0, env: {}, config: { tourTickets: false },
    searches: { tours: okOffers(150), hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) } });
  try {
    const data = await live.search('tours', { country: 'tr', date: dec(19), nights: '7', adults: '2', from: 'tas', window: '0' });
    assert.equal(data.operators[0].count, 100);
    assert.equal(data.operators[0].incomplete, true);
    assert.equal(data.operators[0].stats.cut, 50);
  } finally {
    live.stop();
    if (prev === undefined) delete process.env.LIVE_PER_OPERATOR; else process.env.LIVE_PER_OPERATOR = prev;
    delete require.cache[require.resolve('../server/live')];
  }
});

// ---------- Asialuxe: davlatdagi shaharlar kesilsa natija "qisman" ----------
test('Asialuxe: Malayziya — Kuala-Lumpur va Langkavi ikkalasi so\'raladi; 4 tadan ortiq shahar bo\'lsa qolgani "skipped"', async () => {
  const asialuxe = require('../server/live/asialuxe');
  const mk = (cities) => async (url) => {
    const u = String(url);
    const json = (x) => new Response(JSON.stringify(x), { status: 200 });
    if (u.endsWith('/v1/user/b2b-sign-in')) return json({ data: { token: 't' } });
    if (u.includes('/v2/location/airports')) return json({ from: [{ cities: [{ code: 'TAS', to: [{ country: 'MY', cities }] }] }] });
    if (u.includes('/v2/tour/directions')) return json({ directions: [] });
    throw new Error('unexpected ' + u);
  };
  const two = [{ code: 'KUL', name: 'Куала-Лумпур', location_id: 1 }, { code: 'LGK', name: 'Лангкави', location_id: 2 }];
  asialuxe.resetAuth();
  const r1 = await asialuxe.citiesFor({ id: 'asialuxe-t1', creds: { login: 'x', password: 'y' } }, 'TAS', 'MY', undefined, mk(two));
  assert.deepEqual(r1.cities.map(c => c.code), ['KUL', 'LGK']);
  assert.deepEqual(r1.skipped, []);
  const six = two.concat([{ code: 'PEN', location_id: 3 }, { code: 'BKI', location_id: 4 }, { code: 'KCH', location_id: 5 }, { code: 'JHB', location_id: 6 }]);
  asialuxe.resetAuth();
  const r2 = await asialuxe.citiesFor({ id: 'asialuxe-t2', creds: { login: 'x', password: 'y' } }, 'TAS', 'MY', undefined, mk(six));
  assert.equal(r2.cities.length, 4);
  assert.deepEqual(r2.skipped, ['KCH', 'JHB'], 'so\'ralmagan shaharlar aytiladi (natija qisman)');
});

test('Pegas: operator "yana paketlar bor" (MoreItemsAvailable) desa — natija qisman; aks holda to\'liq', async () => {
  const pegas = require('../server/live/pegas');
  const mk = (more) => async (url, opts) => {
    const u = String(url);
    const json = (x, h) => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status: 200, headers: h });
    if (u.endsWith('/Account/Login') && (!opts || !opts.method)) return json('<input id="RequestVerificationToken" value="tk">');
    if (u.endsWith('/Account/Login')) return json({ IsSucceeded: true }, { 'set-cookie': 's=1' });
    if (u.endsWith('/GetInitialOptions')) return json({ IsSucceeded: true, so: { di: [{ dli: 1, dci: 2, rli: 1 }], re: { soitni: { 1: 'Ташкент', 2: 'ОАЭ' } } } });
    if (u.endsWith('/PackageSearch/Search')) return json({ IsSucceeded: true, MoreItemsAvailable: more, Items: [{ PackageId: 9, Duration: 7, Price: 1034.59, CurrencyId: 37,
      HotelServices: [{ HotelId: 5, CheckInDate: dec(20) + 'T00:00:00', DurationInNights: 7, RoomCategoryId: 6, MealId: 3, Availability: 0 }],
      FlightServices: [{ Availability: 0, Segments: [{ DepartureAirportId: 1, ArrivalAirportId: 2, DepartureDateTime: dec(20) + 'T08:00:00' }] }] }],
      Reference: { soitni: { 5: 'Red Castle' }, IdToCurrencyIndex: { 37: { co: 'USD' } } } });
    throw new Error('unexpected ' + u);
  };
  for (const more of [true, false]) {
    pegas.resetAuth();
    const r = await pegas.search({ id: 'pegas-t' + more, search: 'https://pegas.example/PackageSearch', creds: { login: 'x', password: 'y' } },
      Q({ country: 'ae', date: dec(20) }), { fetchImpl: mk(more) });
    assert.equal(r.offers[0].price, 1034.59);
    assert.equal(r.incomplete, more);
  }
});

test('Sayt: joyi qolmagan paketlar sukutda ko\'rinadi (bron tugmasi o\'chiq), filtr bilan yashiriladi', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
  assert.match(src, /\n\s+showSold: true,/);
  assert.match(src, /if \(!state\.showSold && !bookable\(o\)\) return false;/);
  assert.match(src, /bookLabel: bookable\(o\) \? actionLabel\(o\) : o\.noPrice \? t\('no_price'\) : t\('stop_btn'\)/);
});
