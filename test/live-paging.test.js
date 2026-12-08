'use strict';
// Operator natijasini to'liq olish: EUR narxli qatorlar (operatorning USD ga o'girgani), "yana yuklash" so'rovi (op + page).
const test = require('node:test');
const assert = require('node:assert');
const { parseRows } = require('../server/live/samo');
const { parseLiveQuery } = require('../server/live/validation');

const row = (cat, cur, conv) => `<tr class="price_info hotel_availability_Y" data-checkin="20261206" data-nights="7" data-hotel="11">` +
  `<td class="tour">Отдых в Турции</td><td class="link-hotel">Rixos 5* (Antalya)</td><td>x</td><td>AI</td><td>Standard / 2Adl</td>` +
  `<td><span data-cat-price="${cat}" data-cat-currency="${cur}"></span><span data-converted-price-number="${conv}"></span></td></tr>`;

test('SAMO: price is the one the operator shows (converted USD); EUR row keeps the original', () => {
  const op = { id: 'flykhiva' };
  const [eur] = parseRows(op, row('987.19', '3', '1083'));
  assert.strictEqual(eur.price, 1083);
  assert.strictEqual(eur.opPrice, 987.19);
  assert.strictEqual(eur.opCurrency, 'EUR');
  const [usd] = parseRows(op, row('1060.83', '2', '1061'));
  assert.strictEqual(usd.price, 1061, 'the operator shows 1 061 USD, the agent compares with that');
  assert.strictEqual(usd.opCurrency, undefined);
  // Without the shown price — the catalogue USD price as before
  const noConv = `<tr class="price_info" data-checkin="20261206" data-nights="7" data-hotel="11"><td class="tour">T</td>` +
    `<td class="link-hotel">Rixos 5* (Antalya)</td><td>x</td><td>AI</td><td>Standard / 2Adl</td><td><span data-cat-price="1060.83" data-cat-currency="2"></span></td></tr>`;
  assert.strictEqual(parseRows(op, noConv)[0].price, 1060.83);
});

test('SAMO: FlyKhiva row markup (2026-12-08) — 2491.7 in the catalogue, 2 492 USD on screen and on TezBooking', () => {
  const html = `<tr class="even price_info white_row stats freight-external checkIn-20261218 nights-7 hotelKey-6171 roomKey-6454 mealKey-4">` +
    `<td class="tour">Мальдивы из Ташкента (GDS)</td><td class="link-hotel">Sky Beach Maldives Guest House (DIFFUSHI IALAND)</td><td>7</td><td>BB</td>` +
    `<td>Sky Room (Without Window) / 2Adl</td><td class="td_price">
      <span data-cat-price="2491.7" data-cat-price_old=""
            data-converted_price_old="" data-cat-currency="2"
            data-converted-price-number="2492"
            data-currency="2"
            data-currency_title="USD" class="price   bron price_button">2&#8239;492&nbsp;USD</span></td>` +
    `<td data-head="Инфо" class="type_price"><span class="toggle-text">856+ GDS</span></td></tr>`;
  const [r] = parseRows({ id: 'flykhiva' }, html);
  assert.strictEqual(r.price, 2492);
  assert.strictEqual(r.gds, true);
  assert.strictEqual(r.checkIn, '2026-12-18');
});

test('live query: op and page only together; page 1 = recheck one operator from the start', () => {
  const now = () => Date.parse('2026-11-27T10:00:00Z');
  const countries = { tr: [] };
  const q = (s) => parseLiveQuery('tours', new URL('http://x/api/live/tours?country=tr&date=2026-12-06&nights=7&adults=2' + s), { countries, now });
  assert.deepStrictEqual([q('&op=easybooking&page=7').op, q('&op=easybooking&page=7').page], ['easybooking', 7]);
  assert.strictEqual(q('&op=easybooking'), null);
  assert.strictEqual(q('&page=3'), null);
  assert.deepStrictEqual([q('&op=easybooking&page=1').op, q('&op=easybooking&page=1').page], ['easybooking', 1]);
  assert.strictEqual(q('&op=easybooking&page=0'), null);
  assert.strictEqual(q('&op=Easy..&page=3'), null);
  assert.strictEqual(q('').op, undefined);
});
