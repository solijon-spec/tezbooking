'use strict';
// Asialuxe charter yo'nalishi (Toshkent → Fukok): charter kuni narx charter (to'g'ridan-to'g'ri) reys bilan; charter reysi yo'q kunda
// Asialuxe ulanishli reys bilan paket beradi va o'z kabinetida ham sotadi — u GDS va "orqali" belgisi bilan ko'rsatiladi (2026-12-23).
const test = require('node:test');
const assert = require('node:assert/strict');

const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
function fakeAsialuxe({ charterArrive, flights }) {
  const calls = [];
  async function fetchImpl(url, opts) {
    const u = String(url);
    if (u.includes('/v1/user/b2b-sign-in')) return json({ data: { token: 't' } });
    if (u.includes('/v2/location/airports')) return json({ from: [{ cities: [{ code: 'TAS', to: [
      { country: 'VN', cities: [{ code: 'PQC', location_id: 1, name: 'Фукуок' }] },
      { country: 'TR', cities: [{ code: 'IST', location_id: 2, name: 'Стамбул' }] }] }] }] });
    if (u.includes('/v2/tour/directions')) return json({ directions: charterArrive.map(a => ({ depute: 'TAS', country: a[0], arrive: a[1] })) });
    const body = JSON.parse(opts.body || '{}');
    calls.push({ path: u.replace(/^https:\/\/[^/]+/, ''), body });
    const f = flights[body.arrive] || [];
    if (u.includes('/v2/tour/flights')) return json({ flight: { offer_id: 'X', offers: f } });
    if (u.includes('/v2/tour/list')) {
      const chosen = f.find(o => o.result_id === body.flight_id) || f[0];
      return json({ direction: { name: body.arrive, channel: 'charter' }, flight: { offer_id: 'X', selected_id: f[0] && f[0].result_id, offers: f },
        hotels: chosen ? [{ id: 1, name: 'Pepper Farm ' + body.arrive, total: chosen.total + 1000, currency: 'USD', nights: 7, flight: { result_id: chosen.result_id },
          rooms: [{ name: 'Bungalow', board: 'RO', package_total: chosen.total + 1000, currency: 'USD' }] }] : [] });
    }
    throw new Error('unexpected ' + u);
  }
  return { fetchImpl, calls };
}
const seg = (from, to, date, time, ret) => ({ departure: from, arrival: to, departure_date: date, departure_time: time, is_return: !!ret });
const connecting = (id, total, d) => ({ result_id: id, total, flight_trip: 'rt', segments: [seg('TAS', 'DXB', d, '13:10'), seg('DXB', 'PQC', d, '22:00'), seg('PQC', 'TAS', '2027-02-18', '10:00', true)] });
const direct = (id, total, d) => ({ result_id: id, total, flight_trip: 'rt', segments: [seg('TAS', 'PQC', d, '04:55'), seg('PQC', 'TAS', '2027-02-17', '10:00', true)] });

function load() {
  delete require.cache[require.resolve('../server/live/asialuxe')];
  return require('../server/live/asialuxe');
}
const op = () => ({ id: 'asialuxe' + Math.random(), name: 'Asialuxe', creds: { login: 'x', password: 'y' } });
const q = (date, city) => ({ country: 'vn', from: 'tas', date, nights: 7, adults: 2, childAges: [], city });

for (const [date, flights, expect] of [
  ['2027-02-11', [connecting('C1', 1200, '2027-02-11')], 1],                                   // charter yo'q kun: ulanishli reysli paket ko'rsatiladi (GDS)
  ['2027-02-10', [connecting('C2', 900, '2027-02-10'), direct('D1', 1100, '2027-02-10')], 1],  // charter kuni: arzonroq ulanishli emas, charter
  ['2027-02-13', [direct('D2', 1150, '2027-02-13')], 1]
]) {
  test(`Asialuxe Fukok ${date}: charter kuni charter reys, boshqa kun ulanishli reysli paket ko'rsatiladi (${expect})`, async () => {
    const al = load();
    const f = fakeAsialuxe({ charterArrive: [['VN', 'PQC']], flights: { PQC: flights } });
    const res = await al.search(op(), q(date, 'Phu Quoc'), { fetchImpl: f.fetchImpl });
    assert.equal(res.offers.length, expect);
    res.offers.forEach(o => { assert.equal(o.depDate, date); assert.equal(o.gds, date === '2027-02-11'); });
    if (date === '2027-02-11') { assert.equal(res.offers[0].via, 'DXB'); assert.equal((res.stats.drop || {}).flight, undefined); }
  });
}

test('charter yo\'nalishi yo\'q kurort (Istanbul, Turkiya): ulanishli reysli paket avvalgidek qoladi', async () => {
  const al = load();
  const f = fakeAsialuxe({ charterArrive: [['VN', 'PQC']], flights: { IST: [connecting('C9', 700, '2027-03-05')] } });
  const res = await al.search(op(), Object.assign(q('2027-03-05', 'Istanbul'), { country: 'tr' }), { fetchImpl: f.fetchImpl });
  assert.equal(res.offers.length, 1);
  assert.equal(res.offers[0].gds, true);
});
