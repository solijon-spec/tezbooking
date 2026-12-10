'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadData() {
  const context = { window: {}, Date, Math, JSON, Object, String, Number, Array, localStorage: { getItem: () => null, setItem: () => {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8'), context);
  return context.window.TB;
}

test('live flight normalization preserves unknown baggage, stops, and availability', () => {
  const data = loadData();
  const query = { from: 'tas', to: 'tr', ret: null, adults: 2, childAges: [], cabin: 'eco' };
  const date = '2027-01-20';

  data.live.setFlights(query, date, { offers: [{
    opId: 'kompas', freight: '1', airline: 'Example Air', no: 'EA100', date, price: 250,
    fromCode: 'TAS', toCode: 'AYT', dep: 600, arr: 900, dur: 300, seats: 'unknown', bagKg: null
  }] });

  const flight = data.live.flightEntry(query, date).flights[0];
  assert.equal(flight.bag, 'unknown');
  assert.equal(flight.bagKg, null);
  assert.equal(flight.direct, null);
  assert.equal(flight.out.direct, null);
  assert.equal(flight.seats, 'unknown');
});

test('live package refresh replaces the previous price even when the new price is higher', () => {
  const data = loadData();
  const query = { from: 'tas', nights: 7, adults: 2, childAges: [] };
  const date = '2026-12-08';
  const offer = {
    opId: 'easybooking', hotel: 'Concorde Deira Hotel', stars: 4, city: 'Dubai',
    checkIn: date, nights: 7, price: 1128, avail: 'ok', meal: 'RO', room: 'Superior / 2Adl',
    roomKey: 'superior', mealKey: 'ro', tour: 'UAE package', dep: 455
  };
  data.live.set('ae', query, date, { offers: [offer] });
  data.live.set('ae', query, date, { offers: [Object.assign({}, offer, { price: 1230 })] }, true);

  const entry = data.live.entry('ae', query, date);
  assert.equal(entry.offers[entry.hotelIds[0]][0].price, 1230);
});

test('stop-sale and no-seat rows stay unsellable and never displace a sellable row of the same package', () => {
  const data = loadData();
  const query = { from: 'tas', nights: 7, adults: 2, childAges: [] };
  const date = '2026-12-12';
  const row = {
    opId: 'kompas', hotel: 'Sands Garden', stars: 3, city: 'Thoddoo', checkIn: date, nights: 7,
    price: 2800, avail: 'stop', seats: 'ok', meal: 'BB', room: 'DBL', roomKey: '1', mealKey: '2', tour: 'MDV GDS'
  };
  const shown = (offers) => {
    data.live.set('mv', query, date, { offers });
    const entry = data.live.entry('mv', query, date);
    return entry.offers[entry.hotelIds[0]][0];
  };

  assert.equal(shown([row]).avail, 'stop');
  assert.equal(shown([Object.assign({}, row, { avail: 'ok', seats: 'none' })]).seats, 'none');
  // 2026-12-11: bitta javobda bir xil belgili, lekin boshqa narxli qatorlar — aynan bir taklif emas: ikkalasi ham qoladi
  // (joyi yo'qi o'z narxi bilan "Joy qolmadi", sotiladigani o'z narxi bilan); bir-birining o'rnini egallamaydi
  const sellable = Object.assign({}, row, { avail: 'few', price: 2900 });
  const both = (offers) => {
    data.live.set('mv', query, date, { offers });
    const entry = data.live.entry('mv', query, date);
    return Array.from(entry.offers[entry.hotelIds[0]], o => [o.price, o.avail]).sort((a, b) => a[0] - b[0]);
  };
  assert.deepEqual(both([row, sellable]), [[2800, 'stop'], [2900, 'few']]);
  assert.deepEqual(both([sellable, row]), [[2800, 'stop'], [2900, 'few']]);
});

test('rows that collapse into one package keep the cheapest price, also after loading more pages', () => {
  const data = loadData();
  const query = { from: 'tas', nights: 7, adults: 2, childAges: [] };
  const date = '2026-12-12';
  // Same hotel entered twice by the operator (trailing comma), rows arrive cheapest first
  const row = {
    opId: 'kompas', hotel: 'NEST By Hawks Hotels,', stars: 2, city: 'Kamadhoo', checkIn: date, nights: 7,
    price: 2394, avail: 'req', meal: 'BB', room: 'Double Studio Room / DBL', roomKey: '1', mealKey: '2', tour: 'MDV GDS'
  };
  const price = () => {
    const entry = data.live.entry('mv', query, date);
    assert.equal(entry.offers[entry.hotelIds[0]].length, 1);
    return entry.offers[entry.hotelIds[0]][0].price;
  };

  // 2026-12-11: operatorning ikki yozuvi boshqa narx bilan (2394 va 2418) — aynan takror emas, ikkalasi ko'rinadi
  data.live.set('mv', query, date, { offers: [row, Object.assign({}, row, { hotel: 'NEST By Hawks Hotels', price: 2418 })] });
  const e2 = data.live.entry('mv', query, date);
  assert.deepEqual(Array.from(e2.offers[e2.hotelIds[0]], o => o.price).sort(), [2394, 2418]);
  // Aynan takror (narx ham bir xil) — bitta
  data.live.set('mv', query, date, { offers: [row, Object.assign({}, row)] });
  assert.equal(price(), 2394);

  data.live.set('mv', query, date, { offers: [Object.assign({}, row, { price: 2700 })] }, 'more');
  assert.equal(price(), 2394);
});
