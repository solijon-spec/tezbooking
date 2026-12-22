'use strict';
// Asialuxe faqat aniq sana bilan qidiradi: jo'nash oralig'i so'ralsa oraliqning har kuni alohida so'raladi (2026-12-22)
const test = require('node:test');
const assert = require('node:assert');
const asialuxe = require('../server/live/asialuxe');

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function fakeOperator(asked) {
  const json = (x) => new Response(JSON.stringify(x), { status: 200 });
  return async (url, opts) => {
    const u = String(url);
    if (u.endsWith('/v1/user/b2b-sign-in')) return json({ data: { token: 't' } });
    if (u.includes('/v2/location/airports')) return json({ from: [{ cities: [{ code: 'TAS', to: [{ country: 'VN', cities: [{ code: 'PQC', name: 'Фукуок', location_id: 1 }] }] }] }] });
    if (u.includes('/v2/tour/directions')) return json({ directions: [] });
    if (u.includes('/v2/tour/list')) {
      const b = JSON.parse(opts.body);
      asked.push(b.begin_date);
      return json({ hotels: [{ id: 'h' + b.begin_date, name: 'Hotel ' + b.begin_date, currency: 'USD', nights: 7,
        rooms: [{ name: 'Std', board: 'BB', package_total: 1000, room_code: 'S', board_code: 'BB', currency: 'USD' }] }],
        pagination: { page: 1, has_more: false } });
    }
    throw new Error('unexpected ' + u);
  };
}

test('Asialuxe: 10 dan 14 gacha qidiruv — har kun so\'raladi, hamma kunning paketlari keladi', async () => {
  const asked = [];
  asialuxe.resetAuth();
  const op = { id: 'asialuxe-range', creds: { login: 'x', password: 'y' } };
  const q = { country: 'vn', from: 'tas', date: day(10), dateTo: day(14), nights: 7, adults: 2, childAges: [] };
  const r = await asialuxe.search(op, q, { fetchImpl: fakeOperator(asked) });
  assert.deepEqual(asked.slice().sort(), [day(10), day(11), day(12), day(13), day(14)]);
  assert.deepEqual(r.offers.map(o => o.hotel).sort(), [10, 11, 12, 13, 14].map(n => 'Hotel ' + day(n)));
  assert.equal(r.incomplete, false, 'hamma kun olindi — natija to\'liq');
  assert.equal(r.stats.days, 5);
});

test('Asialuxe: bitta kun qidiruvi o\'zgarmagan — faqat shu kun so\'raladi', async () => {
  const asked = [];
  asialuxe.resetAuth();
  const op = { id: 'asialuxe-one', creds: { login: 'x', password: 'y' } };
  const r = await asialuxe.search(op, { country: 'vn', from: 'tas', date: day(10), nights: 7, adults: 2, childAges: [] }, { fetchImpl: fakeOperator(asked) });
  assert.deepEqual(asked, [day(10)]);
  assert.equal(r.offers.length, 1);
});
