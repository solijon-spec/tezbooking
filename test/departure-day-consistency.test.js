'use strict';
// 2026-12-23 to'liq tekshiruv: sayt, agent va bot bitta qoidaga — paket so'ralgan kunda JO'NASA chiqadi; "6+1" (tungi reys)
// paketda mehmonxonadan chiqish kirish + 6 tun; Asialuxe tungi reysli paketi 7 tunlik so'rovga "6 tun" bo'lib tushib qolmaydi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { createTelegramBot } = require('../server/telegram/bot');
const { toAgentOffer, selectOffers } = require('../server/owner/live-workers');
const al = require('../server/live/asialuxe');

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const quiet = { warn() {}, error() {}, log() {} };
const tempDb = () => require('../server/db').open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tez-depday-')), 'test.db'));
const accounts = { agency: () => null, isActive: () => true, markupOf: () => 10, setTelegramLinker() {}, ownerChats: () => [{ id: '1' }] };
const fakeApi = () => {
  const sent = [];
  return { sent, async call(method, params) { sent.push({ method, params }); return { message_id: sent.length }; },
    async upload(method, params) { sent.push({ method, params }); return { message_id: sent.length }; }, abortPoll() {} };
};
const msg = (text) => ({ message: { chat: { id: 42, type: 'private' }, from: { id: 7, language_code: 'uz' }, text } });

test('agent: "6+1" paketda chiqish sanasi kirish + 6 (mehmonxona tunlari), oddiy paketda kirish + 7', () => {
  const p = { adults: 2, childrenAges: [] };
  const six = toAgentOffer({ hotel: 'Nha Trang Inn', price: 900, checkIn: '2027-02-11', depDate: '2027-02-10', nights: 7, hotelNights: 6 }, p, 'x');
  assert.equal(six.checkOut, '2027-02-17');
  assert.equal(six.hotelNights, 6);
  const plain = toAgentOffer({ hotel: 'Dubai Inn', price: 900, checkIn: '2027-02-11', depDate: '2027-02-11', nights: 7 }, p, 'x');
  assert.equal(plain.checkOut, '2027-02-18');
});

test('agent: 11-fevral so\'roviga 10-fevral jo\'naydigan "6+1" paket berilmaydi, 11-fevral jo\'naydigani beriladi', () => {
  const offers = [
    { hotel: 'A', price: 900, checkIn: '2027-02-11', depDate: '2027-02-10', nights: 7, hotelNights: 6, avail: 'ok', seats: 'ok' },
    { hotel: 'B', price: 950, checkIn: '2027-02-12', depDate: '2027-02-11', nights: 7, hotelNights: 6, avail: 'ok', seats: 'ok' }];
  const r = selectOffers(offers, { date: '2027-02-11', nights: 7 }, { limit: 10 });
  assert.deepEqual(r.offers.map(o => o.hotel), ['B']);
  assert.equal(r.offDay, 1);
});

test('Asialuxe: tungi reys (11.02 → 18.02, kirish 12.02, 6 tun) — paket 7 tun, mehmonxona 6 tun', () => {
  const seg = (from, to, date, ret) => ({ departure: from, arrival: to, departure_date: date, departure_time: '13:10', is_return: !!ret });
  const j = {
    direction: { name: 'PQC', channel: 'charter' },
    flight: { offers: [{ result_id: 'F', segments: [seg('TAS', 'ALA', '2027-02-11'), seg('ALA', 'PQC', '2027-02-11'), seg('PQC', 'ALA', '2027-02-18', true), seg('ALA', 'TAS', '2027-02-18', true)] }] },
    hotels: [{ id: 1, name: 'Pepper Farm', total: 2228, currency: 'USD', nights: 6, check_in: '2027-02-12', flight: { result_id: 'F' },
      rooms: [{ name: 'Banana Bungalow', board: 'RO', package_total: 2228, currency: 'USD' }] }]
  };
  const [o] = al.parseHotels({ id: 'asialuxe' }, j, { date: '2027-02-11', nights: 7, adults: 2 }, 'Фукуок');
  assert.equal(o.nights, 7);
  assert.equal(o.hotelNights, 6);
  assert.equal(o.depDate, '2027-02-11');
  assert.equal(o.checkIn, '2027-02-12');
  assert.equal(o.gds, true);
  const r = selectOffers([Object.assign({ avail: 'req', seats: 'ok' }, o)], { date: '2027-02-11', nights: 7 }, { limit: 5 });
  assert.equal(r.offers.length, 1, '7 tunlik so\'rovda qoladi');
});

test('bot: aniq sana — faqat shu kun jo\'naydigan paketlar, ro\'yxatda uchish kuni', async () => {
  const db = tempDb(), api = fakeApi();
  const d = iso(30), prev = iso(29), next = iso(31);
  const live = { async search() {
    return { operators: [{ id: 'kompas', status: 'ok' }], offers: [
      { opId: 'kompas', hotel: 'Overnight Hotel', stars: 4, city: 'Nha Trang', checkIn: d, depDate: prev, nights: 7, hotelNights: 6, meal: 'BB', mealRaw: 'BB', room: 'Std', price: 900, avail: 'ok' },
      { opId: 'kompas', hotel: 'Same Day Hotel', stars: 4, city: 'Nha Trang', checkIn: d, depDate: d, nights: 7, meal: 'BB', mealRaw: 'BB', room: 'Std', price: 950, avail: 'ok' },
      { opId: 'asialuxe', hotel: 'Next Checkin Hotel', stars: 4, city: 'Nha Trang', checkIn: next, depDate: d, nights: 7, hotelNights: 6, meal: 'BB', mealRaw: 'BB', room: 'Std', price: 990, avail: 'ok' }] };
  } };
  const bot = createTelegramBot({ token: 'x', db, accounts, live, root: ROOT, apiImpl: api, log: quiet, open: true });
  await bot.handle(msg('Vyetnam ' + d + ' 7 kecha 2 kishi'));
  const buttons = JSON.stringify(api.sent.map(s => s.params.reply_markup));
  const text = api.sent.map(s => s.params.text || '').join('\n');
  assert.doesNotMatch(buttons + text, /Overnight Hotel/, 'bir kun oldin jo\'naydigan paket chiqmaydi');
  assert.match(buttons + text, /Same Day Hotel/);
  assert.match(buttons + text, /Next Checkin Hotel/, 'shu kun uchib, ertasi kirish — chiqadi');
  db.close();
});
