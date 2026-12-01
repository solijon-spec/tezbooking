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
