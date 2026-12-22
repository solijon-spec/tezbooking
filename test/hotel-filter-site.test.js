'use strict';
// Sayt (js/app.js) mehmonxona filtri serverdagi hotel-match.js bilan bir xil qoida bo'yicha: butun so'z, aynan shu mehmonxona afzal
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { hotelMatcher, sameHotel } = require('../server/live/hotel-match');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const from = src.indexOf('  const HOTEL_GENERIC');
const to = src.indexOf('  function compute()');
assert.ok(from > 0 && to > from, 'app.js dagi mehmonxona moslash bloki topildi');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(from, to) + '\nthis.hotelNameMatch = hotelNameMatch; this.hotelSameName = hotelSameName;', ctx);
const { hotelNameMatch, hotelSameName } = ctx;

test('sayt mehmonxona filtri: "Wyndham Grand" — "Wyndham Garden Grandworld" emas (2026-12-22)', () => {
  assert.equal(hotelNameMatch('Wyndham Garden Grandworld Phu Quoc', 'WYNDHAM GRAND PHU QUOC'), false);
  assert.equal(hotelNameMatch('Wyndham Grand Phu Quoc', 'WYNDHAM GRAND PHU QUOC'), true);
  assert.equal(hotelNameMatch('Kaya Palazzo Golf Resort', 'Kaya Palazzo'), true);
  assert.equal(hotelSameName('Kaya Palazzo Golf Resort', 'Kaya Palazzo'), false);
  assert.equal(hotelSameName('CAMIA RESORT & SPA', 'Camia Resort'), true);
});

test('sayt va server bir xil javob beradi', () => {
  const pairs = [
    ['WYNDHAM GRAND PHU QUOC', 'Wyndham Garden Grandworld Phu Quoc'], ['WYNDHAM GRAND PHU QUOC', 'Wyndham Grand Phu Quoc Resort'],
    ['Rixos Belek', 'RIXOS PREMIUM BELEK'], ['Rixos Belek', 'RIXOS THE PALM DUBAI'], ['Camia Resort', 'CAMIA PHU QUOC'],
    ['ORCHID HOTEL AL BARSHA EX. (GOLDEN TULIP AL BARSHA)', 'Orchid Hotel Al Barsha'], ['Rixos Premium 5*', 'RIXOS PREMIUM DUBAI'],
    ['Kaya Palazzo', 'Kaya Palazzo Golf'], ['Hotel', 'Grand Hotel']
  ];
  for (const [want, name] of pairs) {
    assert.equal(hotelNameMatch(name, want), hotelMatcher(want)(name), want + ' / ' + name);
    assert.equal(hotelSameName(name, want), sameHotel(want)(name), 'aynan: ' + want + ' / ' + name);
  }
});
