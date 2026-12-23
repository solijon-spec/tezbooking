'use strict';
// 2026-12-23 auditi: Asialuxe paketlarida mehmonxonaga kirish sanasi yo'q edi ("kirish -"), Centrum / Selfie / Prestige esa
// har qidiruvda 40 s da uzilardi. Bu testlar ikkala tuzatishni ushlab turadi.
const test = require('node:test');
const assert = require('node:assert/strict');
const asialuxe = require('../server/live/asialuxe');
const samo = require('../server/live/samo');
const live = require('../server/live');

const seg = (date, time, from, to, extra) => Object.assign({ departure_date: date, departure_time: time, departure: from, arrival: to }, extra || {});
const pkg = (segments, hotel) => ({ direction: { name: 'Фукуок', channel: 'charter' }, flight: { offers: [] }, hotels: [Object.assign({
  id: 1, name: 'Pepper Farm', currency: 'USD', nights: 7, flight: { result_id: 'F1', segments },
  rooms: [{ name: 'Bungalow', board: 'RO', package_total: 2228, currency: 'USD' }] }, hotel || {})] });
const parse = (j) => asialuxe.parseHotels({ id: 'asialuxe' }, j, { date: '2027-02-11', nights: 7 }, 'Фукуок')[0];

test('Asialuxe kirish sanasi: qo\'nish sanasi (arrival_date) bor bo\'lsa — o\'sha', () => {
  const o = parse(pkg([seg('2027-02-11', '13:10', 'TAS', 'ALA'), seg('2027-02-11', '23:30', 'ALA', 'PQC', { arrival_date: '2027-02-12' }),
    seg('2027-02-18', '09:00', 'PQC', 'TAS', { is_return: true })], { nights: 6 }));
  assert.equal(o.checkIn, '2027-02-12');
  assert.equal(o.depDate, '2027-02-11');
});

test('Asialuxe kirish sanasi: tungi reys (mehmonxona tunlari safardan 1 kam) — ertasi kun', () => {
  const o = parse(pkg([seg('2027-02-11', '23:35', 'TAS', 'PQC'), seg('2027-02-18', '09:00', 'PQC', 'TAS', { is_return: true })], { nights: 6 }));
  assert.deepEqual([o.checkIn, o.nights, o.hotelNights], ['2027-02-12', 7, 6]);
});

test('Asialuxe kirish sanasi: kunduzgi reys, tunlar teng — jo\'nash kuni; operator yozgan sana ustun', () => {
  assert.equal(parse(pkg([seg('2027-02-11', '07:10', 'TAS', 'DXB'), seg('2027-02-18', '12:00', 'DXB', 'TAS', { is_return: true })])).checkIn, '2027-02-11');
  const given = pkg([seg('2027-02-11', '07:10', 'TAS', 'DXB'), seg('2027-02-18', '12:00', 'DXB', 'TAS', { is_return: true })]);
  given.hotels[0].rooms[0].check_in = '2027-02-12';
  assert.equal(parse(given).checkIn, '2027-02-12');
});

test('Asialuxe kirish sanasi: qaytish segmenti yo\'q va qo\'nish noma\'lum — o\'ylab topilmaydi', () => {
  assert.equal(parse(pkg([seg('2027-02-11', '23:40', 'TAS', 'LGK')])).checkIn, null);
});

test('Sekin SAMO operatorlari: Centrum, Selfie, Prestige 90 s kutiladi, qolganlar 40 s', () => {
  // Agentlik op obyekti katalogdan quriladi (faqat id, name, search ...) — chegara id bo'yicha topilishi kerak
  const byId = (id) => ({ id, name: id, search: 'https://example.invalid/search_tour' });
  assert.ok(live.OPERATORS.some(o => o.id === 'centrum'));
  // Kengaytma orqali (firma kompyuteri, UZ tarmog'i) — 90 s; serverdan to'g'ridan-to'g'ri — 15 s (xorijiy IP'ga yopiq)
  const viaExt = (id) => Object.assign(byId(id), { transport: async () => ({}) });
  for (const id of ['centrum', 'selfie', 'prestige']) assert.equal(samo._limitOf(viaExt(id)), 90000, id);
  for (const id of ['centrum', 'selfie', 'prestige']) assert.equal(samo._limitOf(byId(id)), 15000, id);
  assert.equal(samo._limitOf(byId('malva')), 60000);
  for (const id of ['kompas', 'fstravel', 'kazunion']) assert.equal(samo._limitOf(byId(id)), 40000, id);
  assert.equal(samo._limitOf({ id: 'x', timeoutMs: 999999 }), 110000);   // ishchi 120 s dan oshmasin
});

test('UZ operatori kengaytmasiz uzilsa — aniq sabab (LIVE_SERVER_UNREACHABLE), sayt holati "kengaytma kerak"', async () => {
  const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
  const fail = async () => { throw aborted; };
  const op = { id: 'selfie', name: 'Selfie', search: 'https://b2b.selfietravel.kz/search_tour', transport: undefined };
  // search ichidagi fetch'ni almashtirmasdan: uzOnly o'rami xatoni aylantiradi — searchFlights ham shu o'ram bilan
  const real = require('../server/live/samo');
  assert.ok(real.UZ_ONLY.has('selfie') && !real.UZ_ONLY.has('kompas'));
  const wrapped = require('../server/live/samo')._uzOnly(fail);
  await assert.rejects(wrapped(op, {}), e => e.code === 'LIVE_SERVER_UNREACHABLE');
  await assert.rejects(wrapped({ id: 'kompas' }, {}), e => e.code === 'ABORT_ERR');
  await assert.rejects(wrapped(Object.assign({}, op, { transport: async () => ({}) }), {}), e => e.code === 'ABORT_ERR');
});
