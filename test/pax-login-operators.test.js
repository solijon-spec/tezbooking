'use strict';
// 2026-12-13 server sinovi: Pegas va Asialuxe paketlarida tarkib ("2+0") bo'sh edi — agent jadvalida "-".
// Ikkala operator narxni so'ralgan tarkib uchun beradi (Pegas: Adults + ChildAges; Asialuxe: rooms[].adult + child_age).
const test = require('node:test');
const assert = require('node:assert/strict');
const pegas = require('../server/live/pegas');
const asialuxe = require('../server/live/asialuxe');
const { paxMatches } = require('../server/live/samo');

function fakePegas(seen) {
  const res = (status, body) => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), headers: { getSetCookie: () => ['s=1; Path=/'] } });
  return async (url, opts = {}) => {
    const path = new URL(url).pathname;
    if (path === '/Account/Login') return opts.method === 'POST' ? res(200, { IsSucceeded: true }) : res(200, '<input name="__RequestVerificationToken" type="hidden" value="tok">');
    if (path === '/PackageSearch/GetInitialOptions') return res(200, { IsSucceeded: true, so: { di: [{ dli: 1, dci: 2, rli: 1 }], re: { soitni: { 1: 'Ташкент', 2: 'ОАЭ' } } } });
    if (path === '/PackageSearch/Search') {
      const b = JSON.parse(opts.body);
      seen.push({ adults: b.Adults, ages: b.ChildAges });
      const day = b.DepartureDates[0].slice(0, 10);
      const items = [0, 1].map(i => ({ CurrencyId: 1, Price: 1000 + i, PackageId: 5, FlightServices: [],
        HotelServices: [{ IsMainHotel: true, HotelId: 10 + i, CheckInDate: day + 'T00:00:00', DurationInNights: 7, MealId: 3, RoomCategoryId: 4, Availability: 0 }] }));
      return res(200, { IsSucceeded: true, Items: items, Reference: { soitni: { 10: 'Hotel A', 11: 'Hotel B' }, IdToCurrencyIndex: { 1: { co: 'USD' } }, IdToHotelIndex: {} } });
    }
    return res(404, '');
  };
}
const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test('Pegas: paket tarkibi so\'ralgandek (2 katta + 1 bola = "2+1") va kirish sanasi bor', async () => {
  const seen = [];
  const date = iso(12);
  const op = { id: 'pegas', search: 'https://pegas.example/PackageSearch', adapter: 'pegas', creds: { login: 'l', password: 'p' }, authKey: 'test:pax' };
  const r = await pegas.search(op, { country: 'ae', date, nights: 7, adults: 2, childAges: [5], from: 'tas', window: 0 }, { fetchImpl: fakePegas(seen) });
  assert.equal(seen[0].adults, 2);
  assert.deepEqual(seen[0].ages, [5]);
  assert.ok(r.offers.length > 0);
  r.offers.forEach(o => {
    assert.equal(o.pax, '2+1');
    assert.equal(o.checkIn, date);
    assert.ok(paxMatches(o.pax, 2, [5]));
  });
});

test('Asialuxe: paket tarkibi so\'ralgandek; tarkib berilmasa maydon yo\'q', () => {
  const j = {
    direction: { name: 'Дубай', channel: 'charter' },
    flight: { offers: [{ result_id: 'F1', segments: [{ departure: 'TAS', departure_date: '2026-12-21', departure_time: '07:10', arrival: 'DXB', is_return: false }] }] },
    hotels: [{ id: 1, name: 'CITYMAX SHARJAH', currency: 'USD', nights: 7, total: 980, flight: { result_id: 'F1' },
      rooms: [{ name: 'Standard', board: 'BB', package_total: 980, currency: 'USD' }] }]
  };
  const op = { id: 'asialuxe' };
  const [o] = asialuxe.parseHotels(op, j, { date: '2026-12-21', nights: 7, adults: 2, childAges: [5] }, 'Шарджа');
  assert.equal(o.pax, '2+1');
  assert.equal(o.depDate, '2026-12-21');
  assert.ok(paxMatches(o.pax, 2, [5]));
  assert.ok(!paxMatches(o.pax, 2, []), 'bolasiz so\'rovga bolali paket berilmaydi');
  const [n] = asialuxe.parseHotels(op, j, { date: '2026-12-21', nights: 7 }, 'Шарджа');
  assert.equal('pax' in n, false);
});
