'use strict';

// Navbatda kutish — saytning ishlamasligi emas: bir vaqtda ko'p davlat qidirilganda sog'lom operator "o'chiq" deb belgilanmasin
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLive } = require('../server/live');

const make = (work, extra) => createLive(Object.assign({
  sendJson: () => {}, env: {}, refreshMs: 0, siteWaitMs: 60,
  operators: [{ id: 'asialuxe', search: 'https://a.example/', adapter: 'asialuxe' }],
  searches: { tours: work, hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
  config: { globalConcurrency: 16, operatorConcurrency: 1, maxQueue: 100, perClientRate: 1000, globalRate: 1000, tourTickets: false }
}, extra));
const params = (country, day) => ({ country, date: '2027-01-' + day, nights: '7', adults: '2', window: '0' });

test('a healthy operator with a long queue is not treated as a dead site', async () => {
  let calls = 0;
  const live = make(async (op, q) => {
    calls++;
    await new Promise(r => setTimeout(r, 25));
    return { offers: [{ opId: 'asialuxe', hotel: 'H', checkIn: q.date, nights: 7, price: 1000, avail: 'ok' }] };
  });
  // Foydalanuvchi "Hammasi"ni bosdi: 11 davlat bir vaqtda, operator bittadan ishlaydi
  await Promise.all(['tr', 'ge', 'az', 'ae', 'eg', 'my', 'th', 'vn', 'id', 'lk', 'mv'].map(c => live.search('tours', params(c, '10'))));
  const before = calls;
  const r = await live.searchOne('tours', 'asialuxe', params('lk', '12'));
  assert.strictEqual(r.status, 'ok', 'the next search still reaches the operator');
  assert.strictEqual(r.offers.length, 1);
  assert.ok(calls > before || calls === 12);
  live.stop();
});

test('a site that really does not answer is still skipped after 3 attempts', async () => {
  let calls = 0;
  const live = make(async () => { calls++; throw Object.assign(new Error('t'), { name: 'AbortError' }); });
  for (const d of ['10', '11', '12']) await live.searchOne('tours', 'asialuxe', params('tr', d));
  await live.searchOne('tours', 'asialuxe', params('tr', '13'));
  assert.strictEqual(calls, 3);
  live.stop();
});
