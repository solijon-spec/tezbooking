'use strict';

// Pegas: GDS paketlar (ShowPackagesWithExternalServices) faqat bitta uchish kuni bilan so'raladi (bir nechta kun — IsSucceeded=false).
// 2026-12-01: BAA bo'yicha Pegas'ning hamma paketlari GDS edi va eski so'rov (GDS'siz, ±3 kun) 0 ta qaytarardi.
const test = require('node:test');
const assert = require('node:assert/strict');
const pegas = require('../server/live/pegas');

const RU = { tas: 'Ташкент', ae: 'ОАЭ' };

function fakePegas({ perDay = 150, failDays = [] } = {}) {
  const searches = [];
  const res = (status, body) => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), headers: { getSetCookie: () => ['s=1; Path=/'] } });
  const fetchImpl = async (url, opts = {}) => {
    const path = new URL(url).pathname;
    if (path === '/Account/Login') {
      return opts.method === 'POST' ? res(200, { IsSucceeded: true }) : res(200, '<input name="__RequestVerificationToken" type="hidden" value="tok">');
    }
    if (path === '/PackageSearch/GetInitialOptions') {
      return res(200, { IsSucceeded: true, so: { di: [{ dli: 1, dci: 2, rli: 1 }], re: { soitni: { 1: RU.tas, 2: RU.ae } } } });
    }
    if (path === '/PackageSearch/Search') {
      const b = JSON.parse(opts.body);
      searches.push({ days: b.DepartureDates.map(d => d.slice(0, 10)), external: b.ShowPackagesWithExternalServices });
      if (b.ShowPackagesWithExternalServices && b.DepartureDates.length > 1) return res(200, { IsSucceeded: false, ErrorDescription: 'one date only' });
      const items = [];
      b.DepartureDates.forEach(d => {
        const day = d.slice(0, 10);
        if (b.ShowPackagesWithExternalServices && failDays.includes(day)) return;
        // GDS'siz so'rovda hech narsa yo'q (hamma paket GDS) — eski xatoning sharti
        if (!b.ShowPackagesWithExternalServices) return;
        for (let i = 0; i < perDay; i++) {
          items.push({ CurrencyId: 1, Price: 1000 + i, PackageId: 5, HasExternalServices: true, FlightServices: [],
            HotelServices: [{ IsMainHotel: true, HotelId: 10 + i, CheckInDate: day + 'T00:00:00', DurationInNights: 7, MealId: 3, RoomCategoryId: 4, Availability: 0 }] });
        }
      });
      if (b.ShowPackagesWithExternalServices && b.DepartureDates.length === 1 && failDays.includes(b.DepartureDates[0].slice(0, 10))) {
        return res(200, { IsSucceeded: false });
      }
      const soitni = {}; for (let i = 0; i < perDay; i++) soitni[10 + i] = 'Hotel ' + i;
      return res(200, { IsSucceeded: true, Items: items, Reference: { soitni, IdToCurrencyIndex: { 1: { co: 'USD' } }, IdToHotelIndex: {} } });
    }
    return res(404, '');
  };
  return { fetchImpl, searches };
}

const op = (key) => ({ id: 'pegas', search: 'https://pegas.example/PackageSearch', adapter: 'pegas', creds: { login: 'l', password: 'p' }, authKey: 'test:' + key });
const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test('Pegas: GDS packages are requested one day at a time; selected day complete, neighbour days capped', async () => {
  const { fetchImpl, searches } = fakePegas({ perDay: 150 });
  const date = iso(10);
  const r = await pegas.search(op('a'), { country: 'ae', date, nights: 7, adults: 2, childAges: [], from: 'tas', window: 3 }, { fetchImpl });
  assert.ok(searches.every(s => s.external && s.days.length === 1), 'every search: one day, GDS included');
  assert.strictEqual(searches[0].days[0], date, 'selected day first');
  assert.strictEqual(searches.length, 7);
  const byDay = {};
  r.offers.forEach(o => { byDay[o.checkIn] = (byDay[o.checkIn] || 0) + 1; });
  assert.strictEqual(byDay[date], 150, 'all packages of the selected day');
  assert.strictEqual(byDay[iso(9)], 100, 'neighbour days: cheapest 100');
  assert.ok(r.offers.every(o => o.gds === true));
  assert.strictEqual(r.note, '');
});

test('Pegas: a day that fails in GDS mode falls back to the charter request instead of losing the search', async () => {
  const date = iso(12);
  const { fetchImpl, searches } = fakePegas({ perDay: 5, failDays: [iso(13)] });
  const r = await pegas.search(op('b'), { country: 'ae', date, nights: 7, adults: 2, childAges: [], from: 'tas', window: 1 }, { fetchImpl });
  const fallback = searches.find(s => !s.external);
  assert.deepStrictEqual(fallback && fallback.days, [iso(13)], 'failed day re-asked without GDS');
  assert.strictEqual(r.offers.filter(o => o.checkIn === date).length, 5);
});
